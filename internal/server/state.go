package server

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"folio/internal/bell"
	"folio/internal/wire"
)

// state keeps how the owner left the app, so that it is the same on the next device: which
// folders are open, where the chat is, how far a note was read, and the settings of the app.
// Only the browser knows what a name and a value mean, see web/src/sync/appState.ts.
//
// The latest choice counts, and not the one that arrives last: a phone that was put away can
// send what it had hours later.
type state struct {
	db      *sql.DB
	changed bell.Bell
}

const (
	// Of a value. The longest one has the places of a few hundred quotes in a PDF.
	longestState = 64 << 10
	// noState is the cursor of a device that doesn't know anything yet.
	noState = -1
)

// A row gets a new cursor with every change, and none is used twice. One without a value
// tells the devices that have it to forget theirs. What belongs to no file or chat has an empty entry.
func newState(db *sql.DB) (*state, error) {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_state (
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,
 entry TEXT NOT NULL,
 name TEXT NOT NULL,
 value TEXT,
 at INTEGER NOT NULL,
 device TEXT NOT NULL,
 UNIQUE(entry,name) ON CONFLICT REPLACE
);
CREATE TRIGGER IF NOT EXISTS folio_state_purged AFTER INSERT ON vault_purged WHEN NEW.id<>'' BEGIN
 DELETE FROM folio_state WHERE entry=NEW.id;
END;`)
	return &state{db: db}, err
}

// after lists what changed since a cursor. One that is ahead comes from before a backup was
// restored, and gets everything.
func (s *state) after(cursor int64) (AppState, error) {
	page := AppState{State: []KeptState{}}
	err := s.db.QueryRow(`SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='folio_state'),0)`).Scan(&page.Cursor)
	if err != nil {
		return page, err
	}
	if cursor > page.Cursor {
		cursor = noState
	}
	// A device that knows nothing has nothing to forget.
	rows, err := s.db.Query(`SELECT cursor,entry,name,value FROM folio_state
		WHERE cursor>?1 AND (?1>=0 OR value IS NOT NULL) ORDER BY cursor`, cursor)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var one KeptState
		var at int64
		if err := rows.Scan(&at, &one.Entry, &one.Name, &one.Value); err != nil {
			return page, err
		}
		page.State = append(page.State, one)
		page.Cursor = max(page.Cursor, at)
	}
	return page, rows.Err()
}

// change takes over what a device chose. The same again changes nothing.
func (s *state) change(device string, changes []StateChange, now time.Time) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Write before reading, even if it is nothing: SQLite can't turn a read into a write
	// once another connection has written in between.
	if _, err := tx.Exec(`UPDATE folio_state SET value=value WHERE FALSE`); err != nil {
		return err
	}
	changed := false
	for _, one := range changes {
		var purged bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM vault_purged WHERE id=?)`, one.Entry).Scan(&purged); err != nil {
			return err
		}
		if purged {
			continue
		}
		var old struct {
			value  *string
			at     int64
			device string
		}
		err := tx.QueryRow(`SELECT value,at,device FROM folio_state WHERE entry=? AND name=?`, one.Entry, one.Name).
			Scan(&old.value, &old.at, &old.device)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if one.Value == old.value || one.Value != nil && old.value != nil && *one.Value == *old.value {
			continue
		}
		value, at, from := one.Value, max(0, now.UnixMilli()-one.Age), device
		// A device sends its own changes in their order, and each takes another time to get here.
		if old.device != device && at < old.at {
			// With a new cursor, the device that sent the older one hears of the later one.
			value, at, from = old.value, old.at, old.device
		}
		if _, err := tx.Exec(`INSERT INTO folio_state(entry,name,value,at,device) VALUES(?,?,?,?,?)`, one.Entry, one.Name, value, at, from); err != nil {
			return err
		}
		changed = true
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if changed {
		s.changed.Ring()
	}
	return nil
}

func (one StateChange) valid() bool {
	return one.Name != "" && len(one.Name) <= longestID && len(one.Entry) <= longestID && one.Age >= 0 &&
		(one.Value == nil || *one.Value != "" && len(*one.Value) <= longestState)
}

func (s *Server) appState(w http.ResponseWriter, r *http.Request) {
	after := int64(noState)
	if query := r.URL.Query(); query.Has("after") {
		var err error
		if after, err = strconv.ParseInt(query.Get("after"), 10, 64); err != nil || after < 0 {
			wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
	}
	page, err := s.state.after(after)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, page)
}

func (s *Server) changeState(w http.ResponseWriter, r *http.Request) {
	var in StateChanges
	if !wire.Read(w, r, &in, 4<<20) {
		return
	}
	for _, one := range in.Changes {
		if !one.valid() {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a state of the app")
			return
		}
	}
	if err := s.state.change(deviceID(r), in.Changes, time.Now()); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
