package ai

import "errors"

var (
	errTranscript = errors.New("The AI endpoint did not return a transcript. Choose another voice model in Settings.")
	errRefused    = errors.New("The voice model could not read this recording. Choose another one in Settings, or try again.")
)
