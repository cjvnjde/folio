package backup

import (
	"context"
	"log"
	"strconv"
	"strings"
	"time"
)

// Git stores every version of a file as a whole until it is packed, and does
// not do that by itself here: its own maintenance could delete objects or run
// into a checkpoint.
const (
	looseLimit = 1000
	packLimit  = 50 // every fetch can leave one
)

// tidy packs the repository once enough has gathered. It holds back only
// checkpoints and syncs, never an edit, and shutdown ends it at any moment
// without a loss: Git deletes nothing before the new pack is complete.
func (w *Worker) tidy() {
	select {
	case w.serial <- struct{}{}:
	case <-w.stop.Done():
		return
	}
	defer func() { <-w.serial }()
	if time.Now().Before(w.nextPack) {
		return
	}
	ctx, cancel := context.WithTimeout(w.stop, syncLimit)
	defer cancel()
	loose, packs, err := w.repo.count(ctx)
	if err == nil && loose < looseLimit && packs < packLimit {
		return
	}
	if err == nil {
		err = w.repo.pack(ctx)
	}
	if err != nil && w.stop.Err() == nil {
		w.nextPack = time.Now().Add(24 * time.Hour)
		log.Print("could not pack the Git repository of the vault, will retry in a day: ", err)
	}
}

func (g git) count(ctx context.Context) (loose, packs int, err error) {
	out, err := g.run(ctx, nil, "count-objects", "-v")
	if err != nil {
		return 0, 0, err
	}
	for line := range strings.SplitSeq(out, "\n") {
		name, value, _ := strings.Cut(line, ": ")
		switch name {
		case "count":
			loose, err = strconv.Atoi(value)
		case "packs":
			packs, err = strconv.Atoi(value)
		}
		if err != nil {
			return 0, 0, err
		}
	}
	return loose, packs, nil
}

// pack puts loose objects and small packs into one, and leaves large packs
// alone. It keeps what no commit mentions, because that can be the owner's.
func (g git) pack(ctx context.Context) error {
	_, err := g.run(ctx, nil,
		// Stay in the background, and don't load whole videos into memory.
		"-c", "pack.threads=1", "-c", "core.bigFileThreshold=4m",
		"repack", "-d", "-l", "-n", "-q", "--geometric=2")
	return err
}
