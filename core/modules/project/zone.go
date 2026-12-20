package project

import (
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// ZonePalette is the pastel colors a zone may name by token; the frontend
// holds the same list (views/zone-palette.ts). Every one keeps zoneText
// readable at WCAG AA (4.5:1), the rule a custom "#rrggbb" must meet too.
var ZonePalette = map[string]string{
	"rose": "#f8c8d4", "peach": "#fbd5b5", "sand": "#f3e3a6", "mint": "#c4ead2", "sky": "#c3defa",
	"lavender": "#d6cff5", "lilac": "#ecc9ef", "sage": "#d7e3c4", "aqua": "#bfe8e8", "stone": "#e0dcd5",
}

// zoneText is the color of a zone's title drawn on its band.
const zoneText = "#1f1f1f"

var zoneKinds = map[string]bool{"info": true, "phase": true, "unavailability": true}

// luminance is the WCAG relative luminance of a "#rrggbb" color.
func luminance(hex string) float64 {
	var l float64
	for i, w := range []float64{0.2126, 0.7152, 0.0722} {
		v, _ := strconv.ParseUint(hex[1+2*i:3+2*i], 16, 8)
		c := float64(v) / 255
		if c <= 0.04045 {
			c /= 12.92
		} else {
			c = math.Pow((c+0.055)/1.055, 2.4)
		}
		l += w * c
	}
	return l
}

// contrast is the WCAG contrast ratio of two "#rrggbb" colors.
func contrast(a, b string) float64 {
	la, lb := luminance(a), luminance(b)
	if la < lb {
		la, lb = lb, la
	}
	return (la + 0.05) / (lb + 0.05)
}

// zoneDay reads the day of a date value ("2027-02-08" or a timestamp).
func zoneDay(v any) (time.Time, bool) {
	s, _ := v.(string)
	if len(s) < 10 {
		return time.Time{}, false
	}
	d, err := time.Parse("2006-01-02", s[:10])
	return d, err == nil
}

// zoneRules: a zone is the manager's; it has a name, a start on or before its
// end, a kind and a palette token or a readable custom color.
var zoneRules = managedChildRules(func(r *request, pid uuid.UUID) error {
	if r.op == opDelete {
		return nil
	}
	if r.op == opCreate && r.body["sequence"] == nil {
		var next int // a new zone goes last
		if err := r.ex.QueryRow(r.ctx, `SELECT COALESCE(max(sequence), 0) + 10 FROM project_zone
			WHERE project_id = $1 AND deleted_at IS NULL`, pid).Scan(&next); err != nil {
			return err
		}
		r.body["sequence"] = next
	}
	r.defaults(map[string]any{"kind": "info", "color": "sky", "description": ""})
	if name, _ := r.get("name").(string); strings.TrimSpace(name) == "" {
		return invalid("name", "name is required")
	}
	for k, max := range map[string]int{"name": 200, "description": 2000} {
		if s, _ := r.get(k).(string); utf8.RuneCountInString(s) > max {
			return invalid(k, k+" is longer than "+strconv.Itoa(max)+" characters")
		}
	}
	start, ok := zoneDay(r.get("date_start"))
	if !ok {
		return invalid("date_start", "date_start is required")
	}
	end, ok := zoneDay(r.get("date_end"))
	if !ok {
		return invalid("date_end", "date_end is required")
	}
	if end.Before(start) {
		return invalid("date_end", "date_end must be on or after date_start")
	}
	if kind, _ := r.get("kind").(string); !zoneKinds[kind] {
		return invalid("kind", "kind must be info, phase or unavailability")
	}
	color, _ := r.get("color").(string)
	color = strings.ToLower(strings.TrimSpace(color))
	if _, token := ZonePalette[color]; !token {
		if !hexColor.MatchString(color) {
			return invalid("color", "color must be a palette color or a #rrggbb hex color")
		}
		if contrast(color, zoneText) < 4.5 {
			return invalid("color", "color is too dark: its title would not be readable")
		}
	}
	r.body["color"] = color
	return nil
})

// ValidateZoneBody: see zoneRules.
func (h *Handler) ValidateZoneBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_zone", zoneRules)(next)
}
