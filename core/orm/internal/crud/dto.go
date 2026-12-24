package crud

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"core/orm/access"
	"core/orm/geo"
	"core/orm/internal/registry"
)

// serverGenerated columns are injected by the server, not the client, so they are
// never treated as required-on-create. tenant_id is forced from the caller's
// authenticated identity by the repository (see tenant isolation), so — like the
// id and timestamp columns — clients must not be asked to supply it.
var serverGenerated = map[string]bool{
	"id":         true,
	"created_at": true,
	"updated_at": true,
	"deleted_at": true,
	"tenant_id":  true,
}

// ValidationError holds a list of missing required field names.
type ValidationError struct {
	Missing []string
}

func (e *ValidationError) Error() string {
	return fmt.Sprintf("missing required fields: %s", strings.Join(e.Missing, ", "))
}

// PaginatedResponse is the uniform envelope for list endpoints.
type PaginatedResponse struct {
	Data  []map[string]any `json:"data"`
	Total int              `json:"total"`
	// TotalEstimated marks Total as the planner's estimate (more than
	// ExactCountLimit rows match); absent means Total is exact.
	TotalEstimated bool `json:"total_estimated,omitempty"`
	Page           int  `json:"page"`
	PageSize       int  `json:"page_size"`
}

// DistinctResponse is the envelope for GET /api/v1/{table}?distinct=<column>
// — the search bar's group-by section.
type DistinctResponse struct {
	Values []DistinctValue `json:"values"`
}

// ValidateRequest filters body to known non-read-only fields and validates that
// all non-nullable, non-server-generated fields are present on create.
//
// Returns a clean map ready to pass to the service, or *ValidationError on error.
func ValidateRequest(meta registry.TableMeta, body map[string]any, isCreate bool) (map[string]any, error) {
	result := make(map[string]any, len(meta.Fields))
	var missing []string

	for _, f := range meta.Fields {
		if f.ReadOnly {
			continue
		}

		// Accept either the column name or the JSON name.
		val, ok := body[f.Column]
		if !ok {
			val, ok = body[f.Name]
		}

		if ok {
			if kind := geo.KindOfGoType(f.GoType); kind != geo.KindNone {
				converted, err := geoWriteValue(kind, val)
				if err != nil {
					return nil, &GeoValidationError{Field: f.Name, Err: err}
				}
				val = converted
			}
			result[f.Column] = val
		} else if isCreate && !f.Nullable && !f.Defaulted && !serverGenerated[f.Column] {
			missing = append(missing, f.Name)
		}
	}

	if len(missing) > 0 {
		return nil, &ValidationError{Missing: missing}
	}
	return result, nil
}

// BuildResponse maps a raw DB row (keyed by column name) to a response map
// keyed by FieldMeta.Name (the JSON key). Fields not in meta are silently
// dropped. A field carrying Groups is also dropped — key omitted entirely,
// never nulled, so its absence is indistinguishable from "no such field" —
// when the caller's resolved groups (core/orm/access.GroupsFromContext) don't
// intersect it. Fields with no Groups declared are unaffected: this is a
// no-op for every table that doesn't use WithFieldGroups.
func BuildResponse(ctx context.Context, meta registry.TableMeta, row map[string]any) map[string]any {
	callerGroups, _ := access.GroupsFromContext(ctx)
	scope, scoped := access.PublicScopeFromContext(ctx)
	out := make(map[string]any, len(meta.Fields))
	for _, f := range meta.Fields {
		if scoped && !scope.Allows(f.Column) {
			continue
		}
		if len(f.Groups) > 0 && !intersects(f.Groups, callerGroups) {
			continue
		}
		if val, ok := row[f.Column]; ok {
			if geo.KindOfGoType(f.GoType) != geo.KindNone && val != nil {
				gj, err := geo.GeoJSONFromDB(val)
				if err != nil {
					val = nil // undecodable: never leak raw EWKB
				} else {
					val = gj
				}
			}
			out[f.Name] = val
		}
	}
	if d, ok := row[DistanceKey]; ok {
		out[DistanceKey] = d
	}
	return out
}

// intersects reports whether need and have share at least one element.
func intersects(need, have []string) bool {
	for _, g := range need {
		if slices.Contains(have, g) {
			return true
		}
	}
	return false
}

// DistanceKey is the computed, read-only key a `near` list adds to each row.
const DistanceKey = "_distance_m"

// GeoValidationError reports an invalid geometry in a write body; the handler
// answers 422 VALIDATION_ERROR naming the field, like a missing field.
type GeoValidationError struct {
	Field string
	Err   error
}

func (e *GeoValidationError) Error() string { return e.Field + ": " + e.Err.Error() }
func (e *GeoValidationError) Unwrap() error { return e.Err }

// geoWriteValue turns a body's GeoJSON value into the EWKT text a geography
// column accepts; nil (clearing the field) passes through.
func geoWriteValue(kind geo.Kind, val any) (any, error) {
	if val == nil {
		return nil, nil
	}
	raw, err := json.Marshal(val)
	if err != nil {
		return nil, fmt.Errorf("%w: not JSON", geo.ErrInvalid)
	}
	return geo.EWKTFromGeoJSON(kind, raw)
}
