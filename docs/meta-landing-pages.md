# Meta and landing pages

Open **Settings → Integrations → Meta & landing pages**. Select the business that owns the assets. A super administrator or a user with `meta.manage` and access to that business can manage the integration.

1. **Add profile** pairs an ad account ID with its web pixel or web-enabled dataset ID. Give the pair a name your team will recognize. Manual entry accepts existing IDs and does not verify ownership with Meta.
2. For an account picker, choose **Connect Meta** and enter a Marketing API token scoped to that business. The ERP verifies access to the ad-account list before saving the encrypted token. Browsing requires read access to the account and its pixels. **New Meta pixel → Create in Meta** requires permission to manage the account. This creates the remote asset immediately. Save the profile to register it in the ERP. If a request times out, refresh the asset list before requesting creation again.
3. **Add page** takes the public HTTPS address, including the path. Omit query parameters and fragments. Localhost HTTP is supported for staging. Select a profile, choose browser events and enable tracking. Save the page.
4. Open **Setup** beside the page. Set `LOGIX_META_CONFIG_URL` on the corresponding landing-page server to the displayed address, using the publicly reachable ERP API origin if the frontend uses a development proxy. Build the ERP-connected landing-page package and start its server. Each independent landing-page deployment gets its own connection URL.
5. Visit the page, grant the optional advertising preference and verify the selected pixel and events in Meta Events Manager. Check the published URL and the configured profile first if events are missing. Disable any existing tag-manager rule that independently sends the same event.

Reassign the page to switch only that page. Edit a shared profile to switch every page using it. Pausing or removing a page disables tracking on the next page load. The page connector keeps its URL through profile changes. A profile can be removed from the ERP after its pages have been unlinked. Removing the asset access token stops discovery and creation. Browser tracking is controlled by each page’s enable switch.

## Events

| ERP selection | Browser event | When it fires after consent |
| --- | --- | --- |
| Page visit | PageView | Once on this page load |
| Checkout started | InitiateCheckout | First valid submission attempt for a checkout request |
| Order request submitted | Lead | The landing server returns a saved request reference |

The landing server retrieves public configuration separately from checkout, with a three-second timeout. The browser checks the published address and initializes only the assigned pixel. A missing configuration, mismatch or unavailable ERP disables the connector for the visit. The connector sends no form values. Consent can be withdrawn using the same checkbox. Purchase events, server-side CAPI delivery, order intake into the ERP and ad-spend reporting require separate integrations.

## Deployment

The ERP reuses its existing 64-hex-character `DELIVERY_CREDENTIALS_ENCRYPTION_KEY` to store the Meta token. Preserve the existing key across deployments. Manual ID registration works without a token. MongoDB creates the Meta workspace collection on first use. Existing orders need no migration. The account picker and pixel creation use Marketing API v26.0. Validate them with an authorized test account before production. [Meta API versions](https://developers.facebook.com/docs/graph-api/changelog/versions/) · [Meta Business SDK](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adaccount.py)
