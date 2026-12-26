package server

import (
	"context"
	"crypto/ecdh"
	"database/sql"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/cenkalti/backoff/v5"

	"folio/internal/ai"
	"folio/internal/tools"
	"folio/internal/wire"
)

// push sends the notices of the assistant to the devices that want them, with the push
// service of their browser: Web Push, RFC 8030. That service sees when something is sent
// and how long it is. What it says is encrypted for the device (RFC 8291).
//
// A device belongs to a session, so one that was signed out gets nothing.
type push struct {
	db     *sql.DB
	origin string
	// The pair of keys that tells the push services who sends (VAPID, RFC 8292).
	public, private string
	client          *http.Client
}

const pushSchema = `
CREATE TABLE IF NOT EXISTS folio_push_keys (singleton INTEGER PRIMARY KEY CHECK(singleton=1), public TEXT NOT NULL, private TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS folio_push_devices (device TEXT PRIMARY KEY, endpoint TEXT NOT NULL, key TEXT NOT NULL, secret TEXT NOT NULL);`

func newPush(db *sql.DB, origin string) (*push, error) {
	if _, err := db.Exec(pushSchema); err != nil {
		return nil, err
	}
	p := &push{db: db, origin: origin, client: tools.PublicClient(20 * time.Second)}
	p.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if !strings.HasPrefix(origin, "https:") {
		p.origin = "https://localhost" // The library takes anything else for a mail address.
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return nil, err
	}
	if _, err := db.Exec(`INSERT OR IGNORE INTO folio_push_keys VALUES(1,?,?)`, public, private); err != nil {
		return nil, err
	}
	return p, db.QueryRow(`SELECT public,private FROM folio_push_keys`).Scan(&p.public, &p.private)
}

// valid tells whether a browser can have made this.
func (d PushDevice) valid() bool {
	u, err := url.Parse(d.Endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || len(d.Endpoint) > 2048 {
		return false
	}
	key, err := base64.RawURLEncoding.DecodeString(d.Key)
	if err != nil {
		return false
	}
	secret, err := base64.RawURLEncoding.DecodeString(d.Secret)
	if err != nil || len(secret) != 16 {
		return false
	}
	_, err = ecdh.P256().NewPublicKey(key)
	return err == nil
}

// send gives a notice to all devices. It returns when all have it or can't get it.
func (p *push) send(ctx context.Context, n ai.Notice) {
	data, err := json.Marshal(PushMessage{Title: n.Title, Text: n.Text, Path: n.Path})
	if err != nil {
		log.Printf("push: %v", err)
		return
	}
	devices, err := p.devices(ctx)
	if err != nil {
		log.Printf("push: %v", err)
		return
	}
	var all sync.WaitGroup
	for id, device := range devices {
		all.Go(func() {
			_, err := backoff.Retry(ctx, func() (struct{}, error) {
				return struct{}{}, p.sendTo(ctx, id, device, data, n.Lasts)
			}, backoff.WithMaxTries(4), backoff.WithMaxElapsedTime(time.Minute))
			if err != nil && ctx.Err() == nil {
				log.Printf("push: %v", err)
			}
		})
	}
	all.Wait()
}

func (p *push) devices(ctx context.Context) (map[string]PushDevice, error) {
	rows, err := p.db.QueryContext(ctx, `SELECT device,endpoint,key,secret FROM folio_push_devices WHERE device IN (SELECT device FROM folio_sessions WHERE expires>?)`, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := map[string]PushDevice{}
	for rows.Next() {
		var id string
		var d PushDevice
		if err := rows.Scan(&id, &d.Endpoint, &d.Key, &d.Secret); err != nil {
			return nil, err
		}
		list[id] = d
	}
	return list, rows.Err()
}

func (p *push) sendTo(ctx context.Context, id string, d PushDevice, data []byte, lasts time.Duration) error {
	res, err := webpush.SendNotificationWithContext(ctx, data, &webpush.Subscription{
		Endpoint: d.Endpoint, Keys: webpush.Keys{P256dh: d.Key, Auth: d.Secret},
	}, &webpush.Options{
		HTTPClient: p.client, Subscriber: p.origin, VAPIDPublicKey: p.public, VAPIDPrivateKey: p.private,
		TTL: int(lasts.Seconds()), Urgency: webpush.UrgencyHigh,
	})
	if err != nil {
		// The error has the whole address, which is all that it takes to send to the device.
		if failed, ok := errors.AsType[*url.Error](err); ok {
			err = failed.Err
		}
		return err
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode < 300:
		return nil
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
		// The browser doesn't want any more. A new address of the device stays.
		_, err := p.db.Exec(`DELETE FROM folio_push_devices WHERE device=? AND endpoint=?`, id, d.Endpoint)
		return err
	}
	reason, _ := io.ReadAll(io.LimitReader(res.Body, 300))
	err = fmt.Errorf("%s: %s", res.Status, strings.TrimSpace(string(reason)))
	if res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests {
		return backoff.Permanent(err)
	}
	return err
}

func (s *Server) pushKey(w http.ResponseWriter, _ *http.Request) {
	wire.Write(w, http.StatusOK, PushKey{Key: s.push.public})
}

// addPush sends notices to this device from now on.
func (s *Server) addPush(w http.ResponseWriter, r *http.Request) {
	var d PushDevice
	if !wire.Read(w, r, &d, 8192) {
		return
	}
	if !d.valid() {
		wire.Fail(w, http.StatusUnprocessableEntity, "This browser gave no address for notifications.")
		return
	}
	if _, err := s.push.db.Exec(`INSERT OR REPLACE INTO folio_push_devices VALUES(?,?,?,?)`, deviceID(r), d.Endpoint, d.Key, d.Secret); err != nil {
		problem(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) removePush(w http.ResponseWriter, r *http.Request) {
	if _, err := s.push.db.Exec(`DELETE FROM folio_push_devices WHERE device=?`, deviceID(r)); err != nil {
		problem(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
