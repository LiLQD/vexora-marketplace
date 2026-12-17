package iamhttp

import (
	"net"
	"sync"
	"time"
)

type window struct {
	start time.Time
	count int
}
type limiter struct {
	mu       sync.Mutex
	clients  map[string]window
	limit    int
	duration time.Duration
}

func newLimiter() *limiter { return newWindowLimiter(5, time.Minute) }

func newWindowLimiter(limit int, duration time.Duration) *limiter {
	return &limiter{clients: make(map[string]window), limit: limit, duration: duration}
}

// Fixed windows: five requests per minute/IP; at most 10,000 tracked IPs.
// Use the peer address only. Forwarded headers are untrusted.
func (l *limiter) allow(remote string, now time.Time) bool {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	return l.allowKey(host, now)
}

func (l *limiter) allowKey(host string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	current, exists := l.clients[host]
	if !exists && len(l.clients) >= 10000 {
		for key, v := range l.clients {
			if now.Sub(v.start) >= l.duration {
				delete(l.clients, key)
			}
		}
		if len(l.clients) >= 10000 {
			return false
		}
	}
	if !exists || now.Sub(current.start) >= l.duration {
		current = window{start: now}
	}
	if current.count >= l.limit {
		return false
	}
	current.count++
	l.clients[host] = current
	return true
}
