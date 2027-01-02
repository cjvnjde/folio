package ai

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"

	"folio/internal/vault"
)

type semanticCandidate struct {
	hit vault.Hit
	sim float32
}

type cachedQueryVec struct {
	model string
	query string
	vec   []float32
}

// SemanticSearch finds conceptually related notes and indexed PDFs using stored vector
// embeddings. It finds nothing when semantic search is off or unready, and answers an error
// when the provider can't be reached. The settings show the last one.
func (s *Service) SemanticSearch(ctx context.Context, query, folder string) ([]vault.Hit, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, nil
	}
	idx := s.indexer
	idx.mu.Lock()
	model := idx.activeModel
	idx.mu.Unlock()
	if model == "" {
		return nil, nil
	}
	qVec, err := s.embedQuery(ctx, model, query)
	if err != nil {
		return nil, err
	}

	// Build allowed entry set within folder.
	folder = strings.Trim(folder, "/")
	entries, _ := s.docs.Tree()
	allowed := make(map[string]vault.Entry, len(entries))
	for _, e := range entries {
		if e.Deleted || e.Kind == vault.KindFolder {
			continue
		}
		if folder != "" && e.Path != folder && !strings.HasPrefix(e.Path, folder+"/") {
			continue
		}
		allowed[e.ID] = e
	}
	if len(allowed) == 0 {
		return nil, nil
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT entry_id, page, from_off, excerpt, dims, vec FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	hasDecision := s.hasDecisionModel()
	minCosine := float32(semanticMinCosine)
	if hasDecision {
		minCosine = float32(semanticRerankMinCosine)
	}

	bestByEntry := make(map[string]semanticCandidate)
	for rows.Next() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var entryID, excerpt string
		var page, fromOff, dims int
		var blob []byte
		if err := rows.Scan(&entryID, &page, &fromOff, &excerpt, &dims, &blob); err != nil {
			continue
		}
		if dims != len(qVec) {
			continue
		}
		entry, ok := allowed[entryID]
		if !ok {
			continue
		}
		sim := dotProductBlob(qVec, blob)
		if sim < minCosine {
			continue
		}
		prev, seen := bestByEntry[entryID]
		if !seen || sim > prev.sim {
			bestByEntry[entryID] = semanticCandidate{
				hit: vault.Hit{
					ID:       entryID,
					Path:     entry.Path,
					Excerpt:  excerpt,
					From:     fromOff,
					Page:     page,
					Semantic: true,
				},
				sim: sim,
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(bestByEntry) == 0 {
		return nil, nil
	}

	semList := slices.Collect(maps.Values(bestByEntry))
	slices.SortFunc(semList, func(a, b semanticCandidate) int {
		if a.sim != b.sim {
			if a.sim > b.sim {
				return -1
			}
			return 1
		}
		return strings.Compare(a.hit.Path, b.hit.Path)
	})
	if hasDecision {
		pool := semList
		if len(pool) > semanticRerankMax {
			pool = pool[:semanticRerankMax]
		}
		if reranked, ok := s.rerankSemantic(ctx, query, folder, pool); ok {
			semList = reranked
		} else {
			semList = slices.DeleteFunc(semList, func(c semanticCandidate) bool { return c.sim < semanticMinCosine })
		}
	}
	if len(semList) > semanticMaxHits {
		semList = semList[:semanticMaxHits]
	}

	out := make([]vault.Hit, len(semList))
	for i, c := range semList {
		out[i] = c.hit
	}
	return out, nil
}

func (s *Service) embedQuery(ctx context.Context, modelKey, query string) ([]float32, error) {
	idx := s.indexer
	idx.qMu.Lock()
	for _, entry := range idx.queryCache {
		if entry.model == modelKey && entry.query == query {
			idx.qMu.Unlock()
			return entry.vec, nil
		}
	}
	idx.qMu.Unlock()

	vec, err := s.askForQuery(ctx, modelKey, query)
	if ctx.Err() != nil {
		return nil, ctx.Err() // nobody waits for it any more, which is no fault of the provider
	}
	idx.qMu.Lock()
	defer idx.qMu.Unlock()
	idx.queryError = err
	if err != nil {
		return nil, err
	}
	if len(idx.queryCache) >= queryCacheCap {
		idx.queryCache = idx.queryCache[1:]
	}
	idx.queryCache = append(idx.queryCache, cachedQueryVec{model: modelKey, query: query, vec: vec})
	return vec, nil
}

func (s *Service) askForQuery(ctx context.Context, modelKey, query string) ([]float32, error) {
	prov, rawModel, err := s.providerFor(modelKey)
	if err != nil {
		return nil, errEmbedder
	}
	if isE5Model(rawModel) {
		query = "query: " + query
	}
	ctx, cancel := context.WithTimeout(ctx, queryEmbedTimeout)
	defer cancel()
	vecs, err := prov.embed(ctx, rawModel, []string{query}, embedQuery)
	if ctx.Err() == context.DeadlineExceeded {
		return nil, errors.New("The embedding model did not answer in time.")
	}
	if err != nil {
		return nil, err
	}
	if len(vecs) == 0 {
		return nil, errProvider
	}
	return vecs[0], nil
}

func isE5Model(rawModel string) bool {
	lower := strings.ToLower(rawModel)
	return strings.Contains(lower, "e5-") || strings.Contains(lower, "/e5") || strings.HasPrefix(lower, "e5")
}
