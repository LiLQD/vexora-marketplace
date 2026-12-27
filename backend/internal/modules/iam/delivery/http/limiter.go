package iamhttp

import (
	"container/list"
	"net"
	"sync"
	"time"
)

const maxTrackedKeys = 10000

type window struct {
	key   string
	start time.Time
	count int
}
type limiter struct {
	mu       sync.Mutex
	clients  map[string]*list.Element
	order    *list.List // *window values, oldest window start first
	limit    int
	duration time.Duration
}

func newLimiter() *limiter { return newWindowLimiter(5, time.Minute) }

func newWindowLimiter(limit int, duration time.Duration) *limiter {
	return &limiter{clients: make(map[string]*list.Element), order: list.New(), limit: limit, duration: duration}
}

// Fixed windows: five requests per minute/IP; at most maxTrackedKeys tracked IPs.
// Use the peer address only. Forwarded headers are untrusted.
func (l *limiter) allow(remote string, now time.Time) bool {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	return l.allowKey(host, now)
}

// At capacity, evict the oldest window rather than reject new keys: otherwise
// anyone able to fill the table could lock out every untracked client.
func (l *limiter) allowKey(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if element, ok := l.clients[key]; ok {
		current := element.Value.(*window)
		if now.Sub(current.start) >= l.duration {
			current.start, current.count = now, 0
			l.order.MoveToBack(element)
		}
		if current.count >= l.limit {
			return false
		}
		current.count++
		return true
	}
	if len(l.clients) >= maxTrackedKeys {
		oldest := l.order.Front()
		delete(l.clients, oldest.Value.(*window).key)
		l.order.Remove(oldest)
	}
	l.clients[key] = l.order.PushBack(&window{key: key, start: now, count: 1})
	return true
}
