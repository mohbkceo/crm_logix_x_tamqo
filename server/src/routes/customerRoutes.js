import { Router } from "express";
import { z } from "zod";
import { Customer, Order, Sale } from "../models/index.js";
import { audit } from "../models/security.js";
import {
  P,
  can,
  orderContext,
  orderScope,
  requirePermission,
  saleScope,
  organizationBrands,
} from "../authorization.js";
import { normalizePhone } from "../domain/order.js";
import { assert } from "../errors.js";
import { escapeRegex, objectId, pagination } from "../services/filters.js";
import { transaction } from "../services/orderService.js";

export const customerRoutes = Router();

export function customersInContext(user, context, match) {
  return [
    { $match: match },
    {
      $lookup: {
        from: Order.collection.name,
        localField: "_id",
        foreignField: "customerId",
        pipeline: [
          { $match: { ...orderScope(user), ...orderContext(user, context) } },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: "orders",
      },
    },
    { $match: { "orders.0": { $exists: true } } },
    { $unset: "orders" },
  ];
}

export function customerSearch(pattern) {
  return {
    $or: [{ name: pattern }, { phoneA: pattern }, { normalizedPhone: pattern }],
  };
}

const realized = {
  $and: [
    {
      $not: [
        { $in: ["$status", ["NEW", "CANCELLED", "RETURNED", "RETURNING"]] },
      ],
    },
    {
      $or: [
        { $eq: ["$status", "DELIVERED"] },
        {
          $and: [
            { $eq: ["$businessType", "TAMQO_ONLY"] },
            {
              $or: [
                { $ne: [{ $ifNull: ["$tamqoActivatedAt", null] }, null] },
                { $gte: ["$payment.amountPaidOnline", "$productRevenue"] },
              ],
            },
          ],
        },
      ],
    },
  ],
};

customerRoutes.get(
  "/",
  requirePermission(P.customers.view),
  async (req, res) => {
    const { user, query } = req;
    const { skip, limit, page } = pagination(query);
    const match = {
      ...(query.id ? { _id: objectId(query.id) } : {}),
      ...(query.search
        ? customerSearch({
            $regex: escapeRegex(z.string().max(200).parse(query.search)),
            $options: "i",
          })
        : {}),
    };
    const [result] = await Customer.aggregate([
      ...customersInContext(user, query.context, match),
      {
        $facet: {
          items: [
            { $sort: { createdAt: -1, _id: -1 } },
            { $skip: skip },
            { $limit: limit },
          ],
          count: [{ $count: "total" }],
        },
      },
    ]);
    const business = organizationBrands(user).includes(query.context)
      ? query.context
      : null;
    const value = business
      ? `$${business.toLowerCase()}Revenue`
      : "$productRevenue";
    const refund = business
      ? { $sum: { $ifNull: [`$refunds.allocations.${business}`, []] } }
      : { $ifNull: ["$refundedAmount", 0] };
    const stats = await Order.aggregate([
      {
        $match: {
          ...orderScope(user),
          ...orderContext(user, query.context),
          customerId: { $in: result.items.map((customer) => customer._id) },
        },
      },
      {
        $group: {
          _id: "$customerId",
          orders: { $sum: 1 },
          lifetimeRevenue: {
            $sum: { $cond: [realized, { $subtract: [value, refund] }, 0] },
          },
          lastOrder: { $max: "$createdAt" },
          firstOrder: { $min: "$createdAt" },
        },
      },
    ]);
    const byId = new Map(stats.map((entry) => [String(entry._id), entry]));
    res.json({
      items: result.items.map((customer) => ({
        ...customer,
        ...byId.get(String(customer._id)),
      })),
      total: result.count[0]?.total || 0,
      page,
      limit,
    });
  },
);

async function accessibleCustomer(req) {
  const customer = await Customer.findById(objectId(req.params.id));
  assert(customer, "Customer not found", 404);
  assert(
    await Order.exists({
      ...orderScope(req.user),
      ...orderContext(req.user, req.query.context),
      customerId: customer._id,
    }),
    "Customer business access denied",
    403,
  );
  return customer;
}

customerRoutes.get(
  "/:id",
  requirePermission(P.customers.view),
  async (req, res) => res.json(await accessibleCustomer(req)),
);

customerRoutes.get(
  "/:id/direct-sales",
  requirePermission(P.customers.view),
  requirePermission(P.sales.viewOwn, P.sales.viewAll),
  async (req, res) => {
    const customer = await accessibleCustomer(req);
    const context = req.query.context;
    const filter = saleScope(req.user, !can(req.user, P.sales.viewAll));
    if (organizationBrands(req.user).includes(context)) filter.business = context;
    // Direct sales have no customer ID. Match the exact Algerian mobile
    // identity, allowing the separators supported by normalizePhone().
    const digits = customer.normalizedPhone?.match(/^\+213([5-7]\d{8})$/)?.[1];
    const { page, limit, skip } = pagination(req.query);
    if (!digits) return res.json({ items: [], total: 0, page, limit });
    const separator = "[\\s().-]*";
    const number = digits.split("").join(separator);
    filter.phoneNumber = {
      $regex: `^${separator}(?:0|(?:00|\\+)?2${separator}1${separator}3)${separator}${number}${separator}$`,
    };
    const [items, total] = await Promise.all([
      Sale.find(filter)
        .select("business itemName amount quantity saleDate")
        .sort({ saleDate: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Sale.countDocuments(filter),
    ]);
    res.json({ items, total, page, limit });
  },
);

customerRoutes.patch(
  "/:id",
  requirePermission(P.customers.update),
  async (req, res) => {
    const customer = await accessibleCustomer(req);
    const input = z
      .object({
        name: z.string().trim().min(2).max(150),
        phoneA: z.string().min(1).max(30),
        phoneB: z.string().max(30).optional().default(""),
      })
      .parse(req.body);
    input.normalizedPhone = normalizePhone(input.phoneA);
    input.normalizedPhoneB = input.phoneB ? normalizePhone(input.phoneB) : "";
    await transaction(async (session) => {
      Object.assign(customer, input);
      await customer.save({ session });
      await audit(
        req.actor,
        "CUSTOMER_UPDATED",
        "Customer",
        customer._id,
        undefined,
        {},
        session,
      );
    });
    res.json(customer);
  },
);
