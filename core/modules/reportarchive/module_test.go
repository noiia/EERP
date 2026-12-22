package reportarchive

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/chatter"
	"core/internal/reports"
	"core/internal/testdb"
	"core/orm"

	_ "core/modules/auth"
	_ "core/modules/chatter"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type pdfRenderer struct{}

func (pdfRenderer) Render(context.Context, string) ([]byte, error) { return []byte("%PDF-issued"), nil }

type objects struct{ data map[string][]byte }

func (o *objects) Put(_ context.Context, key, _ string, _ int64, r io.Reader) error {
	b, _ := io.ReadAll(r)
	o.data[key] = b
	return nil
}
func (o *objects) Get(_ context.Context, key string) (io.ReadCloser, string, error) {
	b, ok := o.data[key]
	if !ok {
		return nil, "", io.EOF
	}
	return io.NopCloser(strings.NewReader(string(b))), "application/pdf", nil
}
func (o *objects) Delete(context.Context, string) error { return nil }

type perms struct{ allow bool }

func (p perms) Has(context.Context, []string, string) (bool, error) { return p.allow, nil }
func (perms) ForRoles(context.Context, []string) ([]string, error)  { return nil, nil }

type tokens struct{}

func (tokens) IssueAccessWithTTL(auth.Users, []string, []string, []string, time.Duration) (string, error) {
	return "t", nil
}

const testReport = "reportarchive_test.doc"

// Every output is recorded and shown in the chatter of the record and of
// each extra anchor, append-only; its PDF is then served to a caller with the
// report permission, and to no one else.
type liveRec struct{ sent []string }

func (l *liveRec) SendToWatchers(tenant uuid.UUID, table string, id uuid.UUID, payload []byte) {
	l.sent = append(l.sent, tenant.String()+"/"+table+"/"+id.String()+" "+string(payload))
}

func TestRecord_ChatterAndOutput(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "chatter", "reportarchive")
	ctx := context.Background()
	tenant, user, record, parent := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	t.Cleanup(func() {
		_, _ = app.DB.Exec(ctx, `DELETE FROM chatter_message WHERE tenant_id = $1`, tenant)
		_, _ = app.DB.Exec(ctx, `DELETE FROM users WHERE tenant_id = $1`, tenant)
		// The trigger refuses deletes; replica mode skips it for this cleanup only.
		_ = orm.Transact(ctx, app.DB, func(tx *orm.Tx) error {
			if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `DELETE FROM report_archive WHERE tenant_id = $1`, tenant)
			return err
		})
	})
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		user, tenant, user.String()+"@archive.test"); err != nil {
		t.Fatal(err)
	}
	reports.RegisterTarget(testReport, reports.Target{
		Table: "test_doc",
		Also: func(_ context.Context, _ orm.Executor, _, _ uuid.UUID) ([]reports.Anchor, error) {
			return []reports.Anchor{{Table: "test_parent", ID: parent}}, nil
		},
	})

	objs := &objects{data: map[string][]byte{}}
	h := reports.NewHandler(pdfRenderer{}, objs, tokens{}, perms{allow: true}, "http://front").WithArchive(app.DB)
	who := auth.Identity{TenantID: tenant, UserID: user}
	pdf := []byte("%PDF-issued")
	for _, sentTo := range [][]string{nil, {"a@x.test", "b@x.test"}} {
		if err := orm.Transact(ctx, app.DB, func(tx *orm.Tx) error {
			_, err := h.Record(ctx, tx, who, testReport, record.String(), pdf, sentTo)
			return err
		}); err != nil {
			t.Fatalf("record: %v", err)
		}
	}

	live := &liveRec{}
	h.WithLive(live).Announce(ctx, who, testReport, record.String())
	frame := func(table string, id uuid.UUID) string {
		return tenant.String() + "/" + table + "/" + id.String() +
			` {"record_id":"` + id.String() + `","table":"` + table + `","type":"chatter_refresh"}`
	}
	if want := []string{frame("test_doc", record), frame("test_parent", parent)}; strings.Join(live.sent, "|") != strings.Join(want, "|") {
		t.Fatalf("announce frames = %v, want %v (one per anchor's watchers)", live.sent, want)
	}

	rows, err := orm.MustRepo[reports.ReportArchive](app.DB).FindAll(ctx, orm.Cond("tenant_id = $1", tenant))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(pdf)
	if len(rows) != 2 || len(objs.data) != 2 {
		t.Fatalf("recorded %d rows, stored %d objects; want 2 outputs under distinct keys", len(rows), len(objs.data))
	}
	for _, r := range rows {
		if r.Report != testReport || r.TableName != "test_doc" || r.RecordID != record.String() || r.SHA256 != hex.EncodeToString(sum[:]) || r.UserID != user {
			t.Fatalf("row = %+v", r)
		}
	}

	for _, a := range []struct {
		table string
		id    uuid.UUID
	}{{"test_doc", record}, {"test_parent", parent}} {
		msgs, err := chatter.NewRepository(app.DB).ListByAnchor(ctx, tenant, a.table, a.id)
		if err != nil {
			t.Fatal(err)
		}
		if len(msgs) != 2 {
			t.Fatalf("%s chatter = %d entries, want 2", a.table, len(msgs))
		}
		var sent int
		for _, m := range msgs {
			if m.Kind != chatter.KindReport || m.ReportID == nil || m.ReportName != testReport || m.AuthorEmail != user.String()+"@archive.test" {
				t.Fatalf("entry = %+v", m)
			}
			if m.Body == "a@x.test, b@x.test" {
				sent++
			}
		}
		if sent != 1 {
			t.Errorf("%s: want one entry naming its recipients", a.table)
		}
	}

	get := func(h *reports.Handler, as auth.Identity, id, query string) *httptest.ResponseRecorder {
		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/"+query, nil)
		req = req.WithContext(auth.SetIdentity(req.Context(), as))
		rec := httptest.NewRecorder()
		c := e.NewContext(req, rec)
		c.SetPathValues(echo.PathValues{{Name: "id", Value: id}})
		if err := h.Output(c); err != nil {
			e.HTTPErrorHandler(c, err)
		}
		return rec
	}
	out := rows[0].ID.String()
	if rec := get(h, who, out, ""); rec.Code != http.StatusOK || rec.Body.String() != string(pdf) ||
		!strings.HasPrefix(rec.Header().Get("Content-Disposition"), "inline") {
		t.Errorf("output = %d %q %q", rec.Code, rec.Body.String(), rec.Header().Get("Content-Disposition"))
	}
	if rec := get(h, who, out, "?download=1"); !strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment") {
		t.Errorf("download disposition = %q", rec.Header().Get("Content-Disposition"))
	}
	denied := reports.NewHandler(pdfRenderer{}, objs, tokens{}, perms{allow: false}, "http://front").WithArchive(app.DB)
	if rec := get(denied, who, out, ""); rec.Code != http.StatusForbidden {
		t.Errorf("without the report permission = %d, want 403", rec.Code)
	}
	if rec := get(h, auth.Identity{TenantID: uuid.New(), UserID: user}, out, ""); rec.Code != http.StatusNotFound {
		t.Errorf("another tenant = %d, want 404", rec.Code)
	}
	if rec := get(h, who, "not-a-uuid", ""); rec.Code != http.StatusNotFound {
		t.Errorf("bad id = %d, want 404", rec.Code)
	}
	delete(objs.data, rows[0].ObjectKey)
	if rec := get(h, who, out, ""); rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "FILE_GONE") {
		t.Errorf("file gone = %d %s", rec.Code, rec.Body.String())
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

// Without WithArchive a PDF is only stored.
func TestRecord_WithoutArchive(t *testing.T) {
	objs := &objects{data: map[string][]byte{}}
	h := reports.NewHandler(pdfRenderer{}, objs, tokens{}, perms{allow: true}, "http://front")
	if _, err := h.Record(context.Background(), nil, auth.Identity{TenantID: uuid.New()}, testReport, "x", []byte("p"), nil); err != nil || len(objs.data) != 1 {
		t.Fatalf("record = %v, stored %d", err, len(objs.data))
	}
}
