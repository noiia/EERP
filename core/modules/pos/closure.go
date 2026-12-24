package pos

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"core/internal/common"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"go.uber.org/zap"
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

// HeldPeriod is an elapsed period not sealed because a session opened in it is still open.
type HeldPeriod struct {
	TenantID, DeviceID uuid.UUID
	DeviceCode, Period string
	SessionID          uuid.UUID
}

// LateGrace is how long after a period ends its closure waits, so tickets a
// till sold offline in it can still arrive. One arriving later is stored flagged late.
const LateGrace = 7 * 24 * time.Hour

// RunClosures seals every month and year that ended at least LateGrace ago and
// has tickets and no closure yet. Idempotent: the unique (device_id, kind, period) index makes a
// re-run (or a second process) a no-op. Periods held back by an open session
// are logged and returned, so the caller can notify.
//
// shortcut: periods in UTC, upgrade to the company timezone if an auditor requires local months.
func RunClosures(ctx context.Context, db *orm.DB, masterKey []byte, now time.Time) ([]HeldPeriod, error) {
	var held []HeldPeriod
	now = now.UTC()
	for _, kind := range []struct{ name, format, start, step string }{
		{"month", "YYYY-MM", "date_trunc('month', issued_at AT TIME ZONE 'UTC')", "1 month"},
		{"year", "YYYY", "date_trunc('year', issued_at AT TIME ZONE 'UTC')", "1 year"},
	} {
		// A period is sealed once the one holding now - LateGrace has begun after it.
		at := now.Add(-LateGrace)
		cutoff := time.Date(at.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
		if kind.name == "month" {
			cutoff = time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, time.UTC)
		}
		rows, err := db.Query(ctx, fmt.Sprintf(`SELECT t.tenant_id, t.device_id, d.code, to_char(t.pstart, '%s'), sum(t.total_ttc), sum(t.total_tax), count(*),
				(array_agg(t.grand_total ORDER BY t.number DESC))[1],
				-- a till may not have synced the period's tickets yet while a session from then is still open
				(SELECT s.id FROM pos_session s WHERE s.device_id = t.device_id AND s.closed_at IS NULL AND s.deleted_at IS NULL
					AND s.opened_at < (t.pstart + interval '%s') AT TIME ZONE 'UTC' ORDER BY s.opened_at LIMIT 1)
			FROM (SELECT *, %s AS pstart FROM pos_ticket WHERE issued_at < $1) t JOIN pos_device d ON d.id = t.device_id
			GROUP BY t.tenant_id, t.device_id, d.code, t.pstart
			ORDER BY 2, 4`, kind.format, kind.step, kind.start), cutoff)
		if err != nil {
			return nil, err
		}
		type row struct {
			tenant, device uuid.UUID
			p              closurePayload
			blocker        *uuid.UUID
		}
		var todo []row
		for rows.Next() {
			r := row{p: closurePayload{Kind: kind.name}}
			if err := rows.Scan(&r.tenant, &r.device, &r.p.DeviceCode, &r.p.Period, &r.p.TotalTTC, &r.p.TotalTax, &r.p.Tickets, &r.p.GrandTotal, &r.blocker); err != nil {
				rows.Close()
				return nil, err
			}
			if r.blocker != nil {
				h := HeldPeriod{r.tenant, r.device, r.p.DeviceCode, r.p.Kind + " " + r.p.Period, *r.blocker}
				held = append(held, h)
				if l := common.Logger; l != nil {
					l.Warn("pos: closure held by an open session", zap.String("tenant", h.TenantID.String()), zap.String("device", h.DeviceCode), zap.String("period", h.Period), zap.String("session", h.SessionID.String()))
				}
				continue
			}
			todo = append(todo, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		for _, r := range todo {
			r.p.DeviceID = r.device.String()
			raw, _ := json.Marshal(r.p)
			if _, err := orm.MustRepo[Closure](db).Upsert(ctx, Closure{BaseModel: model.BaseModel{TenantID: r.tenant}, DeviceID: r.device,
				Kind: kind.name, Period: r.p.Period, TotalTTC: r.p.TotalTTC, TotalTax: r.p.TotalTax, GrandTotal: r.p.GrandTotal,
				Tickets: r.p.Tickets, Signature: hmacHex(masterKey, raw), Payload: string(raw)},
				[]string{"device_id", "kind", "period"}, ""); err != nil {
				return nil, err
			}
		}
	}
	return held, nil
}
