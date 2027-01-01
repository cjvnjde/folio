package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/maximhq/bifrost/core/providers/gemini"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"

	"folio/internal/tools"
)

// geminiProvider speaks the native Google Gemini API using bifrost/core's
// request, streaming, image, transcription, and model converters over Folio's
// hardened net/http client. Auth travels exclusively in x-goog-api-key.
type geminiProvider struct {
	endpoint  string
	key       string
	client    *http.Client
	maxOutput int
	silence   time.Duration
	wordless  time.Duration
}

func newGemini(endpoint, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *geminiProvider {
	return &geminiProvider{
		endpoint:  endpoint,
		key:       readKey(key, keyFile),
		client:    newHardenedClient(dialContext),
		maxOutput: maxOutput,
		silence:   15 * time.Minute,
		wordless:  time.Hour,
	}
}

func (p *geminiProvider) headers(accept string) map[string]string {
	return map[string]string{
		"x-goog-api-key": p.key,
		"Accept":         accept,
	}
}

func (p *geminiProvider) searches() bool {
	u, err := url.Parse(p.endpoint)
	return err == nil && strings.EqualFold(u.Hostname(), "generativelanguage.googleapis.com")
}

func (p *geminiProvider) searchWithOptions(ctx context.Context, model ModelChoice, query string, _ int, _, _ string) ([]tools.WebResult, used, error) {
	return (&openAI{endpoint: p.endpoint, key: p.key, client: p.client, nativeKind: "gemini"}).searchGemini(ctx, model, query)
}

func normalizeGeminiModel(model string) string {
	return gemini.NormalizeModelName(strings.TrimPrefix(strings.TrimSpace(model), "models/"))
}

func (p *geminiProvider) embed(ctx context.Context, model string, inputs []string, purpose embedPurpose) ([][]float32, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, embedTimeout)
	defer cancel()
	rawModel := normalizeGeminiModel(model)
	taskType := "RETRIEVAL_DOCUMENT"
	if purpose == embedQuery {
		taskType = "RETRIEVAL_QUERY"
	}
	type part struct {
		Text string `json:"text"`
	}
	type content struct {
		Parts []part `json:"parts"`
	}
	type reqItem struct {
		Model    string  `json:"model"`
		Content  content `json:"content"`
		TaskType string  `json:"taskType,omitempty"`
	}
	batch := struct {
		Requests []reqItem `json:"requests"`
	}{Requests: make([]reqItem, len(inputs))}
	for i, text := range inputs {
		batch.Requests[i] = reqItem{
			Model:    "models/" + rawModel,
			Content:  content{Parts: []part{{Text: text}}},
			TaskType: taskType,
		}
	}
	u := fmt.Sprintf("%s/models/%s:batchEmbedContents", p.endpoint, url.PathEscape(rawModel))
	payload, err := json.Marshal(batch)
	if err != nil {
		return nil, errProvider
	}
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, u, "application/json", payload, p.headers("application/json"))
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var answer struct {
		Embeddings []struct {
			Values []float32 `json:"values"`
		} `json:"embeddings"`
	}
	if json.UnmarshalRead(io.LimitReader(res.Body, 16<<20), &answer) != nil || len(answer.Embeddings) != len(inputs) {
		return nil, errProvider
	}
	out := make([][]float32, len(inputs))
	dims := 0
	for i, item := range answer.Embeddings {
		if len(item.Values) == 0 || (dims > 0 && len(item.Values) != dims) {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(item.Values)
		vec, ok := normalizeVec(item.Values)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out[i] = vec
	}
	return out, nil
}

func (p *geminiProvider) listModels(ctx context.Context) ([]AvailableModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var models []AvailableModel
	seen := make(map[string]bool)
	pageToken := ""

	for range schemas.MaxPaginationRequests {
		u := fmt.Sprintf("%s/models?pageSize=%d", p.endpoint, schemas.DefaultPageSize)
		if pageToken != "" {
			u += "&pageToken=" + url.QueryEscape(pageToken)
		}
		res, err := doJSONRequest(ctx, p.client, http.MethodGet, u, "application/json", nil, p.headers("application/json"))
		if err != nil {
			if status, ok := errors.AsType[statusError](err); ok {
				return nil, fmt.Errorf("The model list returned HTTP %d. Check the provider URL and credentials.", status.code)
			}
			return nil, errors.New("Could not load models. Check the provider URL and connection.")
		}
		body := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
		raw, readErr := io.ReadAll(body)
		res.Body.Close()
		if readErr != nil || body.N == 0 {
			return nil, errCatalog
		}
		var wire gemini.GeminiListModelsResponse
		if json.Unmarshal(raw, &wire) != nil {
			return nil, errCatalog
		}
		for _, item := range wire.Models {
			if len(seen) >= 4096 {
				return nil, errCatalog
			}
			m := classifyGeminiModel(item)
			if seen[m.ID] || !checkCatalogEntry(p.key, m) {
				return nil, errCatalog
			}
			seen[m.ID] = true
			models = append(models, m)
		}
		if wire.NextPageToken == "" || wire.NextPageToken == pageToken {
			break
		}
		pageToken = wire.NextPageToken
	}
	if len(models) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return models, nil
}

// classifyGeminiModel maps Gemini's supportedGenerationMethods, thinking flag,
// and model family into Folio's Chat, Image, Voice, Window, and Levels fields.
func classifyGeminiModel(item gemini.GeminiModel) AvailableModel {
	id := strings.TrimPrefix(strings.TrimSpace(item.Name), "models/")
	lower := strings.ToLower(id)
	m := AvailableModel{
		ID:     id,
		Window: max(0, item.InputTokenLimit),
	}
	hasMethod := func(want string) bool {
		return slices.ContainsFunc(item.SupportedGenerationMethods, func(got string) bool {
			return strings.EqualFold(got, want)
		})
	}
	canGenerate := hasMethod("generateContent")
	canPredict := hasMethod("predict")
	canEmbed := hasMethod("embedContent")

	switch {
	case schemas.IsImagenModel(lower) || (canPredict && !canGenerate && strings.Contains(lower, "imagen")):
		m.Image = true
		m.Levels = []string{}
	case canEmbed || strings.Contains(lower, "embedding"):
		m.Embedding = true
		m.Levels = []string{}
	case strings.HasPrefix(lower, "aqa") ||
		strings.Contains(lower, "veo-") || strings.Contains(lower, "lyria-") ||
		strings.Contains(lower, "-tts") || strings.Contains(lower, "robotics") ||
		strings.Contains(lower, "native-audio") || strings.Contains(lower, "live-"):
		m.Levels = []string{}
	case canGenerate && strings.Contains(lower, "image"):
		// Native Gemini image generation and editing models (e.g. gemini-2.5-flash-image).
		m.Image = true
		m.Levels = []string{}
	case canGenerate:
		m.Chat = true
		m.Voice = strings.HasPrefix(lower, "gemini-")
		m.Levels = geminiThinkingLevelsFor(lower, item.Thinking)
	default:
		m.Levels = []string{}
	}
	return m
}

func geminiThinkingLevelsFor(lower string, thinking bool) []string {
	if !thinking {
		return []string{}
	}
	switch {
	case strings.Contains(lower, "gemini-3-pro"):
		return []string{"low", "high"}
	case strings.Contains(lower, "gemini-3.1-pro"), strings.Contains(lower, "gemini-3.7-flash"), strings.Contains(lower, "gemini-4"):
		return []string{"low", "medium", "high"}
	case schemas.IsGemini3PlusModel(lower):
		return []string{"minimal", "low", "medium", "high"}
	case strings.Contains(lower, "gemini-2.5-pro"):
		return []string{"low", "medium", "high"}
	case strings.Contains(lower, "gemini-2.5"):
		return []string{"none", "low", "medium", "high"}
	default:
		return []string{"low", "medium", "high"}
	}
}

func (p *geminiProvider) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	in.Model = normalizeGeminiModel(in.Model)
	bReq, err := toBifrostChatRequest(schemas.Gemini, in)
	if err != nil {
		return completion{}, err
	}
	// Re-attach Gemini thought signatures that Folio kept in reasoning_details
	// so Folio's stored toolCall.ID stays short and under the 256-byte cap.
	restoreGeminiThoughtSignatures(bReq.Input)

	bctx := schemas.NewBifrostContext(ctx, time.Time{})
	defer bctx.Cancel()
	// Restrict image URLs strictly to inline data: URLs; never fetch remote URLs.
	gReq, convErr := gemini.ToGeminiChatCompletionRequestWithImageURLSchemes(bctx, bReq, "data")
	if convErr != nil || gReq == nil {
		return completion{}, errProvider
	}
	payload, mErr := marshalCanonicalJSON(gReq)
	if mErr != nil {
		return completion{}, errProvider
	}

	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	silent := time.AfterFunc(p.silence, func() { stop(errTimeout) })
	defer silent.Stop()
	wordless := time.AfterFunc(p.wordless, func() { stop(errTimeout) })
	defer wordless.Stop()

	target := fmt.Sprintf("%s/models/%s:streamGenerateContent?alt=sse", p.endpoint, url.PathEscape(in.Model))
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, target, "text/event-stream", payload, p.headers("text/event-stream"))
	var out completion
	if err == nil {
		defer res.Body.Close()
		heard := readerFunc(func(b []byte) (int, error) {
			n, rErr := res.Body.Read(b)
			silent.Reset(p.silence)
			return n, rErr
		})
		var begun bool
		out, err = p.readStream(heard, res.Header.Get("Content-Type"), listener{stream, in.calling}, func() {
			begun = true
			wordless.Reset(p.wordless)
		})
		out.begun = begun
	}
	if err != nil && context.Cause(ctx) == errTimeout {
		err = errTimeout
	}
	return out, err
}

// restoreGeminiThoughtSignatures converts Folio's short tool call IDs plus
// reasoning_details back into the _ts_-tagged IDs bifrost/core expects, so
// Gemini receives thoughtSignature on replayed functionCall parts and pairs
// tool responses with the original function name.
func restoreGeminiThoughtSignatures(msgs []schemas.ChatMessage) {
	rewritten := make(map[string]string)
	for i := range msgs {
		if msgs[i].Role == schemas.ChatMessageRoleTool && msgs[i].ChatToolMessage != nil && msgs[i].ChatToolMessage.ToolCallID != nil {
			if joined, ok := rewritten[*msgs[i].ChatToolMessage.ToolCallID]; ok {
				msgs[i].ChatToolMessage.ToolCallID = &joined
			}
			continue
		}
		am := msgs[i].ChatAssistantMessage
		if am == nil || len(am.ToolCalls) == 0 {
			continue
		}
		sigs := make(map[string]string)
		for _, rd := range am.ReasoningDetails {
			if rd.Type == schemas.BifrostReasoningDetailsTypeEncrypted && rd.ID != nil && rd.Signature != nil && *rd.Signature != "" {
				if base, ok := strings.CutPrefix(*rd.ID, "tool_call_"); ok {
					sigs[base] = *rd.Signature
				}
			}
		}
		for j := range am.ToolCalls {
			tc := &am.ToolCalls[j]
			if tc.ID == nil || strings.Contains(*tc.ID, providerUtils.ThoughtSignatureSeparator) {
				continue
			}
			sigB64, ok := sigs[*tc.ID]
			if !ok {
				continue
			}
			raw, err := base64.StdEncoding.DecodeString(sigB64)
			if err != nil || len(raw) == 0 {
				continue
			}
			joined := *tc.ID + providerUtils.ThoughtSignatureSeparator + base64.RawURLEncoding.EncodeToString(raw)
			rewritten[*tc.ID] = joined
			tc.ID = &joined
		}
	}
}

func (p *geminiProvider) readStream(r io.Reader, contentType string, to listener, said func()) (_ completion, err error) {
	body := &answerBody{r: r, left: maxAnswer}
	defer func() { err = body.why(err) }()
	line := p.maxOutput*6 + 128<<10
	out := assembly{remaining: p.maxOutput, to: to, said: said}

	if bytes.HasPrefix([]byte(contentType), []byte("application/json")) {
		data, err := io.ReadAll(io.LimitReader(body, int64(line)))
		if err != nil {
			return completion{}, errCut
		}
		if err := geminiChunkError(data); err != nil {
			return completion{}, err
		}
		var resp gemini.GenerateContentResponse
		if json.Unmarshal(data, &resp) != nil {
			return completion{}, errProvider
		}
		if err := geminiFinishError(&resp); err != nil {
			return completion{}, err
		}
		bResp := resp.ToBifrostChatResponse()
		if err := addNonStreamBifrost(&out, bResp); err != nil {
			return completion{}, err
		}
		stripAllCallIDs(out.calls)
		return out.completion()
	}

	state := gemini.NewGeminiStreamState()
	scan := bufio.NewScanner(body)
	scan.Buffer(nil, line)
	var answers, empty bool // whether chunks came with a part of the answer, and without

	for scan.Scan() {
		data, found := bytes.CutPrefix(scan.Bytes(), []byte("data:"))
		if !found {
			continue
		}
		data = bytes.TrimSpace(data)
		if len(data) == 0 || bytes.Equal(data, []byte("[DONE]")) {
			continue
		}
		if err := geminiChunkError(data); err != nil {
			return completion{}, err
		}
		var resp gemini.GenerateContentResponse
		if json.Unmarshal(data, &resp) != nil {
			return completion{}, errProvider
		}
		if err := geminiFinishError(&resp); err != nil {
			return completion{}, err
		}
		if used := geminiUsage(resp.UsageMetadata); used.Read+used.Written > 0 {
			out.used = used
		}
		// The usage can come alone. bifrost would take that for the end of the answer.
		if len(resp.Candidates) == 0 || resp.Candidates[0] == nil {
			if out.finished {
				break
			}
			empty = true
			continue
		}
		answers = true
		chunks, bifrostErr, isLast := resp.ToBifrostChatCompletionStream(state)
		if bifrostErr != nil {
			return completion{}, bifrostErrToError(bifrostErr)
		}
		for _, ch := range chunks {
			if err := addBifrostChunkToAssembly(&out, ch, providerUtils.StripThoughtSignature); err != nil {
				return completion{}, err
			}
		}
		// bifrost tells the end only when the usage comes with it.
		switch resp.Candidates[0].FinishReason {
		case gemini.FinishReasonStop:
			out.finished = true
		case gemini.FinishReasonMaxTokens:
			out.finished, out.cut = true, true
		}
		if isLast {
			break
		}
	}
	if !out.finished {
		if scan.Err() == bufio.ErrTooLong {
			return completion{}, errProvider
		}
		if scan.Err() == nil && empty && !answers {
			return completion{}, errIncomplete
		}
		return completion{}, errCut
	}
	return out.completion()
}

func geminiUsage(u *gemini.GenerateContentResponseUsageMetadata) used {
	return fromBifrostUsage(gemini.ConvertGeminiUsageMetadataToChatUsage(u))
}

func stripAllCallIDs(calls []*pendingCall) {
	for _, c := range calls {
		c.ID = providerUtils.StripThoughtSignature(c.ID)
	}
}

// geminiFinishError inspects the raw Gemini response before bifrost normalizes
// abnormal finish reasons (such as MALFORMED_FUNCTION_CALL, MALFORMED_RESPONSE,
// UNEXPECTED_TOOL_CALL, or OTHER) into "stop".
func geminiFinishError(resp *gemini.GenerateContentResponse) error {
	if len(resp.Candidates) == 0 {
		if resp.PromptFeedback != nil && resp.PromptFeedback.BlockReason != "" {
			return errBlocked
		}
		return nil
	}
	if resp.Candidates[0] == nil {
		return nil
	}
	switch resp.Candidates[0].FinishReason {
	case "", gemini.FinishReasonUnspecified, gemini.FinishReasonStop, gemini.FinishReasonMaxTokens:
		return nil
	case gemini.FinishReasonSafety, gemini.FinishReasonRecitation, gemini.FinishReasonBlocklist, gemini.FinishReasonProhibitedContent, gemini.FinishReasonSPII,
		gemini.FinishReasonImageSafety, gemini.FinishReasonImageProhibitedContent, gemini.FinishReasonImageRecitation:
		return errBlocked
	default:
		return errIncomplete
	}
}

func geminiChunkError(data []byte) error {
	var env struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &env) != nil || env.Error == nil {
		return nil
	}
	if tooLong([]byte(env.Error.Message)) {
		return errTooLong
	}
	if env.Error.Code >= 400 && env.Error.Code <= 599 {
		return statusError{code: env.Error.Code}
	}
	return errProvider
}

func (p *geminiProvider) generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	model = normalizeGeminiModel(model)
	if schemas.IsImagenModel(model) {
		if source != nil {
			return picture{}, errors.New("Imagen models do not support editing images here. Choose a Gemini image model instead.")
		}
		return p.generateImagen(ctx, model, prompt)
	}
	var gReq *gemini.GeminiGenerationRequest
	if source != nil {
		gReq = gemini.ToGeminiImageEditRequest(&schemas.BifrostImageEditRequest{
			Provider: schemas.Gemini,
			Model:    model,
			Input: &schemas.ImageEditInput{
				Prompt: prompt,
				Images: []schemas.ImageInput{{Image: source.data}},
			},
		})
	} else {
		gReq = gemini.ToGeminiImageGenerationRequest(&schemas.BifrostImageGenerationRequest{
			Provider: schemas.Gemini,
			Model:    model,
			Input:    &schemas.ImageGenerationInput{Prompt: prompt},
		})
	}
	if gReq == nil {
		return picture{}, errImage
	}
	if gReq.GenerationConfig.ImageConfig != nil {
		gReq.GenerationConfig.ImageConfig.ImageOutputOptions = nil
		if gReq.GenerationConfig.ImageConfig.AspectRatio == "" && gReq.GenerationConfig.ImageConfig.ImageSize == "" {
			gReq.GenerationConfig.ImageConfig = nil
		}
	}
	if source != nil {
		// Ensure the inline MIME type matches Folio's validated source picture.
		for _, c := range gReq.Contents {
			for _, part := range c.Parts {
				if part != nil && part.InlineData != nil {
					part.InlineData.MIMEType = source.mediaType
				}
			}
		}
	}
	payload, err := marshalCanonicalJSON(gReq)
	if err != nil {
		return picture{}, errProvider
	}
	target := fmt.Sprintf("%s/models/%s:generateContent", p.endpoint, url.PathEscape(model))
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, target, "application/json", payload, p.headers("application/json"))
	if err != nil {
		if source != nil {
			return picture{}, fmt.Errorf("Image edit failed. Check that the provider and model can edit images. %w", err)
		}
		return picture{}, err
	}
	defer res.Body.Close()
	body := &io.LimitedReader{R: res.Body, N: (24 << 20) + 1}
	raw, readErr := io.ReadAll(body)
	if readErr != nil || body.N == 0 {
		return picture{}, errImage
	}
	var gResp gemini.GenerateContentResponse
	if json.Unmarshal(raw, &gResp) != nil {
		return picture{}, errImage
	}
	if geminiFinishError(&gResp) == errBlocked {
		return picture{}, errBlocked
	}
	bResp, bErr := gResp.ToBifrostImageGenerationResponse()
	if bErr != nil || bResp == nil || len(bResp.Data) == 0 {
		return picture{}, errImage
	}
	imgBytes, decErr := base64.StdEncoding.DecodeString(bResp.Data[0].B64JSON)
	if decErr != nil || len(imgBytes) == 0 || len(imgBytes) > maxImageBytes {
		return picture{}, errImage
	}
	if source != nil && bytes.Equal(source.data, imgBytes) {
		return picture{}, errors.New("The image model returned the original file unchanged. Try another instruction or image model.")
	}
	result, ok := parsePicture(imgBytes)
	if !ok {
		return picture{}, errImage
	}
	result.used = geminiUsage(gResp.UsageMetadata)
	return result, nil
}

func (p *geminiProvider) generateImagen(ctx context.Context, model, prompt string) (picture, error) {
	req := gemini.ToImagenImageGenerationRequest(&schemas.BifrostImageGenerationRequest{
		Provider: schemas.Gemini,
		Model:    model,
		Input:    &schemas.ImageGenerationInput{Prompt: prompt},
	})
	if req == nil {
		return picture{}, errImage
	}
	payload, err := marshalCanonicalJSON(req)
	if err != nil {
		return picture{}, errProvider
	}
	target := fmt.Sprintf("%s/models/%s:predict", p.endpoint, url.PathEscape(model))
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, target, "application/json", payload, p.headers("application/json"))
	if err != nil {
		return picture{}, err
	}
	defer res.Body.Close()
	body := &io.LimitedReader{R: res.Body, N: (24 << 20) + 1}
	raw, readErr := io.ReadAll(body)
	if readErr != nil || body.N == 0 {
		return picture{}, errImage
	}
	var iResp gemini.GeminiImagenResponse
	if json.Unmarshal(raw, &iResp) != nil {
		return picture{}, errImage
	}
	bResp := iResp.ToBifrostImageGenerationResponse()
	if bResp == nil || len(bResp.Data) == 0 {
		return picture{}, errImage
	}
	imgBytes, decErr := base64.StdEncoding.DecodeString(bResp.Data[0].B64JSON)
	if decErr != nil || len(imgBytes) == 0 || len(imgBytes) > maxImageBytes {
		return picture{}, errImage
	}
	result, ok := parsePicture(imgBytes)
	if !ok {
		return picture{}, errImage
	}
	return result, nil
}

func (p *geminiProvider) transcribe(ctx context.Context, model string, audio sound) (string, error) {
	model = normalizeGeminiModel(model)
	gReq := gemini.ToGeminiTranscriptionRequest(&schemas.BifrostTranscriptionRequest{
		Provider: schemas.Gemini,
		Model:    model,
		Input:    &schemas.TranscriptionInput{File: audio.data},
	})
	if gReq == nil {
		return "", errProvider
	}
	if mime := soundTypes[audio.format]; mime != "" {
		for _, c := range gReq.Contents {
			for _, part := range c.Parts {
				if part != nil && part.InlineData != nil {
					part.InlineData.MIMEType = mime
				}
			}
		}
	}
	payload, err := marshalCanonicalJSON(gReq)
	if err != nil {
		return "", errProvider
	}
	target := fmt.Sprintf("%s/models/%s:generateContent", p.endpoint, url.PathEscape(model))
	res, err := doJSONRequest(ctx, p.client, http.MethodPost, target, "application/json", payload, p.headers("application/json"))
	if refused(err, http.StatusBadRequest) {
		return "", errRefused
	}
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	body := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
	raw, readErr := io.ReadAll(body)
	if readErr != nil || body.N == 0 {
		return "", errTranscript
	}
	var gResp gemini.GenerateContentResponse
	if json.Unmarshal(raw, &gResp) != nil {
		return "", errTranscript
	}
	if geminiFinishError(&gResp) == errBlocked {
		return "", errBlocked // And not the words until there, or none, as if nobody spoke.
	}
	bResp := gResp.ToBifrostTranscriptionResponse()
	if bResp == nil {
		return "", errTranscript
	}
	return strings.TrimSpace(strings.ReplaceAll(bResp.Text, "\x00", "")), nil
}
