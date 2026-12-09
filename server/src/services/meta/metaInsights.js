import { MetaWorkspace } from "../../models/meta.js";
import { decryptCredentials } from "../delivery/credentials.js";
import { hasBusinessAccess } from "../../authorization.js";
import { dateKey } from "../../domain/period.js";
import { DEFAULT_GRAPH_VERSION } from "./metaEvents.js";

// Advertising spend for ROAS. Requires the Marketing API token saved under
// Settings → Meta (ads_read on the profiles' ad accounts). A pixel or a CAPI
// token alone gives no spend data, so ROAS is never estimated.
const cache = new Map();
const TTL = 5 * 60000;

async function insights(token, accountId, period) {
  const url = new URL(`https://graph.facebook.com/${DEFAULT_GRAPH_VERSION}/act_${accountId}/insights`);
  url.search = new URLSearchParams({
    fields: "spend,account_currency",
    ...(period
      ? { time_range: JSON.stringify({ since: dateKey(period.start), until: dateKey(new Date(+period.end - 1)) }) }
      : { date_preset: "maximum" }),
  });
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(6000),
    redirect: "error",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) throw new Error("insights unavailable");
  const row = payload.data?.[0];
  return { spend: Number(row?.spend || 0), currency: row?.account_currency || null };
}

export async function adSpend(user, period, confirmedValue) {
  const businesses = ["LOGIX", "TAMQO"].filter((b) => hasBusinessAccess(user, b));
  const workspaces = await MetaWorkspace.find({ _id: { $in: businesses } }).select("+credential").lean();
  const connected = workspaces.filter((w) => w.credential);
  if (!connected.length) return { state: "NOT_CONNECTED" };
  const accounts = connected.flatMap((w) =>
    [...new Set(w.profiles.filter((p) => !p.disabled && /^\d+$/.test(p.accountId || "")).map((p) => p.accountId))].map((accountId) => ({
      accountId,
      credential: w.credential,
    })),
  );
  if (!accounts.length) return { state: "NO_AD_ACCOUNT" };
  const key = JSON.stringify([accounts.map((a) => a.accountId), period?.start, period?.end]);
  let spend = cache.get(key);
  if (!spend || spend.at < Date.now() - TTL) {
    try {
      const rows = await Promise.all(
        accounts.map((a) => insights(decryptCredentials(a.credential).token, a.accountId, period)),
      );
      const currencies = [...new Set(rows.map((r) => r.currency).filter(Boolean))];
      spend = { at: Date.now(), amount: rows.reduce((sum, r) => sum + r.spend, 0), currencies };
      cache.set(key, spend);
    } catch {
      return { state: "UNAVAILABLE" };
    }
  }
  if (spend.currencies.length > 1 || (spend.currencies[0] && spend.currencies[0] !== "DZD"))
    return { state: "CURRENCY_MISMATCH", spend: spend.amount, currency: spend.currencies.join(", ") };
  return {
    state: "OK",
    spend: spend.amount,
    currency: "DZD",
    // Confirmed order value is not collected revenue (COD).
    roas: spend.amount > 0 ? Math.round((confirmedValue / spend.amount) * 100) / 100 : null,
    basis: "CONFIRMED_ORDER_VALUE",
  };
}
