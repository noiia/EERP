package crud

import (
	"context"
	"fmt"
	"time"

	"core/orm/internal/registry"

	"github.com/google/uuid"
)

// ListFilter carries pagination and row-filter parameters for list queries.
// Column keys in Equals/Matches MUST name registered columns — the repository
// validates them against the table meta before they touch SQL (they are
// identifiers, not bindable values). Values are always bound as parameters.
type ListFilter struct {
	Page     int
	PageSize int
	// Equals keeps rows whose column equals the value exactly (relation
	// scoping: o2m inverse lists, junction reads). Compared as text, so uuid
	// and other scalar columns filter uniformly.
	Equals map[string]string
	// Matches keeps rows whose column contains the value case-insensitively
	// (ILIKE %v%) — the autocomplete search path.
	Matches map[string]string
	// In keeps rows whose column's value is one of Values — the search
	// bar's multi-select filter (e.g. status in [open, pending]).
	In map[string][]string
	// NotIn keeps rows whose column's value is none of Values — NULL and ''
	// included (a draft-less status stays in): "not equal" with one value,
	// e.g. a Graph tile's revenue excluding draft and cancelled invoices.
	NotIn map[string][]string
	// GT/GTE/LT/LTE keep rows whose column compares against the value —
	// the search bar's number/date range filters. Compared with a
	// type-aware cast (numeric or timestamptz, from the column's GoType),
	// unlike Equals/Matches's uniform ::text cast, since lexicographic
	// text comparison is wrong for numbers and non-ISO dates. A "between"
	// is just a GTE condition and an LTE condition on the same column —
	// they AND together like any other two filters, no separate operator.
	GT, GTE, LT, LTE map[string]string
	// Empty keeps rows whose column is NULL or '' — the one condition an
	// Equals can't express (an empty filter value means "no filter"): a
	// Kanban "No status" column, a Calendar's unscheduled records.
	Empty []string
	// Geo holds the geo params (near/within/covers/inside) — see GeoFilter.
	Geo GeoFilter
	// Order sorts the page: comma-separated terms, each "[-]<column>" or
	// "[-]<column>:<table>.<label>" (a many2one sorted by its related record's
	// label — see orderClauses), with the primary key as last tiebreak so
	// consecutive pages never repeat or skip a row.
	// Empty = no ORDER BY (heap order — fine for one page, unstable to page
	// through). A near[] ordering, when present, takes precedence.
	Order string
}

// DistinctValue is one bucket from DistinctValues: a distinct value of the
// grouped column (cast to text), and how many filtered rows carry it.
type DistinctValue struct {
	Value string `json:"value"`
	Total int    `json:"total"`
}

// repoLayer is the interface Service requires from the repository layer.
// Defined at the call-site (here) per Go convention — not in the repository.
type repoLayer interface {
	FindAll(ctx context.Context, f ListFilter) ([]map[string]any, Total, error)
	FindByID(ctx context.Context, id any) (map[string]any, error)
	Create(ctx context.Context, data map[string]any) (map[string]any, error)
	Update(ctx context.Context, id any, data map[string]any) (map[string]any, error)
	Delete(ctx context.Context, id any) error
	Restore(ctx context.Context, id any) (map[string]any, error)
	DistinctValues(ctx context.Context, column string, f ListFilter) ([]DistinctValue, error)
	Aggregate(ctx context.Context, req AggregateRequest, f ListFilter) ([]AggregateRow, error)
}

// Service adds business-logic guardrails on top of the raw repository:
//   - Injects server-side values (id, created_at, updated_at) on create.
//   - Always updates updated_at on mutations.
//   - Guards Restore calls when the table has no soft-delete support.
type Service struct {
	repo repoLayer
	meta registry.TableMeta
}

// NewService constructs a Service wrapping the given repository.
func NewService(repo *Repository, meta registry.TableMeta) *Service {
	return &Service{repo: repo, meta: meta}
}

// List returns a paginated list and total count.
func (s *Service) List(ctx context.Context, f ListFilter) ([]map[string]any, Total, error) {
	return s.repo.FindAll(ctx, f)
}

// DistinctValues returns each distinct value of column (+ row count) among
// rows matching f's filters — the search bar's group-by section.
func (s *Service) DistinctValues(ctx context.Context, column string, f ListFilter) ([]DistinctValue, error) {
	return s.repo.DistinctValues(ctx, column, f)
}

// Aggregate groups the rows matching f's filters and aggregates a value over
// each group — the Graph view's server-side aggregation.
func (s *Service) Aggregate(ctx context.Context, req AggregateRequest, f ListFilter) ([]AggregateRow, error) {
	return s.repo.Aggregate(ctx, req, f)
}

// GetByID returns the row with the given id, excluding soft-deleted rows.
func (s *Service) GetByID(ctx context.Context, id any) (map[string]any, error) {
	return s.repo.FindByID(ctx, id)
}

// Create injects server-generated values and inserts a new row.
func (s *Service) Create(ctx context.Context, data map[string]any) (map[string]any, error) {
	if s.meta.HasField("id") {
		if _, exists := data["id"]; !exists {
			data["id"] = uuid.Must(uuid.NewV7())
		}
	}
	now := time.Now()
	if s.meta.HasField("created_at") {
		data["created_at"] = now
	}
	if s.meta.HasField("updated_at") {
		data["updated_at"] = now
	}

	return s.repo.Create(ctx, data)
}

// Update injects updated_at and persists the supplied fields.
func (s *Service) Update(ctx context.Context, id any, data map[string]any) (map[string]any, error) {
	if s.meta.HasField("updated_at") {
		data["updated_at"] = time.Now()
	}
	return s.repo.Update(ctx, id, data)
}

// Delete removes the row (soft or hard depending on table configuration).
func (s *Service) Delete(ctx context.Context, id any) error {
	return s.repo.Delete(ctx, id)
}

// Restore un-deletes a soft-deleted row. Returns an error immediately if the
// table does not support soft delete — callers should guard with meta.SoftDelete.
func (s *Service) Restore(ctx context.Context, id any) (map[string]any, error) {
	if !s.meta.SoftDelete {
		return nil, fmt.Errorf("service: restore: table %s does not support soft delete", s.meta.TableName)
	}
	return s.repo.Restore(ctx, id)
}

// Total is a list's row count: exact up to ExactCountLimit, beyond it the
// planner's estimate (Estimated) — see Repository.FindAll.
type Total struct {
	Rows      int
	Estimated bool
}
