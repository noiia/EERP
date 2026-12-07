package module

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"core/internal/common"
	"core/orm"

	"github.com/jackc/pgx/v5"
	"go.uber.org/zap"
)

// sweepLockKey serializes sweeper passes across core-back processes
// (internal/backup holds 7311990003, internal/searchindex 7311990002).
const sweepLockKey int64 = 7311990004

// Refusals the sweeper re-checks under the module lock; stored as the purge's error.
var (
	errSweepActive    = errors.New("module is active")
	errSweepDependent = errors.New("an active module depends on it")
)

// Run executes due purges now, then hourly until ctx is done.
func (s *PurgeService) Run(ctx context.Context) {
	pass := func() {
		if err := s.RunDue(ctx, time.Now()); err != nil {
			common.Logger.Warn("module purge: sweep", zap.Error(err))
		}
	}
	pass()
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pass()
		}
	}
}

// RunDue executes every pending purge whose purge_at is past. A pass another
// process is running (session advisory lock held) is skipped. Each purge is its
// own transaction: one failing is marked failed and the rest still run.
func (s *PurgeService) RunDue(ctx context.Context, now time.Time) error {
	conn, err := s.db.Pool().Acquire(ctx)
	if err != nil {
		return fmt.Errorf("module purge: lock connection: %w", err)
	}
	defer conn.Release()
	var ok bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, sweepLockKey).Scan(&ok); err != nil {
		return fmt.Errorf("module purge: lock: %w", err)
	}
	if !ok {
		return nil
	}
	defer func() {
		if _, err := conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1)`, sweepLockKey); err != nil {
			// Never hand a connection still holding the lock back to the pool.
			_ = conn.Conn().Close(context.WithoutCancel(ctx))
		}
	}()

	due, err := s.purges.FindAll(ctx, orm.Cond("status = 'pending' AND purge_at <= $1", now))
	if err != nil {
		return fmt.Errorf("module purge: due: %w", err)
	}
	for _, p := range due {
		s.runOne(ctx, p)
	}
	return nil
}

// runOne executes one purge and reports how it ended.
func (s *PurgeService) runOne(ctx context.Context, p ModulePurge) {
	name := p.ModuleName
	s.reg.mu.RLock()
	_, known := s.reg.active[name]
	s.reg.mu.RUnlock()
	if !known {
		// Without the module's manifest its activity and dependents can't be checked.
		common.Logger.Warn("module purge: module not installed, purge left pending", zap.String("module", name))
		return
	}
	opLog := NewOpLogger(s.reg.opLogs, name, "purge")

	var tables, keys []string
	ran := false
	err := json.Unmarshal([]byte(p.Tables), &tables)
	if err == nil {
		// Only what the module still owns: the captured list is never trusted to name another module's table.
		owned := s.reg.OwnedTables(name)
		var skipped []string
		tables = slices.DeleteFunc(tables, func(t string) bool {
			if slices.Contains(owned, t) {
				return false
			}
			skipped = append(skipped, t)
			return true
		})
		if len(skipped) > 0 {
			common.Logger.Warn("module purge: tables no longer owned by the module, kept",
				zap.String("module", name), zap.Strings("tables", skipped))
			opLog.Log("backend", "warn", "tables no longer owned by the module, kept: "+strings.Join(skipped, ", "))
		}
		err = withModuleLock(ctx, s.db, name, func(tx *orm.Tx) error {
			// Same order as SetActive → Reload: module lock, then the schema lock every DDL takes (migration.go).
			// Taken before the first read of module_purge/module_state: a read keeps its table lock until
			// COMMIT, and a migration holding the schema lock waits on that table's ALTER (a lock cycle
			// Postgres cannot see).
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, schemaLockKey); err != nil {
				return fmt.Errorf("schema lock: %w", err)
			}
			var status string
			if err := tx.QueryRow(ctx, `SELECT status FROM module_purge WHERE id = $1 FOR UPDATE`, p.ID).Scan(&status); err != nil {
				return fmt.Errorf("read purge: %w", err)
			}
			if status != "pending" { // rolled back since the pass started
				return nil
			}
			ran = true
			if err := s.checkInactive(ctx, tx, name); err != nil {
				return err
			}
			var err error
			if keys, err = purgeTx(ctx, tx, name, tables); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE module_purge SET status = 'done', error = '', updated_at = now() WHERE id = $1`, p.ID); err != nil {
				return fmt.Errorf("mark done: %w", err)
			}
			if _, err := tx.Exec(ctx, `UPDATE module_state SET data_purged_at = now(), updated_at = now() WHERE name = $1`, name); err != nil {
				return fmt.Errorf("mark module purged: %w", err)
			}
			return nil
		})
	} else {
		ran = true
		err = fmt.Errorf("stored table list: %w", err)
	}
	if !ran {
		if err != nil { // never reached the status read: nothing changed, the next pass retries
			common.Logger.Warn("module purge: not started", zap.String("module", name), zap.Error(err))
		}
		return
	}

	if err != nil {
		if _, uerr := s.db.Exec(ctx, `UPDATE module_purge SET status = 'failed', error = $2, updated_at = now()
			WHERE id = $1 AND status = 'pending'`, p.ID, err.Error()); uerr != nil {
			common.Logger.Error("module purge: mark failed", zap.String("module", name), zap.Error(uerr))
		}
		opLog.Log("backend", "error", "data purge failed, nothing deleted: "+err.Error())
		s.tell(ctx, p, "Module data purge failed", name+": "+err.Error())
		return
	}

	// After COMMIT: a crash here orphans objects, never leaves a row pointing at a deleted one.
	if s.objects != nil {
		for _, k := range keys {
			if isSampleKey(k) {
				continue
			}
			if err := s.objects.Delete(ctx, k); err != nil {
				common.Logger.Warn("module purge: delete object", zap.String("module", name), zap.String("key", k), zap.Error(err))
			}
		}
	}
	opLog.Log("backend", "info", fmt.Sprintf("data purged: %d tables dropped", len(tables)))
	s.tell(ctx, p, "Module data deleted", fmt.Sprintf("%s: %d tables dropped", name, len(tables)))
}

func (s *PurgeService) tell(ctx context.Context, p ModulePurge, title, body string) {
	if s.notify != nil {
		s.notify(ctx, p.RequestedTenant, p.RequestedBy, title, body)
	}
}

// checkInactive refuses a purge whose module, or a module depending on it, is
// active — read from module_state (another process may have activated it) and
// from this process's gate.
func (s *PurgeService) checkInactive(ctx context.Context, tx *orm.Tx, name string) error {
	var active bool
	if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT active FROM module_state WHERE name = $1), false)`, name).Scan(&active); err != nil {
		return fmt.Errorf("read module state: %w", err)
	}
	if active || s.reg.IsActive(name) {
		return errSweepActive
	}
	dependents := s.reg.dependentsOf(name)
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM module_state WHERE active AND name = ANY($1))`, dependents).Scan(&active); err != nil {
		return fmt.Errorf("read dependents' state: %w", err)
	}
	if active || s.reg.hasActiveDependent(name) {
		return errSweepDependent
	}
	return nil
}

// purgeTx destroys name's data inside tx and returns the S3 keys its rows
// referenced, to delete once tx commits.
func purgeTx(ctx context.Context, tx *orm.Tx, name string, tables []string) ([]string, error) {
	exists := func(table string) (bool, error) {
		var ok bool
		err := tx.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, pgx.Identifier{table}.Sanitize()).Scan(&ok)
		return ok, err
	}
	var keys []string
	collect := func(q string, args ...any) error {
		rows, err := tx.Query(ctx, q, args...)
		if err != nil {
			return err
		}
		k, err := pgx.CollectRows(rows, pgx.RowTo[string])
		keys = append(keys, k...)
		return err
	}

	// Keys first: chat_attachment / team_file are themselves among the dropped tables.
	for _, src := range []string{"picture", "attachment"} {
		ok, err := exists(src)
		if err != nil {
			return nil, err
		}
		if ok {
			q := `SELECT object_key FROM ` + pgx.Identifier{src}.Sanitize() + ` WHERE table_name = ANY($1)`
			if err := collect(q, tables); err != nil {
				return nil, fmt.Errorf("read %s keys: %w", src, err)
			}
		}
	}
	for _, src := range []string{"chat_attachment", "team_file"} { // dbmanage's manifestSources
		if !slices.Contains(tables, src) {
			continue
		}
		ok, err := exists(src)
		if err != nil {
			return nil, err
		}
		if ok {
			if err := collect(`SELECT object_key FROM ` + pgx.Identifier{src}.Sanitize()); err != nil {
				return nil, fmt.Errorf("read %s keys: %w", src, err)
			}
		}
	}

	for _, t := range tables {
		ok, err := exists(t)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		if _, err := tx.Exec(ctx, `DROP TABLE `+pgx.Identifier{t}.Sanitize()); err != nil {
			return nil, fmt.Errorf("drop table %s: %w", t, err)
		}
	}
	for _, src := range []string{"picture", "attachment"} {
		ok, err := exists(src)
		if err != nil {
			return nil, err
		}
		if ok {
			if _, err := tx.Exec(ctx, `DELETE FROM `+pgx.Identifier{src}.Sanitize()+` WHERE table_name = ANY($1)`, tables); err != nil {
				return nil, fmt.Errorf("delete %s rows: %w", src, err)
			}
		}
	}
	// So a WASM module's version-gated migrations run again when it comes back.
	if _, err := tx.Exec(ctx, `DELETE FROM module_migrations WHERE module_name = $1`, name); err != nil {
		return nil, fmt.Errorf("delete migration records: %w", err)
	}
	if ok, err := exists("app_settings"); err != nil {
		return nil, err
	} else if ok {
		views := make([]string, len(tables))
		for i, t := range tables {
			views[i] = "views." + likeEscape(t) + ".%"
		}
		if _, err := tx.Exec(ctx, `DELETE FROM app_settings WHERE key LIKE $1 OR key LIKE ANY($2)`, likeEscape(name)+".%", views); err != nil {
			return nil, fmt.Errorf("delete settings: %w", err)
		}
	}
	return keys, nil
}

// isSampleKey mirrors pictures.IsSampleKey (importing pictures here would cycle
// through testdb): a shared dev sample object is never deleted.
func isSampleKey(key string) bool { return strings.Contains(key, "/_samples/") }

// likeEscape makes s match itself literally in a LIKE pattern (backslash is the default escape).
func likeEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
