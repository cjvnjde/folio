package vault

import (
	"io"
	"slices"
)

// Subscribe returns a channel that gets a value after changes. Several changes
// can share one. Call the function to stop.
func (s *Store) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	s.subscribers[ch] = struct{}{}
	s.mu.Unlock()
	return ch, func() { s.mu.Lock(); delete(s.subscribers, ch); s.mu.Unlock() }
}

// Tree lists all entries with those in the trash, and the cursor of this state.
func (s *Store) Tree() ([]Entry, int64) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Entry, 0, len(s.items))
	for _, h := range s.items {
		out = append(out, h.Entry)
	}
	SortEntries(out)
	return out, s.cursor
}

// Lookup returns only catalog metadata, including tombstones, without opening
// an attachment or copying note contents and discussions.
func (s *Store) Lookup(id string) (Entry, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.items[id]
	if h == nil {
		return Entry{}, false
	}
	return h.Entry, true
}

// Read returns an entry that is not in the trash. Only a note has a text.
func (s *Store) Read(id string) (Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.document(id, false)
}

// Trashed returns an entry that is in the trash, as Read does for all others. The links
// of a note are still those from when it went there.
func (s *Store) Trashed(id string) (Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.document(id, true)
}

func (s *Store) document(id string, deleted bool) (Document, error) {
	h := s.items[id]
	if h == nil || h.Deleted != deleted {
		return Document{}, ErrNotFound
	}
	threads := make([]Thread, len(h.Threads))
	copy(threads, h.Threads)
	for i := range threads {
		threads[i].Messages = slices.Clone(threads[i].Messages)
	}
	return Document{h.Entry, h.Text, threads}, nil
}

// Content is what a file has in it.
type Content interface {
	io.ReadSeeker
	io.ReaderAt
	io.Closer
}

// Stored opens the copy of a file's content that Folio keeps, by its hash.
func (s *Store) Stored(hash string) (Content, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	f, err := s.blobs.Open(hash)
	if err != nil {
		return nil, err
	}
	return f, nil
}

// Asset opens the content of an attachment.
func (s *Store) Asset(id string) (Content, Entry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.items[id]
	if h == nil || h.Deleted || h.Kind != KindAsset {
		return nil, Entry{}, ErrNotFound
	}
	// Use the matching immutable snapshot even if a terminal editor is
	// concurrently replacing the working file, or a journal awaits recovery.
	f, err := s.blobs.Open(h.Hash)
	if err != nil {
		return nil, h.Entry, err
	}
	return f, h.Entry, nil
}

// AssetVersion opens the content that an attachment had in one of its versions, also
// while it is in the trash.
func (s *Store) AssetVersion(id string, revision int64) (Content, Entry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h, _, err := s.revision(id, revision)
	if err != nil {
		return nil, Entry{}, err
	}
	if h.Kind != KindAsset {
		return nil, Entry{}, ErrNotFound
	}
	f, err := s.blobs.Open(h.Hash)
	if err != nil {
		return nil, Entry{}, err
	}
	return f, h.Entry, nil
}
