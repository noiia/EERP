package dbmanage

import (
	"context"
	"fmt"

	"core/internal/reports"

	"github.com/jackc/pgx/v5"
)

// ManifestEntry is one object this database's rows reference (see
// manifestSources) — Table names which row kind it came from, purely for
// legibility; restore doesn't need it (re-uploading is just "put these bytes
// back at this exact key", the key alone is enough).
type ManifestEntry struct {
	Table     string `json:"table"`
	TenantID  string `json:"tenant_id"`
	ObjectKey string `json:"object_key"`
	Mime      string `json:"mime"`
}

// manifestSources are the tables whose rows name an S3 object (tenant_id,
// object_key, mime). A soft-deletable table lists only live rows: deleting a
// Teams file removes its object. A table its module never created in this
// database is skipped.
var manifestSources = []struct {
	table string
	where string // extra row filter, "" = every row
	args  func() []any
}{
	{"picture", "", nil},
	{"attachment", "", nil},
	{"chat_attachment", "deleted_at IS NULL", nil}, // Teams: files of direct conversations
	{"team_file", "deleted_at IS NULL", nil},       // Teams: folder files, channel uploads included
	// Generated PDFs of the reports kept as issued (invoices, rent receipts);
	// other reports' PDFs stay out of backups.
	{"report_archive", "report = ANY($1)", func() []any { return []any{reports.PersistedNames()} }},
}

// BuildManifest queries dbName itself (not necessarily the currently active
// database) for every S3 object it references. Deliberately scoped to the
// rows of manifestSources — a generated report PDF is included only when its
// report is in reports.PersistedReports (invoices and rent receipts, kept as
// issued); the others are regeneratable from the data the SQL dump carries.
// Bundling
// only what a DB-side manifest can actually describe (rather than trying to
// enumerate the whole bucket) is what keeps an extraction scoped to exactly
// this database's own objects out of a bucket potentially shared by several
// EERP databases on the same instance.
func BuildManifest(ctx context.Context, conn Conn, dbName string) ([]ManifestEntry, error) {
	c, err := pgx.Connect(ctx, conn.DSN(dbName))
	if err != nil {
		return nil, fmt.Errorf("dbmanage: connect to %s: %w", dbName, err)
	}
	defer func() { _ = c.Close(ctx) }()

	entries := []ManifestEntry{} // never nil — encodes as JSON [], not null, when empty
	for _, src := range manifestSources {
		var exists bool
		if err := c.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, "public."+src.table).Scan(&exists); err != nil {
			return nil, fmt.Errorf("dbmanage: look up %s: %w", src.table, err)
		}
		if !exists {
			continue
		}
		where := ""
		if src.where != "" {
			where = " WHERE " + src.where
		}
		var args []any
		if src.args != nil {
			args = src.args()
		}
		// #nosec G201 — table and filter are manifestSources' literals, never request input.
		rows, err := c.Query(ctx, fmt.Sprintf(`SELECT tenant_id, object_key, mime FROM %s%s`, src.table, where), args...)
		if err != nil {
			return nil, fmt.Errorf("dbmanage: query %s: %w", src.table, err)
		}
		for rows.Next() {
			e := ManifestEntry{Table: src.table}
			if err := rows.Scan(&e.TenantID, &e.ObjectKey, &e.Mime); err != nil {
				rows.Close()
				return nil, fmt.Errorf("dbmanage: scan %s: %w", src.table, err)
			}
			entries = append(entries, e)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("dbmanage: iterate %s: %w", src.table, err)
		}
	}
	return entries, nil
}
