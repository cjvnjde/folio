package vault

import "testing"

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
