package bridge

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const partLimit = 4 << 20

type uploadMeta struct {
	change
	ID string `json:"id,omitempty" jsonschema:"Only for replacing an attachment. Supply its current expectedRevision and unchanged path."`
	pathArgs
	Total int64  `json:"totalBytes,omitempty" jsonschema:"Full decoded byte count, required for a chunked upload"`
	SHA   string `json:"sha256,omitempty" jsonschema:"Lowercase SHA-256 of the entire file, required for chunks"`
}
type uploadArgs struct {
	uploadMeta
	Offset int64  `json:"offset,omitempty" jsonschema:"Byte offset for this chunk, starting at zero"`
	Data   string `json:"dataBase64" jsonschema:"Standard base64 of at most 4 MiB of raw file bytes"`
}

func checksum(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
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
func (u *uploads) collect(key string, in uploadArgs, part []byte) ([]byte, result) {
	u.mu.Lock()
	defer u.mu.Unlock()
	p := u.active[key]
	if p == nil {
		if in.Offset != 0 {
			return nil, result{"code": "invalid_offset", "nextOffset": 0}
		}
		if len(u.active) >= 4 {
			return nil, failure("upload_busy")
		}
		f, err := os.CreateTemp("", "folio-mcp-*")
		if err != nil {
			return nil, failure("upload_failed")
		}
		if err = os.Remove(f.Name()); err != nil {
			f.Close()
			os.Remove(f.Name())
			return nil, failure("upload_failed")
		}
		p = &partial{meta: in.uploadMeta, file: f}
		u.active[key] = p
	} else if p.meta != in.uploadMeta {
		return nil, failure("idempotency_conflict")
	}
	if in.Offset > p.size {
		return nil, result{"code": "invalid_offset", "nextOffset": p.size}
	}
	if in.Offset < p.size {
		stored := make([]byte, len(part))
		if _, err := p.file.ReadAt(stored, in.Offset); err != nil || !bytes.Equal(part, stored) {
			return nil, failure("idempotency_conflict")
		}
	} else {
		if _, err := p.file.WriteAt(part, in.Offset); err != nil {
			u.remove(key, p)
			return nil, failure("upload_failed")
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
		return nil, result{"nextOffset": p.size}
	}
	defer u.remove(key, p)
	data := make([]byte, p.size)
	if _, err := p.file.ReadAt(data, 0); err != nil {
		return nil, failure("upload_failed")
	}
	return data, nil
}

func (u *uploads) remove(key string, p *partial) {
	if p.expire != nil {
		p.expire.Stop()
	}
	p.file.Close()
	delete(u.active, key)
}

func (u *uploads) upload(a access, in uploadArgs) result {
	note := strings.HasSuffix(strings.ToLower(in.Path), ".md")
	// Match device uploads in the editor. Markdown creates a note, and
	// replacing an existing note still requires the explicit editing tools.
	if !inside(a.folder, in.Path) || in.Path == a.folder || note && in.ID != "" {
		return failure("invalid_destination")
	}
	if len(in.Data) > base64.StdEncoding.EncodedLen(partLimit) {
		return failure("chunk_too_large")
	}
	part, err := base64.StdEncoding.Strict().DecodeString(in.Data)
	if err != nil || len(part) > partLimit {
		return failure("invalid_base64")
	}
	n := int64(len(part))
	if in.Total == 0 {
		in.Total = n
	}
	if in.Total > u.limit || note && in.Total > 4<<20 {
		return failure("upload_too_large")
	}
	if in.Total < 0 || in.Offset < 0 || in.Offset > in.Total-n || (n == 0 && in.Total > 0) {
		return failure("invalid_offset")
	}
	if in.SHA == "" && in.Total == n {
		in.SHA = checksum(part)
	}
	if b, err := hex.DecodeString(in.SHA); err != nil || len(b) != sha256.Size || in.SHA != strings.ToLower(in.SHA) {
		return failure("invalid_checksum")
	}
	if in.Total == n && checksum(part) != in.SHA {
		return failure("invalid_checksum")
	}
	op, doc, out := a.prepare(in.change, "upload_asset", in.ID, in.uploadMeta)
	if out != nil {
		return out
	}
	if in.ID == "" {
		op.EntityID = digest("asset:" + op.OpID)[:32]
	} else if doc.Kind != vault.KindAsset || doc.Path != in.Path {
		return failure("invalid_destination")
	}
	data := part
	if in.Total != n {
		data, out = u.collect(op.OpID, in, part)
		if out != nil {
			return out
		}
		if checksum(data) != in.SHA {
			return failure("invalid_checksum")
		}
	}
	op.Path = in.Path
	if note {
		op.Kind, op.FileKind, op.Text = vault.OpKindCreate, vault.KindNote, string(data)
	} else {
		op.Kind, op.Data = vault.OpKindAsset, data
	}
	return a.commit(op)
}

type copyArgs struct {
	folderArgs
	SourceID       string `json:"sourceId"`
	SourceRevision int64  `json:"sourceRevision"`
}

func (u *uploads) duplicate(a access, in copyArgs) result {
	if !slices.Contains(a.info.Scopes, "read") {
		return result{"code": "insufficient_scope", "requiredScope": "read"}
	}
	if !inside(a.folder, in.Path) || in.Path == a.folder {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "duplicate_file", "", in, func(op *vault.Operation, _ vault.Document) string {
		file, ok := a.entry(in.SourceID)
		if !ok || file.Deleted || file.Kind == vault.KindFolder {
			return "not_found"
		}
		if file.Revision != in.SourceRevision {
			return "stale_revision"
		}
		op.EntityID = digest("copy:" + op.OpID)[:32]
		op.Path, op.RequiredEntry = in.Path, &file
		if file.Kind == vault.KindNote {
			doc, ok := a.note(file.ID)
			if !ok || doc.Entry != file {
				return "stale_revision"
			}
			op.Kind, op.Text = vault.OpKindCreate, doc.Text
		} else {
			if file.Size > u.limit {
				return "upload_too_large"
			}
			f, current, err := a.store.Asset(file.ID)
			if err != nil {
				return "not_found"
			}
			defer f.Close()
			if file != current {
				return "stale_revision"
			}
			op.Kind = vault.OpKindAsset
			op.Data = make([]byte, file.Size)
			if _, err = io.ReadFull(f, op.Data); err != nil {
				return "read_failed"
			}
		}
		return ""
	})
}

func registerUploads(server *mcp.Server, s *vault.Store, limit int64) {
	u := &uploads{limit: limit, active: make(map[string]*partial)}
	register(server, s, "write", "upload_asset", fmt.Sprintf("Upload a file to an existing folder (max %d bytes). A new .md becomes a UTF-8 note up to 4 MiB. Use expectedRevision 0 for new files. For more than 4 MiB send ordered chunks with the same key, totalBytes and sha256, using nextOffset. The final response has the file ID.", limit), u.upload)
	register(server, s, "write", "duplicate_file", "Copy a live note or attachment to a new path. Requires read and write. Set expectedRevision to 0.", u.duplicate)
}
