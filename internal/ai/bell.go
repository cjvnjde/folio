package ai

import "sync"

// bell tells everybody who watches that something changed. What it is, they have to
// ask for.
type bell struct {
	mu       sync.Mutex
	watchers map[chan struct{}]struct{}
}

// watch gives a channel for the news, until the returned function is called.
func (b *bell) watch() (<-chan struct{}, func()) {
	news := make(chan struct{}, 1)
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.watchers == nil {
		b.watchers = map[chan struct{}]struct{}{}
	}
	b.watchers[news] = struct{}{}
	return news, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.watchers, news)
	}
}

func (b *bell) ring() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for news := range b.watchers {
		select {
		case news <- struct{}{}:
		default:
		}
	}
}
