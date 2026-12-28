package tools

import (
	"cmp"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/vault"
)

type foldArgs struct {
	refArgs
	State    string   `json:"state" jsonschema:"collapsed hides the text below a title and open shows it"`
	Sections []string `json:"sections,omitempty" jsonschema:"Titles of the headings and collapsible blocks to change, as in outline. All of them if left out"`
	Level    int      `json:"level,omitempty" jsonschema:"Only headings of this level, 1 to 6"`
	From     *int     `json:"from,omitempty" jsonschema:"For one title that is there more than once: only the first at or after this offset"`
}

// What is collapsed is no part of the text, so that a note stays the same Markdown and
// nobody has to merge anything. It is kept by the title of each section: vault/folds.go.
var foldSections = Define(Tool{
	Name: "fold_sections",
	Description: "Collapse or open headings and collapsible blocks of a note for the owner, on all devices. The Markdown stays as it is. " +
		"Read the topic collapse of guide before your first call.",
	Activity: "Collapsing sections…", Did: "Changed what is collapsed in", Needs: []Scope{Write, Read}, Changes: true,
}, func(c *Call, in foldArgs) (Fields, error) {
	if in.State != "collapsed" && in.State != "open" {
		return nil, problem("invalid_arguments", "state is either collapsed or open.")
	}
	if in.Level < 0 || in.Level > 6 {
		return nil, problem("invalid_arguments", "level is a number from 1 to 6.")
	}
	if in.From != nil && len(in.Sections) != 1 {
		return nil, problem("invalid_arguments", "from needs exactly one title in sections.")
	}
	var after map[string]bool
	var there []links.Section
	out, err := c.change("fold_sections", in, Target{in.ID, NoteInPlace}, func(ch *Change) error {
		var err error
		if after, err = c.Files.Folds(ch.Before.ID); err != nil {
			return err
		}
		there = links.Sections(ch.Before.Text)
		chosen, err := in.choose(there)
		if err != nil {
			return err
		}
		for _, s := range chosen {
			turned := s.Open != (in.State == "open")
			after[s.Key] = turned
			ch.Folds = append(ch.Folds, vault.Fold{Section: s.Key, Turned: turned})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	collapsed := []string{}
	for _, s := range there {
		if s.Open == after[s.Key] && len(collapsed) < pageSize {
			collapsed = append(collapsed, s.Title)
		}
	}
	if there != nil {
		out["collapsed"] = collapsed
	}
	return out, nil
})

// choose finds the sections that a call names.
func (in foldArgs) choose(there []links.Section) ([]links.Section, error) {
	var chosen []links.Section
	for _, s := range there {
		if in.Level == 0 || s.Level == in.Level {
			chosen = append(chosen, s)
		}
	}
	if len(chosen) == 0 {
		return nil, problem("not_found", "There is no such section with text in it. See outline.")
	}
	if len(in.Sections) == 0 {
		return chosen, nil
	}
	named := map[string]bool{}
	for _, title := range in.Sections {
		name := plainTitle(title)
		if !slices.ContainsFunc(chosen, func(s links.Section) bool { return plainTitle(s.Title) == name }) {
			return nil, problem("not_found", "There is no section "+title+" with text in it. Copy the titles from outline.")
		}
		named[name] = true
	}
	chosen = slices.DeleteFunc(chosen, func(s links.Section) bool {
		return !named[plainTitle(s.Title)] || in.From != nil && s.From < *in.From
	})
	if len(chosen) == 0 {
		return nil, problem("not_found", "This title is not there after from. See outline.")
	}
	if in.From != nil {
		chosen = chosen[:1]
	}
	return chosen, nil
}

// plainTitle is a title without what models add or leave out: the signs of a heading
// and of bold or other text.
func plainTitle(title string) string {
	title = strings.TrimLeft(strings.TrimSpace(links.Form(title)), "#")
	plain := strings.Join(strings.Fields(strings.NewReplacer("*", "", "_", "", "`", "").Replace(title)), " ")
	return cmp.Or(plain, title)
}
