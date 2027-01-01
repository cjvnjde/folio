package sheet

import (
	"bytes"
	"cmp"
	"compress/gzip"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
)

// wasm_bg.wasm of @ironcalc/wasm, in the version of web/package.json.
//
//go:embed engine.wasm.gz
var packed []byte

const (
	memoryPages = 512 << 20 >> 16  // of 64 KiB each
	timeLimit   = 20 * time.Second // without making the machine code
)

var unpacked = sync.OnceValues(func() ([]byte, error) {
	r, err := gzip.NewReader(bytes.NewReader(packed))
	if err != nil {
		return nil, err
	}
	return io.ReadAll(r)
})

// An Engine calculates sheets. It is IronCalc, the one of the app (see web/src/editor/sheet),
// so a formula has the same result everywhere. It runs in a WebAssembly sandbox without files
// or a network, and with only so much memory and time. Making its machine code takes seconds.
// So that is kept in a folder.
type Engine struct {
	compiled string
	// A sheet can use much memory, so only one is open at a time.
	mu sync.Mutex
}

// NewEngine keeps the machine code in a folder of its own.
func NewEngine(compiled string) *Engine { return &Engine{compiled: compiled} }

// model is one workbook in the engine.
type model struct {
	ctx    context.Context
	heap   *heap
	module api.Module
	tables api.Module
	at     uint64
	// broken is why the engine can't go on.
	broken error
}

// cache has the machine code. That of an older engine goes away.
func (e *Engine) cache() wazero.CompilationCache {
	sum := sha256.Sum256(packed)
	folder := filepath.Join(e.compiled, hex.EncodeToString(sum[:8])+"-"+wazeroVersion())
	if _, err := os.Stat(folder); err != nil {
		_ = os.RemoveAll(e.compiled)
	}
	cache, err := wazero.NewCompilationCacheWithDir(folder)
	if err != nil {
		log.Printf("sheets: %v", err)
		return wazero.NewCompilationCache()
	}
	return cache
}

var wazeroVersion = sync.OnceValue(func() string {
	if build, ok := debug.ReadBuildInfo(); ok {
		for _, one := range build.Deps {
			if one.Path == "github.com/tetratelabs/wazero" {
				return one.Version
			}
		}
	}
	return "unknown"
})

// use runs the engine with an empty workbook.
func (e *Engine) use(ctx context.Context, locale, zone string, do func(*model) error) (err error) {
	defer func() {
		if problem := recover(); problem != nil {
			err = fmt.Errorf("calculate a sheet: %v", problem)
		}
	}()
	e.mu.Lock()
	defer e.mu.Unlock()
	code, err := unpacked()
	if err != nil {
		return err
	}
	cache := e.cache()
	defer cache.Close(context.WithoutCancel(ctx))
	r := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithCompilationCache(cache).
		WithCoreFeatures(api.CoreFeaturesV2|experimental.CoreFeaturesExceptionHandling).
		WithMemoryLimitPages(memoryPages).WithCloseOnContextDone(true))
	defer r.Close(context.WithoutCancel(ctx))
	engine, err := r.CompileModule(ctx, code)
	if err != nil {
		return fmt.Errorf("start the spreadsheet engine: %w", err)
	}
	small, err := r.CompileModule(ctx, tables)
	if err != nil {
		return fmt.Errorf("start the spreadsheet engine: %w", err)
	}
	// Only now: a small computer needs longer than that for the machine code, which it makes once.
	ctx, stop := context.WithTimeout(ctx, timeLimit)
	defer stop()
	m := &model{ctx: ctx, heap: &heap{}}
	m.heap.tables = func(ctx context.Context, name string, args ...uint64) uint64 {
		out, err := m.tables.ExportedFunction(name).Call(ctx, args...)
		if err != nil {
			panic(err)
		}
		if len(out) == 0 {
			return 0
		}
		return out[0]
	}
	if err := m.heap.connect(ctx, r, engine); err != nil {
		return err
	}
	if m.module, err = r.InstantiateModule(ctx, engine, wazero.NewModuleConfig().WithName("engine").WithStartFunctions()); err != nil {
		return fmt.Errorf("start the spreadsheet engine: %w", err)
	}
	if m.tables, err = r.InstantiateModule(ctx, small, wazero.NewModuleConfig().WithName("tables")); err != nil {
		return fmt.Errorf("start the spreadsheet engine: %w", err)
	}
	if _, err := m.module.ExportedFunction("__wbindgen_start").Call(ctx); err != nil {
		return fmt.Errorf("start the spreadsheet engine: %w", err)
	}
	out, err := m.call("model_new", "Sheet", locale, zone, "en")
	if err != nil {
		return err
	}
	m.at = out[0]
	return cmp.Or(do(m), m.broken)
}

// call runs a function of the engine. Its last two results tell about an error, if it can
// have one.
func (m *model) call(name string, args ...any) ([]uint64, error) {
	f := m.module.ExportedFunction(name)
	if f == nil {
		return nil, fmt.Errorf("the spreadsheet engine has no %s", name)
	}
	var raw []uint64
	for _, arg := range args {
		switch arg := arg.(type) {
		case int:
			raw = append(raw, api.EncodeI32(int32(arg)))
		case string:
			raw = append(raw, place(m.ctx, m.module, arg), uint64(len(arg)))
		case bool:
			raw = append(raw, truth(arg))
		case map[string]any:
			raw = append(raw, m.heap.add(inside(arg)))
		default:
			return nil, fmt.Errorf("the spreadsheet engine takes no %T", arg)
		}
	}
	if m.broken != nil {
		return nil, m.broken
	}
	out, err := f.Call(m.ctx, raw...)
	if err != nil {
		m.broken = fmt.Errorf("calculate a sheet: %w", err)
		return nil, m.broken
	}
	if n := len(out); n > 1 && out[n-1] != 0 {
		problem := m.heap.at(m.heap.tables(m.ctx, "get", out[n-2]))
		return nil, fmt.Errorf("%v", problem)
	}
	return out, nil
}

// on is call for what belongs to the workbook.
func (m *model) on(name string, args ...any) ([]uint64, error) {
	return m.call("model_"+name, append([]any{int(uint32(m.at))}, args...)...)
}

// text is on for what answers with a text.
func (m *model) text(name string, args ...any) (string, error) {
	out, err := m.on(name, args...)
	if err != nil {
		return "", err
	}
	text := read(m.module, out[0], out[1])
	return text, m.free(out[0], out[1], 1)
}

// numbers is on for what answers with a list of integers.
func (m *model) numbers(name string, args ...any) ([]int, error) {
	out, err := m.on(name, args...)
	if err != nil {
		return nil, err
	}
	list := make([]int, out[1])
	for i := range list {
		n, _ := m.module.Memory().ReadUint32Le(uint32(out[0]) + uint32(i)*4)
		list[i] = int(int32(n))
	}
	return list, m.free(out[0], out[1]*4, 4)
}

// value is on for what answers with an object: a map or a list, as in JSON.
func (m *model) value(name string, args ...any) (any, error) {
	out, err := m.on(name, args...)
	if err != nil {
		return nil, err
	}
	// What can fail gives its place in a table.
	if len(out) > 1 {
		out[0] = m.heap.tables(m.ctx, "get", out[0])
	}
	return plain(m.heap.at(out[0])), nil
}

func (m *model) free(at, size, align uint64) error {
	_, err := m.module.ExportedFunction("__wbindgen_free").Call(m.ctx, at, size, align)
	return err
}

// try is on for what may fail: a file can come from anywhere. What the engine doesn't know
// stays out, and the rest is there.
func (m *model) try(name string, args ...any) bool {
	_, err := m.on(name, args...)
	return err == nil
}
