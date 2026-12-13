import mongoose from "mongoose";
import { Order, emit } from "./orders.js";
import { Organization, Activity, store, guardWrite } from "./store.js";

// A transaction changes state and publishes expiration together. Competing
// polls retry against the updated item and cannot publish a second expiry.
export async function expireSubscriptions(organizationId, now = new Date()) {
  return mongoose.connection.transaction(async (session) => {
    const org = await Organization.findOne({
      _id: organizationId,
      legacy: { $ne: true },
      status: "active",
      modules: "subscriptions",
      entitlements: "subscriptions",
    }).session(session);
    if (!org) return 0;
    const db = store(org._id, session);
    const order = await db.one(Order, {
      items: { $elemMatch: { activation: "active", expiresAt: { $lte: now } } },
    });
    if (!order) return 0;
    await guardWrite(org, session);
    const ctx = {
      db,
      enabled: org.modules.filter((m) => org.entitlements.includes(m)),
      log: (action, resourceId) => db.create(Activity, { action, resourceId }),
    };
    let expired = 0;
    for (const item of order.items) {
      if (item.activation !== "active" || !(item.expiresAt <= now)) continue;
      item.activation = "expired";
      expired++;
      item.history.push({ milestone: "expired", at: now });
      await emit(ctx, "subscription.expired", order._id, order.source);
    }
    order.markModified("items");
    await order.save();
    return expired;
  });
}
