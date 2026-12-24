import 'server-only'

// @eerp/core-front — SERVER-ONLY public barrel.
//
// The BFF surface: the server ApiClient, RSC data loaders, and permission guards.
// The `server-only` marker makes importing this from a Client Component a build
// error. Populated across Phase 1 (1a ApiClient; 1c loaders; 1d guards).

// 1a — server ApiClient (BFF) + session cookie contract + error model. The error
// model is isomorphic (also on the client barrel); re-exported here so server code
// (BFF routes) can use ApiError/parseError without importing the client barrel.
export * from './src/api/ApiClient'
export * from './src/api/session-cookies'
export * from './src/api/errors'

// 1c — RSC data loader + server dispatcher.
export * from './src/views/loader'

// 1d — server-side permission guard.
export * from './src/auth/guards'

// Pure permission matcher (isomorphic; also on the client barrel) — server code
// (the home search index) needs it without importing the client barrel.
export * from './src/auth/permissions'

// 1e — module registry (isomorphic; also on the client barrel). Re-exported here so
// the catch-all route can resolve routes server-side without pulling the client
// stores (and their localStorage access) in through the client barrel.
export * from './src/registry'

// ERP base path (/app) — isomorphic; also on the client barrel.
export * from './src/navigation'

// Solid icons by name (the whole set — server-only so it never enters a browser
// bundle; the landing page resolves module tile icons with it).
export * from './src/views/solid-icon'
export type { IconDefinition } from './src/views/icons'
