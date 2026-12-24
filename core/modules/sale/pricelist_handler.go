package sale

import (
	"context"
	"core/internal/httperr"
	"errors"
	"net/http"
	"time"

	"core/internal/auth"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// docPricing is what picks a document's price lists: its customer (nil when
// only a name was typed: general lists only) and its pricing day.
type docPricing struct {
	CustomerID *uuid.UUID
	Day        time.Time
}

// candidatesSQL loads every item of products $2 in a list that applies on $3 to
// customer $4 (or a company it belongs to). A list with no live client is
// general. NULL active/priority/min_quantity read as true/10/0.
const candidatesSQL = `
SELECT i.product_id, l.id, COALESCE(l.priority, 10), l.date_start, l.created_at,
       i.variant_id, COALESCE(i.min_quantity, 0), i.kind, i.price, i.discount_percent
  FROM price_list l
  JOIN price_list_item i ON i.price_list_id = l.id AND i.tenant_id = l.tenant_id AND i.deleted_at IS NULL
 WHERE l.tenant_id = $1 AND i.product_id = ANY($2) AND l.deleted_at IS NULL AND COALESCE(l.active, true)
   AND (l.date_start IS NULL OR (l.date_start AT TIME ZONE 'UTC')::date <= $3::date)
   AND (l.date_end IS NULL OR (l.date_end AT TIME ZONE 'UTC')::date >= $3::date)
   AND (NOT EXISTS (SELECT 1 FROM price_list_client c
                     WHERE c.price_list_id = l.id AND c.tenant_id = l.tenant_id AND c.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM price_list_client c
                    WHERE c.price_list_id = l.id AND c.tenant_id = l.tenant_id AND c.deleted_at IS NULL
                      AND (c.contact_id = $4 OR c.contact_id IN (
                           SELECT cc.company_id FROM contact_company cc
                            WHERE cc.contact_id = $4 AND cc.tenant_id = l.tenant_id AND cc.deleted_at IS NULL))))`

// priceCandidates is, by product, the price list items that may set a line's
// price on the document (pickPrice chooses).
func priceCandidates(ctx context.Context, ex orm.Executor, tenant uuid.UUID, doc docPricing, products []uuid.UUID) (map[uuid.UUID][]priceCandidate, error) {
	rows, err := ex.Query(ctx, candidatesSQL, tenant, products, doc.Day, doc.CustomerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]priceCandidate{}
	for rows.Next() {
		var product uuid.UUID
		var c priceCandidate
		if err := rows.Scan(&product, &c.ListID, &c.Priority, &c.DateStart, &c.CreatedAt,
			&c.VariantID, &c.MinQuantity, &c.Kind, &c.Price, &c.DiscountPercent); err != nil {
			return nil, err
		}
		out[product] = append(out[product], c)
	}
	return out, rows.Err()
}

// linePrice is the unit price of qty of variantID (of productID) on a
// document, and the list that set it; base when no list matches.
func linePrice(ctx context.Context, ex orm.Executor, tenant uuid.UUID, doc docPricing, productID, variantID uuid.UUID, qty, base float64) (float64, *uuid.UUID, error) {
	cands, err := priceCandidates(ctx, ex, tenant, doc, []uuid.UUID{productID})
	if err != nil {
		return 0, nil, err
	}
	price, list := pickPrice(cands[productID], variantID, qty, base)
	return price, list, nil
}

// PriceListHandler holds the price list write rules mounted in front of the
// generic CRUD routes.
type PriceListHandler struct{ db *orm.DB }

func NewPriceListHandler(db *orm.DB) *PriceListHandler { return &PriceListHandler{db: db} }

// ValidateItem refuses (422) an inconsistent price_list_item on POST/PUT.
// A PUT is checked as the stored row with the body laid over it.
func (h *PriceListHandler) ValidateItem(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return reply(c, err)
		}
		row := map[string]any{}
		if c.Request().Method == http.MethodPut {
			id, err := pathID(c)
			if err != nil {
				return reply(c, err)
			}
			var kind string
			var variant *uuid.UUID
			var product uuid.UUID
			var minQty, price, pct *float64
			err = h.db.QueryRow(ctx, `SELECT product_id, variant_id, min_quantity, kind, price, discount_percent
				FROM price_list_item WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, id, identity.TenantID).
				Scan(&product, &variant, &minQty, &kind, &price, &pct)
			if errors.Is(err, orm.ErrNotFound) {
				if err := writeBody(c, body); err != nil {
					return err
				}
				return next(c) // the generic handler answers the 404
			}
			if err != nil {
				return err
			}
			row = map[string]any{"product_id": product.String(), "variant_id": uuidOrNil(variant),
				"min_quantity": floatOrNil(minQty), "kind": kind, "price": floatOrNil(price), "discount_percent": floatOrNil(pct)}
		}
		for k, v := range body {
			row[k] = v
		}
		if msg, err := h.itemProblem(ctx, identity.TenantID, row); err != nil {
			return err
		} else if msg != "" {
			return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg)
		}
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

func (h *PriceListHandler) itemProblem(ctx context.Context, tenant uuid.UUID, row map[string]any) (string, error) {
	num := func(k string) (float64, bool) { v, ok := row[k].(float64); return v, ok }
	if v, ok := num("min_quantity"); ok && v < 0 {
		return "min_quantity must not be negative.", nil
	}
	switch row["kind"] {
	case "fixed":
		if v, ok := num("price"); !ok || v < 0 {
			return "A fixed price item needs a price of 0 or more.", nil
		}
	case "discount":
		if v, ok := num("discount_percent"); !ok || v < 0 || v > 100 {
			return "A discount item needs a discount_percent between 0 and 100.", nil
		}
	default:
		return "kind must be fixed or discount.", nil
	}
	variant, _ := row["variant_id"].(string)
	if variant == "" {
		return "", nil
	}
	product, _ := row["product_id"].(string)
	var ok bool
	err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM product_variant
		WHERE id::text = $1 AND product_id::text = $2 AND tenant_id = $3 AND deleted_at IS NULL)`, variant, product, tenant).Scan(&ok)
	if err != nil {
		return "", err
	}
	if !ok {
		return "variant_id must be a variant of the item's product.", nil
	}
	return "", nil
}

// BumpPriority runs in front of POST /price_list_client: a list getting its
// first client while still at the general default (10) moves to the client
// default (20).
func (h *PriceListHandler) BumpPriority(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return reply(c, err)
		}
		if list, _ := body["price_list_id"].(string); list != "" {
			if _, err := h.db.Exec(ctx, `UPDATE price_list l SET priority = 20
				WHERE l.id::text = $1 AND l.tenant_id = $2 AND COALESCE(l.priority, 10) = 10
				  AND NOT EXISTS (SELECT 1 FROM price_list_client c
				                   WHERE c.price_list_id = l.id AND c.tenant_id = l.tenant_id AND c.deleted_at IS NULL)`,
				list, identity.TenantID); err != nil {
				return err
			}
		}
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

func uuidOrNil(v *uuid.UUID) any {
	if v == nil {
		return nil
	}
	return v.String()
}

func floatOrNil(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

// docPricingOf builds a document's pricing inputs as of now.
func docPricingOf(customer *uuid.UUID, mode *string, delivery *time.Time, now time.Time) docPricing {
	return docPricing{CustomerID: customer, Day: pricingDay(mode, delivery, now)}
}

// priceLine sets a line's unit price and list from the document's price
// lists, the base price being what the snapshot left in *unitPrice. A nil
// executor (price lists not wired) keeps the base price.
func priceLine(ctx context.Context, ex orm.Executor, tenant uuid.UUID, doc docPricing, productID, variantID uuid.UUID, qty float64, unitPrice *float64, list **uuid.UUID) error {
	*list = nil
	if ex == nil {
		return nil
	}
	price, l, err := linePrice(ctx, ex, tenant, doc, productID, variantID, qty, *unitPrice)
	if err != nil {
		return err
	}
	*unitPrice, *list = price, l
	return nil
}
