package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// purgeBatchSize is how many URLs Cloudflare accepts in one purge-by-URL call
// on the plans this site can use.
const purgeBatchSize = 30

// CloudflarePurger clears removed photos from Cloudflare's cache, so a photo an
// admin takes down stops being served by the CDN at once instead of when its
// cache entry expires. It only matters once gallery photos are served from
// photos.vgomne.org behind Cloudflare (gallery plan, Layer 3). Wired only when
// CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN are both set.
type CloudflarePurger struct {
	zoneID  string
	token   string
	baseURL string // overridable in tests
	client  *http.Client
}

// NewCloudflarePurger builds a purger for one zone. The token needs only the
// "Zone - Cache Purge" permission.
func NewCloudflarePurger(zoneID, token string) *CloudflarePurger {
	return &CloudflarePurger{
		zoneID:  zoneID,
		token:   token,
		baseURL: "https://api.cloudflare.com/client/v4",
		client:  &http.Client{Timeout: 15 * time.Second},
	}
}

// Purge clears the given URLs from the cache in batches, returning the first
// failure.
func (p *CloudflarePurger) Purge(ctx context.Context, urls []string) error {
	for start := 0; start < len(urls); start += purgeBatchSize {
		end := min(start+purgeBatchSize, len(urls))
		body, err := json.Marshal(map[string][]string{"files": urls[start:end]})
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost,
			fmt.Sprintf("%s/zones/%s/purge_cache", p.baseURL, p.zoneID), bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+p.token)
		req.Header.Set("Content-Type", "application/json")
		resp, err := p.client.Do(req)
		if err != nil {
			return fmt.Errorf("cloudflare purge: %w", err)
		}
		var result struct {
			Success bool `json:"success"`
		}
		decodeErr := json.NewDecoder(resp.Body).Decode(&result)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK || decodeErr != nil || !result.Success {
			return fmt.Errorf("cloudflare purge: status %d", resp.StatusCode)
		}
	}
	return nil
}
