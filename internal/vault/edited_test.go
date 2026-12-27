package vault

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
	"time"
)

func pngChunk(kind, data string) string {
	size := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	return string(size) + kind + data + "\x00\x00\x00\x00"
}

func jpegSegment(marker byte, data string) string {
	return string(binary.BigEndian.AppendUint16([]byte{0xff, marker}, uint16(len(data)+2))) + data
}

// editedPNG is a picture that was made of the file with this ID, as the app saves it.
func editedPNG(original string) []byte {
	return []byte("\x89PNG\r\n\x1a\n" + pngChunk("IHDR", strings.Repeat("\x00", 13)) + pngChunk("IDAT", "iTXt") +
		pngChunk("iTXt", "Title\x00\x00\x00\x00\x00Sea") +
		pngChunk("iTXt", "folio-annotations\x00\x00\x00\x00\x00"+`{"version":1,"original":{"id":"`+original+`","path":"a.png"},"objects":[]}`) +
		pngChunk("IEND", ""))
}

func editedJPEG(original string) []byte {
	return []byte("\xff\xd8" + jpegSegment(0xe0, "JFIF") + jpegSegment(0xfe, "Made with a camera") +
		jpegSegment(0xfe, `folio-annotations:{"version":1,"original":{"id":"`+original) +
		jpegSegment(0xfe, `folio-annotations:","path":"b.jpg"},"objects":[]}`) + jpegSegment(0xda, "") + "\xff\xfe\xff\xff")
}

func TestOriginalsOfEditedPicturesStay(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "sea", "assets/sea.png")
	upload(t, s, "lake", "assets/lake.jpg")
	upload(t, s, "other", "assets/other.png")
	for id, data := range map[string][]byte{"sea-edited": editedPNG("sea"), "lake-edited": editedJPEG("lake")} {
		o := op(id, "asset", "A", 8, 0)
		o.Path, o.Data = "assets/"+id+".png", data
		if data[0] == 0xff {
			o.Path = "assets/" + id + ".jpg"
		}
		apply(t, s, o)
	}
	create(t, s, "page", "Page.md", "![](assets/sea-edited.png) ![](assets/lake-edited.jpg)")
	sweepAt(t, s, time.Now().Add(day))
	if !live(t, s, dir, "sea") || !live(t, s, dir, "lake") {
		t.Error("lost the original of an edited picture")
	}
	if !inTrash(t, s, "other") {
		t.Error("kept a picture that nothing needs")
	}

	// Without the edited pictures, nobody needs the originals. They come back together.
	edit(t, s, "page", "No pictures.")
	sweepAt(t, s, time.Now().Add(2*day))
	for _, id := range []string{"sea", "lake", "sea-edited"} {
		if !inTrash(t, s, id) {
			t.Errorf("%s is not in the trash", id)
		}
	}
	restoreVersion(t, s, "page", 1)
	for _, id := range []string{"sea", "lake", "sea-edited"} {
		if !live(t, s, dir, id) {
			t.Errorf("%s did not come back", id)
		}
	}
}

// The original can have been on the server before, from another device.
func TestOriginalThatTwoDevicesUploadedStays(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "sea", "assets/sea.png")
	again := op("sea-of-B", "asset", "B", 7, 0)
	again.Path, again.Data = "assets/sea.png", []byte("sea")
	if r := apply(t, s, again); r.ID != "sea" {
		t.Fatalf("the second upload became %q", r.ID)
	}
	edited := op("edited", "asset", "B", 8, 0)
	edited.Path, edited.Data = "assets/sea-edited.png", editedPNG("sea-of-B")
	apply(t, s, edited)
	create(t, s, "page", "Page.md", "![](assets/sea-edited.png)")
	sweepAt(t, s, time.Now().Add(day))
	if !live(t, s, dir, "sea") {
		t.Error("lost the original of an edited picture")
	}
}

// An earlier version of Folio moved them to the trash, because no note mentions them.
func TestOriginalsComeBackWithTheNextCleanup(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "sea", "assets/sea.png")
	upload(t, s, "lake", "assets/lake.png")
	upload(t, s, "other", "assets/other.png")
	for i, id := range []string{"sea", "lake"} {
		o := op(id+"-edited", "asset", "A", 8+i, 0)
		o.Path, o.Data = "assets/"+id+"-edited.png", editedPNG(id)
		apply(t, s, o)
	}
	create(t, s, "page", "Page.md", "![](assets/sea-edited.png) ![](assets/lake-edited.png)")
	s.mu.Lock()
	err := s.discard([]string{"sea", "lake", "other"})
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	// The owner deletes this one too, so it stays where it is.
	apply(t, s, op("lake", "trash", "A", 10, 2))

	sweepAt(t, s, time.Now().Add(day))
	if !live(t, s, dir, "sea") {
		t.Error("the original of an edited picture stays in the trash")
	}
	if !inTrash(t, s, "lake") || !inTrash(t, s, "other") {
		t.Error("brought back what the owner deleted, or what nothing needs")
	}
	cursor := s.cursor
	sweepAt(t, s, time.Now().Add(2*day))
	if !live(t, s, dir, "sea") || s.cursor != cursor {
		t.Error("the next cleanup changed it again")
	}
}

func TestPicturesWithoutEdits(t *testing.T) {
	whole := editedPNG("sea")
	for name, data := range map[string][]byte{
		"empty": nil, "text": []byte("not a picture"), "cut off": whole[:len(whole)-30],
		"broken JPEG": []byte("\xff\xd8\xff\xfe\x00\x00rest"), "end of a JPEG": []byte("\xff\xd8\xff"),
	} {
		if got, err := edits(bytes.NewReader(data)); len(got) > 0 || err != nil {
			t.Errorf("%s: %q %v", name, got, err)
		}
	}
}
