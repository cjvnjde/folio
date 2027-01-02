package ai

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"fmt"
	"math"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/maximhq/bifrost/core/schemas"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

const (
	// Search reranking bounds.
	semanticRerankMinCosine = 0.20
	semanticRerankMax       = 20
	semanticRerankKeep      = 0.65 // on a 0..2 score scale (Not / Somewhat / Directly relevant)
	rerankTimeout           = 4 * time.Second
	rerankCacheCap          = 64
	rerankExcerptBytes      = 280

	// Claim-vs-source verification bounds.
	maxClaimChecks        = 24
	claimBatchSize        = 12
	claimBatchTimeout     = 6 * time.Second
	claimContextBytes     = 420
	claimUnsupportedBelow = 0.35

	// Pre-turn skill & guide-topic routing bounds.
	routeTimeout        = 3 * time.Second
	routeSkillCap       = 16
	routeMaxAutoSkills  = 2
	routeMaxAutoTopics  = 2
	routeMatchThreshold = 0.70

	// Bulk screening tool bounds.
	maxScreenItems     = 32
	maxScreenQuestions = 6
	maxScreenChoices   = 12
	maxScreenLevels    = 10
	screenItemBytes    = 4 << 10
	screenWorkers      = 8
	screenItemTimeout  = 15 * time.Second
	screenSummaryShown = 4
)

var errNoDecisionModel = errors.New("No decision model is configured.")

// hasDecisionModel reports whether the owner configured a Decisions model.
func (s *Service) hasDecisionModel() bool {
	return s.Config().DecisionModel != ""
}

// decide evaluates req against the configured Decisions model, choosing native
// Decisions or Bifrost's Responses/tool-calling emulation based on the catalog.
func (s *Service) decide(ctx context.Context, req *schemas.BifrostDecisionRequest) (*schemas.BifrostDecisionResponse, spending, error) {
	modelRef := s.Config().DecisionModel
	if modelRef == "" {
		return nil, spending{}, errNoDecisionModel
	}
	prov, rawModel, err := s.providerFor(modelRef)
	if err != nil {
		return nil, spending{}, err
	}
	d, ok := prov.(decider)
	if !ok {
		return nil, spending{}, errProvider
	}
	emulate := false
	if m, known := s.offered(ctx, modelRef); known {
		emulate = !m.Decision
	} else {
		if ctx.Err() != nil {
			return nil, spending{}, ctx.Err()
		}
		emulate = !(schemas.IsGeminiDecisionModel(rawModel) || schemas.DefaultSupportsDecisions(rawModel))
	}
	r := *req
	r.Model = rawModel
	resp, u, err := d.decide(ctx, &r, emulate)
	if err != nil {
		return nil, spending{}, err
	}
	return resp, spending{Role: ModelRoleDecision, Model: modelRef, Used: u}, nil
}

// --- 1. Search reranking ---

type cachedRerank struct {
	key  string
	keep []int // ordered indices into the candidate slice
}

func rerankKey(model, query, folder string, candidates []semanticCandidate) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s", model, query, folder)
	for _, c := range candidates {
		fmt.Fprintf(h, "\x00%s:%d:%d:%s:%s", c.hit.ID, c.hit.Page, c.hit.From, c.hit.Path, c.hit.Excerpt)
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

// rerankSemantic scores and filters semantic search candidates using the configured
// Decisions model. Returns ok=false on error or timeout so callers fall back cleanly
// to cosine-ranked results.
func (s *Service) rerankSemantic(ctx context.Context, query, folder string, candidates []semanticCandidate) ([]semanticCandidate, bool) {
	modelRef := s.Config().DecisionModel
	if modelRef == "" || len(candidates) == 0 {
		return nil, false
	}
	key := rerankKey(modelRef, query, folder, candidates)

	idx := s.indexer
	idx.qMu.Lock()
	for _, entry := range idx.rerankCache {
		if entry.key == key {
			keep := slices.Clone(entry.keep)
			idx.qMu.Unlock()
			out := make([]semanticCandidate, 0, len(keep))
			for _, pos := range keep {
				if pos >= 0 && pos < len(candidates) {
					out = append(out, candidates[pos])
				}
			}
			return out, true
		}
	}
	idx.qMu.Unlock()

	var b strings.Builder
	fmt.Fprintf(&b, "Search query: %s\n\nCandidate notes:\n", query)
	questions := make([]schemas.DecisionQuestion, len(candidates))
	levels := []schemas.DecisionLevel{
		{Label: "Not relevant", Description: schemas.NewDecisionText("Unrelated topic or only an incidental keyword match.")},
		{Label: "Somewhat relevant", Description: schemas.NewDecisionText("Touches a related concept or gives useful context.")},
		{Label: "Directly relevant", Description: schemas.NewDecisionText("Directly answers or is closely about the search query.")},
	}
	for i, c := range candidates {
		excerpt := strings.TrimSpace(oneLine(c.hit.Excerpt))
		excerpt = offset.Left(excerpt, min(len(excerpt), rerankExcerptBytes))
		if excerpt != "" {
			fmt.Fprintf(&b, "[%d] %s — %s\n", i+1, c.hit.Path, excerpt)
		} else {
			fmt.Fprintf(&b, "[%d] %s\n", i+1, c.hit.Path)
		}
		name := fmt.Sprintf("item_%d", i+1)
		questions[i] = schemas.DecisionQuestion{
			Type:         schemas.DecisionTypeScore,
			Name:         &name,
			Instructions: schemas.NewDecisionText(fmt.Sprintf("How relevant is note [%d] (%s) to the search query?", i+1, c.hit.Path)),
			Levels:       levels,
		}
	}
	inputText := b.String()
	callCtx, cancel := context.WithTimeout(ctx, rerankTimeout)
	defer cancel()

	resp, _, err := s.decide(callCtx, &schemas.BifrostDecisionRequest{
		Input:     schemas.DecisionInput{Text: &inputText},
		Questions: questions,
	})
	if err != nil || resp == nil || len(resp.Answers) != len(candidates) {
		return nil, false
	}

	type scored struct {
		idx   int
		score float64
		sim   float32
		path  string
	}
	var kept []scored
	answered := 0
	for i, ans := range resp.Answers {
		if ans.Type == schemas.DecisionTypeScore && ans.Score != nil && !math.IsNaN(*ans.Score) {
			answered++
			if *ans.Score >= semanticRerankKeep {
				kept = append(kept, scored{idx: i, score: *ans.Score, sim: candidates[i].sim, path: candidates[i].hit.Path})
			}
			continue
		}
		// Keep high-cosine candidates if an individual question was refused.
		if candidates[i].sim >= semanticMinCosine {
			kept = append(kept, scored{idx: i, score: semanticRerankKeep, sim: candidates[i].sim, path: candidates[i].hit.Path})
		}
	}
	if answered == 0 {
		return nil, false
	}
	slices.SortFunc(kept, func(a, b scored) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		if a.sim != b.sim {
			if a.sim > b.sim {
				return -1
			}
			return 1
		}
		return strings.Compare(a.path, b.path)
	})
	indices := make([]int, len(kept))
	out := make([]semanticCandidate, len(kept))
	for i, k := range kept {
		indices[i] = k.idx
		out[i] = candidates[k.idx]
	}

	idx.qMu.Lock()
	if len(idx.rerankCache) >= rerankCacheCap {
		idx.rerankCache = idx.rerankCache[1:]
	}
	idx.rerankCache = append(idx.rerankCache, cachedRerank{key: key, keep: indices})
	idx.qMu.Unlock()
	return out, true
}

// --- 2. Claim-vs-source verification ---

// verifyClaims checks whether verbatim quotes found in cited sources actually support
// the surrounding claims in reply. Unsupported citations are marked SourceCheckUnsupported.
// Errors and timeouts leave citations unchanged so an answer never fails here.
func (s *Service) verifyClaims(ctx context.Context, w *work, reply string, cited []links.Citation, list []Source) {
	if reply == "" || len(list) == 0 || !s.hasDecisionModel() {
		return
	}
	type pair struct {
		idx   int
		claim string
		quote string
	}
	var pairs []pair
	for i := range list {
		if i >= len(cited) || list[i].Check != SourceCheckFound {
			continue
		}
		claim := extractClaim(reply, cited[i])
		if claim == "" {
			continue
		}
		pairs = append(pairs, pair{idx: i, claim: claim, quote: list[i].Quote})
		if len(pairs) >= maxClaimChecks {
			break
		}
	}
	if len(pairs) == 0 {
		return
	}
	w.report("Checking claims against sources…")

	criteria := &schemas.DecisionCriteria{
		True:  schemas.NewDecisionText("The quoted source supports, confirms, or is consistent with the claim."),
		False: schemas.NewDecisionText("The quoted source contradicts, overstates, or does not support the claim."),
	}
	for batch := range slices.Chunk(pairs, claimBatchSize) {
		if ctx.Err() != nil {
			return
		}
		var b strings.Builder
		b.WriteString("Evaluate whether each quoted source excerpt supports the claim written right before it.\n\n")
		questions := make([]schemas.DecisionQuestion, len(batch))
		for j, p := range batch {
			fmt.Fprintf(&b, "[%d]\nClaim: %s\nQuoted source: %s\n\n", j+1, p.claim, p.quote)
			name := fmt.Sprintf("claim_%d", j+1)
			questions[j] = schemas.DecisionQuestion{
				Type:         schemas.DecisionTypePredicate,
				Name:         &name,
				Instructions: schemas.NewDecisionText(fmt.Sprintf("Does the quoted source in [%d] support the claim in [%d]?", j+1, j+1)),
				Criteria:     criteria,
			}
		}
		inputText := b.String()
		callCtx, cancel := context.WithTimeout(ctx, claimBatchTimeout)
		resp, cost, err := s.decide(callCtx, &schemas.BifrostDecisionRequest{
			Input:     schemas.DecisionInput{Text: &inputText},
			Questions: questions,
		})
		cancel()
		if err != nil {
			continue
		}
		w.spent = append(w.spent, cost)
		if resp == nil || len(resp.Answers) != len(batch) {
			continue
		}
		for j, ans := range resp.Answers {
			if ans.Type == schemas.DecisionTypePredicate && ans.Probability != nil && *ans.Probability < claimUnsupportedBelow {
				list[batch[j].idx].Check = SourceCheckUnsupported
			}
		}
	}
}

// extractClaim returns the sentence or clause in reply immediately preceding a citation.
func extractClaim(reply string, c links.Citation) string {
	if c.From <= 0 || c.From > len(reply) {
		return ""
	}
	// Find the start of the markdown link that owns the title at c.From.
	pos := c.From
	// Skip backward over the URL inside "(url" to the "](".
	openParen := strings.LastIndex(reply[:pos], "](")
	if openParen < 0 || pos-openParen > 2048 {
		return ""
	}
	// Ensure there is no closing ')' between "](" and c.From (which would mean a
	// reference definition "[1]: url \"quote\"" rather than an inline link).
	if strings.Contains(reply[openParen+2:pos], ")") {
		return ""
	}
	openBracket := strings.LastIndexByte(reply[:openParen], '[')
	if openBracket < 0 || openParen-openBracket > 256 {
		return ""
	}
	// Walk backward from openBracket to find the start of this sentence or line.
	end := openBracket
	start := max(0, end-claimContextBytes)
	// Keep valid UTF-8 boundary.
	for start < end && !utf8.RuneStart(reply[start]) {
		start++
	}
	window := reply[start:end]
	// Cut at paragraph / newline boundary first.
	if nl := strings.LastIndexByte(window, '\n'); nl >= 0 {
		window = window[nl+1:]
	}
	// Trim trailing whitespace before checking sentence boundaries.
	window = strings.TrimRight(window, " \t([{")
	// Look for the last sentence terminator (". ", "! ", "? ") before this clause.
	cut := -1
	for _, sep := range []string{". ", "! ", "? "} {
		if at := strings.LastIndex(window, sep); at > cut {
			cut = at + len(sep)
		}
	}
	if cut > 0 && cut < len(window) {
		window = window[cut:]
	}
	claim := strings.TrimSpace(links.Plain(window))
	claim = strings.TrimLeft(claim, "-*#> \t")
	claim = strings.TrimSpace(claim)
	if len(claim) < 8 {
		return ""
	}
	return claim
}

// --- 3. Pre-turn skill & guide-topic routing ---

// routeBeforeTurn evaluates candidate auto-trigger skills and unloaded guide topics
// in one fast DecisionRequest before turn 1 so matching skills and topics are ready
// immediately. On warm chats, newly loaded topics go into w.in.Guides (and skills into
// w.in.ActiveSkills) so the cached system prompt prefix stays untouched.
func (s *Service) routeBeforeTurn(ctx context.Context, w *work) {
	if !s.hasDecisionModel() || w.NewPicture != nil || w.about != nil || w.role != "" {
		return
	}
	if w.journal != nil && len(w.journal.before) > 0 {
		return
	}

	// Candidate skills: auto-trigger in-scope skills not already active or previously loaded.
	loadedPaths := map[string]bool{}
	for _, sk := range w.in.ActiveSkills {
		loadedPaths[sk.Path] = true
	}
	for p := range w.hadBefore().files {
		loadedPaths[p] = true
	}
	var candSkills []offeredSkill
	for _, sk := range w.skills {
		if loadedPaths[sk.Path] {
			continue
		}
		candSkills = append(candSkills, sk)
		if len(candSkills) >= routeSkillCap {
			break
		}
	}

	// Candidate guide topics: topics not yet loaded and allowed for this run.
	var candTopics []tools.Topic
	for _, topic := range tools.Topics {
		if w.target != nil && slices.Contains(notInTask, topic.Name) {
			continue
		}
		if slices.Contains(w.topics, topic.Name) {
			continue
		}
		candTopics = append(candTopics, topic)
	}
	if len(candSkills) == 0 && len(candTopics) == 0 {
		return
	}

	var b strings.Builder
	fmt.Fprintf(&b, "User request: %s\n", offset.Left(strings.TrimSpace(w.Prompt), min(len(w.Prompt), 2000)))
	if w.in.Document != "" {
		fmt.Fprintf(&b, "Open note: %s\n", w.in.Document)
	}
	if w.in.Open != nil && w.in.Open.Markdown != "" {
		fmt.Fprintf(&b, "Open file: %s\n", w.in.Open.Markdown)
	}
	if w.scope != "" && w.in.Selection {
		fmt.Fprintf(&b, "Selected text: %s\n", offset.Left(strings.TrimSpace(w.scope), min(len(w.scope), 400)))
	}
	inputText := b.String()

	questions := make([]schemas.DecisionQuestion, 0, len(candSkills)+len(candTopics))
	skillCriteria := &schemas.DecisionCriteria{
		True:  schemas.NewDecisionText("The request directly matches this skill's purpose and instructions."),
		False: schemas.NewDecisionText("This skill is unrelated or unnecessary for the request."),
	}
	topicCriteria := &schemas.DecisionCriteria{
		True:  schemas.NewDecisionText("Handling this request requires the specialized tools or syntax described by this guide topic."),
		False: schemas.NewDecisionText("This guide topic is not needed for this request."),
	}
	for i, sk := range candSkills {
		name := fmt.Sprintf("skill_%d", i)
		desc := offset.Left(strings.TrimSpace(oneLine(sk.Description)), min(len(sk.Description), 300))
		questions = append(questions, schemas.DecisionQuestion{
			Type:         schemas.DecisionTypePredicate,
			Name:         &name,
			Instructions: schemas.NewDecisionText(fmt.Sprintf("Should the skill %q (%s) be loaded to handle this request?", sk.Name, desc)),
			Criteria:     skillCriteria,
		})
	}
	for i, topic := range candTopics {
		name := fmt.Sprintf("topic_%d", i)
		questions = append(questions, schemas.DecisionQuestion{
			Type:         schemas.DecisionTypePredicate,
			Name:         &name,
			Instructions: schemas.NewDecisionText(fmt.Sprintf("Does handling this request need Folio's %q guide topic (%s)?", topic.Name, topic.Description)),
			Criteria:     topicCriteria,
		})
	}

	callCtx, cancel := context.WithTimeout(ctx, routeTimeout)
	defer cancel()
	resp, cost, err := s.decide(callCtx, &schemas.BifrostDecisionRequest{
		Input:     schemas.DecisionInput{Text: &inputText},
		Questions: questions,
	})
	if err != nil {
		return
	}
	w.spent = append(w.spent, cost)
	if resp == nil || len(resp.Answers) != len(questions) {
		return
	}

	type hit struct {
		name string
		prob float64
	}
	var skillHits, topicHits []hit
	for i, sk := range candSkills {
		ans := resp.Answers[i]
		if ans.Type == schemas.DecisionTypePredicate && ans.Probability != nil && *ans.Probability >= routeMatchThreshold {
			skillHits = append(skillHits, hit{name: sk.Name, prob: *ans.Probability})
		}
	}
	offsetTopics := len(candSkills)
	for i, topic := range candTopics {
		ans := resp.Answers[offsetTopics+i]
		if ans.Type == schemas.DecisionTypePredicate && ans.Probability != nil && *ans.Probability >= routeMatchThreshold {
			topicHits = append(topicHits, hit{name: topic.Name, prob: *ans.Probability})
		}
	}
	slices.SortFunc(skillHits, func(a, b hit) int { return cmp.Compare(b.prob, a.prob) })
	slices.SortFunc(topicHits, func(a, b hit) int { return cmp.Compare(b.prob, a.prob) })
	if len(skillHits) > routeMaxAutoSkills {
		skillHits = skillHits[:routeMaxAutoSkills]
	}
	if len(topicHits) > routeMaxAutoTopics {
		topicHits = topicHits[:routeMaxAutoTopics]
	}

	if len(skillHits) > 0 {
		refs := make([]string, len(skillHits))
		for i, h := range skillHits {
			refs[i] = h.name
		}
		w.loadSkills(s, refs, true)
	}
	if len(topicHits) > 0 {
		before := len(w.topics)
		for _, h := range topicHits {
			w.learn(h.name)
		}
		if w.warm {
			for _, name := range w.topics[before:] {
				if topic, ok := tools.TopicNamed(name); ok {
					if w.in.Guides == nil {
						w.in.Guides = map[string]string{}
					}
					w.in.Guides[topic.Name] = topic.Text
				}
			}
		} else {
			w.known = w.topics
		}
	}
}

// --- 4. Assistant bulk screening tool (screen_items) ---

type screenItemInput struct {
	ID   string `json:"id,omitempty"`
	Path string `json:"path,omitempty"`
	Text string `json:"text,omitempty"`
}

type screenQuestionInput struct {
	Name    string   `json:"name"`
	Kind    string   `json:"kind"` // "predicate" | "choice" | "score"
	Prompt  string   `json:"prompt"`
	Choices []string `json:"choices,omitempty"`
	Levels  []string `json:"levels,omitempty"`
}

type screenItemsArgs struct {
	Purpose   string                `json:"purpose"`
	Items     []screenItemInput     `json:"items"`
	Questions []screenQuestionInput `json:"questions"`
}

var screenItems = tools.DefineWith(tools.Tool{
	Name: "screen_items",
	Description: "Evaluate 1 to 32 notes, files, or text items against 1 to 6 closed-set predicate, choice, or score questions in parallel using the decision model. " +
		"Faster and cheaper than ask_helpers when triaging, filtering, or scoring many candidates.",
	Activity: "Screening items…",
	Did:      "Screened",
	Needs:    []tools.Scope{tools.Read},
}, tools.SchemaOf(`{"type":"object","additionalProperties":false,"required":["purpose","items","questions"],"properties":{
  "purpose":{"type":"string","description":"2–6 word label shown in activity, e.g. 'Has open action items'"},
  "items":{"type":"array","description":"1 to 32 notes/files (path) or inline snippets (text)","items":{"type":"object","additionalProperties":false,"properties":{
    "id":{"type":"string","description":"Optional label when passing inline text"},
    "path":{"type":"string","description":"Vault path or ID of a note, PDF, document, or text file"},
    "text":{"type":"string","description":"Inline text excerpt (up to 4 KiB)"}
  }}},
  "questions":{"type":"array","description":"1 to 6 closed-set questions answered for every item","items":{"type":"object","additionalProperties":false,"required":["name","kind","prompt"],"properties":{
    "name":{"type":"string","description":"Short unique key for this question"},
    "kind":{"type":"string","enum":["predicate","choice","score"]},
    "prompt":{"type":"string","description":"Question evaluated against each item"},
    "choices":{"type":"array","description":"2–12 options when kind is choice","items":{"type":"string"}},
    "levels":{"type":"array","description":"2–10 ordered rubric labels (lowest to highest) when kind is score","items":{"type":"string"}}
  }}}
}}`), func(_ *tools.Call, in screenItemsArgs) (tools.Fields, error) {
	in.Purpose = strings.TrimSpace(oneLine(in.Purpose))
	if in.Purpose == "" || len(in.Purpose) > 120 {
		return nil, problem("invalid_arguments", "Give a short purpose of 1 to 120 bytes.")
	}
	if len(in.Items) == 0 || len(in.Items) > maxScreenItems {
		return nil, problem("invalid_arguments", fmt.Sprintf("Give 1 to %d items.", maxScreenItems))
	}
	for i := range in.Items {
		in.Items[i].ID = strings.TrimSpace(in.Items[i].ID)
		in.Items[i].Path = strings.TrimSpace(in.Items[i].Path)
		in.Items[i].Text = strings.TrimSpace(in.Items[i].Text)
		if in.Items[i].Path == "" && in.Items[i].Text == "" {
			return nil, problem("invalid_arguments", fmt.Sprintf("Item %d needs either path or text.", i+1))
		}
		if len(in.Items[i].Text) > screenItemBytes {
			return nil, problem("invalid_arguments", fmt.Sprintf("Item %d text exceeds %d bytes.", i+1, screenItemBytes))
		}
	}
	if len(in.Questions) == 0 || len(in.Questions) > maxScreenQuestions {
		return nil, problem("invalid_arguments", fmt.Sprintf("Give 1 to %d questions.", maxScreenQuestions))
	}
	seenQ := map[string]bool{}
	for i := range in.Questions {
		q := &in.Questions[i]
		q.Name = strings.TrimSpace(q.Name)
		q.Prompt = strings.TrimSpace(q.Prompt)
		if !validName(q.Name, 64) || seenQ[q.Name] {
			return nil, problem("invalid_arguments", "Each question needs a unique name of up to 64 characters.")
		}
		seenQ[q.Name] = true
		if q.Prompt == "" || len(q.Prompt) > 512 {
			return nil, problem("invalid_arguments", fmt.Sprintf("Question %q needs a prompt of 1 to 512 bytes.", q.Name))
		}
		switch q.Kind {
		case "predicate":
		case "choice":
			if len(q.Choices) < 2 || len(q.Choices) > maxScreenChoices {
				return nil, problem("invalid_arguments", fmt.Sprintf("Choice question %q needs 2 to %d options.", q.Name, maxScreenChoices))
			}
			seenC := map[string]bool{}
			for j := range q.Choices {
				q.Choices[j] = strings.TrimSpace(q.Choices[j])
				if q.Choices[j] == "" || seenC[q.Choices[j]] {
					return nil, problem("invalid_arguments", fmt.Sprintf("Choice question %q needs distinct non-empty options.", q.Name))
				}
				seenC[q.Choices[j]] = true
			}
		case "score":
			if len(q.Levels) < 2 || len(q.Levels) > maxScreenLevels {
				return nil, problem("invalid_arguments", fmt.Sprintf("Score question %q needs 2 to %d levels.", q.Name, maxScreenLevels))
			}
			for j := range q.Levels {
				q.Levels[j] = strings.TrimSpace(q.Levels[j])
				if q.Levels[j] == "" {
					return nil, problem("invalid_arguments", fmt.Sprintf("Score question %q needs non-empty level labels.", q.Name))
				}
			}
		default:
			return nil, problem("invalid_arguments", fmt.Sprintf("Question %q kind must be predicate, choice, or score.", q.Name))
		}
	}
	return tools.Fields{"screen": in}, nil
})

type screenAnswer struct {
	Kind          string             `json:"kind"`
	Probability   *float64           `json:"probability,omitempty"`
	Yes           *bool              `json:"yes,omitempty"`
	Choice        string             `json:"choice,omitempty"`
	Score         *float64           `json:"score,omitempty"`
	Level         string             `json:"level,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
	Refused       bool               `json:"refused,omitzero"`
}

type screenItemResult struct {
	ID      string                  `json:"id,omitempty"`
	Path    string                  `json:"path,omitempty"`
	Label   string                  `json:"label"`
	Answers map[string]screenAnswer `json:"answers,omitempty"`
	Error   string                  `json:"error,omitempty"`
}

func (w *work) runScreenItems(ctx context.Context, c *tools.Call, args screenItemsArgs) (tools.Fields, error) {
	if w.decide == nil {
		return nil, problem("unavailable", "No decision model is configured.")
	}
	// Resolve all item texts under a shared read lock before making network calls.
	type preparedItem struct {
		id    string
		path  string
		label string
		text  string
		err   string
	}
	items := make([]preparedItem, len(args.Items))
	allFiles := true
	func() {
		defer w.readDesk()()
		for i, in := range args.Items {
			if in.Path == "" {
				allFiles = false
				label := cmp.Or(in.ID, fmt.Sprintf("Item %d", i+1))
				items[i] = preparedItem{id: in.ID, label: label, text: offset.Left(in.Text, min(len(in.Text), screenItemBytes))}
				continue
			}
			resolvedPath, label, text, errMsg := w.readScreenTarget(ctx, c, in.Path)
			items[i] = preparedItem{id: in.ID, path: cmp.Or(resolvedPath, in.Path), label: cmp.Or(label, in.ID, in.Path), text: text, err: errMsg}
		}
	}()

	// Build reusable Bifrost DecisionQuestions.
	questions := make([]schemas.DecisionQuestion, len(args.Questions))
	for i, q := range args.Questions {
		name := q.Name
		dq := schemas.DecisionQuestion{
			Name:         &name,
			Instructions: schemas.NewDecisionText(q.Prompt),
		}
		switch q.Kind {
		case "predicate":
			dq.Type = schemas.DecisionTypePredicate
		case "choice":
			dq.Type = schemas.DecisionTypeChoice
			dq.Choices = make([]schemas.DecisionChoice, len(q.Choices))
			for j, opt := range q.Choices {
				v := opt
				dq.Choices[j] = schemas.DecisionChoice{Value: schemas.DecisionScalar{Str: &v}}
			}
		case "score":
			dq.Type = schemas.DecisionTypeScore
			dq.Levels = make([]schemas.DecisionLevel, len(q.Levels))
			for j, lvl := range q.Levels {
				dq.Levels[j] = schemas.DecisionLevel{Label: lvl}
			}
		}
		questions[i] = dq
	}

	// Evaluate items concurrently with bounded parallelism.
	results := make([]screenItemResult, len(items))
	var spendMu sync.Mutex
	var spent []spending
	places := make(chan struct{}, screenWorkers)
	var wg sync.WaitGroup
	for i, item := range items {
		if item.err != "" {
			results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Error: item.err}
			continue
		}
		wg.Go(func() {
			defer survive("AI screen_items", func() {
				results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Error: "Evaluation failed."}
			})
			select {
			case places <- struct{}{}:
				defer func() { <-places }()
			case <-ctx.Done():
				results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Error: "Canceled."}
				return
			}
			var inputText string
			if item.path != "" {
				inputText = fmt.Sprintf("File: %s\n\n%s", item.path, item.text)
			} else if item.id != "" {
				inputText = fmt.Sprintf("Item: %s\n\n%s", item.id, item.text)
			} else {
				inputText = item.text
			}
			callCtx, cancel := context.WithTimeout(ctx, screenItemTimeout)
			resp, cost, err := w.decide(callCtx, &schemas.BifrostDecisionRequest{
				Input:     schemas.DecisionInput{Text: &inputText},
				Questions: questions,
			})
			cancel()
			if err != nil {
				results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Error: err.Error()}
				return
			}
			spendMu.Lock()
			spent = append(spent, cost)
			spendMu.Unlock()
			if resp == nil || len(resp.Answers) != len(args.Questions) {
				results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Error: "Incomplete decision response."}
				return
			}
			ansMap := make(map[string]screenAnswer, len(args.Questions))
			for j, q := range args.Questions {
				ansMap[q.Name] = formatScreenAnswer(q, resp.Answers[j])
			}
			results[i] = screenItemResult{ID: item.id, Path: item.path, Label: item.label, Answers: ansMap}
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	w.paid = append(w.paid, spent...)

	succeeded := 0
	for _, r := range results {
		if r.Error == "" {
			succeeded++
		}
	}
	if succeeded == 0 {
		msg := "Could not evaluate any items."
		if len(results) > 0 && results[0].Error != "" {
			msg += " " + results[0].Error
		}
		return nil, problem("failed", msg)
	}

	noun := "items"
	if allFiles {
		noun = "notes"
	}
	summaryNote, summary := summarizeScreening(args.Questions[0], results)
	return tools.Fields{
		"purpose": args.Purpose,
		"noun":    noun,
		"note":    summaryNote,
		"summary": summary,
		"results": results,
	}, nil
}

func (w *work) readScreenTarget(ctx context.Context, c *tools.Call, ref string) (resolvedPath, label, text, errMsg string) {
	find := func(state tools.State) (vault.Document, error) {
		doc, err := c.Find(tools.Target{Ref: strings.TrimPrefix(ref, "/"), State: state})
		if err != nil {
			doc, err = c.Find(tools.Target{Ref: ref, State: state})
		}
		return doc, err
	}
	doc, err := find(tools.InPlace)
	if err != nil {
		return "", "", "", "File not found."
	}
	resolvedPath = doc.Path
	label = strings.TrimSuffix(doc.Path, ".md")
	if doc.Kind == vault.KindNote {
		full, err := find(tools.NoteInPlace)
		if err != nil {
			return resolvedPath, label, "", "Could not read note."
		}
		return resolvedPath, label, offset.Left(full.Text, min(len(full.Text), screenItemBytes)), ""
	}
	if doc.Kind != vault.KindAsset {
		return resolvedPath, label, "", "Folders cannot be screened directly; pass note paths."
	}
	data, err := readAsset(w.staged, doc.Entry)
	if err != nil {
		return resolvedPath, label, "", "Could not read file."
	}
	switch {
	case strings.EqualFold(path.Ext(doc.Path), ".pdf"):
		if w.pdfs == nil {
			return resolvedPath, label, "", "PDF reader is unavailable."
		}
		parsed, err := w.pdfs.Read(ctx, data)
		if err != nil {
			return resolvedPath, label, "", "Could not read PDF."
		}
		joined := strings.TrimSpace(strings.Join(parsed.Pages, "\n\n"))
		return resolvedPath, label, offset.Left(joined, min(len(joined), screenItemBytes)), ""
	case document.Supported(doc.Path):
		_, sections, err := document.ExtractSections(ctx, doc.Path, data)
		if err != nil {
			return resolvedPath, label, "", "Could not read document."
		}
		joined := strings.TrimSpace(strings.Join(sections, "\n\n"))
		return resolvedPath, label, offset.Left(joined, min(len(joined), screenItemBytes)), ""
	case vault.TextPath(doc.Path):
		if utf8.Valid(data) && bytes.IndexByte(data, 0) < 0 {
			s := string(data)
			return resolvedPath, label, offset.Left(s, min(len(s), screenItemBytes)), ""
		}
	}
	return resolvedPath, label, "", "Unsupported file type for text screening."
}

func formatScreenAnswer(q screenQuestionInput, ans schemas.DecisionAnswer) screenAnswer {
	out := screenAnswer{Kind: q.Kind}
	if ans.Type == schemas.DecisionTypeRefusal {
		out.Refused = true
		return out
	}
	if len(ans.Probabilities) > 0 {
		probs := make(map[string]float64, len(ans.Probabilities))
		for _, p := range ans.Probabilities {
			key := ""
			if p.Label != nil && *p.Label != "" {
				key = *p.Label
			} else if k, ok := p.Value.Key(); ok {
				key = k
			}
			if key != "" {
				probs[key] = math.Round(p.Probability*1000) / 1000
			}
		}
		if len(probs) > 0 {
			out.Probabilities = probs
		}
	}
	switch q.Kind {
	case "predicate":
		if ans.Probability != nil {
			p := math.Round(*ans.Probability*1000) / 1000
			yes := p >= 0.5
			out.Probability = &p
			out.Yes = &yes
		}
	case "choice":
		if ans.Choice != nil {
			if k, ok := ans.Choice.Key(); ok {
				out.Choice = k
			}
		}
	case "score":
		if ans.Score != nil {
			sc := math.Round(*ans.Score*1000) / 1000
			out.Score = &sc
			if len(q.Levels) > 0 {
				idx := int(math.Round(sc))
				idx = max(0, min(idx, len(q.Levels)-1))
				out.Level = q.Levels[idx]
			}
		}
	}
	return out
}

func summarizeScreening(primary screenQuestionInput, results []screenItemResult) (string, *ScreenSummary) {
	var matched, other []string
	var matchedLabel, otherLabel string
	switch primary.Kind {
	case "predicate":
		matchedLabel, otherLabel = "Yes", "No"
		for _, r := range results {
			if r.Error != "" {
				continue
			}
			ans := r.Answers[primary.Name]
			if ans.Yes != nil && *ans.Yes {
				matched = append(matched, r.Label)
			} else {
				other = append(other, r.Label)
			}
		}
	case "score":
		mid := float64(len(primary.Levels)-1) / 2.0
		matchedLabel = primary.Levels[len(primary.Levels)-1]
		otherLabel = primary.Levels[0]
		for _, r := range results {
			if r.Error != "" {
				continue
			}
			ans := r.Answers[primary.Name]
			if ans.Score != nil && *ans.Score >= mid {
				matched = append(matched, r.Label)
			} else {
				other = append(other, r.Label)
			}
		}
	case "choice":
		counts := map[string]int{}
		for _, r := range results {
			if r.Error != "" {
				continue
			}
			if ch := r.Answers[primary.Name].Choice; ch != "" {
				counts[ch]++
			}
		}
		topChoice, topCount := "", 0
		for _, opt := range primary.Choices {
			if counts[opt] > topCount {
				topChoice, topCount = opt, counts[opt]
			}
		}
		matchedLabel, otherLabel = cmp.Or(topChoice, "Matched"), "Other"
		for _, r := range results {
			if r.Error != "" {
				continue
			}
			if topChoice != "" && r.Answers[primary.Name].Choice == topChoice {
				matched = append(matched, r.Label)
			} else {
				other = append(other, r.Label)
			}
		}
	}
	summary := &ScreenSummary{
		MatchedLabel: matchedLabel,
		OtherLabel:   otherLabel,
	}
	if len(matched) > screenSummaryShown {
		summary.Matched = matched[:screenSummaryShown]
		summary.MatchedMore = len(matched) - screenSummaryShown
	} else {
		summary.Matched = matched
	}
	if len(other) > screenSummaryShown {
		summary.Other = other[:screenSummaryShown]
		summary.OtherMore = len(other) - screenSummaryShown
	} else {
		summary.Other = other
	}
	note := fmt.Sprintf("%d matched", len(matched))
	if primary.Kind == "choice" && matchedLabel != "" && len(matched) > 0 {
		note = fmt.Sprintf("%d %s", len(matched), matchedLabel)
	}
	return note, summary
}

func (w *work) screenActivity(call toolCall, r result) (Activity, bool) {
	if r.Failed {
		return Activity{}, false
	}
	var out struct {
		Purpose string             `json:"purpose"`
		Noun    string             `json:"noun"`
		Note    string             `json:"note"`
		Summary *ScreenSummary     `json:"summary"`
		Results []screenItemResult `json:"results"`
	}
	if json.Unmarshal([]byte(r.Content), &out) != nil || len(out.Results) == 0 {
		return Activity{}, false
	}
	noun := cmp.Or(out.Noun, "items")
	if len(out.Results) == 1 {
		noun = strings.TrimSuffix(noun, "s")
	}
	return Activity{
		Kind:   ActivityKindDecision,
		Text:   fmt.Sprintf("Screened %d %s for", len(out.Results), noun),
		Query:  out.Purpose,
		Note:   out.Note,
		Screen: out.Summary,
	}, true
}
