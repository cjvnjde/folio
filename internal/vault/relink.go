package vault

import (
	"maps"
	"path"
	"strings"

	"folio/internal/links"
)

// rewriteMoves changes the links of other notes along with the files that this
// change moves.
func (w *work) rewriteMoves() error {
	affected := map[string]bool{}
	// A newly introduced basename can shadow a previously unique short
	// link even when neither the original destination nor the source moved.
	names := map[string]bool{}
	for id, h := range w.heads {
		old := w.s.items[id]
		if h.Kind != KindFolder && !h.Deleted && (old == nil || old.Deleted || old.Path != h.Path) {
			name := path.Base(h.Path)
			names[name], names[name+".md"], names[strings.TrimSuffix(name, ".md")] = true, true, true
		}
		if old == nil || h.Deleted || old.Path == h.Path {
			continue
		}
		if h.Kind == KindNote {
			affected[id] = true
		}
		for src := range w.s.index.inbound[id] {
			affected[src] = true
		}
	}
	if len(names) > 0 {
		for id, sources := range w.s.index.inbound {
			if names[path.Base(w.s.index.paths[id])] {
				for src := range sources {
					affected[src] = true
				}
			}
		}
	}
	if len(affected) == 0 {
		return nil
	}
	after := links.NewIndex(pathsFor(w.heads))
	for id := range affected {
		h := w.heads[id]
		if h == nil || h.Deleted {
			continue
		}
		text := w.s.index.links.Rewrite(h.Text, w.s.items[id].Path, h.Path, after)
		if text != h.Text {
			h = w.touch(id)
			if err := w.combine(h, h.Text, text); err != nil {
				return err
			}
		}
	}
	return nil
}

// Reconstruct what an offline editor could resolve, without retaining a full
// copy of the path manifest at every revision. Preserve current paths too for
// files added since that base, particularly just-uploaded attachments.
func (w *work) repairOffline(h *item, base, incoming string) (string, string, error) {
	if !strings.ContainsAny(incoming, "[!") && !strings.ContainsAny(base, "[!") {
		return base, incoming, nil
	}
	before := maps.Clone(w.s.index.paths)
	if w.baseCursor > 0 && w.baseCursor < w.s.cursor {
		rows, err := w.s.db.Query(`SELECT p.id,p.path FROM vault_paths p WHERE p.cursor=(SELECT max(x.cursor) FROM vault_paths x WHERE x.id=p.id AND x.cursor<=?) AND p.id IN (SELECT id FROM vault_paths WHERE cursor>?)`, w.baseCursor, w.baseCursor)
		if err != nil {
			return "", "", err
		}
		defer rows.Close()
		for rows.Next() {
			var id, p string
			if err = rows.Scan(&id, &p); err != nil {
				return "", "", err
			}
			if p != "" && before[id] != "" {
				before[id] = p
			}
		}
		if err = rows.Err(); err != nil {
			return "", "", err
		}
	}
	src := w.b.SubmittedPath
	if src == "" {
		src = h.Path
	}
	before[h.ID] = src
	// A colliding upload from this device may have received a suffix while its
	// dependent note was queued. Prefer that device's actual blob, not another
	// device's attachment which happened to win the spelling.
	rows, err := w.s.db.Query(`SELECT r.id,o.submitted_path,json_extract(CAST(r.head AS TEXT),'$.path') FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor WHERE o.device=? AND o.cursor>? AND o.submitted_path<>'' ORDER BY o.cursor`, w.b.Op.DeviceID, w.baseCursor)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p, saved string
		if err = rows.Scan(&id, &p, &saved); err != nil {
			return "", "", err
		}
		target := w.heads[id]
		if target == nil || target.Kind != KindAsset || target.Deleted || target.Path == p {
			continue
		}
		taken := false
		for k, v := range before {
			if v == p && k != id {
				if saved == p {
					taken = true
					continue
				}
				delete(before, k)
			}
		}
		if !taken {
			before[id] = p
		}
	}
	if err = rows.Err(); err != nil {
		return "", "", err
	}
	if maps.Equal(before, w.s.index.paths) {
		return base, incoming, nil
	}
	if !ValidPath(src) {
		return "", "", reject("invalid source path")
	}
	old := links.NewIndex(before)
	return old.Rewrite(base, src, h.Path, w.s.index.links), old.Rewrite(incoming, src, h.Path, w.s.index.links), nil
}
