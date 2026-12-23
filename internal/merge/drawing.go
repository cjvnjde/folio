package merge

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"maps"
	"slices"
	"strings"
)

// drawing is a file in the format of Excalidraw. What a merge doesn't need to
// understand stays as it is.
type drawing struct {
	Type     string                    `json:"type"`
	Version  jsontext.Value            `json:"version,omitzero"`
	Source   jsontext.Value            `json:"source,omitzero"`
	Elements []jsontext.Value          `json:"elements"`
	AppState jsontext.Value            `json:"appState,omitzero"`
	Files    map[string]jsontext.Value `json:"files,omitzero"`
	Rest     map[string]jsontext.Value `json:",embed"`

	order  []string
	shapes map[string]shape
}

// shape is one element of a drawing. Excalidraw counts its changes, and gives
// each of them a random number.
type shape struct {
	ID      string  `json:"id"`
	Version int64   `json:"version"`
	Nonce   int64   `json:"versionNonce"`
	Index   *string `json:"index"` // where it is between the back and the front

	source jsontext.Value
}

func (s shape) same(other shape) bool {
	return s.Version == other.Version && s.Nonce == other.Nonce
}

func parseDrawing(data []byte) (d drawing, ok bool) {
	d.Type = "excalidraw"
	// A new drawing can be an empty file.
	if len(bytes.TrimSpace(data)) > 0 {
		d.Type = ""
		if json.Unmarshal(data, &d) != nil || d.Type != "excalidraw" {
			return d, false
		}
	}
	d.shapes = make(map[string]shape, len(d.Elements))
	for _, source := range d.Elements {
		s := shape{Version: 1, source: source}
		if json.Unmarshal(source, &s) != nil || s.ID == "" {
			return d, false
		}
		if _, twice := d.shapes[s.ID]; twice {
			return d, false
		}
		d.order = append(d.order, s.ID)
		d.shapes[s.ID] = s
	}
	return d, true
}

// Drawing merges two versions of a drawing in the format of Excalidraw, shape by
// shape. If both changed the same shape, incoming wins when it is the later one.
// A change wins over a deletion. The summary tells people when that happened. When
// one of the files is no such drawing, there is no result.
func Drawing(base, current, incoming []byte, later bool) (result []byte, summary string) {
	from, ok := parseDrawing(base)
	first, okFirst := parseDrawing(incoming)
	second, okSecond := parseDrawing(current)
	if !ok || !okFirst || !okSecond {
		return nil, ""
	}
	if !later {
		first, second = second, first
	}
	overlap := func() { summary = "Combined both drawings; kept one version of the shapes that both changed" }

	var shapes []shape
	for _, id := range first.order {
		s, old := first.shapes[id], from.shapes[id]
		changed := old.ID == "" || !s.same(old)
		other, both := second.shapes[id]
		switch {
		case !both && !changed:
			continue
		case !both && old.ID != "":
			overlap()
		case both && !changed:
			s = other
		case both && !s.same(other) && !other.same(old):
			overlap()
		}
		shapes = append(shapes, s)
	}
	for _, id := range second.order {
		if _, done := first.shapes[id]; done {
			continue
		}
		s, old := second.shapes[id], from.shapes[id]
		if old.ID != "" {
			if s.same(old) {
				continue
			}
			overlap()
		}
		shapes = append(shapes, s)
	}
	if !slices.ContainsFunc(shapes, func(s shape) bool { return s.Index == nil }) {
		slices.SortStableFunc(shapes, func(a, b shape) int { return strings.Compare(*a.Index, *b.Index) })
	}

	merged := first
	merged.Elements = make([]jsontext.Value, len(shapes))
	for i, s := range shapes {
		merged.Elements[i] = s.source
	}
	// Pictures in the drawing. Their names come from what they show.
	merged.Files = map[string]jsontext.Value{}
	maps.Copy(merged.Files, second.Files)
	maps.Copy(merged.Files, first.Files)
	result, err := json.Marshal(merged, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return nil, ""
	}
	return result, summary
}
