package teams

import (
	"bytes"
	"context"
	"core/internal/httperr"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"core/internal/auth"
	"core/internal/common"
	"core/internal/notify"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

// To-do lists (#116): a team's lists follow the Teams roles (guests read), a
// personal list is its owner's alone. Anything the caller can't see is a 404.

type todoListJSON struct {
	ID       uuid.UUID  `json:"id"`
	TeamID   *uuid.UUID `json:"team_id"`
	OwnerID  uuid.UUID  `json:"owner_id"`
	Name     string     `json:"name"`
	Position int        `json:"position"`
}

type todoItemJSON struct {
	ID         uuid.UUID  `json:"id"`
	ListID     uuid.UUID  `json:"list_id"`
	Text       string     `json:"text"`
	Checked    bool       `json:"checked"`
	CheckedAt  *time.Time `json:"checked_at"`
	CheckedBy  *uuid.UUID `json:"checked_by"`
	Position   int        `json:"position"`
	AssigneeID *uuid.UUID `json:"assignee_id"`
	DueAt      *time.Time `json:"due_at"`
	CreatedBy  uuid.UUID  `json:"created_by"`
}

func toTodoListJSON(l TodoList) todoListJSON {
	return todoListJSON{l.ID, l.TeamID, l.OwnerID, l.Name, l.Position}
}

func toTodoItemJSON(i TodoItem) todoItemJSON {
	return todoItemJSON{i.ID, i.ListID, i.Text, i.Checked, i.CheckedAt, i.CheckedBy, i.Position, i.AssigneeID, i.DueAt, i.CreatedBy}
}

// todoLink is the ERP page of a list (notifications).
func todoLink(l TodoList) string {
	if l.TeamID != nil {
		return "/teams/" + l.TeamID.String() + "/todo/" + l.ID.String()
	}
	return "/teams/todo/" + l.ID.String()
}

func todoNotFound(c *echo.Context) error {
	return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such to-do list.")
}

// todoError maps the repository's errors to answers; ok=false means "not ours, return err".
func todoError(c *echo.Context, err error) error {
	switch {
	case errors.Is(err, orm.ErrNotFound):
		return todoNotFound(c)
	case errors.Is(err, ErrInvalidName):
		return badName(c)
	case errors.Is(err, ErrInvalidText):
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Text must be 1-2000 characters.")
	case errors.Is(err, ErrTooMany):
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Too many to-do lists or items: 200 lists and 1000 items at most.")
	}
	return err
}

// listAccess resolves a list the caller may read and their role on it: "owner"
// for a personal list's owner, else the team role. Empty role = answered.
func (h *Handler) listAccess(c *echo.Context, id uuid.UUID) (TodoList, string, error) {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	l, err := h.repo.TodoList(ctx, me.TenantID, id)
	if err != nil {
		return l, "", todoError(c, err)
	}
	if l.TeamID == nil {
		if l.OwnerID != me.UserID {
			return l, "", todoNotFound(c)
		}
		return l, RoleOwner, nil
	}
	role, err := h.repo.RoleOf(ctx, me.TenantID, *l.TeamID, me.UserID)
	if errors.Is(err, orm.ErrNotFound) {
		return l, "", todoNotFound(c)
	}
	if err != nil {
		return l, "", err
	}
	return l, role, nil
}

func (h *Handler) listParam(c *echo.Context, ok func(string) bool) (TodoList, string, error) {
	id, err := echo.PathParam[uuid.UUID](c, "list")
	if err != nil {
		return TodoList{}, "", todoNotFound(c)
	}
	l, role, err := h.listAccess(c, id)
	if role == "" {
		return l, "", err
	}
	if !ok(role) {
		return l, "", httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Your role does not allow this.")
	}
	return l, role, nil
}

// itemParam resolves :item through its list, so an item of an unseen list is a 404 too.
func (h *Handler) itemParam(c *echo.Context) (TodoItem, TodoList, error) {
	ctx := c.Request().Context()
	id, err := echo.PathParam[uuid.UUID](c, "item")
	if err != nil {
		return TodoItem{}, TodoList{}, todoNotFound(c)
	}
	it, err := h.repo.TodoItem(ctx, auth.MustIdentity(ctx).TenantID, id)
	if err != nil {
		return it, TodoList{}, todoError(c, err)
	}
	l, role, err := h.listAccess(c, it.ListID)
	if role == "" {
		return it, l, err
	}
	if !CanWrite(role) {
		return it, l, httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Your role does not allow this.")
	}
	return it, l, nil
}

// todoAudience: the team's members (guests included), or the personal list's owner.
func (h *Handler) todoAudience(ctx context.Context, tenant uuid.UUID, l TodoList) []uuid.UUID {
	if l.TeamID == nil {
		return []uuid.UUID{l.OwnerID}
	}
	ms, err := h.repo.ListMembers(ctx, tenant, *l.TeamID)
	if err != nil {
		return nil
	}
	out := make([]uuid.UUID, len(ms))
	for i, m := range ms {
		out[i] = m.UserID
	}
	return out
}

func (h *Handler) pushList(ctx context.Context, tenant uuid.UUID, l TodoList, action string) {
	h.push(tenant, h.todoAudience(ctx, tenant, l), map[string]any{"type": "todo_list", "action": action, "list": toTodoListJSON(l)})
}

func (h *Handler) pushItem(ctx context.Context, tenant uuid.UUID, l TodoList, it TodoItem, action string) {
	h.push(tenant, h.todoAudience(ctx, tenant, l), map[string]any{"type": "todo_item", "action": action, "list_id": l.ID, "item": toTodoItemJSON(it)})
}

type nameBody struct {
	Name string `json:"name"`
}

type idsBody struct {
	IDs []uuid.UUID `json:"ids"`
}

func malformed(c *echo.Context) error {
	return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
}

// ── Lists ─────────────────────────────────────────────────────────────────────

// ListTeamTodoLists serves GET /:id/todo_lists (any team role).
func (h *Handler) ListTeamTodoLists(c *echo.Context) error {
	team, role, err := h.access(c, CanRead)
	if role == "" {
		return err
	}
	return h.listTodoLists(c, &team)
}

// ListPersonalTodoLists serves GET /todo_lists: the caller's own lists.
func (h *Handler) ListPersonalTodoLists(c *echo.Context) error { return h.listTodoLists(c, nil) }

func (h *Handler) listTodoLists(c *echo.Context, team *uuid.UUID) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	rows, err := h.repo.ListTodoLists(ctx, me.TenantID, team, me.UserID)
	if err != nil {
		return err
	}
	out := make([]todoListJSON, len(rows))
	for i, l := range rows {
		out[i] = toTodoListJSON(l)
	}
	return list(c, out)
}

// CreateTeamTodoList serves POST /:id/todo_lists {name} (owners and members).
func (h *Handler) CreateTeamTodoList(c *echo.Context) error {
	team, role, err := h.access(c, CanWrite)
	if role == "" {
		return err
	}
	return h.createTodoList(c, &team)
}

// CreatePersonalTodoList serves POST /todo_lists {name}.
func (h *Handler) CreatePersonalTodoList(c *echo.Context) error { return h.createTodoList(c, nil) }

func (h *Handler) createTodoList(c *echo.Context, team *uuid.UUID) error {
	var b nameBody
	if err := c.Bind(&b); err != nil {
		return malformed(c)
	}
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	l, err := h.repo.CreateTodoList(ctx, TodoList{TenantID: me.TenantID, TeamID: team, OwnerID: me.UserID, Name: b.Name})
	if err != nil {
		return todoError(c, err)
	}
	h.pushList(ctx, me.TenantID, l, "created")
	return c.JSON(http.StatusCreated, toTodoListJSON(l))
}

// canEditList: a personal list's owner, a team owner, or the member who created it.
func canEditList(l TodoList, role string, caller uuid.UUID) bool {
	return l.TeamID == nil || CanEditItem(role, l.OwnerID, caller)
}

// UpdateTodoList serves PUT /todo_lists/:list {name}.
func (h *Handler) UpdateTodoList(c *echo.Context) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	l, role, err := h.listParam(c, CanRead)
	if role == "" {
		return err
	}
	if !canEditList(l, role, me.UserID) {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Only the list's creator or a team owner can rename it.")
	}
	var b nameBody
	if err := c.Bind(&b); err != nil {
		return malformed(c)
	}
	l, err = h.repo.RenameTodoList(ctx, me.TenantID, l.ID, b.Name)
	if err != nil {
		return todoError(c, err)
	}
	h.pushList(ctx, me.TenantID, l, "updated")
	return c.JSON(http.StatusOK, toTodoListJSON(l))
}

// DeleteTodoList serves DELETE /todo_lists/:list (its items go with it).
func (h *Handler) DeleteTodoList(c *echo.Context) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	l, role, err := h.listParam(c, CanRead)
	if role == "" {
		return err
	}
	if !canEditList(l, role, me.UserID) {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Only the list's creator or a team owner can delete it.")
	}
	if err := h.repo.DeleteTodoList(ctx, me.TenantID, l.ID); err != nil {
		return todoError(c, err)
	}
	h.pushList(ctx, me.TenantID, l, "deleted")
	return c.NoContent(http.StatusNoContent)
}

// OrderTeamTodoLists serves PUT /:id/todo_lists/order {ids} (owners and members).
func (h *Handler) OrderTeamTodoLists(c *echo.Context) error {
	team, role, err := h.access(c, CanWrite)
	if role == "" {
		return err
	}
	return h.orderTodoLists(c, &team)
}

// OrderPersonalTodoLists serves PUT /todo_lists/order {ids}.
func (h *Handler) OrderPersonalTodoLists(c *echo.Context) error { return h.orderTodoLists(c, nil) }

func (h *Handler) orderTodoLists(c *echo.Context, team *uuid.UUID) error {
	var b idsBody
	if err := c.Bind(&b); err != nil {
		return malformed(c)
	}
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	if err := h.repo.OrderTodoLists(ctx, me.TenantID, b.IDs, team, me.UserID); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}

// ── Items ─────────────────────────────────────────────────────────────────────

// ListTodoItems serves GET /todo_lists/:list/items.
func (h *Handler) ListTodoItems(c *echo.Context) error {
	ctx := c.Request().Context()
	l, role, err := h.listParam(c, CanRead)
	if role == "" {
		return err
	}
	rows, err := h.repo.TodoItems(ctx, auth.MustIdentity(ctx).TenantID, l.ID)
	if err != nil {
		return err
	}
	out := make([]todoItemJSON, len(rows))
	for i, it := range rows {
		out[i] = toTodoItemJSON(it)
	}
	return list(c, out)
}

// itemBody reads an item write: assignee_id and due_at are applied only when present
// (null or "" clears them).
type itemBody struct {
	Text     *string
	Checked  *bool
	Assignee struct {
		Set bool
		ID  *uuid.UUID
	}
	Due struct {
		Set bool
		At  *time.Time
	}
}

func parseItemBody(raw []byte) (itemBody, bool) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return itemBody{}, false
	}
	var b itemBody
	null := func(v json.RawMessage) bool { s := string(bytes.TrimSpace(v)); return s == "null" || s == `""` }
	for k, v := range fields {
		switch k {
		case "text":
			if json.Unmarshal(v, &b.Text) != nil {
				return b, false
			}
		case "checked":
			if json.Unmarshal(v, &b.Checked) != nil {
				return b, false
			}
		case "assignee_id":
			b.Assignee.Set = true
			if !null(v) {
				var id uuid.UUID
				if json.Unmarshal(v, &id) != nil {
					return b, false
				}
				b.Assignee.ID = &id
			}
		case "due_at":
			b.Due.Set = true
			if !null(v) {
				var at time.Time
				if json.Unmarshal(v, &at) != nil {
					return b, false
				}
				b.Due.At = &at
			}
		}
	}
	return b, true
}

// validAssignee: none, or an owner/member of the list's team (a personal list takes none).
func (h *Handler) validAssignee(ctx context.Context, tenant uuid.UUID, l TodoList, id *uuid.UUID) (bool, error) {
	if id == nil {
		return true, nil
	}
	if l.TeamID == nil {
		return false, nil
	}
	role, err := h.repo.RoleOf(ctx, tenant, *l.TeamID, *id)
	if errors.Is(err, orm.ErrNotFound) {
		return false, nil
	}
	return err == nil && CanWrite(role), err
}

func badAssignee(c *echo.Context) error {
	return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "The assignee must be an owner or member of the team (personal lists take none).")
}

func readBody(c *echo.Context) ([]byte, error) {
	var raw json.RawMessage
	if err := c.Bind(&raw); err != nil {
		return nil, err
	}
	return raw, nil
}

// CreateTodoItem serves POST /todo_lists/:list/items {text, assignee_id?, due_at?} (owners and members).
func (h *Handler) CreateTodoItem(c *echo.Context) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	l, role, err := h.listParam(c, CanWrite)
	if role == "" {
		return err
	}
	raw, err := readBody(c)
	if err != nil {
		return malformed(c)
	}
	b, ok := parseItemBody(raw)
	if !ok || b.Text == nil {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Text must be 1-2000 characters.")
	}
	if ok, err := h.validAssignee(ctx, me.TenantID, l, b.Assignee.ID); err != nil {
		return err
	} else if !ok {
		return badAssignee(c)
	}
	it, err := h.repo.CreateTodoItem(ctx, TodoItem{TenantID: me.TenantID, ListID: l.ID, Text: *b.Text, CreatedBy: me.UserID})
	if err != nil {
		return todoError(c, err)
	}
	before := it
	if b.Assignee.Set || b.Due.Set {
		if _, it, err = h.repo.UpdateTodoItem(ctx, me.TenantID, it.ID, TodoPatch{SetAssignee: b.Assignee.Set, AssigneeID: b.Assignee.ID,
			SetDue: b.Due.Set, DueAt: b.Due.At}, me.UserID, time.Now()); err != nil {
			return todoError(c, err)
		}
	}
	h.pushItem(ctx, me.TenantID, l, it, "created")
	h.notifyAssignee(ctx, me, l, before, it)
	return c.JSON(http.StatusCreated, toTodoItemJSON(it))
}

// UpdateTodoItem serves PUT /todo_items/:item {text?, checked?, assignee_id?, due_at?} (owners and members).
func (h *Handler) UpdateTodoItem(c *echo.Context) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	it, l, err := h.itemParam(c)
	if err != nil || l.ID == uuid.Nil {
		return err
	}
	raw, err := readBody(c)
	if err != nil {
		return malformed(c)
	}
	b, ok := parseItemBody(raw)
	if !ok {
		return malformed(c)
	}
	if b.Assignee.Set {
		if ok, err := h.validAssignee(ctx, me.TenantID, l, b.Assignee.ID); err != nil {
			return err
		} else if !ok {
			return badAssignee(c)
		}
	}
	before, after, err := h.repo.UpdateTodoItem(ctx, me.TenantID, it.ID, TodoPatch{Text: b.Text, Checked: b.Checked,
		SetAssignee: b.Assignee.Set, AssigneeID: b.Assignee.ID, SetDue: b.Due.Set, DueAt: b.Due.At}, me.UserID, time.Now())
	if err != nil {
		return todoError(c, err)
	}
	h.pushItem(ctx, me.TenantID, l, after, "updated")
	h.notifyAssignee(ctx, me, l, before, after)
	return c.JSON(http.StatusOK, toTodoItemJSON(after))
}

// DeleteTodoItem serves DELETE /todo_items/:item (owners and members).
func (h *Handler) DeleteTodoItem(c *echo.Context) error {
	ctx := c.Request().Context()
	me := auth.MustIdentity(ctx)
	it, l, err := h.itemParam(c)
	if err != nil || l.ID == uuid.Nil {
		return err
	}
	if err := h.repo.DeleteTodoItem(ctx, me.TenantID, it.ID); err != nil {
		return todoError(c, err)
	}
	h.pushItem(ctx, me.TenantID, l, it, "deleted")
	return c.NoContent(http.StatusNoContent)
}

// OrderTodoItems serves PUT /todo_lists/:list/items/order {ids} (owners and members).
func (h *Handler) OrderTodoItems(c *echo.Context) error {
	ctx := c.Request().Context()
	l, role, err := h.listParam(c, CanWrite)
	if role == "" {
		return err
	}
	var b idsBody
	if err := c.Bind(&b); err != nil {
		return malformed(c)
	}
	if err := h.repo.OrderTodoItems(ctx, auth.MustIdentity(ctx).TenantID, l.ID, b.IDs); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}

// notifyAssignee tells a newly assigned user (not the caller assigning themselves).
func (h *Handler) notifyAssignee(ctx context.Context, me auth.Identity, l TodoList, before, after TodoItem) {
	a := after.AssigneeID
	if h.notifier == nil || a == nil || *a == me.UserID || (before.AssigneeID != nil && *before.AssigneeID == *a) {
		return
	}
	actor := "Someone"
	if us, err := h.users.ListByTenant(ctx, me.TenantID); err == nil {
		for _, u := range us {
			if u.ID == me.UserID {
				actor = displayName(u)
			}
		}
	}
	if _, err := h.notifier.Personal(ctx, me.TenantID, *a, notify.Message{Category: "teams",
		Title: actor + " assigned you a task", Body: after.Text, Link: todoLink(l)}); err != nil && common.Logger != nil {
		common.Logger.Warn("teams: assignment notification failed", zap.String("user", a.String()), zap.Error(err))
	}
}
