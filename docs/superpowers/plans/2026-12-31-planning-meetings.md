# Planning meetings and client booking: build plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an EERP user sends a client a personal link, and the client books a time when the sender and chosen colleagues are all free.

**Architecture:** a new Go module, `core/modules/planning`, owns working hours, busy blocks and meetings. One service makes every meeting change, one function works out free time, and one server-redacted read serves other people's calendars. The staff screens are shell pages under `/app/planning`; the client page is `/booking/meeting?token=…` on the public site.

**Tech stack:** what the repository already uses. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-31-planning-meetings-design.md`

## Order

- Wave 1, can start now: tasks 1, 2, 3
- Wave 2: task 4 (needs 3), task 8 (needs 3)
- Wave 3: task 5 (needs 1, 4)
- Wave 4: tasks 6 and 7 (need 5)
- Wave 5: task 9 (needs 2, 6), task 10 (needs 7)
- Last: task 11 (needs all)

## Global constraints

- Branch from `dev`, PR to `dev`, with the CLA section ticked word for word.
- `make test` before every push. Coverage floors: core 85%, frontend 80%.
- Schema changes also run `make test-upgrade` or `make test-upgrade-docker`. New tables only: no upgrade step expected.
- Defaults: 30-minute meeting, link valid 30 days, notice 4 h, horizon 30 days, buffer 0, reminder 24 h (0 = off).
- Duration 5 to 480 minutes. Weekly recurrence only, every 1 to 12 weeks.
- Without a profile, a person counts as Monday to Friday, 09:00-18:00, in the sender's time zone.
- Someone else's private busy title, and a meeting's message, place, client email or token, never leave the server for a person not entitled to them.
- Errors go through `internal/httperr`; every user-facing text is translated, English and French.

## Review focus

- A client moves a meeting to a time overlapping its own current slot: allowed, it doesn't block itself (task 5).
- A busy block crosses midnight or a daylight saving change: the right hours stay blocked (task 4).
- The link expires, or the sender withdraws it, while the client has the page open: booking gives the neutral page, not an error (tasks 7, 10).
- The sender adds themselves or the same colleague twice: stored once (task 5).
- A mail scanner opens the link: nothing changes (task 7).

---

### Task 1: Share the calendar file code

**Files:** move `core/modules/event/ics.go` and its tests to `core/internal/ical/`; update the event module's callers.

**Produces:** `ical.Calendar{Method, Name, Events}`, `ical.Event{UID, Start, End, Summary, Location, Description, URL, Sequence, Cancelled}`, `(Calendar).Bytes() []byte`, `ical.MethodPublish`, `ical.MethodCancel`.

- [ ] Move the tests first, run them, see them fail to compile
- [ ] Move the code. Output stays byte-identical, including the `booking-<id>@eerp` identifiers
- [ ] `go test ./internal/ical ./modules/event` passes; commit `refactor(event): share the ics writer`

### Task 2: Let a module add a button to another module's form

View extensions can add fields and tabs today, but not header buttons.

**Files:** `core-front/packages/core-front/src/registry/extensions.ts` and its tests; the extensions row of `core-front/CLAUDE.md`.

**Produces:** operation `{ op: 'addHeaderButton', button: HeaderButtonDescriptor }`, appended to `headerButtons`.

- [ ] Failing tests: appended after existing buttons; works on a form with none; a duplicate name throws; the base descriptor isn't mutated; a non-form view throws
- [ ] Implement, run the engine tests, commit `feat(front): header buttons in view extensions`

### Task 3: Planning module, tables and personal availability

**Files:** `core/modules/planning/` (`module.json`, `module.go`, `models.go`, `access.go`, `availability.go`, `settings.go`, tests); `core/modules/all/all.go`; `core/internal/app/app.go`; `core/internal/mcpbridge/bridge.go`; `docs/adr/ADR-057-planning-calendars.md`.

**Produces:** models `Profile`, `Hours`, `Busy`, `BusySkip`, `Meeting`, `Participant`; `planning.ActiveGate`; `IsAdmin(ctx, perms) bool` on `planning:planning:admin`.

- Module: `type: go`, `app_mode: true`, `depends: [auth, contact]`, icon `calendar-check` or the closest one available.
- `planning_profile`, `planning_hours`, `planning_busy`, `planning_busy_skip`: `orm.WithExcluded()`.
- `planning_meeting` and `planning_meeting_participant`: readable on the generic surface, every generic write 405 `IMMUTABLE`. Excluded from the API: `token`, `message`, `place_value`, `client_email`.
- Meeting columns: `title, message, sender_id, contact_id, crm_id?, client_email, duration_minutes, place_kind, place_value, status, starts_at?, ends_at?, token, expires_at, locale, sequence, reminder_sent_at?`.
- Status: `proposed | scheduled | cancelled | expired`. Place: `video | phone | in_person`.
- Hand-written indexes: live profile per user; live participant per meeting; token; participants by user; scheduled meetings by start.
- Routes, JWT + permissions + `ActiveGate`, always the caller's own rows:
  - `GET|PUT /api/v1/planning/availability`: `{profile, hours}`, the PUT replacing all hours
  - `GET|POST /api/v1/planning/busy`, `PUT|DELETE /planning/busy/:id`, `POST /planning/busy/:id/skip {date}`
  - A busy write answers `conflicts`: booked meetings it overlaps
- `GET|PUT /api/v1/settings/planning` → `{reminder_hours}`, through `settings.Def`.
- Admit the `planning` root to MCP.

- [ ] Failing tests: overlapping ranges in one day 422; unknown time zone 422; interval 0 or 13 is 422; end before start 422; another user's busy block 404, for an administrator too; another tenant 404; generic meeting write 405; excluded columns absent from every generic answer, search and MCP; inactive module 404
- [ ] Implement, write the ADR, run the module, app and MCP tests plus `make test-upgrade`
- [ ] Commit `feat(planning): module, tables and personal availability`

### Task 4: Free time

**Files:** `core/modules/planning/recurrence.go`, `freetime.go`, tests.

**Produces:**
- `type Interval struct{ Start, End time.Time }`
- `func Occurrences(b Busy, skips []BusySkip, from, to time.Time) ([]Interval, error)`
- `func Starts(people []Person, rules Rules, d time.Duration, from, to, now time.Time) []time.Time`, pure, where `Person` holds hours, zone, buffer, busy and meetings
- `func (s *Service) FreeStarts(ctx, ex orm.Executor, tenant uuid.UUID, q FreeQuery) ([]time.Time, error)`, the only entry point; `FreeQuery{Sender, People, Duration, From, To, ExcludeMeeting}`

Starts fall on :00 and :30, plus :15 and :45 for 15 minutes or less, in the sender's time zone. Windows are capped at 31 days.

- [ ] Failing tests:
  - Paris 09:00-12:00 with 30 minutes gives 09:00 to 11:30
  - Paris and New York, both 09:00-18:00, share 15:00-18:00 Paris time; in the week of 15 March 2027, when only New York has changed its clocks, 14:00-18:00
  - "Thursday 17:00" stays 17:00 local across 28 March 2027
  - a block 22:00-02:00 blocks both days; an all-day block blocks the whole local day
  - every 2 weeks, an end date and a skipped date are honoured
  - a 15-minute buffer removes starts touching a meeting; a proposed meeting blocks nothing
  - notice and horizon come from the sender; `ExcludeMeeting` ignores that meeting
  - a deleted colleague is ignored
- [ ] Implement, run, commit `feat(planning): free time across several people`

### Task 5: Meeting service and messages

**Files:** `core/modules/planning/service.go`, `emails.go`, `category.go`, tests.

**Consumes:** `FreeStarts` (task 4), `ical` (task 1), `mail.Enqueue`, `notify.Personal`, the chatter repository.

**Produces, on `*Service`:**
- `Propose(ctx, tenant, sender uuid.UUID, in ProposeInput) (Meeting, error)`
- `Update`, `Resend`, `Withdraw`, `AskAgain`, `CancelByStaff`: `(ctx, tenant, caller, id, …) error`
- `ByToken(ctx, token string) (Meeting, error)`, which also decides the tenant
- `Book`, `Move`: `(ctx, token string, start time.Time) (Meeting, error)`; `CancelByToken(ctx, token string) error`
- `ErrTaken`, `ErrGone`, `ErrForbidden`, `ErrState`, `ErrNoSiteURL`

- Token: 32 random bytes, 64 hex characters.
- `Book` and `Move` run in one transaction: lock the meeting row, take `pg_advisory_xact_lock` on `planning.user|<id>` for each participant in sorted order, check with `FreeStarts`, then write. Adding a colleague to a booked meeting takes the same path.
- `AskAgain` frees the time, renews the link for 30 days and emails the client.
- Extending an expired invitation reopens the same link.
- Templates `planning.invitation`, `.confirmed`, `.moved`, `.choose_again`, `.cancelled`, `.reminder`, `.staff_booked`, `.staff_moved`, `.staff_cancelled`, in English and French.
- Calendar identifier `meeting-<id>`; the sequence goes up on every change. Emails, chatter lines and the write commit together; notifications go after the commit.
- The chatter line goes on the contact, and on the lead when there is one.

- [ ] Failing tests:
  - two clients book the same time at once: one succeeds, one gets `ErrTaken`
  - two meetings sharing one colleague in opposite participant orders: no deadlock
  - moving onto an overlap with itself works; a failed move keeps the old time
  - every change from every status, refused ones as `ErrState`
  - the sender listed among the colleagues is stored once
  - withdrawing a never-booked invitation sends nothing; after `AskAgain` it emails the client
  - no `site_url`: `ErrNoSiteURL` and no row
  - place rules, expired and unknown tokens, another tenant, a non-sender, an administrator cancelling
  - CRM inactive: a contact meeting still works
- [ ] Implement, run with `-race`, commit `feat(planning): meeting service and messages`

### Task 6: Staff API and shared calendar

**Files:** `core/modules/planning/handler.go`, `calendar.go`, tests; `app.go`; `docs/mcp.md`.

**Routes** under `/api/v1/planning`:
- `POST /meetings`, `GET|PUT /meetings/:id`; `POST /meetings/:id/resend|withdraw|ask_again|cancel`
- `GET /meetings/:id/link`: the sender only
- `GET /free?people=&duration=&from=&to=` → `{count, starts, assumed_hours: [user ids]}`
- `GET /people`: id, name, avatar flag
- `GET /calendar?people=&from=&to=` → `{data: [{kind: meeting|busy, user_id, start, end, title?, client?, meeting_id?}]}`, 31 days and 50 people at most

- [ ] Failing tests: a colleague sees "Busy" without a title, the owner sees it, a shared title shows; an administrator sees no private title; message and place only for participants; the link only for the sender; no token in any other answer; MCP gives the same redaction
- [ ] Implement, run the app and MCP tests, commit `feat(planning): staff API and shared calendar`

### Task 7: Public API, reminders and expiry

**Files:** `core/modules/planning/public.go`, `reminders.go`, tests; `app.go`; `core/internal/app/jobs.go`.

**Routes** under `/api/v1/meeting-links/:token`, without sign-in, with their own rate limit and outside MCP: `GET /`, `GET /slots?from=&to=`, `GET /calendar.ics`, `POST /book {start, phone?}`, `POST /move {start}`, `POST /cancel`.

- The answer holds title, message, duration, place, first and last names, status, times and language. Never emails or ids.
- Same 404 for any unusable token and while the module is inactive; 409 `TAKEN`; `Cache-Control: no-store`.
- Job `planning.sweep`, every 5 minutes: reminders once each, and `proposed` past its date becomes `expired`. `ByToken` refuses an expired link even before the sweep.

- [ ] Failing tests: unknown, expired, withdrawn, cancelled and inactive answers are identical; a GET never changes the row; no email address in any answer; move and cancel refused after the start; a phone the client corrects is kept on the meeting only; one reminder, none when booked inside the window, none at 0 h
- [ ] Implement, run, commit `feat(planning): client booking API, reminders and expiry`

### Task 8: Availability page

**Files:** `core/modules/planning/views/PlanningViews.ts`; `core-front/apps/shell/app/app/planning/availability/`; `core-front/apps/shell/src/planning/`; translations.

- Weekly hours, booking rules, and busy blocks with add, edit, skip one week and delete. A new block over a booked meeting shows a warning.
- The first visit saves a profile with the browser's time zone.

- [ ] Failing component tests: first visit; two ranges in a day; an overlap error on the right row; the recurrence form; skip; the conflict warning; phone width
- [ ] Implement, run the shell tests, commit `feat(planning): availability page`

### Task 9: Propose a meeting, and the meetings screens

**Files:** `core-front/apps/shell/app/app/planning/meetings/` (`new`, `[id]`); `PlanningViews.ts`; `core-front/apps/shell/src/planning/`; translations.

- `/planning/meetings` is an engine list; it opens on the caller's own meetings, with a filter for others.
- **Propose a meeting** on `/contacts/:id` and `/crm/:id` (task 2) opens the invitation form prefilled. A lead without a contact asks for one.
- **Meetings** tab on both forms.
- The form follows the spec's sketch: live free-time count, a zero warning, a note for colleagues on assumed hours, language, link end date.
- A meeting's page offers resend, copy link, withdraw, extend, ask for another time and cancel, by status and to the sender only. An administrator gets cancel.

- [ ] Failing tests: prefill from a contact and from a lead; a lead without a contact; place rules; the count refreshing; the zero warning still allowing a send; buttons by status and person
- [ ] Implement, run the shell and module view tests, commit `feat(planning): propose a meeting from contacts and leads`

### Task 10: The client's page

**Files:** `core-front/apps/shell/app/(site)/booking/meeting/page.tsx`; `core-front/apps/shell/src/website/meeting/`; translations.

- Follows the spec's sketch: opens on the first week with a free time, times in the browser's time zone, changeable.
- After booking: the meeting, its calendar file, Move and Cancel.
- In the invitation's language; not indexed; sends no referrer.

- [ ] Failing tests: picking and confirming; `TAKEN` reloads the times with a message; a dead link and one that dies while open show the neutral page; move keeps the old time until confirmed; no free time; changing the time zone; keyboard use and phone width
- [ ] Implement, run, commit `feat(website): client meeting page`

### Task 11: Guide, demo data and full run-through

**Files:** `docs/planning.md`, `CLAUDE.md`, `core-front/CLAUDE.md`, `docs/mcp.md`, `README.md`, the light demo seed.

- [ ] Write the guide: how free time works, who sees what, the meeting's life, and pitfalls (`site_url`, mail not configured, defaults)
- [ ] Demo data: hours, a private and a shared busy block, one proposed and one booked meeting
- [ ] Run the spec's "Done when" list in a browser with the dev mail catcher: send, book, move, cancel, and two clients racing for one time
- [ ] `make test` and `make test-upgrade`; commit `docs(planning): guide and demo data`
