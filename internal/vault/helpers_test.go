package vault

import (
	"testing"
	"time"
)

func testStore(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func op(id string, kind OpKind, device string, hour int, rev int64) Operation {
	return Operation{OpID: newID(), EntityID: id, DeviceID: device, DeviceSequence: int64(hour), Kind: kind, BaseRevision: rev, EditedAt: time.Date(2025, 3, 1, hour, 0, 0, 0, time.UTC)}
}

func apply(t *testing.T, s *Store, o Operation) Receipt {
	t.Helper()
	r, err := s.Apply(o)
	if err != nil {
		t.Fatalf("%s %s: %v", o.Kind, o.EntityID, err)
	}
	return r
}

func create(t *testing.T, s *Store, id, p, text string) Receipt {
	t.Helper()
	o := op(id, "create", "A", 7, 0)
	o.Path = p
	o.Text = text
	return apply(t, s, o)
}
