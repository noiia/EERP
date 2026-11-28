package pos

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// closurePayload is the signed content of a closure. A fixed struct keeps the
// JSON key order stable, so the HMAC can be recomputed from the stored payload.
type closurePayload struct {
	DeviceID   string `json:"device_id"`
	DeviceCode string `json:"device_code"`
	Kind       string `json:"kind"`
	Period     string `json:"period"`
	TotalTTC   int64  `json:"total_ttc"`
	TotalTax   int64  `json:"total_tax"`
	GrandTotal int64  `json:"grand_total"`
	Tickets    int64  `json:"tickets"`
}

func hmacHex(key, data []byte) string {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return hex.EncodeToString(m.Sum(nil))
}

// RunClosures seals every fully elapsed month and year that has tickets and no
// closure yet. Idempotent: the unique (device_id, kind, period) index makes a
// re-run (or a second process) a no-op.
//
// shortcut: periods in UTC, upgrade to the company timezone if an auditor requires local months.
func RunClosures(ctx context.Context, db *orm.DB, masterKey []byte, now time.Time) error {
	now = now.UTC()
	for _, kind := range []struct{ name, format, start, step string }{
		{"month", "YYYY-MM", "date_trunc('month', issued_at AT TIME ZONE 'UTC')", "1 month"},
		{"year", "YYYY", "date_trunc('year', issued_at AT TIME ZONE 'UTC')", "1 year"},
	} {
		// The period is elapsed once the next one has begun.
		cutoff := time.Date(now.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
		if kind.name == "month" {
			cutoff = time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
		}
		rows, err := db.Query(ctx, fmt.Sprintf(`SELECT t.tenant_id, t.device_id, d.code, to_char(t.pstart, '%s'), sum(t.total_ttc), sum(t.total_tax), count(*),
				(array_agg(t.grand_total ORDER BY t.number DESC))[1]
			FROM (SELECT *, %s AS pstart FROM pos_ticket WHERE issued_at < $1) t JOIN pos_device d ON d.id = t.device_id
			GROUP BY t.tenant_id, t.device_id, d.code, t.pstart
			-- a till may not have synced the period's tickets yet while a session from then is still open
			HAVING NOT EXISTS (SELECT 1 FROM pos_session s WHERE s.device_id = t.device_id AND s.closed_at IS NULL
				AND s.opened_at < (t.pstart + interval '%s') AT TIME ZONE 'UTC')
			ORDER BY 2, 4`, kind.format, kind.start, kind.step), cutoff)
		if err != nil {
			return err
		}
		type row struct {
			tenant, device uuid.UUID
			p              closurePayload
		}
		var todo []row
		for rows.Next() {
			r := row{p: closurePayload{Kind: kind.name}}
			if err := rows.Scan(&r.tenant, &r.device, &r.p.DeviceCode, &r.p.Period, &r.p.TotalTTC, &r.p.TotalTax, &r.p.Tickets, &r.p.GrandTotal); err != nil {
				rows.Close()
				return err
			}
			todo = append(todo, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, r := range todo {
			r.p.DeviceID = r.device.String()
			raw, _ := json.Marshal(r.p)
			if _, err := db.Exec(ctx, `INSERT INTO pos_closure (tenant_id, device_id, kind, period, total_ttc, total_tax, grand_total, tickets, signature, payload)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (device_id, kind, period) DO NOTHING`,
				r.tenant, r.device, kind.name, r.p.Period, r.p.TotalTTC, r.p.TotalTax, r.p.GrandTotal, r.p.Tickets, hmacHex(masterKey, raw), string(raw)); err != nil {
				return err
			}
		}
	}
	return nil
}
