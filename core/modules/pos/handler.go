package pos

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"core/internal/auth"
	"core/internal/payment"
	"core/orm"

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
		_, err := tx.Exec(ctx, `INSERT INTO pos_market_secret (tenant_id, market_id, salt, iterations, hash) VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (market_id) DO UPDATE SET salt=EXCLUDED.salt, iterations=EXCLUDED.iterations, hash=EXCLUDED.hash, updated_at=now()`,
			tenant, id, s.Salt, s.Iterations, s.Hash)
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

type bootTax struct {
	Kind   string  `json:"kind"`
	Rate   float64 `json:"rate"`
	Amount float64 `json:"amount"`
}

type bootVariant struct {
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	UnitPrice *float64  `json:"unit_price"`
	TaxRate   *float64  `json:"tax_rate"`
	Picture   bool      `json:"picture"`
}

type bootProduct struct {
	ID        uuid.UUID     `json:"id"`
	Name      string        `json:"name"`
	Reference string        `json:"reference"`
	Picture   bool          `json:"picture"`
	UnitPrice float64       `json:"unit_price"`
	UOM       string        `json:"uom"`
	Taxes     []bootTax     `json:"taxes"`
	Variants  []bootVariant `json:"variants"`
}

// Bootstrap is everything a till needs to sell offline: market, password
// hash, issuer, currency and the visible catalog with its taxes.
func (h *Handler) Bootstrap(c *echo.Context) error {
	id, err := pathID(c)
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
	products, err := h.catalog(ctx, tenant)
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
	})
}

// issuer resolves the market's company, else the tenant's default one.
func (h *Handler) issuer(ctx context.Context, tenant uuid.UUID, companyID *uuid.UUID) (map[string]string, string, bool, error) {
	co := map[string]string{"name": "", "address": "", "siret": "", "vat": ""}
	currency := "EUR"
	var id uuid.UUID
	var name, street, zip, city, cur, siret, vat string
	err := h.db.QueryRow(ctx, `SELECT id, name, trim(concat_ws(' ', address_number::text, address_street)), address_zip_code, address_city,
			currency, coalesce(siret,''), coalesce(vat,'') FROM company
		WHERE tenant_id=$1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR id=$2)
		ORDER BY is_default DESC LIMIT 1`, tenant, companyID).Scan(&id, &name, &street, &zip, &city, &cur, &siret, &vat)
	if err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return co, currency, false, nil
		}
		return nil, "", false, err
	}
	co = map[string]string{"name": name, "address": strings.TrimSpace(street + ", " + zip + " " + city), "siret": siret, "vat": vat}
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

func (h *Handler) catalog(ctx context.Context, tenant uuid.UUID) ([]bootProduct, error) {
	rows, err := h.db.Query(ctx, `SELECT p.id, p.name, coalesce(p.reference,''), coalesce(p.picture,false), p.unit_price,
			coalesce(nullif(u.symbol,''), u.name, '')
		FROM product p LEFT JOIN product_uoms u ON u.id = p.uom_id
		WHERE p.tenant_id=$1 AND p.deleted_at IS NULL AND p.pos_hidden IS NOT TRUE ORDER BY p.name, p.id`, tenant)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, byID := []bootProduct{}, map[uuid.UUID]int{}
	for rows.Next() {
		p := bootProduct{Taxes: []bootTax{}, Variants: []bootVariant{}}
		if err := rows.Scan(&p.ID, &p.Name, &p.Reference, &p.Picture, &p.UnitPrice, &p.UOM); err != nil {
			return nil, err
		}
		byID[p.ID] = len(out)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return out, nil
	}
	ids := make([]uuid.UUID, 0, len(out))
	for _, p := range out {
		ids = append(ids, p.ID)
	}

	trows, err := h.db.Query(ctx, `SELECT pt.product_id, t.kind, t.rate, t.amount FROM product_tax pt
		JOIN sale_tax t ON t.id = pt.sale_tax_id AND t.tenant_id = pt.tenant_id AND t.deleted_at IS NULL
		WHERE pt.tenant_id=$1 AND pt.deleted_at IS NULL AND pt.product_id = ANY($2) ORDER BY t.name, t.id`, tenant, ids)
	if err != nil {
		return nil, err
	}
	defer trows.Close()
	for trows.Next() {
		var pid uuid.UUID
		var t bootTax
		if err := trows.Scan(&pid, &t.Kind, &t.Rate, &t.Amount); err != nil {
			return nil, err
		}
		out[byID[pid]].Taxes = append(out[byID[pid]].Taxes, t)
	}
	if err := trows.Err(); err != nil {
		return nil, err
	}

	vrows, err := h.db.Query(ctx, `SELECT product_id, id, name, unit_price, tax_rate, coalesce(picture,false) FROM product_variant
		WHERE tenant_id=$1 AND deleted_at IS NULL AND product_id = ANY($2) ORDER BY name, id`, tenant, ids)
	if err != nil {
		return nil, err
	}
	defer vrows.Close()
	for vrows.Next() {
		var pid uuid.UUID
		var v bootVariant
		if err := vrows.Scan(&pid, &v.ID, &v.Name, &v.UnitPrice, &v.TaxRate, &v.Picture); err != nil {
			return nil, err
		}
		out[byID[pid]].Variants = append(out[byID[pid]].Variants, v)
	}
	return out, vrows.Err()
}
