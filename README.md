# Tamqo × Logix workspace

A JavaScript MERN application for Tamqo subscriptions, Logix NFC products, and orders containing both businesses. Orders, configuration, customers, expenses, status history and shipments are stored in MongoDB. The React app displays API results; it does not generate sample sales or calculate reports locally.

## Quick local start

Use Node.js 22.12+ and npm. The application was verified on the supplied Windows environment with Node 23.5.0.

```sh
npm install
npm run dev:local
```

Open `http://127.0.0.1:5173`. This command starts a **local single-node MongoDB replica set**, seeds Wilaya shipping rates, applies startup migrations, starts Express on port 4000, and starts Vite. The first invocation may download a MongoDB binary. Local database files persist in `.local/mongodb-rs` and are excluded from Git. Stop the process with Ctrl+C. A fresh local database uses `admin@local.test` with password `local-development-password`. Override both with `BOOTSTRAP_SUPER_ADMIN_EMAIL` and `BOOTSTRAP_SUPER_ADMIN_PASSWORD` before the first run.

If a port is occupied, use different ports. In PowerShell:

```powershell
$env:PORT = '4018'
$env:WEB_PORT = '5178'
npm run dev:local
```

The preview created during implementation uses **http://127.0.0.1:5178** and API port 4018. MongoDB uses a fixed local port, 27038. `LOCAL_MONGO_PORT` can override it before the first run; keep it stable for an existing replica-set data directory. Do not use the local development launcher for production.

## Use your own MongoDB

Copy `.env.example` to `.env` at the repository root and set `MONGODB_URI`. Use MongoDB Atlas or a configured replica set. **Transactions require a replica set; a standalone MongoDB server is not sufficient.**

```sh
npm install
npm run seed
npm run migrate
npm run dev
```

The seed command upserts the 58 Wilaya records and sets their default home and pickup rates. Use it for fresh databases or an intentional refresh of those defaults. Set product and plan prices in Catalog. Manage sources, expense categories, and Wilaya rates in Settings.

## Commands

| Command                                       | Purpose                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm run dev:local`                           | Persistent local MongoDB replica set + seed + API + Vite                              |
| `npm run dev`                                 | API and Vite against your configured MongoDB                                          |
| `npm run seed`                                | Seed catalogs and settings                                                            |
| `npm run migrate`                             | Idempotently migrate legacy orders, expenses and ABEX configuration                   |
| `npm run lint`                                | ESLint for JavaScript/JSX                                                             |
| `npm test`                                    | Domain and transaction-backed HTTP/service tests with an isolated MongoDB replica set |
| `npm run build`                               | Build React into `client/dist`                                                        |
| `npm run test:webhook-browser`                | Signed webhook reception and delivery monitoring/retry UI on an isolated database     |
| `npm start`                                   | Start Express; serves `client/dist` if built                                          |
| `npm run test:browser`                        | Browser workflows against a separate disposable database and port 4019                |
| `npm run format`                              | Format project source with Prettier                                                   |
| `npm run admin:password -- "a-long-password"` | Generate a bcrypt password hash and random session secret                             |

The browser test uses installed Microsoft Edge on Windows and Playwright Chromium elsewhere. On other platforms install the browser once with `npx playwright install chromium`. Screenshots are written under `.local/qa`. Browser test records never enter the preview database.

## Configuration and authentication

For Telegram order notifications, group routing, employee account linking and bot commands, see [Telegram operations bot](docs/telegram.md).

For inbound ABEX signing, the durable event inbox, monitoring and recovery, see [ABEX webhooks](docs/abex-webhooks.md). Verified `parcel.state.updated` and `parcel.state.situation.created` notifications refresh the matching CRM parcel through the existing delivery service. Cron can remain disabled: background reads are paced, yield to order intake, respect shared provider cooldowns, and combine queued notifications for a parcel. Verify a live processed notification before relying on webhook coverage.

All environment configuration is server-side. There are no `VITE_DELIVERY_*` secrets.

| Variable                                 | Meaning                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `PORT`                                   | Express port, default 4000                                                     |
| `MONGODB_URI`                            | MongoDB replica-set connection string                                          |
| `CLIENT_URL`                             | Exact allowed browser origin, including port                                   |
| `NODE_ENV`                               | `development`, `test`, or `production`                                         |
| `BOOTSTRAP_SUPER_ADMIN_NAME`             | Display name for the first Super Admin                                         |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL`            | Normalized email for the first Super Admin                                     |
| `BOOTSTRAP_SUPER_ADMIN_PASSWORD`         | One-time bootstrap password (12–72 characters); remove after creation          |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`     | Legacy bootstrap alternative for existing installations                        |
| `SESSION_SECRET`                         | Reserved server secret for compatible deployments                              |
| `DELIVERY_CREDENTIALS_ENCRYPTION_KEY`    | Stable 32-byte hexadecimal key used for AES-256-GCM credential encryption      |
| `ABEX_WRITES_ENABLED`                    | Enables ABEX TMS parcel creation and readiness. Defaults to `false`.          |
| `DELIVERY_API_BASE_URL`                  | Legacy Procolis fallback URL                                                  |
| `DELIVERY_API_TOKEN`, `DELIVERY_API_KEY` | Legacy Procolis credentials for historical lookup                              |
| `DELIVERY_TIMEOUT_MS`                    | Courier timeout, default 15000 ms                                              |
| `DELIVERY_STATUS_MAP`                    | Legacy Procolis status label overrides. Defaults to `{}`.                     |
| `DELIVERY_SYNC_ENABLED`                  | Initial cron on/off, used until it is saved in Settings / Delivery Sync Logs   |
| `DELIVERY_SYNC_INTERVAL_MS`              | Initial cron interval (minimum 60000), used until saved in Settings            |

Authentication is mandatory. Sessions use opaque random tokens in HTTP-only, SameSite=Strict cookies, with Secure enabled in production; MongoDB stores only token hashes. Disabled users and revoked or expired sessions lose access immediately. Mutating browser requests check the exact configured Origin. Login and API routes are rate limited, Express uses Helmet, and raw database/provider errors are not returned to the browser. Users combine role, explicit permissions, business access and ownership scope; only `SUPER_ADMIN` receives unconditional access.

## Architecture

The application is a multi-tenant platform: the Logix × Tamqo workspace is one organization, and other companies can sign up and run their own organizations on the same deployment. See [Multi-tenant platform](docs/platform.md) for tenant isolation, compatibility adapters, the `npm run platform:migrate` backfill, deployment and rollback.

### ERP navigation and business context

The workspace opens at `/workspace`. Its overview links to scoped queues, My Work combines departmental and commercial responsibilities, and Activity reads persisted order and tracking events. Commercial, Operations, Finance, Catalog, Intelligence, Organization, and Settings share a permission-aware application shell. The account menu holds profile settings, sessions, and display preferences.

The business selector stores a preference per employee and accepts an explicit `?context=ALL|LOGIX|TAMQO` on workspace links. The API applies that context inside the authenticated business and ownership scopes. Partnership stays an order classification. Users need both business grants to see partnership orders. Existing order URLs, including Telegram links, still resolve through guarded route aliases.

Design, Production, Delivery, Issues, and the order workspace use the existing order and tracking records. The Finance workspace combines scoped reporting with payment and expense lists. Partnership payments and shipping charges describe the whole order, so they are non-additive across the two business reports.

The client shell, route configuration, and business provider live in `client/src/app`. The new workspace, issues, and settings screens live in `client/src/modules`. Existing forms, reporting, media, and tracking controls continue to serve the reorganized routes. The API adds read-only workspace endpoints and scoped customer views in `server/src/routes/workspaceRoutes.js` and `server/src/routes/customerRoutes.js`. Existing lifecycle, revision checks, shipment handling, notifications, and private-media services remain the write paths.

Subscription views show recorded activations, plan durations, and explicit renewal flags. Expiration and courier remittance are omitted where the stored data cannot establish them. Customer purchase history includes direct sales only when their phone matches the normalized customer identity and the record is inside the employee's direct-sales scope. Analytics uses the existing recorded period and historical coverage.

This release uses the existing collections and requires MongoDB 5.0 or later. Build the client with `npm run build` and deploy it with the matching API revision using the existing environment configuration.

```text
client/src/
  pages/                 Reports, orders, expenses, customers, users, agencies and settings
  components.jsx         Accessible fields, tables, dialogs, filters, KPI cards
  api.js                 API client, request state and display formatting
server/src/
  models/                Business, security, session, audit and delivery schemas
  domain/                Monetary calculations, validation, phone identity, date ranges
  services/
    orderService.js      Transactional order creation, edits and history
    analyticsService.js  Central reporting definitions and formulas
    delivery/            Provider factory, encrypted credentials, mapping and sync
  routes/                Validated HTTP endpoints
  auth.js                Registration, login and database-backed session lifecycle
  authorization.js       Central permission, business and ownership checks
  migrate.js             Idempotent legacy-data and ABEX migration
  seed.js                Idempotent sample configuration
server/test/             Domain and database-backed regression tests
scripts/                 Local database runner, browser checks and password generation
```

The backend is authoritative for prices, quantities, subtotals, business classification, payment balances, status changes and reports. Frontend order totals are only a reactive preview; all values are recalculated before persistence. Catalog prices and shipping tariffs auto-fill but admins can explicitly override them per order. Monetary input accepts up to two decimal places and the order total is capped at 10 billion DA.

### Automatic courier creation

`POST /orders` commits the local order before calling the selected API agency when its `createShipment` capability is enabled. Order creation authorizes this initial action; recovery endpoints retain their existing shipment permissions and business checks. Manual agencies keep their separate shipment action.

The response includes `shipment` and `shipmentSync` alongside the order. Courier failure still returns HTTP 201 with the saved order ID. ABEX TMS receives the CRM order number as `externalId` and the outstanding collection balance as `amount`. The CRM stores the returned parcel UUID and tracking number separately.

After a timeout or inconclusive response, refresh tracking to check for the existing parcel by the CRM reference. An authorized administrator can link a verified tracking number or confirm parcel absence when there is no accepted parcel ID or tracking number.

### Orders and history

- Items drive `TAMQO_ONLY`, `LOGIX_ONLY`, or `PARTNERSHIP`; users never select partnership manually.
- A partnership is one order with independent Tamqo and Logix item revenue. Delivery is separate.
- Names, prices, duration, source and location are snapshotted. Configuration changes do not change historical orders. Existing items retain their original snapshot names when an order is edited.
- `originalData` preserves the original order. OrderEvent records creation, full before/after edits, status, activation, collection and shipment actions. The timeline API omits bulky edit payloads, but they remain stored for audit.
- Order numbers use an atomic counter allocated outside order transactions. Failed creations may leave gaps; numbers are never reused.
- Phone A accepts local `05/06/07` numbers, `+213`, `213`, and `00213` formats. Whitespace, parentheses, dots and hyphens are removed before identity matching. The original number remains on the order.
- Editing is allowed before shipment while NEW, CONFIRMED or PREPARING. Revision checks reject stale edits. Once a Shipment exists, order details are locked to prevent divergence from a courier request.
- Manual transitions follow the state graph. Digital Tamqo-only orders may complete from CONFIRMED/PREPARING. Physical orders realize on delivery. An administrator can activate a Tamqo subscription separately, including its portion of a partnership, without prematurely realizing the physical partnership order.
- Record courier collection explicitly. A DELIVERED status does **not** imply that cash has been remitted or collected in your records.

### Sales definitions

Reports select orders by **creation date**, then evaluate their current state. Dates are inclusive in the UI and converted to half-open date ranges in Africa/Algiers (UTC+01:00). Today, yesterday, last 7/30 days, month, last month, year, and custom ranges are supported. Growth compares the immediately preceding range of exactly equal duration. If the previous amount is zero and the current amount is positive, growth is `null`, displayed as “New”. Empty denominators otherwise return zero.

| Metric                                                | Definition                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Gross sales                                           | Scoped product value for orders that reached CONFIRMED, excluding CANCELLED; returns remain in gross sales                                  |
| Net sales                                             | Delivered physical orders; confirmed Tamqo-only orders activated, delivered or paid for products; NEW/CANCELLED/RETURNING/RETURNED excluded |
| Average/highest/lowest/median order value             | Scoped product value of all selected orders; shipping excluded                                                                              |
| Units sold                                            | Scoped units on realized orders                                                                                                             |
| Units ordered                                         | Scoped units on all selected orders                                                                                                         |
| Pending sales                                         | Not realized, cancelled, returning or returned                                                                                              |
| Delivery success rate                                 | Delivered count / count that reached SHIPPED, with denominator at least the delivered count                                                 |
| Confirmation/cancellation/return/failed/pending rates | Respective counts / selected order count                                                                                                    |
| Completion rate                                       | Realized order count / selected order count                                                                                                 |
| Returning customer                                    | First scoped purchase before the selected period                                                                                            |
| New customer                                          | First scoped purchase within the selected period                                                                                            |
| Repeat purchase rate                                  | Selected customers with multiple scoped orders through period end / selected customer count                                                 |
| Lifetime revenue                                      | Realized scoped revenue through period end, for customers appearing in the selected period                                                  |
| Repeat interval                                       | Average days between sequential scoped orders for those customers                                                                           |
| Renewal                                               | Explicitly marked Tamqo renewal item on a realized order                                                                                    |
| Timing                                                | Average hours between actually recorded transitions; incomplete timestamp pairs excluded                                                    |

Tamqo reports include only Tamqo item revenue, including its portion of partnership orders. Logix behaves similarly. Partnership reports contain only orders with both businesses. Partnership shares use realized product revenue: 4,000 / 11,000 = 36.36% Tamqo and 7,000 / 11,000 = 63.64% Logix. The 500 DA delivery charge is excluded.

Group tables provide sales, orders, customers, units, rates and averages by source, Wilaya, commune, product/plan and payment method. Payment collection and delivery charges are **whole-order context** in business reports and must not be added together across Tamqo and Logix. Catalog shares and revenue use realized sales. Sources retain their historical snapshot names. Lists are paginated on the server; customer lifetime totals and expense totals use MongoDB aggregation where appropriate. Detailed reports calculate on the backend over the selected and previous periods, fetching prior history only for customers in the selected cohort. They are synchronous reports; very large multi-year datasets should move reporting to pre-aggregated collections after profiling.

### Payment example

Products 11,000 DA + delivery 500 DA:

| Method                   | Paid online | Courier to collect | Product revenue |
| ------------------------ | ----------: | -----------------: | --------------: |
| COD                      |           0 |             11,500 |          11,000 |
| MIXED (products prepaid) |      11,000 |                500 |          11,000 |
| ONLINE (fully prepaid)   |      11,500 |                  0 |          11,000 |

ONLINE requires the entire order paid; use MIXED for prepaid products with unpaid shipping. Overpayment is rejected. Courier `Total` uses the amount remaining at shipment creation, never internal revenue.

### Expenses

Tamqo and Logix each have their own expense manager, configurable categories, search, date/category/payment filters, sorting, pagination, edits and deletion. Expense KPIs reflect the selected filters, including today/month/year intersections, category/month breakdowns and equal-period growth. Category names are snapshotted. No partnership expenses, invented COGS or product margins are calculated. Expenses never modify an order's sales values.

## Meta and landing pages

Customers follow their order on a private illustrated page and can see promotional images there; see [customer tracking and advertisements](docs/customer-tracking.md).

Landing pages of every brand are created, generated with GPT Image (each brand uses its own OpenAI key), published and measured in **Marketing → Landing pages**; see the [landing page studio guide](docs/landing-studio.md). Pages hosted elsewhere connect through a signed API and a generated integration prompt; see [external landing pages](docs/external-landing-pages.md). Use **Settings → Integrations → Meta Tracking** to manage tracking profiles, the built-in landing page and page assignments. The LogiX NFC landing page lives in `landing-pages/nfc-plaques/`, is built by `npm run build` (or `npm run build:landing`) and is served by the ERP at `/lp/nfc-plaques/`. The [setup guide](docs/meta-landing-pages.md) covers the page, supported events, Conversions API versus Marketing API health and permissions.

## ABEX TMS integration

ABEX TMS uses encrypted per-agency credentials and maps provider territory, product, and workflow UUIDs. The CRM commits the order before attempting a parcel. Ambiguous writes require reconciliation, and shipment creation and readiness can be paused with `ABEX_WRITES_ENABLED=false`.

Existing installations switch the ABEX agency explicitly with `npm run migrate -- --abex`. Historical shipments retain their Procolis contract and use its historical tracking path when available. See the [ABEX integration and rollout guide](docs/abex-tms.md).

## API overview

All routes except health and auth require the administrator session when authentication is enabled. JSON errors use `{ "error": { "message", "code" } }`.

| Method                | Route                                                                    | Purpose                                     |
| --------------------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| GET                   | `/api/health`                                                            | Database readiness                          |
| GET/POST/POST         | `/api/auth/session`, `/login`, `/logout`                                 | Session lifecycle                           |
| GET/POST              | `/api/orders`                                                            | Paginated list / create                     |
| GET/PATCH             | `/api/orders/:id`                                                        | Detail / revision-checked edit              |
| GET                   | `/api/orders/:id/timeline`                                               | Chronological audit timeline                |
| POST                  | `/api/orders/:id/confirm`, `/cancel`, `/status`, `/activate`, `/payment` | Lifecycle and collection actions            |
| POST                  | `/api/orders/:id/shipment`                                               | Create or safely retry shipment             |
| POST                  | `/api/orders/:id/shipment/ready`, `/refresh`, `/reconcile`               | Courier actions                             |
| GET                   | `/api/analytics/all`, `/tamqo`, `/logix`, `/partnership`                 | Reports                                     |
| GET                   | `/api/analytics/employees`, `/employees/:userId`                         | Employee performance                        |
| GET/POST              | `/api/expenses`                                                          | Filtered, paginated list + summary / create |
| GET/PATCH/DELETE      | `/api/expenses/:id`                                                      | Expense detail / edit / delete              |
| GET                   | `/api/config`                                                            | Full configuration                          |
| GET/POST              | `/api/config/:resource`                                                  | List / add                                  |
| PATCH/DELETE          | `/api/config/:resource/:id`                                              | Edit / soft-disable                         |
| POST                  | `/api/config/:resource/reorder`                                          | Atomic full-list reordering                 |
| GET                   | `/api/customers`, `/api/customers/:id`                                   | Customers and lifetime values               |
| GET/POST/PATCH        | `/api/users`, `/api/users/:id`                                           | Authorized user management                  |
| GET/DELETE            | `/api/auth/sessions`, `/api/users/:id/sessions`                          | Session inspection and revocation           |
| GET/PATCH             | `/api/settings/registration`                                             | Super Admin registration-key management     |
| GET                   | `/api/audit`                                                             | Append-oriented audit history               |
| GET/POST/PATCH/DELETE | `/api/delivery-agencies`, `/api/delivery-agencies/:id`                   | Delivery agency management                  |
| GET/POST/PATCH        | `/api/delivery-agencies/:id/rates`                                       | Agency-specific Wilaya rates                |
| POST                  | `/api/delivery-agencies/:id/test`                                        | Safe server-side connection test            |
| GET                   | `/api/delivery/status`                                                   | Boolean configuration readiness, no secrets |
| POST                  | `/api/delivery/test`, `/api/delivery/sync`                               | Connectivity / batch sync                   |

Resources: `plans`, `products`, `sources`, `wilayas`, `expense-categories`. Deletion of configuration soft-disables it so old references remain valid. Sources enforce exactly one active default, with a unique partial index and transactional switching.

Order filters: `search`, `business` (`TAMQO_ONLY`, `LOGIX_ONLY`, `PARTNERSHIP`), `employee`, `status`, `source`, `wilaya`, `commune`, `catalog`, `payment`, `deliveryType`, `tracking`, `phone`, `customer`, `customerId`, `period`, `start`, `end`, `page`, `limit` (maximum 100). Expense filters: `business` (required), `search`, `addedBy`, `category`, `paymentMethod`, reporting period, `sort`, `direction`, `page`, `limit`. Period identifiers: `today`, `yesterday`, `7d`, `30d`, `month`, `lastMonth`, `year`, `custom`. Custom dates use `YYYY-MM-DD` and are inclusive in the request.

## Production deployment

Image storage requires the backend-only `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` variables. Existing image volumes must remain mounted during migration. See [Cloudinary setup and safe migration](docs/cloudinary.md) for dry-run/apply/verify commands, private previews, Tracking attachments and cleanup recovery.

1. Provision a backed-up MongoDB replica set or Atlas database; restrict database network access and use an application-specific account.
2. Install locked dependencies with `npm ci`; build with `npm run build`.
3. Configure `NODE_ENV=production`, first-Super-Admin bootstrap credentials, a random session secret, the delivery encryption key, `MONGODB_URI`, and `CLIENT_URL` matching the HTTPS public origin. Set only verified provider mappings.
4. Run `npm run migrate`, remove `BOOTSTRAP_SUPER_ADMIN_PASSWORD`, then run `npm start` behind an HTTPS reverse proxy on the same host. Express binds to 127.0.0.1. Serve the built frontend and `/api` from the same origin. Forward requests to the configured API port. Secure cookies require HTTPS.
5. Supervise the process, retain database backups, monitor `/api/health` and shipment ERROR states, and perform a live courier acceptance test. Build/start do not seed automatically.
6. Before upgrading, back up data and validate indexes and configuration in staging. If migrating from an earlier development snapshot with duplicate tracking numbers, reconcile those before creating the unique tracking index.

There is no hosted deployment or configured production database in this repository. The local preview is a development instance; deployment and real courier validation require your environment values.

# crm_logix_x_tamqo
