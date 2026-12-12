package teams

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

const (
	maxTodoLists     = 200  // live lists per team, or per owner's personal lists
	maxTodoItems     = 1000 // live items per list
	maxTodoText      = 2000
	todoRemindWithin = 24 * time.Hour
)

var (
	// ErrInvalidText: an item's text must be 1-2000 characters.
	ErrInvalidText = errors.New("teams: text must be 1-2000 characters")
	// ErrTooMany: the list (or the scope's lists) is at its limit.
	ErrTooMany = errors.New("teams: too many to-do lists or items")
)

// TodoPatch is a partial item update; Set* flags say the nullable field is written.
type TodoPatch struct {
	Text        *string
	Checked     *bool
	SetAssignee bool
	AssigneeID  *uuid.UUID
	SetDue      bool
	DueAt       *time.Time
}

func (r *Repository) todoLists() *orm.Repository[TodoList] { return orm.MustRepo[TodoList](r.db) }
func (r *Repository) todoItems() *orm.Repository[TodoItem] { return orm.MustRepo[TodoItem](r.db) }

// listScope: a team's lists, or the owner's personal ones.
func listScope(team *uuid.UUID, owner uuid.UUID) orm.Condition {
	if team != nil {
		return orm.Cond("team_id = $1", *team)
	}
	return orm.Cond("team_id IS NULL AND owner_id = $1", owner)
}

func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n < 1 || n > 200 {
		return "", ErrInvalidName
	}
	return name, nil
}

func cleanText(text string) (string, error) {
	text = strings.TrimSpace(text)
	if n := len([]rune(text)); n < 1 || n > maxTodoText {
		return "", ErrInvalidText
	}
	return text, nil
}

// ListTodoLists returns the team's lists (team set) or the owner's personal ones, in order.
func (r *Repository) ListTodoLists(ctx context.Context, tenant uuid.UUID, team *uuid.UUID, owner uuid.UUID) ([]TodoList, error) {
	rows, err := orm.Select[TodoList](r.todoLists().Meta()).Where(orm.Cond("tenant_id = $1", tenant)).
		Where(listScope(team, owner)).Where(orm.Cond("deleted_at IS NULL")).
		OrderBy("position, created_at").All(ctx, r.db)
	if err != nil {
		return nil, fmt.Errorf("teams: list todo lists: %w", err)
	}
	return rows, nil
}

// TodoList reads one live list; orm.ErrNotFound when missing or deleted.
func (r *Repository) TodoList(ctx context.Context, tenant, id uuid.UUID) (TodoList, error) {
	return r.todoLists().FindOne(ctx, orm.Cond("tenant_id = $1", tenant), orm.Cond("id = $1", id), orm.Cond("deleted_at IS NULL"))
}

// CreateTodoList appends a list to its scope (team or the owner's personal lists).
func (r *Repository) CreateTodoList(ctx context.Context, l TodoList) (TodoList, error) {
	name, err := cleanName(l.Name)
	if err != nil {
		return TodoList{}, err
	}
	l.Name = name
	err = orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		// One creator at a time per scope, so the count and the position stay exact.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('eerp.todo_lists:' || $1::text))`, scopeKey(l.TeamID, l.OwnerID)); err != nil {
			return err
		}
		var n, next int
		q := `SELECT count(*), COALESCE(max(position) + 1, 0) FROM todo_list WHERE tenant_id = $1 AND deleted_at IS NULL AND `
		scopeSQL, arg := `team_id IS NULL AND owner_id = $2`, any(l.OwnerID)
		if l.TeamID != nil {
			scopeSQL, arg = `team_id = $2`, *l.TeamID
		}
		if err := tx.QueryRow(ctx, q+scopeSQL, l.TenantID, arg).Scan(&n, &next); err != nil {
			return err
		}
		if n >= maxTodoLists {
			return ErrTooMany
		}
		l.Position = next
		l, err = r.todoLists().WithTx(tx).Create(ctx, l)
		return err
	})
	if err != nil {
		return TodoList{}, fmt.Errorf("teams: create todo list: %w", err)
	}
	return l, nil
}

func scopeKey(team *uuid.UUID, owner uuid.UUID) string {
	if team != nil {
		return "team:" + team.String()
	}
	return "user:" + owner.String()
}

// RenameTodoList renames a live list.
func (r *Repository) RenameTodoList(ctx context.Context, tenant, id uuid.UUID, name string) (TodoList, error) {
	name, err := cleanName(name)
	if err != nil {
		return TodoList{}, err
	}
	n, err := r.todoLists().UpdateQuery().Set("name", name).Set("updated_at", time.Now()).
		Where(orm.Cond("tenant_id = $1", tenant)).Where(orm.Cond("id = $1", id)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, r.db)
	if err != nil {
		return TodoList{}, fmt.Errorf("teams: rename todo list: %w", err)
	}
	if n == 0 {
		return TodoList{}, orm.ErrNotFound
	}
	return r.TodoList(ctx, tenant, id)
}

// DeleteTodoList soft-deletes a list and its items together.
func (r *Repository) DeleteTodoList(ctx context.Context, tenant, id uuid.UUID) error {
	return orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		now := time.Now()
		n, err := r.todoLists().UpdateQuery().Set("deleted_at", now).Where(orm.Cond("tenant_id = $1", tenant)).
			Where(orm.Cond("id = $1", id)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, tx)
		if err != nil {
			return fmt.Errorf("teams: delete todo list: %w", err)
		}
		if n == 0 {
			return orm.ErrNotFound
		}
		_, err = r.todoItems().UpdateQuery().Set("deleted_at", now).Where(orm.Cond("tenant_id = $1", tenant)).
			Where(orm.Cond("list_id = $1", id)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, tx)
		return err
	})
}

// OrderTodoLists sets the scope's order from ids; ids outside the scope are ignored.
func (r *Repository) OrderTodoLists(ctx context.Context, tenant uuid.UUID, ids []uuid.UUID, team *uuid.UUID, owner uuid.UUID) error {
	return orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		for i, id := range ids {
			if _, err := r.todoLists().UpdateQuery().Set("position", i).Where(orm.Cond("tenant_id = $1", tenant)).
				Where(orm.Cond("id = $1", id)).Where(listScope(team, owner)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, tx); err != nil {
				return fmt.Errorf("teams: order todo lists: %w", err)
			}
		}
		return nil
	})
}

// TodoItems returns a list's live items in order.
func (r *Repository) TodoItems(ctx context.Context, tenant, list uuid.UUID) ([]TodoItem, error) {
	rows, err := orm.Select[TodoItem](r.todoItems().Meta()).Where(orm.Cond("tenant_id = $1", tenant)).
		Where(orm.Cond("list_id = $1", list)).Where(orm.Cond("deleted_at IS NULL")).
		OrderBy("position, created_at").All(ctx, r.db)
	if err != nil {
		return nil, fmt.Errorf("teams: todo items: %w", err)
	}
	return rows, nil
}

// TodoItem reads one live item; orm.ErrNotFound when missing or deleted.
func (r *Repository) TodoItem(ctx context.Context, tenant, id uuid.UUID) (TodoItem, error) {
	return r.todoItems().FindOne(ctx, orm.Cond("tenant_id = $1", tenant), orm.Cond("id = $1", id), orm.Cond("deleted_at IS NULL"))
}

// CreateTodoItem appends an item to a live list.
func (r *Repository) CreateTodoItem(ctx context.Context, it TodoItem) (TodoItem, error) {
	text, err := cleanText(it.Text)
	if err != nil {
		return TodoItem{}, err
	}
	it.Text = text
	err = orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		// Locking the list row serializes appends (and a concurrent delete) for that list.
		if _, err := r.todoLists().SelectForUpdate().Where(orm.Cond("tenant_id = $1", it.TenantID)).
			Where(orm.Cond("id = $1", it.ListID)).One(ctx, tx); err != nil {
			return err
		}
		var n, next int
		if err := tx.QueryRow(ctx, `SELECT count(*), COALESCE(max(position) + 1, 0) FROM todo_item
			WHERE tenant_id = $1 AND list_id = $2 AND deleted_at IS NULL`, it.TenantID, it.ListID).Scan(&n, &next); err != nil {
			return err
		}
		if n >= maxTodoItems {
			return ErrTooMany
		}
		it.Position = next
		it, err = r.todoItems().WithTx(tx).Create(ctx, it)
		return err
	})
	if err != nil {
		return TodoItem{}, fmt.Errorf("teams: create todo item: %w", err)
	}
	return it, nil
}

// UpdateTodoItem applies p to a live item under a row lock and returns it before and after.
// A tick records who and when. A new assignee resets the reminder (they get it); a new due time
// resets it too, or marks it sent when it is already inside the reminder window and someone
// would be reminded (no reminder right after typing it) — an item with no one to remind stays
// unmarked, so assigning it later still reminds.
func (r *Repository) UpdateTodoItem(ctx context.Context, tenant, id uuid.UUID, p TodoPatch, actor uuid.UUID, now time.Time) (before, after TodoItem, err error) {
	if p.Text != nil {
		t, err := cleanText(*p.Text)
		if err != nil {
			return before, after, err
		}
		p.Text = &t
	}
	err = orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		cur, err := r.todoItems().SelectForUpdate().Where(orm.Cond("tenant_id = $1", tenant)).
			Where(orm.Cond("id = $1", id)).One(ctx, tx)
		if err != nil {
			return err
		}
		before = cur
		q := r.todoItems().UpdateQuery().Set("updated_at", now)
		if p.Text != nil {
			q = q.Set("text", *p.Text)
		}
		if p.Checked != nil && *p.Checked != cur.Checked {
			if *p.Checked {
				q = q.Set("checked", true).Set("checked_at", now).Set("checked_by", actor)
			} else {
				q = q.Set("checked", false).Set("checked_at", nil).Set("checked_by", nil)
			}
		}
		assignee, newAssignee := cur.AssigneeID, false
		if p.SetAssignee {
			q = q.Set("assignee_id", p.AssigneeID)
			newAssignee = !sameID(cur.AssigneeID, p.AssigneeID)
			assignee = p.AssigneeID
		}
		if p.SetDue {
			q = q.Set("due_at", p.DueAt)
		}
		switch {
		case newAssignee:
			q = q.Set("reminder_sent_at", nil)
		case p.SetDue:
			var sent *time.Time
			if p.DueAt != nil && p.DueAt.Sub(now) <= todoRemindWithin {
				var personal bool
				if err := tx.QueryRow(ctx, `SELECT team_id IS NULL FROM todo_list WHERE id = $1`, cur.ListID).Scan(&personal); err != nil {
					return err
				}
				if personal || assignee != nil {
					sent = &now
				}
			}
			q = q.Set("reminder_sent_at", sent)
		}
		if _, err := q.Where(orm.Cond("id = $1", id)).Exec(ctx, tx); err != nil {
			return err
		}
		after, err = r.todoItems().WithTx(tx).FindByID(ctx, id)
		return err
	})
	if err != nil {
		return before, after, fmt.Errorf("teams: update todo item: %w", err)
	}
	return before, after, nil
}

// DeleteTodoItem soft-deletes a live item.
func (r *Repository) DeleteTodoItem(ctx context.Context, tenant, id uuid.UUID) error {
	n, err := r.todoItems().UpdateQuery().Set("deleted_at", time.Now()).Where(orm.Cond("tenant_id = $1", tenant)).
		Where(orm.Cond("id = $1", id)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, r.db)
	if err != nil {
		return fmt.Errorf("teams: delete todo item: %w", err)
	}
	if n == 0 {
		return orm.ErrNotFound
	}
	return nil
}

// OrderTodoItems sets a list's item order from ids; ids of other lists are ignored.
func (r *Repository) OrderTodoItems(ctx context.Context, tenant, list uuid.UUID, ids []uuid.UUID) error {
	return orm.Transact(ctx, r.db, func(tx *orm.Tx) error {
		for i, id := range ids {
			if _, err := r.todoItems().UpdateQuery().Set("position", i).Where(orm.Cond("tenant_id = $1", tenant)).
				Where(orm.Cond("list_id = $1", list)).Where(orm.Cond("id = $1", id)).Where(orm.Cond("deleted_at IS NULL")).Exec(ctx, tx); err != nil {
				return fmt.Errorf("teams: order todo items: %w", err)
			}
		}
		return nil
	})
}

func sameID(a, b *uuid.UUID) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}
