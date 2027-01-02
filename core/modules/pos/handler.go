package pos

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"core/internal/auth"
	"core/internal/httperr"
	"core/internal/payment"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Handler serves the till's HTTP surface under /api/v1/pos.
type Handler struct {
	db        *orm.DB
	masterKey []byte
	notifier  Notifier
	// publicBaseURL is the origin the card provider calls back (site_url or
	// frontend_base_url); empty or non-https sends no return_url, polling still works.
	publicBaseURL string
	// terminal and lookup reach the card terminal providers (payment package; swapped in tests).
	terminal func(ctx context.Context, tenant uuid.UUID) (payment.RegisteredTerminal, bool, error)
	lookup   func(module string) (payment.TerminalProvider, bool)
}

func NewHandler(db *orm.DB, masterKey, publicBaseURL string) *Handler {
	return &Handler{db: db, masterKey: []byte(masterKey), publicBaseURL: publicBaseURL,
		terminal: payment.AvailableTerminal, lookup: payment.LookupTerminal}
}

// Mount registers the routes with the caller's middleware (JWT, permissions, active gate).
func (h *Handler) Mount(e *echo.Echo, mw ...echo.MiddlewareFunc) {
	g := e.Group("/api/v1/pos", mw...)
	g.PUT("/markets/:id/password", h.SetPassword)
	g.GET("/markets/:id/bootstrap", h.Bootstrap)
	g.POST("/devices", h.PostDevice)
	g.PUT("/products/:id/visibility", h.SetVisibility)
	g.PUT("/products/visibility", h.SetVisibilityBulk)
	g.POST("/sync", h.Sync)
	g.POST("/sessions/:id/close", h.CloseSession)
	g.GET("/archive", h.Archive)
	g.POST("/card_payments", h.StartCard)
	g.GET("/card_payments/:id", h.GetCard)
	g.POST("/card_payments/:id/cancel", h.CancelCard)
	g.POST("/markets/:id/readers", h.PairReader)
}

// MountPublic registers the card provider's callback on the app's public,
// rate-limited group (no JWT: the tenant comes from the row).
func (h *Handler) MountPublic(g *echo.Group) {
	g.POST("/pos/card_payments/:id/notify", h.NotifyCard)
}

// RefuseWrite answers 405 on the immutable tables' generic write verbs.
func (h *Handler) RefuseWrite(c *echo.Context) error {
	return c.JSON(http.StatusMethodNotAllowed, map[string]any{"error": map[string]string{"code": "IMMUTABLE", "message": "Stored tickets can't be changed."}})
}

func tenantOf(c *echo.Context) uuid.UUID { return auth.MustIdentity(c.Request().Context()).TenantID }

var errNotFound = echo.NewHTTPError(http.StatusNotFound, "not found")

func pathID(c *echo.Context) (uuid.UUID, error) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return uuid.Nil, errNotFound
	}
	return id, nil
}

func (h *Handler) SetPassword(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	if n := len([]rune(req.Password)); n < 4 || n > 64 {
		return echo.NewHTTPError(http.StatusUnprocessableEntity, "password must be 4 to 64 characters")
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	s := HashPassword(req.Password)
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		var ok bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pos_market WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL)`, id, tenant).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return errNotFound
		}
		_, err := orm.MustRepo[MarketSecret](tx).Upsert(ctx, MarketSecret{BaseModel: model.BaseModel{TenantID: tenant}, MarketID: id,
			Salt: s.Salt, Iterations: s.Iterations, Hash: s.Hash}, []string{"market_id"},
			"salt = EXCLUDED.salt, iterations = EXCLUDED.iterations, hash = EXCLUDED.hash, updated_at = now()")
		return err
	})
	if err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}

func (h *Handler) PostDevice(c *echo.Context) error {
	var req struct {
		Name      string `json:"name"`
		PublicKey string `json:"public_key"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len([]rune(req.Name)) > 100 {
		return echo.NewHTTPError(http.StatusUnprocessableEntity, "name is required, 100 characters at most")
	}
	d, err := h.RegisterDevice(c.Request().Context(), tenantOf(c), req.Name, req.PublicKey)
	if err != nil {
		if errors.Is(err, ErrBadPublicKey) {
			return echo.NewHTTPError(http.StatusUnprocessableEntity, err.Error())
		}
		return err
	}
	return c.JSON(http.StatusCreated, map[string]any{"id": d.ID, "code": d.Code, "genesis": d.Genesis})
}

func (h *Handler) SetVisibility(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		Hidden bool `json:"hidden"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	tag, err := h.db.Exec(c.Request().Context(), `UPDATE product SET pos_hidden=$3, updated_at=now() WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, id, tenantOf(c), req.Hidden)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	return c.NoContent(http.StatusNoContent)
}

// SetVisibilityBulk hides or shows many products in one statement: by explicit
// ids (1-500) or every live product of the tenant whose name contains search
// (case-insensitive, wildcards escaped). Answers {"updated": rows affected}.
func (h *Handler) SetVisibilityBulk(c *echo.Context) error {
	var req struct {
		Hidden bool     `json:"hidden"`
		IDs    []string `json:"ids"`
		All    *bool    `json:"all"`
		Search string   `json:"search"`
	}
	if err := c.Bind(&req); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "malformed body")
	}
	all := req.All != nil && *req.All
	if (req.IDs != nil && all) || (req.IDs == nil && !all) {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "exactly one of ids or all must be given")
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	if req.IDs != nil {
		if len(req.IDs) == 0 || len(req.IDs) > 500 {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "ids must hold 1 to 500 products")
		}
		ids := make([]uuid.UUID, len(req.IDs))
		for i, s := range req.IDs {
			id, err := uuid.Parse(s)
			if err != nil {
				return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "ids must be UUIDs")
			}
			ids[i] = id
		}
		tag, err := h.db.Exec(ctx, `UPDATE product SET pos_hidden=$1, updated_at=now() WHERE id = ANY($2) AND tenant_id=$3 AND deleted_at IS NULL`, req.Hidden, ids, tenant)
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, map[string]any{"updated": tag.RowsAffected()})
	}
	if req.Search == "" {
		tag, err := h.db.Exec(ctx, `UPDATE product SET pos_hidden=$1, updated_at=now() WHERE tenant_id=$2 AND deleted_at IS NULL`, req.Hidden, tenant)
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, map[string]any{"updated": tag.RowsAffected()})
	}
	tag, err := h.db.Exec(ctx, `UPDATE product SET pos_hidden=$1, updated_at=now() WHERE tenant_id=$2 AND deleted_at IS NULL AND name ILIKE $3 ESCAPE '\'`, req.Hidden, tenant, likeContains(req.Search))
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{"updated": tag.RowsAffected()})
}

type bootTax struct {
	ID     uuid.UUID `json:"id"`
	Kind   string    `json:"kind"`
	Rate   float64   `json:"rate"`
	Amount float64   `json:"amount"`
	Rank   int       `json:"rank"`
}

type bootVariant struct {
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	UnitPrice *float64  `json:"unit_price"`
	Taxes     []bootTax `json:"taxes"`
	Picture   bool      `json:"picture"`
}

type bootProduct struct {
	ID        uuid.UUID  `json:"id"`
	Name      string     `json:"name"`
	Reference string     `json:"reference"`
	Picture   bool       `json:"picture"`
	PictureID *uuid.UUID `json:"picture_id"`
	// PictureVersion changes when the picture is replaced (its id doesn't): the till caches pictures by it.
	PictureVersion string        `json:"picture_version"`
	UnitPrice      float64       `json:"unit_price"`
	UOM            string        `json:"uom"`
	Taxes          []bootTax     `json:"taxes"`
	Variants       []bootVariant `json:"variants"`
}

// Bootstrap is everything a till needs to sell offline: market, password
// hash, issuer, currency and the visible catalog with its taxes. With
// ?since=<synced_at of an earlier answer>, products holds only the products changed
// since then and removed the ids the till must drop (deleted or hidden), so a till
// that already has the catalog downloads only the updates.
//
// ?limit=<n> answers that catalog (whole or changes) in pages ordered by id: next is the
// ?after= of the following page, null on the last one. The till keeps the synced_at of the
// first page, so what changes during the download is in its next ?since=.
// ?search=<text> answers only the visible products whose name or reference contains it
// (limit of them, by name): how a till finds a product it hasn't downloaded yet.
func (h *Handler) Bootstrap(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var since *time.Time
	if v := c.QueryParam("since"); v != "" {
		ts, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "since must be an RFC 3339 time")
		}
		since = &ts
	}
	page, err := catalogPageOf(c)
	if err != nil {
		return err
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	var m Market
	if err := h.db.QueryRow(ctx, `SELECT id, name, company_id, reader_id, header, footer, allow_cash, allow_card, allow_check FROM pos_market
		WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, id, tenant).
		Scan(&m.ID, &m.Name, &m.CompanyID, &m.ReaderID, &m.Header, &m.Footer, &m.AllowCash, &m.AllowCard, &m.AllowCheck); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errNotFound
		}
		return err
	}
	var sec MarketSecret
	if err := h.db.QueryRow(ctx, `SELECT salt, iterations, hash FROM pos_market_secret WHERE market_id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, id, tenant).
		Scan(&sec.Salt, &sec.Iterations, &sec.Hash); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return echo.NewHTTPError(http.StatusConflict, "the market has no password yet")
		}
		return err
	}

	co, currency, taxIncluded, err := h.issuer(ctx, tenant, m.CompanyID)
	if err != nil {
		return err
	}
	// Taken before the catalog read: a change committed during it is sent again next time, never lost.
	var syncedAt time.Time
	var database string
	if err := h.db.QueryRow(ctx, `SELECT now(), current_database()`).Scan(&syncedAt, &database); err != nil {
		return err
	}
	products, removed, next, err := h.catalog(ctx, tenant, since, page)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{
		// Explicit keys: model.BaseModel has no json tags, so the struct itself would send
		// "ID" and the till (which keys its catalog cache on market.id) could never set up.
		"market": map[string]any{"id": m.ID, "name": m.Name, "company_id": m.CompanyID, "reader_id": m.ReaderID,
			"header": m.Header, "footer": m.Footer, "allow_cash": m.AllowCash, "allow_card": m.AllowCard, "allow_check": m.AllowCheck},
		"secret":       map[string]any{"salt": sec.Salt, "iterations": sec.Iterations, "hash": sec.Hash},
		"company":      co,
		"currency":     currency,
		"tax_included": taxIncluded,
		"products":     products,
		"removed":      removed,
		"next":         next,
		"synced_at":    syncedAt.UTC().Format(time.RFC3339Nano),
		// The till keeps one local store per database: a session or device of another one never leaks in.
		"database": database,
	})
}

// issuer resolves the market's company, else the tenant's default one.
func (h *Handler) issuer(ctx context.Context, tenant uuid.UUID, companyID *uuid.UUID) (map[string]string, string, bool, error) {
	co := map[string]string{"name": "", "address": "", "siret": "", "vat": "", "logo_id": "", "logo_version": ""}
	currency := "EUR"
	var id uuid.UUID
	var name, street, zip, city, cur, siret, vat, logo, logoVersion string
	// The logo is the company's picture anchor (company, id, logo); its version changes when it is replaced in place.
	err := h.db.QueryRow(ctx, `SELECT c.id, c.name, trim(concat_ws(' ', c.address_number::text, c.address_street)), c.address_zip_code, c.address_city,
			c.currency, coalesce(c.siret,''), coalesce(c.vat,''), coalesce(pic.id::text,''), coalesce(pic.updated_at::text,'') FROM company c
		LEFT JOIN picture pic ON pic.tenant_id = c.tenant_id AND pic.table_name = 'company' AND pic.record_id = c.id AND pic.field = 'logo' AND c.logo IS TRUE
		WHERE c.tenant_id=$1 AND c.deleted_at IS NULL AND ($2::uuid IS NULL OR c.id=$2)
		ORDER BY c.is_default DESC LIMIT 1`, tenant, companyID).Scan(&id, &name, &street, &zip, &city, &cur, &siret, &vat, &logo, &logoVersion)
	if err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return co, currency, false, nil
		}
		return nil, "", false, err
	}
	co = map[string]string{"name": name, "address": strings.TrimSpace(street + ", " + zip + " " + city), "siret": siret, "vat": vat,
		"logo_id": logo, "logo_version": logoVersion}
	if cur != "" {
		currency = cur
	}
	var mode string
	err = h.db.QueryRow(ctx, `SELECT value FROM app_settings WHERE tenant_id=$1 AND company_id=$2 AND key='tax.price_mode' AND deleted_at IS NULL`, tenant, id).Scan(&mode)
	if err != nil && !errors.Is(err, orm.ErrNotFound) {
		return nil, "", false, err
	}
	return co, currency, mode == "tax_included", nil
}

// catalogPage narrows a catalog read; the zero value reads it whole.
type catalogPage struct {
	after  *uuid.UUID
	limit  *int
	search string // LIKE pattern, empty = no search
}

const maxCatalogPage = 5000

func catalogPageOf(c *echo.Context) (catalogPage, error) {
	var p catalogPage
	if v := c.QueryParam("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > maxCatalogPage {
			return p, echo.NewHTTPError(http.StatusBadRequest, "limit must be 1 to 5000")
		}
		p.limit = &n
	}
	if v := c.QueryParam("after"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			return p, echo.NewHTTPError(http.StatusBadRequest, "after must be a product id")
		}
		p.after = &id
	}
	if v := c.QueryParam("search"); v != "" {
		p.search = likeContains(v)
	}
	return p, nil
}

// likeContains is the LIKE pattern (ESCAPE '\') matching any text that contains s.
func likeContains(s string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s) + "%"
}

// changedSince keeps the products of tenant $1 changed after $2. Each table is read once and the ids
// joined: a subquery per product would scan every variant for every product (minutes on 100 000).
const changedSince = `p.id IN (
	SELECT id FROM product WHERE tenant_id=$1 AND (updated_at > $2 OR deleted_at > $2)
	UNION SELECT q.id FROM product q JOIN product_uoms u ON u.id = q.uom_id WHERE q.tenant_id=$1 AND u.updated_at > $2
	UNION SELECT record_id FROM picture WHERE tenant_id=$1 AND table_name='product' AND field='picture' AND updated_at > $2
	UNION SELECT product_id FROM product_variant WHERE tenant_id=$1 AND (updated_at > $2 OR deleted_at > $2)
	UNION SELECT pt.product_id FROM account_product_tax pt JOIN account_tax t ON t.id = pt.tax_id AND t.tenant_id = pt.tenant_id
		WHERE pt.tenant_id=$1 AND greatest(pt.updated_at, pt.deleted_at, t.updated_at, t.deleted_at) > $2
	UNION SELECT v.product_id FROM variant_tax vt JOIN product_variant v ON v.id = vt.variant_id AND v.tenant_id = vt.tenant_id
		JOIN account_tax t ON t.id = vt.sale_tax_id AND t.tenant_id = vt.tenant_id
		WHERE vt.tenant_id=$1 AND greatest(vt.updated_at, vt.deleted_at, t.updated_at, t.deleted_at) > $2)`

// catalog reads the visible products, or with since the products whose own row, unit,
// variants, tax links, taxes or picture changed after it: the live visible ones come
// back whole, the others as removed ids. The last result is the id the next page starts after.
// shortcut: a hard-deleted variant or tax link leaves no timestamp, so it reaches a till only
// with its product's next change; the generic surface soft-deletes them, so it doesn't happen today.
func (h *Handler) catalog(ctx context.Context, tenant uuid.UUID, since *time.Time, page catalogPage) ([]bootProduct, []uuid.UUID, *uuid.UUID, error) {
	order := "p.name, p.id"
	if page.limit != nil && page.search == "" {
		order = "p.id" // what ?after= resumes from
	}
	which := `$2::timestamptz IS NULL AND p.deleted_at IS NULL AND p.pos_hidden IS NOT TRUE`
	if since != nil {
		which = changedSince
	}
	rows, err := h.db.Query(ctx, `SELECT p.id, p.name, coalesce(p.reference,''), coalesce(p.picture,false), p.unit_price,
			coalesce(nullif(u.symbol,''), u.name, ''), pic.id, coalesce(pic.updated_at::text,''), p.deleted_at IS NULL AND p.pos_hidden IS NOT TRUE
		FROM product p LEFT JOIN product_uoms u ON u.id = p.uom_id
		LEFT JOIN picture pic ON pic.tenant_id = p.tenant_id AND pic.table_name = 'product' AND pic.record_id = p.id AND pic.field = 'picture' AND p.picture IS TRUE
		WHERE p.tenant_id=$1 AND `+which+`
			AND ($3::uuid IS NULL OR p.id > $3)
			AND ($4::text = '' OR p.name ILIKE $4 ESCAPE '\' OR p.reference ILIKE $4 ESCAPE '\')
		ORDER BY `+order+` LIMIT $5`, tenant, since, page.after, page.search, page.limit)
	if err != nil {
		return nil, nil, nil, err
	}
	defer rows.Close()
	out, removed, byID := []bootProduct{}, []uuid.UUID{}, map[uuid.UUID]int{}
	read, last := 0, uuid.Nil
	for rows.Next() {
		p := bootProduct{Taxes: []bootTax{}, Variants: []bootVariant{}}
		var live bool
		if err := rows.Scan(&p.ID, &p.Name, &p.Reference, &p.Picture, &p.UnitPrice, &p.UOM, &p.PictureID, &p.PictureVersion, &live); err != nil {
			return nil, nil, nil, err
		}
		read, last = read+1, p.ID
		if !live {
			removed = append(removed, p.ID)
			continue
		}
		byID[p.ID] = len(out)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, nil, err
	}
	var next *uuid.UUID
	if page.limit != nil && page.search == "" && read == *page.limit {
		next = &last
	}
	if len(out) == 0 {
		return out, removed, next, nil
	}
	ids := make([]uuid.UUID, 0, len(out))
	for _, p := range out {
		ids = append(ids, p.ID)
	}

	trows, err := h.db.Query(ctx, `SELECT pt.product_id, t.id, t.kind, t.rate, t.amount, t.rank FROM account_product_tax pt
		JOIN account_tax t ON t.id = pt.tax_id AND t.tenant_id = pt.tenant_id AND t.deleted_at IS NULL
		WHERE pt.tenant_id=$1 AND pt.deleted_at IS NULL AND pt.product_id = ANY($2) ORDER BY t.name, t.id`, tenant, ids)
	if err != nil {
		return nil, nil, nil, err
	}
	defer trows.Close()
	for trows.Next() {
		var pid uuid.UUID
		var t bootTax
		if err := trows.Scan(&pid, &t.ID, &t.Kind, &t.Rate, &t.Amount, &t.Rank); err != nil {
			return nil, nil, nil, err
		}
		out[byID[pid]].Taxes = append(out[byID[pid]].Taxes, t)
	}
	if err := trows.Err(); err != nil {
		return nil, nil, nil, err
	}

	vrows, err := h.db.Query(ctx, `SELECT product_id, id, name, unit_price, coalesce(picture,false) FROM product_variant
		WHERE tenant_id=$1 AND deleted_at IS NULL AND product_id = ANY($2) ORDER BY name, id`, tenant, ids)
	if err != nil {
		return nil, nil, nil, err
	}
	defer vrows.Close()
	variants := map[uuid.UUID][2]int{} // variant id -> (product, variant) index
	for vrows.Next() {
		var pid uuid.UUID
		v := bootVariant{Taxes: []bootTax{}}
		if err := vrows.Scan(&pid, &v.ID, &v.Name, &v.UnitPrice, &v.Picture); err != nil {
			return nil, nil, nil, err
		}
		pi := byID[pid]
		out[pi].Variants = append(out[pi].Variants, v)
		variants[v.ID] = [2]int{pi, len(out[pi].Variants) - 1}
	}
	if err := vrows.Err(); err != nil {
		return nil, nil, nil, err
	}
	vrows.Close()
	// A variant's extra taxes, on top of its product's (sale's variant_tax).
	xrows, err := h.db.Query(ctx, `SELECT vt.variant_id, t.id, t.kind, t.rate, t.amount, t.rank FROM variant_tax vt
		JOIN account_tax t ON t.id = vt.sale_tax_id AND t.tenant_id = vt.tenant_id AND t.deleted_at IS NULL
		JOIN product_variant v ON v.id = vt.variant_id AND v.deleted_at IS NULL AND v.product_id = ANY($2)
		WHERE vt.tenant_id=$1 AND vt.deleted_at IS NULL ORDER BY t.name, t.id`, tenant, ids)
	if err != nil {
		return nil, nil, nil, err
	}
	defer xrows.Close()
	for xrows.Next() {
		var vid uuid.UUID
		var t bootTax
		if err := xrows.Scan(&vid, &t.ID, &t.Kind, &t.Rate, &t.Amount, &t.Rank); err != nil {
			return nil, nil, nil, err
		}
		if at, ok := variants[vid]; ok {
			v := &out[at[0]].Variants[at[1]]
			v.Taxes = append(v.Taxes, t)
		}
	}
	return out, removed, next, xrows.Err()
}
