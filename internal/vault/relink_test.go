package vault

import "testing"

func TestPicturesInHTMLFollowMoves(t *testing.T) {
	s := testStore(t, t.TempDir())
	expect := func(step, id, want string) {
		t.Helper()
		if doc, err := s.Read(id); err != nil || doc.Text != want {
			t.Fatalf("%s: got %q (%v), want %q", step, doc.Text, err, want)
		}
	}
	upload := op("logo", "asset", "A", 6, 0)
	upload.Path, upload.Data = "assets/logo.png", []byte("logo")
	apply(t, s, upload)
	create(t, s, "plan", "Plan.md", "plan")
	const before = "<img src=\"assets/logo.png\">\n\n<u>[[Plan]]</u>\n"
	base := create(t, s, "trip", "Trip.md", before)
	create(t, s, "other", "Other.md", "<p><img src=\"assets/logo.png\"></p>\n")

	move := func(id, path string, hour int) {
		t.Helper()
		entry, _ := s.Lookup(id)
		o := op(id, "move", "A", hour, entry.Revision)
		o.Path = path
		apply(t, s, o)
	}
	move("trip", "Archive/Trip.md", 8)
	expect("the note moved", "trip", "<img src=\"../assets/logo.png\">\n\n<u>[[Plan]]</u>\n")
	move("logo", "Pictures/new logo.png", 9)
	move("plan", "Next.md", 10)
	const after = "<img src=\"../Pictures/new%20logo.png\">\n\n<u>[[Next]]</u>\n"
	expect("the picture moved", "trip", after)
	expect("the picture of another note moved", "other", "<p><img src=\"Pictures/new%20logo.png\"></p>\n")

	offline := op("trip", "edit", "B", 11, base.Revision)
	offline.Text = before + "\nMore\n"
	apply(t, s, offline)
	expect("an edit from before the moves", "trip", after+"\nMore\n")

	// Only what is shown as a link is a backlink.
	if in := s.Links("logo").Inbound; len(in) != 0 {
		t.Fatalf("got backlinks from HTML: %+v", in)
	}
	if in := s.Links("plan").Inbound; len(in) != 1 || in[0].ID != "trip" {
		t.Fatalf("no backlink from underlined text: %+v", in)
	}
}
