package vault

import (
	"folio/internal/links"
)

// referenceCheck finds out which attachments are still in use: by a note, a
// comment, a private chat or another attachment.
type referenceCheck struct {
	*Store
	unused, expired map[string]bool
	mentions        links.Mentions
	texts           *textCheck
	followed        []*item // attachments in use that can refer to others
}

// protectReferences removes the attachments that are in use from unused. It says
// no when it can't find out. Expired are the entries whose time in the trash is
// over, mentioned are files that are in use for another reason, and texts knows what the
// attachments name.
func (s *Store) protectReferences(unused, expired, mentioned map[string]bool, texts *textCheck) (known bool, err error) {
	if !s.canCheckReferences() {
		return false, nil
	}
	c := referenceCheck{Store: s, unused: unused, expired: expired, mentions: links.Mentions{}, texts: texts}
	addMentioned := func() error {
		for id := range mentioned {
			c.keep(id)
		}
		return nil
	}
	for _, step := range []func() error{c.addNames, addMentioned, c.addFormerNames, c.scanNotes, c.scanChats, c.scanFollowed} {
		if len(unused) == 0 {
			break
		}
		if err := step(); err != nil {
			return false, err
		}
	}
	return true, nil
}

// An unreadable or oversize note can still contain links. Defer the asset
// sweep rather than inferring that its attachments are unused.
func (s *Store) canCheckReferences() bool {
	if !s.allRead {
		return false
	}
	for p := range s.blocked {
		if FileKind(p) == KindNote {
			return false
		}
	}
	return true
}

func (c *referenceCheck) addNames() error {
	for id := range c.unused {
		if p := c.items[id].Path; len(c.index.inbound[id]) > 0 || c.isPageIcon(p) || isOwnIcon(p) {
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
	page := iconPage(p)
	return c.items[page] != nil && !c.expired[page]
}

func (c *referenceCheck) addFormerNames() error {
	return c.formerNames(c.unused, c.mentions.Add)
}

func (c *referenceCheck) keep(id string) {
	if c.unused[id] {
		delete(c.unused, id)
		c.follow(c.items[id])
	}
}

// Follow attachments from retained roots only. An unreferenced page or paper
// and its figures, or an edited picture and its original, can then
// disappear in the same sweep.
func (c *referenceCheck) follow(h *item) {
	if namesFiles(h.Path) || canBeEdited(h.Path) {
		c.followed = append(c.followed, h)
	}
}

func (c *referenceCheck) scanNotes() error {
	for id, h := range c.items {
		if h.Kind == KindNote && !c.expired[id] {
			scanNote(c.mentions, h, c.keep)
		}
	}
	return nil
}

func (c *referenceCheck) scanChats() error {
	chats, err := hasChats(c.db)
	if err != nil || !chats {
		return err
	}
	// The answers that are still being written, and what they leave to be saved, name
	// their pictures too. A question is in ai_turns only when its answer is there. It
	// can wait for days before that, when the run failed and the owner has not let it go
	// on yet.
	rows, err := c.db.Query(`SELECT document_id,prompt,reply FROM ai_turns
		UNION ALL SELECT '',step,'' FROM ai_steps UNION ALL SELECT '',changes,'' FROM ai_unsaved
		UNION ALL SELECT '',COALESCE(request->>'$.prompt',''),'' FROM ai_runs
		UNION ALL SELECT '',COALESCE(request->>'$.prompt',''),'' FROM ai_next
		UNION ALL SELECT '',prompt,'' FROM ai_added`)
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
	if err := rows.Err(); err != nil {
		return err
	}
	return c.scanShown()
}

// scanShown keeps the files that a chat has without naming them: the pictures that the
// assistant made, below its answer, what it downloaded, and those with the passages of a
// question.
func (c *referenceCheck) scanShown() error {
	rows, err := c.db.Query(`SELECT document_id,COALESCE(made.value->>'$.picture.id',made.value->>'$.saved') file FROM ai_turns,json_each(activity) made WHERE file<>''
		UNION ALL SELECT document_id,passage.value->>'$.file' file FROM ai_turns,json_each(passages) passage WHERE file<>''
		UNION ALL SELECT '',passage.value->>'$.file' file FROM ai_runs,json_each(request,'$.passages') passage WHERE file<>''
		UNION ALL SELECT '',passage.value->>'$.file' file FROM ai_next,json_each(request,'$.passages') passage WHERE file<>''`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, file string
		if err := rows.Scan(&id, &file); err != nil {
			return err
		}
		if !c.expired[id] {
			c.keep(file)
		}
	}
	return rows.Err()
}

func (c *referenceCheck) scanFollowed() error {
	for len(c.followed) > 0 && len(c.unused) > 0 {
		h := c.followed[len(c.followed)-1]
		c.followed = c.followed[:len(c.followed)-1]
		if err := c.scanFile(h); err != nil {
			return err
		}
	}
	return nil
}

func (c *referenceCheck) scanFile(h *item) error {
	if canBeEdited(h.Path) {
		id, err := c.originalOf(h.Hash)
		if err == nil {
			c.keep(id)
		}
		return err
	}
	ids, err := c.texts.in(textKeyOf(h.Path, h.Hash))
	for _, id := range ids {
		c.keep(id)
	}
	return err
}
