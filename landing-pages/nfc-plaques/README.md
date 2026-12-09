# LogiX NFC landing page

The React and Tailwind order form sits after ten image-led campaign sections. Each section has a separate mobile composition and desktop composition. Responsive WebP sources load at the right width, with the hero prioritized and later sections lazy-loaded. The page also includes RTL headings, alternative text and accessible equivalents for the image copy.

## Run locally

Install Node.js 22.13 or later. From this directory run:

```sh
npm ci
npm run build
npm start
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The form saves orders in `data/orders.sqlite` by default. Run `npm run orders` from the server machine to read saved requests as JSON lines. The records include customer details. Use the same `LOGIX_ORDER_DB` value for the CLI and the server if you change the database location.

## Catalog and delivery

`config/catalog.json` is the source for the form, server totals and product structured data. The 3,200 DA custom plaque matches the public LogiX listing. The other three prices come from the brief. [LogiX loTap Display](https://www.logixdz.com/collection/lotap-display)

The shipping configuration accepts one table of per-wilaya rates in whole dinars. Set `rates["16"].home` for home delivery, `rates["16"].desk` for Stop Desk, and so on. Set `unavailable["16"]` to an array of method keys if a method is unavailable in that wilaya. An absent rate gives the customer a subtotal and a phone-confirmation message. A configured zero is displayed as zero dinars. The server preserves the distinction between an unquoted delivery charge and a free rate.

`wilayaScheme` defaults to 69 in the shipped delivery config, matching the public LogiX checkout. The 58-wilaya mapping is included for a carrier that still uses those codes. Commune data is bundled under the upstream MIT license at `config/ALGERIA-DATA-LICENSE.txt`. [Algerian commune dataset](https://github.com/wadiemendja/algeria-communes-wilayas)

## Deploy

Run `npm run build` before starting the Express server. Set `HOST=0.0.0.0` when your host requires an external bind, `PORT` to its assigned port and `LOGIX_SITE_URL` to the final HTTPS origin so canonical, Open Graph and structured-data URLs match the deployment.

Mount `LOGIX_ORDER_DB` on a persistent volume. The checkout creates a pending confirmation request after server validation and a committed insert. The form uses an idempotency key for retries and displays the receipt after persistence. Staff can monitor the database via the private CLI and call the customer to confirm. An existing LogiX order-management integration requires the merchant-side API contract or supported webhook.

For environment-specific business settings, set `LOGIX_CATALOG` and `LOGIX_DELIVERY` to the paths of JSON files with the same shape as the bundled files. Restart the server after changing those settings.

If the deployment already provides a `dataLayer`, the page sends landing view, CTA click, product selection, first form interaction, checkout initiation and committed order events. These event properties contain product or placement values. A pending request does not trigger a purchase event.
