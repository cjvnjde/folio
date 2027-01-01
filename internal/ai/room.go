package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"strings"
)

// A run has no budget for what it reads. Long research reads more than a model can
// hold at once, so results that are done with make room for new ones: the model still
// sees that it made the call, and can make it again. It happens rarely and then for
// many results together, because the provider has to read everything after the first
// one again, and not from its cache.
//
// A run ends by itself when it goes in circles, and that is noticed here too.

const (
	// Results below this stay. They cost little.
	keptResult = 1 << 10
	// How many of the latest steps stay whole.
	keptSteps = 2
	// The most pictures that go along at once, in bytes. Providers turn down
	// a request that is much larger.
	shownBytes = 20 << 20

	clearedNote = "Cleared to make room, because you read it a while ago. Make the call again if you need it."

	// The same call with the same result, and calls in a row that failed.
	sameCalls   = 3
	circleCalls = 6
	failedCalls = 20
)

// measure learns from the provider how many tokens a request really had. Folio can
// only guess that from the bytes, and does not see all: a model's thinking is packed.
func (w *work) measure(q completionRequest, u used) {
	if guessed := q.tokens(); guessed > 0 && u.Read > 0 {
		w.scale = min(max(float64(u.Read)/float64(guessed), 0.25), 8)
	}
}

func (w *work) sizeOf(q completionRequest) int {
	if w.scale == 0 {
		return q.tokens()
	}
	return int(float64(q.tokens()) * w.scale)
}

// makeRoom clears old results when a request gets too long for the model. It tells
// whether it changed something.
func (s *Service) makeRoom(ctx context.Context, w *work, q completionRequest) bool {
	size := w.sizeOf(q)
	if size <= smallTokens {
		return false
	}
	win := s.window(ctx, w.Model)
	soft, hard := room(win), hardRoom(win)
	if size <= soft {
		return false
	}
	// A long chat before this message leaves little room for its results, which would be
	// cleared every few steps. A summary of it lasts.
	said := 0
	for _, t := range w.earlier {
		said += tokens(t.messages()...)
	}
	if float64(said)*max(w.scale, 1) > float64(soft)/2 && compactable(w.earlier) && s.shrink(ctx, w, q, soft) == nil {
		return true
	}
	if size <= hard {
		// Above softRoom on a large-window model, clear tool outputs only if doing so
		// brings the request back under softRoom or reclaims a full batch (soft/2).
		// Otherwise a single-turn burst with a large base would clear one result per
		// step and break prompt caching repeatedly.
		avail := w.clearable(keptSteps)
		if avail == 0 || (size-avail > soft && avail < soft/2) {
			return false
		}
		// Far below the limit, so that the next time is a while away.
		return w.clear(size-soft/3, keptSteps)
	}
	// At the physical model ceiling: clear aggressively, falling back to keeping only
	// the latest step when the last two steps alone exceed hardRoom.
	if w.clear(size-soft/3, keptSteps) {
		return true
	}
	return w.clear(size-hard/3, 1)
}

// clearable estimates how many tokens of older tool results and pictures (excluding
// pinned findings) can be cleared before the latest steps.
func (w *work) clearable(steps int) int {
	last := len(w.toolHistory)
	for steps > 0 && last > 0 {
		if last--; len(w.toolHistory[last].ToolCalls) > 0 {
			steps--
		}
	}
	var bytes int
	count := func(m message) {
		if m.pinned {
			return
		}
		if text, ok := m.Content.(string); ok && m.Role == "tool" && m.later == "" && len(text) > keptResult {
			bytes += len(text)
		}
		if text := m.text(); len(m.pictures()) > 0 && !jsontext.Value(text).IsValid() {
			bytes += tokens(m) * tokenBytes
		}
		for _, tc := range m.ToolCalls {
			if tc.Function.Name != pinFinding.Name && len(tc.Function.Arguments) > 4*keptResult {
				bytes += len(tc.Function.Arguments)
			}
		}
	}
	for _, m := range w.attempt.messages {
		count(m)
	}
	for _, m := range w.toolHistory[:last] {
		count(m)
	}
	scale := w.scale
	if scale == 0 {
		scale = 1
	}
	return int(float64(bytes/tokenBytes) * scale)
}

// clear takes away so many tokens of results, the oldest first, but none of the
// latest steps.
func (w *work) clear(much, steps int) bool {
	last := len(w.toolHistory)
	for steps > 0 && last > 0 {
		if last--; len(w.toolHistory[last].ToolCalls) > 0 {
			steps--
		}
	}
	scale := w.scale
	if scale == 0 {
		scale = 1
	}
	free := int(float64(much)/scale) * tokenBytes
	cleared := false
	var old []*message
	for i := range w.attempt.messages {
		old = append(old, &w.attempt.messages[i])
	}
	for i := range last {
		old = append(old, &w.toolHistory[i])
	}
	// Pass 0 clears ordinary tool results; pass 1 clears unstructured dear results
	// (prose helper reports); pass 2 clears pinned findings only as a last resort so
	// a run can never deadlock on a full context window.
	for pass := range 3 {
		if free <= 0 || pass > 0 && cleared {
			break
		}
		for _, m := range old {
			if free <= 0 {
				break
			}
			if pass == 0 && (m.dear || m.pinned) || pass == 1 && m.pinned {
				continue
			}
			// A topic of the guide holds for the whole chat.
			if text, ok := m.Content.(string); ok && m.Role == "tool" && m.later == "" && len(text) > keptResult {
				free -= len(text)
				m.Content, cleared = `{"cleared":"`+clearedNote+`"}`, true
			}
			// What the owner sent along stays.
			if text := m.text(); len(m.pictures()) > 0 && !jsontext.Value(text).IsValid() {
				free -= tokens(*m) * tokenBytes
				cleared = m.unsee(toMakeRoom)
			}
			for j := range m.ToolCalls {
				// The text of a long note that was written. Keep pinned findings intact until last resort.
				call := &m.ToolCalls[j].Function
				if pass < 2 && call.Name == pinFinding.Name {
					continue
				}
				if len(call.Arguments) > 4*keptResult {
					free -= len(call.Arguments)
					call.Arguments, cleared = `{"cleared":"This was long. It is done."}`, true
				}
			}
		}
	}
	if cleared {
		w.circle.made = nil // The model may make those calls again.
	}
	return cleared
}

// circle notices when a run repeats itself.
type circle struct {
	made   map[string]int
	failed int // calls in a row
}

// goesOn counts a call with its result. It returns the result that the model gets, and
// whether the run can still get somewhere.
func (c *circle) goesOn(call toolCall, r result) (result, bool) {
	if c.failed++; !r.Failed {
		c.failed = 0
	}
	// The owner can give the same answer to the same question, and the model needs each one.
	if call.Function.Name == askOwner.Name && !r.Failed {
		return r, true
	}
	if r.Key == "" {
		sum := sha256.Sum256([]byte(call.Function.Name + "\x00" + call.Function.Arguments + "\x00" + r.Content))
		r.Key = hex.EncodeToString(sum[:8])
	}
	if c.made == nil {
		c.made = make(map[string]int)
	}
	c.made[r.Key]++
	n := c.made[r.Key]
	if n >= sameCalls {
		data, _ := json.Marshal(map[string]string{
			"code": "repeated", "message": "You made this call before and got the same result. Use that, try something else, or answer with what you have.",
		})
		r.Content = string(data)
	}
	return r, n < circleCalls && c.failed < failedCalls
}

// lastStep tells the model with the result of a call that it has to answer now. All
// that the run found out would be lost if it ended without an answer.
func lastStep(r result) result {
	if !strings.Contains(r.Content, `"lastStep"`) {
		r.Content = withField(r.Content, "lastStep", "You can't use tools again for this message. Answer now with what you have, and say what is missing.")
	}
	return r
}

// withField adds a field to a result, which is a JSON object.
func withField(content, name string, value any) string {
	at := strings.LastIndexByte(content, '}')
	if at < 1 {
		return content
	}
	note, _ := json.Marshal(value, json.Deterministic(true))
	comma := ","
	if strings.TrimSpace(content[:at]) == "{" {
		comma = ""
	}
	return content[:at] + comma + `"` + name + `":` + string(note) + content[at:]
}
