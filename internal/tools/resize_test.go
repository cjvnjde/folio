package tools

import (
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestComputeSize(t *testing.T) {
	doc := vault.Document{
		Entry: vault.Entry{ID: "n1", Path: "Notes/Trip.md", Kind: vault.KindNote},
		Text: "Intro\n\n![[photo.png]]\n\n![[a.png]] ![[b.png]]\n\n" +
			"| City | Temp |\n| --- | --- |\n| Rome | 22 |\n\n" +
			"```folio-view\nsource: notes\nlayout: list\n```\n\n" +
			"```folio-view\nsource: notes\nlayout: board\n```\n",
	}
	spanOf := func(quote string) Span {
		at := strings.Index(doc.Text, quote)
		if at < 0 {
			t.Fatalf("missing %q", quote)
		}
		return Span{at, at + len(quote)}
	}

	// Picture width clears height.
	kept, ok, err := ComputeSize(nil, doc, spanOf("![[photo.png]]"), vault.BlockLayout{Width: 400}, nil, "s1")
	if err != nil || !ok {
		t.Fatalf("picture width: ok=%v err=%v", ok, err)
	}
	if kept.Place.Kind != "embed" || kept.Place.File == nil || *kept.Place.File != "photo.png" {
		t.Fatalf("place = %+v", kept.Place)
	}
	if kept.Size.Width != 400 || kept.Size.Height != 0 || kept.Size.FullWidth {
		t.Fatalf("size = %+v", kept.Size)
	}

	// Updating same picture with height clears width and reuses ID.
	kept2, ok, err := ComputeSize(nil, doc, spanOf("![[photo.png]]"), vault.BlockLayout{Height: 300}, []vault.KeptSize{kept}, "s2")
	if err != nil || !ok {
		t.Fatalf("picture height: ok=%v err=%v", ok, err)
	}
	if kept2.ID != kept.ID {
		t.Errorf("expected same ID %q, got %q", kept.ID, kept2.ID)
	}
	if kept2.Size.Width != 0 || kept2.Size.Height != 300 {
		t.Fatalf("size = %+v", kept2.Size)
	}

	// Resetting tombstones the existing ID.
	reset, ok, err := ComputeSize(nil, doc, spanOf("![[photo.png]]"), vault.BlockLayout{Reset: true}, []vault.KeptSize{kept2}, "s3")
	if err != nil || !ok {
		t.Fatalf("reset: ok=%v err=%v", ok, err)
	}
	if reset.ID != kept.ID || reset.Size != nil || reset.Place != nil {
		t.Fatalf("reset = %+v", reset)
	}

	// Resetting with no existing size is a no-op.
	_, ok, err = ComputeSize(nil, doc, spanOf("![[photo.png]]"), vault.BlockLayout{Reset: true}, nil, "s4")
	if err != nil || ok {
		t.Fatalf("reset empty: ok=%v err=%v", ok, err)
	}

	// Full width on picture.
	full, ok, err := ComputeSize(nil, doc, spanOf("![[photo.png]]"), vault.BlockLayout{FullWidth: true}, nil, "s5")
	if err != nil || !ok || !full.Size.FullWidth || full.Size.Width != 0 || full.Size.Height != 0 {
		t.Fatalf("fullWidth = %+v ok=%v err=%v", full, ok, err)
	}

	// Gallery rejects width/fullWidth, accepts height and widthScale.
	if _, _, err := ComputeSize(nil, doc, spanOf("![[a.png]]"), vault.BlockLayout{Width: 300}, nil, "g1"); err == nil {
		t.Error("gallery accepted width")
	}
	gal, ok, err := ComputeSize(nil, doc, spanOf("![[a.png]]"), vault.BlockLayout{Height: 180}, nil, "g2")
	if err != nil || !ok || gal.Place.Kind != "gallery" || gal.Size.Height != 180 || gal.Size.Width != 0 {
		t.Fatalf("gallery = %+v ok=%v err=%v", gal, ok, err)
	}

	// Table equalColumns and columnWidths.
	tbl, ok, err := ComputeSize(nil, doc, spanOf("| City | Temp |"), vault.BlockLayout{Width: 500, EqualColumns: true}, nil, "t1")
	if err != nil || !ok || tbl.Place.Kind != "table" || !slices.Equal(tbl.Size.Columns, []int{250, 250}) {
		t.Fatalf("table = %+v ok=%v err=%v", tbl, ok, err)
	}
	if _, _, err := ComputeSize(nil, doc, spanOf("| City | Temp |"), vault.BlockLayout{ColumnWidths: []int{100, 200, 300}}, nil, "t2"); err == nil {
		t.Error("table accepted wrong column count")
	}

	// List view rejects height; board view accepts height and clamps width to narrowestView.
	if _, _, err := ComputeSize(nil, doc, spanOf("layout: list"), vault.BlockLayout{Height: 300}, nil, "v1"); err == nil {
		t.Error("list view accepted height")
	}
	board, ok, err := ComputeSize(nil, doc, spanOf("layout: board"), vault.BlockLayout{Width: 200, Height: 400}, nil, "v2")
	if err != nil || !ok || board.Size.Width != narrowestView || board.Size.Height != 400 {
		t.Fatalf("board = %+v ok=%v err=%v", board, ok, err)
	}
}
