package vault

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestOneProcessWritesToAVolume(t *testing.T) {
	dir := t.TempDir()
	first, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	if _, err := lockVolume(data, 0); err == nil || !strings.Contains(err.Error(), dir) {
		t.Fatalf("a second process got the volume: %v", err)
	}
	// A restart begins before the old process has finished.
	closed := make(chan error)
	go func() {
		time.Sleep(200 * time.Millisecond)
		closed <- first.Close()
	}()
	second := testStore(t, dir)
	if err := <-closed; err != nil {
		t.Fatal(err)
	}
	create(t, second, "n", "note.md", "saved")
}
