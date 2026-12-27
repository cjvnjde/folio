package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"testing"
	"time"
)

func TestStopEndsAnUploadThatIsStillArriving(t *testing.T) {
	addr := freeAddress(t)
	arriving, ended := make(chan struct{}), make(chan struct{})
	upload := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(arriving)
		io.Copy(io.Discard, r.Body)
		close(ended)
	})
	ctx, stop := context.WithCancel(t.Context())
	stopped := make(chan error, 1)
	go func() { stopped <- listen(ctx, addr, upload, 50*time.Millisecond) }()

	conn, err := net.Dial("tcp", addr)
	for ; err != nil; conn, err = net.Dial("tcp", addr) {
		time.Sleep(time.Millisecond)
	}
	defer conn.Close()
	io.WriteString(conn, "POST / HTTP/1.1\r\nHost: folio\r\nContent-Length: 100\r\n\r\nthe first bytes")
	<-arriving
	stop()
	if err := <-stopped; err != nil {
		t.Fatal(err)
	}
	<-ended
}
