package reportarchive

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/reports"
	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
)

type pdfRenderer struct{}

func (pdfRenderer) Render(context.Context, string) ([]byte, error) { return []byte("%PDF-issued"), nil }

type objects struct{ keys []string }

func (o *objects) Put(_ context.Context, key, _ string, _ int64, _ io.Reader) error {
	o.keys = append(o.keys, key)
	return nil
}
func (o *objects) Get(context.Context, string) (io.ReadCloser, string, error) { return nil, "", nil }
func (o *objects) Delete(context.Context, string) error                       { return nil }

type perms struct{}

func (perms) Has(context.Context, []string, string) (bool, error)  { return true, nil }
func (perms) ForRoles(context.Context, []string) ([]string, error) { return nil, nil }

type tokens struct{}

func (tokens) IssueAccessWithTTL(auth.Users, []string, []string, []string, time.Duration) (string, error) {
	return "t", nil
}

// A persisted report's every output is archived, append-only; another report
// stores nothing.
func TestRender_ArchivesPersistedReports(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "reportarchive")
	ctx := context.Background()
	tenant := uuid.New()
	t.Cleanup(func() {
		// The trigger refuses deletes; replica mode skips it for this cleanup only.
		_ = orm.Transact(ctx, app.DB, func(tx *orm.Tx) error {
			if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `DELETE FROM report_archive WHERE tenant_id = $1`, tenant)
			return err
		})
	})

	objs := &objects{}
	h := reports.NewHandler(pdfRenderer{}, objs, tokens{}, perms{}, "http://front").WithArchive(app.DB)
	who := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	record := uuid.NewString()

	for _, name := range []string{"sale.invoice", "sale.invoice", "sale.quote"} {
		if _, err := h.Render(ctx, who, name, record); err != nil {
			t.Fatalf("render %s: %v", name, err)
		}
	}

	rows, err := orm.MustRepo[reports.ReportArchive](app.DB).FindAll(ctx, orm.Cond("tenant_id = $1", tenant))
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || len(objs.keys) != 2 || objs.keys[0] == objs.keys[1] {
		t.Fatalf("archived %d rows, stored %v; want 2 invoice outputs under distinct keys", len(rows), objs.keys)
	}
	sum := sha256.Sum256([]byte("%PDF-issued"))
	if r := rows[0]; r.Report != "sale.invoice" || r.RecordID != record || r.SHA256 != hex.EncodeToString(sum[:]) || r.UserID != who.UserID {
		t.Fatalf("row = %+v", r)
	}

	for _, sql := range []string{
		`UPDATE report_archive SET sha256 = 'x' WHERE tenant_id = $1`,
		`DELETE FROM report_archive WHERE tenant_id = $1`,
	} {
		if _, err := app.DB.Exec(ctx, sql, tenant); err == nil {
			t.Fatalf("%s: want refused by the trigger", sql)
		}
	}
}
