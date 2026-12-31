# Multi-tenant Business Operations Platform

The Logix × Tamqo ERP now runs as one organization of a multi-tenant
platform. Other companies can sign up, configure brands, modules, roles and
workflows, and operate on the same deployment without company-specific code.
This document covers the architecture, the migration, deployment, rollback
and the current limits. Branch: `feat/multi-tenant-platform`.

## 1. Audit summary (before the change)

| Area | Finding |
|---|---|
| Tenancy | None. Every collection was global; ~50 files referenced `LOGIX`/`TAMQO`. |
| Business model | `BUSINESS = [TAMQO, LOGIX]` enums on items, expenses, sales, categories, agencies; `businessType` = `LOGIX_ONLY`/`TAMQO_ONLY`/`PARTNERSHIP`; revenue in `logixRevenue`/`tamqoRevenue`. |
| Catalog | `LogixProduct` (products) and `TamqoPlan` (subscriptions), selected by business code. |
| Permissions | Global `User.role`, `permissions`, `businessAccess`; `SUPER_ADMIN` bypasses `can()`. |
| Singletons | `TrackingSetting('tracking')`, `TelegramSetting('telegram')`, `RegistrationSetting('registration')`, `DeliverySync*`, `MetaWorkspace` keyed `LOGIX`/`TAMQO`. |
| Global uniques | customer phone, wilaya code, default source, expense category, import mapping/fingerprint, expense source key, issue-type code, agency code, Telegram `update_id`. |
| Workers | Telegram outbox + webhook inbox, Meta CAPI outbox, Shopify sync, ABEX webhooks, delivery sync, media cleanup: all claim globally. |
| Public entry points | Landing intake (HMAC), built-in pages, Shopify webhooks (env secret), Telegram webhook, ABEX webhooks. |
| Baseline | 348/348 tests, build OK, lint: 20 errors only in two untracked `scripts/*.tmp.mjs` files. |

## 2. Architecture

```
server/src/
├── core/tenancy/      context (AsyncLocalStorage), tenant plugin, member scoping,
│                      models (Organization, Brand, Location, Role, Team,
│                      Membership, Invitation), membership resolution, middleware
├── modules/
│   ├── organizations/ onboarding service, /api/organizations, /api/org/*
│   ├── catalog/       universal CatalogItem + routes
│   ├── workflows/     versioned definitions, engine, routes
│   ├── events/        DomainEvent outbox, automations, worker
│   └── finance/       brand finance summary
├── platform/          plans, platform settings, support grants, platform audit, routes
├── migrations/        platform.js (backfill, validation, index replacement)
shared/                modules.js, roleTemplates.js, businessTemplates.js, workflows.js
```

### Tenant isolation
- **Organization context** is derived from an authenticated membership. The
  client sends `X-Organization-Id`; the server accepts it only for an active
  membership (otherwise 403), falling back to the session's selection.
- **Tenant plugin** (`core/tenancy/plugin.js`) is applied to every
  organization-owned model. In a context it adds the organization filter to
  every find/update/delete/count/distinct, prepends `$match` to aggregations
  (and inside `$unionWith` / pipeline `$lookup`), stamps creates, upserts and
  bulk writes, and rejects saving a document of another organization.
- **Accounts** (`User`, `Session`) are global; in a context they are visible
  only for members of that organization (`memberScoped`).
- **Legacy records** without `organizationId` belong to the legacy workspace
  only (`{ organizationId: { $in: [legacy, null] } }`), so the application is
  correct before, during and after the backfill.
- **Workers** claim jobs globally and process each inside the owning
  organization (`withOrganization`): Telegram outbox and inbox (per-org bot
  and webhook path `/api/webhooks/telegram/:organizationId`), Meta events,
  domain events. Intake runs in the landing page's organization.
- **Singletons** keep their historical key in the legacy workspace and use
  `<key>:<organizationId>` elsewhere (`scopedKey`).
- Context helpers execute returned Mongoose queries inside the context, so
  a lazily returned query can never run outside it.

### Compatibility adapters
- **Effective user**: legacy members (`inheritUserGrants`) keep their `User`
  role, permissions and business access unchanged, so every existing check
  and the Employees/Permissions screens keep working. Other members get their
  organization role (owner/admin → `ADMIN` with role permissions).
- **Brands**: LOGIX and TAMQO are the codes of the legacy brands; schemas
  accept any brand code and routes validate against the organization.
- **Classification**: the legacy workspace keeps `LOGIX_ONLY`/`TAMQO_ONLY`/
  `PARTNERSHIP` and its exact revenue formulas; other organizations use
  `SINGLE_BRAND`/`MULTI_BRAND` and brand scoping by `brandCodes`.
- **Catalog**: in the legacy workspace LOGIX/TAMQO resolve to `LogixProduct`/
  `TamqoPlan` (same IDs, same screens); the universal catalog lists them as
  read-only legacy items. Other brands use `CatalogItem`.
- **Production**: the legacy tracking engine (design/production/ABEX
  readiness) stays authoritative for the legacy workspace; the
  `customized_physical` workflow template mirrors it. Other organizations use
  configurable workflows.
- **Shopify** is configured by environment variables and therefore belongs to
  the legacy workspace: only its orders are ever claimed.

### Features
- Organizations, brands, locations, teams, roles (9 templates + custom),
  memberships across organizations, single-use invitation links.
- Module registry with backend enforcement (`moduleGuard`), plan
  entitlements, pending-work acknowledgement when disabling a module.
- Four-step onboarding with 7 business templates.
- Universal catalog with type rules (digital/service/subscription need no
  shipping; subscriptions need a duration; inventory only for physical).
- Orders: brand allocations, item snapshots (type, SKU, cost, fulfillment),
  optional shipping, international phones, exact refund splits by brand.
- Configurable, versioned workflows with milestones, required fields, proof,
  approval, assignee, deadlines and role/team authorization; milestones drive
  order status and fulfillment status.
- Events (`order.created`, `order.confirmed`, `workflow.stage.changed`, …)
  and automations (trigger → conditions → predefined actions: signed webhook,
  Telegram message, Meta conversion, assign member, order note), idempotent
  per event and action.
- Finance summary per brand: booked vs delivered revenue, cash, outstanding,
  cost of goods, expenses, contribution.
- Platform administration (organizations, accounts, plans, settings,
  integration health without credentials, job queues, platform audit) and
  owner-granted, time-limited, read-only, audited support access.

## 3. Database changes

New collections: `organizations`, `brands`, `locations`, `roles`, `teams`,
`memberships`, `invitations`, `plans`, `platformsettings`,
`supportaccessgrants`, `platformauditlogs`, `catalogitems`, `workflows`,
`domainevents`, `automations`, `automationruns`, `platformmigrationruns`.

New fields (additive): `organizationId` on every organization-owned
collection; `Order.brandCodes`, `revenueAllocations`, `requiresShipping`,
`workflow`, `fulfillmentStatus`; item `productType`, `sku`, `unitCost`,
`requiresShipping`, `requiresProduction`; refund `brandAllocations`;
`User.platformRole`, `signupSource`, `lastOrganizationId`;
`Session.organizationId`; `MetaWorkspace.brandCode`.

Indexes: organization-scoped replacements for the ten global unique indexes
listed above. The old global indexes are **kept** until
`--replace-indexes` (see below). Nothing is deleted.

## 4. Migration

Startup (`migrate()`) only adds: default plans, platform settings, the legacy
organization, its two brands and memberships for existing employees. The
backfill is a separate, explicit command.

Rehearse on a copy of production first:

```powershell
$env:MONGODB_URI = "<rehearsal copy URI>"; npm run platform:migrate
```
```powershell
$env:MONGODB_URI = "<rehearsal copy URI>"; npm run platform:migrate -- --apply
```
```powershell
$env:MONGODB_URI = "<rehearsal copy URI>"; npm run platform:migrate -- --validate
```

- Dry run (default) reports what would change and writes only its journal.
- `--apply` stamps unowned records with the legacy organization in resumable
  batches through the driver (no middleware, timestamps, notifications, Meta
  conversions, Shopify orders or courier calls), then derives brand revenue
  allocations from the stored `logixRevenue`/`tamqoRevenue` and refund
  allocations. It compares a before/after fingerprint (counts, order and
  payment totals, revenue by business type, expenses, sales, external IDs)
  and an integrity report; any difference exits with code 2.
- Stop the API and workers during `--apply` on production, or queue counts
  may differ legitimately while it runs.
- `--apply --replace-indexes` drops the superseded global unique indexes,
  only after a valid apply and after the scoped replacement builds. **Run it
  before onboarding any non-legacy organization in production**: until then a
  second organization cannot reuse, for example, a customer phone or the
  default order source flag.

## 5. Deployment

1. Merge the branch after review; deploy as usual (same Node/Mongo/Vite).
2. Startup registers the legacy organization; existing employees sign in
   unchanged. No backfill is required for correctness.
3. Rehearse, then run the migration (section 4) in a maintenance window.
4. Grant platform administration explicitly: set
   `BOOTSTRAP_PLATFORM_ADMIN_EMAIL` to an existing account for one start, or
   update `users.platformRole`. Nothing is granted implicitly.
5. Public sign-up stays **closed** until enabled in Platform administration.
6. Telegram bots of other organizations use
   `<public URL>/api/webhooks/telegram/<organizationId>` (configured
   automatically on connect). The legacy bot's URL is unchanged.

## 6. Rollback

- **Code**: redeploy the previous commit. All new fields and collections are
  ignored by the old code; no historical field was changed or removed.
- **Data written by the backfill**: only `organizationId`, `brandCodes`,
  `revenueAllocations` and refund `brandAllocations` were added. They can stay
  (harmless to the old code) or be removed with `$unset`.
- **Indexes**: if `--replace-indexes` was run and the old code must run again,
  recreate the old global unique indexes (old code's `init()` does so at
  startup). This only succeeds while no second organization shares a
  value, so roll back indexes before onboarding other organizations.
- Records created by other organizations stay isolated by `organizationId`;
  the old code would show them, so do not roll back code once other
  organizations hold data, or suspend them first.

## 7. Tests

`npm test`: 369 tests (348 pre-existing, unchanged, all passing; 16 platform;
5 migration rehearsal). The platform suite runs the legacy workspace, a
physical e-commerce company and a digital subscription company side by side
and checks: legacy login and partnership financials, sign-up gating,
onboarding, catalog type rules, shipped and digital orders, cross-tenant
reads/writes/lists/aggregations/headers, plugin write rejection and nested
pipelines, workflows (required fields, milestones, versions, cancellation),
finance summary, expenses and direct sales, module enforcement and
entitlements, custom roles, invitations, multi-membership and switching,
automations (signed webhook, exactly once), platform admin, suspension,
support access, per-org Telegram webhooks. The migration suite rehearses a
pre-platform database: dry run, apply, idempotency, validation, index
replacement. External providers are never called.

Browser-verified (local preview): legacy workspace unchanged, platform
administration, onboarding, catalog, generic order form, workflow
transition, organization switch and URL isolation.

## 8. Production rehearsal (2026-12-13)

Run locally on a restore of the production database (41 collections,
634,837 documents, 595 orders, 616,163 delivery sync log rows); Atlas was
never written to.

| Step | Result |
|---|---|
| Old code (main), baseline | 616 read endpoints, all 200: analytics for ALL/LOGIX/TAMQO/PARTNERSHIP over four periods, employee analytics, overview, config, users, agencies, expenses, sales, tracking, every order page, every customer page and all 580 visible order details. |
| New code deployed, before backfill | Identical values. Differences: ties in capped rankings (top customers, top wilaya) listed in another order — ranked amounts identical; new `signupSource` field on users. |
| Dry run | 0 changes. |
| `--apply` | 54 s. Every record stamped; 595 order allocations derived; before/after fingerprint identical; 0 unowned records; 0 allocation mismatches. |
| `--validate`, second `--apply` | No differences; second run modified nothing. |
| `--replace-indexes` | 10 superseded global unique indexes replaced. |
| New code after migration | Identical values to the baseline (same exceptions as above). |
| Rollback (old code on migrated data) | Identical values to the baseline; old global indexes rebuilt on start. |
| Storage (data + indexes) | 324.7 MB → 371.5 MB (+~47 MB). Production uses ~318 MB of a 512 MB Atlas quota. |

Also found and fixed: the migration stamped login sessions; sessions are now
excluded. Every restart (old code included) touches the ABEX agency's
`updatedAt` through the existing startup upsert.

## 9. Known limitations (not done in this change)

- Historical analytics/report pages (`analyticsService`, Reports) keep their
  Logix/Tamqo-specific sections (Tamqo renewals, partnership split, product
  rows by business). `/api/analytics/:scope` accepts `ALL`, `PARTNERSHIP` or
  any active brand code of the current organization; a brand scope filters
  items, direct sales and expenses by that brand and attributes refunds from
  `brandAllocations` (legacy orders keep their LOGIX/TAMQO `allocations`, so
  legacy results are unchanged). Refunds of non-legacy multi-brand orders can
  only be allocated `WHOLE` through the API.
- Order editing for workflow orders (non-legacy) is not available in the UI;
  they change through their workflow.
- Landing pages are managed per brand in Marketing → Landing pages for every
  organization ([landing page studio](landing-studio.md),
  [external landing pages](external-landing-pages.md)). The older Meta
  Tracking settings screen, Telegram destination filters, Excel import and
  the delivery agency/ABEX screens are still built around the legacy business
  codes; the server is organization-scoped, those screens are only verified
  for the legacy workspace.
- Shopify connections are environment-based and legacy-only; per-organization
  encrypted Shopify credentials are not implemented.
- The delivery sync scheduler, its settings and run logs, and ABEX API traffic
  logs are installation-level and shown to the legacy workspace only.
- Order numbers use one global counter (unique across organizations).
- Legacy orders do not publish domain events, so automations are not enabled
  for the legacy workspace.
- Inventory, quotations and collections are not implemented; usage limits
  and billing are reported, never enforced.
- Logix and Tamqo remain business units of one legacy organization; a split
  into two organizations needs its own controlled migration.
