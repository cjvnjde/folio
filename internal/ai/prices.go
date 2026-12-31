package ai

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"log"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// What an answer cost. OpenRouter says it with each answer. For any other provider,
// Folio multiplies the tokens by a price: the one that the owner wrote down, else that
// of the provider's own list of models, else that of the public list of models.dev,
// which it looks up by the name of the model. So a model behind a proxy has a price
// too, as long as it kept its name.
//
// The list is only downloaded: nobody learns which model it is for.

const marketSchema = `
CREATE TABLE IF NOT EXISTS ai_market (
 id INTEGER PRIMARY KEY CHECK (id=1),
 at INTEGER NOT NULL,
 models BLOB NOT NULL
);`

const (
	// Prices change rarely, and new models come every week.
	marketAge  = 24 * time.Hour
	marketWait = 20 * time.Second
	million    = 1_000_000
)

// price is what a model costs, in US dollars for a million tokens.
type price struct {
	Read    float64  `json:"r"`
	Written float64  `json:"w"`
	Cached  *float64 `json:"c,omitempty"` // or as much as Read
	Kept    *float64 `json:"k,omitempty"`
	// Long are the prices of longer requests, the shortest first.
	Long []longPrice `json:"l,omitempty"`
}

type longPrice struct {
	Over int `json:"o"` // tokens that the model reads
	price
}

func (p price) of(u used) float64 {
	for _, long := range p.Long {
		if u.Read > long.Over {
			p = long.price
		}
	}
	at := func(special *float64) float64 {
		if special == nil {
			return p.Read
		}
		return *special
	}
	return (float64(u.Read-u.Cached-u.Kept)*p.Read + float64(u.Cached)*at(p.Cached) + float64(u.Kept)*at(p.Kept) + float64(u.Written)*p.Written) / million
}

// shown is the price as the settings show it.
func (p price) shown() *ModelPrice {
	return &ModelPrice{Read: p.Read, Written: p.Written, Cached: p.Cached}
}

func (p ModelPrice) price() price { return price{Read: p.Read, Written: p.Written, Cached: p.Cached} }

func (p ModelPrice) valid() bool {
	ok := func(n float64) bool { return n >= 0 && n <= million }
	return ok(p.Read) && ok(p.Written) && (p.Cached == nil || ok(*p.Cached))
}

// parsePrice reads the prices of a list like that of OpenRouter, for one token each.
func parsePrice(raw jsontext.Value) *price {
	type listed struct {
		Read    jsontext.Value `json:"prompt"`
		Written jsontext.Value `json:"completion"`
		Cached  jsontext.Value `json:"input_cache_read"`
		Kept    jsontext.Value `json:"input_cache_write"`
		Over    int            `json:"min_prompt_tokens"`
	}
	var in struct {
		listed
		Long []listed `json:"overrides"`
	}
	if raw.Kind() != '{' || json.Unmarshal(raw, &in) != nil {
		return nil
	}
	number := func(v jsontext.Value) *float64 {
		n, err := strconv.ParseFloat(strings.Trim(string(v), `"`), 64)
		if err != nil || n < 0 || n > 1 {
			return nil
		}
		n *= million
		return &n
	}
	convert := func(l listed) *price {
		read, written := number(l.Read), number(l.Written)
		if read == nil || written == nil {
			return nil
		}
		return &price{Read: *read, Written: *written, Cached: number(l.Cached), Kept: number(l.Kept)}
	}
	p := convert(in.listed)
	if p == nil {
		return nil
	}
	for _, long := range in.Long {
		if other := convert(long); other != nil && long.Over > 0 {
			p.Long = append(p.Long, longPrice{long.Over, *other})
		}
	}
	slices.SortFunc(p.Long, func(a, b longPrice) int { return cmp.Compare(a.Over, b.Over) })
	return p
}

// market is the public list of models, by their plain names.
type market struct {
	loading sync.Mutex // held while the list is on its way
	mu      sync.Mutex
	at      time.Time
	tried   time.Time
	models  map[string]marketModel
	url     string
}

type marketModel struct {
	Price  *price `json:"p,omitempty"`
	Window int    `json:"n,omitzero"`
}

// The names of a model differ: anthropic/claude-opus-5.6, claude-opus-5-6-20261101,
// claude-opus-5-6(high) and work/claude-opus-5-6 are the same.
var (
	thinkingLevel = regexp.MustCompile(`\([a-z0-9 -]*\)$|[:@][a-z0-9.-]*$`)
	versionOf     = regexp.MustCompile(`-(20\d{6}|20\d{2}-\d{2}-\d{2}|latest|preview|exp|thinking|minimal|low|medium|high|xhigh)$`)
)

func plainName(model string) string {
	_, model = splitModel(model)
	name := strings.ToLower(strings.TrimSpace(model))
	name = thinkingLevel.ReplaceAllString(name, "")
	name = name[strings.LastIndex(name, "/")+1:]
	return strings.NewReplacer(".", "-", "_", "-", " ", "-").Replace(name)
}

// otherNames are those to try for a model, the best first.
func otherNames(model string) []string {
	names := []string{plainName(model)}
	for {
		last := names[len(names)-1]
		shorter := versionOf.ReplaceAllString(last, "")
		if shorter == last || shorter == "" {
			return names
		}
		names = append(names, shorter)
	}
}

// Who makes models has the price that counts. The others sell them again.
var makers = []string{"anthropic", "openai", "google", "xai", "deepseek", "mistral", "moonshotai", "zai", "alibaba", "minimax", "meta", "cohere", "stepfun", "xiaomi", "openrouter"}

// parseMarket makes the list of names from that of models.dev.
func parseMarket(r io.Reader) (map[string]marketModel, error) {
	type listed struct {
		Read    *float64 `json:"input"`
		Written *float64 `json:"output"`
		Cached  *float64 `json:"cache_read"`
		Kept    *float64 `json:"cache_write"`
	}
	var in map[string]struct {
		Models map[string]struct {
			Cost struct {
				listed
				Tiers []struct {
					listed
					Tier struct {
						Type string `json:"type"`
						Size int    `json:"size"`
					} `json:"tier"`
				} `json:"tiers"`
			} `json:"cost"`
			Limit struct {
				Context int `json:"context"`
			} `json:"limit"`
		} `json:"models"`
	}
	if err := json.UnmarshalRead(r, &in); err != nil {
		return nil, err
	}
	convert := func(l listed) *price {
		if l.Read == nil || l.Written == nil || *l.Read < 0 || *l.Written < 0 || *l.Read+*l.Written == 0 {
			return nil // Free, or part of a subscription there. That says nothing about elsewhere.
		}
		return &price{Read: *l.Read, Written: *l.Written, Cached: l.Cached, Kept: l.Kept}
	}
	sellers := slices.Concat(makers, slices.DeleteFunc(slices.Sorted(maps.Keys(in)), func(id string) bool { return slices.Contains(makers, id) }))
	out := make(map[string]marketModel)
	for _, seller := range sellers {
		models := in[seller].Models
		for _, id := range slices.Sorted(maps.Keys(models)) {
			m := models[id]
			one := marketModel{Price: convert(m.Cost.listed), Window: max(0, m.Limit.Context)}
			if one.Price == nil {
				continue
			}
			for _, t := range m.Cost.Tiers {
				if long := convert(t.listed); long != nil && t.Tier.Type == "context" && t.Tier.Size > 0 {
					one.Price.Long = append(one.Price.Long, longPrice{t.Tier.Size, *long})
				}
			}
			slices.SortFunc(one.Price.Long, func(a, b longPrice) int { return cmp.Compare(a.Over, b.Over) })
			for _, name := range otherNames(id) {
				if _, ok := out[name]; !ok {
					out[name] = one
				}
			}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no models")
	}
	return out, nil
}

// find looks a model up in the list, and gets the list first if it is old.
func (s *Service) find(ctx context.Context, model string) (marketModel, bool) {
	s.refreshMarket(ctx)
	s.market.mu.Lock()
	defer s.market.mu.Unlock()
	for _, name := range otherNames(model) {
		if m, ok := s.market.models[name]; ok {
			return m, true
		}
	}
	return marketModel{}, false
}

func (s *Service) refreshMarket(ctx context.Context) {
	m := &s.market
	if m.url == "" {
		return
	}
	m.loading.Lock()
	defer m.loading.Unlock()
	m.mu.Lock()
	fresh := time.Since(m.at) < marketAge || time.Since(m.tried) < time.Hour
	m.mu.Unlock()
	if fresh {
		return
	}
	models, err := getMarket(ctx, m.url)
	m.mu.Lock()
	defer m.mu.Unlock()
	if !errors.Is(ctx.Err(), context.Canceled) { // Only then it is not to blame.
		m.tried = time.Now()
	}
	if err != nil {
		log.Printf("prices of AI models: %v", err)
		return // The old list is better than none.
	}
	m.models, m.at = models, time.Now()
	data, err := json.Marshal(models)
	if err == nil {
		_, err = s.db.Exec(`INSERT INTO ai_market(id,at,models) VALUES (1,?,?) ON CONFLICT DO UPDATE SET at=excluded.at,models=excluded.models`, m.at.UnixMilli(), data)
	}
	if err != nil {
		log.Printf("prices of AI models: %v", err)
	}
}

func getMarket(ctx context.Context, address string) (map[string]marketModel, error) {
	ctx, stop := context.WithTimeout(ctx, marketWait)
	defer stop()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("models.dev answered " + res.Status)
	}
	return parseMarket(io.LimitReader(res.Body, 64<<20))
}

func (s *Service) loadMarket() error {
	var at int64
	var data []byte
	err := s.db.QueryRow(`SELECT at,models FROM ai_market`).Scan(&at, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	// Of an older Folio, it can look different. Then a new one comes.
	if json.Unmarshal(data, &s.market.models) == nil {
		s.market.at = time.UnixMilli(at)
	}
	return nil
}

// priceOf is what a model costs, or nil when nobody knows.
func (s *Service) priceOf(ctx context.Context, model string) *price {
	if own, ok := s.Config().Prices[model]; ok {
		p := own.price()
		return &p
	}
	if m, ok := s.offered(ctx, model); ok && m.price != nil {
		return m.price
	}
	if m, ok := s.find(ctx, model); ok {
		return m.Price
	}
	return nil
}

// spending is one request to a model.
type spending struct {
	Role  ModelRole `json:"role"`
	Model string    `json:"model"`
	Used  used      `json:"used"`
}

func (w *work) spend(role ModelRole, model string, u used) {
	w.spent = append(w.spent, spending{role, model, u})
}

// bill adds up what the models of a run did and cost, one line for each.
func (s *Service) bill(ctx context.Context, spent []spending) []ModelCost {
	// Prices are nice to have, and the answer is there.
	ctx, stop := context.WithTimeout(ctx, marketWait)
	defer stop()
	prices := make(map[string]*price)
	var lines []ModelCost
	for _, one := range spent {
		at := slices.IndexFunc(lines, func(l ModelCost) bool { return l.Role == one.Role && l.Model == one.Model })
		if at < 0 {
			at = len(lines)
			lines = append(lines, ModelCost{Role: one.Role, Model: one.Model, Cost: new(float64), Exact: true})
		}
		line, u := &lines[at], one.Used
		line.Calls++
		line.Read += u.Read
		line.Cached += u.Cached
		line.Written += u.Written
		if !u.Billed {
			line.Exact = false
			p, known := prices[one.Model]
			// The lists have what a model takes for text. Pictures cost much more.
			if !known && one.Role != ModelRolePicture {
				p = s.priceOf(ctx, one.Model)
				prices[one.Model] = p
			}
			if p == nil {
				line.Cost = nil
			} else {
				u.Cost = p.of(u)
			}
		}
		if line.Cost != nil {
			*line.Cost += u.Cost
		}
	}
	slices.SortStableFunc(lines, func(a, b ModelCost) int { return cmp.Compare(slices.Index(roles, a.Role), slices.Index(roles, b.Role)) })
	return lines
}

// guess is about what a request took, for a provider that doesn't say.
func guess(q completionRequest, out completion) used {
	written := len(out.Content) + out.reasoning.size()
	for _, call := range out.ToolCalls {
		written += len(call.Function.Name) + len(call.Function.Arguments)
	}
	return used{Read: q.tokens(), Written: written / tokenBytes}
}

// plus is what the chat cost with one more answer. Those from before Folio counted say
// nothing.
func (c ChatCost) plus(answer []ModelCost) ChatCost {
	c.AtLeast = c.AtLeast || len(answer) == 0
	for _, line := range answer {
		if line.Cost == nil {
			c.AtLeast = true
			continue
		}
		c.Cost += *line.Cost
		c.Exact = c.Exact && line.Exact
	}
	return c
}

// mergeModelCosts combines two billed cost slices by (Role, Model), preserving
// exactness and canonical role order.
func mergeModelCosts(existing, added []ModelCost) []ModelCost {
	if len(added) == 0 {
		return existing
	}
	out := make([]ModelCost, 0, len(existing)+len(added))
	for _, line := range existing {
		cp := line
		if line.Cost != nil {
			v := *line.Cost
			cp.Cost = &v
		}
		out = append(out, cp)
	}
	for _, add := range added {
		at := slices.IndexFunc(out, func(l ModelCost) bool { return l.Role == add.Role && l.Model == add.Model })
		if at < 0 {
			cp := add
			if add.Cost != nil {
				v := *add.Cost
				cp.Cost = &v
			}
			out = append(out, cp)
			continue
		}
		line := &out[at]
		line.Calls += add.Calls
		line.Read += add.Read
		line.Cached += add.Cached
		line.Written += add.Written
		line.Exact = line.Exact && add.Exact
		if line.Cost == nil || add.Cost == nil {
			line.Cost = nil
		} else {
			*line.Cost += *add.Cost
		}
	}
	slices.SortStableFunc(out, func(a, b ModelCost) int { return cmp.Compare(slices.Index(roles, a.Role), slices.Index(roles, b.Role)) })
	return out
}

// chatCost sums the persisted cost of every turn currently in chat.
func (s *Service) chatCost(ctx context.Context, chat string) (*ChatCost, error) {
	sum := ChatCost{Exact: true}
	rows, err := s.db.QueryContext(ctx, `SELECT cost FROM ai_turns WHERE conversation_id=?`, chat)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		var before []ModelCost
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &before); err != nil {
			return nil, err
		}
		sum = sum.plus(before)
	}
	return &sum, rows.Err()
}

// soFar is what a chat cost with this answer.
func (s *Service) soFar(ctx context.Context, chat string, answer []ModelCost) (*ChatCost, error) {
	sum, err := s.chatCost(ctx, chat)
	if err != nil {
		return nil, err
	}
	total := sum.plus(answer)
	return &total, nil
}

// tally reads the tokens and the cost that a provider tells with an answer. It is
// nothing when it tells something else there.
func tally(raw jsontext.Value) used {
	var u struct {
		Prompt        int      `json:"prompt_tokens"`
		Output        int      `json:"completion_tokens"`
		Input         int      `json:"input_tokens"`
		Out           int      `json:"output_tokens"`
		Cost          *float64 `json:"cost"`
		CacheRead     int      `json:"cache_read_input_tokens"`
		CacheWrite    int      `json:"cache_creation_input_tokens"`
		CacheHit      int      `json:"prompt_cache_hit_tokens"`
		CachedContent int      `json:"cached_content_token_count"`
		Details       struct {
			Cached  int `json:"cached_tokens"`
			Written int `json:"cache_write_tokens"`
			Created int `json:"cache_creation_tokens"`
		} `json:"prompt_tokens_details"`
	}
	if raw.Kind() != '{' || json.Unmarshal(raw, &u) != nil || u.Prompt < 0 || u.Output < 0 || u.Input < 0 || u.Out < 0 {
		return used{}
	}
	cached := max(0, cmp.Or(u.Details.Cached, u.CacheRead, u.CacheHit, u.CachedContent))
	kept := max(0, cmp.Or(u.Details.Written, u.Details.Created, u.CacheWrite))
	read, written := u.Prompt, u.Output
	anthropicSplit := u.CacheRead > 0 || u.CacheWrite > 0
	if read == 0 && (u.Input > 0 || u.Out > 0 || anthropicSplit) {
		read, written = u.Input+cached+kept, cmp.Or(u.Output, u.Out)
	} else if anthropicSplit && read < cached+kept {
		read += cached + kept
	}
	out := used{Read: read, Cached: min(cached, read), Written: written}
	out.Kept = min(kept, read-out.Cached)
	if u.Cost != nil && *u.Cost >= 0 {
		out.Cost, out.Billed = *u.Cost, true
	}
	return out
}
