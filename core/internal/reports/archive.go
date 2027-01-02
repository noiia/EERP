package reports

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"core/internal/auth"
	"core/internal/chatter"
	"core/internal/httperr"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// PersistedReports names the reports whose PDFs are kept as issued: every
// database extract and automated backup carries them (internal/dbmanage's
// manifest reads report_archive rows of these reports). French law requires
// keeping an invoice exactly as issued (Code de commerce L123-22, CGI
// art. 289); rent receipts are kept as proof of what each tenant received.
// Every other report's PDFs are stored and shown in the chatter too, but a
// restore from a backup leaves them behind. Add a report name here to back
// its PDFs up — including those output before.
var PersistedReports = map[string]bool{
	"sale.invoice":                   true,
	"accounting.invoice":             true,
	"propertymanagement.rentReceipt": true,
}

// PersistedNames is PersistedReports as a sorted list (a SQL ANY argument).
func PersistedNames() []string {
	names := make([]string, 0, len(PersistedReports))
	for n := range PersistedReports {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// ReportArchive is one generated PDF, of any report: what was output, for
// which record, when, by whom, to whom it was emailed, and the SHA-256 of its
// bytes, so a copy can be proven unchanged. Rows are append-only (a trigger
// refuses UPDATE and DELETE).
type ReportArchive struct {
	ID        uuid.UUID `db:"id,pk"`
	CreatedAt time.Time `db:"created_at"`
	UpdatedAt time.Time `db:"updated_at"`
	TenantID  uuid.UUID `db:"tenant_id,index"`
	Report    string    `db:"report"`
	// TableName is the record's table (RegisterTarget), "" for a report
	// without a target.
	TableName string    `db:"table_name"`
	RecordID  string    `db:"record_id,index"`
	UserID    uuid.UUID `db:"user_id"`
	ObjectKey string    `db:"object_key"`
	Mime      string    `db:"mime"`
	Size      int64     `db:"size"`
	SHA256    string    `db:"sha256"`
	SentTo    string    `db:"sent_to"` // comma-joined emails; "" for a download
}

// Anchor is a record whose chatter shows a generated PDF.
type Anchor struct {
	Table string
	ID    uuid.UUID
}

// Target says where a report's PDFs appear: the chatter of the record it was
// generated for (Table), plus any record Also returns (a rent receipt's
// property). A report without a target is still stored, with no chatter entry.
type Target struct {
	Table string
	Also  func(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) ([]Anchor, error)
}

var (
	targetsMu sync.RWMutex
	targets   = map[string]Target{}
)

// RegisterTarget declares the table a report renders records of; a module
// calls it from Register().
func RegisterTarget(report string, t Target) {
	targetsMu.Lock()
	defer targetsMu.Unlock()
	targets[report] = t
}

func targetOf(report string) (Target, bool) {
	targetsMu.RLock()
	defer targetsMu.RUnlock()
	t, ok := targets[report]
	return t, ok
}

// WithArchive records every output (report_archive + chatter); without it
// (tests, a handler built before the database) PDFs are only stored.
func (h *Handler) WithArchive(db *orm.DB) *Handler {
	h.db = db
	h.outputs = orm.MustRepo[ReportArchive](db)
	h.messages = orm.MustRepo[chatter.ChatterMessage](db)
	return h
}

// liveSender routes a frame to the sockets whose chatter panel shows a
// record (*presence.Hub).
type liveSender interface {
	SendToWatchers(tenantID uuid.UUID, table string, id uuid.UUID, payload []byte)
}

// WithLive lets Announce reach the issuer's open tabs over the presence socket.
func (h *Handler) WithLive(l liveSender) *Handler {
	h.live = l
	return h
}

// Announce tells every open tab showing one of the output's anchors to re-read
// its chatter panel ({"type":"chatter_refresh","table","record_id"} over the
// presence socket). Call it once the transaction that ran Record has
// committed: earlier, a re-read would miss the entry. Best effort: a failed
// anchor lookup only means no live refresh.
func (h *Handler) Announce(ctx context.Context, identity auth.Identity, name, recordID string) {
	if h.live == nil || h.db == nil {
		return
	}
	anchors, err := anchorsOf(ctx, h.db, identity.TenantID, name, recordID)
	if err != nil {
		return
	}
	for _, a := range anchors {
		frame, err := json.Marshal(map[string]string{"type": "chatter_refresh", "table": a.Table, "record_id": a.ID.String()})
		if err == nil {
			h.live.SendToWatchers(identity.TenantID, a.Table, a.ID, frame)
		}
	}
}

// anchorsOf lists the records whose chatter shows name's output for recordID
// (none without a target or for a non-uuid id).
func anchorsOf(ctx context.Context, ex orm.Executor, tenant uuid.UUID, name, recordID string) ([]Anchor, error) {
	target, ok := targetOf(name)
	id, err := uuid.Parse(recordID)
	if !ok || err != nil {
		return nil, nil
	}
	anchors := []Anchor{{Table: target.Table, ID: id}}
	if target.Also != nil {
		more, err := target.Also(ctx, ex, tenant, id)
		if err != nil {
			return nil, fmt.Errorf("reports: resolve chatter anchors: %w", err)
		}
		anchors = append(anchors, more...)
	}
	return anchors, nil
}

func pdfKey(tenant uuid.UUID, name, recordID string) string {
	// Nanoseconds: two outputs in one second must never share (overwrite) a key.
	return fmt.Sprintf("reports/%s/%s/%s/%d.pdf", tenant, name, recordID, time.Now().UTC().UnixNano())
}

// Record stores pdf under a fresh key and, with WithArchive, records it in ex
// (pass the caller's transaction, so the entry commits with what it
// documents): a report_archive row and a "report" entry on the chatter of
// each anchor. sentTo lists the emails the PDF went to (nil for a download).
// The object is written first; a failed record leaves only an unlisted object.
func (h *Handler) Record(ctx context.Context, ex orm.Executor, identity auth.Identity, name, recordID string, pdf []byte, sentTo []string) (string, error) {
	key := pdfKey(identity.TenantID, name, recordID)
	if err := h.objects.Put(ctx, key, "application/pdf", int64(len(pdf)), bytes.NewReader(pdf)); err != nil {
		return "", fmt.Errorf("reports: store pdf: %w", err)
	}
	if h.db == nil {
		return key, nil
	}
	target, _ := targetOf(name)
	sum := sha256.Sum256(pdf)
	row, err := h.outputs.WithTx(ex).Create(ctx, ReportArchive{
		TenantID: identity.TenantID, Report: name, TableName: target.Table, RecordID: recordID,
		UserID: identity.UserID, ObjectKey: key, Mime: "application/pdf", Size: int64(len(pdf)),
		SHA256: hex.EncodeToString(sum[:]), SentTo: strings.Join(sentTo, ", "),
	})
	if err != nil {
		return "", fmt.Errorf("reports: archive pdf: %w", err)
	}
	anchors, err := anchorsOf(ctx, ex, identity.TenantID, name, recordID)
	if err != nil {
		return "", err
	}
	if len(anchors) == 0 {
		return key, nil
	}
	var email string
	if err := ex.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, identity.UserID).Scan(&email); err != nil {
		return "", fmt.Errorf("reports: find author: %w", err)
	}
	messages := h.messages.WithTx(ex)
	for _, a := range anchors {
		m := chatter.ChatterMessage{
			TableName: a.Table, RecordID: a.ID, AuthorID: identity.UserID, AuthorEmail: email,
			Kind: chatter.KindReport, Body: row.SentTo, ReportID: &row.ID, ReportName: name,
		}
		m.TenantID = identity.TenantID
		if _, err := messages.Create(ctx, m); err != nil {
			return "", fmt.Errorf("reports: chatter entry: %w", err)
		}
	}
	return key, nil
}

// keep is Record in a transaction of its own (a download).
func (h *Handler) keep(ctx context.Context, identity auth.Identity, name, recordID string, pdf []byte) (string, error) {
	if h.db == nil {
		return h.Record(ctx, nil, identity, name, recordID, pdf, nil)
	}
	var key string
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		var err error
		key, err = h.Record(ctx, tx, identity, name, recordID, pdf, nil)
		return err
	})
	if err == nil {
		h.Announce(ctx, identity, name, recordID)
	}
	return key, err
}

// Output handles GET /api/v1/reports/outputs/:id — one recorded PDF, the one
// a chatter "report" entry shows. Needs report:<name>:read (the right to
// generate it) and the record to be visible; else 403/404. ?download=1 asks
// the browser to save it instead of showing it.
func (h *Handler) Output(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || h.db == nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such document.")
	}
	row, err := h.outputs.FindOne(ctx,
		orm.Cond("id = $1", id), orm.Cond("tenant_id = $2", identity.TenantID))
	if errors.Is(err, orm.ErrNotFound) {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such document.")
	}
	if err != nil {
		return fmt.Errorf("reports: find output: %w", err)
	}
	if row.TableName != "" {
		if rec, err := uuid.Parse(row.RecordID); err == nil {
			ok, err := orm.CanSeeRecord(ctx, h.db, row.TableName, rec)
			if err != nil {
				return fmt.Errorf("reports: row scope: %w", err)
			}
			if !ok {
				return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such document.")
			}
		}
	}
	allowed, err := h.permissions.Has(ctx, identity.Roles, "report:"+row.Report+":read")
	if err != nil {
		return fmt.Errorf("reports: check permission: %w", err)
	}
	if !allowed {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Insufficient permissions.")
	}
	body, contentType, err := h.objects.Get(ctx, row.ObjectKey)
	if err != nil {
		// The bytes are gone (e.g. a database restored without them).
		return httperr.Write(c, http.StatusNotFound, "FILE_GONE", "This document's file is no longer available.")
	}
	defer func() { _ = body.Close() }()
	disposition := "inline"
	if c.QueryParam("download") != "" {
		disposition = "attachment"
	}
	c.Response().Header().Set("Content-Disposition", fmt.Sprintf(`%s; filename="%s-%s.pdf"`,
		disposition, row.Report, row.CreatedAt.UTC().Format("20060102-150405")))
	c.Response().Header().Set("Cache-Control", "private, no-store")
	return c.Stream(http.StatusOK, contentType, body)
}
