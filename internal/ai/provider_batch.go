package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	batchUploadTimeout   = 2 * time.Minute
	batchPollTimeout     = 30 * time.Second
	batchDownloadTimeout = 10 * time.Minute // a large batch has hundreds of megabytes
	// A vector is written as text, with up to 30 bytes for each of its numbers.
	maxBatchItemBytes = 128 << 10
)

func batchOutputLimit(items int) int64 { return int64(items+1) * maxBatchItemBytes }

// batchEmbedJob identifies an in-flight asynchronous embedding batch job at a provider.
type batchEmbedJob struct {
	ID        string // OpenAI "batch_..." or Gemini "batches/..." / "operations/..."
	InputFile string // OpenAI uploaded input file ID (optional)
}

// batchEmbedStatus reports the current state of an asynchronous embedding batch job.
type batchEmbedStatus struct {
	State      string      // "running" | "succeeded" | "failed" | "cancelled"
	Completed  int         // completed input items (when reported by provider)
	Total      int         // total input items (when reported by provider)
	OutputFile string      // file ID to download via downloadEmbedBatch (if vectors not inline)
	Vectors    [][]float32 // L2-normalized vectors in input order when returned inline, nil for those that failed
	Error      string
}

// batchEmbedder is implemented by providers that support an asynchronous 50%-off
// batch embeddings API (OpenAI /v1/batches, Gemini :asyncBatchEmbedContent).
type batchEmbedder interface {
	supportsBatchEmbed() bool
	maxAsyncBatchItems() int
	startEmbedBatch(ctx context.Context, model string, inputs []string) (batchEmbedJob, error)
	pollEmbedBatch(ctx context.Context, job batchEmbedJob, expectedCount int) (batchEmbedStatus, error)
	// downloadEmbedBatch answers without a vector for the inputs that failed.
	downloadEmbedBatch(ctx context.Context, outputFile string, expectedCount int) ([][]float32, error)
	cancelEmbedBatch(ctx context.Context, job batchEmbedJob) error
}

// --- OpenAI Batch API (/v1/files + /v1/batches for /v1/embeddings) ---

func (p *openAI) supportsBatchEmbed() bool {
	return p.nativeKind == "openai" && !p.local && !p.router
}

func (p *openAI) maxAsyncBatchItems() int {
	return 5000 // OpenAI allows up to 50,000; 5,000 keeps JSONL uploads compact and responsive
}

func (p *openAI) openAIRequest(ctx context.Context, method, path, contentType, accept string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, p.endpoint+path, body)
	if err != nil {
		return nil, errProvider
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if p.key != "" {
		req.Header.Set("Authorization", "Bearer "+p.key)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	res, err := p.client.Do(req)
	if err != nil {
		return nil, errProvider
	}
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		defer res.Body.Close()
		_, _ = io.ReadAll(io.LimitReader(res.Body, 64<<10))
		return nil, statusError{res.StatusCode, retryAfter(res.Header)}
	}
	return res, nil
}

func (p *openAI) startEmbedBatch(ctx context.Context, model string, inputs []string) (batchEmbedJob, error) {
	if len(inputs) == 0 {
		return batchEmbedJob{}, errors.New("empty batch")
	}
	ctx, cancel := context.WithTimeout(ctx, batchUploadTimeout)
	defer cancel()

	// 1. Build JSONL payload for /v1/embeddings.
	type body struct {
		Model          string `json:"model"`
		Input          string `json:"input"`
		EncodingFormat string `json:"encoding_format"`
	}
	type line struct {
		CustomID string `json:"custom_id"`
		Method   string `json:"method"`
		URL      string `json:"url"`
		Body     body   `json:"body"`
	}
	var jsonl bytes.Buffer
	for i, text := range inputs {
		raw, err := json.Marshal(line{
			CustomID: fmt.Sprintf("c-%d", i),
			Method:   http.MethodPost,
			URL:      "/v1/embeddings",
			Body:     body{Model: model, Input: text, EncodingFormat: "float"},
		})
		if err != nil {
			return batchEmbedJob{}, errProvider
		}
		jsonl.Write(raw)
		jsonl.WriteByte('\n')
	}

	// 2. Upload JSONL file with purpose="batch".
	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	if err := mw.WriteField("purpose", "batch"); err != nil {
		return batchEmbedJob{}, errProvider
	}
	fw, err := mw.CreateFormFile("file", "embeddings.jsonl")
	if err != nil {
		return batchEmbedJob{}, errProvider
	}
	if _, err := fw.Write(jsonl.Bytes()); err != nil {
		return batchEmbedJob{}, errProvider
	}
	if err := mw.Close(); err != nil {
		return batchEmbedJob{}, errProvider
	}

	res, err := p.openAIRequest(ctx, http.MethodPost, "/files", mw.FormDataContentType(), "application/json", &form)
	if err != nil {
		return batchEmbedJob{}, err
	}
	var uploaded struct {
		ID string `json:"id"`
	}
	err = json.UnmarshalRead(io.LimitReader(res.Body, 1<<20), &uploaded)
	res.Body.Close()
	if err != nil || uploaded.ID == "" {
		return batchEmbedJob{}, errors.New("could not upload batch input file")
	}

	// 3. Create batch job for /v1/embeddings.
	reqPayload, err := json.Marshal(struct {
		InputFileID      string `json:"input_file_id"`
		Endpoint         string `json:"endpoint"`
		CompletionWindow string `json:"completion_window"`
	}{
		InputFileID:      uploaded.ID,
		Endpoint:         "/v1/embeddings",
		CompletionWindow: "24h",
	})
	if err != nil {
		return batchEmbedJob{}, errProvider
	}
	res, err = p.openAIRequest(ctx, http.MethodPost, "/batches", "application/json", "application/json", bytes.NewReader(reqPayload))
	if err != nil {
		return batchEmbedJob{}, err
	}
	var created struct {
		ID string `json:"id"`
	}
	err = json.UnmarshalRead(io.LimitReader(res.Body, 1<<20), &created)
	res.Body.Close()
	if err != nil || created.ID == "" {
		return batchEmbedJob{}, errors.New("could not create embedding batch job")
	}
	return batchEmbedJob{ID: created.ID, InputFile: uploaded.ID}, nil
}

func (p *openAI) pollEmbedBatch(ctx context.Context, job batchEmbedJob, _ int) (batchEmbedStatus, error) {
	ctx, cancel := context.WithTimeout(ctx, batchPollTimeout)
	defer cancel()

	res, err := p.openAIRequest(ctx, http.MethodGet, "/batches/"+url.PathEscape(job.ID), "", "application/json", nil)
	if err != nil {
		return batchEmbedStatus{}, err
	}
	defer res.Body.Close()

	var wire struct {
		Status        string `json:"status"`
		OutputFileID  string `json:"output_file_id"`
		RequestCounts struct {
			Total     int `json:"total"`
			Completed int `json:"completed"`
			Failed    int `json:"failed"`
		} `json:"request_counts"`
		Errors *struct {
			Data []struct {
				Message string `json:"message"`
			} `json:"data"`
		} `json:"errors"`
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, 2<<20), &wire); err != nil {
		return batchEmbedStatus{}, errProvider
	}

	st := batchEmbedStatus{
		Completed:  wire.RequestCounts.Completed,
		Total:      wire.RequestCounts.Total,
		OutputFile: wire.OutputFileID,
	}
	switch wire.Status {
	case "completed":
		st.State = "succeeded"
	case "failed", "expired":
		st.State = "failed"
		if wire.Errors != nil && len(wire.Errors.Data) > 0 && wire.Errors.Data[0].Message != "" {
			st.Error = wire.Errors.Data[0].Message
		} else {
			st.Error = "Batch embedding job " + wire.Status
		}
	case "cancelling", "cancelled":
		st.State = "cancelled"
	default:
		st.State = "running"
	}
	return st, nil
}

func (p *openAI) downloadEmbedBatch(ctx context.Context, outputFile string, expectedCount int) ([][]float32, error) {
	if outputFile == "" {
		return nil, errors.New("missing batch output file")
	}
	ctx, cancel := context.WithTimeout(ctx, batchDownloadTimeout)
	defer cancel()

	res, err := p.openAIRequest(ctx, http.MethodGet, "/files/"+url.PathEscape(outputFile)+"/content", "", "", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	out := make([][]float32, expectedCount)
	dims := 0
	sc := bufio.NewScanner(io.LimitReader(res.Body, batchOutputLimit(expectedCount)))
	sc.Buffer(make([]byte, 64<<10), 8<<20)
	for sc.Scan() {
		raw := bytes.TrimSpace(sc.Bytes())
		if len(raw) == 0 {
			continue
		}
		var item struct {
			CustomID string `json:"custom_id"`
			Response *struct {
				StatusCode int `json:"status_code"`
				Body       struct {
					Data []struct {
						Embedding []float32 `json:"embedding"`
					} `json:"data"`
				} `json:"body"`
			} `json:"response"`
		}
		if err := json.Unmarshal(raw, &item); err != nil {
			return nil, errors.New("invalid batch output line")
		}
		idxStr, ok := strings.CutPrefix(item.CustomID, "c-")
		if !ok {
			continue
		}
		idx, err := strconv.Atoi(idxStr)
		if err != nil || idx < 0 || idx >= expectedCount {
			continue
		}
		if item.Response == nil || item.Response.StatusCode != http.StatusOK || len(item.Response.Body.Data) == 0 {
			continue
		}
		rawVec := item.Response.Body.Data[0].Embedding
		if len(rawVec) == 0 || (dims > 0 && len(rawVec) != dims) {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(rawVec)
		vec, ok := normalizeVec(rawVec)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out[idx] = vec
	}
	if err := sc.Err(); err != nil {
		return nil, brokenDownload(err)
	}
	return out, nil
}

// brokenDownload tells a lost connection, after which the file is still there, from a
// file that can't be read.
func brokenDownload(err error) error {
	if errors.Is(err, bufio.ErrTooLong) {
		return errors.New("invalid batch output line")
	}
	return errProvider
}

func (p *openAI) cancelEmbedBatch(ctx context.Context, job batchEmbedJob) error {
	if job.ID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	res, err := p.openAIRequest(ctx, http.MethodPost, "/batches/"+url.PathEscape(job.ID)+"/cancel", "", "application/json", nil)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

// --- Gemini Async Batch Embeddings (:asyncBatchEmbedContent) ---

func (p *geminiProvider) supportsBatchEmbed() bool {
	return p.endpoint != "" && p.key != ""
}

func (p *geminiProvider) maxAsyncBatchItems() int {
	return 1500 // keeps inline request JSON well under Gemini's 20 MB inline limit
}

func (p *geminiProvider) startEmbedBatch(ctx context.Context, model string, inputs []string) (batchEmbedJob, error) {
	if len(inputs) == 0 {
		return batchEmbedJob{}, errors.New("empty batch")
	}
	ctx, cancel := context.WithTimeout(ctx, batchUploadTimeout)
	defer cancel()

	rawModel := normalizeGeminiModel(model)
	type part struct {
		Text string `json:"text"`
	}
	type content struct {
		Parts []part `json:"parts"`
	}
	type embedReq struct {
		Model    string  `json:"model"`
		Content  content `json:"content"`
		TaskType string  `json:"taskType,omitempty"`
	}
	type inlinedReq struct {
		Request embedReq `json:"request"`
	}
	type inlinedReqs struct {
		Requests []inlinedReq `json:"requests"`
	}
	type inputConfig struct {
		Requests inlinedReqs `json:"requests"`
	}
	type batchBody struct {
		DisplayName string      `json:"displayName"`
		InputConfig inputConfig `json:"inputConfig"`
	}
	reqs := make([]inlinedReq, len(inputs))
	for i, text := range inputs {
		reqs[i] = inlinedReq{
			Request: embedReq{
				Model:    "models/" + rawModel,
				Content:  content{Parts: []part{{Text: text}}},
				TaskType: "RETRIEVAL_DOCUMENT",
			},
		}
	}
	payload, err := json.Marshal(struct {
		Batch batchBody `json:"batch"`
	}{
		Batch: batchBody{
			DisplayName: "folio-embeddings",
			InputConfig: inputConfig{Requests: inlinedReqs{Requests: reqs}},
		},
	})
	if err != nil {
		return batchEmbedJob{}, errProvider
	}

	u := fmt.Sprintf("%s/models/%s:asyncBatchEmbedContent", p.endpoint, url.PathEscape(rawModel))
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, u, "application/json", payload, p.headers("application/json"))
	if err != nil {
		return batchEmbedJob{}, err
	}
	defer res.Body.Close()

	var op struct {
		Name string `json:"name"`
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, 2<<20), &op); err != nil || op.Name == "" {
		return batchEmbedJob{}, errors.New("could not start Gemini embedding batch job")
	}
	return batchEmbedJob{ID: op.Name}, nil
}

type geminiInlinedEmbedResponse struct {
	Response *struct {
		Embedding struct {
			Values []float32 `json:"values"`
		} `json:"embedding"`
	} `json:"response"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (p *geminiProvider) pollEmbedBatch(ctx context.Context, job batchEmbedJob, expectedCount int) (batchEmbedStatus, error) {
	ctx, cancel := context.WithTimeout(ctx, batchPollTimeout)
	defer cancel()

	u := p.endpoint + "/" + strings.TrimPrefix(job.ID, "/")
	res, err := doJSONRequest(ctx, p.client, http.MethodGet, u, "application/json", nil, p.headers("application/json"))
	if err != nil {
		return batchEmbedStatus{}, err
	}
	defer res.Body.Close()

	var op struct {
		Done     bool `json:"done"`
		Metadata struct {
			State      string `json:"state"`
			BatchStats struct {
				RequestCount           any `json:"requestCount"`
				SuccessfulRequestCount any `json:"successfulRequestCount"`
			} `json:"batchStats"`
		} `json:"metadata"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		Response *struct {
			ResponsesFile    string `json:"responsesFile"`
			InlinedResponses *struct {
				InlinedResponses []geminiInlinedEmbedResponse `json:"inlinedResponses"`
			} `json:"inlinedResponses"`
			Output *struct {
				ResponsesFile    string `json:"responsesFile"`
				InlinedResponses *struct {
					InlinedResponses []geminiInlinedEmbedResponse `json:"inlinedResponses"`
				} `json:"inlinedResponses"`
			} `json:"output"`
		} `json:"response"`
		Output *struct {
			ResponsesFile    string `json:"responsesFile"`
			InlinedResponses *struct {
				InlinedResponses []geminiInlinedEmbedResponse `json:"inlinedResponses"`
			} `json:"inlinedResponses"`
		} `json:"output"`
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, batchOutputLimit(expectedCount)), &op); err != nil {
		return batchEmbedStatus{}, errProvider
	}

	st := batchEmbedStatus{
		Total:     parseIntAny(op.Metadata.BatchStats.RequestCount),
		Completed: parseIntAny(op.Metadata.BatchStats.SuccessfulRequestCount),
	}
	stateUpper := strings.ToUpper(op.Metadata.State)
	switch {
	case op.Error != nil:
		st.State = "failed"
		st.Error = op.Error.Message
		return st, nil
	case strings.Contains(stateUpper, "CANCEL"):
		st.State = "cancelled"
		return st, nil
	case strings.Contains(stateUpper, "FAIL") || strings.Contains(stateUpper, "EXPIRE"):
		st.State = "failed"
		st.Error = "Gemini batch embedding job failed (" + op.Metadata.State + ")"
		return st, nil
	case !op.Done && !strings.Contains(stateUpper, "SUCCEED"):
		st.State = "running"
		return st, nil
	}

	// Completed: extract either inline responses or output file reference.
	var inlined []geminiInlinedEmbedResponse
	var outFile string
	if op.Response != nil {
		if op.Response.InlinedResponses != nil {
			inlined = op.Response.InlinedResponses.InlinedResponses
		}
		if op.Response.ResponsesFile != "" {
			outFile = op.Response.ResponsesFile
		}
		if op.Response.Output != nil {
			if len(inlined) == 0 && op.Response.Output.InlinedResponses != nil {
				inlined = op.Response.Output.InlinedResponses.InlinedResponses
			}
			if outFile == "" && op.Response.Output.ResponsesFile != "" {
				outFile = op.Response.Output.ResponsesFile
			}
		}
	}
	if op.Output != nil {
		if len(inlined) == 0 && op.Output.InlinedResponses != nil {
			inlined = op.Output.InlinedResponses.InlinedResponses
		}
		if outFile == "" && op.Output.ResponsesFile != "" {
			outFile = op.Output.ResponsesFile
		}
	}

	if len(inlined) > 0 {
		vecs, err := normalizeGeminiInlined(inlined, expectedCount)
		if err != nil {
			return batchEmbedStatus{State: "failed", Error: err.Error()}, nil
		}
		st.State = "succeeded"
		st.Vectors = vecs
		return st, nil
	}
	if outFile != "" {
		st.State = "succeeded"
		st.OutputFile = outFile
		return st, nil
	}
	return batchEmbedStatus{State: "failed", Error: "Gemini batch completed with empty output"}, nil
}

func (p *geminiProvider) downloadEmbedBatch(ctx context.Context, outputFile string, expectedCount int) ([][]float32, error) {
	if outputFile == "" {
		return nil, errors.New("missing Gemini batch output file")
	}
	ctx, cancel := context.WithTimeout(ctx, batchDownloadTimeout)
	defer cancel()

	// Gemini file download endpoint: GET {endpoint}/{fileName}?alt=media
	clean := strings.TrimPrefix(outputFile, "/")
	u := p.endpoint + "/" + clean + "?alt=media"
	res, err := doJSONRequest(ctx, p.client, http.MethodGet, u, "", nil, p.headers(""))
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	out := make([][]float32, 0, expectedCount)
	dims := 0
	sc := bufio.NewScanner(io.LimitReader(res.Body, batchOutputLimit(expectedCount)))
	sc.Buffer(make([]byte, 64<<10), 8<<20)
	for sc.Scan() {
		raw := bytes.TrimSpace(sc.Bytes())
		if len(raw) == 0 {
			continue
		}
		var line struct {
			Embedding *struct {
				Values []float32 `json:"values"`
			} `json:"embedding"`
			Response *struct {
				Embedding struct {
					Values []float32 `json:"values"`
				} `json:"embedding"`
			} `json:"response"`
		}
		if err := json.Unmarshal(raw, &line); err != nil {
			return nil, errors.New("invalid Gemini batch output line")
		}
		var values []float32
		switch {
		case line.Response != nil && len(line.Response.Embedding.Values) > 0:
			values = line.Response.Embedding.Values
		case line.Embedding != nil && len(line.Embedding.Values) > 0:
			values = line.Embedding.Values
		default:
			out = append(out, nil)
			continue
		}
		if dims > 0 && len(values) != dims {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(values)
		vec, ok := normalizeVec(values)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out = append(out, vec)
	}
	if err := sc.Err(); err != nil {
		return nil, brokenDownload(err)
	}
	if len(out) != expectedCount {
		return nil, fmt.Errorf("Gemini batch output incomplete: got %d of %d embeddings", len(out), expectedCount)
	}
	return out, nil
}

func (p *geminiProvider) cancelEmbedBatch(ctx context.Context, job batchEmbedJob) error {
	if job.ID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	u := p.endpoint + "/" + strings.TrimPrefix(job.ID, "/") + ":cancel"
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, u, "application/json", []byte("{}"), p.headers("application/json"))
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

func normalizeGeminiInlined(inlined []geminiInlinedEmbedResponse, expectedCount int) ([][]float32, error) {
	if len(inlined) != expectedCount {
		return nil, fmt.Errorf("Gemini batch output incomplete: got %d of %d embeddings", len(inlined), expectedCount)
	}
	out := make([][]float32, expectedCount)
	dims := 0
	for i, item := range inlined {
		if item.Error != nil || item.Response == nil || len(item.Response.Embedding.Values) == 0 {
			continue
		}
		values := item.Response.Embedding.Values
		if dims > 0 && len(values) != dims {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(values)
		vec, ok := normalizeVec(values)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out[i] = vec
	}
	return out, nil
}

func parseIntAny(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(x)
		return n
	default:
		return 0
	}
}

// refusesBatches reports whether an error from startEmbedBatch can come from the async Batch
// API alone: the endpoint has none, or the key or the plan may not use it. Then normal
// requests can still work, and otherwise they fail with the real reason.
func refusesBatches(err error) bool {
	se, ok := errors.AsType[statusError](err)
	if !ok {
		return errors.Is(err, errTooLong)
	}
	return se.code == http.StatusNotImplemented || se.code < 500 && se.code != http.StatusRequestTimeout
}
