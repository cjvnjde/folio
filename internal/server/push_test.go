package server

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/ai"
)

// pushService is what a browser's maker runs. It answers with the status.
func pushService(t *testing.T, a *app, status *atomic.Int32) (endpoint string, sent chan *http.Request) {
	t.Helper()
	sent = make(chan *http.Request, 10)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent <- r
		w.WriteHeader(int(status.Load()))
	}))
	t.Cleanup(srv.Close)
	a.handler.(*Server).push.client = srv.Client()
	return srv.URL + "/device", sent
}

func pushDevice(t *testing.T, endpoint string) string {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	secret := make([]byte, 16)
	rand.Read(secret)
	data, err := json.Marshal(PushDevice{
		Endpoint: endpoint, Key: base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()), Secret: base64.RawURLEncoding.EncodeToString(secret),
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestNoticesGoToTheDevicesThatWantThem(t *testing.T) {
	a := newApp(t)
	a.signIn(true)
	var status atomic.Int32
	status.Store(201)
	endpoint, sent := pushService(t, a, &status)
	tell := func() int {
		a.handler.(*Server).push.send(context.Background(), ai.Notice{Title: "Plan", Text: "A secret answer.", Path: "/n/plan", Lasts: time.Hour})
		return len(sent)
	}
	if n := tell(); n != 0 {
		t.Fatalf("%d notices without a device", n)
	}
	var key PushKey
	if err := json.Unmarshal(a.call("GET", "/api/push", "", 200).Body.Bytes(), &key); err != nil || len(key.Key) != 87 {
		t.Fatalf("%q %v", key.Key, err)
	}
	for range 2 { // The browser tells its address again each time that Folio opens.
		a.call("PUT", "/api/push", pushDevice(t, endpoint), 204)
	}
	if n := tell(); n != 1 {
		t.Fatalf("%d notices", n)
	}
	r := <-sent
	if h := r.Header; h.Get("TTL") != "3600" || h.Get("Content-Encoding") != "aes128gcm" || !strings.HasSuffix(h.Get("Authorization"), "k="+key.Key) {
		t.Errorf("%v", h)
	}

	// Who signed out reads nothing any more, and gets notices again after the next sign-in.
	a.call("DELETE", "/api/session", "", 200)
	if n := tell(); n != 0 {
		t.Error("a device that was signed out got a notice")
	}
	a.signIn(true)
	if n := tell(); n != 1 {
		t.Error("the device was forgotten")
	}
	<-sent
	a.call("DELETE", "/api/push", "", 204)
	if n := tell(); n != 0 {
		t.Error("the owner turned them off")
	}
}

func TestADeviceThatIsGoneGetsNoMoreNotices(t *testing.T) {
	a := newApp(t)
	a.signIn(true)
	var status atomic.Int32
	endpoint, sent := pushService(t, a, &status)
	send := func() { a.handler.(*Server).push.send(context.Background(), ai.Notice{Title: "Plan"}) }
	a.call("PUT", "/api/push", pushDevice(t, endpoint), 204)
	// Asking again would not help.
	status.Store(403)
	if send(); len(sent) != 1 {
		t.Errorf("asked %d times", len(sent))
	}
	<-sent
	status.Store(410)
	if send(); len(sent) != 1 {
		t.Errorf("asked %d times", len(sent))
	}
	<-sent
	if send(); len(sent) != 0 {
		t.Error("it is still there")
	}
}

func TestOnlyABrowserGivesAnAddressForNotices(t *testing.T) {
	a := newApp(t)
	a.call("PUT", "/api/push", pushDevice(t, "https://push.example/a"), 401)
	a.signIn(true)
	a.call("PUT", "/api/push", pushDevice(t, "http://push.example/a"), 422)
	a.call("PUT", "/api/push", pushDevice(t, "https://"), 422)
	a.call("PUT", "/api/push", `{"endpoint":"https://push.example/a","key":"AAAA","secret":"AAAA"}`, 422)
	// The address leads into the owner's network.
	a.call("PUT", "/api/push", pushDevice(t, "https://127.0.0.1/a"), 204)
	p := a.handler.(*Server).push
	devices, err := p.devices(context.Background())
	if err != nil || len(devices) != 1 {
		t.Fatal(devices, err)
	}
	for id, d := range devices {
		if err := p.sendTo(context.Background(), id, d, []byte("{}"), time.Hour); err == nil || strings.Contains(err.Error(), "127.0.0.1") {
			t.Errorf("%v", err)
		}
	}
}
