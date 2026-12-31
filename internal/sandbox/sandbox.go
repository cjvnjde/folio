// Package sandbox talks to Folio's optional scientific Python computation sidecar
// over a Unix domain socket (default in Docker Compose with network_mode: none)
// or a local HTTP endpoint. It depends on no other Folio packages.
package sandbox

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	DefaultTimeout      = 30 * time.Second
	MinTimeout          = 1 * time.Second
	MaxTimeout          = 120 * time.Second
	MaxCodeBytes        = 64 << 10
	MaxInputFiles       = 16
	MaxInputTotalBytes  = 16 << 20
	MaxStreamBytes      = 16 << 10
	MaxImageOutputs     = 4
	MaxImageBytes       = 8 << 20
	MaxImageSide        = 4096
	MaxImagePixels      = 8_388_608
	MaxDataOutputs      = 4
	MaxDataBytes        = 4 << 20
	maxResponseBytes    = (MaxImageOutputs*MaxImageBytes+MaxDataOutputs*MaxDataBytes)/3*4 + 1<<20 // in base64, and the text
	clientGraceDuration = 10 * time.Second
)

// ErrUnavailable tells that the sandbox gave no answer.
var ErrUnavailable = errors.New("no answer from the sandbox")

// Config locates the optional scientific computation sandbox sidecar.
// An empty URL keeps the sandbox turned off.
type Config struct {
	URL     string
	Timeout time.Duration
}

// ParseURL validates AI_SANDBOX_URL. Empty disables the sandbox.
func ParseURL(raw string) (Config, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return Config{}, nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return Config{}, errors.New("AI_SANDBOX_URL must be a unix:///path or http(s)://host:port URL")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return Config{}, errors.New("AI_SANDBOX_URL must not contain credentials, query or fragment")
	}
	switch u.Scheme {
	case "unix":
		if u.Host != "" || !strings.HasPrefix(u.Path, "/") || u.Path == "/" || strings.ContainsRune(u.Path, 0) {
			return Config{}, errors.New("AI_SANDBOX_URL unix socket must use an absolute path such as unix:///run/sandbox/sandbox.sock")
		}
		clean := filepath.Clean(u.Path)
		if clean == "/" {
			return Config{}, errors.New("AI_SANDBOX_URL unix socket path is invalid")
		}
		return Config{URL: "unix://" + clean}, nil
	case "http", "https":
		if u.Hostname() == "" || strings.TrimSuffix(u.Path, "/") != "" {
			return Config{}, errors.New("AI_SANDBOX_URL must be an origin without a path, such as http://127.0.0.1:8090")
		}
		return Config{URL: strings.TrimRight(raw, "/")}, nil
	default:
		return Config{}, errors.New("AI_SANDBOX_URL must use unix://, http:// or https://")
	}
}

// File is one read-only input passed to a sandbox run.
type File struct {
	Path string
	Data []byte
}

// Request asks the sandbox to execute a Python script with optional read-only input files.
type Request struct {
	Code      string
	Files     []File
	TimeoutMS int
}

// Output is one validated file produced by the script under outputs/.
type Output struct {
	Name     string
	MIMEType string
	Data     []byte
	Width    int
	Height   int
}

// IsImage tells whether this output is a validated PNG or JPEG plot.
func (o Output) IsImage() bool { return strings.HasPrefix(o.MIMEType, "image/") }

// Extension returns the lowercase file extension without the leading dot.
func (o Output) Extension() string {
	switch o.MIMEType {
	case "image/png":
		return "png"
	case "image/jpeg":
		return "jpeg"
	case "text/csv":
		return "csv"
	case "text/tab-separated-values":
		return "tsv"
	case "application/json":
		return "json"
	case "text/plain":
		return "txt"
	default:
		return strings.TrimPrefix(strings.ToLower(path.Ext(o.Name)), ".")
	}
}

// Result is the validated outcome of one sandbox execution.
type Result struct {
	OK              bool
	ExitCode        int
	TimedOut        bool
	DurationMS      int
	Stdout          string
	Stderr          string
	StdoutTruncated bool
	StderrTruncated bool
	Result          jsontext.Value // as the script wrote it, or empty
	Outputs         []Output
	OmittedOutputs  []string
}

// HealthInfo is returned by GET /healthz.
type HealthInfo struct {
	OK       bool     `json:"ok"`
	Python   string   `json:"python,omitempty"`
	Packages []string `json:"packages,omitempty"`
}

// Client executes Python scripts in the isolated sandbox sidecar.
type Client struct {
	cfg       Config
	baseURL   string
	transport *http.Transport
	http      *http.Client
	timeout   time.Duration
	turn      chan struct{} // held by the one script that runs
}

// New constructs a sandbox client, or returns (nil, nil) when cfg.URL is empty.
func New(cfg Config) (*Client, error) {
	parsed, err := ParseURL(cfg.URL)
	if err != nil {
		return nil, err
	}
	if parsed.URL == "" {
		return nil, nil
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	timeout = max(MinTimeout, min(MaxTimeout, timeout))

	tr := &http.Transport{
		MaxIdleConns:    2,
		IdleConnTimeout: 30 * time.Second,
	}
	baseURL := parsed.URL
	if sockPath, ok := strings.CutPrefix(parsed.URL, "unix://"); ok {
		baseURL = "http://sandbox"
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", sockPath)
		}
	} else {
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		tr.DialContext = dialer.DialContext
	}
	client := &http.Client{
		Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("sandbox redirects are not allowed")
		},
	}
	return &Client{
		cfg:       Config{URL: parsed.URL, Timeout: timeout},
		baseURL:   baseURL,
		transport: tr,
		http:      client,
		timeout:   timeout,
		turn:      make(chan struct{}, 1),
	}, nil
}

// URL returns the configured sandbox URL.
func (c *Client) URL() string {
	if c == nil {
		return ""
	}
	return c.cfg.URL
}

// Close releases idle connections held by the client.
func (c *Client) Close() {
	if c != nil && c.transport != nil {
		c.transport.CloseIdleConnections()
	}
}

// Health checks whether the sandbox sidecar is reachable and ready.
func (c *Client) Health(ctx context.Context) (HealthInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/healthz", nil)
	if err != nil {
		return HealthInfo{}, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return HealthInfo{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		return HealthInfo{}, err
	}
	if resp.StatusCode != http.StatusOK {
		return HealthInfo{}, fmt.Errorf("sandbox healthcheck status %d", resp.StatusCode)
	}
	var info HealthInfo
	if err := json.Unmarshal(body, &info); err != nil {
		return HealthInfo{}, err
	}
	if !info.OK {
		return info, errors.New("sandbox reported unhealthy")
	}
	return info, nil
}

type wireFile struct {
	Path string `json:"path"`
	Data string `json:"data"`
}

type wireRequest struct {
	Code      string     `json:"code"`
	Files     []wireFile `json:"files,omitempty"`
	TimeoutMS int        `json:"timeoutMs"`
}

type wireOutput struct {
	Name     string `json:"name"`
	MIMEType string `json:"mimeType"`
	Data     string `json:"data"`
	Size     int    `json:"size"`
}

type wireResponse struct {
	OK              bool           `json:"ok"`
	ExitCode        int            `json:"exitCode"`
	TimedOut        bool           `json:"timedOut"`
	DurationMS      int            `json:"durationMs"`
	Stdout          string         `json:"stdout"`
	Stderr          string         `json:"stderr"`
	StdoutTruncated bool           `json:"stdoutTruncated"`
	StderrTruncated bool           `json:"stderrTruncated"`
	Result          jsontext.Value `json:"result,omitempty"`
	Outputs         []wireOutput   `json:"outputs"`
	OmittedOutputs  []string       `json:"omittedOutputs"`
	Error           string         `json:"error"`
}

// Execute runs a Python script in the sandbox sidecar and validates all returned outputs.
func (c *Client) Execute(ctx context.Context, req Request) (Result, error) {
	if strings.TrimSpace(req.Code) == "" || strings.ContainsRune(req.Code, 0) || len(req.Code) > MaxCodeBytes {
		return Result{}, fmt.Errorf("code must be non-empty UTF-8 up to %d bytes", MaxCodeBytes)
	}
	if len(req.Files) > MaxInputFiles {
		return Result{}, fmt.Errorf("at most %d input files are allowed", MaxInputFiles)
	}
	timeout := c.timeout
	if req.TimeoutMS > 0 {
		timeout = max(MinTimeout, min(MaxTimeout, time.Duration(req.TimeoutMS)*time.Millisecond))
	}
	wireReq := wireRequest{
		Code:      req.Code,
		TimeoutMS: int(timeout / time.Millisecond),
	}
	var totalBytes int64
	for _, f := range req.Files {
		if !validInputPath(f.Path) {
			return Result{}, fmt.Errorf("invalid input file path %q", f.Path)
		}
		totalBytes += int64(len(f.Data))
		if totalBytes > MaxInputTotalBytes {
			return Result{}, fmt.Errorf("input files exceed %d bytes", MaxInputTotalBytes)
		}
		wireReq.Files = append(wireReq.Files, wireFile{
			Path: f.Path,
			Data: base64.StdEncoding.EncodeToString(f.Data),
		})
	}
	body, err := json.Marshal(wireReq)
	if err != nil {
		return Result{}, err
	}
	// The sandbox runs one script at a time, and the time of this one starts when it is its turn.
	select {
	case c.turn <- struct{}{}:
		defer func() { <-c.turn }()
	case <-ctx.Done():
		return Result{}, ctx.Err()
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout+clientGraceDuration)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, c.baseURL+"/execute", bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.http.Do(httpReq)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return Result{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	if len(raw) > maxResponseBytes {
		return Result{}, errors.New("sandbox response exceeded size limit")
	}
	var wireResp wireResponse
	if err := json.Unmarshal(raw, &wireResp); err != nil {
		return Result{}, fmt.Errorf("invalid sandbox response (HTTP %d): %w", resp.StatusCode, err)
	}
	if resp.StatusCode != http.StatusOK {
		if wireResp.Error != "" {
			return Result{}, errors.New(wireResp.Error)
		}
		return Result{}, fmt.Errorf("sandbox HTTP %d", resp.StatusCode)
	}
	return validateResult(wireResp), nil
}

func validateResult(in wireResponse) Result {
	stdout, outCut := trimUTF8(in.Stdout, MaxStreamBytes)
	stderr, errCut := trimUTF8(in.Stderr, MaxStreamBytes)
	out := Result{
		OK:              in.OK,
		ExitCode:        in.ExitCode,
		TimedOut:        in.TimedOut,
		DurationMS:      in.DurationMS,
		Stdout:          stdout,
		Stderr:          stderr,
		StdoutTruncated: in.StdoutTruncated || outCut,
		StderrTruncated: in.StderrTruncated || errCut,
		Result:          in.Result,
		OmittedOutputs:  append([]string(nil), in.OmittedOutputs...),
	}
	images, dataFiles := 0, 0
	for _, item := range in.Outputs {
		if !validOutputName(item.Name) {
			out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": invalid output name")
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(item.Data)
		if err != nil {
			out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": invalid base64 payload")
			continue
		}
		ext := strings.ToLower(path.Ext(item.Name))
		switch ext {
		case ".png", ".jpg", ".jpeg":
			if images >= MaxImageOutputs {
				out.OmittedOutputs = append(out.OmittedOutputs, fmt.Sprintf("%s: at most %d image outputs", item.Name, MaxImageOutputs))
				continue
			}
			if len(raw) == 0 || len(raw) > MaxImageBytes {
				out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": image size out of bounds")
				continue
			}
			cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
			if err != nil || (format != "png" && format != "jpeg") {
				out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": invalid image content")
				continue
			}
			if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > MaxImageSide || cfg.Height > MaxImageSide || int64(cfg.Width)*int64(cfg.Height) > MaxImagePixels {
				out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": image dimensions exceed limit")
				continue
			}
			images++
			out.Outputs = append(out.Outputs, Output{
				Name:     item.Name,
				MIMEType: "image/" + format,
				Data:     raw,
				Width:    cfg.Width,
				Height:   cfg.Height,
			})
		case ".csv", ".tsv", ".json", ".txt":
			if dataFiles >= MaxDataOutputs {
				out.OmittedOutputs = append(out.OmittedOutputs, fmt.Sprintf("%s: at most %d data outputs", item.Name, MaxDataOutputs))
				continue
			}
			if len(raw) > MaxDataBytes {
				out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": file exceeds size limit")
				continue
			}
			if bytes.IndexByte(raw, 0) >= 0 || !utf8.Valid(raw) {
				out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": must be valid UTF-8 text")
				continue
			}
			mimeType := map[string]string{
				".csv":  "text/csv",
				".tsv":  "text/tab-separated-values",
				".json": "application/json",
				".txt":  "text/plain",
			}[ext]
			dataFiles++
			out.Outputs = append(out.Outputs, Output{
				Name:     item.Name,
				MIMEType: mimeType,
				Data:     raw,
			})
		default:
			out.OmittedOutputs = append(out.OmittedOutputs, item.Name+": unsupported output type")
		}
	}
	return out
}

func validInputPath(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.HasSuffix(p, "/") || strings.ContainsAny(p, "\\\x00") {
		return false
	}
	for part := range strings.SplitSeq(p, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return path.Clean(p) == p
}

func validOutputName(name string) bool {
	if name == "" || strings.HasPrefix(name, ".") || strings.ContainsAny(name, "/\\\x00") || name == ".." {
		return false
	}
	return true
}

func trimUTF8(s string, maxBytes int) (string, bool) {
	if len(s) <= maxBytes {
		return s, false
	}
	cut := s[:maxBytes]
	for len(cut) > 0 && !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return cut, true
}
