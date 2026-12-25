package server

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/wire"
)

// dictionaries keeps the ones that the owner uploaded for the spell check, for languages that
// Folio doesn't bring along. Only the browser reads them, see web/src/spelling.
type dictionaries struct{ db *sql.DB }

const (
	// The largest that are around have about 10 MB.
	dictionaryLimit       = 64 << 20
	longestDictionaryName = 60
)

func newDictionaries(db *sql.DB) (dictionaries, error) {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_dictionaries (
		id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, rules TEXT NOT NULL, words TEXT NOT NULL)`)
	return dictionaries{db}, err
}

func (s dictionaries) all() ([]Dictionary, error) {
	list := []Dictionary{}
	rows, err := s.db.Query(`SELECT id, name FROM folio_dictionaries ORDER BY name COLLATE NOCASE, id`)
	if err != nil {
		return list, err
	}
	defer rows.Close()
	for rows.Next() {
		var d Dictionary
		if err := rows.Scan(&d.ID, &d.Name); err != nil {
			return list, err
		}
		list = append(list, d)
	}
	return list, rows.Err()
}

// add gives the same files the same ID, so an upload can be repeated, and a browser can keep
// the files of an ID for good. A new name takes the place of the old one.
func (s dictionaries) add(d NewDictionary) (Dictionary, error) {
	id := digest(d.Rules + "\x00" + d.Words)[:32]
	_, err := s.db.Exec(`INSERT INTO folio_dictionaries VALUES(?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET name=excluded.name`, id, d.Name, d.Rules, d.Words)
	return Dictionary{ID: id, Name: d.Name}, err
}

func (s *Server) listDictionaries(w http.ResponseWriter, r *http.Request) {
	list, err := s.dictionaries.all()
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, list)
}

func (s *Server) dictionary(w http.ResponseWriter, r *http.Request) {
	var files DictionaryFiles
	err := s.dictionaries.db.QueryRow(`SELECT rules, words FROM folio_dictionaries WHERE id=?`, r.PathValue("id")).
		Scan(&files.Rules, &files.Words)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, http.StatusNotFound, "This dictionary was removed")
		return
	}
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, files)
}

func (s *Server) addDictionary(w http.ResponseWriter, r *http.Request) {
	http.NewResponseController(w).SetReadDeadline(time.Now().Add(uploadTime))
	var in NewDictionary
	if !wire.Read(w, r, &in, dictionaryLimit) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > longestDictionaryName || in.Rules == "" || in.Words == "" {
		wire.Fail(w, http.StatusUnprocessableEntity, "Not a dictionary with a name")
		return
	}
	added, err := s.dictionaries.add(in)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, added)
}

func (s *Server) removeDictionary(w http.ResponseWriter, r *http.Request) {
	if _, err := s.dictionaries.db.Exec(`DELETE FROM folio_dictionaries WHERE id=?`, r.PathValue("id")); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
