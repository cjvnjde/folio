package ai

import (
	"context"
	"maps"
	"slices"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
)

// What the assistant writes into a note has its sources like an answer, with their exact
// words in the title of the link. An answer shows what Folio found out about them. A note
// is only its text, so there the words have to be right: the model is asked about those
// that Folio doesn't find, and in the end only a plain link is left of them.

// proofs are what became of the words that the run cites in notes.
type proofs struct {
	prove  func(ctx context.Context, note string, cited []links.Citation) []Source
	proven map[proof]SourceCheck
}

type proof struct{ note, target, quote string }

// unproven is a source in a note without its words.
type unproven struct {
	links.Citation
	note  string
	check SourceCheck
	asked bool // whether Folio looked for them before
}

// unproven looks for the words that the run put into notes, and returns those that are
// not there. Again looks once more for what was not found before.
func (w *work) unproven(ctx context.Context, again bool) (lost []unproven) {
	if w.proven == nil {
		w.proven = map[proof]SourceCheck{}
	}
	for _, id := range slices.Sorted(maps.Keys(w.drafts)) {
		added := addedSources(w.drafts[id])
		before := maps.Clone(w.proven)
		var open []links.Citation
		for _, c := range added {
			key := proof{id, c.Target, c.Quote}
			if check, known := w.proven[key]; !known || again && check != SourceCheckFound {
				w.proven[key] = SourceCheckUnread
				open = append(open, c)
			}
		}
		for part := range slices.Chunk(open, maxSources) {
			for i, one := range w.prove(ctx, id, part) {
				if one.Check != SourceCheckFound && w.inNotes(ctx, part[i]) {
					one.Check = SourceCheckFound
				}
				w.proven[proof{id, part[i].Target, part[i].Quote}] = one.Check
			}
		}
		for _, c := range added {
			key := proof{id, c.Target, c.Quote}
			if check := w.proven[key]; check != SourceCheckFound {
				_, asked := before[key]
				lost = append(lost, unproven{c, id, check, asked})
			}
		}
	}
	return lost
}

// addedSources are those that a note didn't have before the run.
func addedSources(d *draft) []links.Citation {
	if d.Kind != vault.KindNote || d.Revision > 0 && d.Text == d.saved {
		return nil
	}
	had := map[proof]bool{}
	if d.Revision > 0 {
		for _, c := range links.Citations(d.saved) {
			had[proof{"", c.Target, c.Quote}] = true
		}
	}
	return slices.DeleteFunc(links.Citations(d.Text), func(c links.Citation) bool {
		return c.To == 0 || had[proof{"", c.Target, c.Quote}]
	})
}

// inNotes tells whether a note of the owner has the same source with the same words. Then
// it only comes along with text that is moved or copied.
func (w *work) inNotes(ctx context.Context, c links.Citation) bool {
	for _, hit := range w.docs.Find(ctx, c.Quote, "", "") {
		doc, err := w.docs.Read(hit.ID)
		if err == nil && slices.ContainsFunc(links.Citations(doc.Text), func(other links.Citation) bool {
			return other.Target == c.Target && other.Quote == c.Quote
		}) {
			return true
		}
	}
	return false
}

// askForWords has the model look again at the words that Folio doesn't find. It does so
// once for each source, before the answer.
func (w *work) askForWords(ctx context.Context, call toolCall, r result) result {
	if t, ok := w.tool(call.Function.Name); !ok || !t.Changes || r.Failed {
		return r
	}
	var lost []tools.Fields
	for _, one := range w.unproven(ctx, false) {
		if !one.asked {
			lost = append(lost, tools.Fields{"url": one.Target, "words": one.Quote, "check": one.check})
		}
	}
	if len(lost) == 0 {
		return r
	}
	r.Reply = ""
	r.Content = withField(r.Content, "wordsNotFound", tools.Fields{
		"sources": lost[:min(len(lost), askedReferences)],
		"message": "The change is made, but Folio didn't find these words in their sources: missing means that they are not there, unread that the source didn't open. Read the source again and correct the words, or the claim if nothing says it. Words that Folio can't find are taken out in the end, and only a plain link is left.",
	})
	return r
}

// dropUnproven leaves plain links in the place of words that are still not found.
func (w *work) dropUnproven(ctx context.Context) {
	lost := w.unproven(ctx, true)
	if ctx.Err() != nil {
		return // Folio had no time to look for them.
	}
	// From the end, so that the places of the others stay right.
	for _, one := range slices.Backward(lost) {
		w.drafts[one.note].apply([]tools.Edit{{Span: tools.Span{From: one.From, To: one.To}}})
	}
}
