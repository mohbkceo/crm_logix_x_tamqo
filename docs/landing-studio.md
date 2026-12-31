# Landing page studio

**Marketing → Landing pages** creates, generates, publishes and measures
landing pages for every brand of an organization, without code changes or
deployments. Each page has its own public address (`/lp/<address>/`), content,
images, checkout, integrations, versions and statistics.

```
Organization → Brands → Landing pages
Brand ↔ authorized ad accounts / datasets (many-to-many)
Ad account → Campaigns → Ad sets → Ads (in Meta)
Ad set → Landing pages (one-to-many) · Landing page → active ad set (0..1)
```

The built-in `/lp/nfc-plaques/` page is listed as a **built-in** page of
Logix. Its address, design, assets, checkout, tracking assignments, orders and
history are unchanged; its product mapping, intake, tracking and routing can
be edited from the studio (they are the same records as before).

Pages hosted elsewhere are in the same list. See
[external landing pages](external-landing-pages.md). This guide covers the
pages designed in the ERP.

## User journey

1. **Settings → AI Configuration**: enter the brand's OpenAI API key (verified
   with OpenAI before saving, then encrypted), model (default
   `gpt-image-2.6-sunburst`), default quality and an
   optional monthly limit. *Test connection* lists the account's GPT Image
   models and costs nothing.
2. **Create new → Create internally**: brand, name, products, goal (product order or lead
   request), language. The page starts with inherited inputs: the brand name,
   the brand library, each product's catalog description, and the ERP prices.
3. **Inputs**: add text inputs (angles, audience, pain points, offers, tone,
   visual direction…) and images (logo, product photos, lifestyle, references).
   Inherited inputs are read live from the brand library and the catalog.
4. **Sections**: seven sections — Hero, Problem, Transformation, Benefits, How
   it works, Product offer, Final CTA. Each can be shown/hidden, reordered,
   given its own inputs and instructions, and can exclude any shared input.
   *Exact request* shows what the next generation sends, word for word.
5. **Generate** all, selected or one section, for desktop (1536×1024) and/or
   mobile (1024×1536). The cost estimate is shown and confirmed first. Jobs run
   on the server; leaving the editor does not stop them.
6. **Review**: approve a result, compare versions, edit an image with
   instructions, retry a failure, restore an earlier result (approve it again)
   or replace an image manually. Regenerating one section never touches the
   others, and a new result never replaces an approved one until approved.
7. **Checkout**: offers (catalog item, optional page price, Shopify variant),
   form title, button label and colors.
8. **Integrations**: dataset (own, or shared by another brand), browser events,
   server conversion rules, ad-set association, order source, Telegram
   destinations, Shopify.
9. **Preview** (signed link, one hour, orders disabled) and **Publish**.
10. Orders arrive in **Orders → Confirmation** like every landing-page order.
11. **Performance** per page and **Page performance** across pages.

## Generation rules

- Requests go directly to `api.openai.com` with the key of the brand that owns
  the page. A brand without its own working key cannot generate; another
  brand's key is never used. Keys never reach a browser, a public page, a log,
  a job record or a prompt.
- A request contains only the section's included inputs, word for word. The
  Hero composition is used as style reference only when the Hero was generated
  without any input the section excludes; otherwise it is skipped and the
  reason is recorded. Excluding the *Brand name* input also removes the brand
  name from the prompt.
- Reference images (product photos, logo, Hero) use the image-edit endpoint;
  `gpt-image-1` is called with high input fidelity to keep product details.
- Prompts forbid invented prices, discounts, guarantees, reviews, ratings,
  statistics and specifications, and any fake form or button. Prices may only
  appear as given by the ERP. Every generation stores the prices it used; if an
  ERP price changes later, the editor and the publish check flag the images.
- A failure never removes an existing result. Requests that may have reached
  OpenAI (timeouts, 5xx, a worker stopped mid-request) are marked *may have been
  billed* and are **never retried automatically**; a person decides.
- Cost: estimated before the request (list prices, OpenAI's published output
  token counts) and recorded after it from the usage OpenAI returns. The OpenAI
  billing dashboard stays authoritative. The monthly limit counts recorded
  costs, pending estimates and possibly billed failures.

## Publication and versions

The public page always renders its **published version**, an immutable
snapshot of the approved images, texts and offers. Editing the draft never
changes the live page. Publishing requires an approved desktop and mobile image
for every shown section, at least one sellable offer and an order source; it
then opens order intake. *Restore* re-publishes an earlier version as a new
version. A published address never changes (duplicate the page for another
one). *Unpublish* closes intake and shows “not available”; *Archive* also ends
the ad-set association. Orders store the version they came from.

## Meta

- **Marketing → Ad accounts**: add Meta connections (Marketing API tokens of the
  organization, a brand or an agency), or reuse a brand's Meta Tracking token
  without displaying it. Authorize each ad account for the brands that may use
  it, and share a brand's dataset with other brands if needed. Authorizations
  require access to every brand involved; nothing is shared implicitly.
- **Ad-set association** is an ERP record only: Meta is never modified, paused or
  created. The ERP validates that the ad set belongs to the campaign and the
  authorized account, warns when the ad set optimizes for another dataset than
  the page's, and *Check ad destinations* reads the ads' destination URLs
  (match, partial, mismatch). One active association per page (enforced by a
  unique index); changes keep the history.
- **Attribution**: each order stores the association active when it arrived and
  how the visitor's own ad click (with consent) relates to it:
  `CONFIGURED_AD_SET`, `OTHER_AD_SET`, `UNASSOCIATED_AD`,
  `AD_CLICK_UNKNOWN_AD_SET`, `NO_AD_SIGNAL`, `UNKNOWN` (no consent). Organic
  orders are never attributed to the configured ad set; later changes never
  rewrite earlier orders.
- Purchase is still sent only after phone confirmation, to the dataset frozen
  on the order (see [Orders (auto)](orders-auto.md)).

## Performance

Visits and checkout starts are anonymous daily counters kept by the ERP when
it serves the page (crawlers excluded, no cookie). Orders, confirmations,
deliveries and revenue come from orders. Ad spend is read at **ad level**: an
ad's spend belongs to the page its destination URL points to. Spend of ads in a
shared ad set without a readable destination is shown as *unattributed* and is
never split between pages. Cost per order, ROAS and contribution appear only
when spend is measured in DZD; otherwise they show “—”.

## Deployment

- No build step: studio pages are rendered by the API with a small script
  (`server/src/modules/landing/public/`). Fonts are those of the NFC page.
- Images: Cloudinary when configured (public delivery for compositions,
  authenticated storage for uploaded inputs). Without Cloudinary, files go to
  `LANDING_ASSET_DIR` (default `server/storage/landing-assets`), which must be
  durable storage. The ERP's CSP allows `res.cloudinary.com` images.
- Startup (`migrate()`) registers the built-in page in the studio and gives
  members who could manage landing pages the new view/publish permissions;
  organization owner/admin roles also receive `ai.manage`.
- New collections: `landingpages`, `landingpageversions`, `landingassets`,
  `brandresources`, `landinggenerations`, `landingvisitdailies`,
  `landingadassociations`, `metaconnections`, `metaassetgrants`,
  `brandaiconfigs`. Generation records keep their prompt and manifest
  (a few kilobytes each); images are never stored in MongoDB.
- Environment (optional): `LANDING_ASSET_STORAGE`, `LANDING_ASSET_DIR`,
  `LANDING_GENERATION_CONCURRENCY`, `OPENAI_IMAGE_TIMEOUT_MS`.
- Permissions: `landingPages.view`, `landingPages.manage` (edit, generate,
  integrations), `landingPages.publish` (publish, unpublish, restore, archive),
  `ai.manage` (keys and limits), `meta.manage` (connections and grants).

## Tests

`server/test/landingStudio.test.js` (OpenAI and Meta replaced by local fakes):
per-brand keys and no fallback, several pages per brand and pages of another
brand, 14 compositions per page, exclusions and Hero-reference rules, one
section regenerated alone, edit with instructions, publish/draft separation and
version restore, orders through a new page (hold, version, no Purchase),
Telegram routing, Shopify status and Purchase after phone confirmation, a lead
page without delivery, ambiguous failures not retried, interrupted jobs,
spending limits, an external agency ad account, shared ad sets, one active
association, preserved historical attribution, ad-level spend, shared datasets,
duplicate/preview/unpublish/archive and cross-organization isolation.
