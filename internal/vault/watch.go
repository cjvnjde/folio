package vault

import (
	"log"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"
)

// watch takes over changes of the files soon after they happen. The scan of
// everything now and then finds what the operating system didn't report.
func (s *Store) watch() {
	defer close(s.done)
	ticker := time.NewTicker(45 * time.Second)
	defer ticker.Stop()
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	var events <-chan fsnotify.Event
	var failures <-chan error
	if s.watcher != nil {
		events = s.watcher.Events
		failures = s.watcher.Errors
	}
	for {
		full := false
		select {
		case <-s.stop:
			return
		case e, ok := <-events:
			if !ok {
				events = nil
				continue
			}
			p := strings.TrimPrefix(e.Name, s.root.Name()+"/")
			if ValidPath(p) {
				timer.Reset(160 * time.Millisecond)
			}
			continue
		case _, ok := <-failures:
			if !ok {
				failures = nil
				continue
			}
			full = true
		case <-ticker.C:
			full = true
		case <-timer.C:
		}
		s.mu.Lock()
		err := s.finish()
		if err == nil {
			err = s.reconcile(full)
		}
		s.mu.Unlock()
		if err != nil {
			log.Printf("the vault could not take over changes of the files, will retry: %v", err)
		}
	}
}
