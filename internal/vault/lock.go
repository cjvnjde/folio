package vault

import (
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

// A restarted container begins before the old one has finished its last work.
const lockWait = 10 * time.Second

// lockVolume makes this process the only writer of the volume until the file
// is closed. The system also releases the lock when the process dies.
func lockVolume(data *os.Root, wait time.Duration) (*os.File, error) {
	f, err := data.OpenFile("state/lock", os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return nil, err
	}
	for deadline := time.Now().Add(wait); ; time.Sleep(50 * time.Millisecond) {
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			// Some network file systems have no locks. The owner has to keep to
			// one writer there.
			return f, nil
		}
		if time.Now().After(deadline) {
			return nil, errors.Join(fmt.Errorf("another Folio process uses %s: stop it first, only one can write to a vault", data.Name()), f.Close())
		}
	}
}
