package module_test

import (
	"context"
	"testing"
	"time"

	"core/internal/module"
	"core/internal/testdb"

	"github.com/google/uuid"
)

// The Logs wizard gets a module's latest rows, newest first, and no other module's.
func TestOpLog_LatestFirstWithinLimit(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	if err := module.BootstrapOperationLogTable(ctx, app.DB); err != nil {
		t.Fatal(err)
	}
	mine, other := "test-"+uuid.NewString(), "test-"+uuid.NewString()
	t.Cleanup(func() {
		_, _ = app.DB.Exec(ctx, `DELETE FROM module_operation_log WHERE module_name IN ($1, $2)`, mine, other)
	})
	repo := module.NewOpLogRepository(app.DB)
	now := time.Now()
	for _, e := range []struct {
		module, message string
		age             time.Duration
	}{{mine, "third", 2 * time.Hour}, {mine, "first", 0}, {other, "not mine", 0}, {mine, "fourth", 3 * time.Hour}, {mine, "second", time.Hour}} {
		if err := module.InsertOpLog(ctx, repo, module.ModuleOperationLog{OperationID: uuid.New(), ModuleName: e.module, Message: e.message, CreatedAt: now.Add(-e.age)}); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := module.OpLogsForModule(ctx, repo, mine, 3)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range rows {
		got = append(got, r.Message)
	}
	if len(got) != 3 || got[0] != "first" || got[1] != "second" || got[2] != "third" {
		t.Errorf("rows %v, want [first second third]", got)
	}
}
