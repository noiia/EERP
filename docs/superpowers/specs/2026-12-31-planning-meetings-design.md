# Planning app, part 1: meetings and client booking

First of three projects, in this order:

1. **This one**: the Planning app's base (working hours, busy blocks, meetings) and client booking.
2. The planning itself: a 7-day calendar of meetings and tasks, filtered by person.
3. Calendar connectors: Google, iCloud, Outlook/Teams and custom, with generated Meet/Teams links.

Parts 2 and 3 get their own designs. This document names what they need from part 1 and no more.

## Why

Arranging a meeting with a client takes a back-and-forth over dates. Two people should gain from
removing it:

- **the client** picks the moment that suits them best, which is a better experience;
- **the EERP user** saves time: clients fill the user's planning for them.

## Goals

- From a contact or a CRM lead, send a client a link to choose a time for a meeting whose duration
  the user has already set.
- Offer only times when the sender **and** every chosen colleague are free.
- Let each user set working hours, and mark busy time once or as a recurring block.
- Let the client move or cancel the meeting from the same link, without an account.

## Non-goals (part 1)

- The 7-day calendar, and tasks in the planning (part 2).
- External calendars and generated video links (part 3). Until then a video link is pasted.
- A permanent "book me" page open to anyone: every link belongs to one client.
- Several clients on one invitation, paid meetings, group sessions (the Event app does those).
- Creating a meeting at a fixed time without inviting the client to choose.

## Anti-goals

- A client learning why a time is unavailable, or whose calendar blocks it.
- Two meetings booked over each other because two clients clicked at the same moment.
- A colleague reading the title of a private busy block.
- An approval step after the client's choice: it would cancel the time saved.

## Decided with the project owner

- One Planning app owns every calendar from the start; CRM and contacts only get a button.
- The user chooses the duration before sending.
- One link per invitation, tied to the client and the lead or contact, valid for one booking, and
  expiring. The client needs no account.
- Clients see working hours, minus busy blocks and booked meetings.
- An invitation has a sender and any number of chosen colleagues; the client sees times when all
  are free. Colleagues aren't asked first; they're notified once the client books.
- The client's choice is confirmed at once. Both sides get an email with a calendar file.
- The meeting is by phone, in person (address) or by video (pasted link for now).
- **What colleagues see** ("mixed"): client meetings show their title and client. Busy blocks show
  only as "Busy", unless their owner shares the title. Events from external calendars will always
  show as "Busy". Project tasks keep their own visibility rules.

## Approaches considered

1. **One Planning app owning calendars (chosen).** Being free is worked out in one place, and each
   part adds to the same base. Cost: the first version is modest, with lists rather than a week view.
2. **A Meetings app, then a Planning app reading it.** Meetings would work alone, but busy blocks and
   external events matter to both, so one app would always depend on the other.
3. **Extending the Event app.** The public booking flow exists, but it is built on public events,
   seats, waiting lists and payment, with no notion of a person or a recurring busy block.

## How it works

```mermaid
sequenceDiagram
    actor U as EERP user
    participant P as Planning
    actor C as Client
    U->>P: Propose a meeting (duration, colleagues, place)
    P->>C: Email with a personal link
    C->>P: Opens the link: times when everyone is free
    C->>P: Picks a time
    P->>P: Checks again under a lock, then confirms
    P->>C: Confirmation and calendar file
    P->>U: Notification and email (colleagues too)
```

```mermaid
stateDiagram-v2
    [*] --> proposed: invitation sent
    proposed --> scheduled: client picks a time
    proposed --> expired: link's end date passes
    expired --> proposed: sender extends the link
    proposed --> cancelled: sender withdraws it
    scheduled --> scheduled: client moves it
    scheduled --> proposed: sender asks for another time
    scheduled --> cancelled: client or sender cancels
```

### Sending an invitation

**Propose a meeting** sits on the contact form and the CRM lead form, and on the meetings list.

```
Propose a meeting
  Client       [ Claire Martin ]   claire@example.com
  Title        [ Project kick-off ]
  Duration     ( 15 ) (•30 ) ( 45 ) ( 60 ) ( Other: __ min )
  Colleagues   [ Marie x ] [ + ]
  Where        (•Video ) ( Phone ) ( In person )   [ https://… ]
  Message      [ optional text, shown to the client ]
  Link valid until  [ 30/01/2027 ]      Language [ French ]
  12 free times in the next 7 days
                               [ Cancel ]  [ Send invitation ]
```

- From a lead, the client is the lead's contact. A lead without one asks for a contact first.
- The email comes from the contact and can be changed for this invitation; the contact isn't changed.
- The free-time count updates with the duration and colleagues, so a sender sees that nothing is left
  **before** sending. Zero is a warning, not a refusal: time may free up.
- Place rules: video needs an `https://` link, in person an address, phone a number (the contact's
  by default; the client may correct it when booking).
- A sent invitation can be resent, its link copied, or it can be withdrawn. Copy and resend are for
  its sender only.
- The end date matters only while the client has no meeting: once one is booked, the link works until the
  meeting starts. An expired invitation can be extended, which reopens the same link.
- The client's language is prefilled (their website account's, else the workspace's) and can be changed
  in the dialog.

### What the client sees

The page is `/booking/meeting?token=…` on the public site, beside the existing `/booking/*` pages and
in the site's theme and language. `booking` is already a reserved page address.

```
Project kick-off
30 min · Video · with Paul Durand and Marie Petit
"Looking forward to discussing the project."

< Week of 5 January >                 Times shown in: Europe/Paris [change]
Mon 5         Tue 6         Wed 7         Thu 8         Fri 9
09:00         -             10:00         09:30         -
09:30                       10:30         14:00
14:00                                     14:30
                                                     [ Confirm Mon 5, 09:00 ]
```

- Times are in the client's own time zone, taken from the browser and changeable.
- The page opens on the first week with a free time. With none, it says so and invites the client to
  contact the sender by email.
- After booking, the same link shows the meeting, its calendar file, **Move** and **Cancel**. Moving
  keeps the current time until the new one is confirmed. Both stop once the meeting starts.
- A cancelled, expired, withdrawn or unknown link gives one neutral page. A client who cancelled needs
  a new invitation.
- Opening the link never changes anything: mail scanners open links too. Only a button does.
- If the time was taken meanwhile, the page says so and reloads the free times.

### When the sender can't make it

**Ask for another time** frees the booked time at once. The client is told that the meeting is off and
gets the same link, valid for a new 30 days, to choose again. The calendar entry disappears on both sides
until they do. If the sender then withdraws the invitation, the client is told, since they once had a
confirmed meeting.

### When someone is free

A start time is offered when, for **every** participant, the whole meeting:

- falls inside that person's working hours, in that person's time zone;
- overlaps none of their busy blocks, recurring occurrences included;
- overlaps none of their scheduled meetings, widened by their buffer;

and when it starts after the sender's minimum notice and before the sender's booking horizon.

Starts fall on the half hour, or the quarter hour for meetings of 15 minutes or less. Proposed
invitations hold no time, so several clients can be offered the same slot and the first one gets it.

Booking takes a transaction lock per participant, always in the same order, then checks all of the
above again before writing. This is what prevents double booking.

Changing working hours, or adding a busy block, never moves a booked meeting; adding a block over one
shows a warning. Free time lives behind one function in the module, so part 3 adds external events
there and nowhere else.

### Working hours and busy blocks

`/planning/availability`, for the signed-in user only:

```
Working hours            Time zone [ Europe/Paris ]
  Mon  09:00-12:00  14:00-18:00  [+]
  ...
  Sat  -
Booking rules   Notice [4] h   Horizon [30] days   Gap between meetings [0] min

Busy time                                               [ Add busy time ]
  Physio            Thu 17:00-18:00   every week           Shown as "Busy"
  Training          12-14 Jan, all day                     Title shared
```

- Several ranges a day are allowed; ranges of one day can't overlap.
- A busy block is timed or all-day, and once or weekly: chosen weekdays, every 1 to 12 weeks, with an
  optional end date. One occurrence can be skipped; changing one means skipping it and adding a
  one-off block.
- Recurring times are wall-clock times in the block's time zone, so daylight saving never shifts
  "Thursday 17:00".

## Data

Every table is per tenant with soft delete. Names are the builder's to adjust.

- `planning_profile`: one per user. Time zone, notice, horizon, buffer.
- `planning_hours`: user, weekday, from, to (local `HH:MM`, like `event_availability`).
- `planning_busy`: user, title, `share_title` (default false), start, end, all-day, time zone,
  recurrence (weekdays, interval, until); plus skipped dates.
- `planning_meeting`: title, message, sender, contact, optional CRM lead, client email, duration,
  place kind and value, status, start, end, link token and expiry, language, calendar sequence,
  reminder stamp.
- `planning_meeting_participant`: meeting and user, unique while live; the sender is one of them.

The invitation and the meeting are one row, because one becomes the other.

## Rules and access

- The module is `core/modules/planning` (`type: go`, `app_mode: true`), depending on `contact`. CRM is
  **optional**: without it, only the contact button exists.
- Working hours, rules and busy blocks: their owner reads and writes them, nobody else, administrators
  included. An administrator here is anyone holding `planning:planning:admin` (`*:*:*` includes it).
- Meetings: every user with planning read access sees the title, client, time, participants and status.
  The message and the place go to participants only. Only the sender edits, resends, withdraws, asks
  for another time or cancels, except that an administrator can cancel any meeting.
- Another person's calendar is served by **one** read (`people`, `from`, `to`) that answers meetings
  and "Busy" ranges already redacted on the server. Part 2 draws its week from it. The browser never
  receives a private title in order to hide it.
- Choosing colleagues uses a minimal staff directory, as Teams does, so it needs no user-administration
  permission.
- Before the client books, title, message, place, expiry, duration and participants can change. After,
  only the title, message, place and participants; adding a colleague who is busy then is refused.
- Meetings are never deleted, only cancelled.
- Every write goes through the meeting service, MCP and crons included.

The public routes have no sign-in: the token (32 random bytes) is the only key, and it also decides the
tenant. They are rate-limited, answer the same 404 for any unusable token and while the module is inactive, and
409 when the chosen time is no longer free. They are never
indexed or cached, and send no referrer. The token never appears in an ordinary API answer. It is stored
readable, like the Event app's cancel token, because reminders and resends must contain the link.

## Messages

Email templates (English and French, editable in Settings), in the client's language:

- to the client: invitation, confirmation, moved, choose another time, cancelled, reminder;
- to participants: booked, moved, cancelled, each with an in-app notification (category `planning`).

Confirmations, moves and cancellations carry a calendar file with a stable identifier, so the entry in
the client's calendar updates or disappears. Reminders go once, 24 hours before; a workspace setting
changes the delay, and 0 turns them off. A meeting booked inside that window gets none. Withdrawing an
invitation the client never booked sends nothing.

The contact and the lead get a chatter line when an invitation is sent, booked, moved or cancelled, and
a **Meetings** tab listing their meetings.

`site_url` must be set, otherwise emailed links lead nowhere: sending is refused with that reason.

## Edge cases

- A colleague who never opened Planning counts as Monday to Friday, 09:00-18:00, in the sender's time
  zone; the dialog says so. Opening Planning creates the profile with the browser's time zone.
- EERP can't disable a staff account today, and part 1 doesn't add that. If a colleague's account is
  deleted, they stop counting and the client no longer sees their name. If the sender's is, their open
  links stop working; booked meetings stay, and an administrator can cancel them.
- In a database shared by several tenants, the page shows the public site's theme, whichever tenant sent
  the link. This is how the public site works today; the meeting itself is always the right tenant's.
- Deleting a contact doesn't cancel its meetings.
- Deactivating CRM keeps the meetings and hides their link to the lead.

## Next to the Project app

Project already has a **Planning** menu (My day, Timesheet week, Workload, Portfolio) and weekly hours
per person for workload (`project_capacity`). Part 1 leaves both alone: capacity is how many hours
someone can plan, working hours are when a client may book. Part 2 decides how the two sit together.

## Calls made while writing

These were not discussed; each can be changed without reworking the rest:

- defaults: 30-minute meeting, link valid 30 days, notice 4 hours, horizon 30 days, no buffer;
- durations from 5 minutes to 8 hours;
- busy blocks repeat weekly only, not monthly;
- the sender moves a booked meeting by asking the client to choose again, not by imposing a time;
- asking for another time frees the old one at once;
- the client's language can be chosen in the dialog;
- colleagues' names are shown to the client;
- the calendar file code moves out of the Event app into a shared package, used by both. The Event
  app's slot calculation stays where it is: it counts seats on one event, not several people's time.

## Done when

- A client books, moves and cancels from the emailed link, on a phone, without an account.
- Two clients confirming the same time together: one succeeds, the other is offered new times.
- With two colleagues in different time zones, across a daylight saving change, only shared free times
  appear.
- A colleague sees "Busy" for a private block in every API answer, MCP included.
- Tenant isolation and the public routes' failures are tested; coverage floors hold.
- An ADR, a guide, `CLAUDE.md` and `docs/mcp.md` are written in the same work.
- `make test-upgrade` passes. New tables only, so no upgrade step is expected.

## Left to the builder

Table and route names, how redaction is wired into the engine's lists, how the button and tab attach to
other modules' forms, the recurrence storage format, screen details beyond the sketches, and how the work
is split into issues.
