package merge

import (
	"encoding/json/v2"
	"fmt"
	"strings"
	"testing"
)

// sketch writes a drawing with shapes such as "a:2", which is shape a after its
// second change. They lie on top of each other in the order of their names.
func sketch(shapes string) string {
	var elements, files []string
	for s := range strings.FieldsSeq(shapes) {
		id, version, _ := strings.Cut(s, ":")
		nonce := strings.TrimLeft(version, "0123456789")
		version = strings.TrimSuffix(version, nonce)
		elements = append(elements, fmt.Sprintf(`{"id":%q,"version":%s,"versionNonce":%d,"index":%q,"x":0.10,"by":%q}`, id, version, len(nonce), "a"+id, nonce))
		files = append(files, fmt.Sprintf(`%q:{"dataURL":"data:,"}`, "picture-"+id))
	}
	return fmt.Sprintf(`{"type":"excalidraw","version":2,"elements":[%s],"appState":{},"files":{%s},"extra":true}`, strings.Join(elements, ","), strings.Join(files, ","))
}

func TestDrawingMerge(t *testing.T) {
	const overlap = "both changed"
	for _, tc := range []struct{ name, base, current, incoming, later, earlier string }{
		{"Different shapes", "a:1 b:1", "a:2 b:1", "a:1 b:2", "a:2 b:2", "a:2 b:2"},
		{"New shapes", "b:1", "a:1 b:1", "b:1 c:1", "a:1 b:1 c:1", "a:1 b:1 c:1"},
		{"New drawing", "", "a:1", "b:1", "a:1 b:1", "a:1 b:1"},
		{"Deletion", "a:1 b:1 c:1", "a:1 b:1", "b:1 c:1", "b:1", "b:1"},
		{"Same shape", "a:1 b:1", "a:2x b:1", "a:2yy b:1", "a:2yy b:1 " + overlap, "a:2x b:1 " + overlap},
		{"Change and deletion", "a:1 b:1", "a:2 b:1", "b:1", "a:2 b:1 " + overlap, "a:2 b:1 " + overlap},
		{"Deletion and change", "a:1 b:1", "b:1", "a:2 b:1", "a:2 b:1 " + overlap, "a:2 b:1 " + overlap},
		{"Same change", "a:1", "a:2 b:1", "a:2 c:1", "a:2 b:1 c:1", "a:2 b:1 c:1"},
	} {
		base := ""
		if tc.base != "" {
			base = sketch(tc.base)
		}
		for later, want := range map[bool]string{true: tc.later, false: tc.earlier} {
			merged, summary := Drawing([]byte(base), []byte(sketch(tc.current)), []byte(sketch(tc.incoming)), later)
			var got struct {
				Elements []struct {
					ID      string
					Version int
					By      string
				}
				Files map[string]any
				Extra bool
			}
			if err := json.Unmarshal(merged, &got, json.MatchCaseInsensitiveNames(true)); err != nil {
				t.Fatalf("%s: %v in %s", tc.name, err, merged)
			}
			var shapes []string
			for _, s := range got.Elements {
				shapes = append(shapes, fmt.Sprintf("%s:%d%s", s.ID, s.Version, s.By))
				if got.Files["picture-"+s.ID] == nil {
					t.Errorf("%s: lost the picture of %s", tc.name, s.ID)
				}
			}
			if strings.Contains(summary, overlap) {
				shapes = append(shapes, overlap)
			}
			if strings.Join(shapes, " ") != want || !got.Extra {
				t.Errorf("%s, later %v: got %q; want %q", tc.name, later, shapes, want)
			}
			if !strings.Contains(string(merged), `"x": 0.10`) {
				t.Errorf("%s: rewrote a number", tc.name)
			}
		}
	}
}

func TestDrawingMergeNeedsDrawings(t *testing.T) {
	good := sketch("a:1")
	for _, bad := range []string{"text", `{"type":"other","elements":[]}`, `{"elements":[]}`, sketch("a:1 a:2"), `{"type":"excalidraw","elements":[{}]}`} {
		for _, files := range [][3]string{{bad, good, good}, {good, bad, good}, {good, good, bad}} {
			if merged, _ := Drawing([]byte(files[0]), []byte(files[1]), []byte(files[2]), true); merged != nil {
				t.Errorf("merged %q", files)
			}
		}
	}
}
