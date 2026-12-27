// Package bell tells everybody who watches that something changed. What it is, they have to
// ask for.
package bell

import "sync"

// Bell is ready to use as it is.
type Bell struct {
	mu       sync.Mutex
	watchers map[chan struct{}]struct{}
}

// Watch gives a channel for the news, until the returned function is called.
func (b *Bell) Watch() (<-chan struct{}, func()) {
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

// Ring never waits for those who watch. Several rings can reach them as one.
func (b *Bell) Ring() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for news := range b.watchers {
		select {
		case news <- struct{}{}:
		default:
		}
	}
}
