package reports

import (
	"context"
	"core/internal/httperr"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"core/internal/auth"
	"core/internal/pictures"
	"core/orm"

	"github.com/labstack/echo/v5"
)

// printTokenTTL is how long the signed token embedded in a print URL stays
// valid — long enough for pdf-service to navigate and print, short enough
// that a logged or leaked URL isn't a standing session credential
// (docs/adr/ADR-010's "short-lived signed token" decision).
const printTokenTTL = 60 * time.Second

// permissionSource is the call-site interface the handler needs from the
// permission repository — *auth.PermissionRepository satisfies it.
type permissionSource interface {
	Has(ctx context.Context, roles []string, required string) (bool, error)
	ForRoles(ctx context.Context, roles []string) ([]string, error)
}

// tokenIssuer is the call-site interface the handler needs to mint the
// print URL's token — *auth.TokenService satisfies it.
type tokenIssuer interface {
	IssueAccessWithTTL(user auth.Users, roles []string, groups []string, permissions []string, ttl time.Duration) (string, error)
}

type Handler struct {
	renderer     PDFRenderer
	objects      pictures.ObjectStore
	tokens       tokenIssuer
	permissions  permissionSource
	frontendBase string
	archive      *orm.Repository[ReportArchive] // nil = no archiving (WithArchive)
}

// NewHandler constructs the reports Handler. frontendBase is core-front's
// internal address (e.g. http://core-front:3000) — Go otherwise has no
// reason to know it, since every OTHER data flow goes frontend-to-backend.
func NewHandler(renderer PDFRenderer, objects pictures.ObjectStore, tokens tokenIssuer, permissions permissionSource, frontendBase string) *Handler {
	return &Handler{
		renderer:     renderer,
		objects:      objects,
		tokens:       tokens,
		permissions:  permissions,
		frontendBase: strings.TrimSuffix(frontendBase, "/"),
	}
}

// GeneratePDF handles POST /api/v1/reports/:name/:id/pdf.
//
// Mounted behind jwtMw ONLY (main.go) — deliberately NOT the generic
// PermissionMiddleware. :name sits immediately after the route's first
// static segment ("reports"), so PermissionMiddleware's route-pattern-only
// derivation would see just that one segment and yield the coarse
// "reports:reports:write", never a report-specific permission — it has no
// way to see :name's RUNTIME value, only the compiled Echo pattern. The
// fine-grained report:<name>:read check happens here instead, against the
// actual requested report.
func (h *Handler) GeneratePDF(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	name := c.Param("name")
	recordID := c.Param("id")
	if name == "" || recordID == "" {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "name and id are required.")
	}

	pdf, err := h.render(ctx, identity, name, recordID)
	if errors.Is(err, ErrForbidden) {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Insufficient permissions.")
	}
	if errors.Is(err, ErrRenderFailed) {
		return httperr.Write(c, http.StatusBadGateway, "RENDER_FAILED", "Could not generate the report.")
	}
	if err != nil {
		return err
	}

	key, err := h.keep(ctx, identity.TenantID, identity.UserID, name, recordID, pdf)
	if err != nil {
		return err
	}

	return c.JSON(http.StatusCreated, map[string]string{
		"download_url": "/api/v1/reports/pdf?key=" + url.QueryEscape(key),
	})
}

// ErrForbidden: the caller lacks report:<name>:read.
var ErrForbidden = errors.New("reports: insufficient permissions")

// ErrRenderFailed: the PDF renderer (pdf-service, over HTTP or NATS) failed.
var ErrRenderFailed = errors.New("reports: render failed")

// Render renders one record's report to PDF bytes as identity — the same
// report:<name>:read check and short-lived print token GeneratePDF uses, but
// nothing stored — unless name is in PersistedReports, whose every output is
// archived: for a backend flow that needs the bytes themselves (e.g. sale's
// quote/invoice Send, which attaches the PDF to an email).
func (h *Handler) Render(ctx context.Context, identity auth.Identity, name, recordID string) ([]byte, error) {
	pdf, err := h.render(ctx, identity, name, recordID)
	if err != nil || h.archive == nil || !PersistedReports[name] {
		return pdf, err
	}
	if _, err := h.keep(ctx, identity.TenantID, identity.UserID, name, recordID, pdf); err != nil {
		return nil, err
	}
	return pdf, nil
}

func (h *Handler) render(ctx context.Context, identity auth.Identity, name, recordID string) ([]byte, error) {
	required := "report:" + name + ":read"
	allowed, err := h.permissions.Has(ctx, identity.Roles, required)
	if err != nil {
		return nil, fmt.Errorf("reports: check permission: %w", err)
	}
	if !allowed {
		return nil, ErrForbidden
	}

	// Re-derive permissions from the DB — never trust a caller-supplied claim —
	// to embed in the short-lived token, exactly what Login/Refresh already do
	// for a full session token, just at a much shorter TTL.
	perms, err := h.permissions.ForRoles(ctx, identity.Roles)
	if err != nil {
		return nil, fmt.Errorf("reports: resolve permissions: %w", err)
	}
	user := auth.Users{ID: identity.UserID, TenantID: identity.TenantID}
	token, err := h.tokens.IssueAccessWithTTL(user, identity.Roles, identity.Groups, perms, printTokenTTL)
	if err != nil {
		return nil, fmt.Errorf("reports: issue print token: %w", err)
	}

	printURL := fmt.Sprintf("%s/print/report/%s/%s?token=%s",
		h.frontendBase, url.PathEscape(name), url.PathEscape(recordID), url.QueryEscape(token))

	pdf, err := h.renderer.Render(ctx, printURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrRenderFailed, err)
	}
	return pdf, nil
}

// DownloadPDF handles GET /api/v1/reports/pdf?key=... — streams a
// previously generated report back. Mounted behind jwtMw + permMw: this is
// a flat route with no path params, so PermissionMiddleware correctly
// derives reports:pdf:read from it. The fine-grained report:<name>:read
// check already happened once, at generation time — downloading an object
// you hold the key to needs only tenant membership plus this coarser read
// grant, the same posture internal/pictures' Get takes (it doesn't re-check
// the anchor's own write permission either).
func (h *Handler) DownloadPDF(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	key := c.QueryParam("key")
	tenantPrefix := "reports/" + identity.TenantID.String() + "/"
	if key == "" || !strings.HasPrefix(key, tenantPrefix) {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such report.")
	}

	body, contentType, err := h.objects.Get(ctx, key)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such report.")
	}
	defer func() { _ = body.Close() }()
	if contentType == "" {
		contentType = "application/pdf"
	}
	return c.Stream(http.StatusOK, contentType, body)
}
