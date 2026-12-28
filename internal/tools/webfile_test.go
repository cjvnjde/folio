package tools

import (
	"bytes"
	"image"
	"image/png"
	"strings"
	"testing"
)

func TestFilesOfTheWeb(t *testing.T) {
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	picture, mp4 := b.String(), "\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A mp42isom"
	for _, tc := range []struct{ name, contentType, body, want string }{
		{"a picture", "application/octet-stream", picture, "png"},
		{"MP3 with a title", "text/plain", "ID3\x04\x00", "mp3"},
		{"MP3 without one", "audio/mpeg; charset=binary", "\xff\xfb\x90\x64\x00\x00", "mp3"},
		{"M4A", "audio/x-m4a", mp4, "m4a"},
		{"WAV", "", "RIFF\x24\x00\x00\x00WAVEfmt ", "wav"},
		{"a film", "video/mp4", mp4, ""},
		{"a page that says it is a sound", "audio/mpeg", "<!doctype html><script>alert(1)</script>", ""},
		{"a page that says it is a picture", "image/png", "<html>", ""},
		{"a drawing with scripts", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>`, ""},
		{"a broken picture", "image/png", picture[:12], ""},
		{"another file", "application/zip", "PK\x03\x04", ""},
		{"nothing", "audio/mpeg", "", ""},
	} {
		data, extension, err := site(tc.contentType, tc.body).File(t.Context(), "https://example.org/a")
		if tc.want == "" && err == nil || tc.want != "" && (err != nil || extension != tc.want || string(data) != tc.body) {
			t.Errorf("%s: %q, %v", tc.name, extension, err)
		}
	}

	large := "ID3" + strings.Repeat("\x00", maxSaved-3)
	if data, _, err := site("audio/mpeg", large).File(t.Context(), "https://example.org/a"); err != nil || len(data) != maxSaved {
		t.Error(len(data), err)
	}
	if _, _, err := site("audio/mpeg", large+"\x00").File(t.Context(), "https://example.org/a"); err == nil || !strings.Contains(err.Error(), "8 MiB") {
		t.Error(err)
	}
	for _, address := range []string{"http://127.0.0.1/a.mp3", "http://localhost/a.mp3", "file:///etc/hosts", "https://example.org:8443/a.mp3", ""} {
		if _, _, err := NewWebAccess(WebConfig{}).File(t.Context(), address); err == nil {
			t.Error("opened", address)
		}
	}
}
