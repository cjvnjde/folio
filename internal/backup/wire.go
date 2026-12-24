package backup

// Commit is one checkpoint in the vault's Git history.
type Commit struct {
	Hash    string `json:"hash"`
	At      string `json:"at"`
	Subject string `json:"subject"`
}

// Status is what the owner needs to know about Git checkpoints and the
// remote: what is saved, what is waiting, and what went wrong.
type Status struct {
	Mode   Mode   `json:"mode"`
	Branch string `json:"branch"`
	// Remote is the address that a push goes to, once it is known to be valid.
	Remote         string `json:"remote"`
	RemoteBranch   string `json:"remoteBranch"`
	Busy           bool   `json:"busy"`
	Pending        bool   `json:"pending"`
	LastCheckpoint string `json:"lastCheckpoint"`
	Head           string `json:"head"`
	LastSuccess    string `json:"lastSuccess"`
	// Error stays until a sync works again. ErrorSince is when the first one failed.
	Error        string   `json:"error"`
	ErrorSince   string   `json:"errorSince"`
	NeedsConfirm bool     `json:"needsConfirm"`
	Preview      []string `json:"preview"`
	// LeftOut is what the last checkpoint doesn't have because of its name or a Git
	// ignore rule. A folder ends in a slash and stands for all that is in it.
	LeftOut []string `json:"leftOut"`
	Commits []Commit `json:"commits"`
}

// Mode says what a sync does with the remote.
type Mode string

const (
	// ModeLocal keeps checkpoints in the vault's own repository.
	ModeLocal Mode = "local"
	// ModeBackup pushes them, and stops when the remote has other changes.
	ModeBackup Mode = "backup"
	// ModeTwoWay brings changes of the remote into the vault before it pushes.
	ModeTwoWay Mode = "two-way"
)
