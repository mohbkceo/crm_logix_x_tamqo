# Customer order tracking and advertisements

Customers follow their order on a private page, `/t/<token>`, without an
account. The page shows the order as an illustrated road through a miniature
world. Below it are the delivery details, the order and, optionally,
promotional images managed under **Marketing → Advertisements**.

## Where things are

| Part | Location |
| --- | --- |
| Public page, links, brand settings | `server/src/modules/customerTracking/` |
| Illustration (no image files) | `server/src/modules/customerTracking/world/` |
| Advertisements | `server/src/modules/advertisements/` |
| Workspace screens | `client/src/modules/customerTracking/`, `client/src/modules/advertisements/` |
| Shared definitions | `shared/customerTracking.js` |
| Tests | `server/test/customerTracking.test.js` |

## Sharing a link

**Order → More actions → Customer tracking link**, the same action in the
production board menu and in Confirmation details. The dialog copies, opens,
previews or sends the link on WhatsApp, and chooses which order photos the
customer may see (none by default).

- Whoever may open the order may share its link. Turning it off or replacing
  it needs the right to edit the order.
- A link is created the first time someone opens the dialog. Existing orders
  need no migration.
- Nothing is sent to customers automatically.

## How the stage is decided

`journey.js` reads the order, its production events, its shipment and its
workflow. It writes nothing, and there is no second status to maintain.

- The further of the commercial status and the production stage is shown. The
  production file that opens automatically with every Logix order does not
  count as progress.
- A stage shows a date only when the ERP recorded one. Production is left out
  when it was never recorded on an order already past it.
- Orders without shipping never show a workshop, parcel or truck. A Tamqo order
  is shown travelling only when a courier has a parcel for it, and as activated
  only after *Activate Tamqo*.
- Configurable workflows are mapped through their standard milestones. Internal
  stage names are never shown.
- Failed, returning, returned and cancelled orders have their own endings, with
  the brand's support contacts first.
- There is no delivery estimate: the ERP holds no reliable one.

## Privacy and security

- Tokens hold 144 random bits. Unknown, revoked, replaced and disabled links
  all give the same answer.
- The name, phones, address and parcel number are masked until the customer
  enters the last four digits of the order's phone. Five mistakes lock the check
  for 30 minutes. The unlocked view lasts one hour in that browser.
- Notes, reports, costs, employees and provider messages are never sent.
- Pages are `noindex`, never cached, send no referrer, and load nothing from
  other sites except images from Cloudinary. No Meta Pixel runs on them.

## Brand settings

**Settings → Customer tracking page** (`trackingPages.manage`): name, logo,
colors, language, support contacts, messages per stage, advertisements, own
illustrations and own domain, with a preview at every stage. A brand with no
settings already has a working page with its name and color.

Links start with the brand's own address, else `TRACKING_PUBLIC_ORIGIN`, else
`LANDING_PUBLIC_ORIGIN`, else `CLIENT_URL`. A brand domain must point to this
application before it is entered.

## Advertisements

An advertisement is one uploaded image and its own contacts. Publishing needs an
image, a phone or WhatsApp number, confirmation that the numbers may be public,
and at least one brand. Changing a number asks for that confirmation again.

- Permissions: `advertisements.view`, `.manage`, `.publish`. A member changes an
  advertisement only when every brand showing it is theirs.
- Higher priorities are chosen first. Equal ones share the remaining places
  between customers; each customer keeps the same selection for the day.
- Advertisements are hidden on cancelled, failed or returning orders and while
  a blocking report or an uncertain shipment is open.
- Counters are daily totals per advertisement and brand: views and taps, never
  sales, and with no customer, order or address attached.

Owner and administrator roles receive the new permissions at startup. Other
roles and legacy employees are granted them by an administrator.

## Deployment

Uploaded advertisements, logos and illustrations use the landing page image
store: Cloudinary when configured, else `LANDING_ASSET_DIR`. Container disks are
wiped on redeploy, so production needs Cloudinary. No build step or new
dependency is required, and the new collections create their own indexes.
