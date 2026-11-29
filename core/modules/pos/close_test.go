package pos

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"testing"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

func closeSession(t *testing.T, tl *till, app *orm.App, tenant uuid.UUID, last, count int64) (int, map[string]any) {
	t.Helper()
	rec := call(t, app, tenant, "POST", "/api/v1/pos/sessions/"+tl.session.String()+"/close",
		`{"last_number":`+json.Number(itoa(last)).String()+`,"closing_count":`+itoa(count)+`}`)
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return rec.Code, m
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

// synced plays a session of two sales (one split with change) and a cancel of the first.
func synced(t *testing.T) (*orm.App, uuid.UUID, *till) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	s1 := tl.sale(t, [2]int64{2, 600})                                                                                                                                                                  // 1200 cash
	s2 := tl.ticket(t, "sale", nil, []WirePayment{{Method: "card", Amount: 500, CardPaymentID: seedCard(t, app, tenant, tl, 500, "successful")}, {Method: "cash", Amount: 1000}}, 0, [2]int64{1, 1500}) // 500 card + 1000 cash
	ref := tl.dev.Code + "-000001"
	c := tl.ticket(t, "cancel", &ref, []WirePayment{{Method: "cash", Amount: -1200}}, 0, [2]int64{-2, 600})
	if rec := postSync(t, app, tenant, nil, tl.body(t, nil, s1, s2, c)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	return app, tenant, tl
}

func TestClose_ComputesZ(t *testing.T) {
	app, tenant, tl := synced(t)
	code, m := closeSession(t, tl, app, tenant, 3, 6300)
	if code != 200 {
		t.Fatalf("%d %v", code, m)
	}
	// total 1200+1500-1200; cash 1200+1000-1200 = 1000, float 5000
	if m["tickets"] != 3.0 || m["total_ttc"] != 1500.0 || m["cancels"] != 1.0 || m["expected_cash"] != 6000.0 ||
		m["difference"] != 300.0 || m["grand_total"] != 1500.0 {
		t.Errorf("report %v", m)
	}
	if br := m["by_rate"].([]any); len(br) != 1 || br[0].(map[string]any)["rate_bp"] != 2000.0 || br[0].(map[string]any)["ttc"] != 1500.0 || br[0].(map[string]any)["tax"] != 250.0 {
		t.Errorf("by_rate %v", br)
	}
	got := map[string]float64{}
	for _, x := range m["by_method"].([]any) {
		got[x.(map[string]any)["method"].(string)] = x.(map[string]any)["amount"].(float64)
	}
	if got["cash"] != 1000 || got["card"] != 500 {
		t.Errorf("by_method %v", got)
	}
	var report string
	var closed *time.Time
	_ = app.DB.QueryRow(context.Background(), `SELECT report, closed_at FROM pos_session WHERE id=$1`, tl.session).Scan(&report, &closed)
	if closed == nil || report == "" {
		t.Errorf("not stored: %q %v", report, closed)
	}
}

func TestClose_NotSynced409(t *testing.T) {
	app, tenant, tl := synced(t)
	if code, m := closeSession(t, tl, app, tenant, 2, 0); code != 409 || m["error"].(map[string]any)["code"] != "NOT_SYNCED" {
		t.Errorf("%d %v", code, m)
	}
}

func TestClose_Twice409(t *testing.T) {
	app, tenant, tl := synced(t)
	closeSession(t, tl, app, tenant, 3, 0)
	if code, m := closeSession(t, tl, app, tenant, 3, 0); code != 409 || m["error"].(map[string]any)["code"] != "ALREADY_CLOSED" {
		t.Errorf("%d %v", code, m)
	}
}

func TestClose_Unknown404(t *testing.T) {
	app, tenant := setup(t)
	if rec := call(t, app, tenant, "POST", "/api/v1/pos/sessions/"+uuid.NewString()+"/close", `{}`); rec.Code != 404 {
		t.Errorf("%d", rec.Code)
	}
}

func backdate(t *testing.T, app *orm.App, tl *till, at string) {
	t.Helper()
	_ = orm.Transact(context.Background(), app.DB, func(tx *orm.Tx) error {
		ctx := context.Background()
		_, _ = tx.Exec(ctx, `SET LOCAL session_replication_role = replica`)
		_, err := tx.Exec(ctx, `UPDATE pos_ticket SET issued_at=$2 WHERE device_id=$1`, tl.dev.ID, at)
		if err != nil {
			t.Fatal(err)
		}
		return nil
	})
}

func TestRunClosures_Idempotent(t *testing.T) {
	app, tenant, tl := synced(t)
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	key := []byte("master")
	for i := 0; i < 2; i++ {
		if _, err := RunClosures(context.Background(), app.DB, key, now); err != nil {
			t.Fatal(err)
		}
	}
	var payload, sig string
	var n int
	var ttc int64
	if err := app.DB.QueryRow(context.Background(), `SELECT count(*), max(total_ttc) FROM pos_closure WHERE tenant_id=$1`, tenant).Scan(&n, &ttc); err != nil || n != 1 || ttc != 1500 {
		t.Fatalf("closures %d total %d %v (month only: 2026 isn't over)", n, ttc, err)
	}
	_ = app.DB.QueryRow(context.Background(), `SELECT payload, signature FROM pos_closure WHERE tenant_id=$1`, tenant).Scan(&payload, &sig)
	if sig != hmacHex(key, []byte(payload)) {
		t.Errorf("signature mismatch")
	}
	// Once 2026 has elapsed and the session is closed the year is sealed too.
	closeSession(t, tl, app, tenant, 3, 0)
	_, _ = RunClosures(context.Background(), app.DB, key, time.Date(2027, 1, 8, 0, 0, 0, 0, time.UTC))
	if n := count(t, app, tenant, "pos_closure"); n != 2 {
		t.Errorf("closures %d", n)
	}
}

func TestArchive_ManifestMatchesFiles(t *testing.T) {
	app, tenant, tl := synced(t)
	closeSession(t, tl, app, tenant, 3, 0)
	_, _ = RunClosures(context.Background(), app.DB, []byte("master"), time.Now().AddDate(2, 0, 0))
	day := time.Now().UTC().Format("2006-01-02")
	rec := call(t, app, tenant, "GET", "/api/v1/pos/archive?device="+tl.dev.ID.String()+"&from="+day+"&to="+day, "")
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("%d %s", rec.Code, rec.Header())
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, f := range zr.File {
		r, _ := f.Open()
		files[f.Name], _ = io.ReadAll(r)
		r.Close()
	}
	var m archiveManifest
	if err := json.Unmarshal(files["manifest.json"], &m); err != nil {
		t.Fatal(err)
	}
	if len(m.Files) != 5 {
		t.Errorf("files %v", m.Files)
	}
	for _, f := range m.Files {
		sum := sha256.Sum256(files[f.Name])
		if hex.EncodeToString(sum[:]) != f.SHA256 {
			t.Errorf("%s hash mismatch", f.Name)
		}
	}
	sig := m.Signature
	m.Signature = ""
	raw, _ := json.Marshal(m)
	if sig == "" || sig != hmacHex([]byte("master"), raw) {
		t.Errorf("manifest signature mismatch")
	}
	if n := bytes.Count(files["tickets.jsonl"], []byte("\n")); n != 3 {
		t.Errorf("ticket rows %d", n)
	}
	if bytes.Count(files["closures.jsonl"], []byte("\n")) == 0 {
		t.Errorf("no closures")
	}
}

func TestArchive_BadInput(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	d := tl.dev.ID.String()
	for _, c := range []struct {
		q    string
		code int
	}{
		{"device=" + d + "&from=2026-02-01&to=2026-01-01", 400},
		{"device=" + d + "&from=x&to=2026-01-01", 400},
		{"device=zz&from=2026-01-01&to=2026-01-02", 400},
		{"device=" + uuid.NewString() + "&from=2026-01-01&to=2026-01-02", 404},
	} {
		if rec := call(t, app, tenant, "GET", "/api/v1/pos/archive?"+c.q, ""); rec.Code != c.code {
			t.Errorf("%s: %d", c.q, rec.Code)
		}
	}
}

func TestSync_AfterClose_ChainError(t *testing.T) {
	app, tenant, tl := synced(t)
	if code, _ := closeSession(t, tl, app, tenant, 3, 0); code != 200 {
		t.Fatal(code)
	}
	late := tl.sale(t, [2]int64{1, 100})
	rec := postSync(t, app, tenant, nil, tl.body(t, nil, late))
	if rec.Code != 409 || !bytes.Contains(rec.Body.Bytes(), []byte("closed")) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
	if n := count(t, app, tenant, "pos_ticket"); n != 3 {
		t.Errorf("tickets %d", n)
	}
}

func TestRunClosures_WaitsForOpenSession(t *testing.T) {
	app, tenant, tl := synced(t)
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	_ = orm.Transact(context.Background(), app.DB, func(tx *orm.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE pos_session SET opened_at='2026-10-15T08:00:00Z' WHERE id=$1`, tl.session)
		return err
	})
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	_, _ = RunClosures(context.Background(), app.DB, []byte("k"), now)
	if n := count(t, app, tenant, "pos_closure"); n != 0 {
		t.Fatalf("closure sealed while a session is open: %d", n)
	}
	closeSession(t, tl, app, tenant, 3, 0)
	_, _ = RunClosures(context.Background(), app.DB, []byte("k"), now)
	if n := count(t, app, tenant, "pos_closure"); n != 1 {
		t.Errorf("closures %d", n)
	}
}

func TestArchive_ChainsReverify(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	evs := []WireEvent{tl.event(t, "session_open"), tl.event(t, "drawer_open")}
	s1, s2 := tl.sale(t, [2]int64{1, 300}), tl.sale(t, [2]int64{2, 300})
	if rec := postSync(t, app, tenant, nil, tl.body(t, evs, s1, s2)); rec.Code != 200 {
		t.Fatal(rec.Body)
	}
	day := time.Now().UTC().Format("2006-01-02")
	rec := call(t, app, tenant, "GET", "/api/v1/pos/archive?device="+tl.dev.ID.String()+"&from="+day+"&to="+day, "")
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	read := func(name string) []byte {
		for _, f := range zr.File {
			if f.Name == name {
				r, _ := f.Open()
				defer r.Close()
				b, _ := io.ReadAll(r)
				return b
			}
		}
		t.Fatalf("no %s", name)
		return nil
	}
	var dv struct{ Genesis string }
	_ = json.Unmarshal(read("device.json"), &dv)
	for _, name := range []string{"tickets.jsonl", "events.jsonl"} {
		prev, n := dv.Genesis, 0
		for _, line := range bytes.Split(bytes.TrimSpace(read(name)), []byte("\n")) {
			var r struct{ Canonical, Hash string }
			if err := json.Unmarshal(line, &r); err != nil {
				t.Fatal(err)
			}
			if got := ChainHash([]byte(r.Canonical), prev); got != r.Hash {
				t.Errorf("%s line %d: hash %s, rebuilt %s", name, n, r.Hash, got)
			}
			prev, n = r.Hash, n+1
		}
		if n != 2 {
			t.Errorf("%s rows %d", name, n)
		}
	}
}

func TestRunClosures_ReportsHeldPeriod(t *testing.T) {
	app, tenant, tl := synced(t)
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	setOpened(t, app, tl, "2026-10-15T08:00:00Z", false)
	held, err := RunClosures(context.Background(), app.DB, []byte("k"), time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC))
	if err != nil || len(held) != 1 {
		t.Fatalf("%v %v", held, err)
	}
	if h := held[0]; h.TenantID != tenant || h.DeviceID != tl.dev.ID || h.DeviceCode != tl.dev.Code || h.Period != "month 2026-10" || h.SessionID != tl.session {
		t.Errorf("held %+v", h)
	}
}

func TestRunClosures_DeletedOpenSessionDoesNotBlock(t *testing.T) {
	app, tenant, tl := synced(t)
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	setOpened(t, app, tl, "2026-10-15T08:00:00Z", true)
	held, err := RunClosures(context.Background(), app.DB, []byte("k"), time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC))
	if err != nil || len(held) != 0 || count(t, app, tenant, "pos_closure") != 1 {
		t.Errorf("%v %v", held, err)
	}
}

func setOpened(t *testing.T, app *orm.App, tl *till, at string, deleted bool) {
	t.Helper()
	if _, err := app.DB.Exec(context.Background(), `UPDATE pos_session SET opened_at=$2, deleted_at=CASE WHEN $3 THEN now() END WHERE id=$1`, tl.session, at, deleted); err != nil {
		t.Fatal(err)
	}
}

func TestRunClosures_WaitsSevenDays(t *testing.T) {
	app, tenant, tl := synced(t)
	closeSession(t, tl, app, tenant, 3, 0)
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	key := []byte("k")
	// October ends on Nov 1: nothing is sealed before Nov 8.
	_, _ = RunClosures(context.Background(), app.DB, key, time.Date(2026, 11, 7, 23, 59, 0, 0, time.UTC))
	if n := count(t, app, tenant, "pos_closure"); n != 0 {
		t.Fatalf("sealed within the grace: %d", n)
	}
	_, _ = RunClosures(context.Background(), app.DB, key, time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC))
	if n := count(t, app, tenant, "pos_closure"); n != 1 {
		t.Errorf("closures %d", n)
	}
}

// A ticket reaching the server after its period was sealed is stored flagged
// late, announced once per device and period.
func TestSync_LateTicketFlagged(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	if rec := postSync(t, app, tenant, nil, tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))); rec.Code != 200 {
		t.Fatal(rec.Body)
	}
	backdate(t, app, tl, "2026-10-15T10:00:00Z")
	if _, err := app.DB.Exec(context.Background(), `UPDATE pos_session SET closed_at=now() WHERE id=$1`, tl.session); err != nil {
		t.Fatal(err)
	}
	if _, err := RunClosures(context.Background(), app.DB, []byte("k"), time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)); err != nil || count(t, app, tenant, "pos_closure") != 1 {
		t.Fatalf("closure %v", err)
	}
	tl.session = uuid.New() // a session still open on the till, issued in October
	late := func() WireTicket {
		w := tl.sale(t, [2]int64{1, 100})
		w.IssuedAt = "2026-10-20T10:00:00Z"
		tl.reseal(t, &w)
		tl.head = w.Hash
		return w
	}
	n := &fakeNotifier{}
	a, b := late(), late()
	if rec := postSync(t, app, tenant, n, tl.body(t, nil, a)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if rec := postSync(t, app, tenant, n, tl.body(t, nil, b)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var lateN int
	_ = app.DB.QueryRow(context.Background(), `SELECT count(*) FILTER (WHERE late) FROM pos_ticket WHERE device_id=$1`, tl.dev.ID).Scan(&lateN)
	if lateN != 2 {
		t.Errorf("late tickets %d, want 2", lateN)
	}
	if len(n.late) != 1 || n.late[0] != tl.dev.Code+" month 2026-10" {
		t.Errorf("late notifications %v", n.late)
	}
}

func adminClose(t *testing.T, app *orm.App, tenant, session uuid.UUID, body string) (int, map[string]any) {
	t.Helper()
	rec := call(t, app, tenant, "POST", "/api/v1/pos_session/"+session.String()+"/close", body)
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return rec.Code, m
}

// An administrator closes an orphaned session at the device's server head,
// with no count recorded unless given.
func TestAdminClose(t *testing.T) {
	app, tenant, tl := synced(t)
	if code, _ := adminClose(t, app, uuid.New(), tl.session, `{}`); code != 404 {
		t.Errorf("other tenant: %d", code)
	}
	code, m := adminClose(t, app, tenant, tl.session, ``)
	if code != 200 {
		t.Fatalf("%d %v", code, m)
	}
	rep, rec := m["report"].(map[string]any), m["record"].(map[string]any)
	if rep["tickets"] != 3.0 || rep["closing_count"] != nil || rep["difference"] != nil || rep["expected_cash"] != 6000.0 {
		t.Errorf("report %v", rep)
	}
	if rec["closed_at"] == nil || rec["last_number"] != 3.0 || rec["closing_count"] != nil {
		t.Errorf("record %v", rec)
	}
	if code, m := adminClose(t, app, tenant, tl.session, `{}`); code != 409 || m["error"].(map[string]any)["code"] != "ALREADY_CLOSED" {
		t.Errorf("twice: %d %v", code, m)
	}
}

func TestAdminClose_WithCount(t *testing.T) {
	app, tenant, tl := synced(t)
	code, m := adminClose(t, app, tenant, tl.session, `{"closing_count":5900}`)
	if code != 200 || m["report"].(map[string]any)["difference"] != -100.0 {
		t.Errorf("%d %v", code, m)
	}
	if code, _ := adminClose(t, app, tenant, uuid.New(), `{}`); code != 404 {
		t.Errorf("unknown: %d", code)
	}
	if code, _ := adminClose(t, app, tenant, tl.session, `{"closing_count":-1}`); code != 422 {
		t.Errorf("negative count: %d", code)
	}
}
