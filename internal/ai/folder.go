package ai

import (
	"cmp"
	"path"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/vault"
)

const (
	// How many entries of a folder go into folderEntries before the model uses list.
	folderIndexMax   = 80
	folderIndexBytes = 8 << 10
	folderDescBytes  = 200
)

// folderEntry is one item inside the folder that a folder chat belongs to.
type folderEntry struct {
	Path        string `json:"path"`
	Kind        string `json:"kind,omitempty"`
	Description string `json:"description,omitempty"`
}

// sentFolder is the base folder and its index as sent in a user message.
type sentFolder struct {
	Folder             string        `json:"folder,omitempty"`
	AboutFolder        string        `json:"aboutFolder,omitempty"`
	FolderEntries      []folderEntry `json:"folderEntries,omitempty"`
	FolderMore         int           `json:"folderEntriesMore,omitzero"`
	AboutFolderEntries string        `json:"aboutFolderEntries,omitempty"`
}

type folderState struct {
	known   bool
	entries []folderEntry
	more    int
}

// Kept beside the folder data so non-folder chats pay nothing in the fixed instructions.
const (
	aboutFolder      = `folder is the folder of the vault that this chat belongs to. Its projects hold here, and folderEntries lists what is inside it. Without another place, new notes, folders and files belong in folder, and "here" or "this folder" means it unless document or open is set. You can still read and search the whole vault. When folderEntries is omitted in a later message, it is unchanged.`
	newFolderEntries = "They replace folderEntries of earlier messages."
	emptyFolder      = "The folder has no files or subfolders now."
)

// showFolder collects a compact, sorted index of the chat's base folder.
func (w *work) showFolder() {
	if !w.onFolder() {
		return
	}
	prefix := w.folder.Path + "/"
	tree, _ := w.staged.Tree()
	// Subfolder project notes supply the folder's description, as in the file tree.
	subProjects := map[string]vault.Entry{}
	var inside []vault.Entry
	for _, e := range tree {
		if e.Deleted || !strings.HasPrefix(e.Path, prefix) {
			continue
		}
		if e.Path == "assets/page-icons" || strings.HasPrefix(e.Path, "assets/page-icons/") {
			continue
		}
		if e.Kind == vault.KindNote && templates.IsProject(e.Path) {
			dir := path.Dir(e.Path)
			if dir == w.folder.Path {
				continue // Already sent in projects.
			}
			subProjects[dir] = e
		}
		inside = append(inside, e)
	}
	slices.SortFunc(inside, func(a, b vault.Entry) int { return cmp.Compare(a.Path, b.Path) })

	var entries []folderEntry
	used := 0
	for _, e := range inside {
		if len(entries) >= folderIndexMax {
			break
		}
		item := folderEntry{Path: e.Path}
		switch e.Kind {
		case vault.KindNote:
			item.Description = w.descriptionOf(e)
		case vault.KindFolder:
			item.Kind = string(vault.KindFolder)
			if p, ok := subProjects[e.Path]; ok {
				item.Description = w.descriptionOf(p)
			}
		default:
			item.Kind = string(vault.KindAsset)
		}
		size := len(item.Path) + len(item.Kind) + len(item.Description) + 32
		if len(entries) > 0 && used+size > folderIndexBytes {
			break
		}
		used += size
		entries = append(entries, item)
	}
	more := len(inside) - len(entries)
	w.folderIndex = folderState{known: true, entries: entries, more: more}
	w.in.sentFolder = sentFolder{
		Folder:        w.folder.Path,
		AboutFolder:   aboutFolder,
		FolderEntries: entries,
		FolderMore:    more,
	}
}

func (w *work) descriptionOf(e vault.Entry) string {
	if e.Kind != vault.KindNote || e.Deleted || e.Size > vault.MaxNoteBytes || w.readable(e.ID) != nil {
		return ""
	}
	doc, err := w.staged.Read(e.ID)
	if err != nil {
		return ""
	}
	desc := oneLine(templates.Description(doc.Text))
	if len(desc) > folderDescBytes {
		desc = offset.Left(desc, folderDescBytes-len("…")) + "…"
	}
	return desc
}

// sendFolder leaves out folder metadata and entries that the model already has from
// earlier messages, and sends updates only when the folder's contents change.
func (w *work) sendFolder(before folderState) {
	if !w.onFolder() {
		return
	}
	w.in.sentFolder = sentFolder{Folder: w.folder.Path}
	if !before.known {
		w.in.AboutFolder = aboutFolder
		w.in.FolderEntries = w.folderIndex.entries
		w.in.FolderMore = w.folderIndex.more
		return
	}
	if slices.Equal(before.entries, w.folderIndex.entries) && before.more == w.folderIndex.more {
		return
	}
	w.in.FolderEntries = w.folderIndex.entries
	w.in.FolderMore = w.folderIndex.more
	if len(w.folderIndex.entries) == 0 {
		w.in.AboutFolderEntries = emptyFolder
	} else {
		w.in.AboutFolderEntries = newFolderEntries
	}
}
