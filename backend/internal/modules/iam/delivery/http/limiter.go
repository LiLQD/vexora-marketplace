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
	mu      sync.Mutex
	clients map[string]window
}

func newLimiter() *limiter { return &limiter{clients: make(map[string]window)} }

// Fixed windows: five requests per minute/IP; at most 10,000 tracked IPs.
// Use the peer address only. Forwarded headers are untrusted.
func (l *limiter) allow(remote string, now time.Time) bool {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	current, exists := l.clients[host]
	if !exists && len(l.clients) >= 10000 {
		for key, v := range l.clients {
			if now.Sub(v.start) >= time.Minute {
				delete(l.clients, key)
			}
		}
		if len(l.clients) >= 10000 {
			return false
		}
	}
	if !exists || now.Sub(current.start) >= time.Minute {
		current = window{start: now}
	}
	if current.count >= 5 {
		return false
	}
	current.count++
	l.clients[host] = current
	return true
}
