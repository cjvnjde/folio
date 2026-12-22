package server

import (
	"encoding/json/v2"
	"errors"
	"net/http"

	"folio/internal/vault"
	"folio/internal/wire"
)

// decode reads a JSON request body of at most limit bytes into v. On a
// body it cannot use it answers the request and returns false.
//
// An unknown member is an error: a browser that sends what this server
// does not understand should hear about it, not lose the data silently.
func decode(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	if json.UnmarshalRead(http.MaxBytesReader(w, r.Body, limit), v, json.RejectUnknownMembers(true)) != nil {
		wire.Fail(w, http.StatusBadRequest, "Invalid request or size limit exceeded")
		return false
	}
	return true
}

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
