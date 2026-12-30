// Package merge reconciles snapshots expressed against an exact common base.
package merge

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"
	"time"
)

// Stamp uses the server-normalized edit time, not the time of upload.
type Stamp struct {
	At     time.Time
	Device string
	Seq    int64
}

func Later(a, b Stamp) bool {
	if !a.At.Equal(b.At) {
		return a.At.After(b.At)
	}
	if a.Device != b.Device {
		return a.Device > b.Device
	}
	return a.Seq > b.Seq
}

// Offsets inside the merge engine are byte offsets. A zero-length span is a
// deletion tombstone; an empty Text in a change deletes [From, To).
type span struct {
	From, To int
	By       Stamp
}

type change struct {
	From, To int
	Text     string
	By       Stamp
}

// State is persisted with the canonical revision. Ranges describes the text
// before applying Candidates. Keep even suppressed contenders for a common
// base: if C beats B, an earlier A which only overlapped B can survive again.
// Keep independent local changes separate even when they become adjacent.
type State struct {
	Ranges     []span   `json:"ranges,omitempty"`
	Base       string   `json:"base,omitempty"`
	Candidates []change `json:"candidates,omitempty"`
}

// Combine accepts a causal successor unconditionally, even after clock skew.
// Concurrent operations compete only on the intervals they actually changed.
func Combine(base, current, incoming string, state State, head, edit Stamp) (result string, next State, summary string) {
	if base == incoming {
		return current, state, ""
	}
	incomingEdits := changes(base, incoming)
	for i := range incomingEdits {
		incomingEdits[i].By = edit
	}
	if base == current {
		if base == "" || incoming == "" {
			return incoming, State{Ranges: []span{{0, len(incoming), edit}}}, ""
		}
		if combined, ok := state.extend(incomingEdits); ok {
			return incoming, combined, ""
		}
		return incoming, State{Base: digest(base), Ranges: state.ranges(current, head), Candidates: incomingEdits}, ""
	}

	next.Base = digest(base)
	if state.Base == next.Base {
		next.Ranges = state.Ranges
		next.Candidates = slices.Clone(state.Candidates)
	} else {
		ranges := state.ranges(current, head)
		existing := changes(base, current)
		attribute(existing, ranges, head)
		next.Ranges = project(ranges, existing, true)
		next.Candidates = existing
	}
	next.Candidates = append(next.Candidates, incomingEdits...)
	slices.SortFunc(next.Candidates, position)
	// Identical replacements are one edit, carrying the latest original stamp.
	next.Candidates = slices.CompactFunc(next.Candidates, func(a, b change) bool {
		return a.From == b.From && a.To == b.To && a.Text == b.Text
	})
	chosen := winners(next.Candidates)
	summary = "Combined independent edits"
	if len(chosen) != len(next.Candidates) {
		summary = "Combined independent edits; kept the later edit where changes overlapped"
	} else if current == incoming {
		summary = "Combined identical edits"
	}
	var out strings.Builder
	cursor := 0
	for _, c := range chosen {
		out.WriteString(base[cursor:c.From])
		out.WriteString(c.Text)
		cursor = c.To
	}
	out.WriteString(base[cursor:])
	if current == incoming && out.String() != current {
		return current, state, "Combined identical edits"
	}
	return out.String(), next, summary
}

func digest(text string) string {
	hash := sha256.Sum256([]byte(text))
	return hex.EncodeToString(hash[:])
}

// Translate independent local edits back to the original common base. This
// prevents a deletion followed by a change to its neighbor from becoming one
// replacement with the neighbor's timestamp. Start a new base instead if an
// edit supersedes part of a prior replacement.
func (s State) extend(edits []change) (State, bool) {
	if len(s.Candidates) == 0 {
		return State{}, false
	}
	old := winners(s.Candidates)
	var losers []change
	if len(old) < len(s.Candidates) {
		wi := 0
		for _, cand := range s.Candidates {
			if wi < len(old) && cand == old[wi] {
				wi++
			} else {
				losers = append(losers, cand)
			}
		}
	}
	combined := make([]change, 0, len(old)+len(edits)+len(losers))
	offset := 0
	for _, c := range edits {
		for len(old) > 0 {
			prior := old[0]
			end := prior.From - offset + len(prior.Text)
			if end > c.From {
				break
			}
			offset = prior.To - end
			combined = append(combined, prior)
			old = old[1:]
		}
		c.From += offset
		c.To += offset
		if len(old) > 0 && (c.To > old[0].From || overlaps(c, old[0])) ||
			len(combined) > 0 && overlaps(combined[len(combined)-1], c) {
			return State{}, false
		}
		combined = append(combined, c)
	}
	combined = append(combined, old...)
	if len(losers) > 0 {
		combined = append(combined, losers...)
		slices.SortFunc(combined, position)
	}
	s.Candidates = combined
	return s, true
}

func (s State) ranges(current string, head Stamp) []span {
	if len(s.Candidates) > 0 {
		return project(s.Ranges, winners(s.Candidates), false)
	}
	if len(s.Ranges) == 0 && current != "" {
		return []span{{0, len(current), head}}
	}
	return s.Ranges
}

// Recover the edit stamp of each changed run from its output coordinates.
// Boundary tombstones belong to deletions, not their surviving neighbors.
func attribute(edits []change, ranges []span, head Stamp) {
	offset := 0
	for i, c := range edits {
		start := c.From + offset
		end := start + len(c.Text)
		offset = end - c.To
		for len(ranges) > 0 && ranges[0].To < start {
			ranges = ranges[1:]
		}
		edits[i].By = head
		found := false
		for _, r := range ranges {
			if r.From > end {
				break
			}
			if r.From < end && start < r.To || start == end && r.From == start && r.To == end {
				if !found || Later(r.By, edits[i].By) {
					edits[i].By = r.By
					found = true
				}
			}
		}
	}
}

// Project untouched provenance through a sorted patch. In reverse we are
// reconstructing the common base, so omit the portions with unknown ancestry.
func project(ranges []span, edits []change, reverse bool) []span {
	out := make([]span, 0, len(ranges)+len(edits))
	offset, cursor := 0, 0
	keepUntil := func(limit int) {
		for len(ranges) > 0 {
			r := ranges[0]
			if r.From >= limit {
				break
			}
			lo, hi := max(cursor, r.From), min(limit, r.To)
			if lo < hi || r.From == r.To && lo == hi {
				out = append(out, span{lo + offset, hi + offset, r.By})
			}
			if r.To > limit {
				break
			}
			ranges = ranges[1:]
		}
	}
	for _, c := range edits {
		if reverse {
			keepUntil(c.From - offset)
			cursor = c.From - offset + len(c.Text)
			offset = c.To - cursor
		} else {
			keepUntil(c.From)
			end := c.From + offset + len(c.Text)
			out = append(out, span{c.From + offset, end, c.By})
			offset = end - c.To
			cursor = c.To
		}
	}
	keepUntil(int(^uint(0) >> 1))
	return out
}

func position(a, b change) int {
	if a.From != b.From {
		return cmp.Compare(a.From, b.From)
	}
	if a.To != b.To {
		return cmp.Compare(a.To, b.To)
	}
	if a.Text != b.Text {
		return strings.Compare(a.Text, b.Text)
	}
	if Later(a.By, b.By) {
		return -1
	}
	if Later(b.By, a.By) {
		return 1
	}
	return 0
}

func overlaps(a, b change) bool {
	// Two insertions at one boundary compete. An insertion just outside a
	// replacement (including either of its edges) is independent.
	return a.From < b.To && b.From < a.To || a.From == b.From && a.From == a.To && b.From == b.To
}

// Resolve each connected overlap group independently. The common case of
// disjoint changes is linear after sorting and needs no further allocations.
func winners(edits []change) []change {
	var out []change
	for i := 0; i < len(edits); {
		end := i + 1
		right := edits[i]
		for end < len(edits) && overlaps(right, edits[end]) {
			if edits[end].To > right.To {
				right = edits[end]
			}
			end++
		}
		if end == i+1 {
			if out != nil {
				out = append(out, edits[i])
			}
		} else {
			if out == nil {
				out = make([]change, i, len(edits))
				copy(out, edits[:i])
			}
			group := slices.Clone(edits[i:end])
			slices.SortFunc(group, func(a, b change) int {
				if Later(a.By, b.By) {
					return -1
				}
				if Later(b.By, a.By) {
					return 1
				}
				return position(a, b)
			})
			start := len(out)
			for _, c := range group {
				at, _ := slices.BinarySearchFunc(out[start:], c, position)
				at += start
				if at > start && overlaps(out[at-1], c) || at < len(out) && overlaps(out[at], c) {
					continue
				}
				out = slices.Insert(out, at, c)
			}
		}
		i = end
	}
	if out == nil {
		return edits
	}
	return out
}
