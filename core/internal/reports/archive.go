package reports

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// PersistedReports names the reports whose every generated PDF is kept as it
// was issued: each output (a download from the form, a Send by email) is
// stored under its own object key, recorded in report_archive — a table
// whose rows can never be updated or deleted — and carried by every database
// extract and automated backup (internal/dbmanage's manifest reads it).
// French law requires a seller to keep each invoice exactly as issued
// (Code de commerce L123-22, CGI art. 289). Add a report name here to keep
// its PDFs too; the others stay regeneratable from the database.
var PersistedReports = map[string]bool{
	"sale.invoice": true,
}

// ReportArchive is one archived PDF: what was issued, when, by whom, and the
// SHA-256 of its bytes, so a copy can be proven unchanged.
type ReportArchive struct {
	ID        uuid.UUID `db:"id,pk"`
	CreatedAt time.Time `db:"created_at"`
	UpdatedAt time.Time `db:"updated_at"`
	TenantID  uuid.UUID `db:"tenant_id,index"`
	Report    string    `db:"report"`
	RecordID  string    `db:"record_id,index"`
	UserID    uuid.UUID `db:"user_id"`
	ObjectKey string    `db:"object_key"`
	Mime      string    `db:"mime"`
	Size      int64     `db:"size"`
	SHA256    string    `db:"sha256"`
}

// WithArchive enables PersistedReports archiving; without it (tests, a
// handler built before the database) nothing is archived.
func (h *Handler) WithArchive(db *orm.DB) *Handler {
	h.archive = orm.MustRepo[ReportArchive](db)
	return h
}

func pdfKey(tenant uuid.UUID, name, recordID string) string {
	// Nanoseconds: two outputs in one second must never share (overwrite) a key.
	return fmt.Sprintf("reports/%s/%s/%s/%d.pdf", tenant, name, recordID, time.Now().UTC().UnixNano())
}

// keep stores pdf under a fresh key and, for a persisted report, archives it.
// An archive failure fails the output: an invoice issued but not kept would
// break the retention duty.
func (h *Handler) keep(ctx context.Context, tenant, user uuid.UUID, name, recordID string, pdf []byte) (string, error) {
	key := pdfKey(tenant, name, recordID)
	if err := h.objects.Put(ctx, key, "application/pdf", int64(len(pdf)), bytes.NewReader(pdf)); err != nil {
		return "", fmt.Errorf("reports: store pdf: %w", err)
	}
	if h.archive == nil || !PersistedReports[name] {
		return key, nil
	}
	sum := sha256.Sum256(pdf)
	if _, err := h.archive.Create(ctx, ReportArchive{
		TenantID: tenant, Report: name, RecordID: recordID, UserID: user,
		ObjectKey: key, Mime: "application/pdf", Size: int64(len(pdf)), SHA256: hex.EncodeToString(sum[:]),
	}); err != nil {
		return "", fmt.Errorf("reports: archive pdf: %w", err)
	}
	return key, nil
}
