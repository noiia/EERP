# Teams to-do lists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** team and personal to-do lists in Teams, with assignees, due times, assignment notifications and reminders.
**Architecture:** two excluded tables in `core/internal/teams`, Teams-style handlers (404 for the unseen, role checks),
live frames through `Pusher`, a 5-minute reminder sweep from `App.Run`; a `TodoPane` and sidebar sections in the shell.
**Tech Stack:** Go (orm, echo), React/MUI, vitest.
**Spec:** docs/superpowers/specs/2026-12-12-teams-todo-lists-design.md

## Global Constraints
- Every route under `/api/v1/teams` (jwtMw + ActiveGate); unseen list/item → 404 `NOT_FOUND`; a guest write → 403.
- Name 1–200 chars, text 1–2000; ≤ 200 live lists per team / per owner's personal lists, ≤ 1000 live items per list → 422.
- Reminder window: 24 h before `due_at`; sweep every 5 minutes; notification category `teams`.
- Links: personal `/teams/todo/<list>`, team `/teams/<team>/todo/<list>`.

## Review Focus
- An item id from another team / another user's personal list → 404 on every item route (not just list routes).
- A member removed from the team: their assigned items stop reminding; their old frames stop (audience = current members).
- `due_at` changed after the reminder was sent → a new reminder for the new time; cleared → none.
- Deleting a list while someone ticks an item → no resurrection (tick on a deleted item 404).
- Two replicas sweeping at once → one reminder (claimed `FOR UPDATE SKIP LOCKED`, marked in the same transaction).

### Task 1: Data and repository
**Files:** modify `core/internal/teams/models.go`, `core/modules/teams/module.go`; create `core/internal/teams/todo_repository.go`, `todo_repository_test.go` (package `teams_test`, `setup(t)` fixture).
**Interfaces — Produces:**
- `type TodoList struct { model.BaseModel; TenantID; TeamID *uuid.UUID; OwnerID uuid.UUID; Name string; Position int }` (`todo_list`), `type TodoItem struct { …; ListID; Text string; Checked bool; CheckedAt *time.Time; CheckedBy *uuid.UUID; Position int; AssigneeID *uuid.UUID; DueAt *time.Time; ReminderSentAt *time.Time; CreatedBy uuid.UUID }` (`todo_item`). Indexes: `todo_list (tenant_id, team_id)`, `todo_list (tenant_id, owner_id) WHERE team_id IS NULL`, `todo_item (list_id, position)`, `todo_item (due_at) WHERE checked = false AND reminder_sent_at IS NULL AND deleted_at IS NULL`.
- Repository: `ListTodoLists(ctx, tenant uuid.UUID, team *uuid.UUID, owner uuid.UUID) ([]TodoList, error)` (team lists when team set, else owner's personal), `TodoList(ctx, tenant, id) (TodoList, error)`, `CreateTodoList(ctx, TodoList) (TodoList, error)` (position last; `ErrTooMany` past 200), `RenameTodoList`, `DeleteTodoList(ctx, tenant, id) error` (items in the same tx), `OrderTodoLists(ctx, tenant, ids []uuid.UUID, team *uuid.UUID, owner uuid.UUID) error`, `TodoItems(ctx, tenant, list) ([]TodoItem, error)`, `TodoItem(ctx, tenant, id)`, `CreateTodoItem` (position last; `ErrTooMany` past 1000), `UpdateTodoItem(ctx, tenant, id uuid.UUID, p TodoPatch, actor uuid.UUID, now time.Time) (before, after TodoItem, error)` (row-locked; checked sets/clears checked_at/by; due change resets reminder_sent_at, or sets it to now when the new due is within 24 h), `DeleteTodoItem`, `OrderTodoItems`.
- [ ] Tests first (DB): CRUD round trip, positions append and reorder, delete list removes items, limits (seed 1000 via SQL), the due-reset rule, concurrent ticks of two items both kept.
- [ ] Implement, PASS, commit `feat(teams): to-do list storage (#116)`.

### Task 2: Handlers, routes, frames, assignment notification
**Files:** create `core/internal/teams/todo_handler.go`, `todo_handler_test.go`; modify `handler.go` (Mount).
**Interfaces — Consumes:** Task 1. **Produces:** handlers `ListTeamTodoLists, CreateTeamTodoList, ListPersonalTodoLists, CreatePersonalTodoList, UpdateTodoList, DeleteTodoList, OrderTeamTodoLists, OrderPersonalTodoLists, ListTodoItems, CreateTodoItem, UpdateTodoItem, DeleteTodoItem, OrderTodoItems`; frames `{type:"todo_list", action, list}` / `{type:"todo_item", action, list_id, item}`; `todoAccess(c, listID) (list TodoList, role string, err)` where personal = owner (role "owner") else 404.
- [ ] Tests first: role matrix (owner/member/guest/outside × each route; personal owner vs other user → 404); creator member renames own list, not another's (403); assignee must be owner/member (guest/outsider → 422), personal list assignee → 422; validation 422s; assignment notifies the assignee (stub Notifier) but not self-assignment; frames go to all team members (stub Pusher) / only the owner for personal.
- [ ] Implement, PASS, commit `feat(teams): to-do list API, live frames, assignment notifications (#116)`.

### Task 3: Reminder sweep
**Files:** create `core/internal/teams/todo_reminder.go` + test; modify `core/internal/app/app.go` (the 5-minute ticker beside event reminders).
**Produces:** `(*Handler).SendTodoReminders(ctx, now time.Time) (int, error)`.
- [ ] Tests first (DB, fixed `now`): item due in 23 h with assignee member → 1 notification, marked; second sweep → 0; due in 25 h → 0; past due → 0; team item without assignee → 0 and unmarked; personal item → owner notified; assignee no longer member → 0; checked → 0.
- [ ] Implement, PASS, commit `feat(teams): to-do due reminders (#116)`.

### Task 4: MCP and docs
**Files:** `core/internal/app/mcp_test.go` (operations listed, MCP enabled in the builder), `docs/adr/ADR-037-teams.md` (To-do lists section), `CLAUDE.md` (`internal/teams/` paragraph), `docs/mcp.md` if it enumerates Teams operations.
- [ ] Test, docs, commit `docs(teams): to-do lists (#116)`.

### Task 5: Frontend
**Files:** `src/teams/client.ts` (types + calls), `TeamsShell.tsx` (`routeOf`: `todo` views), `Sidebar.tsx` (team "To-do lists" section; personal "To do lists" before Direct messages; `useReorder`), `TeamsWorkspace.tsx` (renders `TodoPane`), create `TodoPane.tsx` + test, `TeamsDashboard.tsx` ("To do lists" tile before Direct messages), pages `app/app/teams/todo/page.tsx`, `todo/[list]/page.tsx`, `[id]/todo/[list]/page.tsx`, live frame handling (where chat frames are consumed), i18n (`shell.pot`, `fr.po`).
- [ ] Tests first: `routeOf` cases; Sidebar shows both sections and creates a list; TodoPane adds/ticks/edits/deletes/reorders, assignee picker lists owners/members only, late item flagged, "Assigned to me" and "Hide done" filter, guest sees read-only, a live frame updates it; Dashboard tile order.
- [ ] Implement, PASS, prettier (not on module views), typecheck, commit `feat(teams): to-do list pages (#116)`.

Then: `make test` alone, `make test-upgrade-docker`, final review, PR.
