package ai

import (
	"errors"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"folio/internal/wire"
)

// The voice model of a provider until the owner chooses one, so that recordings
// become text without a visit to the settings. It has to write every language as
// it is spoken, also when it changes in the middle of a long recording.
var voiceModels = map[string]string{"https://openrouter.ai": "elevenlabs/scribe-v3"}

// The most that OpenAI and OpenRouter take at once. The browser cuts a longer
// recording into pieces.
const maxSoundBytes = 25 << 20

// How long a piece may take to arrive. Other requests get two minutes
// (cmd/workspace), which is short for this much on a weak connection.
const soundTime = 15 * time.Minute

// A sound is a piece of a recording, in one of the formats of soundTypes.
type sound struct {
	data   []byte
	format string
}

// The formats that providers list, by the extension that tells them which it is.
var soundTypes = map[string]string{
	"aac": "audio/aac", "flac": "audio/flac", "m4a": "audio/mp4", "mp3": "audio/mpeg",
	"ogg": "audio/ogg", "wav": "audio/wav", "webm": "audio/webm",
}

// transcribe answers with the words in a sound. The form has its bytes in "file".
// Only the sound goes to the provider, and nothing of it is kept here.
func (s *Service) transcribe(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	if !cfg.Configured || cfg.VoiceModel == "" {
		wire.Fail(w, 503, "Choose a voice model in Settings.")
		return
	}
	audio, err := readSound(w, r)
	if err != nil {
		refuse(w, err)
		return
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return
	}
	defer done()
	p, raw, err := s.providerFor(cfg.VoiceModel)
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	text, err := p.transcribe(ctx, raw, audio)
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	wire.Write(w, 200, Transcript{Text: text})
}

func readSound(w http.ResponseWriter, r *http.Request) (sound, error) {
	http.NewResponseController(w).SetReadDeadline(time.Now().Add(soundTime))
	r.Body = http.MaxBytesReader(w, r.Body, maxSoundBytes+64<<10)
	tooLarge := requestError{413, "This recording is too large to transcribe at once."}
	broken := requestError{400, "The recording did not arrive completely. Try again."}
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		if _, large := errors.AsType[*http.MaxBytesError](err); large {
			return sound{}, tooLarge
		}
		return sound{}, broken
	}
	defer r.MultipartForm.RemoveAll()
	file, header, err := r.FormFile("file")
	if err != nil {
		return sound{}, broken
	}
	defer file.Close()
	if header.Size > maxSoundBytes {
		return sound{}, tooLarge
	}
	format := strings.TrimPrefix(strings.ToLower(path.Ext(header.Filename)), ".")
	if soundTypes[format] == "" {
		return sound{}, requestError{400, "Choose an MP3, M4A, AAC, WAV, OGG, FLAC or WebM file."}
	}
	data, err := io.ReadAll(file)
	if err != nil || len(data) == 0 {
		return sound{}, broken
	}
	return sound{data, format}, nil
}
