package server

import (
	"database/sql"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio/internal/wire"
)

// words keeps what the owner added to the dictionary of the spell check. The check itself
// runs in the browser, see web/src/spelling.
type words struct{ db *sql.DB }

// longestWord is in characters. The browser doesn't check longer ones (web/src/editor/marks/spelling.ts).
const longestWord = 60

func newWords(db *sql.DB) (words, error) {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_words (word TEXT PRIMARY KEY NOT NULL)`)
	return words{db}, err
}

func (s words) all() (Words, error) {
	list := Words{Words: []string{}}
	rows, err := s.db.Query(`SELECT word FROM folio_words ORDER BY word`)
	if err != nil {
		return list, err
	}
	defer rows.Close()
	for rows.Next() {
		var word string
		if err := rows.Scan(&word); err != nil {
			return list, err
		}
		list.Words = append(list.Words, word)
	}
	return list, rows.Err()
}

func (s words) change(change WordsChange) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, word := range change.Add {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO folio_words VALUES(?)`, word); err != nil {
			return err
		}
	}
	for _, word := range change.Remove {
		if _, err := tx.Exec(`DELETE FROM folio_words WHERE word=?`, word); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Server) ownWords(w http.ResponseWriter, r *http.Request) {
	list, err := s.words.all()
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, list)
}

func (s *Server) changeWords(w http.ResponseWriter, r *http.Request) {
	var in WordsChange
	if !wire.Read(w, r, &in, 1<<20) {
		return
	}
	for _, word := range append(in.Add[:len(in.Add):len(in.Add)], in.Remove...) {
		if word == "" || utf8.RuneCountInString(word) > longestWord || strings.IndexFunc(word, unicode.IsSpace) >= 0 {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a word")
			return
		}
	}
	if err := s.words.change(in); err != nil {
		problem(w, err)
		return
	}
	s.ownWords(w, r)
}
