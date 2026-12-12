package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCloudflarePurger_sendsBatchesOfThirtyWithTheToken(t *testing.T) {
	var batches [][]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/zones/zone123/purge_cache" || r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("got %s with auth %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		var body struct{ Files []string }
		json.NewDecoder(r.Body).Decode(&body)
		batches = append(batches, body.Files)
		fmt.Fprint(w, `{"success":true}`)
	}))
	defer srv.Close()

	p := NewCloudflarePurger("zone123", "tok")
	p.baseURL = srv.URL
	urls := make([]string, 65)
	for i := range urls {
		urls[i] = fmt.Sprintf("https://photos.example/%d.jpg", i)
	}

	if err := p.Purge(context.Background(), urls); err != nil {
		t.Fatalf("Purge: %v", err)
	}
	if len(batches) != 3 || len(batches[0]) != 30 || len(batches[2]) != 5 {
		t.Errorf("batch sizes = %d batches, want 30 + 30 + 5", len(batches))
	}
}

func TestCloudflarePurger_reportsAFailedResponse(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"success":false}`)
	}))
	defer srv.Close()

	p := NewCloudflarePurger("zone123", "bad")
	p.baseURL = srv.URL
	if err := p.Purge(context.Background(), []string{"https://photos.example/1.jpg"}); err == nil {
		t.Error("a 403 from Cloudflare was reported as success")
	}
}
