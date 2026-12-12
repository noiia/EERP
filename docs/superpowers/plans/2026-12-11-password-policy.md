# Password Policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One workspace password policy (default 12 chars + upper, lower, digit, special) enforced on every API path that sets a local password, editable in Settings → Authentication, shown live as a rule checklist.

**Architecture:** Go: `internal/auth/password_policy.go` (type, default, `Check`, store over the settings `Get/Set` interface `providers.Store` already uses); admin users + website signup call it and answer 422 with the failed rule codes. Frontend: the engine owns the rule check + `PasswordRules` checklist + a `PasswordPolicyOps` context, used by the engine's password widget; the shell provides the ops and reuses the checklist on the forced change and signup forms.

**Tech Stack:** Go (Echo v5), Next.js shell, `@eerp/core-front` engine, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-password-policy-design.md`

## Global Constraints

- Default policy `{min_length: 12, require_upper: true, require_lower: true, require_digit: true, require_special: true}`; stored at `app_settings` key `auth.password_policy`, company slot `uuid.Nil`.
- `min_length` 8..72 (else 400 on PUT). Max length 72 **bytes** on every path (bcrypt).
- Rule codes, in this order: `min_length`, `max_length`, `upper`, `lower`, `digit`, `special`. upper = `unicode.IsUpper` / `\p{Lu}`; lower = `IsLower` / `\p{Ll}`; digit = `IsDigit` / `\p{Nd}`; special = neither letter nor number (`!IsLetter && !IsNumber` / `[^\p{L}\p{N}]`). Length = runes / code points.
- Failure: HTTP 422, envelope `{"error": {"code": "VALIDATION_ERROR", "message": "<readable list>", "fields": {"password": [<codes>]}}}`.
- Blank staff password keeps today's meaning (create = locked, update = unchanged); LDAP/OIDC and dev seeds untouched.
- Go and TS checks must agree: one shared fixture `core/internal/auth/testdata/password_policy_vectors.json` (`[{policy, password, failed}]`) run by both test suites.

## Review Focus

- A password of exactly 72 bytes with multi-byte characters → accepted; 73 bytes → `max_length`, in Go and TS alike.
- A caseless letter (e.g. `中`) counts as a letter: not special, neither upper nor lower.
- A policy PUT with all `require_*` false and `min_length: 8` → stored and enforced (no rule silently reinstated).
- An unreadable stored policy → the default applies (never no policy at all).
- Signup on a site tenant whose policy differs from the staff tenant → the site tenant's policy.

---

### Task 1: Policy, validator and settings routes (Go)
**Files:** Create `core/internal/auth/password_policy.go`, `core/internal/auth/password_policy_test.go`, `core/internal/auth/testdata/password_policy_vectors.json`; modify `core/internal/app/app.go` (routes).
**Interfaces — Produces:**
- `type PasswordPolicy struct { MinLength int "min_length"; RequireUpper, RequireLower, RequireDigit, RequireSpecial bool }`, `DefaultPasswordPolicy`.
- `func (p PasswordPolicy) Check(pw string) []string` (nil when valid); `func (p PasswordPolicy) Message(failed []string) string`.
- `type PasswordPolicyStore struct` with `NewPasswordPolicyStore(settings settingsStore)`, `Load(ctx, tenant) (PasswordPolicy, error)` (absent/unreadable → default), `Save(ctx, tenant, p) error` (validates 8..72 → `ErrInvalidPasswordPolicy`).
- Handlers on `*PasswordPolicyStore`: `GetSettings` / `PutSettings` (`GET|PUT /api/v1/settings/auth/password_policy`, JWT + permission), `Public(tenant)` (`GET /api/v1/auth/password_policy`, anonymous, site tenant), and `func PasswordError(c, failed []string, p PasswordPolicy) error` writing the 422.
- [ ] Tests first: vectors file (each rule, the 72-byte edge, `中`, all-false policy) driven by `TestPasswordPolicyVectors`; `TestPasswordPolicyStore` (absent → default, round-trip, min 7/73 → error, garbage JSON → default); routes in the app route table (GET 200 anonymous for the public one; PUT 400 for min 7).
- [ ] Run: FAIL (undefined). Implement. Run: PASS. Commit `feat(auth): workspace password policy (#114)`.

### Task 2: Enforce on staff users and website signup
**Files:** `core/internal/auth/admin_handler.go`, `core/internal/auth/handler.go`, their tests, `core/internal/app/app.go` (wire the store into `NewAdminHandler`/`NewHandler` via a setter `WithPasswordPolicy(*PasswordPolicyStore)` each, nil = default policy).
- [ ] Tests first: POST/PUT `/users` with `short` → 422 codes; with a strong password → 201/200; blank → still locked / unchanged; signup with a weak password → 422 with codes, strong → 201; the site tenant's custom policy (all false, min 8) accepts `abcdefgh` on signup.
- [ ] Remove the old `< 8` checks (Go). Run tests: PASS. Update callers that post weak passwords in Go tests (`rg -n '"password"' core --glob '*_test.go'`). Commit `feat(auth): enforce the password policy (#114)`.

### Task 3: Frontend checklist
**Files:** engine `packages/core-front/src/views/password-policy.ts(x)` (`PasswordPolicy` type, `DEFAULT_PASSWORD_POLICY`, `failedPasswordRules(p, pw)`, `PasswordRules` component, `PasswordPolicyOpsProvider`/`usePasswordPolicyOps` `{ get(): Promise<PasswordPolicy | null> }`), export from the package index; `TextPasswordWidget` shows `PasswordRules` under the field when ops are mounted and the value is non-empty; shell `src/lib/password-policy-actions.ts` (server action `getPasswordPolicy`), provider in `app/app/layout.tsx`; `PasswordChangeForm.tsx` and `src/website/SiteAuthForm.tsx` (signup mode) render the checklist and block submit while rules fail; settings card on `AuthSettingsForm.tsx` (min length + four switches, PUT). i18n msgids in the shell `.po` files (en/fr).
- [ ] Tests first: `password-policy.test.ts` runs the same JSON vectors; widget test (checklist ticks); forced-change form refuses a weak password client-side and shows server 422 codes as labels; signup form same; settings card round-trip.
- [ ] Run: FAIL, implement, PASS. Commit `feat(front): live password rules (#114)`.

### Task 4: MCP, docs, full run
- [ ] MCP: admit `/api/v1/settings/auth/password_policy` if `settings/auth` is admitted (check `mcpbridge.New`); the anonymous route stays out. Add an assertion to `core/internal/app/mcp_test.go`.
- [ ] CLAUDE.md `internal/auth/` paragraph: the policy, paths, 422 shape, pitfall (anonymous read = site tenant). docs/mcp.md if the operation list changed.
- [ ] Light demo seed (`dev-seed.ts`) and e2e/frontend fixtures posting weak passwords → strong ones.
- [ ] `make test` alone, green. Commit `docs(auth): password policy (#114)`.

### Task 5: Session revocation on an admin password change
**Files:** `core/internal/auth/models.go` (`Users.SessionsRevokedAt *time.Time "sessions_revoked_at"`), create `core/internal/auth/revocation.go` (+ test), `core/internal/auth/token.go` (`WithRevocations`), `core/internal/middleware/jwt.go`, `core/internal/auth/admin_handler.go`, `core/internal/presence/hub.go` (`CloseUser(tenant, user uuid.UUID)`), `core/internal/app/app.go`.
**Interfaces — Produces:** `type SessionRevocations` (`NewSessionRevocations(db *orm.DB)`, `Revoke(ctx, user uuid.UUID) error`, `Revoked(ctx, user uuid.UUID, issuedAt time.Time) (bool, error)` — 30 s cache, a token issued before the revocation second is revoked); `(*TokenService).WithRevocations(r)` and `(*TokenService).Revoked(ctx, claims) (bool, error)` (nil = never); `(*AdminHandler).WithSessionRevoker(func(ctx, tenant, user uuid.UUID) error)`.
- [ ] Tests first: `TestSessionRevocations` (DB: not revoked → false; Revoke → a token issued a second before is revoked, one issued after is not; cache: a second Revoked call within 30 s makes no query); middleware test: a revoked identity gets 401; admin handler: password set on another user → revoker called once with (tenant, user); on self or blank password → not called; app flow: admin sets a user's password → that user's old access token is 401 and its refresh fails.
- [ ] Implement, run, PASS. Commit `feat(auth): revoke a user's sessions when an admin changes their password (#114)`.

### Task 6: Weak password at sign-in → forced change wizard with a strength bar
**Files:** `core/internal/auth/handler.go` (Login), `core/internal/auth/admin_repository.go` (`MarkMustChangePassword(ctx, id)`), `core/internal/app/app.go`; engine `password-policy.tsx` (`passwordStrength(pw): 0..4`, `PasswordStrengthBar`), shell `PasswordChangeForm.tsx` (wizard copy for a weak password, the bar), i18n.
- [ ] Tests first: login with a password breaking the policy → `must_change_password` set and the token carries it; a compliant password → unchanged; website login → never flagged; the development dev admin → not flagged; `passwordStrength` table (empty 0, short 1, … long varied 4); the form shows the bar and the weak-password explanation.
- [ ] Implement, run, PASS. Docs (CLAUDE.md internal/auth paragraph). `make test` alone. Commit `feat(auth): weak passwords change at sign-in, strength bar (#114)`.
