package auth

import (
	"time"

	"core/orm/model"

	"github.com/google/uuid"
)

// User represents an EERP user account.
// password_hash is excluded from the API in code via WithExcludeFields (fail-closed);
// it is intentionally not relying on api.yaml for that guarantee.
type Users struct {
	model.BaseModel
	Email        string `db:"email"`
	PasswordHash string `db:"password_hash"`
	// Username is an optional handle, separate from Email — nullable (not every
	// tenant/user needs one) and NOT unique-constrained (same posture as
	// Name/Surname below: a display convenience, not an identifier anything
	// else in the system keys off). How it RENDERS (with or without a leading
	// "@") is a workspace-wide display choice, not stored here — see
	// internal/settings.AccountsUsernameAtFormatKey.
	Username *string `db:"username"`
	// Name/Surname/DisplayName/JobTitle/Phone are plain profile fields, all
	// optional (blank string default, same as every other free-text column in
	// this codebase — e.g. Roles.Description) so existing users need no
	// backfill. DisplayName is independent of Name+Surname (not derived) —
	// some tenants prefer a name order or a nickname the two parts alone can't
	// express.
	Name        string `db:"name"`
	Surname     string `db:"surname"`
	DisplayName string `db:"display_name"`
	JobTitle    string `db:"job_title"`
	Phone       string `db:"phone"`
	// Address* — the same 7-sibling-column composite the `type: 'address'`
	// field widget expects (see core-front's AddressWidget and
	// propertymanagement.PropertyManagement's identical block), prefixed
	// "address_" to match the frontend field name 'address'.
	AddressNumber     *int   `db:"address_number"`
	AddressComplement string `db:"address_complement"`
	AddressStreet     string `db:"address_street"`
	AddressZipCode    string `db:"address_zip_code"`
	AddressCity       string `db:"address_city"`
	AddressState      string `db:"address_state"`
	AddressCountry    string `db:"address_country"`
	// PreferredLocale is the user's display-language choice. nil inherits the
	// tenant default (app_settings "i18n.default_locale"); the reserved value
	// "source" forces the untranslated source language.
	PreferredLocale *string `db:"preferred_locale"`
	// PreferredCurrency is a website visitor's display currency (ISO 4217),
	// picked in the site footer. nil follows the site default
	// (website.localization). Unused for ERP staff.
	PreferredCurrency *string `db:"preferred_currency"`
	// ActiveCompanyID is the caller's current company selection — nil until
	// company.Repository.ResolveActive lazily bootstraps it on first touch of
	// any company-scoped setting, same posture as PreferredLocale.
	ActiveCompanyID *uuid.UUID `db:"active_company_id"`
	// MenuOrder is the user's home menu tile order: a JSON array of module
	// names ("settings" for the Settings tile). nil = module order.
	MenuOrder *string `db:"menu_order"`
	// MustChangePassword forces a self-service credential change before the
	// caller can touch anything else (core/internal/middleware.PermissionMiddleware
	// enforces it; the JWT carries it as a claim, resolved once at token issue —
	// same posture as Roles/Groups/Permissions). Set true by SeedDevAdmin for a
	// freshly-created default admin in production mode; cleared the moment any
	// password change goes through UpdateProfile, regardless of who performed it.
	MustChangePassword bool `db:"must_change_password"`
	// SessionsRevokedAt: access tokens issued at or before this second are
	// refused (SessionRevocations) — set when an admin changes the password.
	SessionsRevokedAt *time.Time `db:"sessions_revoked_at"`
	// Avatar is the picture flag of the (users, id, avatar) anchor — true while
	// an LDAP-synced photo exists. Nullable so existing databases gain it.
	Avatar *bool `db:"avatar"`
	// Kind separates ERP staff ("" — internal, the column default) from
	// self-registered website visitors ("website", ADR-024). A website user's
	// token carries aud=website and is refused by every ERP route.
	Kind string `db:"kind"`
	// EmailVerifiedAt is set once a website user confirms their address
	// (spec 4); nil = unverified. Unused for internal users.
	EmailVerifiedAt *time.Time `db:"email_verified_at"`
	// VerifyTokenHash is the sha256 hex of the pending email-verification
	// token ("" once verified); only the hash is stored, the raw token only
	// ever travels in the email. Never serialized.
	VerifyTokenHash string     `db:"verify_token_hash" json:"-"`
	VerifyExpiresAt *time.Time `db:"verify_expires_at" json:"-"`
}

// KindWebsite is Users.Kind for a website (visitor) account.
const KindWebsite = "website"

// IsWebsite reports whether u is a website (visitor) account.
func (u Users) IsWebsite() bool { return u.Kind == KindWebsite }

// Role is a named set of permissions scoped to a tenant.
type Roles struct {
	model.BaseModel
	Name        string `db:"name"`
	Description string `db:"description"`
	// TechnicalName is a stable slug distinct from Name (which stays mutable
	// and is the identifier the existing permission system/JWT roles claim
	// already relies on — untouched by this field). It's what a field's
	// group-gating list matches against, and what other roles reference via
	// RoleBelongs. Nullable: the ORM's struct-tag migration has no unique
	// modifier, so the unique index (auth module's Migrate) is hand-written
	// SQL scoped to non-null values — existing roles simply don't
	// participate until someone sets one.
	TechnicalName *string `db:"technical_name"`
}

// RoleBelongs is a role's self-referential "implied role" edge (Odoo's
// implied_ids): RoleID belongs to BelongsToRoleID, so a user holding RoleID
// transitively inherits BelongsToRoleID's groups (see
// UserRepository.FindGroups). Unlike UserRoles/RolePermissions this carries
// model.BaseModel (a single uuid PK) rather than a composite PK, because it's
// registered on the generic CRUD surface so the frontend's many2many chips
// widget can address one link by its own row id.
type RoleBelongs struct {
	model.BaseModel
	RoleID          uuid.UUID `db:"role_id" json:"role_id"`
	BelongsToRoleID uuid.UUID `db:"belongs_to_role_id" json:"belongs_to_role_id"`
}

// AccountRoleTypes is the catalog of fixed rights a role can hold on a
// "view" (entity) — one row per deny/read/write/delete, seeded once
// (core/internal/auth's SeedDefaultRoles) and not meant to be
// created/renamed through the UI, though nothing stops an admin from doing
// so. Rides the generic CRUD surface (like sale.SaleTax) so
// RoleViewPermission's own `rights` many2many tags field below needs no
// bespoke widget.
type AccountRoleTypes struct {
	model.BaseModel
	Name string `db:"name" json:"name"`
}

// RoleViewPermission is one row of a role's "which views it can see" table —
// the Role form's own first notebook page (roleFormDescriptor). Entity names
// a frontend view by its Go route prefix, the same bare-string convention
// internal/savedfilter.SavedFilter.Entity already uses — still just a plain
// string column, but picked in the frontend from a live catalog of every
// generic-CRUD-registered route prefix (GET /api/v1/views,
// internal/settings.GetViewCatalog) rather than freehand typed, so it always
// reflects this deployment's compiled-in modules. Its own `rights`
// many2many (RoleViewPermissionRight, below) tags which of
// deny/read/write/delete this role holds on it. Rides the generic CRUD
// surface so the embedded RelationListWidget table needs no bespoke
// endpoint.
//
// DATA MODEL AND UI ONLY as introduced: this table does NOT yet feed
// core/internal/middleware's route-permission checks (the module:resource:
// action DSL / PermissionRepository.Has), which stay the sole enforcement
// path — a role's REAL access is still whatever role_permissions grants it.
// Wiring this table into enforcement is a deliberate, separate follow-up.
type RoleViewPermission struct {
	model.BaseModel
	RoleID uuid.UUID `db:"role_id" json:"role_id"`
	Entity string    `db:"entity" json:"entity"`
}

// RoleViewPermissionRight is the many2many junction behind
// RoleViewPermission's own `rights` tags field — mirrors sale.SaleLineTax
// exactly, scoped to a role-view row instead of a sale line.
type RoleViewPermissionRight struct {
	model.BaseModel
	RoleViewPermissionID uuid.UUID `db:"role_view_permission_id" json:"role_view_permission_id"`
	AccountRoleTypeID    uuid.UUID `db:"account_role_type_id" json:"account_role_type_id"`
}

// Permission represents a single capability using the "module:resource:action" DSL.
//
// Deliberately does NOT embed model.BaseModel: it now carries a promoted
// TenantID, and Permissions is a global catalog shared across every tenant
// (its Code is the natural key — see handler.go's RightsHandler.reconcile,
// which Upserts on it) — the same "hand-declare the fields you actually
// want" opt-out pictures.Picture/attachments.Attachment already use to skip
// BaseModel's DeletedAt.
type Permissions struct {
	ID          uuid.UUID  `db:"id,pk"`
	CreatedAt   time.Time  `db:"created_at"`
	UpdatedAt   time.Time  `db:"updated_at"`
	DeletedAt   *time.Time `db:"deleted_at,softdelete"`
	Code        string     `db:"code"`
	Description string     `db:"description"`
	Module      string     `db:"module"`
}

// UserRoles is the join between users and roles — a user's assigned roles,
// which act as an Active Directory-style group membership (a user can hold
// several). Carries model.BaseModel (like RoleBelongs) rather than a
// composite PK, so it's registered on the generic CRUD surface and the
// User form's `role` many2many tags field can address one link by its own
// row id via RelationTagsWidget/RelationOps, with no bespoke endpoint.
//
// TenantID used to be hand-declared here as a *uuid.UUID (nullable) purely
// so auto-migration's ADD COLUMN could add it to the pre-existing (pre-
// BaseModel) user_roles table without a NOT NULL failure on any row already
// there. Now that TenantID is BaseModel's own (non-pointer) promoted field,
// module.go's Migrate backfills any NULL row left over from that era and
// ALTERs the column to NOT NULL before this struct's shape can drift from
// the actual DDL — see that Migrate's own doc comment.
type UserRoles struct {
	model.BaseModel
	UserID uuid.UUID `db:"user_id" json:"user_id"`
	RoleID uuid.UUID `db:"role_id" json:"role_id"`
}

// RolePermission is the join between roles and permissions (no BaseModel — composite PK).
type RolePermissions struct {
	RoleID       uuid.UUID `db:"role_id,pk"`
	PermissionID uuid.UUID `db:"permission_id,pk"`
}

// RefreshToken stores a bcrypt hash of an issued refresh token.
// The raw token is never persisted — only its hash.
//
// Deliberately does NOT embed model.BaseModel: it now carries a promoted
// TenantID, and a refresh token is scoped by UserID, not directly by
// tenant — the same "hand-declare the fields you actually want" opt-out
// Permissions above takes.
type RefreshTokens struct {
	ID        uuid.UUID  `db:"id,pk"`
	CreatedAt time.Time  `db:"created_at"`
	UpdatedAt time.Time  `db:"updated_at"`
	DeletedAt *time.Time `db:"deleted_at,softdelete"`
	UserID    uuid.UUID  `db:"user_id"`
	TokenHash string     `db:"token_hash"`
	ExpiresAt time.Time  `db:"expires_at"`
	Revoked   bool       `db:"revoked"`
}
