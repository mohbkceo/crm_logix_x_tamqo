# Telegram operations bot

Start the bot in a **private chat** after linking your account. Tap a queue, then an order to see its artwork, instructions and available actions. The bot checks the active organization membership, role, business scope and order revision against the CRM. Existing group destinations, order links and slash commands remain available.

## Employee workspace

### Private designer alerts

Linked employees with the **DESIGNER** operational role, Tracking visibility and access to the order's businesses receive a private card for each new unassigned Logix production order. The existing order-created notification waits for expected uploads before queuing the alert. A matching group is optional. An assigned order goes to its designer through the assignment notification. Landing-page orders enter design only after telephone confirmation. Imports and orders without a design stage are excluded.

The bot sends the artwork first, followed by product quantities, instructions, customer name, wilaya and current stage. Phone and value require separate commercial or confirmation access. Grant `tracking.moveToProduction` and `tracking.moveToPreparing` to enable **Move to Production** and **Back to Preparing stage**. These buttons update the CRM tracking stage while preserving commercial status. Existing blocking issues, courier locks and revision checks apply. Already linked designers can use their current private bot chat.

### Using the workspace

- **Home** shows live counts for the work you can access. Use **My orders** for created, assigned and confirmed work. Select **Filter** for date or status and **Search** for a customer, phone, product, wilaya, order or tracking number. Custom ranges use two ISO dates separated by a space. Lists show six orders at a time. The legacy slash lists retain ten per page.
- **Preparing** and **Production** use Tracking visibility, including eligible unassigned orders. The stage is separate from the commercial order status. Internal moves use the Tracking service. Ready to Ship invokes provider readiness and updates the CRM only on successful confirmation. Existing courier locks, blocking reports and revision checks still apply.
- An opening card sends the latest approved design first, then remaining references in stored order. One photo or an album precedes the buttons. **Files** sends the stored original as a document. Choose **Upload**, choose a category, then use Telegram **Reply** on the named order prompt. Use **Send as file** to avoid Telegram photo compression. An upload appends a version. It never replaces an earlier reference. The CRM accepts up to six JPEG, PNG or WebP images per order or issue, 5 MiB and 25 megapixels each. See [private storage](cloudinary.md). PDF and SVG input remain excluded.
- **Report issue** uses enabled CRM issue types. Choose severity and reply with details or submit without a note. Open **Issues** to add evidence or resolve an open report. A manager can assign a designer or production employee from a card.
- **Calls** lists outstanding automated orders assigned to you or unassigned and due. Use **Copy phone** or WhatsApp. Only attest confirmation after speaking to the customer. No answer and callbacks only record contact outcomes. **Call later** accepts 30 minutes, 1 hour, today at 15:00 when still available, tomorrow at 09:00, or a reply in `YYYY-MM-DD HH:MM` format. All times use Africa/Algiers. Reminders recheck the outcome, scheduled time and current assignee, falling back to the last contact employee.
- **Work mode** reserves an order for 15 minutes in Telegram. Pause releases it. Resume continues the session, and Skip excludes that order until a new session. CRM edits remain possible and invalidate stale actions. Start a new session to revisit skipped items.
- **Activity** separates orders you created in the period from actions performed during it and current assigned workload. Sales metrics reuse CRM reporting definitions. Order value includes delivery. Gross sales and net sales follow catalog revenue and realization rules. Neither measures cash collected. The design duration measures creation to the move into production. Units marked ready use current item quantities. Select Details for the Mini App or download an authorized PDF or Excel report.
- **New order** opens the current draft. Forward references in that chat before opening **Review order**. For **Quick entry**, first send the customer message, then forward images. Text parsing suggests a phone, possible name, exact catalog and wilaya matches, quantity and desk delivery from common French or Arabic terms. Review the suggestions. Prices come from the CRM form. No text or image submits an order automatically.
- Complete **Customer → Products → Review**. Save draft explicitly before closing. Discard an old draft before starting a different customer. If you send extra images after opening the form, reopen it to refresh. The draft and interaction screens expire after 24 hours. The form stages all selected images before creating the order. A versioned draft is consumed inside the same MongoDB transaction as the order. A repeated submission returns the existing order or a conflict, and never restarts courier creation. For a shipment warning, check the existing order in CRM.
- The three-step editor is for the Logix/Tamqo workspace. Other organizations retain their own catalog workflow in CRM. Excel opens the existing CRM import preview and commit screens. No import runs from a forwarded document.

## Workspace permissions

Grant existing permissions in the employee or organization role editor, plus the correct businesses and operational roles. The bot never derives a role from a Telegram username.

| Capability | Required access |
| --- | --- |
| Sales | `orders.viewOwn` or `orders.viewAll`, with `orders.create`, `orders.updateOwn` or `orders.updateAll` as appropriate. Suggestions need `customers.view`. |
| Confirmation | Enabled confirmation module and `autoOrders.view`, plus `autoOrders.outcome` for contact results or `autoOrders.confirm` for phone confirmation and closing. |
| Production | Enabled design or production module and `tracking.view`. Existing move/ready permissions and operational roles apply. Assignment requires `tracking.assign`. |
| Artwork | New optional `tracking.uploadDesign` for drafts and `tracking.approveDesign` for approved or production files, each requiring current Tracking visibility. Sales reference additions use order edit rights. Existing restricted employees receive no automatic new grant. |
| Reports and contacts | `tracking.issue.view/create/resolve` as needed, `tracking.contacts.view` for salesperson WhatsApp. Configure enabled issue types in Tracking. |
| Analytics and imports | Sales totals require CRM analytics visibility and partnership access when relevant. Exports require `analytics.export`. Excel import requires both `imports.view` and `imports.execute`. |

## Deployment

1. Install the lockfile with `npm ci` (adds PDFKit for PDF generation), run `npm run build` and deploy the API and client together. Use the existing MongoDB replica set and notification worker. No data backfill or destructive migration is needed. Allow index creation for the new organization-scoped TelegramScreen, TelegramDraft, TelegramLease and TelegramTask collections. If auto-indexing is disabled, provision the indexes declared in `server/src/models/telegram.js` before enabling the bot, especially the unique order lease, unique task key and TTL indexes. Order, shipment, issue and activity scans also use the indexes in the order and tracking models.
2. Serve the SPA at `/telegram/*` on the public HTTPS `CLIENT_URL` and proxy `/api/*` to the API. Allow six 5 MiB files plus multipart overhead. Forward `X-Telegram-Init` and `X-Organization-Id` without logging their values. The Mini App uses Telegram launch data from the URL fragment, checks the bot signature and auth date on every allowed API request, and creates no browser login. Reopen after one hour. Do not paste launch data in support tickets. See [Telegram validation](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
3. Configure backend Cloudinary credentials and the bot below. Use a staging bot and test workspace for a real phone check. Verify original file bytes, mobile safe areas, a callback, a stale button, group routing and an independently verified courier readiness operation before production rollout.
4. The notification loop scans committed changes about every 15 seconds, with overlapping windows and leased retry tasks. Initial startup looks back one minute. Private card updates are best effort and limited to active screens. Queued tasks retry up to eight times, respect rate-limit delays and expire 30 days after their due date. Delivery can lag under load. `TELEGRAM_DAILY_SUMMARY=true` opts active private users into an after-18:00 summary. `TELEGRAM_STAGE_ALERTS=true` enables four-day stage alerts for assigned work. Both default off.
5. Keep destination groups private and restricted to the intended team. Existing routed notifications include the customer phone, order value and images. Use **Open privately** for the employee-specific card. Unlinking blocks future access but cannot recall images already sent to Telegram.


## 1. Create the bot

1. In Telegram, open **@BotFather** and send `/newbot`.
2. Choose a display name and a username ending in `bot`.
3. BotFather replies with a token like `123456789:ABC…`. Treat it as a password.
4. Optional but recommended for groups: send `/setprivacy` to BotFather, choose
   your bot, then **Disable**. With privacy enabled, the bot only sees commands
   addressed to it explicitly (for example `/chatid@YourBot`).

## 2. Connect the token

Settings → **Telegram** → *Bot connection*:

1. Paste the token and press **Save & Connect**.
2. The server checks it with Telegram (`getMe`), encrypts it, configures the
   webhook automatically, and registers the command menu.
3. The card shows the bot username, the connection status and whether the
   webhook is configured.

The token is never shown again. To change it, press **Replace token**; leaving
the field empty keeps the stored token. **Disconnect bot** removes the stored
token and the webhook (destinations and linked accounts are kept).
**Test connection** re-checks the bot and repairs the webhook if needed.

Requirements on the server:

| Variable | Purpose |
| --- | --- |
| `DELIVERY_CREDENTIALS_ENCRYPTION_KEY` | Existing 64-hex-character key, reused to encrypt the bot token (AES-256-GCM). Saving a token is refused without it. |
| `CLIENT_URL` | Public application URL. Used for **Open Order** buttons (`/orders/:id`) and as the webhook base. |
| `TELEGRAM_WEBHOOK_BASE_URL` | Optional. Overrides the webhook base when the API is reached on a different public origin than the frontend. |

Telegram only delivers webhooks to **public HTTPS** addresses. The webhook path
is `<base>/api/webhooks/telegram`; the reverse proxy must forward it to the API.
Without HTTPS, notifications still work (they are outgoing), but commands and
buttons do not, and the Settings page shows a warning. **Open Order** buttons
appear only when `CLIENT_URL` is HTTPS.

The webhook is configured with a random `secret_token` (only its SHA-256 digest
is stored), only the `message` and `callback_query` update types, and without
dropping pending updates. Every request must carry a matching
`X-Telegram-Bot-Api-Secret-Token` header; anything else is rejected with 401.

## 3. Add groups (destinations)

1. Add the bot to the Telegram group. To post in a forum topic, also open that topic.
2. Send `/chatid` in the group or topic (or `/chatid@YourBot`).
3. The bot replies with the **Chat ID** (for example `-1001234567890`) and the
   **Topic ID** (or `Not applicable`). This works before the group is configured.
4. In Settings → Telegram → *Notification destinations*, press **Add destination**,
   paste the values, and tick the businesses this group should receive.
5. Press **Test**. A real test message is sent, which proves the bot can post there.

Routing uses the order's business type:

| Order | Sent to destinations whose businesses include |
| --- | --- |
| Logix only | Logix |
| Tamqo only | Tamqo |
| Partnership | Partnership |

Partnership orders are **not** sent to Logix or Tamqo groups unless those
destinations also tick *Partnership*. Several destinations may receive the same
business, and one destination may receive several.

## 4. What a notification looks like

Images (up to six) are sent first, as a single photo or an album, followed by:

```text
🆕 ORDER · #ORD-2026-000123

🟡 NEW

📦 Tracking: ABEX-123456

💰 11,400 DA | 3 Units

👤 Mohamed | Alger
📞 0550000000
```

Buttons: **Open Order**, **Update Status**, **Copy Tracking** (only when a
tracking number exists) and **Copy Phone**.

* Tracking comes from the courier shipment; it shows `Pending` until one exists.
* The amount is the order total including delivery; units are the sum of all item quantities.
* Images are read on the server (Cloudinary or legacy local storage) and uploaded
  to Telegram as files. Private image URLs are never sent.

Manual CRM and Mini App creations use the same outbox. Automated intake uses its configured confirmation destinations. Excel imports do not send creation notifications.
Notifications are sent after the courier parcel has been created (and after the
images attached in the same form finished uploading), so the tracking number is
included when available.

### Reliability

Notifications are stored in a MongoDB outbox in the same transaction as the
order. A background worker sends them, retries network errors and Telegram
outages with backoff, and respects Telegram rate limits. A Telegram failure
never affects order creation. Permanent destination problems (bot removed,
missing rights, wrong Group/Topic ID) are not retried automatically; they appear
under **Advanced → Failed notifications** with a **Retry** button after the
problem is fixed.

## 5. Link employee accounts

Commands and buttons act as a real CRM user. Each employee links once:

1. In the CRM, open Settings → Telegram (or **My profile**) and press **Link my Telegram**.
2. Press **Open Telegram** (or send `/link CODE` to the bot in a **private chat**).
3. The bot confirms the link.

Codes are single-use, expire after 10 minutes, and are stored only as hashes.
A code posted in a group is invalidated. One Telegram account can be linked to
only one CRM user. Use **Unlink my Telegram** to remove the link. Disabled CRM
users lose Telegram access immediately.

Telegram usernames are never used for authorization—only the numeric Telegram
user ID linked through a code.

## 6. Commands

Hyphenated and underscore forms both work (`/week-production` = `/week_production`).

| Command | Result |
| --- | --- |
| `/start`, `/help` | Private workspace for linked employees, or linking instructions. Help lists all commands. |
| `/chatid` | Chat ID and Topic ID of the current group/topic |
| `/link CODE` | Link your CRM account (private chat) |
| `/today` | Orders created today (Africa/Algiers) |
| `/recent` | Latest 10 orders |
| `/pending-confirmation` | Orders with status NEW |
| `/order ORD-2026-000123` or `/order TRACKING` | One order with its buttons |
| `/production` | Orders currently in the *At Production* stage |
| `/week-production` | Created in the last 7 × 24 h and currently at production, longest in stage first |
| `/preparing`, `/ready-to-ship` | Orders in that production stage |
| `/shipped`, `/failed-delivery` | Orders with that order status |
| `/shipment-issues` | Shipments with courier **synchronization** errors (not delivery failures) |
| `/week-summary` | Last 7 days by status and business (order value, not realized revenue) |
| `/bot-status` | Integration health (Settings managers only) |

Lists show 10 orders per page; **Prev/Next** edit the same message. Results follow
the linked user's CRM permissions and business access.

### Update Status

The menu only lists actions the linked employee may perform on that order now:

* **Confirm** (`orders.confirm`) and **Mark Preparing** (`orders.prepare`), following the normal status rules.
* **Production stage** moves (Production / back to Preparing / Ready to Ship) using the Tracking permissions, operational roles, blocking reports and courier readiness checks.
* **Cancel** (`orders.cancel`), with a confirmation step, only when no courier parcel was requested. Orders with a parcel must be cancelled in the CRM, where provider cancellation is confirmed.

Buttons carry the order revision; if the order changed since the message was
sent, the action is refused and the message is refreshed. After a change, the
original notification(s) are updated in place—no new notification is sent.

## 7. Troubleshooting

| Symptom | Check |
| --- | --- |
| Test fails: *chat not found* | Group ID is wrong, or the bot is not in the group. Run `/chatid` again. |
| Test fails: *not a member* | The bot was removed. Add it back, then **Retry** failed notifications. |
| Test fails: *not allowed to send* | Give the bot permission to send messages and photos (or make it an admin). |
| Test fails: *forum topic not found* | Topic ID is wrong or the topic is closed. Run `/chatid` inside the topic. |
| *group was upgraded to a supergroup* | The Chat ID changed. Run `/chatid` and update the destination. |
| Bot ignores commands in a group | Disable privacy mode in BotFather, or use `/command@YourBot`. |
| Commands never answer | Webhook not configured: `CLIENT_URL`/`TELEGRAM_WEBHOOK_BASE_URL` must be public HTTPS and route `/api/webhooks/telegram` to the API. Press **Test connection**. |
| Buttons say “Link your Telegram account” | That person has not linked their CRM account, or their CRM user is disabled. |

## Repeatable checks

- Run `npm test` for the server suite. MongoDB runs in an isolated replica set. Telegram, courier and Cloudinary requests in the workspace tests use test doubles.
- Run `npm run build` followed by `node scripts/telegram-mini-check.js` with Playwright Chromium and WebKit installed. The check serves the built SPA from intercepted requests, uses a mock CRM catalog, decodes two selected image previews on Products and Review, checks the submitted delivery rate and image count, and captures 390 × 844 layouts under `test-results/`.
- Test a live webhook and the [Telegram Mini App launch flow](https://core.telegram.org/bots/webapps#launching-mini-apps-from-inline-buttons) separately. The browser script cannot verify native Telegram behavior, compression, bot permissions or production storage settings.
