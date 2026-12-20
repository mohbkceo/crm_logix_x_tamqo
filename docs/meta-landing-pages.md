# Meta and landing pages

Open **Settings → Integrations → Meta Tracking**. It has four areas: **Data sources** (tracking profiles), **Landing pages**, **Conversion rules** and **Event monitor**. Order intake, phone confirmation and server events are described in [Orders (auto)](orders-auto.md). Select the business that owns the assets. A super administrator or a user with `meta.manage` and access to that business can manage the integration.

1. **Add profile** pairs an ad account ID with its web pixel or web-enabled dataset ID. Give the pair a name your team will recognize. Manual entry accepts existing IDs and does not verify ownership with Meta.
2. For an account picker, choose **Connect Meta** and enter a Marketing API token scoped to that business. The ERP verifies access to the ad-account list before saving the encrypted token. Browsing requires read access to the account and its pixels. **New Meta pixel → Create in Meta** requires permission to manage the account. This creates the remote asset immediately. Save the profile to register it in the ERP. If a request times out, refresh the asset list before requesting creation again.
3. **Landing page** shows the built-in page `nfc-plaques`. It is registered automatically at start-up (`migrate()`), served by the ERP at `/lp/nfc-plaques/` and cannot be removed. Its address follows the deployment (`LANDING_PUBLIC_ORIGIN`, else `CLIENT_URL`). Choose **Configure** to set the tracking profile, browser events, consent tracking, order intake, order source, product mappings (`plaque:standard`, `plaque:custom`, `stand:standard`, `stand:custom` → ERP catalog item and ERP price), Shopify and the Telegram group. The card also shows the URL, **Open landing page**, connection status, last order and per-channel health.
4. **Active Meta tracking profile** on the card switches the page at once. New visits load the new Pixel. Each visit carries a signed assignment (HMAC, valid 48 hours) naming its profile and dataset, so a checkout opened before the switch and every earlier order keep their dataset. Nothing is replayed or rerouted. Only one profile is active per page.
5. Visit the page, accept the advertising-cookie banner and verify the Pixel and events in Meta Events Manager. Nothing loads from Meta before consent. Disable any other tag (Shopify Meta channel, tag manager) that independently sends Purchase for the same orders.

**External integrations** (pages hosted elsewhere) still use the signed HMAC intake: open **Setup**, issue a secret and set `LOGIX_ERP_URL`, `LOGIX_ERP_PAGE_ID` and `LOGIX_ERP_PAGE_SECRET` on that server. The table appears only when such pages exist. New external pages are created through the API; the main UI no longer offers adding a page by URL.

Edit a shared profile to switch every page using it. A profile can be removed from the ERP after its pages have been unlinked. Browser tracking is controlled by each page’s enable switch.

## Events

| ERP selection | Browser event | When it fires after consent |
| --- | --- | --- |
| Page visit | PageView | Once on this page load |
| Offer viewed | ViewContent | When the order section first becomes visible |
| Checkout started | InitiateCheckout | Once per visit, when the visitor starts entering a name or phone number (or submits a valid form) |
| Order request submitted | Lead | The ERP returns the order reference (value = ERP total) |
| Order request submitted | OrderSubmitted | Same moment as Lead, as a Meta custom event. Enable one of the two |

The ERP injects the page configuration (ERP prices, ERP delivery fees, active wilayas, Pixel, events and the signed assignment) into the HTML; no secret reaches the browser. The checkout posts to `/lp/nfc-plaques/api/orders` with an `Idempotency-Key`; the ERP recomputes every price, so a stale price returns 409 and the page reloads the offer. Attribution (UTM, fbclid, `_fbp`/`_fbc`) is kept only with consent. `placement` and `lp_variant` URL parameters are kept with the order as well. Browser event IDs are unique per visit. The browser never sends Purchase. Purchase is sent by the ERP through the Conversions API, only after a genuine phone confirmation (see [Orders (auto)](orders-auto.md)).

A delivery method whose fee is 0 while the other method is paid is not offered in that wilaya: the agency has no such service there.

If the ERP rejects a checkout because of its own setup (for example no default order source, an inactive product), the visitor gets a retry message and the reason is shown on the page card as the last error.

## Deployment

`npm run build` builds the ERP client and the landing page (`landing-pages/nfc-plaques/dist`). The ERP serves the page from that folder and re-reads `index.html` when a rebuild replaces it. Without a build the page URL returns a 503 notice. The ERP reuses its 64-hex-character `DELIVERY_CREDENTIALS_ENCRYPTION_KEY` to encrypt Meta tokens and sign visit assignments; preserve it across deployments. Set `LANDING_PUBLIC_ORIGIN` when the page is published on another origin than `CLIENT_URL`. Marketing API calls use `META_MARKETING_GRAPH_VERSION` (default: `META_GRAPH_VERSION`, else v27.0). Existing orders need no migration.

## Conversions API (server events)

In **Data sources**, edit a profile to configure server events:

- **Server events** turns on the Conversions API for the profile. **Browser Pixel** controls the Pixel on its pages.
- **Mode:** Testing adds the Test Event Code to every server event. Production sends live events.
- **Token** stores a Conversions API access token for the dataset. The token is encrypted and never shown again. **Verify CAPI** never reads the dataset with that token: an Events Manager token can only *send* events (Meta answers a read with `(#100) Missing Permission`). With a Test Event Code it posts one `ERPConnectionTest` event; otherwise it reports the last real delivery. **Event monitor → Meta Test Events** sends the same synthetic event. It is never a Purchase and contains no customer data. Meta keeps test events in the dataset (they are not isolated), so use a dataset that no ad set optimizes on for testing.
- **Authorized domains** and the **Graph API version** are set per profile.

**Conversion rules** are set per landing page. Purchase is allowed only on the *Phone confirmed* milestone, at most once per order. *Delivered* and *Returned* can send OrderDelivered and OrderReturned. A rule change applies to orders received after it. Earlier orders keep the rules they were received with.

The Marketing API token under **Meta asset access** is separate from the Conversions API tokens. It is used only for the account picker, pixel creation and ad-spend reporting (ROAS). It needs `ads_read` (and `ads_management` to create pixels) on the ad account, typically through a system user assigned to the account and dataset in Business Settings. **Check Marketing API** tests the account list, each account, its insights and each dataset, and stores the result.

## Health

Each profile shows separate statuses: **Dataset / Pixel ID**, **Browser tracking**, **Conversions API delivery** (last accepted event, failures, Meta error code and trace ID), **Marketing API access** and **Ad insights (ROAS)**. A Marketing API problem never marks conversion tracking as failed.
