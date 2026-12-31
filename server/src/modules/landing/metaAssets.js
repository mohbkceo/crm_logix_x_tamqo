import mongoose from "mongoose";
import { MetaWorkspace } from "../../models/meta.js";
import { AppError, assert } from "../../errors.js";
import { audit } from "../../models/security.js";
import { decryptCredentials } from "../../services/delivery/credentials.js";
import { graphGet } from "../../services/metaGraph.js";
import { dateKey } from "../../domain/period.js";
import { LandingAdAssociation, MetaAssetGrant, MetaConnection } from "./models.js";
import { integrationRecord, pageUrl } from "./service.js";

// Advertising assets are owned independently of landing pages: an ad
// account may belong to the organization, a brand or an external agency,
// and be authorized for several brands. Every Marketing API call here is a
// read. Nothing in this module modifies, pauses or creates Meta campaigns.

export async function connectionToken(connectionId) {
  const connection = await MetaConnection.findById(connectionId).select("+credential").lean();
  assert(connection?.credential, "The Meta connection of this ad account has no token.", 409);
  return decryptCredentials(connection.credential).token;
}

// Ad account grants usable by a brand: owned by it or explicitly authorized.
export const brandAdAccountFilter = (brandCode) => ({
  kind: "AD_ACCOUNT",
  active: true,
  $or: [{ authorizedBrandCodes: brandCode }, { ownerType: "BRAND", ownerBrandCode: brandCode }],
});

export async function usableAdAccount(grantId, brandCode) {
  const grant = await MetaAssetGrant.findOne({ _id: grantId, ...brandAdAccountFilter(brandCode) }).lean();
  assert(grant, "This ad account is not authorized for the page's brand.", 403);
  assert(grant.connectionId, "This ad account has no Meta connection.", 409);
  return grant;
}

// Datasets (tracking profiles) a brand may use: its own workspace's profiles
// and profiles of other brands shared with it through a DATASET grant.
export async function usableDatasets(brandCode, ownWorkspaceId) {
  const own = await MetaWorkspace.findById(ownWorkspaceId).lean();
  const grants = await MetaAssetGrant.find({ kind: "DATASET", active: true, authorizedBrandCodes: brandCode }).lean();
  const shared = [];
  for (const grant of grants) {
    if (grant.workspaceId === ownWorkspaceId) continue;
    const workspace = await MetaWorkspace.findById(grant.workspaceId).lean();
    const profile = workspace?.profiles?.find((p) => String(p._id) === String(grant.profileId));
    if (profile) shared.push({ workspaceId: workspace._id, ownerBrandCode: workspace.brandCode || workspace._id, grantId: grant._id, ownerName: grant.ownerName, profile });
  }
  return [
    ...(own?.profiles || []).map((profile) => ({ workspaceId: own._id, ownerBrandCode: brandCode, own: true, profile })),
    ...shared,
  ].map(({ profile, ...rest }) => ({
    ...rest,
    profileId: String(profile._id),
    name: profile.name,
    pixelId: profile.pixelId,
    accountId: profile.accountId,
    disabled: profile.disabled,
    browserEnabled: profile.browserEnabled,
    serverEnabled: profile.serverEnabled,
    mode: profile.mode,
    hasCapiToken: Boolean(profile.hasCapiToken),
  }));
}

// ---------------------------------------------------------------------------
// Discovery (read-only)

async function graph(token, path) {
  const result = await graphGet(token, path);
  if (!result.ok) throw new AppError(`Meta: ${result.error.message}`, 502, "META_GRAPH_ERROR");
  return result.data;
}

export async function listCampaigns(grant) {
  const token = await connectionToken(grant.connectionId);
  const data = await graph(token, `act_${grant.assetId}/campaigns?fields=id,name,status,effective_status,objective&limit=200`);
  return (data.data || []).map((c) => ({ id: c.id, name: c.name, status: c.effective_status || c.status, objective: c.objective }));
}
export async function listAdSets(grant, campaignId) {
  assert(/^\d{1,32}$/.test(campaignId || ""), "Choose a campaign.");
  const token = await connectionToken(grant.connectionId);
  const data = await graph(token, `${campaignId}/adsets?fields=id,name,status,effective_status,campaign_id,account_id,promoted_object&limit=200`);
  const sets = (data.data || []).filter((s) => !s.account_id || String(s.account_id) === String(grant.assetId));
  const pages = await LandingAdAssociation.find({ adSetId: { $in: sets.map((s) => s.id) }, active: true }).select("adSetId landingPageId").lean();
  return sets.map((s) => ({
    id: s.id,
    name: s.name,
    status: s.effective_status || s.status,
    datasetId: s.promoted_object?.pixel_id || null,
    associatedPages: pages.filter((p) => p.adSetId === s.id).length,
  }));
}

// Destination URLs declared by an ad's creative.
export function creativeDestinations(creative) {
  const s = creative?.object_story_spec || {};
  const urls = [
    s.link_data?.link,
    s.link_data?.call_to_action?.value?.link,
    s.video_data?.call_to_action?.value?.link,
    s.template_data?.link,
    ...(s.link_data?.child_attachments || []).flatMap((c) => [c.link, c.call_to_action?.value?.link]),
    ...(creative?.asset_feed_spec?.link_urls || []).map((l) => l.website_url),
    creative?.link_url,
    creative?.object_url,
  ];
  return [...new Set(urls.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u)))];
}
// Same page: same host and path (query, fragment and trailing slash ignored).
export function samePage(url, target) {
  try {
    const a = new URL(url), b = new URL(target);
    const clean = (p) => p.replace(/\/+$/, "") || "/";
    return a.host.toLowerCase() === b.host.toLowerCase() && clean(a.pathname) === clean(b.pathname);
  } catch {
    return false;
  }
}

async function adSetAds(token, adSetId) {
  const data = await graph(
    token,
    `${adSetId}/ads?fields=id,name,effective_status,creative{object_story_spec,asset_feed_spec,link_url,object_url}&limit=200`,
  );
  return (data.data || []).map((ad) => ({ id: ad.id, name: ad.name, status: ad.effective_status, destinations: creativeDestinations(ad.creative) }));
}

// ---------------------------------------------------------------------------
// Associations (ERP only)

export async function associateAdSet(page, { grantId, campaignId, adSetId }, actor) {
  assert(page.status !== "ARCHIVED", "Archived pages cannot be associated.", 409);
  const grant = await usableAdAccount(grantId, page.brandCode);
  assert(/^\d{1,32}$/.test(campaignId || "") && /^\d{1,32}$/.test(adSetId || ""), "Choose a campaign and an ad set.");
  const token = await connectionToken(grant.connectionId);
  // Validates the hierarchy with Meta: the ad set must belong to the campaign
  // and to the authorized ad account.
  const adSet = await graph(token, `${adSetId}?fields=id,name,campaign_id,account_id,promoted_object,effective_status`);
  assert(String(adSet.campaign_id) === String(campaignId), "This ad set does not belong to the selected campaign.", 422);
  assert(String(adSet.account_id) === String(grant.assetId), "This ad set does not belong to the selected ad account.", 422);
  const campaign = await graph(token, `${campaignId}?fields=id,name,account_id`);
  const warnings = [];
  const integration = await integrationRecord(page);
  const dataset = integration?.record?.profileId ? await datasetOf(integration.record) : null;
  if (adSet.promoted_object?.pixel_id && dataset && String(adSet.promoted_object.pixel_id) !== String(dataset))
    warnings.push(`The ad set optimizes for dataset ${adSet.promoted_object.pixel_id}, but this page reports conversions to dataset ${dataset}.`);
  let association;
  await mongoose.connection.transaction(async (session) => {
    await LandingAdAssociation.updateMany(
      { landingPageId: page._id, active: true },
      { $set: { active: false, endedAt: new Date(), endedBy: actor } },
      { session },
    );
    [association] = await LandingAdAssociation.create(
      [
        {
          landingPageId: page._id,
          brandCode: page.brandCode,
          grantId: grant._id,
          adAccountId: grant.assetId,
          adAccountName: grant.name,
          campaignId: String(campaignId),
          campaignName: campaign.name,
          adSetId: String(adSetId),
          adSetName: adSet.name,
          startedBy: actor,
        },
      ],
      { session },
    );
    await audit(actor, "LANDING_AD_SET_ASSOCIATED", "LandingPage", page._id, page.brandCode, { adSetId, campaignId, accountId: grant.assetId }, session);
  });
  return { association: association.toObject(), warnings };
}

async function datasetOf(record) {
  const workspace = record.profileWorkspaceId
    ? await MetaWorkspace.findById(record.profileWorkspaceId).lean()
    : await MetaWorkspace.findOne({ "pages._id": record._id }).lean();
  return workspace?.profiles?.find((p) => String(p._id) === String(record.profileId))?.pixelId || null;
}

export async function endAssociation(page, actor) {
  const result = await LandingAdAssociation.updateOne(
    { landingPageId: page._id, active: true },
    { $set: { active: false, endedAt: new Date(), endedBy: actor } },
  );
  assert(result.modifiedCount, "The page has no active ad set association.", 409);
  await audit(actor, "LANDING_AD_SET_UNLINKED", "LandingPage", page._id, page.brandCode, {});
}

// Compares the ads' actual destinations with the page URL (read-only).
export async function verifyAssociation(page) {
  const association = await LandingAdAssociation.findOne({ landingPageId: page._id, active: true });
  assert(association, "The page has no active ad set association.", 409);
  const grant = await MetaAssetGrant.findById(association.grantId).lean();
  let verification;
  try {
    assert(grant?.active, "The ad account is no longer authorized.", 409);
    const ads = await adSetAds(await connectionToken(grant.connectionId), association.adSetId);
    const url = pageUrl(page);
    const rows = ads.map((ad) => ({
      adId: ad.id,
      name: ad.name,
      status: ad.status,
      destination: ad.destinations[0] || "",
      matchesPage: ad.destinations.some((d) => samePage(d, url)),
    }));
    const readable = rows.filter((r) => r.destination);
    const matching = rows.filter((r) => r.matchesPage);
    verification = {
      state: !readable.length ? "UNVERIFIED" : matching.length === readable.length ? "MATCH" : matching.length ? "PARTIAL" : "MISMATCH",
      checkedAt: new Date(),
      error: !readable.length ? "Meta did not return destination URLs for these ads." : "",
      ads: rows,
    };
  } catch (error) {
    verification = { state: "ERROR", checkedAt: new Date(), error: String(error.message).slice(0, 300), ads: [] };
  }
  association.verification = verification;
  await association.save();
  return association.toObject();
}

// ---------------------------------------------------------------------------
// Advertising spend per landing page (destination-level attribution)

const cache = new Map();
const TTL = 5 * 60000;
async function adLevelSpend(token, accountId, adSetId, since, until) {
  const key = JSON.stringify([accountId, adSetId, since, until]);
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - TTL) return hit.value;
  const filtering = encodeURIComponent(JSON.stringify([{ field: "adset.id", operator: "IN", value: [adSetId] }]));
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const data = await graph(token, `act_${accountId}/insights?level=ad&fields=ad_id,spend,account_currency&filtering=${filtering}&time_range=${range}&limit=500`);
  const value = (data.data || []).map((r) => ({ adId: r.ad_id, spend: Number(r.spend || 0), currency: r.account_currency || null }));
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Spend of each page, from the ads whose destination is that page. Spend of
// ads without a readable destination is reported as unattributed and is
// never spread over the pages of the ad set.
export async function pageSpend(pages, period) {
  const result = Object.fromEntries(pages.map((p) => [String(p._id), { state: "NOT_ASSOCIATED", spend: 0, currency: null, unattributed: 0 }]));
  const start = period?.start || new Date(Date.now() - 30 * 86400000);
  const end = period?.end || new Date();
  const associations = await LandingAdAssociation.find({
    startedAt: { $lt: end },
    $or: [{ endedAt: null }, { endedAt: { $gt: start } }],
  }).lean();
  const groups = new Map();
  for (const a of associations) {
    const key = `${a.grantId}:${a.adSetId}`;
    if (!groups.has(key)) groups.set(key, { grantId: a.grantId, adSetId: a.adSetId, accountId: a.adAccountId, from: a.startedAt, to: a.endedAt || end });
    const g = groups.get(key);
    g.from = new Date(Math.min(+g.from, +a.startedAt));
    g.to = new Date(Math.max(+g.to, +(a.endedAt || end)));
  }
  for (const page of pages)
    if (associations.some((a) => String(a.landingPageId) === String(page._id))) result[String(page._id)].state = "UNAVAILABLE";
  for (const group of groups.values()) {
    const grant = await MetaAssetGrant.findById(group.grantId).lean();
    if (!grant?.connectionId) continue;
    try {
      const token = await connectionToken(grant.connectionId);
      const since = dateKey(new Date(Math.max(+start, +group.from)));
      const until = dateKey(new Date(Math.min(+end, +group.to) - 1));
      const [rows, ads] = await Promise.all([adLevelSpend(token, group.accountId, group.adSetId, since, until), adSetAds(token, group.adSetId)]);
      for (const row of rows) {
        const ad = ads.find((a) => a.id === row.adId);
        const target = ad && pages.find((p) => ad.destinations.some((d) => samePage(d, pageUrl(p))));
        if (target) {
          const r = result[String(target._id)];
          r.state = "MEASURED";
          r.spend += row.spend;
          r.currency = row.currency;
        } else
          for (const p of pages.filter((x) => associations.some((a) => a.adSetId === group.adSetId && String(a.landingPageId) === String(x._id)))) {
            const r = result[String(p._id)];
            r.unattributed += row.spend;
            r.currency ??= row.currency;
            if (r.state === "UNAVAILABLE") r.state = "UNATTRIBUTED";
          }
      }
    } catch {
      /* stays UNAVAILABLE */
    }
  }
  for (const r of Object.values(result)) {
    r.spend = Math.round(r.spend * 100) / 100;
    r.unattributed = Math.round(r.unattributed * 100) / 100;
  }
  return result;
}
