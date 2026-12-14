## What changed

**Built-in landing page.** The LogiX NFC page (`landing-pages/nfc-plaques/`, design unchanged) is part of the repo, built by `npm run build`, and served by the ERP at `/lp/nfc-plaques/`. It has its own CSP and is kept apart from the admin app. It registers itself under the stable key `nfc-plaques` and cannot be removed. "Add landing page by URL" is gone from the UI. Pages hosted elsewhere keep the existing HMAC intake.

**Checkout goes through ERP intake** (`intakeService`):
- Prices and delivery fees are computed server-side; a stale price returns 409.
- An `Idempotency-Key` makes resubmissions safe.
- UTM, fbclid and `_fbp`/`_fbc` are stored only with consent; nothing loads from Meta before consent.
- The browser never sends Purchase. Phone confirmation queues exactly one CAPI Purchase (`action_source: phone_call`, deterministic event ID).

**One active profile per page.** The page card has a profile selector. Each visit carries an HMAC-signed assignment (48 h), so open checkouts and earlier orders keep their dataset. Nothing is replayed or rerouted.

**Root cause of `(#100) Missing Permission`.** The profile "Test" button read the dataset with the Events Manager CAPI token. That token can only *send* events. Now:
- "Verify CAPI" posts a test event, or reports the last real delivery, and never reads the dataset.
- Meta errors show the code, subcode, fbtrace ID and a permission hint.
- "Check Marketing API" is a separate check using the Marketing token.
- Each profile shows separate statuses: dataset, browser, CAPI, Marketing API, insights.

**Fixes found during browser testing:**
- ERP setup errors (e.g. no default order source) used to fail as a silent 400. They are now recorded on the page card, and the editor names the default source or warns there is none.
- Browser event IDs were the same for every visitor; they are now unique per visit.
- The server now re-reads `index.html` after a rebuild instead of serving the old one.
- Product mapping rows wrap inside the editor instead of overflowing.

## For reviewers

- This branch also contains the earlier uncommitted Orders (auto) work that these files were built on (`AutoOrders.jsx`, `auto-orders.css`, `docs/orders-auto.md`, migrate/model changes).
- New env vars, both optional: `LANDING_PUBLIC_ORIGIN` (defaults to `CLIENT_URL`) and `META_MARKETING_GRAPH_VERSION` (defaults to `META_GRAPH_VERSION`, else v27.0).
- `DELIVERY_CREDENTIALS_ENCRYPTION_KEY` now also signs visit assignments, so it must stay the same across deploys.
- No tokens or credentials are committed. The tests use synthetic values.

## Testing

| Check | Result |
|---|---|
| `npm test` | 348/348 pass (8 new in `server/test/landing.test.js`) |
| `npm run build` (client + landing) | pass |
| ESLint on changed code | clean (only untracked local scripts fail) |
| Local browser run: consent gate, single Pixel, order of 9,400 DA held in Orders (auto), no Purchase at submit, one Purchase after phone confirmation, profile switch keeps the old dataset | pass |
| Shopify COD order | not run (Shopify not configured in production) |
| Purchase delivered to Meta | not run locally (no CAPI token on the local profile) |

## After deploy

In production:
- Assign a profile to the built-in page, map the four product keys, enable intake and select the Telegram group.
- Add a Marketing API system-user token (`ads_read`) to get ROAS.
- Turn off Purchase in Shopify's own Meta channel to avoid double counting.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
