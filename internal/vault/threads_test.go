package vault

import (
	"testing"
)

// A device that edits a note and then replies, both offline, sends the reply
// with the edit as its parent. It still knows the discussion only from the
// last revision it downloaded.
func TestOfflineReplyAfterAnEditKeepsALaterResolution(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "doc", "doc.md", "sample text")
	open := op("doc", "thread", "A", 8, 1)
	open.Thread = &Thread{ID: "t", To: 6, Quote: "sample", Status: "open", Messages: []Message{{ID: "one", Author: "owner", Text: "Is this right?"}}}
	known := apply(t, s, open)
	doc, err := s.Read("doc")
	if err != nil {
		t.Fatal(err)
	}

	resolve := op("doc", "thread", "B", 12, known.Revision)
	resolve.Thread = &Thread{ID: "t", Status: "resolved"}
	apply(t, s, resolve)

	edit := op("doc", "edit", "A", 9, known.Revision)
	edit.Text = "sample text!"
	apply(t, s, edit)
	thread := doc.Threads[0]
	thread.Messages = append(thread.Messages, Message{ID: "two", Author: "owner", Text: "Yes"})
	reply := op("doc", "thread", "A", 10, known.Revision)
	reply.ParentOpID, reply.Thread = edit.OpID, &thread
	apply(t, s, reply)

	doc, err = s.Read("doc")
	if err != nil || len(doc.Threads) != 1 || len(doc.Threads[0].Messages) != 2 || doc.Threads[0].Status != ThreadStatusResolved {
		t.Fatalf("an earlier reply reopened the thread: %+v %v", doc.Threads, err)
	}
}

func TestCommentEditSurvivesStaleReplyAndDeleteIsFinal(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "doc", "Note.md", "sample")
	thread := Thread{ID: "thread", Quote: "sample", To: 6, Status: "open", Messages: []Message{{ID: "one", Author: "user", Text: "original"}}}
	post := op("doc", "thread", "A", 8, 1)
	post.Thread = &thread
	apply(t, s, post)

	change := op("doc", "thread", "A", 9, 2)
	edited := thread
	edited.Messages = []Message{{ID: "one", Author: "user", Text: "corrected"}}
	change.Thread, change.EditMessageID = &edited, "one"
	apply(t, s, change)
	reply := op("doc", "thread", "B", 10, 2)
	thread.Messages = append(thread.Messages, Message{ID: "two", Author: "ai", Text: "response"})
	reply.Thread = &thread
	apply(t, s, reply)
	doc, err := s.Read("doc")
	if err != nil || len(doc.Threads) != 1 || len(doc.Threads[0].Messages) != 2 || doc.Threads[0].Messages[0].Text != "corrected" {
		t.Fatalf("lost message edit or concurrent reply: %+v %v", doc, err)
	}

	remove := op("doc", "thread", "A", 11, doc.Revision)
	remove.DeleteThread, remove.Thread = true, &thread
	apply(t, s, remove)
	late := op("doc", "thread", "B", 12, doc.Revision)
	late.Thread = &thread
	apply(t, s, late)
	doc, err = s.Read("doc")
	if err != nil || len(doc.Threads) != 0 || doc.Text != "sample" {
		t.Fatalf("delete left a comment or touched the Markdown: %+v %v", doc, err)
	}
}

func TestResolveDetachedThread(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "note.md", "quote")
	c := op("n", "thread", "A", 8, 1)
	c.Thread = &Thread{ID: "t", From: 0, To: 5, Quote: "quote", Status: "open", Messages: []Message{{ID: "m1", Author: "owner", Text: "first"}}}
	apply(t, s, c)
	check := func(status ThreadStatus) {
		t.Helper()
		doc, err := s.Read("n")
		if err != nil || len(doc.Threads) != 1 || doc.Threads[0].Status != status {
			t.Fatalf("want %s: %+v, %v", status, doc.Threads, err)
		}
	}
	edit := op("n", "edit", "A", 9, 2)
	edit.Text = "absent"
	apply(t, s, edit)
	check("detached")
	resolve := op("n", "thread", "A", 10, 3)
	resolve.Thread = &Thread{ID: "t", Status: "resolved"}
	apply(t, s, resolve)
	check("resolved")
	edit = op("n", "edit", "A", 11, 4)
	edit.Text = "short"
	apply(t, s, edit)
	check("resolved")
	reopen := op("n", "thread", "A", 12, 5)
	reopen.Thread = &Thread{ID: "t", Status: "open"}
	apply(t, s, reopen)
	check("detached")
}

func TestThreadRebaseAndConcurrentReply(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "note.md", "\U0001F30D\r\nquote")
	c := op("n", "thread", "A", 8, 1)
	c.Thread = &Thread{ID: "t", From: 4, To: 9, Quote: "quote", Status: "open", Messages: []Message{{ID: "m1", Author: "owner", Text: "first"}}}
	apply(t, s, c)
	resolve := op("n", "thread", "B", 9, 2)
	resolve.Thread = &Thread{ID: "t", Status: "resolved"}
	apply(t, s, resolve)
	e := op("n", "edit", "C", 10, 3)
	e.Text = "intro\n\U0001F30D\r\nquote"
	apply(t, s, e)
	reply := op("n", "thread", "A", 11, 2)
	reply.Thread = &Thread{ID: "t", Status: "open", Messages: []Message{{ID: "m2", Author: "owner", Text: "later"}}}
	apply(t, s, reply)
	doc, err := s.Read("n")
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Threads) != 1 || doc.Threads[0].Status != "open" || doc.Threads[0].From != 10 || len(doc.Threads[0].Messages) != 2 {
		t.Fatalf("bad merged thread: %+v", doc.Threads)
	}
}
