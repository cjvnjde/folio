package server

import (
	"errors"
	"log"
	"net/http"

	"folio/internal/vault"
	"folio/internal/wire"
)

// errDevice turns down an operation of another device than the one that sent it.
var errDevice = errors.New("device mismatch")

// problem answers a request that the vault could not do.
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
	case errors.Is(err, vault.ErrRejected), errors.Is(err, errDevice):
		return http.StatusUnprocessableEntity, "Operation rejected: " + err.Error()
	default:
		// Nothing is wrong with the request. The browser keeps its changes and
		// sends them again.
		log.Print("vault: ", err)
		return http.StatusInternalServerError, "The server could not read or write the vault. Its log says why."
	}
}
