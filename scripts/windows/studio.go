package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"sync"
	"time"
	"unicode/utf8"
)

// Local, receive-only bridge. Never open a port until the user requests it.
// Each tab holds a short-lived lease and an opaque token, never a URL parameter.
type studioSample struct {
	Ts   int64  `json:"ts"`
	Line string `json:"line"`
}
type studioLease struct {
	token   string
	renewed time.Time
	conn    *net.UDPConn
	rows    []studioSample
	drops   int
}

var stream struct {
	sync.Mutex
	active *studioLease
}

func (s *studioLease) read() {
	buf := make([]byte, 4097)
	defer s.conn.Close()
	for {
		s.conn.SetReadDeadline(time.Now().Add(time.Second))
		n, _, err := s.conn.ReadFromUDP(buf)
		now := time.Now()
		stream.Lock()
		if stream.active != s {
			stream.Unlock()
			return
		}
		timeout, ok := err.(net.Error)
		if now.Sub(s.renewed) > 10*time.Second || (err != nil && (!ok || !timeout.Timeout())) {
			stream.active = nil
			stream.Unlock()
			return
		}
		if err == nil {
			if n == 0 || n > 4096 || !utf8.Valid(buf[:n]) || len(s.rows) >= 4096 {
				s.drops++
			} else {
				s.rows = append(s.rows, studioSample{now.UnixMilli(), string(buf[:n])})
			}
		}
		stream.Unlock()
	}
}

func studioAPI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != "POST" || r.Header.Get("Origin")+"/" != appURL || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("X-Vekiro") != "capture" {
		w.WriteHeader(403)
		return
	}
	var cmd struct {
		Action string
		Token  string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 512)).Decode(&cmd) != nil {
		w.WriteHeader(400)
		return
	}
	stream.Lock()
	s := stream.active
	if cmd.Action == "open" {
		if s != nil {
			stream.Unlock()
			w.WriteHeader(409)
			return
		}
		c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 9751})
		if err != nil {
			stream.Unlock()
			w.WriteHeader(409)
			return
		}
		var token [24]byte
		rand.Read(token[:])
		s = &studioLease{token: hex.EncodeToString(token[:]), renewed: time.Now(), conn: c}
		stream.active = s
		go s.read()
	} else {
		if s == nil || cmd.Token != s.token {
			stream.Unlock()
			w.WriteHeader(410)
			return
		}
		switch cmd.Action {
		case "read":
			s.renewed = time.Now()
		case "close":
			stream.active = nil
			s.conn.Close()
		default:
			stream.Unlock()
			w.WriteHeader(400)
			return
		}
	}
	rows, drops := s.rows, s.drops
	s.rows = nil
	s.drops = 0
	stream.Unlock()
	if rows == nil {
		rows = []studioSample{}
	}
	json.NewEncoder(w).Encode(map[string]any{"token": s.token, "rows": rows, "drops": drops})
}
