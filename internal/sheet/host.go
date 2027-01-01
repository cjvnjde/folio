package sheet

import (
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

// The engine is made for browsers and keeps its values in JavaScript. This file has the
// few things that it needs from there: objects, lists, strings and the time.

// object is an object, a list or a map of JavaScript. Which one it is shows when something
// is put into it.
type object struct {
	list   []any
	fields map[string]any
}

// undefined is the value of JavaScript with that name. Its null is nil.
type undefined struct{}

type (
	signed   int64
	unsigned uint64
)

// heap has the values that the engine knows by their number. They all go with the engine.
type heap struct {
	values []any
	tables func(ctx context.Context, name string, args ...uint64) uint64
}

func (h *heap) add(v any) uint64 {
	if v == nil {
		return 0 // the null reference
	}
	h.values = append(h.values, v)
	return api.EncodeExternref(uintptr(len(h.values)))
}

func (h *heap) at(ref uint64) any {
	if ref == 0 {
		return nil
	}
	return h.values[api.DecodeExternref(ref)-1]
}

// inside gives the engine a value of Go: what JSON can have.
func inside(v any) any {
	switch v := v.(type) {
	case map[string]any:
		o := &object{fields: map[string]any{}}
		for name, one := range v {
			o.fields[name] = inside(one)
		}
		return o
	case []any:
		o := &object{}
		for _, one := range v {
			o.list = append(o.list, inside(one))
		}
		return o
	case int:
		return float64(v)
	}
	return v
}

// plain is the way back.
func plain(v any) any {
	switch v := v.(type) {
	case *object:
		if v.fields != nil {
			found := map[string]any{}
			for name, one := range v.fields {
				found[name] = plain(one)
			}
			return found
		}
		found := []any{}
		for _, one := range v.list {
			found = append(found, plain(one))
		}
		return found
	case undefined:
		return nil
	}
	return v
}

func truth(yes bool) uint64 {
	if yes {
		return 1
	}
	return 0
}

func (o *object) get(key any) any {
	switch key := key.(type) {
	case string:
		if found, ok := o.fields[key]; ok {
			return found
		}
	case float64:
		if i := int(key); i >= 0 && i < len(o.list) {
			return o.list[i]
		}
	}
	return undefined{}
}

func field(of, key any) any {
	if o, ok := of.(*object); ok {
		return o.get(key)
	}
	return undefined{}
}

// written puts a text where the engine finds it, and its place at the address `to`.
func written(ctx context.Context, m api.Module, to uint32, text string) {
	at := place(ctx, m, text)
	m.Memory().WriteUint32Le(to, uint32(at))
	m.Memory().WriteUint32Le(to+4, uint32(len(text)))
}

func place(ctx context.Context, m api.Module, text string) uint64 {
	out, err := m.ExportedFunction("__wbindgen_malloc").Call(ctx, uint64(len(text)), 1)
	if err != nil {
		panic(err)
	}
	m.Memory().WriteString(uint32(out[0]), text)
	return out[0]
}

func read(m api.Module, at, size uint64) string {
	b, ok := m.Memory().Read(uint32(at), uint32(size))
	if !ok {
		panic("the engine gave a wrong address")
	}
	return string(b)
}

// Each name ends in a number that changes with the version of the engine.
var numbered = regexp.MustCompile(`_[0-9a-f]{16}$`)

type hostFunc = func(ctx context.Context, m api.Module, s []uint64)

// needs returns what the engine gets for a name. The same name stands for several things,
// which their types tell apart.
func (h *heap) needs(def api.FunctionDefinition) (hostFunc, error) {
	_, full, _ := def.Import()
	name := strings.TrimPrefix(numbered.ReplaceAllString(full, ""), "__wbg_")
	in, out := def.ParamTypes(), def.ResultTypes()
	number := slices.Contains(in, api.ValueTypeI32)

	value := func(f func(m api.Module, s []uint64) any) hostFunc {
		return func(_ context.Context, m api.Module, s []uint64) { s[0] = h.add(f(m, s)) }
	}
	test := func(f func(v any) bool) hostFunc {
		return func(_ context.Context, _ api.Module, s []uint64) { s[0] = truth(f(h.at(s[0]))) }
	}
	never := test(func(any) bool { return false })

	switch name {
	case "Error":
		return value(func(m api.Module, s []uint64) any { return fmt.Errorf("%s", read(m, s[0], s[1])) }), nil
	case "__wbindgen_throw":
		return func(_ context.Context, m api.Module, s []uint64) { panic(read(m, s[0], s[1])) }, nil
	case "Number":
		return func(_ context.Context, _ api.Module, s []uint64) {
			n, ok := h.at(s[0]).(float64)
			if !ok {
				n = math.NaN()
			}
			s[0] = api.EncodeF64(n)
		}, nil
	case "String", "__wbindgen_debug_string":
		return func(ctx context.Context, m api.Module, s []uint64) {
			written(ctx, m, uint32(s[0]), fmt.Sprint(h.at(s[1])))
		}, nil
	case "__wbindgen_string_get":
		return func(ctx context.Context, m api.Module, s []uint64) {
			if text, ok := h.at(s[1]).(string); ok {
				written(ctx, m, uint32(s[0]), text)
			} else {
				m.Memory().WriteUint64Le(uint32(s[0]), 0)
			}
		}, nil
	case "__wbindgen_number_get":
		return func(_ context.Context, m api.Module, s []uint64) {
			n, ok := h.at(s[1]).(float64)
			m.Memory().WriteFloat64Le(uint32(s[0])+8, n)
			m.Memory().WriteUint32Le(uint32(s[0]), uint32(truth(ok)))
		}, nil
	case "__wbindgen_bigint_get_as_i64":
		return func(_ context.Context, m api.Module, s []uint64) {
			n, ok := h.at(s[1]).(signed)
			m.Memory().WriteUint64Le(uint32(s[0])+8, uint64(n))
			m.Memory().WriteUint32Le(uint32(s[0]), uint32(truth(ok)))
		}, nil
	case "__wbindgen_boolean_get":
		return func(_ context.Context, _ api.Module, s []uint64) {
			yes, ok := h.at(s[0]).(bool)
			if s[0] = truth(yes); !ok {
				s[0] = 0xFFFFFF
			}
		}, nil
	case "__wbindgen_in":
		return func(_ context.Context, _ api.Module, s []uint64) {
			_, missing := field(h.at(s[1]), h.at(s[0])).(undefined)
			s[0] = truth(!missing)
		}, nil
	case "__wbindgen_is_bigint":
		return test(func(v any) bool {
			_, a := v.(signed)
			_, b := v.(unsigned)
			return a || b
		}), nil
	case "__wbindgen_is_object":
		return test(func(v any) bool { _, ok := v.(*object); return ok }), nil
	case "__wbindgen_is_string":
		return test(func(v any) bool { _, ok := v.(string); return ok }), nil
	case "__wbindgen_is_undefined":
		return test(func(v any) bool { _, ok := v.(undefined); return ok }), nil
	case "isArray":
		return test(func(v any) bool { o, ok := v.(*object); return ok && o.fields == nil }), nil
	case "isSafeInteger":
		return test(func(v any) bool {
			n, ok := v.(float64)
			return ok && n == math.Trunc(n) && math.Abs(n) < 1<<53
		}), nil
	case "__wbindgen_is_function", "instanceof_ArrayBuffer", "instanceof_Map", "instanceof_Uint8Array", "done":
		return never, nil
	case "__wbindgen_jsval_eq", "__wbindgen_jsval_loose_eq":
		return func(_ context.Context, _ api.Module, s []uint64) { s[0] = truth(h.at(s[0]) == h.at(s[1])) }, nil
	case "entries":
		return value(func(_ api.Module, s []uint64) any {
			list := &object{}
			if o, ok := h.at(s[0]).(*object); ok {
				for key, one := range o.fields {
					list.list = append(list.list, &object{list: []any{key, one}})
				}
			}
			return list
		}), nil
	case "get", "get_unchecked", "get_with_ref_key":
		if number {
			return value(func(_ api.Module, s []uint64) any { return field(h.at(s[0]), float64(uint32(s[1]))) }), nil
		}
		return value(func(_ api.Module, s []uint64) any { return field(h.at(s[0]), h.at(s[1])) }), nil
	case "length":
		return func(_ context.Context, _ api.Module, s []uint64) {
			o, _ := h.at(s[0]).(*object)
			if s[0] = 0; o != nil {
				s[0] = uint64(len(o.list))
			}
		}, nil
	case "new":
		return value(func(api.Module, []uint64) any { return &object{} }), nil
	case "set":
		return func(_ context.Context, _ api.Module, s []uint64) {
			o := h.at(s[0]).(*object)
			if number {
				for len(o.list) <= int(uint32(s[1])) {
					o.list = append(o.list, undefined{})
				}
				o.list[uint32(s[1])] = h.at(s[2])
			} else {
				if o.fields == nil {
					o.fields = map[string]any{}
				}
				o.fields[fmt.Sprint(h.at(s[1]))] = h.at(s[2])
			}
			_ = out // a map returns itself, which is the first value already
		}, nil
	case "iterator", "next", "value", "call":
		// Only for maps and lists of other kinds, which Folio never passes.
		return value(func(api.Module, []uint64) any { return undefined{} }), nil
	case "prototypesetcall":
		return func(context.Context, api.Module, []uint64) {}, nil
	case "now":
		return func(_ context.Context, _ api.Module, s []uint64) {
			s[0] = api.EncodeF64(float64(time.Now().UnixMilli()))
		}, nil
	case "random":
		return func(_ context.Context, _ api.Module, s []uint64) { s[0] = api.EncodeF64(rand.Float64()) }, nil
	case "ic_tz_all":
		return value(func(api.Module, []uint64) any { return &object{} }), nil
	case "ic_tz_validate":
		return func(_ context.Context, m api.Module, s []uint64) {
			_, err := time.LoadLocation(read(m, s[0], s[1]))
			s[0] = truth(err == nil)
		}, nil
	case "ic_tz_parts":
		return value(func(m api.Module, s []uint64) any {
			zone, err := time.LoadLocation(read(m, s[1], s[2]))
			if err != nil {
				zone = time.UTC
			}
			t := time.UnixMilli(int64(api.DecodeF64(s[0]))).In(zone)
			list := &object{}
			for _, n := range []int{t.Year(), int(t.Month()), t.Day(), t.Hour(), t.Minute(), t.Second()} {
				list.list = append(list.list, float64(n))
			}
			return list
		}), nil
	case "__wbindgen_init_externref_table":
		return func(ctx context.Context, _ api.Module, _ []uint64) {
			at := h.tables(ctx, "grow", 4)
			for i, v := range []any{undefined{}, nil, true, false} {
				h.tables(ctx, "set", at+uint64(i), h.add(v))
			}
			h.tables(ctx, "set", 0, h.add(undefined{}))
		}, nil
	}
	if strings.HasPrefix(full, "__wbindgen_generic_") || strings.HasPrefix(full, "__wbindgen_cast_") {
		switch {
		case len(in) == 2:
			return value(func(m api.Module, s []uint64) any { return read(m, s[0], s[1]) }), nil
		case in[0] == api.ValueTypeF64:
			return value(func(_ api.Module, s []uint64) any { return api.DecodeF64(s[0]) }), nil
		case in[0] == api.ValueTypeI64:
			return value(func(_ api.Module, s []uint64) any { return signed(s[0]) }), nil
		}
	}
	return nil, fmt.Errorf("the spreadsheet engine needs something unknown: %s", full)
}

// connect gives the engine all that it needs.
func (h *heap) connect(ctx context.Context, r wazero.Runtime, engine wazero.CompiledModule) error {
	hosts := map[string]wazero.HostModuleBuilder{}
	for _, def := range engine.ImportedFunctions() {
		module, name, _ := def.Import()
		f, err := h.needs(def)
		if err != nil {
			return err
		}
		if hosts[module] == nil {
			hosts[module] = r.NewHostModuleBuilder(module)
		}
		hosts[module].NewFunctionBuilder().
			WithGoModuleFunction(api.GoModuleFunc(f), def.ParamTypes(), def.ResultTypes()).Export(name)
	}
	for _, host := range hosts {
		if _, err := host.Instantiate(ctx); err != nil {
			return err
		}
	}
	return nil
}

// The engine keeps references in a table, which only WebAssembly can reach. This small module
// does it for Go:
//
//	(module
//	  (import "engine" "__wbindgen_externrefs" (table $t 0 externref))
//	  (func (export "grow") (param i32) (result i32) ref.null extern local.get 0 table.grow $t)
//	  (func (export "set") (param i32 externref) local.get 0 local.get 1 table.set $t)
//	  (func (export "get") (param i32) (result externref) local.get 0 table.get $t))
var tables = slices.Concat(
	[]byte{0, 'a', 's', 'm', 1, 0, 0, 0},
	section(1, 3, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x6f, 0, 0x60, 1, 0x7f, 1, 0x6f),
	section(2, append([]byte{1, 6}, "engine\x15__wbindgen_externrefs\x01\x6f\x00\x00"...)...),
	section(3, 3, 0, 1, 2),
	section(7, []byte("\x03\x04grow\x00\x00\x03set\x00\x01\x03get\x00\x02")...),
	section(10, 3,
		9, 0, 0xd0, 0x6f, 0x20, 0, 0xfc, 15, 0, 0x0b,
		8, 0, 0x20, 0, 0x20, 1, 0x26, 0, 0x0b,
		6, 0, 0x20, 0, 0x25, 0, 0x0b),
)

func section(id byte, body ...byte) []byte {
	return append([]byte{id, byte(len(body))}, body...)
}
