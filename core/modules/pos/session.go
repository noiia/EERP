package pos

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type rateTotal struct {
	RateBP int64 `json:"rate_bp"`
	TTC    int64 `json:"ttc"`
	Tax    int64 `json:"tax"`
}

type methodTotal struct {
	Method string `json:"method"`
	Amount int64  `json:"amount"`
}

// ZReport is the session's closing report, computed server-side from its tickets.
type ZReport struct {
	SessionID    uuid.UUID     `json:"session_id"`
	DeviceCode   string        `json:"device_code"`
	OpenedAt     string        `json:"opened_at"`
	ClosedAt     string        `json:"closed_at"`
	Tickets      int64         `json:"tickets"`
	TotalTTC     int64         `json:"total_ttc"`
	ByRate       []rateTotal   `json:"by_rate"`
	ByMethod     []methodTotal `json:"by_method"`
	Cancels      int64         `json:"cancels"`
	ExpectedCash int64         `json:"expected_cash"`
	ClosingCount *int64        `json:"closing_count"` // null: closed by an administrator without a count
	Difference   *int64        `json:"difference"`
	GrandTotal   int64         `json:"grand_total"`
}

func conflict(c *echo.Context, code, msg string) error {
	return c.JSON(http.StatusConflict, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

// closeConflicts are closeSession's refusals, by code.
var closeConflicts = map[string]string{
	"ALREADY_CLOSED": "The session is already closed.",
	"NOT_SYNCED":     "The device has tickets the server doesn't have yet.",
}

// CloseSession seals a session from its till: it needs the device fully synced,
// computes the Z report and stores it. The device's own session_close event carries it on the chain.
func (h *Handler) CloseSession(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		LastNumber   int64 `json:"last_number"`
		ClosingCount int64 `json:"closing_count"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	rep, refused, err := h.closeSession(c, id, &req.LastNumber, &req.ClosingCount)
	if err != nil || refused != "" {
		return closeError(c, refused, err)
	}
	return c.JSON(http.StatusOK, rep)
}

// AdminCloseSession closes a session its till can no longer close (a lost or
// reset device): last_number is the device's server head, and a null
// closing_count records no cash difference. It answers {record, report}.
func (h *Handler) AdminCloseSession(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		ClosingCount *int64 `json:"closing_count"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	rep, refused, err := h.closeSession(c, id, nil, req.ClosingCount)
	if err != nil || refused != "" {
		return closeError(c, refused, err)
	}
	var rec map[string]any
	var raw []byte
	if err := h.db.QueryRow(c.Request().Context(), `SELECT row_to_json(s)::text FROM pos_session s WHERE id=$1 AND tenant_id=$2`, id, tenantOf(c)).Scan(&raw); err != nil {
		return err
	}
	if err := json.Unmarshal(raw, &rec); err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{"record": rec, "report": rep})
}

// MountAdmin registers the ERP's administrator close on the generic surface's
// path, so its permission derives as pos_session:pos_session:write.
func (h *Handler) MountAdmin(e *echo.Echo, mw ...echo.MiddlewareFunc) {
	e.POST("/api/v1/pos_session/:id/close", h.AdminCloseSession, mw...)
}

// closeSession computes and stores session id's Z report. lastNumber nil takes
// the device's server head instead of requiring the till to be synced up to it.
func closeError(c *echo.Context, refused string, err error) error {
	if err != nil {
		return err
	}
	return conflict(c, refused, closeConflicts[refused])
}

func (h *Handler) closeSession(c *echo.Context, id uuid.UUID, lastNumber, closingCount *int64) (ZReport, string, error) {
	if closingCount != nil && (!safe(*closingCount) || *closingCount < 0) {
		return ZReport{}, "", echo.NewHTTPError(http.StatusUnprocessableEntity, "closing_count is out of range")
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	var rep ZReport
	var notSynced, closed bool
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		var opened time.Time
		var closedAt *time.Time
		var float, devLast, change int64
		var device uuid.UUID
		// Lock order = sync's (device, then session), so a sync can't commit tickets after the checks below.
		if err := tx.QueryRow(ctx, `SELECT device_id FROM pos_session WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, id, tenant).Scan(&device); err != nil {
			if errors.Is(err, orm.ErrNotFound) {
				return errNotFound
			}
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT code, last_number, grand_total FROM pos_device WHERE id=$1 FOR UPDATE`, device).
			Scan(&rep.DeviceCode, &devLast, &rep.GrandTotal); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT opened_at, closed_at, opening_float FROM pos_session WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE`, id, tenant).
			Scan(&opened, &closedAt, &float); err != nil {
			return err
		}
		if closedAt != nil {
			closed = true
			return nil
		}
		if lastNumber == nil {
			lastNumber = &devLast
		} else if *lastNumber != devLast {
			notSynced = true
			return nil
		}
		now := time.Now().UTC()
		rep.SessionID, rep.OpenedAt, rep.ClosedAt = id, opened.UTC().Format(time.RFC3339), now.Format(time.RFC3339)
		if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(sum(total_ttc),0), count(*) FILTER (WHERE kind='cancel'), coalesce(sum("change"),0)
			FROM pos_ticket WHERE session_id=$1`, id).Scan(&rep.Tickets, &rep.TotalTTC, &rep.Cancels, &change); err != nil {
			return err
		}
		rep.ByRate, rep.ByMethod = []rateTotal{}, []methodTotal{}
		rows, err := tx.Query(ctx, `SELECT l.rate_bp, sum(l.total_ttc), sum(l.tax) FROM pos_ticket_line l JOIN pos_ticket t ON t.id=l.ticket_id
			WHERE t.session_id=$1 GROUP BY l.rate_bp ORDER BY l.rate_bp`, id)
		if err != nil {
			return err
		}
		for rows.Next() {
			var r rateTotal
			if err := rows.Scan(&r.RateBP, &r.TTC, &r.Tax); err != nil {
				rows.Close()
				return err
			}
			rep.ByRate = append(rep.ByRate, r)
		}
		rows.Close()
		if rows.Err() != nil {
			return rows.Err()
		}
		rows, err = tx.Query(ctx, `SELECT p.method, sum(p.amount) FROM pos_ticket_payment p JOIN pos_ticket t ON t.id=p.ticket_id
			WHERE t.session_id=$1 GROUP BY p.method ORDER BY p.method`, id)
		if err != nil {
			return err
		}
		var cash int64
		for rows.Next() {
			var m methodTotal
			if err := rows.Scan(&m.Method, &m.Amount); err != nil {
				rows.Close()
				return err
			}
			if m.Method == "cash" {
				cash = m.Amount
			}
			rep.ByMethod = append(rep.ByMethod, m)
		}
		rows.Close()
		if rows.Err() != nil {
			return rows.Err()
		}
		rep.ExpectedCash = float + cash - change
		if closingCount != nil {
			d := *closingCount - rep.ExpectedCash
			rep.ClosingCount, rep.Difference = closingCount, &d
		}
		raw, _ := json.Marshal(rep)
		_, err = tx.Exec(ctx, `UPDATE pos_session SET closed_at=$2, closing_count=$3, expected_cash=$4, last_number=$5, total_ttc=$6, report=$7, updated_at=now() WHERE id=$1`,
			id, now, closingCount, rep.ExpectedCash, *lastNumber, rep.TotalTTC, string(raw))
		return err
	})
	switch {
	case err != nil:
		return rep, "", err
	case closed:
		return rep, "ALREADY_CLOSED", nil
	case notSynced:
		return rep, "NOT_SYNCED", nil
	}
	return rep, "", nil
}
