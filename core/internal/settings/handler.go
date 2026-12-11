package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"core/internal/auth"
	"core/internal/company"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// SourceLocale is the reserved preferred_locale value that forces the source
// language even when the tenant default points at a translation. It is a user
// preference only — the tenant default expresses "source" as null/empty.
const SourceLocale = "source"

// localeTagPattern accepts BCP-47-shaped tags ("fr", "pt-BR", "zh_Hant_TW"):
// a 2–3 letter primary subtag plus up to three -/_ separated subtags. Loose on
// purpose — the frontend maps tags to shipped catalogs; this only keeps junk
// (and injection payloads) out of the column.
var localeTagPattern = regexp.MustCompile(`^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8}){0,3}$`)

// entitySlugPattern restricts the {entity} path param to the snake_case shape
// Go module route prefixes use (core-front/CLAUDE.md: "entity = the Go route
// prefix"). It only ever becomes part of an app_settings KEY, never SQL, but
// junk here would just produce an unreachable setting no frontend page could
// address.
var entitySlugPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// fieldNamePattern is the same sanity floor applied to a referenced field
// name. The backend does not know an entity's descriptor fields — Settings ->
// Views only ever offers real fields, sourced client-side from the registered
// ViewDescriptor — this just keeps junk out of the stored config.
var fieldNamePattern = entitySlugPattern

// tileIDPattern accepts client-generated tile ids (typically a UUID or a
// short random slug) — looser than entitySlugPattern since a tile id is not
// itself a DB identifier or a field name, just an opaque key inside the
// stored layout.
var tileIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// graphTileTypes is the closed set of Graph tile kinds (docs/roadmaps/
// list-view-modes.md, contracts table). Widget BODIES (the actual chart/stat
// rendering) are a Phase 5 frontend concern; the backend only ever stores and
// validates the tile's shape and type, never its `config` contents — that
// stays opaque JSON the frontend interprets per type.
var graphTileTypes = map[string]bool{"xy": true, "bar": true, "pie": true, "stat": true, "list": true}

// ── Call-site interfaces (defined here, not at implementation) ────────────────

type userPreferenceStore interface {
	FindByID(ctx context.Context, id uuid.UUID) (auth.Users, error)
	SetPreferredLocale(ctx context.Context, userID uuid.UUID, locale *string) error
	SetActiveCompany(ctx context.Context, userID uuid.UUID, companyID *uuid.UUID) error
	SetMenuOrder(ctx context.Context, userID uuid.UUID, order *string) error
}

type settingStore interface {
	Get(ctx context.Context, tenantID, companyID uuid.UUID, key string) (string, bool, error)
	Set(ctx context.Context, tenantID, companyID uuid.UUID, key, value string) error
	CloneCompanySettings(ctx context.Context, tenantID, fromCompanyID, toCompanyID uuid.UUID) error
}

// companyResolver resolves (and lazily bootstraps) the caller's active
// company, and looks one up by id for cross-tenant validation. Every
// handler below is company-scoped: settings live per-company, not per-
// tenant, since a tenant may host several (multi-company).
type companyResolver interface {
	ResolveActive(ctx context.Context, tenantID, userID uuid.UUID) (company.Company, error)
	FindByID(ctx context.Context, tenantID, id uuid.UUID) (company.Company, error)
}

// Handler serves the self-service preference endpoints and the tenant settings
// writes. Routing decides authorization: /me/* mounts behind JWT only (the
// identity scopes every query to the caller), /settings/* mounts behind the
// permission middleware as well (deriving settings:i18n:write for PUT /settings/i18n).
type Handler struct {
	users       userPreferenceStore
	store       settingStore
	companies   companyResolver
	environment string
}

// NewHandler constructs a settings Handler from its dependencies (interfaces, so tests can pass fakes).
// environment is types.Config.Environment ("development"/"production"), echoed
// back on GetMyPreferences so the frontend (which never reads the backend
// config file at runtime — core-front/CLAUDE.md's BFF boundary) can gate
// dev-only affordances like the demo-seed tool off the SAME source of truth
// the backend itself boots from, instead of its own separate env var.
func NewHandler(users userPreferenceStore, store settingStore, companies companyResolver, environment string) *Handler {
	return &Handler{users: users, store: store, companies: companies, environment: environment}
}

// ── Response / request types ──────────────────────────────────────────────────

type preferencesResponse struct {
	// Email: the caller's own account email — the closest thing to a
	// "display name" this schema has (Users carries no separate name field).
	// The top bar's "Signed in as" shows this instead of the raw user id.
	Email string `json:"email"`
	// PreferredLocale: the caller's own choice. null = inherit the tenant
	// default; "source" = force the untranslated source language.
	PreferredLocale *string `json:"preferred_locale"`
	// DefaultLocale: the tenant-wide default. null = source language.
	DefaultLocale *string `json:"default_locale"`
	// NumberFormat: the tenant-wide number display format. null = the
	// frontend's built-in default. Rides along with the preferences load so
	// one round-trip seeds every client-side format mirror.
	NumberFormat *numberFormat `json:"number_format"`
	// DateFormat: the workspace short date format (DateFormatKey). null =
	// the frontend's locale default.
	DateFormat *string `json:"date_format"`
	// ActiveCompany: the caller's current company (multi-company) — never
	// null once resolved, since ResolveActive always bootstraps one. Rides
	// along here so the top bar's company switcher needs no separate fetch.
	ActiveCompany *activeCompanyRef `json:"active_company"`
	// UsernameAtFormat: the workspace's username display format (see
	// AccountsUsernameAtFormatKey). Rides along here, same reasoning as
	// NumberFormat, so any `text/username` widget needs no separate fetch.
	UsernameAtFormat bool `json:"username_at_format"`
	// Environment: this deployment's types.Config.Environment
	// ("development"/"production") — see NewHandler's own doc comment.
	Environment string `json:"environment"`
	// UnitSystem: the active company's unit system (Settings → Units), so
	// distances (geo widgets, list Distance column) display in km or mi
	// without a settings:units:read grant.
	UnitSystem string `json:"unit_system"`
	// HasAvatar: the caller has a profile picture (users.avatar).
	HasAvatar bool `json:"has_avatar"`
	// MenuOrder: the caller's home menu tile order (module names, "settings"
	// for the Settings tile); empty = module order.
	MenuOrder []string `json:"menu_order"`
}

// menuOrderMax caps a stored menu order; a deployment has far fewer apps.
const menuOrderMax = 100

var menuNamePattern = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)

// parseMenuOrder validates a PUT's menu_order: null or [] reset it (nil),
// else at most menuOrderMax distinct module-name-shaped entries.
func parseMenuOrder(raw json.RawMessage) (*string, bool) {
	var names []string
	if err := json.Unmarshal(raw, &names); err != nil || len(names) > menuOrderMax {
		return nil, false
	}
	if len(names) == 0 {
		return nil, true
	}
	seen := make(map[string]bool, len(names))
	for _, n := range names {
		if seen[n] || !menuNamePattern.MatchString(n) {
			return nil, false
		}
		seen[n] = true
	}
	b, _ := json.Marshal(names)
	stored := string(b)
	return &stored, true
}

// activeCompanyRef is the minimal company shape callers need to render a
// switcher (name/id) plus the ONE other field widgets need app-wide without
// a separate fetch: Currency, so a `number/monetary` field (core-front's
// widgets.tsx) can format with the right symbol/code — not the full profile
// (address/phone/email, only needed by the Company settings form itself).
type activeCompanyRef struct {
	ID       uuid.UUID `json:"id"`
	Name     string    `json:"name"`
	Currency string    `json:"currency"`
}

// numberFormat is both the stored value of NumberFormatKey and the request
// body of PUT /settings/format.
type numberFormat struct {
	DecimalSeparator   string `json:"decimal_separator"`
	ThousandsSeparator string `json:"thousands_separator"`
}

// The accepted separator sets. Small on purpose: these are display characters
// injected into every rendered number, so junk stays out of the column and out
// of the UI. Thousands may be empty (no grouping); decimal may not.
var (
	decimalSeparators   = map[string]bool{".": true, ",": true}
	thousandsSeparators = map[string]bool{"": true, " ": true, "\u00a0": true, ".": true, ",": true, "'": true}
)

// ── Handlers ──────────────────────────────────────────────────────────────────

// GetMyPreferences handles GET /api/v1/me/preferences. It returns the caller's
// display-language preference alongside the tenant default so one round-trip
// resolves the effective interface language.
func (h *Handler) GetMyPreferences(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	user, err := h.users.FindByID(c.Request().Context(), identity.UserID)
	if err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			// Token valid but the account is gone — read as unauthenticated.
			return errorJSON(c, http.StatusUnauthorized, "UNAUTHENTICATED", "Authentication required.")
		}
		return fmt.Errorf("preferences: find user: %w", err)
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("preferences: resolve active company: %w", err)
	}

	defaultLocale, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, DefaultLocaleKey)
	if err != nil {
		return fmt.Errorf("preferences: read default locale: %w", err)
	}

	resp := preferencesResponse{
		Email:           user.Email,
		PreferredLocale: user.PreferredLocale,
		ActiveCompany:   &activeCompanyRef{ID: active.ID, Name: active.Name, Currency: active.Currency},
		Environment:     h.environment,
		HasAvatar:       user.Avatar != nil && *user.Avatar,
		MenuOrder:       []string{},
	}
	if user.MenuOrder != nil {
		// A corrupt stored value degrades to module order, like NumberFormat below.
		var order []string
		if json.Unmarshal([]byte(*user.MenuOrder), &order) == nil && order != nil {
			resp.MenuOrder = order
		}
	}
	if ok && defaultLocale != "" {
		resp.DefaultLocale = &defaultLocale
	}

	rawFormat, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, NumberFormatKey)
	if err != nil {
		return fmt.Errorf("preferences: read number format: %w", err)
	}
	if ok && rawFormat != "" {
		var format numberFormat
		// An unparsable stored value degrades to null (frontend default) rather
		// than failing the whole preferences load — it is display config only.
		if err := json.Unmarshal([]byte(rawFormat), &format); err == nil {
			resp.NumberFormat = &format
		}
	}

	dateFormat, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, DateFormatKey)
	if err != nil {
		return fmt.Errorf("preferences: read date format: %w", err)
	}
	if ok && DateFormats[dateFormat] {
		resp.DateFormat = &dateFormat
	}

	rawAccounts, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, AccountsUsernameAtFormatKey)
	if err != nil {
		return fmt.Errorf("preferences: read accounts settings: %w", err)
	}
	if ok {
		var accounts accountsSettings
		// Same posture as NumberFormat above: an unparsable value degrades to
		// false rather than failing the whole preferences load.
		if err := json.Unmarshal([]byte(rawAccounts), &accounts); err == nil {
			resp.UsernameAtFormat = accounts.UsernameAtFormat
		}
	}

	unitSystem, err := resolveUnitSystem(c.Request().Context(), h.store, h.companies, identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("preferences: unit system: %w", err)
	}
	resp.UnitSystem = unitSystem
	return c.JSON(http.StatusOK, resp)
}

// PutMyPreferences handles PUT /api/v1/me/preferences. The caller updates only
// their own record — the user id comes from the token, never the body.
func (h *Handler) PutMyPreferences(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	// Keys absent from the body leave their preference unchanged: the company
	// switcher sends only active_company_id, the menu only menu_order.
	var body map[string]json.RawMessage
	if err := json.NewDecoder(c.Request().Body).Decode(&body); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	var locale *string
	rawLocale, setLocale := body["preferred_locale"]
	if setLocale {
		if err := json.Unmarshal(rawLocale, &locale); err != nil {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		if locale != nil && *locale != SourceLocale && !localeTagPattern.MatchString(*locale) {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
				"preferred_locale must be null, \"source\", or a locale tag like \"fr\" or \"pt-BR\".")
		}
	}
	var activeCompanyID *uuid.UUID
	if raw, ok := body["active_company_id"]; ok {
		if err := json.Unmarshal(raw, &activeCompanyID); err != nil {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
	}
	var menuOrder *string
	rawMenu, setMenu := body["menu_order"]
	if setMenu {
		var ok bool
		if menuOrder, ok = parseMenuOrder(rawMenu); !ok {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
				"menu_order must be null or a list of at most 100 distinct module names.")
		}
	}

	if activeCompanyID != nil {
		// The real cross-tenant-switch defense: FindByID 404s (via
		// orm.ErrNotFound) for a company belonging to another tenant, the
		// same shape as one that doesn't exist at all — a malicious caller
		// learns nothing either way.
		if _, err := h.companies.FindByID(c.Request().Context(), identity.TenantID, *activeCompanyID); err != nil {
			if errors.Is(err, orm.ErrNotFound) {
				return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "active_company_id is not a company you belong to.")
			}
			return fmt.Errorf("preferences: validate active company: %w", err)
		}
	}

	writes := []struct {
		do   bool
		what string
		fn   func() error
	}{
		{setLocale, "preferred locale", func() error { return h.users.SetPreferredLocale(c.Request().Context(), identity.UserID, locale) }},
		{activeCompanyID != nil, "active company", func() error { return h.users.SetActiveCompany(c.Request().Context(), identity.UserID, activeCompanyID) }},
		{setMenu, "menu order", func() error { return h.users.SetMenuOrder(c.Request().Context(), identity.UserID, menuOrder) }},
	}
	for _, w := range writes {
		if !w.do {
			continue
		}
		if err := w.fn(); err != nil {
			if errors.Is(err, orm.ErrNotFound) {
				return errorJSON(c, http.StatusUnauthorized, "UNAUTHENTICATED", "Authentication required.")
			}
			return fmt.Errorf("preferences: set %s: %w", w.what, err)
		}
	}
	return c.NoContent(http.StatusNoContent)
}

// PutI18nSettings handles PUT /api/v1/settings/i18n — the tenant-wide default
// interface language. Mounted behind the permission middleware, which derives
// settings:i18n:write from the route.
func (h *Handler) PutI18nSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req struct {
		DefaultLocale *string `json:"default_locale"`
	}
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if req.DefaultLocale != nil && !localeTagPattern.MatchString(*req.DefaultLocale) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			"default_locale must be null or a locale tag like \"fr\" or \"pt-BR\".")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	// null is stored as "" — the tenant default has no reserved "source" value,
	// absent/empty already means the source language.
	value := ""
	if req.DefaultLocale != nil {
		value = *req.DefaultLocale
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, DefaultLocaleKey, value); err != nil {
		return fmt.Errorf("settings: set default locale: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// PutFormatSettings handles PUT /api/v1/settings/format — the tenant-wide
// number display format. Mounted behind the permission middleware, which
// derives settings:format:write from the route.
func (h *Handler) PutFormatSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req numberFormat
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if !decimalSeparators[req.DecimalSeparator] {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			`decimal_separator must be "." or ",".`)
	}
	if !thousandsSeparators[req.ThousandsSeparator] {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			`thousands_separator must be "", " ", ".", ",", "'" or a narrow space.`)
	}
	if req.DecimalSeparator == req.ThousandsSeparator {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			"decimal_separator and thousands_separator must differ.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal number format: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, NumberFormatKey, string(value)); err != nil {
		return fmt.Errorf("settings: set number format: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// viewFieldsConfig is both the stored value of a ViewFieldsKey(entity) setting
// and the request/response body of GET|PUT /settings/views/:entity/fields.
// A nil field here always means "no workspace override" — the frontend falls
// back to the entity's ViewDescriptor.viewModeDefaults (a module's own
// hardcoded default, if any) rather than a fixed disabled state; Go itself
// never sees a descriptor, so it only ever stores/returns the override.
type viewFieldsConfig struct {
	KanbanStatusField *string `json:"kanban_status_field"`
	CalendarDateField *string `json:"calendar_date_field"`
	// EnableGraphs overrides the entity's Graph mode availability. nil = no
	// override (inherit the module's own default, or disabled if it declared
	// none); non-nil forces Graph on or off regardless of that default.
	EnableGraphs *bool `json:"enable_graphs"`
	// GanttStartField/GanttEndField name the date fields a Gantt bar spans;
	// Gantt mode needs both to resolve (override or module default).
	GanttStartField *string `json:"gantt_start_field"`
	GanttEndField   *string `json:"gantt_end_field"`
}

// GetViewFieldsSettings handles GET /api/v1/settings/views/:entity/fields —
// which field, if any, the workspace has designated as entity's Kanban status
// field and Calendar date field, plus whether it overrides Graph mode
// availability (docs/roadmaps/list-view-modes.md). An unconfigured entity
// returns nulls, not a 404: it's a normal state — the frontend merges these
// nulls with the entity's own ViewDescriptor.viewModeDefaults (if any), Go
// never seeing that descriptor itself. Mounted behind the permission
// middleware, which derives settings:views:read.
func (h *Handler) GetViewFieldsSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, ViewFieldsKey(entity))
	if err != nil {
		return fmt.Errorf("settings: get view fields for %s: %w", entity, err)
	}

	var resp viewFieldsConfig
	if ok && raw != "" {
		// An unparsable stored value degrades to the empty config rather than
		// failing the read — same posture as GetMyPreferences' number format.
		_ = json.Unmarshal([]byte(raw), &resp)
	}
	return c.JSON(http.StatusOK, resp)
}

// PutViewFieldsSettings handles PUT /api/v1/settings/views/:entity/fields.
// Mounted behind the permission middleware, which derives settings:views:write
// from the route.
func (h *Handler) PutViewFieldsSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	var req viewFieldsConfig
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if req.KanbanStatusField != nil && !fieldNamePattern.MatchString(*req.KanbanStatusField) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			"kanban_status_field must be a lowercase snake_case field name.")
	}
	for name, field := range map[string]*string{
		"calendar_date_field": req.CalendarDateField,
		"gantt_start_field":   req.GanttStartField,
		"gantt_end_field":     req.GanttEndField,
	} {
		if field != nil && !fieldNamePattern.MatchString(*field) {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
				name+" must be a lowercase snake_case field name.")
		}
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal view fields for %s: %w", entity, err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, ViewFieldsKey(entity), string(value)); err != nil {
		return fmt.Errorf("settings: set view fields for %s: %w", entity, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// chatterVisibility is both the stored value of a ViewChatterKey(entity)
// setting and the request/response body of GET|PUT
// /settings/views/:entity/chatter. Enabled nil always means "no workspace
// override" — the frontend falls back to the entity's own
// ViewDescriptor.showChatter (a module's hardcoded baseline, default true),
// same posture as viewFieldsConfig.
type chatterVisibility struct {
	Enabled *bool `json:"enabled"`
}

// GetChatterSettings handles GET /api/v1/settings/views/:entity/chatter —
// whether the workspace overrides the form chatter panel's visibility for
// entity. An unconfigured entity returns {"enabled":null}, not a 404: the
// frontend merges this with the entity's own ViewDescriptor.showChatter, Go
// never seeing that descriptor itself. Mounted behind the permission
// middleware, which derives settings:views:read.
func (h *Handler) GetChatterSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, ViewChatterKey(entity))
	if err != nil {
		return fmt.Errorf("settings: get chatter visibility for %s: %w", entity, err)
	}

	var resp chatterVisibility
	if ok && raw != "" {
		// An unparsable stored value degrades to the empty config rather than
		// failing the read — same posture as GetViewFieldsSettings.
		_ = json.Unmarshal([]byte(raw), &resp)
	}
	return c.JSON(http.StatusOK, resp)
}

// PutChatterSettings handles PUT /api/v1/settings/views/:entity/chatter.
// Mounted behind the permission middleware, which derives
// settings:views:write from the route.
func (h *Handler) PutChatterSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	var req chatterVisibility
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal chatter visibility for %s: %w", entity, err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, ViewChatterKey(entity), string(value)); err != nil {
		return fmt.Errorf("settings: set chatter visibility for %s: %w", entity, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// statusBarConfig is both the stored value of a ViewStatusBarKey(entity)
// setting and the request/response body of GET|PUT
// /settings/views/:entity/status_bar. A nil Field or Steps means "no
// workspace override" for that part. Go never sees the descriptor, so it only
// checks the shape — the frontend's resolveStatusBar drops a field the form
// doesn't have and steps the field doesn't offer.
type statusBarConfig struct {
	Field *string  `json:"field"`
	Steps []string `json:"steps"`
}

// maxStatusBarSteps bounds a stored step list — a breadcrumb past a few
// dozen chips is unusable anyway.
const maxStatusBarSteps = 50

// validate normalizes an empty field or step list to "no override" and
// rejects a malformed one, naming the problem.
func (s *statusBarConfig) validate() error {
	if s.Field != nil && *s.Field == "" {
		s.Field = nil
	}
	if s.Field != nil && !entitySlugPattern.MatchString(*s.Field) {
		return errors.New("field must be a lowercase snake_case column name")
	}
	if len(s.Steps) == 0 {
		s.Steps = nil
		return nil
	}
	if len(s.Steps) > maxStatusBarSteps {
		return fmt.Errorf("at most %d steps", maxStatusBarSteps)
	}
	seen := make(map[string]bool, len(s.Steps))
	for _, step := range s.Steps {
		if step == "" || len(step) > 100 {
			return errors.New("each step must be 1 to 100 characters")
		}
		if seen[step] {
			return fmt.Errorf("step %q is listed twice", step)
		}
		seen[step] = true
	}
	return nil
}

// GetStatusBarSettings handles GET /api/v1/settings/views/:entity/status_bar —
// the workspace's override of entity's form status breadcrumb. An
// unconfigured entity returns {"field":null,"steps":null}, not a 404.
// Mounted behind the permission middleware, which derives
// settings:views:read.
func (h *Handler) GetStatusBarSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, ViewStatusBarKey(entity))
	if err != nil {
		return fmt.Errorf("settings: get status bar for %s: %w", entity, err)
	}

	var resp statusBarConfig
	if ok && raw != "" {
		// An unparsable or no-longer-valid stored value degrades to "no
		// override" rather than failing the read.
		if json.Unmarshal([]byte(raw), &resp) != nil || resp.validate() != nil {
			resp = statusBarConfig{}
		}
	}
	return c.JSON(http.StatusOK, resp)
}

// PutStatusBarSettings handles PUT /api/v1/settings/views/:entity/status_bar.
// Mounted behind the permission middleware, which derives
// settings:views:write from the route.
func (h *Handler) PutStatusBarSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	var req statusBarConfig
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if err := req.validate(); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal status bar for %s: %w", entity, err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, ViewStatusBarKey(entity), string(value)); err != nil {
		return fmt.Errorf("settings: set status bar for %s: %w", entity, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// graphTile is one tile of an entity's Graph mode layout. Coordinates are
// integer grid units — one unit is 30px on the frontend (GRID_UNIT), a
// constant the backend never needs to know. `Config` stays opaque: the
// backend stores and round-trips it without interpreting it (Phase 5's
// per-type shapes are a frontend concern).
type graphTile struct {
	ID     string          `json:"id"`
	X      int             `json:"x"`
	Y      int             `json:"y"`
	W      int             `json:"w"`
	H      int             `json:"h"`
	Type   string          `json:"type"`
	Title  *string         `json:"title,omitempty"`
	Config json.RawMessage `json:"config"`
	// Hidden is a non-destructive frontend UI toggle (hide/restore, replacing a
	// destructive remove). omitempty + Go's false zero-value means a tile stored
	// before this field existed unmarshals as visible, never silently hidden.
	Hidden bool `json:"hidden,omitempty"`
}

// graphLayout is both the stored value of a ViewGraphKey(entity) setting and
// the request/response body of GET|PUT /settings/views/:entity/graph.
type graphLayout struct {
	Tiles []graphTile `json:"tiles"`
}

// graphLayoutResponse is the GET body: the saved layout plus the entity's
// module preset (RegisterGraphPreset), if any, for "Add default graphs". Never
// stored: a PUT binds graphLayout, so a client echoing `defaults` back saves none.
type graphLayoutResponse struct {
	graphLayout
	Defaults []graphTile `json:"defaults,omitempty"`
}

// validateGraphLayout applies the shape-level checks the contracts table
// requires (id, non-negative/non-zero geometry, closed type set, duplicate
// ids) — never the tile's `config` contents, which stay opaque JSON.
func validateGraphLayout(layout graphLayout) error {
	seen := make(map[string]bool, len(layout.Tiles))
	for _, tile := range layout.Tiles {
		if !tileIDPattern.MatchString(tile.ID) {
			return fmt.Errorf("tile id %q must be 1-64 letters, digits, - or _", tile.ID)
		}
		if seen[tile.ID] {
			return fmt.Errorf("duplicate tile id %q", tile.ID)
		}
		seen[tile.ID] = true
		if tile.X < 0 || tile.Y < 0 {
			return fmt.Errorf("tile %q: x/y must be >= 0", tile.ID)
		}
		if tile.W < 1 || tile.H < 1 {
			return fmt.Errorf("tile %q: w/h must be >= 1", tile.ID)
		}
		if !graphTileTypes[tile.Type] {
			return fmt.Errorf("tile %q: type %q is not one of xy, bar, pie, stat, list", tile.ID, tile.Type)
		}
		if tile.Title != nil && len(*tile.Title) > 200 {
			return fmt.Errorf("tile %q: title exceeds 200 characters", tile.ID)
		}
	}
	return nil
}

// GetGraphLayoutSettings handles GET /api/v1/settings/views/:entity/graph —
// entity's saved Graph mode tile layout (docs/roadmaps/list-view-modes.md).
// An unconfigured entity returns an empty tile list, not a 404: a blank
// canvas is a normal state. Mounted behind the permission middleware, which
// derives settings:views:read.
func (h *Handler) GetGraphLayoutSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, ViewGraphKey(entity))
	if err != nil {
		return fmt.Errorf("settings: get graph layout for %s: %w", entity, err)
	}

	resp := graphLayoutResponse{graphLayout: graphLayout{Tiles: []graphTile{}}, Defaults: graphPreset(entity)}
	if ok && raw != "" {
		// An unparsable stored value degrades to an empty canvas rather than
		// failing the read — same posture as the view-fields/preferences reads.
		var parsed graphLayout
		if err := json.Unmarshal([]byte(raw), &parsed); err == nil {
			resp.graphLayout = parsed
			if resp.Tiles == nil {
				resp.Tiles = []graphTile{}
			}
		}
	}
	return c.JSON(http.StatusOK, resp)
}

// PutGraphLayoutSettings handles PUT /api/v1/settings/views/:entity/graph.
// Mounted behind the permission middleware, which derives
// settings:views:write from the route.
func (h *Handler) PutGraphLayoutSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	entity := c.Param("entity")
	if !entitySlugPattern.MatchString(entity) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "entity must be a lowercase snake_case identifier.")
	}

	var req graphLayout
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if err := validateGraphLayout(req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
	}
	// A tile with no config in the request body unmarshals its RawMessage as
	// nil; normalize to an empty object so every stored tile round-trips a
	// valid JSON value, never a missing key.
	for i, tile := range req.Tiles {
		if len(tile.Config) == 0 {
			req.Tiles[i].Config = json.RawMessage("{}")
		}
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal graph layout for %s: %w", entity, err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, ViewGraphKey(entity), string(value)); err != nil {
		return fmt.Errorf("settings: set graph layout for %s: %w", entity, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// pictureSize is both the stored value of PictureSizeKey/ModulePictureSizeKey
// and the request/response body of GET|PUT /settings/apps/:module/picture-size.
type pictureSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// validatePictureSize keeps junk (and pathological layout values) out of the
// column — generous bounds, since this only ever sizes a form thumbnail/box.
func validatePictureSize(s pictureSize) error {
	if s.Width < 16 || s.Width > 2000 {
		return fmt.Errorf("width must be between 16 and 2000")
	}
	if s.Height < 16 || s.Height > 2000 {
		return fmt.Errorf("height must be between 16 and 2000")
	}
	return nil
}

// pictureSizeKeyFor resolves which app_settings key a :module path segment
// addresses: the literal "base" targets the workspace-wide default
// (PictureSizeKey); any other module slug targets its own override
// (ModulePictureSizeKey). The base-vs-override MERGE is a frontend concern
// (Settings -> Apps fetches both and resolves precedence) — this handler, like
// every other settings handler in this file, only ever reads/writes ONE key.
func pictureSizeKeyFor(module string) string {
	if module == "base" {
		return PictureSizeKey
	}
	return ModulePictureSizeKey(module)
}

// GetPictureSizeSettings handles GET /api/v1/settings/apps/:module/picture-size
// — the boolean/picture widget's box size, either the workspace-wide Base
// default (module == "base") or one specific app's own override. Unset
// returns {"size": null}, not a 404: "inheriting Base" (or, for Base itself,
// "using the frontend's hardcoded default") is a normal state. Mounted behind
// the permission middleware, which derives settings:apps:read from the route.
func (h *Handler) GetPictureSizeSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	module := c.Param("module")
	if !entitySlugPattern.MatchString(module) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "module must be a lowercase snake_case identifier.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, pictureSizeKeyFor(module))
	if err != nil {
		return fmt.Errorf("settings: get picture size for %s: %w", module, err)
	}

	resp := struct {
		Size *pictureSize `json:"size"`
	}{}
	if ok && raw != "" {
		// An unparsable stored value degrades to null rather than failing the
		// read — same posture as every other settings GET in this file.
		var size pictureSize
		if err := json.Unmarshal([]byte(raw), &size); err == nil {
			resp.Size = &size
		}
	}
	return c.JSON(http.StatusOK, resp)
}

// PutPictureSizeSettings handles PUT /api/v1/settings/apps/:module/picture-size.
// {"size": null} clears the module's own value back to "" — the same
// "empty string means unset" convention PutI18nSettings already established
// for DefaultLocaleKey — so a module can revert to inheriting Base (or Base
// itself can revert to the frontend's hardcoded default) with no separate
// delete endpoint. Mounted behind the permission middleware, which derives
// settings:apps:write from the route.
func (h *Handler) PutPictureSizeSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	module := c.Param("module")
	if !entitySlugPattern.MatchString(module) {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "module must be a lowercase snake_case identifier.")
	}

	var req struct {
		Size *pictureSize `json:"size"`
	}
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	value := ""
	if req.Size != nil {
		if err := validatePictureSize(*req.Size); err != nil {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		}
		marshaled, err := json.Marshal(req.Size)
		if err != nil {
			return fmt.Errorf("settings: marshal picture size for %s: %w", module, err)
		}
		value = string(marshaled)
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, pictureSizeKeyFor(module), value); err != nil {
		return fmt.Errorf("settings: set picture size for %s: %w", module, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// reportsLayoutMaxLen bounds footer/address so a workspace can't stuff an
// unbounded blob into a value that gets stamped on every generated PDF.
const reportsLayoutMaxLen = 5000

// reportsLayout is both the stored value of ReportsLayoutKey and the
// request/response body of GET|PUT /settings/reports/layout.
type reportsLayout struct {
	Footer  string `json:"footer"`
	Address string `json:"address"`
}

// GetReportsLayoutSettings handles GET /api/v1/settings/reports/layout — the
// workspace-wide footer/address text stamped on every generated PDF report.
// Absent returns empty strings, not a 404: no letterhead configured yet is a
// normal state. Mounted behind the permission middleware, which derives
// settings:reports:read from the route.
func (h *Handler) GetReportsLayoutSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, ReportsLayoutKey)
	if err != nil {
		return fmt.Errorf("settings: get reports layout: %w", err)
	}

	var resp reportsLayout
	if ok && raw != "" {
		// An unparsable stored value degrades to the empty layout rather than
		// failing the read — same posture as every other settings GET here.
		_ = json.Unmarshal([]byte(raw), &resp)
	}
	return c.JSON(http.StatusOK, resp)
}

// PutReportsLayoutSettings handles PUT /api/v1/settings/reports/layout.
// Mounted behind the permission middleware, which derives
// settings:reports:write from the route.
func (h *Handler) PutReportsLayoutSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req reportsLayout
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if len(req.Footer) > reportsLayoutMaxLen {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("footer exceeds %d characters", reportsLayoutMaxLen))
	}
	if len(req.Address) > reportsLayoutMaxLen {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("address exceeds %d characters", reportsLayoutMaxLen))
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal reports layout: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, ReportsLayoutKey, string(value)); err != nil {
		return fmt.Errorf("settings: set reports layout: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// accountsSettings is both the stored value of AccountsUsernameAtFormatKey
// and the request/response body of GET|PUT /settings/accounts.
type accountsSettings struct {
	UsernameAtFormat bool `json:"username_at_format"`
}

// GetAccountsSettings handles GET /api/v1/settings/accounts — the
// workspace's username display format (see AccountsUsernameAtFormatKey's
// doc comment). Absent returns false, not a 404: an unconfigured workspace
// keeps rendering usernames the original way. Mounted behind the permission
// middleware, which derives settings:accounts:read from the route.
func (h *Handler) GetAccountsSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}
	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, AccountsUsernameAtFormatKey)
	if err != nil {
		return fmt.Errorf("settings: get accounts settings: %w", err)
	}

	resp := accountsSettings{}
	if ok {
		// An unparsable stored value degrades to false rather than failing the
		// read — same posture every other settings GET here takes.
		_ = json.Unmarshal([]byte(raw), &resp)
	}
	return c.JSON(http.StatusOK, resp)
}

// PutAccountsSettings handles PUT /api/v1/settings/accounts. Mounted behind
// the permission middleware, which derives settings:accounts:write from the
// route.
func (h *Handler) PutAccountsSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req accountsSettings
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}
	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal accounts settings: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, AccountsUsernameAtFormatKey, string(value)); err != nil {
		return fmt.Errorf("settings: set accounts settings: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// viewCatalogEntry is one row of GET /api/v1/views. id and name are both the
// entity's own route prefix (RoleViewPermission.Entity/internal/savedfilter.
// SavedFilter.Entity's bare-string convention) — there is no separate
// friendly label, and admins configuring role rights already read raw entity
// names elsewhere on the same form.
type viewCatalogEntry struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// GetViewCatalog handles GET /api/v1/views — the catalog backing the Role
// form's "Views" table (RoleViewPermission.Entity, a many2one in the
// frontend descriptor). Lists every entity on the generic CRUD surface
// (core/orm.ExposedRoutePrefixes), i.e. exactly what this deployment's
// compiled-in modules registered — DATA MODEL AND UI ONLY, like
// RoleViewPermission itself: this is a read-only lookup, not a writable
// resource, so no POST is mounted (a caller hitting the relation widget's
// "Create a new view" affordance gets a plain 404 through the normal error
// pipeline rather than a crash). Mounted behind the permission middleware,
// which derives views:views:read from the route.
//
// Honors search[name]= and page_size= — the SAME two query params the
// generic CRUD list endpoint reads for every other many2one's
// RelationSearchWidget (core-front's ApiClient.appendListParams). This isn't
// the generic CRUD surface (a route prefix is a bare string, not a real
// table row), so it can't reuse Repository/checkColumn — it just re-applies
// the same two params by hand over the in-memory prefix list. Without this,
// typing into this one field's autocomplete did nothing: every other
// query param was silently ignored and the full, unfiltered catalog came
// back every time.
func (h *Handler) GetViewCatalog(c *echo.Context) error {
	prefixes := orm.ExposedRoutePrefixes()
	sort.Strings(prefixes)

	if q := strings.ToLower(strings.TrimSpace(c.QueryParam("search[name]"))); q != "" {
		filtered := prefixes[:0:0]
		for _, p := range prefixes {
			if strings.Contains(strings.ToLower(p), q) {
				filtered = append(filtered, p)
			}
		}
		prefixes = filtered
	}
	if size, err := strconv.Atoi(c.QueryParam("page_size")); err == nil && size > 0 && size < len(prefixes) {
		prefixes = prefixes[:size]
	}

	data := make([]viewCatalogEntry, 0, len(prefixes))
	for _, p := range prefixes {
		data = append(data, viewCatalogEntry{ID: p, Name: p})
	}
	return c.JSON(http.StatusOK, map[string]any{"data": data, "total": len(data)})
}

// taxSettings is both the stored value of TaxPriceModeKey and the
// request/response body of GET|PUT /settings/tax.
type taxSettings struct {
	PriceMode string `json:"price_mode"`
}

// GetTaxSettings handles GET /api/v1/settings/tax — the workspace's tax
// pricing mode (see TaxPriceModeKey's doc comment). Absent returns
// TaxPriceModeExcluded, not a 404: an unconfigured workspace keeps computing
// totals the original way. Mounted behind the permission middleware, which
// derives settings:tax:read from the route.
func (h *Handler) GetTaxSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	included, err := resolveTaxIncluded(c.Request().Context(), h.store, h.companies, identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: get tax price mode: %w", err)
	}
	mode := TaxPriceModeExcluded
	if included {
		mode = TaxPriceModeIncluded
	}
	return c.JSON(http.StatusOK, taxSettings{PriceMode: mode})
}

// PutTaxSettings handles PUT /api/v1/settings/tax. Mounted behind the
// permission middleware, which derives settings:tax:write from the route.
func (h *Handler) PutTaxSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req taxSettings
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if req.PriceMode != TaxPriceModeExcluded && req.PriceMode != TaxPriceModeIncluded {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("price_mode must be %q or %q", TaxPriceModeExcluded, TaxPriceModeIncluded))
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, TaxPriceModeKey, req.PriceMode); err != nil {
		return fmt.Errorf("settings: set tax price mode: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// resolveTaxIncluded reports whether the workspace's active company has
// opted into tax-inclusive pricing (Settings -> Global settings -> Tax) —
// false (tax-exclusive, the original behavior) when unset. Takes interfaces
// (not *Handler) so ResolveTaxIncluded below can reuse it for callers
// outside this package (sale/propertymanagement's own tax computation,
// which needs the exact same effective value this package's own GET handler
// resolves) without either module depending on auth's *echo.Context plumbing.
func resolveTaxIncluded(ctx context.Context, store settingStore, companies companyResolver, tenantID, userID uuid.UUID) (bool, error) {
	active, err := companies.ResolveActive(ctx, tenantID, userID)
	if err != nil {
		return false, err
	}
	raw, ok, err := store.Get(ctx, tenantID, active.ID, TaxPriceModeKey)
	if err != nil {
		return false, err
	}
	return ok && raw == TaxPriceModeIncluded, nil
}

// ResolveTaxIncluded is resolveTaxIncluded's exported twin, taking concrete
// types so sale/propertymanagement can call it without importing this
// package's unexported interfaces.
func ResolveTaxIncluded(ctx context.Context, store *Repository, companies *company.Repository, tenantID, userID uuid.UUID) (bool, error) {
	return resolveTaxIncluded(ctx, store, companies, tenantID, userID)
}

// unitSettings is both the stored value of UnitSystemKey and the
// request/response body of GET|PUT /settings/units.
type unitSettings struct {
	System string `json:"system"`
}

// GetUnitSettings handles GET /api/v1/settings/units — the workspace's
// default unit system (see UnitSystemKey's doc comment). Absent returns
// UnitSystemMetric, not a 404: an unconfigured workspace defaults to metric.
// Mounted behind the permission middleware, which derives settings:units:read
// from the route.
func (h *Handler) GetUnitSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	system, err := resolveUnitSystem(c.Request().Context(), h.store, h.companies, identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: get unit system: %w", err)
	}
	return c.JSON(http.StatusOK, unitSettings{System: system})
}

// PutUnitSettings handles PUT /api/v1/settings/units. Mounted behind the
// permission middleware, which derives settings:units:write from the route.
func (h *Handler) PutUnitSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req unitSettings
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if req.System != UnitSystemMetric && req.System != UnitSystemImperial {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("system must be %q or %q", UnitSystemMetric, UnitSystemImperial))
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, UnitSystemKey, req.System); err != nil {
		return fmt.Errorf("settings: set unit system: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// resolveUnitSystem reports the workspace's active company's default unit
// system (Settings -> Global settings -> Units) — UnitSystemMetric when
// unset. Takes interfaces (not *Handler) so ResolveUnitSystem below can
// reuse it for callers outside this package (propertymanagement's own
// default-UOM pick), same split resolveTaxIncluded/ResolveTaxIncluded
// already establish.
func resolveUnitSystem(ctx context.Context, store settingStore, companies companyResolver, tenantID, userID uuid.UUID) (string, error) {
	active, err := companies.ResolveActive(ctx, tenantID, userID)
	if err != nil {
		return "", err
	}
	raw, ok, err := store.Get(ctx, tenantID, active.ID, UnitSystemKey)
	if err != nil {
		return "", err
	}
	if ok && raw == UnitSystemImperial {
		return UnitSystemImperial, nil
	}
	return UnitSystemMetric, nil
}

// ResolveUnitSystem is resolveUnitSystem's exported twin, taking concrete
// types so propertymanagement can call it without importing this package's
// unexported interfaces.
func ResolveUnitSystem(ctx context.Context, store *Repository, companies *company.Repository, tenantID, userID uuid.UUID) (string, error) {
	return resolveUnitSystem(ctx, store, companies, tenantID, userID)
}

// osmConnector is both the stored value of OSMConnectorKey and the
// request/response body of GET|PUT /settings/integrations/osm.
type osmConnector struct {
	Enabled   bool   `json:"enabled"`
	BaseURL   string `json:"base_url"`
	UserAgent string `json:"user_agent"`
}

// osmConnectorMaxLen bounds base_url/user_agent so a workspace can't stuff an
// unbounded string into a single key/value row — same guard reportsLayout's
// footer/address get.
const osmConnectorMaxLen = 500

// GetOSMSettings handles GET /api/v1/settings/integrations/osm — the
// workspace's OpenStreetMap/Nominatim connector config. Absent returns the
// zero value (enabled: false), not a 404: no connector configured yet is a
// normal state. Mounted behind the permission middleware, which derives
// settings:integrations:read from the route.
func (h *Handler) GetOSMSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	raw, ok, err := h.store.Get(c.Request().Context(), identity.TenantID, active.ID, OSMConnectorKey)
	if err != nil {
		return fmt.Errorf("settings: get osm connector: %w", err)
	}

	var resp osmConnector
	if ok && raw != "" {
		// An unparsable stored value degrades to the disabled connector rather
		// than failing the read — same posture as every other settings GET here.
		_ = json.Unmarshal([]byte(raw), &resp)
	}
	return c.JSON(http.StatusOK, resp)
}

// PutOSMSettings handles PUT /api/v1/settings/integrations/osm. Mounted
// behind the permission middleware, which derives settings:integrations:write
// from the route.
func (h *Handler) PutOSMSettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var req osmConnector
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if len(req.BaseURL) > osmConnectorMaxLen {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("base_url exceeds %d characters", osmConnectorMaxLen))
	}
	if len(req.UserAgent) > osmConnectorMaxLen {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("user_agent exceeds %d characters", osmConnectorMaxLen))
	}
	if req.Enabled && req.BaseURL == "" {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "base_url is required to enable the connector.")
	}

	active, err := h.companies.ResolveActive(c.Request().Context(), identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("settings: resolve active company: %w", err)
	}

	value, err := json.Marshal(req)
	if err != nil {
		return fmt.Errorf("settings: marshal osm connector: %w", err)
	}
	if err := h.store.Set(c.Request().Context(), identity.TenantID, active.ID, OSMConnectorKey, string(value)); err != nil {
		return fmt.Errorf("settings: set osm connector: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// CloneCompanySettings handles POST /api/v1/company/:id/clone-settings —
// copies every setting from the company named by :id (the source, normally
// the caller's own active company at the moment they create a new one) to
// target_company_id. Mounted behind the permission middleware, which
// derives company:company:write from the route — the same permission
// creating a company already requires. Both companies must belong to the
// caller's own tenant (the same cross-tenant-probe defense PutMyPreferences
// applies to active_company_id).
func (h *Handler) CloneCompanySettings(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	sourceID, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "id must be a UUID.")
	}
	var req struct {
		TargetCompanyID uuid.UUID `json:"target_company_id"`
	}
	if err := c.Bind(&req); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	if _, err := h.companies.FindByID(c.Request().Context(), identity.TenantID, sourceID); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "id is not a company you belong to.")
		}
		return fmt.Errorf("settings: validate clone source company: %w", err)
	}
	if _, err := h.companies.FindByID(c.Request().Context(), identity.TenantID, req.TargetCompanyID); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "target_company_id is not a company you belong to.")
		}
		return fmt.Errorf("settings: validate clone target company: %w", err)
	}

	if err := h.store.CloneCompanySettings(c.Request().Context(), identity.TenantID, sourceID, req.TargetCompanyID); err != nil {
		return fmt.Errorf("settings: clone company settings: %w", err)
	}
	return c.NoContent(http.StatusNoContent)
}

// ── helpers ───────────────────────────────────────────────────────────────────

func errorJSON(c *echo.Context, status int, code, msg string) error {
	return c.JSON(status, map[string]any{
		"error": map[string]any{
			"code":       code,
			"message":    msg,
			"request_id": c.Response().Header().Get(echo.HeaderXRequestID),
		},
	})
}
