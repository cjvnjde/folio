package sheet

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

var engine *Engine

func TestMain(m *testing.M) {
	// Making the machine code takes seconds, so the tests keep it.
	folder, err := os.UserCacheDir()
	if err != nil {
		folder = os.TempDir()
	}
	engine = NewEngine(filepath.Join(folder, "folio-test", "sheets"))
	os.Exit(m.Run())
}

// The app has the other copy. ./scripts/sheet-engine.sh makes them the same.
func TestEngineIsThatOfTheApp(t *testing.T) {
	want, err := os.ReadFile("../../web/node_modules/@ironcalc/wasm/wasm_bg.wasm")
	if errors.Is(err, os.ErrNotExist) {
		t.Skip("the packages of the web app are not installed")
	} else if err != nil {
		t.Fatal(err)
	}
	got, err := unpacked()
	if err != nil || !bytes.Equal(got, want) {
		t.Errorf("run ./scripts/sheet-engine.sh: the server has another engine than the app (%v)", err)
	}
}

func TestTimeForTheMachineCodeIsExtra(t *testing.T) {
	folder := t.TempDir()
	err := NewEngine(folder).use(t.Context(), "en", "UTC", func(m *model) error {
		end, _ := m.ctx.Deadline()
		files := 0
		err := filepath.WalkDir(folder, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			files++
			file, err := entry.Info()
			if err == nil && file.ModTime().After(end.Add(-timeLimit)) {
				t.Errorf("the time ran already before %s was there", path)
			}
			return err
		})
		if files == 0 {
			t.Error("the machine code is not kept")
		}
		return err
	})
	if err != nil {
		t.Error(err)
	}
}

func TestEngineTellsWhatIsWrong(t *testing.T) {
	err := engine.use(t.Context(), "en", "UTC", func(m *model) error {
		if _, err := m.on("setUserInput", 9, 1, 1, "x"); err == nil || m.broken != nil {
			t.Errorf("a tab that is not there gives %v, and then %v", err, m.broken)
		}
		if _, err := m.on("nothing"); err == nil {
			t.Error("there is no such function")
		}
		return nil
	})
	if err != nil {
		t.Error(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if _, err := engine.Calculate(ctx, "", New("en", "UTC", "a"), nil); err == nil {
		t.Error("calculated for someone who left")
	}
}
