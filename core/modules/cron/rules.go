package cron

import (
	"context"
	"fmt"

	"core/internal/cron"
	"core/orm"

	"github.com/google/uuid"
)

// CodePermission gates writing cron code, the Lint/Build routes and changing
// a code cron's run-as user: whoever can write code and pick the run-as user
// can act as that user (ADR-046).
const CodePermission = "cron:code:write"

// applyStatusRules forces "stopped" on a cron that asks to be active but
// cannot run: a code cron without a passing build of non-empty code, or an
// action cron whose action is not registered. deactivated/archived are the
// user's deliberate choice and stay as they are. An empty kind reads as an
// action cron (rows from before code crons).
func applyStatusRules(c *cron.Cron, actionExists func(string) bool) {
	if c.Kind == "" {
		c.Kind = cron.KindAction
	}
	if c.Status != cron.StatusActive {
		return
	}
	switch c.Kind {
	case cron.KindCode:
		if c.Code == "" || c.BuildStatus != cron.BuildOK {
			c.Status = cron.StatusStopped
		}
	default:
		if !actionExists(c.ActionID) {
			c.Status = cron.StatusStopped
		}
	}
}

func actionRegistered(id string) bool {
	_, ok := cron.Get(id)
	return ok
}

// SeedDeveloperRole idempotently seeds tenant's cron_developer role holding
// cron:code:write plus cron:cron:read|write (deterministic ids).
func SeedDeveloperRole(ctx context.Context, db *orm.DB, tenant uuid.UUID) error {
	roleID := uuid.NewSHA1(tenant, []byte("role:cron_developer"))
	name := "cron_developer"
	// raw upsert: its bare ON CONFLICT also absorbs a (tenant_id, technical_name) clash, which an id-targeted Upsert would turn into an error.
	if _, err := db.Exec(ctx, `INSERT INTO roles (id, tenant_id, name, description, technical_name)
		VALUES ($1, $2, 'Cron developer', 'Writes, builds and runs cron code.', $3) ON CONFLICT DO NOTHING`,
		roleID, tenant, name); err != nil {
		return fmt.Errorf("cron: seed cron_developer role: %w", err)
	}
	for _, code := range []string{CodePermission, "cron:cron:read", "cron:cron:write"} {
		if _, err := db.Exec(ctx, `INSERT INTO permissions (id, code, description, module)
			SELECT $1, $2, 'Cron developer (default)', 'cron'
			WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = $2 AND deleted_at IS NULL)`,
			uuid.NewSHA1(uuid.Nil, []byte("permission:"+code)), code); err != nil {
			return fmt.Errorf("cron: seed permission %s: %w", code, err)
		}
		// raw upsert: set-based INSERT … SELECT (the permission id is looked up by code).
		if _, err := db.Exec(ctx, `INSERT INTO role_permissions (role_id, permission_id)
			SELECT $1, id FROM permissions WHERE code = $2 AND deleted_at IS NULL ON CONFLICT DO NOTHING`,
			roleID, code); err != nil {
			return fmt.Errorf("cron: seed role permission %s: %w", code, err)
		}
	}
	return nil
}
