// Package locks names every numeric Postgres advisory lock key EERP takes, in one
// place, so a new lock can't silently reuse another's number (TestKeysAreUnique).
// Keys derived from text (hashtext('eerp.module:'||name), per-record keys) are
// namespaced by their prefix and stay next to their code.
package locks

const (
	// Schema serializes DDL: boot migration, EnsureSchema, purges' drops (internal/module).
	Schema int64 = 7311990001
	// SearchIndex is held by a trigram index pass (internal/searchindex); try-only.
	SearchIndex int64 = 7311990002
	// Backup allows one automated backup run per Postgres server (internal/backup),
	// taken on the server's postgres database.
	Backup int64 = 7311990003
	// ModulePurge allows one module data purge sweep at a time (internal/module).
	ModulePurge int64 = 7311990004
)
