package backup

import (
	"path"
	"regexp"
	"slices"
	"strings"

	"folio/internal/vault"
)

// The vault writes these files and says what is in them. A checkpoint records
// them, and an import reads them from the commits of the remote.
const (
	manifestName = vault.ManifestFile
	threadDir    = vault.ThreadDir
)

type (
	item     = vault.Portable
	manifest = vault.Manifest
)

func threadName(id string) string { return vault.ThreadFile(id) }
func threadID(name string) string {
	id := strings.TrimSuffix(strings.TrimPrefix(name, threadDir), ".json")
	if threadName(id) == name && vault.ValidID(id) {
		return id
	}
	return ""
}

// allowed tells whether a commit may have a file with this path, here and at the
// remote. The manifest lists what the vault has. This second filter keeps out keys,
// databases and leftovers of programs that got into the vault by accident. The owner
// sees what it leaves out, and docs/maintain/git.md describes the names.
func allowed(name string) bool {
	if name == manifestName || threadID(name) != "" {
		return true
	}
	if !harmless(name) {
		return false
	}
	name = strings.ToLower(name)
	base, ext := path.Base(name), path.Ext(name)
	switch ext {
	case ".md":
		return true
	case ".sqlite", ".sqlite3", ".db", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal", ".db-wal", ".db-shm", ".db-journal", ".tmp", ".temp", ".log", ".swp", ".swo", ".bak", ".cache", ".env", ".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx":
		return false
	}
	if strings.HasSuffix(base, "~") || strings.HasPrefix(base, "#") || strings.HasPrefix(base, "session.") {
		return false
	}
	// Programs use these folders, but people have notes with pictures in them as well.
	// Only what looks like a file of a program stays out: one without an extension, as
	// in recovery/blobs, or one that seems to hold a secret.
	shared := slices.ContainsFunc(strings.Split(name, "/"), func(part string) bool {
		switch part {
		case "state", "recovery", "cache", "caches", "tmp", "temp", "sessions", "logs", "chats":
			return true
		}
		return false
	})
	return !shared || ext != "" && !secretFile.MatchString(base)
}

var secretFile = regexp.MustCompile(`passw|secret|credential|token|(private|api)[ _-]?key|id_(rsa|ed25519|ecdsa)`)

// harmless tells whether no part of a path names keys, passwords or packages of
// code. That counts for notes and folders as well.
func harmless(name string) bool {
	if !vault.ValidPath(name) || strings.ContainsAny(name, "\x00\n\r\\") {
		return false
	}
	for part := range strings.SplitSeq(strings.ToLower(name), "/") {
		switch part {
		case "node_modules", "credentials", "secrets", "id_rsa", "id_ed25519", "id_ecdsa", "authorized_keys", "known_hosts":
			return false
		}
		for _, prefix := range []string{"credentials.", "secret.", "secrets.", "password.", "token.", "private_key.", "service-account."} {
			if strings.HasPrefix(part, prefix) {
				return false
			}
		}
	}
	return true
}

// recordable tells whether an entry of the vault may be in the manifest.
func recordable(e vault.Entry) bool {
	if e.Kind == vault.KindFolder {
		return harmless(e.Path)
	}
	return allowed(e.Path)
}

// outermost lists entries by path. A folder ends in a slash and stands for all
// that is in it.
func outermost(entries []item) []string {
	names := make([]string, len(entries))
	for i, e := range entries {
		names[i] = e.Path
		if e.Kind == vault.KindFolder {
			names[i] += "/"
		}
	}
	slices.Sort(names)
	folder := ""
	return slices.DeleteFunc(names, func(name string) bool {
		if folder != "" && strings.HasPrefix(name, folder) {
			return true
		}
		if strings.HasSuffix(name, "/") {
			folder = name
		}
		return false
	})
}
