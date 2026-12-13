import { DomainEvent, EVENT_TYPES } from "./model.js";
import { activeOrganizationId } from "../../core/tenancy/context.js";
import { isLegacyOrganization } from "../../core/tenancy/legacy.js";

// Publishes a standardized business event inside the caller's transaction.
//
// Events are recorded for organizations other than the legacy workspace,
// whose integrations keep their existing, hard-wired sequencing (Telegram,
// Meta, Shopify, couriers). Historical data migrations never call this, so a
// migration can never trigger a notification, conversion or shipment.
export async function publishEvent(type, { orderId, customerId, data = {} } = {}, session) {
  if (!EVENT_TYPES.includes(type)) throw new Error(`Unknown event type: ${type}`);
  const organizationId = activeOrganizationId();
  if (!organizationId || isLegacyOrganization(organizationId)) return null;
  const [event] = await DomainEvent.create([{ type, orderId, customerId, data }], { session });
  return event;
}
