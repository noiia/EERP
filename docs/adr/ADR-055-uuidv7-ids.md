# ADR-055: Record ids are UUIDv7

## Status

Accepted.

## Context

Record ids were random UUIDv4. Each insert landed on a random page of every
index holding an id (primary key, foreign keys, junctions), which spreads
writes over the whole index, splits pages and wastes cache as tables grow.

## Decision

New record ids are UUIDv7: a millisecond timestamp, then random bits, so new
rows go at the end of the index. The column type and the API don't change.

- **Database**: `id` defaults to Postgres 18's native `uuidv7()`. The boot
  migration (`ensureTable`) also switches the default of tables created with
  `gen_random_uuid()`, once.
- **Go**: code that needs an id before inserting uses
  `uuid.Must(uuid.NewV7())`; the generic create does it for every entity.
- **Browser**: the Point of Sale's session id, the one record id made on the
  client, uses `uuidv7()` in `src/pos/session.ts`.

Existing ids are kept: they are referenced by other rows, object keys, links
and signed POS tickets, and both versions live together in one column.

These stay as they were, on purpose:

- deterministic ids (`uuid.NewSHA1`, seeds and module ids), which must come out
  the same every time;
- S3 object keys and UI-only ids (page blocks, graph tiles, diagram notes),
  which are not record ids and gain nothing from being ordered.

## Consequences

- Postgres 18 is required (already the only supported version).
- An id reveals when its record was created, to anyone who sees the id.
- An id is not a secret: links that grant access use their own random token.

## Pitfalls

- Never shorten an id to its **first** characters: ids made within about a
  minute share the first 8. Use the last ones (`id.slice(-8)`).
- `uuid.New()` is still v4: fine for a test's throwaway value, wrong for a
  record's id.
- Don't sort by `id` to get creation order: older rows have v4 ids. Use
  `created_at`.
