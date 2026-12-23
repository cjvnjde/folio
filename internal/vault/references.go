package vault

import (
	"path"
	"strings"

	"folio/internal/links"
)

// referenceCheck finds out which of the attachments that no note links to are
// still in use: by raw HTML, a comment, a private chat or another attachment.
type referenceCheck struct {
	*Store
	unused, expired map[string]bool
	mentions        links.Mentions
	markup          []*item // attachments in use that can refer to others
}

// protectReferences removes the attachments that are in use from unused.
// Expired are the entries whose time in the trash is over.
func (s *Store) protectReferences(unused, expired map[string]bool) error {
	if !s.canCheckReferences() {
		clear(unused)
		return nil
	}
	c := referenceCheck{Store: s, unused: unused, expired: expired, mentions: links.Mentions{}}
	for _, step := range []func() error{c.addNames, c.addFormerNames, c.scanNotes, c.scanChats, c.scanMarkup} {
		if len(unused) == 0 {
			return nil
		}
		if err := step(); err != nil {
			return err
		}
	}
	return nil
}

// An unreadable or oversize note can still contain links. Defer the asset
// sweep rather than inferring that its attachments are unused.
func (s *Store) canCheckReferences() bool {
	if !s.allRead {
		return false
	}
	for p := range s.blocked {
		if fileKind(p) == KindNote {
			return false
		}
	}
	return true
}

func (c *referenceCheck) addNames() error {
	for id := range c.unused {
		if p := c.items[id].Path; len(c.index.inbound[id]) > 0 || c.isPageIcon(p) {
			delete(c.unused, id)
		} else {
			c.mentions.Add(id, p)
		}
	}
	for id, h := range c.items {
		if h.Kind == KindAsset && !c.unused[id] && !c.expired[id] {
			c.follow(h)
		}
	}
	return nil
}

func (c *referenceCheck) isPageIcon(p string) bool {
	name, icon := strings.CutPrefix(p, "assets/page-icons/")
	page, png := strings.CutSuffix(name, ".png")
	return icon && png && c.items[page] != nil && !c.expired[page]
}

// Trash and raw HTML aren't rewritten by the normal move index.
// Include old filenames so those links still protect a renamed asset.
func (c *referenceCheck) addFormerNames() error {
	rows, err := c.db.Query(`SELECT DISTINCT id,path FROM vault_paths WHERE path<>'' AND id IN (SELECT id FROM vault_retention)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p string
		if err := rows.Scan(&id, &p); err != nil {
			return err
		}
		if c.unused[id] && path.Base(c.items[id].Path) != path.Base(p) {
			c.mentions.Add(id, p)
		}
	}
	return rows.Err()
}

func (c *referenceCheck) keep(id string) {
	if c.unused[id] {
		delete(c.unused, id)
		c.follow(c.items[id])
	}
}

// Follow markup attachments from retained roots only. An unreferenced
// HTML page and its resources can then disappear in the same sweep.
func (c *referenceCheck) follow(h *item) {
	switch strings.ToLower(path.Ext(h.Path)) {
	case ".html", ".htm", ".xhtml", ".svg", ".css", ".xml", ".mdx", ".txt":
		c.markup = append(c.markup, h)
	}
}

func (c *referenceCheck) scanNotes() error {
	for id, h := range c.items {
		if h.Kind != KindNote || c.expired[id] {
			continue
		}
		c.mentions.Scan(h.Text, c.keep)
		for _, thread := range h.Threads {
			c.mentions.Scan(thread.Quote, c.keep)
			for _, message := range thread.Messages {
				c.mentions.Scan(message.Text, c.keep)
			}
		}
	}
	return nil
}

func (c *referenceCheck) scanChats() error {
	chats, err := hasChats(c.db)
	if err != nil || !chats {
		return err
	}
	rows, err := c.db.Query(`SELECT document_id,prompt,reply FROM ai_turns`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, prompt, reply string
		if err := rows.Scan(&id, &prompt, &reply); err != nil {
			return err
		}
		if !c.expired[id] {
			c.mentions.Scan(prompt, c.keep)
			c.mentions.Scan(reply, c.keep)
		}
	}
	return rows.Err()
}

func (c *referenceCheck) scanMarkup() error {
	for len(c.markup) > 0 && len(c.unused) > 0 {
		h := c.markup[len(c.markup)-1]
		c.markup = c.markup[:len(c.markup)-1]
		file, err := c.blobs.Open(h.Hash)
		if err != nil {
			return err
		}
		err = c.mentions.ScanReader(file, c.keep)
		file.Close()
		if err != nil {
			return err
		}
	}
	return nil
}
