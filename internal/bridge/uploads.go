package bridge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const partLimit = 4 << 20

type uploadMeta struct {
	change
	ID    string `json:"id,omitempty" jsonschema:"Only for replacing an attachment. Supply its current expectedRevision and unchanged path."`
	Path  string `json:"path" jsonschema:"Path from the root of the vault, with the name of the file"`
	Total int64  `json:"totalBytes,omitempty" jsonschema:"Full decoded byte count, required for a chunked upload"`
	SHA   string `json:"sha256,omitempty" jsonschema:"Lowercase SHA-256 of the entire file, required for chunks"`
}
type uploadArgs struct {
	uploadMeta
	Offset int64  `json:"offset,omitempty" jsonschema:"Byte offset for this chunk, starting at zero"`
	Data   string `json:"dataBase64" jsonschema:"Standard base64 of at most 4 MiB of raw file bytes"`
}

type partial struct {
	meta   uploadMeta
	file   *os.File
	size   int64
	expire *time.Timer
}
type uploads struct {
	limit  int64
	mu     sync.Mutex
	active map[string]*partial
}

// Scratch files are anonymous and bounded. Only the final, hash-verified
// operation enters the vault, and replay is independent of the chunk size.
func (u *uploads) collect(key string, in uploadArgs, part []byte) ([]byte, tools.Fields, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	p := u.active[key]
	if p == nil {
		if in.Offset != 0 {
			return nil, nil, wrongOffset(0)
		}
		if len(u.active) >= 4 {
			return nil, nil, failure("upload_busy", "Too many uploads at once. Finish one of them first.")
		}
		f, err := os.CreateTemp("", "folio-mcp-*")
		if err != nil {
			return nil, nil, err
		}
		if err = os.Remove(f.Name()); err != nil {
			f.Close()
			os.Remove(f.Name())
			return nil, nil, err
		}
		p = &partial{meta: in.uploadMeta, file: f}
		u.active[key] = p
	} else if p.meta != in.uploadMeta {
		return nil, nil, errOtherUpload
	}
	if in.Offset > p.size {
		return nil, nil, wrongOffset(p.size)
	}
	if in.Offset < p.size {
		stored := make([]byte, len(part))
		if _, err := p.file.ReadAt(stored, in.Offset); err != nil || !bytes.Equal(part, stored) {
			return nil, nil, errOtherUpload
		}
	} else {
		if _, err := p.file.WriteAt(part, in.Offset); err != nil {
			u.remove(key, p)
			return nil, nil, err
		}
		p.size += int64(len(part))
	}
	if p.size < in.Total {
		if p.expire == nil {
			p.expire = time.AfterFunc(10*time.Minute, func() {
				u.mu.Lock()
				defer u.mu.Unlock()
				if u.active[key] == p {
					u.remove(key, p)
				}
			})
		} else {
			p.expire.Reset(10 * time.Minute)
		}
		return nil, tools.Fields{"nextOffset": p.size}, nil
	}
	defer u.remove(key, p)
	data := make([]byte, p.size)
	if _, err := p.file.ReadAt(data, 0); err != nil {
		return nil, nil, err
	}
	return data, nil, nil
}

var errOtherUpload = failure("idempotency_conflict", "An upload with this idempotencyKey has other data. Use a new key.")

func wrongOffset(next int64) error {
	return &tools.Problem{Code: "invalid_offset", Message: "Continue at nextOffset.", Details: tools.Fields{"nextOffset": next}}
}

func (u *uploads) remove(key string, p *partial) {
	if p.expire != nil {
		p.expire.Stop()
	}
	p.file.Close()
	delete(u.active, key)
}

func (u *uploads) upload(a access, in uploadArgs) (tools.Fields, error) {
	call := &tools.Call{Context: a.ctx, Files: a.files(), Folder: a.folder}
	to, note := tools.Place(call.Files, in.Path), strings.HasSuffix(strings.ToLower(in.Path), ".md")
	// Match device uploads in the editor. Markdown creates a note, and
	// replacing an existing note still requires the explicit editing tools.
	if !tools.Inside(a.folder, to) || to == a.folder || note && in.ID != "" {
		return nil, errPath
	}
	if len(in.Data) > base64.StdEncoding.EncodedLen(partLimit) {
		return nil, failure("chunk_too_large", "Send at most 4 MiB at once.")
	}
	part, err := base64.StdEncoding.Strict().DecodeString(in.Data)
	if err != nil || len(part) > partLimit {
		return nil, failure("invalid_base64", "Use standard Base64 with padding.")
	}
	n := int64(len(part))
	if in.Total == 0 {
		in.Total = n
	}
	if in.Total > u.limit || note && in.Total > vault.MaxNoteBytes {
		return nil, failure("upload_too_large", "The file is too large.")
	}
	if in.Total < 0 || in.Offset < 0 || in.Offset > in.Total-n || (n == 0 && in.Total > 0) {
		return nil, failure("invalid_offset", "The part does not fit into totalBytes.")
	}
	if in.SHA == "" && in.Total == n {
		in.SHA = digest(part)
	}
	errSum := failure("invalid_checksum", "sha256 is not that of the whole file.")
	if !isDigest(in.SHA) || in.Total == n && digest(part) != in.SHA {
		return nil, errSum
	}
	at := tools.Target{State: tools.Absent}
	if in.ID != "" {
		at = tools.Target{Ref: in.ID, State: tools.InPlace}
	}
	args, err := json.Marshal(in.uploadMeta)
	if err != nil {
		return nil, err
	}
	saved := &direct{access: a, change: in.change, call: call, limit: u.limit}
	ch, done, err := saved.begin("upload_asset", args, at)
	if err != nil || done != nil {
		return done, err
	}
	if in.ID == "" {
		if err := tools.Free(call.Files, to, vault.FileKind(to), ""); err != nil {
			return nil, err
		}
		ch.EntityID = digest("asset:" + ch.OpID)[:32]
	} else if ch.Before.Kind != vault.KindAsset || links.Form(ch.Before.Path) != links.Form(in.Path) {
		return nil, errPath
	} else {
		to = ch.Before.Path
	}
	data := part
	if in.Total != n {
		var more tools.Fields
		if data, more, err = u.collect(ch.OpID, in, part); err != nil || more != nil {
			return more, err
		}
		if digest(data) != in.SHA {
			return nil, errSum
		}
	}
	ch.Path = to
	if note {
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return nil, failure("invalid_text", "A note has to be UTF-8 text without NUL characters.")
		}
		ch.Kind, ch.FileKind, ch.Text = vault.OpKindCreate, vault.KindNote, string(data)
	} else {
		ch.Kind, ch.Data = vault.OpKindAsset, data
	}
	return saved.Apply(ch)
}

var errPath = failure("invalid_destination", "Use a path in the folder of this grant. To replace an attachment, give its unchanged path.")

func registerUpload(server *mcp.Server, s *vault.Store, limit int64, attachments string) {
	place := "assets next to the note that shows them, such as Trips/assets/map.png"
	if attachments != "" {
		place = attachments + ", or if you may not write there, into assets next to the note that shows them"
	}
	u := &uploads{limit: limit, active: make(map[string]*partial)}
	register(server, s, own{name: "upload_asset", scopes: []string{scopeWrite},
		description: fmt.Sprintf("Upload a file of up to %d bytes that is not in Folio yet. Put attachments into the folder %s, unless the owner names another place. A new .md becomes a UTF-8 note of up to 4 MiB. Folders that are missing on the way are created. For more than 4 MiB, send parts in order with the same key, totalBytes and sha256, each at nextOffset. The last answer has the ID of the file. Then show it in a note with attach_file.", limit, place)}, u.upload)
}
