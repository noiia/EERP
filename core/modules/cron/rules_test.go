package cron

import (
	"testing"

	"core/internal/cron"
)

func TestApplyStatusRules(t *testing.T) {
	known := func(id string) bool { return id == "known" }
	cases := []struct {
		name string
		in   cron.Cron
		want string
	}{
		{"code, good build, active", cron.Cron{Kind: "code", Code: "x", BuildStatus: "ok", Status: "active"}, "active"},
		{"code, stale build, active", cron.Cron{Kind: "code", Code: "x", BuildStatus: "stale", Status: "active"}, "stopped"},
		{"code, failed build, active", cron.Cron{Kind: "code", Code: "x", BuildStatus: "failed", Status: "active"}, "stopped"},
		{"code, never built, active", cron.Cron{Kind: "code", Code: "x", BuildStatus: "none", Status: "active"}, "stopped"},
		{"code, empty code, good build flag", cron.Cron{Kind: "code", Code: "", BuildStatus: "ok", Status: "active"}, "stopped"},
		{"code, failed build, deactivated stays", cron.Cron{Kind: "code", BuildStatus: "failed", Status: "deactivated"}, "deactivated"},
		{"code, failed build, archived stays", cron.Cron{Kind: "code", BuildStatus: "failed", Status: "archived"}, "archived"},
		{"action, unknown id, active", cron.Cron{Kind: "action", ActionID: "gone", Status: "active"}, "stopped"},
		{"action, known id, active", cron.Cron{Kind: "action", ActionID: "known", Status: "active"}, "active"},
		{"action, known id, stopped is left to the user", cron.Cron{Kind: "action", ActionID: "known", Status: "stopped"}, "stopped"},
		{"empty kind reads as action", cron.Cron{ActionID: "gone", Status: "active"}, "stopped"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := c.in
			applyStatusRules(&got, known)
			if got.Status != c.want {
				t.Errorf("status = %q, want %q", got.Status, c.want)
			}
			if got.Kind == "" {
				t.Error("kind left empty")
			}
		})
	}
}
