package ai

import (
	"encoding/binary"
	"math"
	"time"
)

const embedTimeout = 45 * time.Second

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
