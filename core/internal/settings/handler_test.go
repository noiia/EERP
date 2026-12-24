package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// ── Stubs ─────────────────────────────────────────────────────────────────────

type stubUsers struct {
	user               auth.Users
	findErr            error
	setErr             error
	setCalled          bool
	gotUserID          uuid.UUID
	gotLocale          *string
	setActiveCalled    bool
	gotActiveCompanyID *uuid.UUID
	setActiveErr       error
	setMenuCalled      bool
	gotMenuOrder       *string
	setMenuErr         error
}

func (s *stubUsers) SetMenuOrder(_ context.Context, userID uuid.UUID, order *string) error {
	s.setMenuCalled = true
	s.gotUserID = userID
	s.gotMenuOrder = order
	return s.setMenuErr
}

func (s *stubUsers) FindByID(_ context.Context, _ uuid.UUID) (auth.Users, error) {
	return s.user, s.findErr
}

func (s *stubUsers) SetPreferredLocale(_ context.Context, userID uuid.UUID, locale *string) error {
	s.setCalled = true
	s.gotUserID = userID
	s.gotLocale = locale
	return s.setErr
}

func (s *stubUsers) SetActiveCompany(_ context.Context, userID uuid.UUID, companyID *uuid.UUID) error {
	s.setActiveCalled = true
	s.gotUserID = userID
	s.gotActiveCompanyID = companyID
	return s.setActiveErr
}

// defaultStubCompanyID is the fixed company every stubCompanies resolves to
// unless a test overrides it — most tests here care about key/value
// threading, not company resolution itself, so a stable default keeps every
// existing call site working unchanged.
var defaultStubCompanyID = uuid.MustParse("00000000-0000-0000-0000-0000000000c0")

type stubCompanies struct {
	active     company.Company
	resolveErr error
	byID       map[uuid.UUID]company.Company
	findErr    error
}

func (s *stubCompanies) ResolveActive(_ context.Context, _, _ uuid.UUID) (company.Company, error) {
	if s.resolveErr != nil {
		return company.Company{}, s.resolveErr
	}
	if s.active.ID == uuid.Nil {
		c := company.Company{
			ID: defaultStubCompanyID}
		return c, nil
	}
	return s.active, nil
}

func (s *stubCompanies) FindByID(_ context.Context, _, id uuid.UUID) (company.Company, error) {
	if s.findErr != nil {
		return company.Company{}, s.findErr
	}
	if c, ok := s.byID[id]; ok {
		return c, nil
	}
	return company.Company{}, orm.ErrNotFound
}

type stubStore struct {
	// values holds per-key stored settings (GetMyPreferences reads several keys).
	values     map[string]string
	getErr     error
	setErr     error
	setCalled  bool
	gotTenant  uuid.UUID
	gotCompany uuid.UUID
	gotKey     string
	gotValue   string

	cloneErr     error
	cloneCalled  bool
	gotCloneFrom uuid.UUID
	gotCloneTo   uuid.UUID
}

func (s *stubStore) Get(_ context.Context, _, _ uuid.UUID, key string) (string, bool, error) {
	value, ok := s.values[key]
	return value, ok, s.getErr
}

func (s *stubStore) Set(_ context.Context, tenantID, companyID uuid.UUID, key, value string) error {
	s.setCalled = true
	s.gotTenant = tenantID
	s.gotCompany = companyID
	s.gotKey = key
	s.gotValue = value
	return s.setErr
}

func (s *stubStore) CloneCompanySettings(_ context.Context, tenantID, fromCompanyID, toCompanyID uuid.UUID) error {
	s.cloneCalled = true
	s.gotTenant = tenantID
	s.gotCloneFrom = fromCompanyID
	s.gotCloneTo = toCompanyID
	return s.cloneErr
}

// ── Helpers ───────────────────────────────────────────────────────────────────

func serve(t *testing.T, h echo.HandlerFunc, method, target, body string, identity auth.Identity) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.SetIdentity(req.Context(), identity))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

// serveWithParam is serve plus a single Echo path param, for routes like
// /settings/views/:entity/fields that serve() (no router match) can't set on
// its own.
func serveWithParam(t *testing.T, h echo.HandlerFunc, method, target, body string, identity auth.Identity, paramName, paramValue string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.SetIdentity(req.Context(), identity))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPathValues(append(c.PathValues(), echo.PathValue{Name: paramName, Value: paramValue}))
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

// ── GET /me/preferences ───────────────────────────────────────────────────────

func TestGetMyPreferences(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name          string
		users         *stubUsers
		store         *stubStore
		wantStatus    int
		wantPreferred any
		wantDefault   any
		wantFormat    any
	}{
		{
			name:          "no preference, no default",
			users:         &stubUsers{},
			store:         &stubStore{},
			wantStatus:    http.StatusOK,
			wantPreferred: nil,
			wantDefault:   nil,
			wantFormat:    nil,
		},
		{
			name:          "preference and default set",
			users:         &stubUsers{user: auth.Users{PreferredLocale: new("fr")}},
			store:         &stubStore{values: map[string]string{DefaultLocaleKey: "de"}},
			wantStatus:    http.StatusOK,
			wantPreferred: "fr",
			wantDefault:   "de",
			wantFormat:    nil,
		},
		{
			name:          "empty stored default reads as null (source)",
			users:         &stubUsers{},
			store:         &stubStore{values: map[string]string{DefaultLocaleKey: ""}},
			wantStatus:    http.StatusOK,
			wantPreferred: nil,
			wantDefault:   nil,
			wantFormat:    nil,
		},
		{
			name:  "stored number format rides along",
			users: &stubUsers{},
			store: &stubStore{values: map[string]string{
				NumberFormatKey: `{"decimal_separator":",","thousands_separator":" "}`,
			}},
			wantStatus:    http.StatusOK,
			wantPreferred: nil,
			wantDefault:   nil,
			wantFormat:    map[string]any{"decimal_separator": ",", "thousands_separator": " "},
		},
		{
			name:          "unparsable stored format degrades to null",
			users:         &stubUsers{},
			store:         &stubStore{values: map[string]string{NumberFormatKey: "{not json"}},
			wantStatus:    http.StatusOK,
			wantPreferred: nil,
			wantDefault:   nil,
			wantFormat:    nil,
		},
		{
			name:       "user record gone reads as unauthenticated",
			users:      &stubUsers{findErr: orm.ErrNotFound},
			store:      &stubStore{},
			wantStatus: http.StatusUnauthorized,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(tt.users, tt.store, &stubCompanies{}, "development")
			rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}

			var resp map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp["preferred_locale"] != tt.wantPreferred {
				t.Errorf("preferred_locale = %v, want %v", resp["preferred_locale"], tt.wantPreferred)
			}
			if resp["default_locale"] != tt.wantDefault {
				t.Errorf("default_locale = %v, want %v", resp["default_locale"], tt.wantDefault)
			}
			if !reflect.DeepEqual(resp["number_format"], tt.wantFormat) {
				t.Errorf("number_format = %v, want %v", resp["number_format"], tt.wantFormat)
			}
		})
	}
}

// ── PUT /me/preferences ───────────────────────────────────────────────────────

func TestPutMyPreferences(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		setErr     error
		wantStatus int
		wantSet    bool
		wantLocale *string
	}{
		{name: "set a locale", body: `{"preferred_locale":"fr"}`, wantStatus: http.StatusNoContent, wantSet: true, wantLocale: new("fr")},
		{name: "regioned tag accepted", body: `{"preferred_locale":"pt-BR"}`, wantStatus: http.StatusNoContent, wantSet: true, wantLocale: new("pt-BR")},
		{name: "source sentinel accepted", body: `{"preferred_locale":"source"}`, wantStatus: http.StatusNoContent, wantSet: true, wantLocale: new("source")},
		{name: "null clears (inherit default)", body: `{"preferred_locale":null}`, wantStatus: http.StatusNoContent, wantSet: true, wantLocale: nil},
		{name: "junk rejected", body: `{"preferred_locale":"fr; DROP TABLE users"}`, wantStatus: http.StatusBadRequest},
		{name: "overlong rejected", body: `{"preferred_locale":"abcdefghijklmnopqrstuvwxyz"}`, wantStatus: http.StatusBadRequest},
		{name: "user gone reads as unauthenticated", body: `{"preferred_locale":"fr"}`, setErr: orm.ErrNotFound, wantStatus: http.StatusUnauthorized, wantSet: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			users := &stubUsers{setErr: tt.setErr}
			h := NewHandler(users, &stubStore{}, &stubCompanies{}, "development")
			rec := serve(t, h.PutMyPreferences, http.MethodPut, "/me/preferences", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if users.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", users.setCalled, tt.wantSet)
			}
			if !tt.wantSet || tt.wantStatus != http.StatusNoContent {
				return
			}
			if users.gotUserID != identity.UserID {
				t.Errorf("updated user = %s, want the caller %s", users.gotUserID, identity.UserID)
			}
			switch {
			case tt.wantLocale == nil && users.gotLocale != nil:
				t.Errorf("locale = %q, want nil", *users.gotLocale)
			case tt.wantLocale != nil && (users.gotLocale == nil || *users.gotLocale != *tt.wantLocale):
				t.Errorf("locale = %v, want %q", users.gotLocale, *tt.wantLocale)
			}
		})
	}
}

func TestGetMyPreferences_ActiveCompany(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	companyID := uuid.New()
	active := company.Company{Name: "Acme", Currency: "USD",
		ID: companyID}

	h := NewHandler(&stubUsers{}, &stubStore{}, &stubCompanies{active: active}, "development")
	rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	got, ok := resp["active_company"].(map[string]any)
	if !ok {
		t.Fatalf("active_company = %v, want an object", resp["active_company"])
	}
	if got["id"] != companyID.String() {
		t.Errorf("active_company.id = %v, want %s", got["id"], companyID)
	}
	if got["name"] != "Acme" {
		t.Errorf("active_company.name = %v, want Acme", got["name"])
	}
	if got["currency"] != "USD" {
		t.Errorf("active_company.currency = %v, want USD", got["currency"])
	}
	if got["currency_decimals"] != 2.0 {
		t.Errorf("active_company.currency_decimals = %v, want USD's 2", got["currency_decimals"])
	}
}

func TestGetMyPreferences_Email(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	users := &stubUsers{user: auth.Users{Email: "ada@example.test"}}

	h := NewHandler(users, &stubStore{}, &stubCompanies{}, "development")
	rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp["email"] != "ada@example.test" {
		t.Errorf("email = %v, want ada@example.test", resp["email"])
	}
}

func TestPutMyPreferences_ActiveCompany(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	ownCompany := uuid.New()

	tests := []struct {
		name          string
		body          string
		companies     *stubCompanies
		wantStatus    int
		wantSetActive bool
	}{
		{
			name:          "switches to a company the caller belongs to",
			body:          `{"active_company_id":"` + ownCompany.String() + `"}`,
			companies:     &stubCompanies{byID: map[uuid.UUID]company.Company{ownCompany: {}}},
			wantStatus:    http.StatusNoContent,
			wantSetActive: true,
		},
		{
			name:          "rejects a company id the caller can't find (cross-tenant or unknown)",
			body:          `{"active_company_id":"` + uuid.New().String() + `"}`,
			companies:     &stubCompanies{},
			wantStatus:    http.StatusBadRequest,
			wantSetActive: false,
		},
		{
			name:          "omitting active_company_id leaves it untouched",
			body:          `{"preferred_locale":"fr"}`,
			companies:     &stubCompanies{},
			wantStatus:    http.StatusNoContent,
			wantSetActive: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			users := &stubUsers{}
			h := NewHandler(users, &stubStore{}, tt.companies, "development")
			rec := serve(t, h.PutMyPreferences, http.MethodPut, "/me/preferences", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if users.setActiveCalled != tt.wantSetActive {
				t.Fatalf("SetActiveCompany called = %v, want %v", users.setActiveCalled, tt.wantSetActive)
			}
		})
	}
}

// ── POST /company/:id/clone-settings ──────────────────────────────────────────

func TestCloneCompanySettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	source := uuid.New()
	target := uuid.New()

	tests := []struct {
		name       string
		id         string
		body       string
		companies  *stubCompanies
		store      *stubStore
		wantStatus int
		wantClone  bool
	}{
		{
			name: "clones from source to target",
			id:   source.String(),
			body: `{"target_company_id":"` + target.String() + `"}`,
			companies: &stubCompanies{byID: map[uuid.UUID]company.Company{
				source: {}, target: {},
			}},
			store:      &stubStore{},
			wantStatus: http.StatusNoContent,
			wantClone:  true,
		},
		{
			name:       "malformed id rejected",
			id:         "not-a-uuid",
			body:       `{"target_company_id":"` + target.String() + `"}`,
			companies:  &stubCompanies{},
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "source not the caller's company rejected",
			id:         source.String(),
			body:       `{"target_company_id":"` + target.String() + `"}`,
			companies:  &stubCompanies{byID: map[uuid.UUID]company.Company{target: {}}},
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "target not the caller's company rejected",
			id:         source.String(),
			body:       `{"target_company_id":"` + target.String() + `"}`,
			companies:  &stubCompanies{byID: map[uuid.UUID]company.Company{source: {}}},
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, tt.companies, "development")
			rec := serveWithParam(t, h.CloneCompanySettings, http.MethodPost,
				"/company/"+tt.id+"/clone-settings", tt.body, identity, "id", tt.id)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.store.cloneCalled != tt.wantClone {
				t.Fatalf("CloneCompanySettings called = %v, want %v", tt.store.cloneCalled, tt.wantClone)
			}
			if !tt.wantClone {
				return
			}
			if tt.store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", tt.store.gotTenant, identity.TenantID)
			}
			if tt.store.gotCloneFrom != source {
				t.Errorf("clone from = %s, want %s", tt.store.gotCloneFrom, source)
			}
			if tt.store.gotCloneTo != target {
				t.Errorf("clone to = %s, want %s", tt.store.gotCloneTo, target)
			}
		})
	}
}

// ── PUT /settings/i18n ────────────────────────────────────────────────────────

func TestPutI18nSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{name: "set default", body: `{"default_locale":"fr"}`, wantStatus: http.StatusNoContent, wantSet: true, wantValue: "fr"},
		{name: "null stores empty (source)", body: `{"default_locale":null}`, wantStatus: http.StatusNoContent, wantSet: true, wantValue: ""},
		{name: "source sentinel rejected for default (null means source)", body: `{"default_locale":"source"}`, wantStatus: http.StatusBadRequest},
		{name: "junk rejected", body: `{"default_locale":"../../etc"}`, wantStatus: http.StatusBadRequest},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutI18nSettings, http.MethodPut, "/settings/i18n", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != DefaultLocaleKey {
				t.Errorf("key = %q, want %q", store.gotKey, DefaultLocaleKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── PUT /settings/format ──────────────────────────────────────────────────────

func TestPutFormatSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "anglo format",
			body:       `{"decimal_separator":".","thousands_separator":","}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"decimal_separator":".","thousands_separator":","}`,
		},
		{
			name:       "european format (comma decimal, space grouping)",
			body:       `{"decimal_separator":",","thousands_separator":" "}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"decimal_separator":",","thousands_separator":" "}`,
		},
		{
			name:       "no grouping accepted",
			body:       `{"decimal_separator":".","thousands_separator":""}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"decimal_separator":".","thousands_separator":""}`,
		},
		{name: "unknown decimal rejected", body: `{"decimal_separator":";","thousands_separator":","}`, wantStatus: http.StatusBadRequest},
		{name: "empty decimal rejected", body: `{"decimal_separator":"","thousands_separator":","}`, wantStatus: http.StatusBadRequest},
		{name: "unknown thousands rejected", body: `{"decimal_separator":".","thousands_separator":"_"}`, wantStatus: http.StatusBadRequest},
		{name: "identical separators rejected", body: `{"decimal_separator":".","thousands_separator":"."}`, wantStatus: http.StatusBadRequest},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutFormatSettings, http.MethodPut, "/settings/format", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != NumberFormatKey {
				t.Errorf("key = %q, want %q", store.gotKey, NumberFormatKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/views/:entity/fields ────────────────────────────────────────

func TestGetViewFieldsSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name         string
		entity       string
		store        *stubStore
		wantStatus   int
		wantKanban   any
		wantCalendar any
		wantGraphs   any
		wantGantt    any
	}{
		{
			name:         "unconfigured entity reads as nulls, not a 404",
			entity:       "crm",
			store:        &stubStore{},
			wantStatus:   http.StatusOK,
			wantKanban:   nil,
			wantCalendar: nil,
			wantGraphs:   nil,
		},
		{
			name:   "configured entity",
			entity: "crm",
			store: &stubStore{values: map[string]string{
				ViewFieldsKey("crm"): `{"kanban_status_field":"status","calendar_date_field":"due_date","enable_graphs":true,"gantt_start_field":"date_start"}`,
			}},
			wantStatus:   http.StatusOK,
			wantKanban:   "status",
			wantCalendar: "due_date",
			wantGraphs:   true,
			wantGantt:    "date_start",
		},
		{
			name:         "unparsable stored value degrades to nulls",
			entity:       "crm",
			store:        &stubStore{values: map[string]string{ViewFieldsKey("crm"): "{not json"}},
			wantStatus:   http.StatusOK,
			wantKanban:   nil,
			wantCalendar: nil,
			wantGraphs:   nil,
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.GetViewFieldsSettings, http.MethodGet,
				"/settings/views/"+tt.entity+"/fields", "", identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}

			var resp map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp["kanban_status_field"] != tt.wantKanban {
				t.Errorf("kanban_status_field = %v, want %v", resp["kanban_status_field"], tt.wantKanban)
			}
			if resp["calendar_date_field"] != tt.wantCalendar {
				t.Errorf("calendar_date_field = %v, want %v", resp["calendar_date_field"], tt.wantCalendar)
			}
			if resp["enable_graphs"] != tt.wantGraphs {
				t.Errorf("enable_graphs = %v, want %v", resp["enable_graphs"], tt.wantGraphs)
			}
			if resp["gantt_start_field"] != tt.wantGantt {
				t.Errorf("gantt_start_field = %v, want %v", resp["gantt_start_field"], tt.wantGantt)
			}
		})
	}
}

// ── PUT /settings/views/:entity/fields ────────────────────────────────────────

func TestPutViewFieldsSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		entity     string
		body       string
		wantStatus int
		wantSet    bool
		wantKey    string
		wantValue  string
	}{
		{
			name:       "set both fields",
			entity:     "crm",
			body:       `{"kanban_status_field":"status","calendar_date_field":"due_date"}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.crm.fields",
			wantValue:  `{"kanban_status_field":"status","calendar_date_field":"due_date","enable_graphs":null,"gantt_start_field":null,"gantt_end_field":null}`,
		},
		{
			name:       "clear both fields",
			entity:     "crm",
			body:       `{"kanban_status_field":null,"calendar_date_field":null}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.crm.fields",
			wantValue:  `{"kanban_status_field":null,"calendar_date_field":null,"enable_graphs":null,"gantt_start_field":null,"gantt_end_field":null}`,
		},
		{
			name:       "enable graphs override",
			entity:     "crm",
			body:       `{"enable_graphs":true}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.crm.fields",
			wantValue:  `{"kanban_status_field":null,"calendar_date_field":null,"enable_graphs":true,"gantt_start_field":null,"gantt_end_field":null}`,
		},
		{
			name:       "set gantt fields",
			entity:     "project_task",
			body:       `{"gantt_start_field":"date_start","gantt_end_field":"deadline"}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.project_task.fields",
			wantValue:  `{"kanban_status_field":null,"calendar_date_field":null,"enable_graphs":null,"gantt_start_field":"date_start","gantt_end_field":"deadline"}`,
		},
		{
			name:       "junk gantt start field rejected",
			entity:     "crm",
			body:       `{"gantt_start_field":"a b"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk gantt end field rejected",
			entity:     "crm",
			body:       `{"gantt_end_field":"../etc"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			body:       `{}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk kanban field rejected",
			entity:     "crm",
			body:       `{"kanban_status_field":"status; DROP TABLE crm"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk calendar field rejected",
			entity:     "crm",
			body:       `{"calendar_date_field":"../etc"}`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.PutViewFieldsSettings, http.MethodPut,
				"/settings/views/"+tt.entity+"/fields", tt.body, identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != tt.wantKey {
				t.Errorf("key = %q, want %q", store.gotKey, tt.wantKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/views/:entity/chatter ───────────────────────────────────────

func TestGetChatterSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name        string
		entity      string
		store       *stubStore
		wantStatus  int
		wantEnabled any
	}{
		{
			name:        "unconfigured entity reads as null, not a 404",
			entity:      "crm",
			store:       &stubStore{},
			wantStatus:  http.StatusOK,
			wantEnabled: nil,
		},
		{
			name:        "configured entity",
			entity:      "crm",
			store:       &stubStore{values: map[string]string{ViewChatterKey("crm"): `{"enabled":false}`}},
			wantStatus:  http.StatusOK,
			wantEnabled: false,
		},
		{
			name:        "unparsable stored value degrades to null",
			entity:      "crm",
			store:       &stubStore{values: map[string]string{ViewChatterKey("crm"): "{not json"}},
			wantStatus:  http.StatusOK,
			wantEnabled: nil,
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.GetChatterSettings, http.MethodGet,
				"/settings/views/"+tt.entity+"/chatter", "", identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}

			var resp map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp["enabled"] != tt.wantEnabled {
				t.Errorf("enabled = %v, want %v", resp["enabled"], tt.wantEnabled)
			}
		})
	}
}

// ── PUT /settings/views/:entity/chatter ───────────────────────────────────────

func TestPutChatterSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		entity     string
		body       string
		wantStatus int
		wantSet    bool
		wantKey    string
		wantValue  string
	}{
		{
			name:       "override off",
			entity:     "modules",
			body:       `{"enabled":false}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.modules.chatter",
			wantValue:  `{"enabled":false}`,
		},
		{
			name:       "clear override",
			entity:     "modules",
			body:       `{"enabled":null}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    "views.modules.chatter",
			wantValue:  `{"enabled":null}`,
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			body:       `{}`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.PutChatterSettings, http.MethodPut,
				"/settings/views/"+tt.entity+"/chatter", tt.body, identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != tt.wantKey {
				t.Errorf("key = %q, want %q", store.gotKey, tt.wantKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/views/:entity/graph ─────────────────────────────────────────

func TestGetGraphLayoutSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		entity     string
		store      *stubStore
		wantStatus int
		wantTiles  any
	}{
		{
			name:       "unconfigured entity reads as an empty canvas, not a 404",
			entity:     "crm",
			store:      &stubStore{},
			wantStatus: http.StatusOK,
			wantTiles:  []any{},
		},
		{
			name:   "configured entity",
			entity: "crm",
			store: &stubStore{values: map[string]string{
				ViewGraphKey("crm"): `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat","config":{"field":"amount"}}]}`,
			}},
			wantStatus: http.StatusOK,
			wantTiles: []any{
				map[string]any{"id": "t1", "x": 0.0, "y": 0.0, "w": 6.0, "h": 6.0, "type": "stat", "config": map[string]any{"field": "amount"}},
			},
		},
		{
			name:       "unparsable stored value degrades to an empty canvas",
			entity:     "crm",
			store:      &stubStore{values: map[string]string{ViewGraphKey("crm"): "{not json"}},
			wantStatus: http.StatusOK,
			wantTiles:  []any{},
		},
		{
			name:   "a hidden tile round-trips its hidden flag",
			entity: "crm",
			store: &stubStore{values: map[string]string{
				ViewGraphKey("crm"): `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat","config":{},"hidden":true}]}`,
			}},
			wantStatus: http.StatusOK,
			wantTiles: []any{
				map[string]any{"id": "t1", "x": 0.0, "y": 0.0, "w": 6.0, "h": 6.0, "type": "stat", "config": map[string]any{}, "hidden": true},
			},
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.GetGraphLayoutSettings, http.MethodGet,
				"/settings/views/"+tt.entity+"/graph", "", identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}

			var resp map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if !reflect.DeepEqual(resp["tiles"], tt.wantTiles) {
				t.Errorf("tiles = %#v, want %#v", resp["tiles"], tt.wantTiles)
			}
		})
	}
}

// ── PUT /settings/views/:entity/graph ─────────────────────────────────────────

func TestPutGraphLayoutSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		entity     string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "saves a valid tile, normalizing an absent config to {}",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat"}]}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat","config":{}}]}`,
		},
		{
			name:       "saves a valid bar tile",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"bar"}]}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"bar","config":{}}]}`,
		},
		{
			name:       "saves an empty tile list (Cancel/clear)",
			entity:     "crm",
			body:       `{"tiles":[]}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"tiles":[]}`,
		},
		{
			name:       "a hidden tile persists its hidden flag",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat","hidden":true}]}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantValue:  `{"tiles":[{"id":"t1","x":0,"y":0,"w":6,"h":6,"type":"stat","config":{},"hidden":true}]}`,
		},
		{
			name:       "junk entity rejected",
			entity:     "../../etc",
			body:       `{"tiles":[]}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk tile id rejected",
			entity:     "crm",
			body:       `{"tiles":[{"id":"../etc","x":0,"y":0,"w":1,"h":1,"type":"stat"}]}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "duplicate tile id rejected",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":1,"h":1,"type":"stat"},{"id":"t1","x":1,"y":1,"w":1,"h":1,"type":"pie"}]}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "negative x rejected",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":-1,"y":0,"w":1,"h":1,"type":"stat"}]}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "zero width rejected",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":0,"h":1,"type":"stat"}]}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "unknown tile type rejected",
			entity:     "crm",
			body:       `{"tiles":[{"id":"t1","x":0,"y":0,"w":1,"h":1,"type":"scatter"}]}`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.PutGraphLayoutSettings, http.MethodPut,
				"/settings/views/"+tt.entity+"/graph", tt.body, identity, "entity", tt.entity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != ViewGraphKey(tt.entity) {
				t.Errorf("key = %q, want %q", store.gotKey, ViewGraphKey(tt.entity))
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/apps/:module/picture-size ───────────────────────────────────

func TestGetPictureSizeSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		module     string
		store      *stubStore
		wantStatus int
		wantSize   any // nil or map[string]any{"width":.., "height":..}
	}{
		{
			name:       "unconfigured base reads as null, not a 404",
			module:     "base",
			store:      &stubStore{},
			wantStatus: http.StatusOK,
			wantSize:   nil,
		},
		{
			name:   "configured base",
			module: "base",
			store: &stubStore{values: map[string]string{
				PictureSizeKey: `{"width":200,"height":150}`,
			}},
			wantStatus: http.StatusOK,
			wantSize:   map[string]any{"width": 200.0, "height": 150.0},
		},
		{
			name:   "configured module override, independent of base",
			module: "crm",
			store: &stubStore{values: map[string]string{
				PictureSizeKey:              `{"width":200,"height":150}`,
				ModulePictureSizeKey("crm"): `{"width":300,"height":300}`,
			}},
			wantStatus: http.StatusOK,
			wantSize:   map[string]any{"width": 300.0, "height": 300.0},
		},
		{
			name:       "unconfigured module reads as null (frontend falls back to base)",
			module:     "crm",
			store:      &stubStore{values: map[string]string{PictureSizeKey: `{"width":200,"height":150}`}},
			wantStatus: http.StatusOK,
			wantSize:   nil,
		},
		{
			name:       "unparsable stored value degrades to null",
			module:     "base",
			store:      &stubStore{values: map[string]string{PictureSizeKey: "{not json"}},
			wantStatus: http.StatusOK,
			wantSize:   nil,
		},
		{
			name:       "junk module rejected",
			module:     "../../etc",
			store:      &stubStore{},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.GetPictureSizeSettings, http.MethodGet,
				"/settings/apps/"+tt.module+"/picture-size", "", identity, "module", tt.module)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}

			var resp struct {
				Size any `json:"size"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if !reflect.DeepEqual(resp.Size, tt.wantSize) {
				t.Errorf("size = %#v, want %#v", resp.Size, tt.wantSize)
			}
		})
	}
}

// ── PUT /settings/apps/:module/picture-size ───────────────────────────────────

func TestPutPictureSizeSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		module     string
		body       string
		wantStatus int
		wantSet    bool
		wantKey    string
		wantValue  string
	}{
		{
			name:       "set base size",
			module:     "base",
			body:       `{"size":{"width":200,"height":150}}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    PictureSizeKey,
			wantValue:  `{"width":200,"height":150}`,
		},
		{
			name:       "set a module override",
			module:     "crm",
			body:       `{"size":{"width":300,"height":300}}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    ModulePictureSizeKey("crm"),
			wantValue:  `{"width":300,"height":300}`,
		},
		{
			name:       "clear a module override falls back to empty string (inherit base)",
			module:     "crm",
			body:       `{"size":null}`,
			wantStatus: http.StatusNoContent,
			wantSet:    true,
			wantKey:    ModulePictureSizeKey("crm"),
			wantValue:  "",
		},
		{
			name:       "width too small rejected",
			module:     "crm",
			body:       `{"size":{"width":1,"height":150}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "height too large rejected",
			module:     "crm",
			body:       `{"size":{"width":200,"height":99999}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "junk module rejected",
			module:     "../../etc",
			body:       `{"size":{"width":200,"height":150}}`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.PutPictureSizeSettings, http.MethodPut,
				"/settings/apps/"+tt.module+"/picture-size", tt.body, identity, "module", tt.module)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != tt.wantKey {
				t.Errorf("key = %q, want %q", store.gotKey, tt.wantKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/reports/layout ──────────────────────────────────────────────

func TestGetReportsLayoutSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name        string
		store       *stubStore
		wantStatus  int
		wantFooter  string
		wantAddress string
	}{
		{
			name:       "no letterhead configured reads as empty strings, not a 404",
			store:      &stubStore{},
			wantStatus: http.StatusOK,
		},
		{
			name: "configured letterhead",
			store: &stubStore{values: map[string]string{
				ReportsLayoutKey: `{"footer":"Thank you for your business.","address":"1 Rue de la Paix, Paris"}`,
			}},
			wantStatus:  http.StatusOK,
			wantFooter:  "Thank you for your business.",
			wantAddress: "1 Rue de la Paix, Paris",
		},
		{
			name:       "unparsable stored value degrades to empty strings",
			store:      &stubStore{values: map[string]string{ReportsLayoutKey: "{not json"}},
			wantStatus: http.StatusOK,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serve(t, h.GetReportsLayoutSettings, http.MethodGet, "/settings/reports/layout", "", identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}

			var resp reportsLayout
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp.Footer != tt.wantFooter || resp.Address != tt.wantAddress {
				t.Errorf("got %+v, want footer=%q address=%q", resp, tt.wantFooter, tt.wantAddress)
			}
		})
	}
}

// ── PUT /settings/reports/layout ──────────────────────────────────────────────

func TestPutReportsLayoutSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "saves footer and address",
			body:       `{"footer":"Thank you.","address":"1 Rue de la Paix"}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  `{"footer":"Thank you.","address":"1 Rue de la Paix"}`,
		},
		{
			name:       "saves an empty letterhead (clear)",
			body:       `{"footer":"","address":""}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  `{"footer":"","address":""}`,
		},
		{
			name:       "footer over the length cap rejected",
			body:       `{"footer":"` + strings.Repeat("a", reportsLayoutMaxLen+1) + `","address":""}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "address over the length cap rejected",
			body:       `{"footer":"","address":"` + strings.Repeat("a", reportsLayoutMaxLen+1) + `"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "malformed body rejected",
			body:       `not json`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutReportsLayoutSettings, http.MethodPut, "/settings/reports/layout", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotTenant != identity.TenantID {
				t.Errorf("tenant = %s, want the caller's %s", store.gotTenant, identity.TenantID)
			}
			if store.gotKey != ReportsLayoutKey {
				t.Errorf("key = %q, want %q", store.gotKey, ReportsLayoutKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET /settings/integrations/osm ────────────────────────────────────────────

func TestGetOSMSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name  string
		store *stubStore
		want  osmConnector
	}{
		{
			name:  "no connector configured reads as disabled, not a 404",
			store: &stubStore{},
			want:  osmConnector{},
		},
		{
			name: "configured connector",
			store: &stubStore{values: map[string]string{
				OSMConnectorKey: `{"enabled":true,"base_url":"https://nominatim.openstreetmap.org","user_agent":"eerp/1.0"}`,
			}},
			want: osmConnector{Enabled: true, BaseURL: "https://nominatim.openstreetmap.org", UserAgent: "eerp/1.0"},
		},
		{
			name:  "unparsable stored value degrades to disabled",
			store: &stubStore{values: map[string]string{OSMConnectorKey: "{not json"}},
			want:  osmConnector{},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serve(t, h.GetOSMSettings, http.MethodGet, "/settings/integrations/osm", "", identity)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
			}
			var resp osmConnector
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp != tt.want {
				t.Errorf("got %+v, want %+v", resp, tt.want)
			}
		})
	}
}

// ── PUT /settings/integrations/osm ────────────────────────────────────────────

func TestPutOSMSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "saves an enabled connector",
			body:       `{"enabled":true,"base_url":"https://nominatim.openstreetmap.org","user_agent":"eerp/1.0"}`,
			wantStatus: http.StatusOK, // the stored value comes back (Def, #120)
			wantSet:    true,
			wantValue:  `{"enabled":true,"base_url":"https://nominatim.openstreetmap.org","user_agent":"eerp/1.0"}`,
		},
		{
			name:       "saves a disabled connector with no base_url",
			body:       `{"enabled":false,"base_url":"","user_agent":""}`,
			wantStatus: http.StatusOK, // the stored value comes back (Def, #120)
			wantSet:    true,
			wantValue:  `{"enabled":false,"base_url":"","user_agent":""}`,
		},
		{
			name:       "enabling with no base_url is rejected",
			body:       `{"enabled":true,"base_url":"","user_agent":""}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "base_url over the length cap rejected",
			body:       `{"enabled":false,"base_url":"` + strings.Repeat("a", osmConnectorMaxLen+1) + `"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "user_agent over the length cap rejected",
			body:       `{"enabled":false,"base_url":"","user_agent":"` + strings.Repeat("a", osmConnectorMaxLen+1) + `"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "malformed body rejected",
			body:       `not json`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutOSMSettings, http.MethodPut, "/settings/integrations/osm", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotKey != OSMConnectorKey {
				t.Errorf("key = %q, want %q", store.gotKey, OSMConnectorKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET/PUT /settings/tax ──────────────────────────────────────────────────

func TestGetTaxSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name  string
		store *stubStore
		want  taxSettings
	}{
		{"unset defaults to tax_excluded", &stubStore{}, taxSettings{PriceMode: TaxPriceModeExcluded}},
		{
			"configured tax_included",
			&stubStore{values: map[string]string{TaxPriceModeKey: TaxPriceModeIncluded}},
			taxSettings{PriceMode: TaxPriceModeIncluded},
		},
		{
			"unrecognized stored value degrades to tax_excluded",
			&stubStore{values: map[string]string{TaxPriceModeKey: "garbage"}},
			taxSettings{PriceMode: TaxPriceModeExcluded},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serve(t, h.GetTaxSettings, http.MethodGet, "/settings/tax", "", identity)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
			}
			var resp taxSettings
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp != tt.want {
				t.Errorf("got %+v, want %+v", resp, tt.want)
			}
		})
	}
}

func TestPutTaxSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "saves tax_included",
			body:       `{"price_mode":"tax_included"}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  TaxPriceModeIncluded,
		},
		{
			name:       "saves tax_excluded",
			body:       `{"price_mode":"tax_excluded"}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  TaxPriceModeExcluded,
		},
		{
			name:       "unrecognized price_mode rejected",
			body:       `{"price_mode":"garbage"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "malformed body rejected",
			body:       `not json`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutTaxSettings, http.MethodPut, "/settings/tax", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotKey != TaxPriceModeKey {
				t.Errorf("key = %q, want %q", store.gotKey, TaxPriceModeKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET/PUT /settings/units ─────────────────────────────────────────────────

func TestGetUnitSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name  string
		store *stubStore
		want  unitSettings
	}{
		{"unset defaults to metric", &stubStore{}, unitSettings{System: UnitSystemMetric}},
		{
			"configured imperial",
			&stubStore{values: map[string]string{UnitSystemKey: UnitSystemImperial}},
			unitSettings{System: UnitSystemImperial},
		},
		{
			"unrecognized stored value degrades to metric",
			&stubStore{values: map[string]string{UnitSystemKey: "garbage"}},
			unitSettings{System: UnitSystemMetric},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{}, tt.store, &stubCompanies{}, "development")
			rec := serve(t, h.GetUnitSettings, http.MethodGet, "/settings/units", "", identity)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
			}
			var resp unitSettings
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if resp != tt.want {
				t.Errorf("got %+v, want %+v", resp, tt.want)
			}
		})
	}
}

func TestPutUnitSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantSet    bool
		wantValue  string
	}{
		{
			name:       "saves imperial",
			body:       `{"system":"imperial"}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  UnitSystemImperial,
		},
		{
			name:       "saves metric",
			body:       `{"system":"metric"}`,
			wantStatus: http.StatusOK,
			wantSet:    true,
			wantValue:  UnitSystemMetric,
		},
		{
			name:       "unrecognized system rejected",
			body:       `{"system":"garbage"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "malformed body rejected",
			body:       `not json`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serve(t, h.PutUnitSettings, http.MethodPut, "/settings/units", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != tt.wantSet {
				t.Fatalf("setCalled = %v, want %v", store.setCalled, tt.wantSet)
			}
			if !tt.wantSet {
				return
			}
			if store.gotKey != UnitSystemKey {
				t.Errorf("key = %q, want %q", store.gotKey, UnitSystemKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %q, want %q", store.gotValue, tt.wantValue)
			}
		})
	}
}

// viewCatalogFixture is a throwaway table registered only so TestGetViewCatalog
// has at least one deterministic entry to assert against, alongside whatever
// this test binary's own package imports happened to register.
type viewCatalogFixture struct {
	model.BaseModel
}

func TestGetViewCatalog(t *testing.T) {
	const fixturePrefix = "zzz_view_catalog_fixture"
	if err := orm.Register[viewCatalogFixture](orm.WithTableName(fixturePrefix)); err != nil {
		t.Fatalf("register fixture: %v", err)
	}

	h := NewHandler(&stubUsers{}, &stubStore{}, &stubCompanies{}, "development")
	rec := serve(t, h.GetViewCatalog, http.MethodGet, "/views", "", auth.Identity{UserID: uuid.New(), TenantID: uuid.New()})

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Data  []viewCatalogEntry `json:"data"`
		Total int                `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.Total != len(resp.Data) {
		t.Errorf("total = %d, want len(data) = %d", resp.Total, len(resp.Data))
	}

	found := false
	for i, entry := range resp.Data {
		if entry.ID != entry.Name {
			t.Errorf("entry %d: id = %q, name = %q, want equal", i, entry.ID, entry.Name)
		}
		if entry.ID == fixturePrefix {
			found = true
		}
		if i > 0 && resp.Data[i-1].ID > entry.ID {
			t.Errorf("entries not sorted: %q before %q", resp.Data[i-1].ID, entry.ID)
		}
	}
	if !found {
		t.Errorf("data = %+v, want an entry for %q", resp.Data, fixturePrefix)
	}
}

// TestGetViewCatalog_SearchAndPageSize covers the bug the frontend's
// RelationSearchWidget hit: it always sends search[name]=<typed text> +
// page_size (core-front's ApiClient.appendListParams, the SAME two params
// every generic-CRUD-backed many2one honors) — before this, GetViewCatalog
// ignored both and always returned the full, unfiltered catalog.
func TestGetViewCatalog_SearchAndPageSize(t *testing.T) {
	const fixturePrefix = "zzz_view_catalog_search_fixture"
	if err := orm.Register[viewCatalogFixture](orm.WithTableName(fixturePrefix)); err != nil {
		t.Fatalf("register fixture: %v", err)
	}
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	h := NewHandler(&stubUsers{}, &stubStore{}, &stubCompanies{}, "development")

	unmarshal := func(rec *httptest.ResponseRecorder) []viewCatalogEntry {
		t.Helper()
		var resp struct {
			Data []viewCatalogEntry `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return resp.Data
	}

	t.Run("search[name] filters by substring, case-insensitively", func(t *testing.T) {
		rec := serve(t, h.GetViewCatalog, http.MethodGet, "/views?search[name]=SEARCH_FIXTURE", "", identity)
		data := unmarshal(rec)
		if len(data) != 1 || data[0].ID != fixturePrefix {
			t.Errorf("data = %+v, want exactly [%q]", data, fixturePrefix)
		}
	})

	t.Run("search[name] with no match returns an empty list, not the full catalog", func(t *testing.T) {
		rec := serve(t, h.GetViewCatalog, http.MethodGet, "/views?search[name]=no_such_entity_xyz", "", identity)
		if data := unmarshal(rec); len(data) != 0 {
			t.Errorf("data = %+v, want empty", data)
		}
	})

	t.Run("page_size caps the number of rows returned", func(t *testing.T) {
		rec := serve(t, h.GetViewCatalog, http.MethodGet, "/views?page_size=1", "", identity)
		data := unmarshal(rec)
		if len(data) != 1 {
			t.Errorf("len(data) = %d, want 1", len(data))
		}
	})
}

func TestGetMyPreferences_UnitSystem(t *testing.T) {
	for _, tc := range []struct{ stored, want string }{
		{"", UnitSystemMetric},
		{UnitSystemImperial, UnitSystemImperial},
	} {
		t.Run("stored="+tc.stored, func(t *testing.T) {
			identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
			h := NewHandler(&stubUsers{}, &stubStore{values: map[string]string{UnitSystemKey: tc.stored}}, &stubCompanies{}, "development")
			rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
			}
			var body struct {
				UnitSystem string `json:"unit_system"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.UnitSystem != tc.want {
				t.Errorf("unit_system = %q, want %q", body.UnitSystem, tc.want)
			}
		})
	}
}

// ── GET|PUT /settings/views/:entity/status_bar ───────────────────────────────

func TestGetStatusBarSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		entity     string
		stored     string
		wantStatus int
		wantBody   string
	}{
		{"unconfigured entity reads as no override, not a 404", "crm", "", http.StatusOK, `{"field":null,"steps":null}`},
		{"configured entity", "crm", `{"field":"status","steps":["won","lost"]}`, http.StatusOK, `{"field":"status","steps":["won","lost"]}`},
		{"unparsable stored value degrades to no override", "crm", "{not json", http.StatusOK, `{"field":null,"steps":null}`},
		{"invalid stored value degrades to no override", "crm", `{"field":"Bad Field","steps":null}`, http.StatusOK, `{"field":null,"steps":null}`},
		{"junk entity rejected", "../../etc", "", http.StatusBadRequest, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			if tt.stored != "" {
				store.values = map[string]string{ViewStatusBarKey(tt.entity): tt.stored}
			}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.GetStatusBarSettings, http.MethodGet,
				"/settings/views/"+tt.entity+"/status_bar", "", identity, "entity", tt.entity)
			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus == http.StatusOK && strings.TrimSpace(rec.Body.String()) != tt.wantBody {
				t.Errorf("body = %s, want %s", rec.Body.String(), tt.wantBody)
			}
		})
	}
}

func TestPutStatusBarSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	steps := make([]string, maxStatusBarSteps+1)
	for i := range steps {
		steps[i] = `"s` + strconv.Itoa(i) + `"`
	}
	many := "[" + strings.Join(steps, ",") + "]"

	tests := []struct {
		name       string
		entity     string
		body       string
		wantStatus int
		wantValue  string
	}{
		{"field and steps", "crm", `{"field":"status","steps":["incoming","won"]}`, http.StatusNoContent, `{"field":"status","steps":["incoming","won"]}`},
		{"clear override", "crm", `{"field":null,"steps":null}`, http.StatusNoContent, `{"field":null,"steps":null}`},
		{"empty field and steps mean no override", "crm", `{"field":"","steps":[]}`, http.StatusNoContent, `{"field":null,"steps":null}`},
		{"field not a column name", "crm", `{"field":"Status; DROP","steps":null}`, http.StatusBadRequest, ""},
		{"duplicate step", "crm", `{"field":"status","steps":["won","won"]}`, http.StatusBadRequest, ""},
		{"empty step", "crm", `{"field":"status","steps":[""]}`, http.StatusBadRequest, ""},
		{"too many steps", "crm", `{"field":"status","steps":` + many + `}`, http.StatusBadRequest, ""},
		{"junk entity rejected", "../../etc", `{}`, http.StatusBadRequest, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &stubStore{}
			h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
			rec := serveWithParam(t, h.PutStatusBarSettings, http.MethodPut,
				"/settings/views/"+tt.entity+"/status_bar", tt.body, identity, "entity", tt.entity)
			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if store.setCalled != (tt.wantValue != "") {
				t.Fatalf("setCalled = %v", store.setCalled)
			}
			if tt.wantValue == "" {
				return
			}
			if store.gotTenant != identity.TenantID || store.gotKey != ViewStatusBarKey(tt.entity) {
				t.Errorf("stored under tenant %s key %q", store.gotTenant, store.gotKey)
			}
			if store.gotValue != tt.wantValue {
				t.Errorf("value = %s, want %s", store.gotValue, tt.wantValue)
			}
		})
	}
}

// ── GET|PUT /settings/accounts, GET /me/preferences failure paths ────────────

func TestAccountsSettings(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}

	t.Run("unset reads false, a saved value reads back", func(t *testing.T) {
		store := &stubStore{}
		h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
		rec := serve(t, h.GetAccountsSettings, http.MethodGet, "/settings/accounts", "", identity)
		if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"username_at_format":false}` {
			t.Fatalf("unset = %d %s", rec.Code, rec.Body.String())
		}
		rec = serve(t, h.PutAccountsSettings, http.MethodPut, "/settings/accounts", `{"username_at_format":true}`, identity)
		if rec.Code != http.StatusOK || store.gotKey != AccountsUsernameAtFormatKey || store.gotValue != `{"username_at_format":true}` {
			t.Fatalf("put = %d, stored %q=%q", rec.Code, store.gotKey, store.gotValue)
		}
		store.values = map[string]string{AccountsUsernameAtFormatKey: store.gotValue}
		rec = serve(t, h.GetAccountsSettings, http.MethodGet, "/settings/accounts", "", identity)
		if strings.TrimSpace(rec.Body.String()) != `{"username_at_format":true}` {
			t.Errorf("after put = %s", rec.Body.String())
		}
		// The preferences carry it too.
		rec = serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)
		if !strings.Contains(rec.Body.String(), `"username_at_format":true`) {
			t.Errorf("preferences = %s", rec.Body.String())
		}
	})

	t.Run("an unreadable stored value reads false", func(t *testing.T) {
		h := NewHandler(&stubUsers{}, &stubStore{values: map[string]string{AccountsUsernameAtFormatKey: "{nope"}}, &stubCompanies{}, "development")
		rec := serve(t, h.GetAccountsSettings, http.MethodGet, "/settings/accounts", "", identity)
		if strings.TrimSpace(rec.Body.String()) != `{"username_at_format":false}` {
			t.Errorf("unreadable = %s", rec.Body.String())
		}
	})

	failures := []struct {
		name      string
		handler   func(h *Handler) echo.HandlerFunc
		method    string
		body      string
		users     *stubUsers
		store     *stubStore
		companies *stubCompanies
		want      int
	}{
		{"put: malformed body", func(h *Handler) echo.HandlerFunc { return h.PutAccountsSettings }, http.MethodPut, "{", &stubUsers{}, &stubStore{}, &stubCompanies{}, http.StatusBadRequest},
		{"put: no active company", func(h *Handler) echo.HandlerFunc { return h.PutAccountsSettings }, http.MethodPut, `{}`, &stubUsers{}, &stubStore{}, &stubCompanies{resolveErr: errors.New("db down")}, http.StatusInternalServerError},
		{"put: store refuses", func(h *Handler) echo.HandlerFunc { return h.PutAccountsSettings }, http.MethodPut, `{}`, &stubUsers{}, &stubStore{setErr: errors.New("db down")}, &stubCompanies{}, http.StatusInternalServerError},
		{"get: no active company", func(h *Handler) echo.HandlerFunc { return h.GetAccountsSettings }, http.MethodGet, "", &stubUsers{}, &stubStore{}, &stubCompanies{resolveErr: errors.New("db down")}, http.StatusInternalServerError},
		{"get: store fails", func(h *Handler) echo.HandlerFunc { return h.GetAccountsSettings }, http.MethodGet, "", &stubUsers{}, &stubStore{getErr: errors.New("db down")}, &stubCompanies{}, http.StatusInternalServerError},
		{"preferences: account gone", func(h *Handler) echo.HandlerFunc { return h.GetMyPreferences }, http.MethodGet, "", &stubUsers{findErr: orm.ErrNotFound}, &stubStore{}, &stubCompanies{}, http.StatusUnauthorized},
		{"preferences: user lookup fails", func(h *Handler) echo.HandlerFunc { return h.GetMyPreferences }, http.MethodGet, "", &stubUsers{findErr: errors.New("db down")}, &stubStore{}, &stubCompanies{}, http.StatusInternalServerError},
		{"preferences: no active company", func(h *Handler) echo.HandlerFunc { return h.GetMyPreferences }, http.MethodGet, "", &stubUsers{}, &stubStore{}, &stubCompanies{resolveErr: errors.New("db down")}, http.StatusInternalServerError},
		{"preferences: store fails", func(h *Handler) echo.HandlerFunc { return h.GetMyPreferences }, http.MethodGet, "", &stubUsers{}, &stubStore{getErr: errors.New("db down")}, &stubCompanies{}, http.StatusInternalServerError},
	}
	for _, tt := range failures {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(tt.users, tt.store, tt.companies, "development")
			if rec := serve(t, tt.handler(h), tt.method, "/", tt.body, identity); rec.Code != tt.want {
				t.Errorf("status = %d, want %d (%s)", rec.Code, tt.want, rec.Body.String())
			}
		})
	}
}

func TestGetMyPreferences_HasAvatar(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	yes := true
	for _, tc := range []struct {
		avatar *bool
		want   bool
	}{{nil, false}, {&yes, true}} {
		h := NewHandler(&stubUsers{user: auth.Users{Avatar: tc.avatar}}, &stubStore{}, &stubCompanies{}, "development")
		rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)
		var resp map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp["has_avatar"] != tc.want {
			t.Errorf("has_avatar = %v, want %v", resp["has_avatar"], tc.want)
		}
	}
}

// ── menu_order (home menu tile order, #109) ───────────────────────────────────

func TestGetMyPreferences_MenuOrder(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	tests := []struct {
		name   string
		stored *string
		want   []any
	}{
		{name: "stored order", stored: new(`["a","settings"]`), want: []any{"a", "settings"}},
		{name: "unset reads as empty", stored: nil, want: []any{}},
		{name: "corrupt reads as empty", stored: new("{"), want: []any{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewHandler(&stubUsers{user: auth.Users{MenuOrder: tt.stored}}, &stubStore{}, &stubCompanies{}, "development")
			rec := serve(t, h.GetMyPreferences, http.MethodGet, "/me/preferences", "", identity)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d; body = %s", rec.Code, rec.Body.String())
			}
			var resp map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(resp["menu_order"], tt.want) {
				t.Errorf("menu_order = %#v, want %#v", resp["menu_order"], tt.want)
			}
		})
	}
}

func TestPutMyPreferences_MenuOrder(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	many := make([]string, 101)
	for i := range many {
		many[i] = fmt.Sprintf(`"m%d"`, i)
	}
	tests := []struct {
		name        string
		body        string
		wantStatus  int
		wantMenu    bool
		wantOrder   *string
		wantLocale  bool
		wantCompany bool
	}{
		{name: "order alone leaves the locale untouched", body: `{"menu_order":["crm","settings"]}`, wantStatus: http.StatusNoContent, wantMenu: true, wantOrder: new(`["crm","settings"]`)},
		{name: "company alone leaves the locale untouched", body: `{"active_company_id":"` + defaultStubCompanyID.String() + `"}`, wantStatus: http.StatusNoContent, wantCompany: true},
		{name: "null resets", body: `{"menu_order":null}`, wantStatus: http.StatusNoContent, wantMenu: true},
		{name: "empty resets", body: `{"menu_order":[]}`, wantStatus: http.StatusNoContent, wantMenu: true},
		{name: "locale and order together", body: `{"preferred_locale":"fr","menu_order":["crm"]}`, wantStatus: http.StatusNoContent, wantMenu: true, wantOrder: new(`["crm"]`), wantLocale: true},
		{name: "duplicate rejected", body: `{"menu_order":["crm","crm"]}`, wantStatus: http.StatusBadRequest},
		{name: "bad name rejected", body: `{"menu_order":["Bad!"]}`, wantStatus: http.StatusBadRequest},
		{name: "not a list rejected", body: `{"menu_order":"crm"}`, wantStatus: http.StatusBadRequest},
		{name: "too many rejected", body: `{"menu_order":[` + strings.Join(many, ",") + `]}`, wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			users := &stubUsers{}
			companies := &stubCompanies{byID: map[uuid.UUID]company.Company{defaultStubCompanyID: {}}}
			h := NewHandler(users, &stubStore{}, companies, "development")
			rec := serve(t, h.PutMyPreferences, http.MethodPut, "/me/preferences", tt.body, identity)
			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if users.setMenuCalled != tt.wantMenu || users.setCalled != tt.wantLocale || users.setActiveCalled != tt.wantCompany {
				t.Fatalf("menu/locale/company called = %v/%v/%v, want %v/%v/%v",
					users.setMenuCalled, users.setCalled, users.setActiveCalled, tt.wantMenu, tt.wantLocale, tt.wantCompany)
			}
			if !reflect.DeepEqual(users.gotMenuOrder, tt.wantOrder) {
				t.Errorf("stored order = %v, want %v", users.gotMenuOrder, tt.wantOrder)
			}
		})
	}
}
