package module

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type stubPurgeService struct {
	err      error
	gotMod   string
	gotUser  uuid.UUID
	gotTen   uuid.UUID
	gotDays  int
	listed   []PurgeView
	delay    int
	purgeRow ModulePurge
}

func (s *stubPurgeService) Schedule(_ context.Context, m string, tenant, user uuid.UUID) (ModulePurge, error) {
	s.gotMod, s.gotTen, s.gotUser = m, tenant, user
	return s.purgeRow, s.err
}
func (s *stubPurgeService) Rollback(context.Context, uuid.UUID) (ModulePurge, error) {
	return s.purgeRow, s.err
}
func (s *stubPurgeService) List(context.Context) ([]PurgeView, error) { return s.listed, s.err }
func (s *stubPurgeService) DelayDays(context.Context) (int, error)    { return s.delay, s.err }
func (s *stubPurgeService) SetDelayDays(_ context.Context, d int) error {
	s.gotDays = d
	return s.err
}

type identity struct{ UserID, TenantID uuid.UUID }

func newTestHandler(svc purgeService, id identity) *PurgeHandler {
	return NewPurgeHandler(svc, func(context.Context) (uuid.UUID, uuid.UUID) { return id.TenantID, id.UserID })
}

func servePurge(t *testing.T, h echo.HandlerFunc, method, body string, params map[string]string, _ identity) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, "/", strings.NewReader(body))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	for k, v := range params {
		c.SetPathValues(append(c.PathValues(), echo.PathValue{Name: k, Value: v}))
	}
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func TestPurgeHandler(t *testing.T) {
	id := identity{UserID: uuid.New(), TenantID: uuid.New()}
	row := ModulePurge{ID: uuid.New(), ModuleName: "crm", Status: "pending", PurgeAt: time.Now()}

	t.Run("schedule errors map to codes", func(t *testing.T) {
		for _, tt := range []struct {
			err    error
			status int
			code   string
		}{
			{nil, http.StatusCreated, ""},
			{ErrModuleActive, http.StatusConflict, "MODULE_ACTIVE"},
			{ErrDependentActive, http.StatusConflict, "DEPENDENT_ACTIVE"},
			{ErrPurgePending, http.StatusConflict, "PURGE_PENDING"},
			{ErrNotPurgeable, http.StatusUnprocessableEntity, "NOT_PURGEABLE"},
			{ErrModuleNotFound, http.StatusNotFound, "NOT_FOUND"},
		} {
			svc := &stubPurgeService{err: tt.err, purgeRow: row}
			rec := servePurge(t, newTestHandler(svc, id).Schedule, http.MethodPost, `{"module":"crm"}`, nil, id)
			if rec.Code != tt.status || (tt.code != "" && moduleErrorCode(t, rec) != tt.code) {
				t.Errorf("%v: %d %s", tt.err, rec.Code, rec.Body)
			}
			if svc.gotMod != "crm" || svc.gotUser != id.UserID || svc.gotTen != id.TenantID {
				t.Errorf("%v: identity/module not forwarded: %+v", tt.err, svc)
			}
		}
	})
	t.Run("schedule bad body", func(t *testing.T) {
		rec := servePurge(t, newTestHandler(&stubPurgeService{}, id).Schedule, http.MethodPost, `{}`, nil, id)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("got %d", rec.Code)
		}
	})
	t.Run("rollback", func(t *testing.T) {
		for _, tt := range []struct {
			err    error
			status int
		}{{nil, 200}, {ErrPurgeNotPending, 409}, {ErrPurgeNotFound, 404}} {
			rec := servePurge(t, newTestHandler(&stubPurgeService{err: tt.err, purgeRow: row}, id).Rollback, http.MethodDelete, "", map[string]string{"id": row.ID.String()}, id)
			if rec.Code != tt.status {
				t.Errorf("%v: %d", tt.err, rec.Code)
			}
		}
		rec := servePurge(t, newTestHandler(&stubPurgeService{}, id).Rollback, http.MethodDelete, "", map[string]string{"id": "x"}, id)
		if rec.Code != http.StatusNotFound {
			t.Errorf("bad id: %d", rec.Code)
		}
	})
	t.Run("list envelope and tables key", func(t *testing.T) {
		svc := &stubPurgeService{listed: []PurgeView{{ModulePurge: row, TableList: []string{"crm_lead"}}}}
		rec := servePurge(t, newTestHandler(svc, id).List, http.MethodGet, "", nil, id)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"total":1`) || !strings.Contains(rec.Body.String(), `"tables":["crm_lead"]`) {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
	})
	t.Run("settings", func(t *testing.T) {
		svc := &stubPurgeService{delay: 30}
		if rec := servePurge(t, newTestHandler(svc, id).GetSettings, http.MethodGet, "", nil, id); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"delay_days":30`) {
			t.Fatalf("get: %d %s", rec.Code, rec.Body)
		}
		if rec := servePurge(t, newTestHandler(svc, id).PutSettings, http.MethodPut, `{"delay_days":7}`, nil, id); rec.Code != 200 || svc.gotDays != 7 {
			t.Fatalf("put: %d", rec.Code)
		}
		bad := &stubPurgeService{err: ErrInvalidDelay}
		if rec := servePurge(t, newTestHandler(bad, id).PutSettings, http.MethodPut, `{"delay_days":0}`, nil, id); rec.Code != 400 {
			t.Fatalf("invalid: %d", rec.Code)
		}
		if rec := servePurge(t, newTestHandler(svc, id).PutSettings, http.MethodPut, `nope`, nil, id); rec.Code != 400 {
			t.Fatalf("malformed: %d", rec.Code)
		}
	})
	t.Run("unexpected error is returned", func(t *testing.T) {
		h := newTestHandler(&stubPurgeService{err: errors.New("boom")}, id)
		if rec := servePurge(t, h.List, http.MethodGet, "", nil, id); rec.Code != 500 {
			t.Fatalf("got %d", rec.Code)
		}
	})
}
