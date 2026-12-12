# Password policy — short design (#114)

**Why:** passwords are checked in three places with three copies of "≥ 8 characters" (staff users
create/edit, the forced password change — which goes through the same users endpoint — and website
signup), answering 400 with one message. Weak passwords pass and errors differ by path.

**Approaches:** default policy A. 8 chars + all four kinds; B. today's rule, kinds opt-in;
C. 12 chars + all four kinds (**picked by the user**).

**Design:**
- **Policy** per workspace in `app_settings` key `auth.password_policy` (tenant-wide slot):
  `{min_length, require_upper, require_lower, require_digit, require_special}`. Absent = the default
  **12 / true / true / true / true**. `min_length` 8..72 (72 = bcrypt's input limit; the max length stays 72
  for every path). "Special" = any character that is not a letter or digit (Unicode-aware; spaces count).
- **One validator** in `internal/auth`: `PasswordPolicy.Check(pw) []string` returning the failed rule
  codes (`min_length`, `max_length`, `upper`, `lower`, `digit`, `special`); `ResolvePasswordPolicy(ctx, db, tenant)`.
- **Enforced on every path that sets a password:** `POST|PUT /api/v1/users` (non-blank password; blank still
  = locked / unchanged) and `POST /api/v1/website/auth/signup` (policy of the site tenant). Failure:
  **422 `VALIDATION_ERROR`** with `fields: ["password"]` and `rules: [<rule codes>]` and a readable message. LDAP/OIDC
  untouched (they never set a local password); existing hashes keep working (checked only when set);
  dev seeds (`admin`) are not API writes and stay as they are.
- **Settings:** `GET|PUT /api/v1/settings/auth/password_policy` (`settings:auth:read|write`), a card on
  Settings → Authentication. **Anonymous read** `GET /api/v1/auth/password_policy` (the site tenant's
  policy, nothing secret) so the signup page and the forced-change form show the rules live.
- **Frontend:** one shared rule checklist (each rule ticks as you type) on the forced password change,
  the staff user form's password field and website signup; the server's 422 codes map to the same labels.
- **MCP:** the two settings routes are admitted like `settings/auth`; docs/mcp.md if the catalog text changes.
- **Docs:** CLAUDE.md `internal/auth` paragraph.

**Non-goals:** password reset flow (none exists), history/expiry, breached-password lists.

**Pitfall:** the anonymous read answers the site tenant's policy; in a multi-tenant database a staff user of
another tenant may see that one live, while the server still enforces their own (the 422 lists the truth).

**Proof:** validator table tests (each rule, Unicode, 72-byte limit), handler tests for both paths (422 codes,
blank password still locks), settings round-trip + validation (min_length out of range → 400), frontend
checklist tests; `make test`.

**Left to the builder:** exact wording of rule labels (en + fr .po).

## Additions (asked after the first review)

**Weak existing passwords → wizard.** Only hashes are stored, so a weak password is spotted at a local
**staff** sign-in, while the plaintext is in hand: if it breaks the workspace policy, the user's
`must_change_password` is set and the session carries it, so the existing forced-change page (and the
permission middleware's lock to the self-credential route) takes over. That page becomes the wizard: the
rules checklist plus a **strength bar** (weak / fair / good / strong, from length and character variety —
guidance only, the rules decide). Not for website visitors (no forced-change page there) nor LDAP/OIDC.
Exception: the seeded admin (`admin`), in every environment — the seed already forces its change in production, and any new password must pass the policy.

**Admin password change → revoke the user's sessions (approach A, picked by the user).** When `PUT
/api/v1/users/:id` sets a non-blank password on **another** user: their refresh tokens are revoked, the
user's new `sessions_revoked_at` is set, and any access token (ERP or MCP) issued before it is refused
(401) — checked per request through `TokenService`, cached 30 s per user, so the user is signed out
within about 30 s (immediately on the replica that made the change); their live websocket connections
(presence, chat) are closed. A user changing their own password keeps their session. B (refresh
revocation only, up to the 6 h access TTL) was rejected as too slow.
