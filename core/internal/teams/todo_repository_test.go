package teams_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"core/internal/teams"
	"core/orm"

	"github.com/google/uuid"
)

func todoSetup(t *testing.T) (*teams.Repository, *orm.App, context.Context, uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	r, app := setup(t)
	ctx, tenant, owner := context.Background(), uuid.New(), uuid.New()
	team, _, err := r.CreateTeam(ctx, teams.Team{TenantID: tenant, Name: "T"}, owner)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM todo_item WHERE tenant_id = $1`, tenant)
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM todo_list WHERE tenant_id = $1`, tenant)
		_, _ = r.DeleteTeam(context.Background(), tenant, team.ID)
	})
	return r, app, ctx, tenant, team.ID, owner
}

func TestTodoRepository(t *testing.T) {
	r, app, ctx, tenant, team, owner := todoSetup(t)

	a, err := r.CreateTodoList(ctx, teams.TodoList{TenantID: tenant, TeamID: &team, OwnerID: owner, Name: " Sprint "})
	if err != nil || a.Name != "Sprint" || a.Position != 0 {
		t.Fatalf("create = %+v %v", a, err)
	}
	b, _ := r.CreateTodoList(ctx, teams.TodoList{TenantID: tenant, TeamID: &team, OwnerID: owner, Name: "Ops"})
	mine, _ := r.CreateTodoList(ctx, teams.TodoList{TenantID: tenant, OwnerID: owner, Name: "Mine"})
	if b.Position != 1 || mine.Position != 0 {
		t.Fatalf("positions = %d %d", b.Position, mine.Position)
	}
	if _, err := r.CreateTodoList(ctx, teams.TodoList{TenantID: tenant, TeamID: &team, OwnerID: owner, Name: " "}); !errors.Is(err, teams.ErrInvalidName) {
		t.Fatalf("blank name = %v", err)
	}
	if err := r.OrderTodoLists(ctx, tenant, []uuid.UUID{b.ID, a.ID, mine.ID}, &team, owner); err != nil {
		t.Fatal(err)
	}
	lists, _ := r.ListTodoLists(ctx, tenant, &team, owner)
	if len(lists) != 2 || lists[0].ID != b.ID || lists[1].ID != a.ID {
		t.Fatalf("team lists after order = %+v", lists)
	}
	if personal, _ := r.ListTodoLists(ctx, tenant, nil, owner); len(personal) != 1 || personal[0].ID != mine.ID || personal[0].Position != 0 {
		t.Fatalf("personal lists = %+v (an id from another scope must be ignored)", personal)
	}

	one, err := r.CreateTodoItem(ctx, teams.TodoItem{TenantID: tenant, ListID: a.ID, Text: "Write", CreatedBy: owner})
	if err != nil || one.Position != 0 {
		t.Fatalf("item = %+v %v", one, err)
	}
	two, _ := r.CreateTodoItem(ctx, teams.TodoItem{TenantID: tenant, ListID: a.ID, Text: "Ship", CreatedBy: owner})
	if _, err := r.CreateTodoItem(ctx, teams.TodoItem{TenantID: tenant, ListID: a.ID, Text: "", CreatedBy: owner}); !errors.Is(err, teams.ErrInvalidText) {
		t.Fatalf("empty text = %v", err)
	}
	if err := r.OrderTodoItems(ctx, tenant, a.ID, []uuid.UUID{two.ID, one.ID}); err != nil {
		t.Fatal(err)
	}
	if items, _ := r.TodoItems(ctx, tenant, a.ID); len(items) != 2 || items[0].ID != two.ID {
		t.Fatalf("items after order = %+v", items)
	}

	t.Run("a tick records who and when; clearing it forgets them", func(t *testing.T) {
		yes, no := true, false
		_, after, err := r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{Checked: &yes}, owner, time.Now())
		if err != nil || !after.Checked || after.CheckedBy == nil || *after.CheckedBy != owner || after.CheckedAt == nil {
			t.Fatalf("tick = %+v %v", after, err)
		}
		_, after, _ = r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{Checked: &no}, owner, time.Now())
		if after.Checked || after.CheckedBy != nil || after.CheckedAt != nil {
			t.Fatalf("untick = %+v", after)
		}
	})

	t.Run("a due time resets the reminder, or marks it sent when already inside the window", func(t *testing.T) {
		now := time.Now()
		far, near := now.Add(48*time.Hour), now.Add(2*time.Hour)
		// Someone to remind: a team item's reminder goes to its assignee.
		if _, _, err := r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{SetAssignee: true, AssigneeID: &owner}, owner, now); err != nil {
			t.Fatal(err)
		}
		_, after, _ := r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{SetDue: true, DueAt: &far}, owner, now)
		if after.DueAt == nil || after.ReminderSentAt != nil {
			t.Fatalf("far due = %+v", after)
		}
		_, after, _ = r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{SetDue: true, DueAt: &near}, owner, now)
		if after.ReminderSentAt == nil {
			t.Fatalf("near due must count as reminded: %+v", after)
		}
		_, after, _ = r.UpdateTodoItem(ctx, tenant, one.ID, teams.TodoPatch{SetDue: true}, owner, now)
		if after.DueAt != nil || after.ReminderSentAt != nil {
			t.Fatalf("cleared due = %+v", after)
		}
	})

	t.Run("two people ticking two items at once both keep their tick", func(t *testing.T) {
		yes := true
		var wg sync.WaitGroup
		for _, id := range []uuid.UUID{one.ID, two.ID} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, _, err := r.UpdateTodoItem(ctx, tenant, id, teams.TodoPatch{Checked: &yes}, owner, time.Now()); err != nil {
					t.Error(err)
				}
			}()
		}
		wg.Wait()
		items, _ := r.TodoItems(ctx, tenant, a.ID)
		for _, it := range items {
			if !it.Checked {
				t.Fatalf("lost tick on %s", it.Text)
			}
		}
	})

	t.Run("deleting a list deletes its items; a deleted item is gone", func(t *testing.T) {
		if err := r.DeleteTodoList(ctx, tenant, a.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := r.TodoItem(ctx, tenant, one.ID); err == nil {
			t.Fatal("item of a deleted list still readable")
		}
		yes := true
		if _, _, err := r.UpdateTodoItem(ctx, tenant, two.ID, teams.TodoPatch{Checked: &yes}, owner, time.Now()); err == nil {
			t.Fatal("tick on a deleted item succeeded")
		}
	})

	t.Run("limits", func(t *testing.T) {
		if _, err := app.DB.Exec(ctx, `INSERT INTO todo_item (tenant_id, list_id, text, created_by, position)
			SELECT $1, $2, 'x', $3, g FROM generate_series(1, 1000) g`, tenant, b.ID, owner); err != nil {
			t.Fatal(err)
		}
		if _, err := r.CreateTodoItem(ctx, teams.TodoItem{TenantID: tenant, ListID: b.ID, Text: "one more", CreatedBy: owner}); !errors.Is(err, teams.ErrTooMany) {
			t.Fatalf("1001st item = %v", err)
		}
	})
}
