package backup

import (
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type remote struct {
	Config
	stall time.Duration // stallLimit, except in tests
}

var (
	errNetwork   = errors.New("Git remote unavailable; check the URL, credentials, any TLS pin and connectivity, then retry")
	errDiverged  = errors.New("remote has diverged; local checkpoints continue. Enable two-way mode to integrate")
	errUnrelated = errors.New("remote history is unrelated; choose an empty branch or a related repository")
)

func (r remote) validate(ctx context.Context, g git) error {
	if r.Mode != ModeBackup && r.Mode != ModeTwoWay {
		return errors.New("set GIT_MODE to local, backup or two-way")
	}
	u, err := url.Parse(r.URL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.ContainsAny(r.URL, "\r\n\t \\#") {
		return errors.New("GIT_URL must be an HTTPS repository URL without credentials, query or fragment")
	}
	// The pin is optional: public hosts rotate their keys, and CA and hostname
	// verification always apply. A malformed one must not silently disable it.
	if r.Pin != "" {
		pin, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(r.Pin, "sha256//"))
		if !strings.HasPrefix(r.Pin, "sha256//") || err != nil || len(pin) != 32 || strings.ContainsAny(r.Pin, "\r\n") {
			return errors.New("GIT_PIN must be empty or a sha256// public key pin for the HTTPS host")
		}
	}
	if strings.ContainsAny(r.Username, ":\r\n") || r.TokenFile != "" && !filepath.IsAbs(r.TokenFile) {
		return errors.New("use GIT_USERNAME and an absolute GIT_TOKEN_FILE secret path")
	}
	if r.CAFile != "" && !filepath.IsAbs(r.CAFile) {
		return errors.New("use an absolute GIT_CA_FILE certificate path")
	}
	if _, err := g.run(ctx, nil, "check-ref-format", "refs/heads/"+r.Branch); err != nil || strings.HasPrefix(r.Branch, "-") {
		return errors.New("invalid GIT_BRANCH")
	}
	return nil
}

func (r remote) client(g git) (git, error) {
	settings := []string{"http.sslVerify", "true", "http.followRedirects", "false", "fetch.fsckObjects", "true", "credential.helper", "",
		"http.lowSpeedLimit", "1", "http.lowSpeedTime", strconv.Itoa(int(r.stall.Seconds()))}
	if r.Pin != "" {
		settings = append(settings, "http.pinnedPubkey", r.Pin)
	}
	if r.CAFile != "" {
		settings = append(settings, "http.sslCAInfo", r.CAFile)
	}
	token := strings.TrimSpace(r.Token)
	if r.TokenFile != "" {
		b, err := os.ReadFile(r.TokenFile)
		token = strings.TrimSpace(string(b))
		if err != nil || len(b) > 8192 || token == "" {
			return git{}, errors.New("cannot read Git authentication secret; check GIT_TOKEN_FILE")
		}
	}
	if token != "" {
		user := cmp.Or(r.Username, "git")
		basic := base64.StdEncoding.EncodeToString([]byte(user + ":" + token))
		settings = append(settings, "http.extraHeader", "Authorization: Basic "+basic)
	}
	// Pass the header only in the child environment, never argv or a file.
	return g.with(gitConfig(settings)...), nil
}

func gitConfig(kv []string) []string {
	vars := []string{"GIT_CONFIG_COUNT=" + strconv.Itoa(len(kv)/2)}
	for i := 0; i < len(kv); i += 2 {
		n := strconv.Itoa(i / 2)
		vars = append(vars, "GIT_CONFIG_KEY_"+n+"="+kv[i], "GIT_CONFIG_VALUE_"+n+"="+kv[i+1])
	}
	return vars
}

// Temporary refs prevent fetching into the checked-out branch or overwriting
// the operator's FETCH_HEAD, remotes, tags, index or configuration. Objects
// are shared so a successful two-parent checkpoint retains the fetched graph.
func (w *Worker) replicate(ctx context.Context, local snapshot, r remote) error {
	for _, setting := range []string{r.TokenFile, r.CAFile} {
		if rel, err := filepath.Rel(w.repo.dir, setting); err == nil && filepath.IsLocal(rel) {
			return errors.New("mount Git credentials and certificate files outside the vault")
		}
	}
	if _, err := w.repo.paths(ctx, local.head, w.checkedHead); err != nil {
		return err
	}
	w.checkedHead = local.head
	if err := w.repo.validateTree(ctx, local.files); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(w.state, "git-peer-")
	if err != nil {
		return errGit
	}
	defer os.RemoveAll(dir)
	format, err := w.repo.run(ctx, nil, "rev-parse", "--show-object-format")
	if err != nil {
		return errGit
	}
	bare := git{dir: dir}
	if _, err := bare.run(ctx, nil, "init", "--bare", "--template=", "--object-format="+format, "--", "."); err != nil {
		return errGit
	}
	bare = bare.with("GIT_OBJECT_DIRECTORY=" + filepath.Join(w.repo.dir, ".git", "objects"))
	peer, err := r.client(bare)
	if err != nil {
		return err
	}
	ref := "refs/heads/" + r.Branch
	for attempt := range 2 {
		tip, err := fetch(ctx, peer, r.URL, ref, local.head, attempt)
		if err != nil {
			return err
		}
		if tip == local.head {
			return nil
		}
		if tip != "" {
			base, err := w.repo.run(ctx, nil, "merge-base", local.head, tip)
			if exited(err, 1) {
				return errUnrelated
			}
			if err != nil {
				return errGit
			}
			if base != tip {
				if r.Mode != ModeTwoWay {
					return errDiverged
				}
				if _, err := w.repo.paths(ctx, tip, local.head); err != nil {
					return err
				}
				if err := w.integrate(ctx, dir, base, tip); err != nil {
					return err
				}
				local, err = w.checkpoint(ctx, local.head, tip)
				if err != nil {
					return err
				}
				if err := w.repo.validateTree(ctx, local.files); err != nil {
					return err
				}
				if local.head == tip {
					return nil // nothing of our own to send
				}
			}
		}
		if _, err := peer.run(ctx, nil, "push", "--no-verify", "--no-follow-tags", "--recurse-submodules=no", "--porcelain", "--", r.URL, local.head+":"+ref); err == nil {
			return nil
		}
		// A racing writer may have advanced the branch. Refetch once, never
		// force. Do not retry unchanged failures such as denied access.
		now, err := advertised(ctx, peer, r.URL, ref)
		if err != nil || now == tip {
			return errNetwork
		}
	}
	return errors.New("remote advanced again during push; retry to integrate its latest changes")
}

func advertised(ctx context.Context, g git, url, ref string) (string, error) {
	out, err := g.run(ctx, nil, "ls-remote", "--refs", "--", url, ref)
	if err != nil {
		return "", errNetwork
	}
	if out == "" {
		return "", nil
	}
	oid, name, ok := strings.Cut(out, "\t")
	if !ok || name != ref {
		return "", errNetwork
	}
	return oid, nil
}

// fetch brings what the branch has and this repository lacks. The temporary
// repository has the objects but no ref, so have names the commit that Git
// tells the other side about. Without it, the whole history comes every time.
func fetch(ctx context.Context, g git, url, ref, have string, attempt int) (string, error) {
	tip, err := advertised(ctx, g, url, ref)
	if err != nil || tip == "" {
		return "", err
	}
	incoming := "refs/folio/incoming/" + strconv.Itoa(attempt)
	if _, err := g.run(ctx, nil, "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance", "--negotiation-tip="+have, "--", url, ref+":"+incoming); err != nil {
		return "", errNetwork
	}
	tip, err = g.run(ctx, nil, "rev-parse", "--verify", incoming+"^{commit}")
	if err != nil {
		return "", errNetwork
	}
	return tip, nil
}

func (g git) validateTree(ctx context.Context, t tree) error {
	names := make([]string, 0, len(t))
	for name, obj := range t {
		if obj.mode != "100644" && obj.mode != "100755" || !allowed(name) {
			return errUnsafe
		}
		names = append(names, name)
	}
	ignored, err := g.ignored(ctx, names)
	if err != nil {
		return err
	}
	if len(ignored) > 0 {
		return errUnsafe
	}
	return nil
}
