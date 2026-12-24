package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"core/internal/auth"
	"core/internal/pictures"
	"core/internal/types"

	"github.com/google/uuid"
)

// TestApp_OCRReadsOnlyOwnAttachments: the worker is asked for an attachment's
// own object, and never for another tenant's.
func TestApp_OCRReadsOnlyOwnAttachments(t *testing.T) {
	var asked []string
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ObjectKey string `json:"object_key"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		asked = append(asked, body.ObjectKey)
		_, _ = w.Write([]byte(`{"text":"bonjour","language":"fra","pages":1}`))
	}))
	t.Cleanup(worker.Close)
	c := buildAppWith(t, func(cfg *types.Config) { cfg.NatsURL, cfg.OCRServiceURL = "", worker.URL })
	if !pictures.S3Configured(c.a.cfg) {
		t.Skip("attachment routes need s3_*")
	}

	ctx := context.Background()
	var own uuid.UUID
	if err := c.a.db.DB.QueryRow(ctx, `SELECT tenant_id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL`, auth.DevAdminEmail).Scan(&own); err != nil {
		t.Fatal(err)
	}
	attach := func(tenant uuid.UUID, key string) string {
		var id uuid.UUID
		if err := c.a.db.DB.QueryRow(ctx, `INSERT INTO attachment (tenant_id, table_name, record_id, field, object_key, filename, mime, size)
			VALUES ($1, 'ocr_test', $2, 'doc', $3, 'a.pdf', 'application/pdf', 1) RETURNING id`, tenant, uuid.Must(uuid.NewV7()), key).Scan(&id); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = c.a.db.DB.Exec(ctx, `DELETE FROM attachment WHERE id = $1`, id) })
		return id.String()
	}
	foreign := attach(uuid.New(), "foreign-key")
	if code, body := c.do("POST", "/api/v1/ocr/extract", map[string]string{"attachment_id": foreign}); code != 404 || len(asked) != 0 {
		t.Fatalf("another tenant's attachment: %d %s, worker asked %v; want 404 and no call", code, body, asked)
	}
	if code, body := c.do("POST", "/api/v1/ocr/extract", map[string]string{"object_key": "foreign-key"}); code != 400 || len(asked) != 0 {
		t.Fatalf("raw object key: %d %s, worker asked %v; want 400 and no call", code, body, asked)
	}
	mine := attach(own, "own-key")
	if code, body := c.do("POST", "/api/v1/ocr/extract", map[string]string{"attachment_id": mine}); code != 200 || len(asked) != 1 || asked[0] != "own-key" {
		t.Fatalf("own attachment: %d %s, worker asked %v; want 200 for own-key", code, body, asked)
	}
}
