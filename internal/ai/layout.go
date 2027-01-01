package ai

import (
	"strings"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// newSize is a requested size change that follows its block across edits in the same run.
type newSize struct {
	tools.Span // of the text that names the block, in the text as it is now
	quote      string
	layout     vault.BlockLayout
	seed       string
}

// follow keeps a new size on its block after edits of the text before, which led to
// the text now. It tells whether the block is still there.
func (s *newSize) follow(edits []tools.Edit, now string) bool {
	from, to := s.From, s.To
	above, inside := 0, 0
	within := true
	for _, e := range edits {
		grown := len(e.Text) - (e.To - e.From)
		switch {
		case e.To <= s.From:
			above += grown
		case e.From < s.To:
			inside += grown
			within = within && s.From <= e.From && e.To <= s.To
			from, to = min(from, e.From), max(to, e.To)
		}
	}
	from, to = from+above, to+above+inside
	part := now[from:to]
	if at := strings.Index(part, s.quote); at >= 0 && at == strings.LastIndex(part, s.quote) {
		s.Span = tools.Span{From: from + at, To: from + at + len(s.quote)}
		return true
	}
	s.Span, s.quote = tools.Span{From: from, To: to}, part
	return within && strings.TrimSpace(part) != ""
}

// computeSizes resolves all staged size changes for one note against its final draft text.
func (c *changes) computeSizes(id string) []vault.KeptSize {
	list := c.sizes[id]
	if len(list) == 0 {
		return nil
	}
	d := c.drafts[id]
	if d == nil {
		return nil
	}
	existing, err := c.docs.EntrySizes(id)
	if err != nil {
		return nil
	}
	var out []vault.KeptSize
	for _, s := range list {
		kept, changed, err := tools.ComputeSize(c.staged, d.Document, s.Span, s.layout, existing, s.seed)
		if err != nil || !changed {
			continue
		}
		existing = tools.ApplyKept(existing, kept)
		out = append(out, kept)
	}
	return out
}

// resized are the new sizes for the open page as the browser counts, in the text with all edits.
// Each also carries the server-computed KeptSize as a fallback when the note is no longer open.
func (c *changes) resized() []ProposedEdit {
	list := c.sizes[c.page]
	if len(list) == 0 {
		return nil
	}
	d := c.drafts[c.page]
	if d == nil {
		return nil
	}
	existing, _ := c.docs.EntrySizes(c.page)
	var out []ProposedEdit
	for _, s := range list {
		from := offset.UTF16(d.Text[:s.From])
		edit := ProposedEdit{
			Layout: &s.layout, From: from, To: from + offset.UTF16(s.quote), Expected: s.quote, Replacement: s.quote,
		}
		if kept, changed, err := tools.ComputeSize(c.staged, d.Document, s.Span, s.layout, existing, s.seed); err == nil && changed {
			existing = tools.ApplyKept(existing, kept)
			edit.Size = &kept
		}
		out = append(out, edit)
	}
	return out
}
