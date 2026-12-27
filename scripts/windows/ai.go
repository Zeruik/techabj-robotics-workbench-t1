package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"time"
)

type apiRequest struct {
	Endpoint string
	Key      string
	Auth     string
	Payload  json.RawMessage
}

func assistant(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method == "GET" && r.URL.Path == "/api/system" {
		json.NewEncoder(w).Encode(map[string]string{"os": "Windows", "arch": runtime.GOARCH, "version": version})
		return
	}
	if r.Method != "POST" || r.URL.Path != "/api/ask" || r.Header.Get("Origin")+"/" != appURL || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("X-T1") != "ask" {
		w.WriteHeader(403)
		return
	}
	var a apiRequest
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 512<<10))
	if err != nil || json.Unmarshal(raw, &a) != nil || len(a.Payload) == 0 || a.Payload[0] != '{' || len(a.Key) > 4096 {
		w.WriteHeader(400)
		return
	}
	u, err := url.Parse(a.Endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || !(u.Scheme == "https" || (u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"))) {
		w.WriteHeader(400)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", u.String(), bytes.NewReader(a.Payload))
	if err != nil {
		w.WriteHeader(400)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if a.Auth == "anthropic" {
		req.Header.Set("anthropic-version", "2023-06-01")
		req.Header.Set("x-api-key", a.Key)
	} else if a.Auth == "bearer" {
		if a.Key != "" {
			req.Header.Set("Authorization", "Bearer "+a.Key)
		}
	} else {
		w.WriteHeader(400)
		return
	}
	client := http.Client{Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		if res.StatusCode >= 400 {
			w.WriteHeader(res.StatusCode)
		} else {
			w.WriteHeader(502)
		}
		return
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, (2<<20)+1))
	if err != nil || len(data) > 2<<20 || !json.Valid(data) {
		w.WriteHeader(502)
		return
	}
	w.Write(data)
}
