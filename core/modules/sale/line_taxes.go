package sale

import (
	"context"
	"encoding/json"
	"errors"
	"io"

	"core/modules/accounting"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// A new line's taxes may be chosen before its first save: a line create (and
// the "new" line preview) takes an optional `tax_ids` — the taxes the line form
// shows, a list of ids or of {id, …} records. Present, it replaces the
// variant's taxes; absent, the line takes its variant's (variantLineTaxes). An
// existing line's taxes are its own links (sale_line_tax / quote_line_tax),
// edited one link at a time, so an update ignores `tax_ids`.

// taxRef is one tax_ids entry: an id, or a record carrying one.
type taxRef uuid.UUID

func (r *taxRef) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		id, err := uuid.Parse(s)
		*r = taxRef(id)
		return err
	}
	var rec struct {
		ID uuid.UUID `json:"id"`
	}
	if err := json.Unmarshal(b, &rec); err != nil {
		return err
	}
	*r = taxRef(rec.ID)
	return nil
}

// taxOption is a tax as the line form's Taxes field shows it.
type taxOption struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

func taxOptions(taxes []accounting.AccountTax) []taxOption {
	out := make([]taxOption, len(taxes))
	for i, t := range taxes {
		out[i] = taxOption{t.ID, t.Name}
	}
	return out
}

var errUnknownTax = errors.New("tax_ids must reference existing taxes")

// bindLine decodes a line body into line and its optional tax_ids (nil when absent).
func bindLine(c *echo.Context, line any) (*[]taxRef, error) {
	raw, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, line); err != nil {
		return nil, err
	}
	var choice struct {
		TaxIDs *[]taxRef `json:"tax_ids"`
	}
	if err := json.Unmarshal(raw, &choice); err != nil {
		return nil, err
	}
	return choice.TaxIDs, nil
}

// chosenTaxes resolves tax_ids, each once; an unknown or foreign tax is errUnknownTax.
func chosenTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, refs []taxRef) ([]accounting.AccountTax, error) {
	seen := map[uuid.UUID]bool{}
	ids := make([]uuid.UUID, 0, len(refs))
	for _, r := range refs {
		if id := uuid.UUID(r); !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	taxes, err := accounting.ResolveTaxes(ctx, ex, tenant, ids)
	if err != nil {
		return nil, err
	}
	if len(taxes) != len(ids) {
		return nil, errUnknownTax
	}
	return taxes, nil
}

// lineStartTaxes: the chosen taxes when tax_ids was sent, else the variant's.
func lineStartTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, chosen *[]taxRef, productID, variantID uuid.UUID) ([]accounting.AccountTax, error) {
	if chosen != nil {
		return chosenTaxes(ctx, ex, tenant, *chosen)
	}
	return variantLineTaxes(ctx, ex, tenant, productID, variantID)
}
