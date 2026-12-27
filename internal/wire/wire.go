// Package wire is the JSON that the server and the browser exchange: how a
// request is read, how a response is written and the bodies every route shares.
//
// The other bodies live with the code that fills them in:
//
//   - internal/vault/types.go: notes, folders, attachments, operations
//   - internal/server/wire.go: sessions, sync and the other browser routes
//   - internal/ai/wire.go: the assistant
//   - internal/tools/wire.go: the canvas that a tool reads or changes
//   - internal/backup/wire.go: the Git status
package wire

import (
	"bytes"
	"compress/gzip"
	"encoding/json/v2"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"
	"sync"
)

// Failure is the body of every error response.
type Failure struct {
	// Error is a message the browser can show as it is.
	Error string `json:"error"`
}

// Ack is the body of a successful request that has nothing else to say.
type Ack struct {
	OK bool `json:"ok" tstype:"true"`
}

// Write sends v as the JSON body of a response.
func Write(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		log.Print("answer: ", err)
		status, body = http.StatusInternalServerError, []byte(`{"error":"Internal server error"}`)
	}
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	if _, ok := w.(packing); ok {
		h.Set("Vary", "Accept-Encoding")
		if len(body) >= worthPacking {
			body = pack(body)
			h.Set("Content-Encoding", "gzip")
			h.Set("Content-Length", strconv.Itoa(len(body)))
		}
	}
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// Packing lets Write compress its answer with gzip, for a browser that can read
// that. Whatever a handler writes itself, such as a stream or a file, stays as it is.
func Packing(w http.ResponseWriter) http.ResponseWriter { return packing{w} }

type packing struct{ http.ResponseWriter }

// Unwrap is for http.ResponseController, and ReadFrom keeps files on the short way from
// the disk to the network.
func (p packing) Unwrap() http.ResponseWriter { return p.ResponseWriter }
func (p packing) ReadFrom(from io.Reader) (n int64, err error) {
	return io.Copy(p.ResponseWriter, from)
}

const (
	// Less than this fits into one network packet anyway.
	worthPacking = 1400
	// More than this is a list of files, where a higher level takes twice the time and
	// saves next to nothing. In a text it saves a tenth.
	long = 256 << 10
)

// A writer has a large state, so it is used again.
var texts, lists = writers(5), writers(gzip.BestSpeed)

func writers(level int) *sync.Pool {
	return &sync.Pool{New: func() any {
		w, err := gzip.NewWriterLevel(nil, level)
		if err != nil {
			panic(err)
		}
		return w
	}}
}

func pack(body []byte) []byte {
	pool := texts
	if len(body) > long {
		pool = lists
	}
	w := pool.Get().(*gzip.Writer)
	defer pool.Put(w)
	var out bytes.Buffer
	w.Reset(&out)
	// A buffer takes everything.
	_, _ = w.Write(body)
	_ = w.Close()
	return out.Bytes()
}

// Fail sends an error response.
func Fail(w http.ResponseWriter, status int, message string) {
	Write(w, status, Failure{Error: message})
}

// Read decodes a JSON request body of at most limit bytes into v. A body it
// cannot use is answered here, and Read returns false.
//
// An unknown member is an error: a browser that sends what this server does
// not understand should hear about it, not lose the data silently.
func Read(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	err := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, limit), v, json.RejectUnknownMembers(true))
	if err == nil {
		return true
	}
	if _, large := errors.AsType[*http.MaxBytesError](err); large {
		Fail(w, http.StatusRequestEntityTooLarge, "Request is too large")
	} else {
		Fail(w, http.StatusBadRequest, "Invalid request")
	}
	return false
}
