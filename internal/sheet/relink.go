package sheet

import (
	"bytes"
	"strings"

	"folio/internal/links"
)

// Relink changes the links and the names of other sheets after files moved. Before and after
// are the files then and now, and the sheet itself can have moved too. It returns nil when
// everything can stay as it is.
func Relink(data []byte, before, after *links.Index, oldPath, newPath string) []byte {
	// Most sheets have neither, and reading one takes longer than this.
	if !bytes.Contains(data, []byte(`"[[`)) && !importing.Match(bytes.ReplaceAll(data, []byte(`\"`), []byte(`"`))) {
		return nil
	}
	f, err := Parse(data)
	if err != nil {
		return nil
	}
	changed := false
	renamed := func(formula string) string {
		if !strings.HasPrefix(formula, "=") {
			return formula
		}
		return importing.ReplaceAllStringFunc(formula, func(call string) string {
			at, end := strings.IndexByte(call, '"'), strings.LastIndexByte(call, '"')
			if at < 0 {
				return call // The name is in a cell.
			}
			name := strings.ReplaceAll(call[at+1:end], `""`, `"`)
			now := before.Renamed(name, oldPath, newPath, after)
			if now == name && !Is(name) {
				now, _ = strings.CutSuffix(before.Renamed(name+Ext, oldPath, newPath, after), Ext)
			}
			if now == name {
				return call
			}
			changed = true
			return call[:at+1] + strings.ReplaceAll(now, `"`, `""`) + call[end:]
		})
	}
	for _, t := range f.Tabs {
		for at, target := range t.Links {
			if !strings.HasPrefix(target, "[[") {
				continue
			}
			if now := before.Rewrite(target, oldPath, newPath, after); now != target {
				t.Links[at], changed = now, true
			}
		}
		for at, v := range t.Cells {
			if text, ok := v.(string); ok {
				t.Cells[at] = renamed(text)
			}
		}
		for r, formula := range t.Arrays {
			t.Arrays[r] = renamed(formula)
		}
	}
	if !changed {
		return nil
	}
	if data, err = f.Bytes(); err != nil {
		return nil
	}
	return data
}
