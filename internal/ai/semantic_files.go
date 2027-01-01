package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"time"

	"folio/internal/vault"
)

// chunkRules counts the ways in which files are cut into chunks. Raise it with such a
// change, so that every file is cut again. Only the chunks that differ are embedded.
const chunkRules = 2

// indexFile is a note or document that belongs in the index.
type indexFile struct {
	id, path string
	hash     string // of the file
	version  string // of all that is sent of it, so also of its title
	editedAt time.Time
	document bool
}

// preparedDoc is a file with its chunks and those of their vectors that are there.
type preparedDoc struct {
	id      string
	version string
	chunks  []searchChunk
	// vecs has one for each chunk, or nil until it is there. It is empty and not nil for a
	// text that the provider refused.
	vecs [][]float32
}

func (d preparedDoc) missing() (count int) {
	for _, vec := range d.vecs {
		if vec == nil {
			count++
		}
	}
	return count
}

// filesToIndex are all notes, and the documents whose text was read.
func (s *Service) filesToIndex() []indexFile {
	entries, _ := s.docs.Tree()
	documents, _ := s.docs.(docTextStore)
	var files []indexFile
	for _, e := range entries {
		if e.Deleted || e.Hash == "" {
			continue
		}
		f := indexFile{id: e.ID, path: e.Path, hash: e.Hash, editedAt: e.EditedAt}
		content, title := e.Hash, fileTitle(e.Path)
		switch {
		case e.Kind == vault.KindNote:
		case e.Kind == vault.KindAsset && documents != nil:
			text, ok := documents.DocumentText(e.ID)
			if !ok || len(text.Sections) == 0 {
				continue
			}
			f.document, content, title = true, text.Hash, documentTitle(e.Path, text.Title)
		default:
			continue
		}
		sum := sha256.Sum256([]byte(strconv.Itoa(chunkRules) + "\x00" + content + "\x00" + title))
		f.version = hex.EncodeToString(sum[:])
		files = append(files, f)
	}
	return files
}

// storedVersions tells which version of each file has its vectors stored. A file with parts of an
// unfinished one behind them isn't up to date, also when it has its old text again.
func (s *Service) storedVersions(ctx context.Context, model string) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT entry_id, content_hash FROM ai_search_embeddings WHERE model_key=? GROUP BY entry_id, content_hash ORDER BY MAX(chunk_idx)`, model)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stored := make(map[string]string)
	for rows.Next() {
		var id, version string
		if err := rows.Scan(&id, &version); err != nil {
			return nil, err
		}
		stored[id] = version
	}
	return stored, rows.Err()
}

// prepareFile cuts a file into chunks. Those that were embedded before get their vectors. It
// answers false for a file that can't be read now.
func (s *Service) prepareFile(ctx context.Context, model string, f indexFile) (d preparedDoc, ok bool) {
	d = preparedDoc{id: f.id, version: f.version}
	kept := !f.document // the text of the file is as an earlier version of Folio read it
	if f.document {
		text, ok := s.docs.(docTextStore).DocumentText(f.id)
		if !ok {
			return d, false
		}
		d.chunks, kept = chunkDocument(f.path, text.Title, text.Sections), text.IsPDF
	} else {
		doc, err := s.docs.Read(f.id)
		if err != nil {
			return d, false
		}
		d.chunks = chunkNote(f.path, doc.Text)
	}
	d.vecs = make([][]float32, len(d.chunks))
	if len(d.chunks) == 0 {
		return d, true
	}

	// The vectors without a version are those that the owner wants to replace.
	rows, err := s.db.QueryContext(ctx,
		`SELECT chunk_idx, content_hash, chunk_hash, excerpt, vec FROM ai_search_embeddings WHERE model_key=? AND entry_id=? AND content_hash<>''`, model, f.id)
	if err != nil {
		return d, true
	}
	defer rows.Close()
	stored := make(map[string][]float32)
	for rows.Next() {
		var i int
		var version, excerpt string
		var sum, blob []byte
		if rows.Scan(&i, &version, &sum, &excerpt, &blob) != nil {
			continue
		}
		vec := decodeVec(blob)
		if sum != nil {
			stored[string(sum)] = vec
		} else if kept && version == f.hash && i < len(d.chunks) && d.chunks[i].excerpt == excerpt {
			// Earlier versions of Folio stored only the hash of the file.
			d.vecs[i] = vec
		}
	}
	for i := range d.chunks {
		if vec, ok := stored[string(d.chunks[i].sum())]; ok {
			d.vecs[i] = vec
		}
	}
	return d, true
}

// estimateIndex tells how much text an index for this model would send now, and what that
// costs. With all, it counts also what is stored.
func (s *Service) estimateIndex(ctx context.Context, model string, all bool) (SearchIndexEstimate, error) {
	var out SearchIndexEstimate
	prov, _, err := s.providerFor(model)
	if err != nil {
		return out, errEmbedder
	}
	stored, err := s.storedVersions(ctx, model)
	if err != nil {
		return out, err
	}
	files, chunks := 0, 0 // without any vector
	for _, f := range s.filesToIndex() {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		if !all && stored[f.id] == f.version {
			continue
		}
		d, ok := s.prepareFile(ctx, model, f)
		if !ok {
			continue
		}
		if all {
			clear(d.vecs)
		}
		missing := d.missing()
		if missing == 0 {
			continue
		}
		out.Files++
		for i, ch := range d.chunks {
			if d.vecs[i] == nil {
				out.Tokens += roughTokens(ch.text)
			}
		}
		if missing == len(d.chunks) {
			files, chunks = files+1, chunks+missing
		}
	}
	if oa, ok := prov.(*openAI); ok && oa.local {
		out.Local = true
		return out, nil
	}
	if p := s.priceOf(ctx, model); p != nil {
		cost := p.of(used{Read: out.Tokens})
		if batchesOf(prov) != nil && s.indexer.bulk(files, chunks) {
			cost /= 2
		}
		out.Cost = &cost
	}
	return out, nil
}

// roughTokens guesses how many tokens a model counts in a text. Letters of other scripts
// take more of them than those of English.
func roughTokens(text string) int {
	var plain, letters, signs int
	for _, r := range text {
		switch {
		case r < 0x80:
			plain++
		case r < 0x2E80:
			letters++
		default: // Chinese, Japanese, Korean and emoji
			signs++
		}
	}
	return (plain+3)/4 + (letters+1)/2 + signs
}
