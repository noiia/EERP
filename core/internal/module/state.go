package module

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"reflect"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// ModuleState is a module's live state in the database: its active flag and
// the last module.json it was reconciled with. Workspace-wide (no tenant, no
// soft delete), built like ModuleOperationLog.
type ModuleState struct {
	ID           uuid.UUID  `db:"id,pk"`
	CreatedAt    time.Time  `db:"created_at"`
	UpdatedAt    time.Time  `db:"updated_at"`
	Name         string     `db:"name"`
	Active       bool       `db:"active"`
	Manifest     string     `db:"manifest"` // JSON text, column JSONB
	ManifestHash string     `db:"manifest_hash"`
	DataPurgedAt *time.Time `db:"data_purged_at"`
}

const stateTable = "module_state"

var stateFields = []orm.MigrationField{
	{Column: "name", SQLType: "TEXT"},
	{Column: "active", SQLType: "BOOLEAN"},
	{Column: "manifest", SQLType: "JSONB"},
	{Column: "manifest_hash", SQLType: "TEXT"},
	{Column: "data_purged_at", SQLType: "TIMESTAMPTZ", Nullable: true},
}

// bootstrapStateTable creates module_state if missing.
func bootstrapStateTable(ctx context.Context, db *orm.DB) error {
	if err := ensureTable(ctx, db, stateTable); err != nil {
		return fmt.Errorf("ensure table %s: %w", stateTable, err)
	}
	if err := ensureColumns(ctx, db, stateTable, stateFields); err != nil {
		return err
	}
	_, err := db.Exec(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS uq_module_state_name ON module_state(name)`)
	return err
}

func hashManifest(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// reconcile merges a module.json file into its stored state. The database owns
// `active`: the file overrides it only when the file's own `active` value changed
// since the stored manifest (a deliberate edit); other file changes leave it alone.
func reconcile(stored *ModuleState, fileBytes []byte) (ModuleState, error) {
	var file map[string]any
	if err := json.Unmarshal(fileBytes, &file); err != nil {
		return ModuleState{}, fmt.Errorf("decode module.json: %w", err)
	}
	fileActive, _ := file["active"].(bool)
	hash := hashManifest(fileBytes)
	if stored == nil {
		// auto_install only acts at first boot: once a row exists, the database owns active.
		if autoInstall, _ := file["auto_install"].(bool); autoInstall {
			fileActive = true
		}
		name, _ := file["name"].(string)
		return ModuleState{Name: name, Active: fileActive, Manifest: string(fileBytes), ManifestHash: hash}, nil
	}
	if stored.ManifestHash == hash {
		return *stored, nil
	}
	next := *stored
	next.Manifest, next.ManifestHash = string(fileBytes), hash
	var old map[string]any
	// Unreadable stored manifest counts as changed: the file wins.
	if json.Unmarshal([]byte(stored.Manifest), &old) != nil || !reflect.DeepEqual(file["active"], old["active"]) {
		next.Active = fileActive
	}
	return next, nil
}

// purgeProtected are app_mode modules whose data is never purged: other apps
// and the site depend on them.
var purgeProtected = map[string]bool{"contact": true, "website": true, "appstore": true}

// IsPurgeable reports whether a module's data may be purged: an app (app_mode)
// that is not one of the protected core modules.
func IsPurgeable(manifest map[string]any) bool {
	name, _ := manifest["name"].(string)
	return manifest["app_mode"] == true && !purgeProtected[name]
}
