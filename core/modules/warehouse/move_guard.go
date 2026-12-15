package warehouse

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"time"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/httperr"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Guard holds the write rules of the stock tables.
type Guard struct {
	db        *orm.DB
	companies *company.Repository
	perms     *auth.PermissionRepository // nil: nobody is a warehouse admin
}

func NewGuard(db *orm.DB, companies *company.Repository, perms *auth.PermissionRepository) *Guard {
	return &Guard{db: db, companies: companies, perms: perms}
}

// adminPermission lets a caller manage every company's locations and shares;
// only a role holding it (or *:*:*) has it.
const adminPermission = "warehouse:locations:admin"

func (g *Guard) isAdmin(ctx context.Context) (bool, error) {
	if g.perms == nil {
		return false, nil
	}
	return g.perms.Has(ctx, auth.MustIdentity(ctx).Roles, adminPermission)
}

// ownerGate lets through only the company owning location loc (its company,
// else the tenant's default one) and admins. A location the caller neither
// owns nor sees through a share answers missing(); a shared one 403.
func (g *Guard) ownerGate(c *echo.Context, loc uuid.UUID, missing func() error) (kind string, ok bool, err error) {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	var owns, shared bool
	err = g.db.QueryRow(ctx, `SELECT l.kind, COALESCE(COALESCE(l.company_id, `+defaultCompanySQL+`) = `+ActiveCompanySQL+`, false),
		EXISTS (SELECT 1 FROM stock_location_company s WHERE s.location_id = l.id AND s.deleted_at IS NULL AND s.company_id = `+ActiveCompanySQL+`)
		FROM stock_location l WHERE l.id = $3 AND l.tenant_id = $2`, id.UserID, id.TenantID, loc).Scan(&kind, &owns, &shared)
	if errors.Is(err, orm.ErrNotFound) {
		return "", false, missing()
	}
	if err != nil {
		return "", false, fmt.Errorf("warehouse: location owner: %w", err)
	}
	if owns {
		return kind, true, nil
	}
	admin, err := g.isAdmin(ctx)
	if err != nil {
		return "", false, err
	}
	switch {
	case admin:
		return kind, true, nil
	case !shared:
		return "", false, missing()
	}
	return "", false, httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Only the company owning this location manages it.")
}

func locationNotFound(c *echo.Context) func() error {
	return func() error { return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Location not found.") }
}

// locationOr404 runs ownerGate on the :id location.
func (g *Guard) locationOr404(c *echo.Context) (string, bool, error) {
	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return "", false, locationNotFound(c)()
	}
	return g.ownerGate(c, id, locationNotFound(c))
}

func badKind(c *echo.Context) error {
	return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
		"Kind must be warehouse (markets are created by the point of sale).", []string{"kind"})
}

// OnLocationWrite wraps POST/PUT /api/v1/stock_location: kind is always
// warehouse and immutable; company_id is the creator's active company, never changed.
func (g *Guard) OnLocationWrite(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		if c.Request().Method == http.MethodPost {
			if v, ok := body["kind"]; !ok || v == nil || v == "" {
				body["kind"] = LocationWarehouse
			}
			active, err := g.companies.ResolveActive(ctx, identity.TenantID, identity.UserID)
			if err != nil {
				return err
			}
			body["company_id"] = active.ID // server-owned: always the caller's active company
		} else {
			delete(body, "company_id") // immutable: a shared company can't take ownership
		}
		if v, ok := body["kind"]; ok && v != LocationWarehouse {
			return badKind(c)
		}
		if c.Request().Method == http.MethodPut {
			kind, ok, err := g.locationOr404(c)
			if !ok {
				return err
			}
			if kind != LocationWarehouse {
				return badKind(c) // a market's kind (and row) is never edited here
			}
		}
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

// OnLocationDelete wraps DELETE /api/v1/stock_location/:id: the owner only;
// never a market (its point of sale owns it) nor a location still holding stock.
func (g *Guard) OnLocationDelete(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		kind, ok, err := g.locationOr404(c)
		if !ok {
			return err
		}
		if kind == LocationMarket {
			return httperr.Write(c, http.StatusConflict, "MARKET_LOCATION", "A point of sale's location can't be deleted.")
		}
		id, _ := echo.PathParam[uuid.UUID](c, "id")
		held, err := g.exists(c.Request().Context(), `SELECT EXISTS (SELECT 1 FROM stock_quant WHERE location_id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND quantity <> 0)`,
			id, auth.MustIdentity(c.Request().Context()).TenantID)
		if err != nil {
			return err
		}
		if held {
			return httperr.Write(c, http.StatusConflict, "LOCATION_NOT_EMPTY", "Move the stock out of this location first.")
		}
		return next(c)
	}
}

// OnLocationRestore wraps POST /api/v1/stock_location/:id/restore: the owner only.
func (g *Guard) OnLocationRestore(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		if _, ok, err := g.locationOr404(c); !ok {
			return err
		}
		return next(c)
	}
}

// OnShareWrite wraps POST/PUT/DELETE /api/v1/stock_location_company: only
// the location's owner (or an admin) shares it, with a live company of the
// tenant; a share never moves to another location.
func (g *Guard) OnShareWrite(next echo.HandlerFunc) echo.HandlerFunc {
	return g.shareGuard(next, false)
}

// OnShareRestore wraps POST /api/v1/stock_location_company/:id/restore.
func (g *Guard) OnShareRestore(next echo.HandlerFunc) echo.HandlerFunc {
	return g.shareGuard(next, true)
}

func (g *Guard) shareGuard(next echo.HandlerFunc, restore bool) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		method := c.Request().Method
		writes := !restore && (method == http.MethodPost || method == http.MethodPut)
		body := map[string]any{}
		if writes {
			var err error
			if body, err = readBody(c); err != nil {
				return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
			}
		}
		notFound := func() error { return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Share not found.") }
		missing := notFound
		var loc uuid.UUID
		if restore || method != http.MethodPost {
			id, err := echo.PathParam[uuid.UUID](c, "id")
			if err != nil {
				return notFound()
			}
			err = g.db.QueryRow(ctx, `SELECT location_id FROM stock_location_company WHERE id = $1 AND tenant_id = $2`, id, identity.TenantID).Scan(&loc)
			if errors.Is(err, orm.ErrNotFound) {
				return notFound()
			}
			if err != nil {
				return fmt.Errorf("warehouse: share: %w", err)
			}
			if v, sent := body["location_id"]; sent && v != loc.String() {
				return badLine(c, "location_id", "A share can't move to another location.")
			}
		} else {
			s, _ := body["location_id"].(string)
			var err error
			if loc, err = uuid.Parse(s); err != nil {
				return badLine(c, "location_id", "Unknown location.")
			}
			missing = func() error { return badLine(c, "location_id", "Unknown location.") }
		}
		if _, ok, err := g.ownerGate(c, loc, missing); !ok {
			return err
		}
		if _, sent := body["company_id"]; sent || method == http.MethodPost && writes {
			s, _ := body["company_id"].(string)
			ok, err := g.exists(ctx, `SELECT EXISTS (SELECT 1 FROM company WHERE id::text = $1 AND tenant_id = $2 AND deleted_at IS NULL)`, s, identity.TenantID)
			if err != nil {
				return err
			}
			if !ok {
				return badLine(c, "company_id", "Unknown company.")
			}
		}
		if writes {
			if err := writeBody(c, body); err != nil {
				return err
			}
		}
		return next(c)
	}
}

// CreateMarketLocation creates the market location of a point of sale — the
// only path that makes kind = market.
func CreateMarketLocation(ctx context.Context, ex orm.Executor, tenant uuid.UUID, company *uuid.UUID, name string) (uuid.UUID, error) {
	var id uuid.UUID
	err := ex.QueryRow(ctx, `INSERT INTO stock_location (tenant_id, name, kind, company_id, active) VALUES ($1,$2,$3,$4,true) RETURNING id`,
		tenant, name, LocationMarket, company).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("warehouse: create market location: %w", err)
	}
	return id, nil
}

// RefuseWrite answers 405 on the generic write verbs of the stock tables,
// which only validated movements may change.
func RefuseWrite(c *echo.Context) error {
	return httperr.Write(c, http.StatusMethodNotAllowed, "IMMUTABLE", "Stock changes only through validated movements.")
}

// nextMoveReference takes the next "MV-<year>-<n>" of the company's yearly
// move sequence: one atomic upsert, so concurrent creates never share one.
func nextMoveReference(ctx context.Context, ex orm.Executor, tenant, company uuid.UUID, at time.Time) (string, error) {
	var n int
	err := ex.QueryRow(ctx, `INSERT INTO warehouse_sequence (tenant_id, kind, last) VALUES ($1, $2, 1)
		ON CONFLICT (tenant_id, kind) DO UPDATE SET last = warehouse_sequence.last + 1 RETURNING last`,
		tenant, fmt.Sprintf("move:%s:%d", company, at.Year())).Scan(&n)
	if err != nil {
		return "", fmt.Errorf("warehouse: next move reference: %w", err)
	}
	return fmt.Sprintf("MV-%d-%05d", at.Year(), n), nil
}

// CheckMove applies the location rules of the move's type and the incoterm
// set; it returns field -> reason, empty when valid.
func CheckMove(m StockMove, visible func(uuid.UUID) bool) map[string]string {
	errs := map[string]string{}
	needs := func(field string, id *uuid.UUID) {
		if id == nil {
			errs[field] = "required"
		} else if !visible(*id) {
			errs[field] = "not a visible location"
		}
	}
	none := func(field string, id *uuid.UUID) {
		if id != nil {
			errs[field] = "must be empty"
		}
	}
	switch m.MoveType {
	case MoveReception:
		none("source_location_id", m.SourceLocationID)
		needs("destination_location_id", m.DestinationLocationID)
	case MoveDelivery, MoveDiscard:
		needs("source_location_id", m.SourceLocationID)
		none("destination_location_id", m.DestinationLocationID)
	case MoveRestocking:
		needs("source_location_id", m.SourceLocationID)
		needs("destination_location_id", m.DestinationLocationID)
		if m.SourceLocationID != nil && m.DestinationLocationID != nil && *m.SourceLocationID == *m.DestinationLocationID {
			errs["destination_location_id"] = "must differ from the source"
		}
	default:
		errs["move_type"] = "must be reception, delivery, discard or restocking"
	}
	if m.Incoterm != nil && *m.Incoterm != "" && !slices.Contains(Incoterms, *m.Incoterm) {
		errs["incoterm"] = "not an Incoterm 2020"
	}
	return errs
}

// moveServerOnly are set by the server alone; stripped from every body.
var moveServerOnly = []string{"status", "reference", "effective_date", "counterpart_move_id"}

var addressText = []string{"address_complement", "address_street", "address_zip_code", "address_city", "address_state", "address_country"}

// visibleLocations reads the ids of the caller's visible locations.
func (g *Guard) visibleLocations(ctx context.Context, id auth.Identity) (func(uuid.UUID) bool, error) {
	rows, err := g.db.Query(ctx, visibleLocationsSQL, id.UserID, id.TenantID)
	if err != nil {
		return nil, fmt.Errorf("warehouse: visible locations: %w", err)
	}
	defer rows.Close()
	set := map[uuid.UUID]bool{}
	for rows.Next() {
		var l uuid.UUID
		if err := rows.Scan(&l); err != nil {
			return nil, fmt.Errorf("warehouse: scan location: %w", err)
		}
		set[l] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("warehouse: visible locations: %w", err)
	}
	return func(l uuid.UUID) bool { return set[l] }, nil
}

// checkBody validates a move body (the stored move merged with the request
// on an update); a non-nil result is the already-written 422.
func (g *Guard) checkBody(c *echo.Context, id auth.Identity, body map[string]any) (bool, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return false, err
	}
	var m StockMove
	if err := json.Unmarshal(raw, &m); err != nil {
		return false, httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	visible, err := g.visibleLocations(c.Request().Context(), id)
	if err != nil {
		return false, err
	}
	errs := CheckMove(m, visible)
	if len(errs) == 0 && m.MoveType == MoveRestocking {
		ok, err := restockAllowed(c.Request().Context(), g.db, id.TenantID, *m.SourceLocationID, *m.DestinationLocationID)
		if err != nil {
			return false, err
		}
		if !ok {
			errs["destination_location_id"] = "neither owned by nor shared with the source's company"
		}
	}
	if len(errs) == 0 {
		return true, nil
	}
	fields := slices.Sorted(maps.Keys(errs))
	return false, httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid movement: check its type and locations.", fields)
}

// loadMove reads a move the caller sees, in their tenant; orm.ErrNotFound otherwise.
func (g *Guard) loadMove(ctx context.Context, id auth.Identity, moveID uuid.UUID) (StockMove, error) {
	cond, _, err := moveScope(ctx)
	if err != nil {
		return StockMove{}, err
	}
	return orm.MustRepo[StockMove](g.db).FindOne(ctx, orm.Cond("id = $1 AND tenant_id = $2", moveID, id.TenantID), cond)
}

// moveOr404 loads the :id move; ok=false means the answer is written (404) or err is set.
func (g *Guard) moveOr404(c *echo.Context, id auth.Identity) (StockMove, bool, error) {
	moveID, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return StockMove{}, false, httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Movement not found.")
	}
	m, err := g.loadMove(c.Request().Context(), id, moveID)
	if errors.Is(err, orm.ErrNotFound) {
		return m, false, httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Movement not found.")
	}
	if err != nil {
		return m, false, err
	}
	return m, true, nil
}

// unusedLocations names the location a move type doesn't use: a form may
// still hold it from before the type changed, so it is cleared, not refused.
func unusedLocations(moveType any) []string {
	switch moveType {
	case MoveReception:
		return []string{"source_location_id"}
	case MoveDelivery, MoveDiscard:
		return []string{"destination_location_id"}
	}
	return nil
}

// OnMoveCreate wraps POST /api/v1/stock_move: a new move is planned, owned by
// the caller's active company, numbered in its sequence, and valid.
func (g *Guard) OnMoveCreate(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		for _, k := range moveServerOnly {
			delete(body, k)
		}
		for _, k := range addressText {
			if v, ok := body[k]; !ok || v == nil {
				body[k] = ""
			}
		}
		for _, k := range unusedLocations(body["move_type"]) {
			body[k] = nil
		}
		if ok, err := g.checkBody(c, identity, body); !ok {
			return err
		}
		active, err := g.companies.ResolveActive(ctx, identity.TenantID, identity.UserID)
		if err != nil {
			return err
		}
		body["company_id"] = active.ID.String() // server-owned: always the caller's active company
		ref, err := nextMoveReference(ctx, g.db, identity.TenantID, active.ID, time.Now())
		if err != nil {
			return err
		}
		body["reference"], body["status"] = ref, MovePlanned
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

// OnMoveUpdate wraps PUT /api/v1/stock_move/:id: only a planned move is
// edited, its company never changes, and the merged result must stay valid.
func (g *Guard) OnMoveUpdate(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		identity := auth.MustIdentity(c.Request().Context())
		body, err := readBody(c)
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		for _, k := range moveServerOnly {
			delete(body, k)
		}
		delete(body, "company_id") // immutable after create
		stored, ok, err := g.moveOr404(c, identity)
		if !ok {
			return err
		}
		if stored.Status != MovePlanned {
			return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Only a planned movement can be edited.", []string{"status"})
		}
		raw, err := json.Marshal(stored)
		if err != nil {
			return err
		}
		var merged map[string]any
		if err := json.Unmarshal(raw, &merged); err != nil {
			return err
		}
		maps.Copy(merged, body)
		for _, k := range unusedLocations(merged["move_type"]) {
			merged[k], body[k] = nil, nil
		}
		if ok, err := g.checkBody(c, identity, merged); !ok {
			return err
		}
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

// OnMoveDelete wraps DELETE /api/v1/stock_move/:id: a done move is history (409 MOVE_DONE).
func (g *Guard) OnMoveDelete(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		stored, ok, err := g.moveOr404(c, auth.MustIdentity(c.Request().Context()))
		if !ok {
			return err
		}
		if stored.Status == MoveDone {
			return httperr.Write(c, http.StatusConflict, "MOVE_DONE", "A done movement can't be deleted.")
		}
		return next(c)
	}
}

// OnLineWrite wraps POST/PUT/DELETE of /api/v1/stock_move_line: the line's
// move (old and new) must be visible and planned, its product not a service.
func (g *Guard) OnLineWrite(next echo.HandlerFunc) echo.HandlerFunc { return g.lineGuard(next, false) }

// OnLineRestore wraps POST /api/v1/stock_move_line/:id/restore: the stored
// line's move must be visible and planned; the body is never read.
func (g *Guard) OnLineRestore(next echo.HandlerFunc) echo.HandlerFunc { return g.lineGuard(next, true) }

func (g *Guard) lineGuard(next echo.HandlerFunc, restore bool) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		method := c.Request().Method
		writes := !restore && (method == http.MethodPost || method == http.MethodPut)
		body := map[string]any{}
		if writes {
			var err error
			if body, err = readBody(c); err != nil {
				return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
			}
			delete(body, "pos_ticket_id") // the point of sale's exactly-once key, set by the server only
			if bad := badQuantities(body); len(bad) > 0 {
				return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
					"Quantities must be positive (asked) or not negative (done, packages, unit cost).", bad)
			}
		}
		var moves []string
		product, _ := body["product_id"].(string)
		variant, _ := body["variant_id"].(string)
		_, variantSent := body["variant_id"]
		if restore || method != http.MethodPost {
			lineID, err := echo.PathParam[uuid.UUID](c, "id")
			if err != nil {
				return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
			}
			cond, _, err := lineScope(ctx)
			if err != nil {
				return err
			}
			// FindAllWithDeleted: a restore targets a deleted line.
			lines, err := orm.MustRepo[StockMoveLine](g.db).FindAllWithDeleted(ctx, orm.Cond("id = $1 AND tenant_id = $2", lineID, identity.TenantID), cond)
			if err != nil {
				return err
			}
			if len(lines) == 0 {
				return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
			}
			moves = append(moves, lines[0].MoveID.String())
			if product == "" && method == http.MethodPut {
				if _, sent := body["product_id"]; !sent {
					product = lines[0].ProductID.String()
				}
			}
			if !variantSent && lines[0].VariantID != nil {
				variant = lines[0].VariantID.String()
			}
		}
		if v, ok := body["move_id"]; ok || (writes && method == http.MethodPost) {
			s, _ := v.(string)
			moves = append(moves, s)
		}
		var target StockMove // the line's (new) move: the last checked
		for _, s := range moves {
			moveID, err := uuid.Parse(s)
			if err != nil {
				return badLine(c, "move_id", "Unknown movement.")
			}
			m, err := g.loadMove(ctx, identity, moveID)
			if errors.Is(err, orm.ErrNotFound) {
				return badLine(c, "move_id", "Unknown movement.")
			}
			if err != nil {
				return err
			}
			if m.Status != MovePlanned {
				return badLine(c, "move_id", "Lines of a done or cancelled movement are read-only.")
			}
			target = m
		}
		if writes {
			productID, err := uuid.Parse(product)
			if err != nil {
				return badLine(c, "product_id", "Unknown product.")
			}
			// Available = no live company link, or one for the move's company.
			var typ string
			var available bool
			err = g.db.QueryRow(ctx, `SELECT p.type, NOT EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = p.id AND pc.deleted_at IS NULL)
				OR EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = p.id AND pc.deleted_at IS NULL AND pc.company_id = COALESCE($3, `+defaultCompanySQL+`))
				FROM product p WHERE p.id = $1 AND p.tenant_id = $2 AND p.deleted_at IS NULL`, productID, identity.TenantID, target.CompanyID).Scan(&typ, &available)
			if errors.Is(err, orm.ErrNotFound) {
				return badLine(c, "product_id", "Unknown product.")
			}
			if err != nil {
				return err
			}
			if typ == ProductService {
				return badLine(c, "product_id", "A service is never moved.")
			}
			if !available {
				return badLine(c, "product_id", "This product isn't available in the movement's company.")
			}
			if variant != "" {
				ok, err := g.exists(ctx, `SELECT EXISTS (SELECT 1 FROM product_variant WHERE id::text = $1 AND product_id = $2 AND tenant_id = $3 AND deleted_at IS NULL)`, variant, productID, identity.TenantID)
				if err != nil {
					return err
				}
				if !ok {
					return badLine(c, "variant_id", "Not a variant of this product.")
				}
			}
			if uom, _ := body["uom_id"].(string); uom != "" {
				ok, err := g.exists(ctx, `SELECT EXISTS (SELECT 1 FROM product_uoms WHERE id::text = $1 AND tenant_id = $2 AND deleted_at IS NULL)`, uom, identity.TenantID)
				if err != nil {
					return err
				}
				if !ok {
					return badLine(c, "uom_id", "Unknown unit.")
				}
			}
			if err := writeBody(c, body); err != nil {
				return err
			}
		}
		return next(c)
	}
}

// exists runs a SELECT EXISTS query.
func (g *Guard) exists(ctx context.Context, q string, args ...any) (bool, error) {
	var ok bool
	if err := g.db.QueryRow(ctx, q, args...).Scan(&ok); err != nil {
		return false, fmt.Errorf("warehouse: check: %w", err)
	}
	return ok, nil
}

func badLine(c *echo.Context, field, msg string) error {
	return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, []string{field})
}

// badQuantities names the sent fields out of range: asked_qty <= 0, or a
// negative done_qty, packages or unit_cost. Absent/null fields are not checked.
func badQuantities(body map[string]any) []string {
	var bad []string
	if v, ok := body["asked_qty"].(float64); ok && v <= 0 {
		bad = append(bad, "asked_qty")
	}
	for _, k := range []string{"done_qty", "packages", "unit_cost"} {
		if v, ok := body[k].(float64); ok && v < 0 {
			bad = append(bad, k)
		}
	}
	return bad
}
