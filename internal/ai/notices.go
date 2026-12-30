package ai

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/vault"
)

// Notice tells the owner on their devices that an answer is there, or that the assistant
// waits for them. internal/server/push.go sends it.
type Notice struct {
	Title, Text string
	Path        string // of the page to open, where a newer notice takes the place of this one
	Lasts       time.Duration
}

const (
	// How long somebody who was away can still get the notice of an answer.
	keptNotices = 24 * time.Hour
	noticeBytes = 300
)

// OnNotice says who sends the notices. Call it before the first run.
func (s *Service) OnNotice(send func(context.Context, Notice)) { s.send = send }

// tell sends a notice about a run, unless the owner sees it in a page: that tells so
// within a moment. The number is that of the event that the notice is about, and the
// context ends when there is nothing to tell any more.
func (s *Service) tell(ctx context.Context, r *run, number int, n Notice) {
	if s.send == nil {
		return
	}
	select {
	case <-s.closing:
		return
	case <-ctx.Done():
		return
	case <-time.After(s.seenTimeout):
	}
	s.mu.Lock()
	seen := r.seen >= number
	s.mu.Unlock()
	if seen {
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-s.closing:
			cancel()
		case <-ctx.Done():
		}
	}()
	s.send(ctx, n)
}

// see notes that the owner is in front of a page that shows how far a run is.
func (s *Service) see(w http.ResponseWriter, req *http.Request) {
	s.mu.Lock()
	if r := s.runs[req.PathValue("id")]; r != nil {
		r.seen = len(r.frames)
	}
	s.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

// noticeOf is a notice about a message, without its text.
func (s *Service) noticeOf(job *work) Notice {
	n := Notice{Lasts: keptNotices}
	if job.DocumentID == "" {
		n.Path = "/chat/" + job.ConversationID
		if err := s.db.QueryRow(`SELECT title FROM ai_chats WHERE id=?`, job.ConversationID).Scan(&n.Title); err != nil || n.Title == "" {
			n.Title = short(job.Prompt, 60)
		}
		return n
	}
	// The message can be about another note than the one that it belongs to.
	entry, _ := s.docs.Lookup(job.DocumentID)
	if entry.Kind == vault.KindFolder {
		n.Path = "/chat/" + job.ConversationID + "?folder=" + job.DocumentID
		if err := s.db.QueryRow(`SELECT title FROM ai_chats WHERE id=?`, job.ConversationID).Scan(&n.Title); err != nil || n.Title == "" {
			n.Title = path.Base(entry.Path)
		}
		return n
	}
	n.Path = "/n/" + job.DocumentID
	switch {
	case job.ThreadID != "":
		n.Path += "#comment-" + job.ThreadID
	case job.ConversationID != "":
		n.Path += "#chat-" + job.ConversationID
	}
	n.Title = strings.TrimSuffix(path.Base(entry.Path), ".md")
	if folder := path.Dir(entry.Path); folder != "." && templates.IsProject(entry.Path) {
		n.Title = path.Base(folder) // Many are called Project.
	}
	return n
}

func (s *Service) permissionNotice(job *work, q ServerQuestion) Notice {
	n := s.noticeOf(job)
	n.Lasts = s.ownerTimeout
	n.Text = fmt.Sprintf("The assistant asks whether it may use “%s” of %s. It waits %d minutes.", q.Tool, q.Server, int(s.ownerTimeout.Minutes()))
	return n
}

func (s *Service) answerNotice(job *work, final RunEvent) Notice {
	n := s.noticeOf(job)
	switch {
	case final.Error != "":
		n.Text = short(final.Error, noticeBytes)
	case job.NewPicture != nil:
		n.Text = "The picture is in the note."
	default:
		if n.Text = short(final.Reply, noticeBytes); n.Text == "" {
			n.Text = "The answer is ready."
		}
	}
	return n
}

// short is the beginning of a text in Markdown as it reads.
func short(markdown string, most int) string {
	line := links.Plain(markdown)
	if len(line) <= most {
		return line
	}
	cut := offset.Left(line, most)
	if at := strings.LastIndexByte(cut, ' '); at > most/2 {
		cut = cut[:at]
	}
	return cut + "…"
}
