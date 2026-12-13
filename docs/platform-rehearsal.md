# Multi-tenant development branch

**Status** — Isolated development and migration rehearsal only. No production cutover, billing, destructive cleanup, credential rotation or external provider activation has been approved.

## Architecture and rollout boundary

The Express monolith serves the existing React app and an opt-in workspace at `/platform`. All existing URLs, the NFC mount, employee registration policy, shared customer relationships, business access rules and provider workers remain on the original collections. See [the inventory](tenant-audit.md) and [dependency index](tenant-dependencies.tsv). No changes were made to the legacy financial formulas or external provider implementations.

One protected legacy partition owns both LOGIX and TAMQO. `legacy/partition.js` adds a fixed immutable ownership field on model creation with the flag enabled. Existing documents need a backfill. The old singleton settings, unscoped aggregate lookups, global uniqueness and jobs rely on the invariant that **only legacy data ever enters those collections**. Never insert platform orders, credentials or jobs there. The legacy ID is excluded from the platform router, even for an administrator. Separation into independent companies would require an approved allocation and shared-history migration.

All new companies share Tenant collections. Authenticated platform accounts use the existing opaque session schema in a separate collection and a separate HTTP-only cookie. The account namespace is distinct from legacy employees. Matching email addresses do not grant membership. Every organization URL is an untrusted selector. The server reloads active organization, membership, role and entitlements, then binds data access to that ObjectId. A per-organization transaction guard invalidates concurrent writes when permissions or modules change. This conservative serialization needs load testing. Order scopes apply to orders. Granting catalog, settings, audit or team permissions grants their organization-wide capabilities. Customer lists and financial reporting require organization-wide scope.

The organization switcher navigates to a fresh document. API requests carry an explicit organization URL and private reads disable caching. No organization is selected through a mutable global server session. Credentials, invitation codes and platform cookies must stay private.

## Isolated setup

Use Node 24, npm and a disposable MongoDB replica set. The existing start command runs legacy migrations and workers, so use a fresh test database with no live provider settings or pending production jobs. Keep production credentials out of this environment. A restored database for rehearsal must be separate from the application test database.

```sh
npm ci
npx playwright install chromium
npm run lint
npm run build
PLATFORM_ENABLED=true npm test
npm run test:platform-browser
for suite in browser delivery-browser tracking-browser tracking-layout-browser webhook-browser readiness-browser
do
  PLATFORM_ENABLED=true npm run "test:$suite" || exit 1
done
```

If the MongoDB test binary is already installed, set MONGOMS_SYSTEM_BINARY to its absolute path. All browser checks serve the built app. Run the following only with a disposable local replica set configured on the indicated port.

```sh
MONGODB_URI='mongodb://127.0.0.1:27017/platform_dev?replicaSet=rs0' \
CLIENT_URL=http://127.0.0.1:4000 PLATFORM_ENABLED=true PLATFORM_JOBS=false npm start
```

Open /platform on that origin. Register a platform account, select a business model, review modules, then create products and orders. Currency inputs are **integer minor units**. A plan requires its duration. A shipping item requires an address. Publish a workflow under the same name to create a new version. Explicitly assign the new version to products. Existing orders retain snapshots and workflow version references. The editor publishes linear flows. The REST API accepts branching transitions, required fields, role and team checks, proof URLs, approvals and deadlines.

Owners can create a role and issue a single-use invitation from Members. Deliver the code privately to the account holder. The recipient must sign in with the exact invited email and use Create or join within 24 hours. No email is sent. Account email ownership verification and account recovery are still required for public registration.

For metadata administration, add designated **platform account ObjectIds** to the comma-separated PLATFORM_ADMIN_IDS environment variable on the server, restart, then use /platform?admin. No wildcard, email or employee admin fallback exists. This area has no tenant record access capability. Suspension is explicit. Plan names are metadata. Entitlements may only be removed after the module is disabled.

## Integration boundaries

Server-side channel clients send POST /api/platform/intake with an Authorization Bearer key returned once on channel creation. Never put the key in browser JavaScript. The JSON contract requires a stable key per external order, customer name and phone, items with external code and quantity, total and currency. Include address for shipped items. Attribution is a list of key/value pairs. The endpoint resolves the organization from the hashed credential, validates the mapping and price and returns only orderNumber. A conflicting replay returns 409. There is no automatic third-party connection from choosing a source label.

Telegram connection secrets use the existing AES-GCM helper and require a private 32-byte hexadecimal DELIVERY_CREDENTIALS_ENCRYPTION_KEY. Only use isolated test credentials in development. The Test bot token button calls Telegram getMe. Automated tests intercept provider calls. The separate PLATFORM_JOBS flag enables subscription expiration and outbound Telegram polling when the platform is enabled. Leave it off during migration and until destinations and queued jobs have been reviewed. Existing legacy schedulers have independent behavior. Turning off PLATFORM_JOBS does **not** stop them.

A rule binds a trigger and source condition to a verified Telegram connection. Event and job writes commit with the order. A stale pre-send claim can be recovered. An uncertain in-flight delivery goes to review to avoid duplicate sends. Explicit rate limits retry up to five total sends. Never blindly requeue ambiguous sends. Job review and credential rotation require additional operational tooling before launch.

## Offline migration rehearsal

1. Obtain an authorized, protected snapshot and verified recovery copy. Restore into a dedicated, offline MongoDB instance with a database name prefixed rehearsal_. Disable TTL expiration on the isolated instance if it would mutate source records. Do not run the server, seed, standard migrate script, schedulers or any other writers against this copy.
2. The dedicated CLI accepts only literal loopback URLs with an explicit port and rehearsal database. It ignores MONGODB_URI. Dry run is the default and disables automatic database and index creation. Review counts and foreign ownership failures before applying.
3. Run twice and retain the logs. The command scans the full data set. Use a stable snapshot and allow time for per-record comparisons.

```sh
export REHEARSAL_URI=mongodb://127.0.0.1:27017/rehearsal_erp
node server/src/legacy/migrate.js
node server/src/legacy/migrate.js --apply
node server/src/legacy/migrate.js --apply
```

The script checks for conflicting ownership before tagging missing IDs in batches of 500. It retains global users, projects their original access into memberships and registers both brands in one excluded organization. Product and plan IDs are preserved with DZD prices converted exactly to minor units and original values retained in LegacyLink. A legacy production template documents the main transitions. Operational history, media, customer records, credentials, pending jobs, shipment references, sales, expenses and event routing stay in place. Orders get a separate linked allocation snapshot with shipping and payments stored once. No order creation or provider service is invoked.

On interruption, rerun against the unchanged copy. Inserts use set-on-insert and comparisons fail on projection drift. Conflicts are never repaired by overwriting data. A failure may leave partial additive changes. Inspect the error and restore a fresh isolated copy if needed. The verifier compares source counts and BSON fingerprints excluding organizationId before and after, checks brand revenue and refunds against legacy item calculations, and reports non-deleted, non-held totals in minor units. This does not certify complete historical reports. For cutover, compare all actual report periods, expense and cash ledgers, refund allocations, remittances, effective permissions, shipment IDs, tracking profile IDs and pending job destinations with the frozen source. Investigate every difference.

## Rollback and release gates

Stop admission to the test workspace. Stop the new poller, inspect any in-flight jobs, disable PLATFORM_JOBS and PLATFORM_ENABLED, and restart the previous build. Keep new collections, ownership fields, original indexes and backups. Do not delete, merge or replay data. On a rehearsal failure use a fresh isolated restore. Rolling the flag back does not transfer new tenant orders into legacy collections.

**Do not deploy this branch to production.** Required work includes production-derived reconciliation and recovery rehearsal, formal security and concurrency review, backups, hosted registration hardening, migration approval and a controlled tenant switch. The legacy projections are point-in-time records. They do not follow ongoing changes. No post-migration synchronization or legacy switch has been enabled.

## Remaining functional scope

- New tenants have catalog, orders, workflow, basic stock, confirmation, payments, refunds, expense totals, audit, channels, invitations, settings and metadata administration. The existing ERP remains the complete operational implementation for legacy employees.
- New tenants do not have full Shopify synchronization, Meta CAPI and insights, bot commands and callbacks, courier adapters, remittances, private Cloudinary attachments, general custom webhooks or equivalence with legacy imports and exports. Legacy providers remain on their original paths.
- Module definitions are broader than shipped features. Quotations, advanced marketing, team analytics, location-aware inventory, operational issues, automatic subscription renewal, advanced bundle fulfillment and complete automation management remain unfinished. Brand restrictions cover order visibility and creation. The catalog is organization-wide.
- New orders support manual and mapped channel creation, reassignment via API, confirmation, cancellation, workflow transitions, payments and refunds. Full post-creation editing, returns, independent parcel handling, brand-level payment and refund allocation, period reports and direct-sale parity are incomplete. A new tenant's summary is an all-time operational view. Record delivery costs as expenses. It does not reproduce legacy courier accounting.
- The admin area covers metadata, status, plan labels, entitlements, membership usage, health, jobs and audit. Detailed quotas, plan management, provider health and support access are unfinished. No support bypass or subscription enforcement is installed.

## Evidence on this branch

On Node 24.22.3, MongoDB 7.0.24 ephemeral replica sets and Playwright Chromium 1243, baseline lint, both builds, 348 server tests and six browser suites passed at f98cd99. The expanded run initially caught two shipment JSON snapshot failures. After correcting serialization all 355 server tests passed with PLATFORM_ENABLED=true. Lint, both builds, the six legacy browser suites and the workspace browser script passed. The standalone CLI ran in dry-run mode followed by two apply passes against local seeded data, verifying 40 source collections each time. A separate test exercised an isolated mixed order and refund allocation. No production data was available for reconciliation.
