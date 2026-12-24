package backup

import (
	"errors"
	"path"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// commit is a tree in a plan's test: the content of each file by its path. The
// ID of f/a.md is f-a, unless the test names another.
type commit map[string]string

func (c commit) catalog(ids map[string]string) catalog {
	out := catalog{map[string]item{}, map[string]string{}, tree{}, map[string][]vault.Thread{}}
	for name, content := range c {
		if note := threadID(name); note != "" {
			out.files[name] = object{oid: content}
			for id := range strings.FieldsSeq(content) {
				out.threads[note] = append(out.threads[note], vault.Thread{ID: id})
			}
			continue
		}
		id := strings.ReplaceAll(strings.TrimSuffix(name, path.Ext(name)), "/", "-")
		if known := ids[name]; known != "" {
			id = known
		}
		e := vault.Entry{ID: id, Path: name, Kind: vault.KindFolder}
		switch {
		case strings.HasSuffix(name, ".md"):
			e.Kind = vault.KindNote
		case strings.Contains(name, "."):
			e.Kind = vault.KindAsset
		}
		if e.Kind != vault.KindFolder {
			e.Hash = content
			out.files[name] = object{oid: content}
		}
		out.items[id] = item{Entry: e}
		out.paths[name] = id
	}
	return out
}

// past is a vault that has permanently deleted these IDs and keeps no history.
type past []string

func (p past) Purged(id string) (bool, error) { return slices.Contains(p, id), nil }

func (past) History(string, int64, int) ([]vault.Revision, error) { return nil, nil }

func TestImportPlan(t *testing.T) {
	first := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name          string
		before, after commit
		moved         map[string]string // IDs of paths that are new in after
		here          commit            // the vault, when it isn't as before
		trash, purged []string
		want          []string
	}{
		{name: "nothing", before: commit{"a.md": "1"}, after: commit{"a.md": "1"}},
		{name: "new files after their folder and notes after both", after: commit{"f/a.md": "1", "f": "", "f/b.png": "2"},
			want: []string{"create f", "asset f/b.png =2", "create f/a.md =1"}},
		{name: "an edit merges with the text it started from", before: commit{"a.md": "1"}, after: commit{"a.md": "2"},
			want: []string{"edit a.md =2 was 1"}},
		{name: "a moved and edited note", before: commit{"a.md": "1"}, after: commit{"b.md": "2"}, moved: map[string]string{"b.md": "a"},
			want: []string{"move b.md", "edit b.md =2 was 1"}},
		{name: "a folder takes its files along", before: commit{"f": "", "f/a.md": "1"}, after: commit{"g": "", "g/a.md": "1"},
			moved: map[string]string{"g": "f", "g/a.md": "f-a"},
			want:  []string{"move g"}},
		{name: "a file leaves the folder that moves", before: commit{"f": "", "f/a.md": "1"}, after: commit{"g": "", "a.md": "1"},
			moved: map[string]string{"g": "f", "a.md": "f-a"},
			want:  []string{"move g", "move a.md"}},
		{name: "deletions from the leaves up", before: commit{"f": "", "f/a.md": "1", "f/g": ""}, after: commit{},
			want: []string{"trash f/g", "trash f/a.md", "trash f"}},
		{name: "a file already gone here", before: commit{"a.md": "1"}, after: commit{}, here: commit{}},
		{name: "a file back from the trash", after: commit{"a.md": "1"}, here: commit{"a.md": "1"}, trash: []string{"a"},
			want: []string{"restore a.md"}},
		{name: "a file back with another text", after: commit{"a.md": "2"}, here: commit{"a.md": "1"}, trash: []string{"a"},
			want: []string{"restore a.md", "edit a.md =2"}},
		{name: "a permanently deleted file stays away", before: commit{"a.md": "1"}, after: commit{"a.md": "2"}, here: commit{}, purged: []string{"a"}},
		{name: "discussions", before: commit{"a.md": "1", threadName("a"): "old kept"}, after: commit{"a.md": "1", threadName("a"): "kept new"},
			want: []string{"thread kept =1", "thread new =1", "thread old removed"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := proposal{before: tc.before.catalog(nil), after: tc.after.catalog(tc.moved), local: map[string]vault.Entry{}, times: map[string]time.Time{"": first}}
			here := tc.here
			if here == nil {
				here = tc.before
			}
			for id, e := range here.catalog(nil).items {
				e.Revision, e.Deleted = 1, slices.Contains(tc.trash, id)
				p.local[id] = e.Entry
			}
			steps, err := p.plan(past(tc.purged))
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, s := range steps {
				if s.at != first {
					t.Errorf("%s: edited at %s", describe(s), s.at)
				}
				got = append(got, describe(s))
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("got  %q\nwant %q", got, tc.want)
			}
		})
	}
}

func describe(s step) string {
	words := []string{string(s.kind), s.entry.Path}
	if s.thread != nil {
		words[1] = s.thread.ID
	}
	if s.file.oid != "" {
		words = append(words, "="+s.file.oid)
	}
	if s.was.oid != "" {
		words = append(words, "was", s.was.oid)
	}
	if s.removed {
		words = append(words, "removed")
	}
	return strings.Join(words, " ")
}

func TestPlanTurnsDownAChangedKind(t *testing.T) {
	p := proposal{before: commit{"a.md": "1"}.catalog(nil), after: commit{"a.png": "1"}.catalog(nil)}
	if _, err := p.plan(past{}); !errors.Is(err, errUnsafe) {
		t.Fatal(err)
	}
}

func TestEditTimeOfAChange(t *testing.T) {
	at := func(day int) time.Time { return time.Date(2026, 1, day, 0, 0, 0, 0, time.UTC) }
	edited := func(at time.Time) catalog {
		c := commit{"a.md": at.String()}.catalog(nil)
		e := c.items["a"]
		e.UpdatedAt = at
		c.items["a"] = e
		return c
	}
	for _, tc := range []struct {
		name          string
		before, after time.Time
		times         map[string]time.Time
		trashed       bool
		want          time.Time
	}{
		{name: "the manifest knows", before: at(1), after: at(2), times: map[string]time.Time{"a.md": at(3)}, want: at(2)},
		{name: "the manifest is out of date", before: at(1), after: at(1), times: map[string]time.Time{"a.md": at(3), "": at(4)}, want: at(3)},
		{name: "only the manifest was committed", times: map[string]time.Time{manifestName: at(3), "": at(4)}, want: at(3)},
		{name: "nothing but a commit", times: map[string]time.Time{"": at(4)}, want: at(4)},
		{name: "a file back from the trash", after: at(2), times: map[string]time.Time{"a.md": at(5)}, trashed: true, want: at(5)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := proposal{before: edited(tc.before), after: edited(tc.after), times: tc.times}
			p.after.files["a.md"] = object{oid: "changed"}
			if tc.trashed {
				p.before = commit{}.catalog(nil)
				p.local = map[string]vault.Entry{"a": {ID: "a", Path: "a.md", Kind: vault.KindNote, Deleted: true}}
			}
			steps, err := p.plan(past{})
			if err != nil || len(steps) == 0 || !steps[0].at.Equal(tc.want) {
				t.Fatalf("got %+v %v, want %s", steps, err, tc.want)
			}
		})
	}
}
