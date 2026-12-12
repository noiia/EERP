# Teams: to-do lists (#116)

**Why.** Teams has channels, direct conversations and files, but a team's shared tasks live in message
checkboxes that scroll away. A to-do list is a third kind of Teams page that stays put: a team's lists for
shared work, and personal lists for one's own.

## Goals
- Team lists: any number per team; owners and members edit, guests read.
- Personal lists: private to their owner; a **To do lists** section comes before **Direct messages** in the
  personal sidebar.
- Items: text, a tick, an optional **assignee** and an optional **due date and time**; late items show in red;
  an "Assigned to me" filter; assigning someone notifies them; a **reminder** notification is sent before the due time.
- Live for everyone viewing; two people ticking at once both keep their tick.

**Non-goals (v1):** sharing a personal list, cross-list "my tasks" page, recurring items, sub-items, comments
on items, a per-workspace reminder setting.
**Anti-goals:** a second project-management app (Project already has tasks); notifications nobody asked for.

## Approaches (user picked **C**)
- A. Text + tick only — the simplest.
- B. A + optional assignee and due date, assignment notification, "Assigned to me", late in red.
- **C. B + a due-date reminder** (a background sweep) — picked.

## Design (decided)
**Data** (`core/internal/teams`, `orm.WithExcluded()` like every Teams table, soft-deletable):
- `todo_list`: `tenant_id`, `team_id` (NULL = personal), `owner_id` (the creator), `name` (1–200 chars),
  `position` (sidebar order, shared within a team / the owner's own for personal lists).
- `todo_item`: `tenant_id`, `list_id`, `text` (1–2000), `checked`, `checked_at`, `checked_by`, `position`,
  `assignee_id` (nullable), `due_at` (nullable `TIMESTAMPTZ`), `reminder_sent_at` (nullable), `created_by`.
- Limits: 200 live lists per team / per user's personal lists, 1000 live items per list (422).

**Access** (Teams rules: everything a caller may not see is **404**, never 403):
- Team list: read = any team role; create a list and add/tick/edit/reorder/delete items = owner or member;
  rename/delete a list = its creator (member) or a team owner (`CanEditItem`). Guests: read only (403 on writes
  they can see, as elsewhere in Teams).
- Personal list: its owner only; anyone else 404.
- An assignee must be a team owner or member of the list's team (422 otherwise); a personal list's items take
  no assignee (422).
- Deleting a list soft-deletes its items in the same transaction.

**Routes** (under `/api/v1/teams`, `jwtMw` + `ActiveGate`, like the rest of Teams):
- `GET|POST /:id/todo_lists` (team), `GET|POST /todo_lists` (personal), `PUT|DELETE /todo_lists/:list`
  (`{name}`), `PUT /:id/todo_lists/order` + `PUT /todo_lists/order` (`{ids}`).
- `GET|POST /todo_lists/:list/items`, `PUT /todo_items/:item` (partial: `text`, `checked`, `assignee_id`
  (`""` clears), `due_at` (`null` clears)), `DELETE /todo_items/:item`, `PUT /todo_lists/:list/items/order`.
- Each item is its own row and a tick is a single-row update, so concurrent ticks never overwrite each other.

**Live:** after each write a frame goes through `presence.Hub.SendToUsers` to the list's audience (the team's
members — guests included — or the personal list's owner): `{type: "todo_list", action, list}`,
`{type: "todo_item", action, list_id, item}` with `action` `created|updated|deleted`.

**Notifications** (`notify.Personal`, category `teams`, link `/teams/<team>/todo/<list> (team) or /teams/todo/<list> (personal)`):
- Assignment: when an item's assignee becomes someone other than the caller — "<actor> assigned you: <text>".
- Reminder: `teams.SendTodoReminders`, every 5 minutes from `App.Run` (like the event reminders), claims
  (`FOR UPDATE SKIP LOCKED`) live, unchecked items whose `due_at` is within the next **24 hours** and not past,
  with `reminder_sent_at` NULL, and notifies the assignee — or, on a personal list, the owner. A team item with
  no assignee gets none (it stays unmarked, so assigning it later still reminds). The recipient must still be
  able to read the list. Setting or changing `due_at` resets `reminder_sent_at`; a due time set already inside
  the 24 h window is marked as sent at once (no reminder right after you typed it).

**Frontend** (`core-front/apps/shell/src/teams`):
- Sidebar: in a team, a **To-do lists** section under Channels (+ for owners/members, reorder via
  `useReorder`); in the personal view, **To do lists** before Direct messages.
- A `TodoPane`: the list name (rename/delete per the rules), items with a checkbox, inline text edit, an
  assignee picker (team owners/members), a due date-and-time field, delete, drag reorder, an "Add an item"
  field, an "Assigned to me" toggle and "Hide done"; late = unchecked with `due_at` in the past, in red.
  Live frames update it in place.
- i18n (en/fr) for every new string.

**MCP:** the routes are under the `teams` root, already admitted, so they become operations by themselves;
a test asserts them and `docs/mcp.md` lists them.
**Docs:** ADR-037 (a "To-do lists" section), CLAUDE.md's `internal/teams/` paragraph.
**Upgrade tool:** two new tables only — no step; `make test-upgrade-docker` before pushing.

## Left to the builder
Exact frame payload shapes, the TodoPane's layout, how "Hide done" and "Assigned to me" persist (session),
reminder text wording.
