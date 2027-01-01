package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"slices"
	"strings"
)

// A picture stays in the chat like every other part of it: what the owner sent along, and
// what a tool showed. It is a copy of what the model saw, so it is still the same when the
// file changed or is gone. A transcript has only the hash of it, and each picture is
// there once, however many messages have it.
const seenSchema = `
CREATE TABLE IF NOT EXISTS ai_pictures (
 hash TEXT PRIMARY KEY,
 type TEXT NOT NULL,
 data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_seen (
 request_id TEXT NOT NULL,
 hash TEXT NOT NULL,
 PRIMARY KEY(request_id,hash)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ai_seen_pictures ON ai_seen(hash);
CREATE TRIGGER IF NOT EXISTS ai_seen_in_turn AFTER DELETE ON ai_turns BEGIN
 DELETE FROM ai_seen WHERE request_id=OLD.request_id;
END;
CREATE TRIGGER IF NOT EXISTS ai_seen_in_attempt AFTER DELETE ON ai_attempts BEGIN
 DELETE FROM ai_seen WHERE request_id=OLD.request_id;
END;
CREATE TRIGGER IF NOT EXISTS ai_seen_no_more AFTER DELETE ON ai_seen WHEN NOT EXISTS(SELECT 1 FROM ai_seen WHERE hash=OLD.hash) BEGIN
 DELETE FROM ai_pictures WHERE hash=OLD.hash;
END;`

// What stands in a transcript in place of a picture, before its hash.
const keptPicture = "folio:"

const (
	toMakeRoom  = "Not shown any more, to make room. Look at it again if you need it."
	pictureGone = "Not there any more."
	inBrief     = "A picture."
	cannotSee   = "you can't see pictures."
)

// pictures are the data URLs of a message.
func (m message) pictures() (urls []string) {
	parts, _ := m.Content.([]contentPart)
	for _, part := range parts {
		if part.ImageURL != nil {
			urls = append(urls, part.ImageURL.URL)
		}
	}
	return urls
}

// text is what stands before the pictures of a message.
func (m message) text() string {
	switch content := m.Content.(type) {
	case string:
		return content
	case []contentPart:
		return content[0].Text
	}
	return ""
}

// pictureBytes is how large the pictures of a message are.
func (m message) pictureBytes() (size int) {
	for _, url := range m.pictures() {
		_, data, _ := strings.Cut(url, ";base64,")
		size += len(strings.TrimRight(data, "=")) * 3 / 4
	}
	return size
}

// unsee puts a remark in place of the pictures of a message, and tells whether it had some.
func (m *message) unsee(remark string) bool {
	if len(m.pictures()) == 0 {
		return false
	}
	text := m.text()
	if jsontext.Value(text).IsValid() {
		m.Content = withField(text, "pictures", remark) // It is a message of the owner.
	} else {
		m.Content = text + " (" + remark + ")"
	}
	m.view = nil
	return true
}

// typed gives the parts of messages from the database their type.
func typed(messages []message) error {
	for i := range messages {
		if list, ok := messages[i].Content.([]any); ok {
			data, err := json.Marshal(list)
			if err != nil {
				return err
			}
			var parts []contentPart
			if err := json.Unmarshal(data, &parts); err != nil {
				return err
			}
			messages[i].Content = parts
		}
	}
	return nil
}

// album has the pictures of messages by their hash, as data URLs.
type album map[string]string

// take gives the messages as they are saved, with the hashes of their pictures.
func (a album) take(messages []message) []message {
	messages = slices.Clone(messages)
	for i, m := range messages {
		if len(m.pictures()) == 0 {
			continue
		}
		parts := slices.Clone(m.Content.([]contentPart))
		for j := range parts {
			if parts[j].ImageURL != nil {
				url := parts[j].ImageURL.URL
				sum := sha256.Sum256([]byte(url))
				hash := hex.EncodeToString(sum[:])
				a[hash], parts[j].ImageURL = url, &imageContent{keptPicture + hash}
			}
		}
		messages[i].Content = parts
	}
	return messages
}

// save keeps the pictures of a turn or an attempt, which is saved already. It can be gone
// again with its note.
func (a album) save(tx *sql.Tx, request string) error {
	const there = ` WHERE EXISTS(SELECT 1 FROM ai_turns WHERE request_id=?) OR EXISTS(SELECT 1 FROM ai_attempts WHERE request_id=?)`
	for hash, url := range a {
		mime, encoded, _ := strings.Cut(strings.TrimPrefix(url, "data:"), ";base64,")
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ai_pictures(hash,type,data) SELECT ?,?,?`+there, hash, mime, data, request, request); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ai_seen(request_id,hash) SELECT ?,?`+there, request, hash, request, request); err != nil {
			return err
		}
	}
	return nil
}

// showAgain puts the pictures back into messages from the database.
func (s *Service) showAgain(ctx context.Context, messages []message) error {
	if err := typed(messages); err != nil {
		return err
	}
	for i := range messages {
		parts, _ := messages[i].Content.([]contentPart)
		for j := range parts {
			if parts[j].ImageURL == nil {
				continue
			}
			var mime string
			var data []byte
			err := s.db.QueryRowContext(ctx, `SELECT type,data FROM ai_pictures WHERE hash=?`, strings.TrimPrefix(parts[j].ImageURL.URL, keptPicture)).Scan(&mime, &data)
			if errors.Is(err, sql.ErrNoRows) {
				messages[i].unsee(pictureGone)
				break
			}
			if err != nil {
				return err
			}
			parts[j].ImageURL = &imageContent{dataURL(mime, data)}
		}
	}
	return nil
}

// seen are the messages with pictures that the model gets before the latest one of the
// owner, the oldest first.
func (w *work) seen() (list []*message) {
	add := func(messages []message) {
		for i := range messages {
			if len(messages[i].pictures()) > 0 {
				list = append(list, &messages[i])
			}
		}
	}
	for _, t := range w.earlier {
		if t.summary == "" {
			add(t.transcript)
		}
	}
	add(w.attempt.messages)
	return list
}

// maxShownToolPictures caps how many tool-returned images stay visible in
// context at once (user-uploaded photos are not counted). Evicting in batches
// down to enoughToolPictures avoids breaking prompt caching on every step, and
// save_file still finds evicted MCP pictures in w.received.
const (
	maxShownToolPictures = 12
	enoughToolPictures   = 6
)

func isToolPictureMessage(m message) bool {
	return len(m.pictures()) > 0 && !jsontext.Value(m.text()).IsValid()
}

// fewerPictures takes out the oldest pictures when they get too much for one request, and
// for good. It goes far below the limit, because the provider has to read everything after
// the first change again.
func (s *Service) fewerPictures(ctx context.Context, w *work) error {
	size := (message{Content: w.media}).pictureBytes()
	toolPics := 0
	for _, m := range w.seen() {
		size += m.pictureBytes()
		if isToolPictureMessage(*m) {
			toolPics += len(m.pictures())
		}
	}
	for _, m := range w.views() {
		size += m.pictureBytes()
		toolPics += len(m.pictures())
	}
	overBytes := size > shownBytes
	overCount := toolPics > maxShownToolPictures
	if !overBytes && !overCount {
		return nil
	}
	const enough = shownBytes / 4 * 3
	needBytes := func() bool { return overBytes && size > enough }
	needCount := func() bool { return overCount && toolPics > enoughToolPictures }
	all := size
	for _, t := range w.earlier {
		before := size
		for i := range t.transcript {
			m := &t.transcript[i]
			if t.summary != "" {
				break
			}
			isTool := isToolPictureMessage(*m)
			evictForBytes := needBytes() || (overBytes && before > size)
			evictForCount := isTool && needCount()
			if !evictForBytes && !evictForCount {
				continue
			}
			if n := len(m.pictures()); n > 0 {
				size -= m.pictureBytes()
				if isTool {
					toolPics -= n
				}
				m.unsee(toMakeRoom)
			}
		}
		if overBytes && before > size {
			if err := s.forgetPictures(ctx, t.id); err != nil {
				return err
			}
		}
	}
	// The run itself saves these.
	for i := range w.attempt.messages {
		m := &w.attempt.messages[i]
		isTool := isToolPictureMessage(*m)
		if !needBytes() && !(isTool && needCount()) {
			continue
		}
		if n := len(m.pictures()); n > 0 {
			size -= m.pictureBytes()
			if isTool {
				toolPics -= n
			}
			m.unsee(toMakeRoom)
		}
	}
	if size < all {
		w.withoutRepeats()
	}
	// The model has not looked yet at what its latest calls showed.
	latest := len(w.toolHistory) - 1
	for latest > 0 && len(w.toolHistory[latest].ToolCalls) == 0 {
		latest--
	}
	for i := range w.toolHistory {
		m := &w.toolHistory[i]
		if (!needBytes() && !needCount()) || (i > latest && size <= shownBytes) {
			break
		}
		if m.view != nil {
			if n := len(m.pictures()); n > 0 {
				size -= m.pictureBytes()
				toolPics -= n
				m.unsee(toMakeRoom)
			}
		}
	}
	return nil
}

// forgetPictures takes the pictures out of a turn.
func (s *Service) forgetPictures(ctx context.Context, request string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return errHistory
	}
	defer tx.Rollback()
	var transcript, raw string
	if err := tx.QueryRow(`SELECT transcript,sent FROM ai_turns WHERE request_id=?`, request).Scan(&transcript, &raw); err != nil {
		return errHistory
	}
	var messages []message
	var was sent
	if json.Unmarshal([]byte(transcript), &messages) != nil || raw != "" && json.Unmarshal([]byte(raw), &was) != nil {
		return errHistory
	}
	for _, list := range [][]message{messages, was.Messages} {
		if err := typed(list); err != nil {
			return errHistory
		}
		for i := range list {
			list[i].unsee(toMakeRoom)
		}
	}
	kept, err := json.Marshal(messages)
	if err != nil {
		return errHistory
	}
	if raw != "" {
		data, err := json.Marshal(was)
		if err != nil {
			return errHistory
		}
		raw = string(data)
	}
	for _, change := range []struct {
		query string
		args  []any
	}{
		{`UPDATE ai_turns SET transcript=?, sent=? WHERE request_id=?`, []any{string(kept), raw, request}},
		{`DELETE FROM ai_seen WHERE request_id=?`, []any{request}},
	} {
		if _, err := tx.Exec(change.query, change.args...); err != nil {
			return errHistory
		}
	}
	if tx.Commit() != nil {
		return errHistory
	}
	return nil
}
