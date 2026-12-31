package ai

import (
	"context"
	"encoding/binary"
	"encoding/json/v2"
	"errors"
	"io"
	"math"
	"slices"
	"time"
)

const embedTimeout = 45 * time.Second

// embed calls the OpenAI-compatible POST /embeddings endpoint and returns L2-normalized
// float32 vectors in input order. Works with OpenRouter, OpenAI, Google AI Studio,
// Ollama, and llama-server.
func (p *openAI) embed(ctx context.Context, model string, inputs []string, _ embedPurpose) ([][]float32, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, embedTimeout)
	defer cancel()

	req := struct {
		Model string   `json:"model"`
		Input []string `json:"input"`
	}{
		Model: model,
		Input: inputs,
	}
	res, err := p.post(ctx, "/embeddings", "application/json", req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	var answer struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		} `json:"data"`
		Error any `json:"error"`
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, 16<<20), &answer); err != nil || answer.Error != nil {
		return nil, errProvider
	}
	if len(answer.Data) != len(inputs) {
		return nil, errors.New("embedding response length mismatch")
	}
	slices.SortFunc(answer.Data, func(a, b struct {
		Index     int       `json:"index"`
		Embedding []float32 `json:"embedding"`
	}) int {
		return a.Index - b.Index
	})

	out := make([][]float32, len(inputs))
	dims := 0
	for i, item := range answer.Data {
		if len(item.Embedding) == 0 || (dims > 0 && len(item.Embedding) != dims) {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(item.Embedding)
		vec, ok := normalizeVec(item.Embedding)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out[i] = vec
	}
	return out, nil
}

func normalizeVec(v []float32) ([]float32, bool) {
	var sum float64
	for _, x := range v {
		if math.IsNaN(float64(x)) || math.IsInf(float64(x), 0) {
			return nil, false
		}
		sum += float64(x) * float64(x)
	}
	if sum == 0 {
		return nil, false
	}
	inv := float32(1.0 / math.Sqrt(sum))
	out := make([]float32, len(v))
	for i, x := range v {
		out[i] = x * inv
	}
	return out, true
}

func encodeVec(v []float32) []byte {
	buf := make([]byte, len(v)*4)
	for i, x := range v {
		binary.LittleEndian.PutUint32(buf[i*4:], math.Float32bits(x))
	}
	return buf
}

func decodeVec(blob []byte) []float32 {
	v := make([]float32, len(blob)/4)
	for i := range v {
		v[i] = math.Float32frombits(binary.LittleEndian.Uint32(blob[i*4:]))
	}
	return v
}

// dotProductBlob computes the dot product of a normalized query vector and an encoded
// little-endian float32 blob without allocating.
func dotProductBlob(q []float32, blob []byte) float32 {
	if len(blob) != len(q)*4 {
		return 0
	}
	var sum float32
	for i, qv := range q {
		bv := math.Float32frombits(binary.LittleEndian.Uint32(blob[i*4:]))
		sum += qv * bv
	}
	return sum
}
