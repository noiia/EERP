package project

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestZonePalette_ReadableAtAA(t *testing.T) {
	for token, hex := range ZonePalette {
		if !hexColor.MatchString(hex) || contrast(hex, zoneText) < 4.5 {
			t.Errorf("%s %s: contrast %.2f, want a #rrggbb ≥ 4.5", token, hex, contrast(hex, zoneText))
		}
	}
	for _, tc := range []struct {
		a, b string
		want float64
	}{{"#ffffff", "#000000", 21}, {"#000000", "#000000", 1}, {"#ffffff", "#ffffff", 1}} {
		if got := contrast(tc.a, tc.b); got < tc.want-0.01 || got > tc.want+0.01 {
			t.Errorf("contrast(%s, %s) = %.2f, want %.0f", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestZoneRules(t *testing.T) {
	f := newFixture(t)
	m, mem := uuid.New(), uuid.New()
	me, member, stranger := f.caller(m), f.caller(mem), f.caller(uuid.New())
	p, q := f.project(m, "members"), f.project(m, "everyone")
	f.member(p, mem)
	zone := func(extra map[string]any) map[string]any {
		body := map[string]any{"project_id": p, "name": "Manager currently at school", "date_start": "2027-02-08", "date_end": "2027-03-08"}
		for k, v := range extra {
			body[k] = v
		}
		return body
	}
	code, created := f.do(me, http.MethodPost, "project_zone", zone(nil))
	if code != http.StatusCreated {
		t.Fatalf("create: %d %v", code, created)
	}
	id, _ := created["id"].(string)
	path := "project_zone/" + id
	f.run(t, []writeCase{
		{"palette token", me, http.MethodPost, "project_zone", zone(map[string]any{"color": "mint", "kind": "unavailability"}), 201},
		{"one-day zone", me, http.MethodPost, "project_zone", zone(map[string]any{"date_end": "2027-02-08"}), 201},
		{"timestamps", me, http.MethodPost, "project_zone", zone(map[string]any{"date_start": "2027-05-10T00:00:00Z", "date_end": "2027-05-31T00:00:00Z"}), 201},
		{"readable custom color", me, http.MethodPost, "project_zone", zone(map[string]any{"color": "#FFE0B2"}), 201},
		{"dark custom color", me, http.MethodPost, "project_zone", zone(map[string]any{"color": "#202060"}), 422},
		{"unknown token", me, http.MethodPost, "project_zone", zone(map[string]any{"color": "red"}), 422},
		{"end before start", me, http.MethodPost, "project_zone", zone(map[string]any{"date_end": "2027-02-07"}), 422},
		{"no start", me, http.MethodPost, "project_zone", zone(map[string]any{"date_start": nil}), 422},
		{"no end", me, http.MethodPost, "project_zone", zone(map[string]any{"date_end": ""}), 422},
		{"blank name", me, http.MethodPost, "project_zone", zone(map[string]any{"name": "  "}), 422},
		{"name too long", me, http.MethodPost, "project_zone", zone(map[string]any{"name": strings.Repeat("é", 201)}), 422},
		{"unknown kind", me, http.MethodPost, "project_zone", zone(map[string]any{"kind": "holiday"}), 422},
		{"member creates", member, http.MethodPost, "project_zone", zone(nil), 403},
		{"member updates", member, http.MethodPut, path, map[string]any{"name": "x"}, 403},
		{"stranger updates", stranger, http.MethodPut, path, map[string]any{"name": "x"}, 404},
		{"project change", me, http.MethodPut, path, map[string]any{"project_id": q}, 422},
		{"moves its end before its start", me, http.MethodPut, path, map[string]any{"date_end": "2027-01-01"}, 422},
		{"manager renames", me, http.MethodPut, path, map[string]any{"name": "School"}, 200},
	})

	t.Run("defaults", func(t *testing.T) {
		if created["kind"] != "info" || created["color"] != "sky" {
			t.Errorf("kind %v color %v, want info and sky", created["kind"], created["color"])
		}
		code, body := f.do(me, http.MethodPost, "project_zone", zone(map[string]any{"color": "#FFE0B2"}))
		if code != http.StatusCreated || body["color"] != "#ffe0b2" {
			t.Errorf("%d %v, want 201 with #ffe0b2", code, body)
		}
		if s1, s2 := created["sequence"].(float64), body["sequence"].(float64); s2 <= s1 {
			t.Errorf("sequence %v then %v, want a new zone last", s1, s2)
		}
	})
	t.Run("reads", func(t *testing.T) {
		if n := f.total(member, "project_zone?filter[project_id]="+p.String()); n == 0 {
			t.Errorf("member sees no zone")
		}
		if n := f.total(stranger, "project_zone?filter[project_id]="+p.String()); n != 0 {
			t.Errorf("stranger sees %d zones", n)
		}
	})
	t.Run("member deletes", func(t *testing.T) {
		if code, _ := f.do(member, http.MethodDelete, path, nil); code != http.StatusForbidden {
			t.Errorf("member delete: %d, want 403", code)
		}
	})
}
