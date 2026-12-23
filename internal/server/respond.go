package server

import (
	"errors"
	"net/http"

	"folio/internal/vault"
	"folio/internal/wire"
)

// problem answers a request that the vault turned down.
func problem(w http.ResponseWriter, err error) {
	status, message := problemDetails(err)
	wire.Fail(w, status, message)
}

func problemDetails(err error) (int, string) {
	switch {
	case errors.Is(err, vault.ErrNotFound):
		return http.StatusNotFound, "Item not found"
	case errors.Is(err, vault.ErrStale):
		return http.StatusConflict, "Revision changed"
	default:
		return http.StatusUnprocessableEntity, "Operation rejected: " + err.Error()
	}
}
