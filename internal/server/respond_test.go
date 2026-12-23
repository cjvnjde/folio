package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"syscall"
	"testing"

	"folio/internal/vault"
)

// The browser sets a change aside when the server turns it down, and sends it
// again after a fault.
func TestOnlyARejectedChangeIsTheClientsFault(t *testing.T) {
	store, err := vault.Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	_, rejected := store.Apply(vault.Operation{OpID: "o", DeviceID: "d", EntityID: "e", Kind: vault.OpKindCreate, Path: "../up.md"})
	_, missing := store.Apply(vault.Operation{OpID: "o", DeviceID: "d", EntityID: "e", Kind: vault.OpKindEdit})
	for _, tc := range []struct {
		err  error
		want int
	}{
		{missing, http.StatusNotFound},
		{vault.ErrStale, http.StatusConflict},
		{rejected, http.StatusUnprocessableEntity},
		{errDevice, http.StatusUnprocessableEntity},
		{fmt.Errorf("write: %w", syscall.ENOSPC), http.StatusInternalServerError},
		{fmt.Errorf("database is locked"), http.StatusInternalServerError},
	} {
		if got, message := problemDetails(tc.err); got != tc.want {
			t.Errorf("%v: got %d %q, want %d", tc.err, got, message, tc.want)
		}
	}
}
