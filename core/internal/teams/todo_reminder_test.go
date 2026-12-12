package teams_test

import (
	"context"
	"testing"
	"time"

	"core/internal/teams"

	"github.com/google/uuid"
)

func TestSendTodoReminders(t *testing.T) {
	f, notes, _ := todoFixture(t)
	ctx, now := context.Background(), time.Now()
	notes.only = f.tenant
	teamList, err := f.repo.CreateTodoList(ctx, teams.TodoList{TenantID: f.tenant, TeamID: &f.team, OwnerID: f.owner, Name: "Team"})
	if err != nil {
		t.Fatal(err)
	}
	personal, _ := f.repo.CreateTodoList(ctx, teams.TodoList{TenantID: f.tenant, OwnerID: f.guest, Name: "Mine"})

	// Items are inserted directly with reminder_sent_at NULL, as if their due time was set days ago.
	add := func(list uuid.UUID, text string, assignee *uuid.UUID, due time.Time, checked bool) {
		if _, err := f.app.DB.Exec(ctx, `INSERT INTO todo_item (tenant_id, list_id, text, created_by, assignee_id, due_at, checked)
			VALUES ($1,$2,$3,$4,$5,$6,$7)`, f.tenant, list, text, f.owner, assignee, due, checked); err != nil {
			t.Fatal(err)
		}
	}
	member, removed := f.member, f.staff
	if _, err := f.repo.AddMember(ctx, f.tenant, f.team, removed, teams.RoleMember); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.RemoveMember(ctx, f.tenant, f.team, removed); err != nil {
		t.Fatal(err)
	}
	add(teamList.ID, "due soon", &member, now.Add(23*time.Hour), false)
	add(teamList.ID, "too far", &member, now.Add(25*time.Hour), false)
	add(teamList.ID, "already late", &member, now.Add(-time.Hour), false)
	add(teamList.ID, "nobody", nil, now.Add(2*time.Hour), false)
	add(teamList.ID, "done", &member, now.Add(2*time.Hour), true)
	add(teamList.ID, "left the team", &removed, now.Add(2*time.Hour), false)
	add(personal.ID, "mine soon", nil, now.Add(time.Hour), false)

	if _, err := f.h.SendTodoReminders(ctx, now); err != nil {
		t.Fatal(err)
	}
	if len(notes.to) != 2 {
		t.Fatalf("sent %v %+v, want 2: the member's due-soon item and the guest's personal one", notes.to, notes.sent)
	}
	got := map[uuid.UUID]string{}
	for i, u := range notes.to {
		got[u] = notes.sent[i].Body
	}
	if got[member] != "due soon" || got[f.guest] != "mine soon" {
		t.Fatalf("reminders = %v", got)
	}
	if _, _ = f.h.SendTodoReminders(ctx, now); len(notes.to) != 2 {
		t.Fatalf("second sweep sent again: %v", notes.to)
	}
	var unmarked int
	if err := f.app.DB.QueryRow(ctx, `SELECT count(*) FROM todo_item WHERE tenant_id = $1 AND text = 'nobody' AND reminder_sent_at IS NULL`, f.tenant).Scan(&unmarked); err != nil || unmarked != 1 {
		t.Fatalf("an item with no one to remind must stay unmarked (assigning it later still reminds): %d %v", unmarked, err)
	}
}

// The spec: an item with no one to remind stays unmarked, so assigning it later still reminds.
func TestTodoReminder_AssigningLaterStillReminds(t *testing.T) {
	f, notes, _ := todoFixture(t)
	ctx, now := context.Background(), time.Now()
	notes.only = f.tenant
	l, _ := f.repo.CreateTodoList(ctx, teams.TodoList{TenantID: f.tenant, TeamID: &f.team, OwnerID: f.owner, Name: "L"})
	it, _ := f.repo.CreateTodoItem(ctx, teams.TodoItem{TenantID: f.tenant, ListID: l.ID, Text: "soon", CreatedBy: f.owner})
	due := now.Add(2 * time.Hour)
	if _, _, err := f.repo.UpdateTodoItem(ctx, f.tenant, it.ID, teams.TodoPatch{SetDue: true, DueAt: &due}, f.owner, now); err != nil {
		t.Fatal(err)
	}
	member := f.member
	if _, _, err := f.repo.UpdateTodoItem(ctx, f.tenant, it.ID, teams.TodoPatch{SetAssignee: true, AssigneeID: &member}, f.owner, now); err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.SendTodoReminders(ctx, now); err != nil {
		t.Fatal(err)
	}
	if len(notes.to) != 1 || notes.to[0] != f.member {
		t.Fatalf("reminders = %v, want the new assignee", notes.to)
	}
}

func TestDeleteTeam_RemovesTodoLists(t *testing.T) {
	f, _, _ := todoFixture(t)
	ctx := context.Background()
	l, _ := f.repo.CreateTodoList(ctx, teams.TodoList{TenantID: f.tenant, TeamID: &f.team, OwnerID: f.owner, Name: "L"})
	if _, err := f.repo.CreateTodoItem(ctx, teams.TodoItem{TenantID: f.tenant, ListID: l.ID, Text: "x", CreatedBy: f.owner}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.repo.DeleteTeam(ctx, f.tenant, f.team); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := f.app.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM todo_list WHERE tenant_id=$1) + (SELECT count(*) FROM todo_item WHERE tenant_id=$1)`, f.tenant).Scan(&n); err != nil || n != 0 {
		t.Fatalf("to-do rows left after deleting the team: %d %v", n, err)
	}
}
