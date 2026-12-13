import mongoose from "mongoose";
import { AppError } from "../../errors.js";
import { activeOrganizationId, organizationFilter } from "./context.js";
import { isLegacyOrganization } from "./legacy.js";

// Centralized tenant isolation for organization-owned collections.
//
// Inside an organization context every query, update, delete, count,
// distinct and aggregation is restricted to that organization, and every
// created document is stamped with it. A document loaded from another
// organization cannot be saved, and an explicit organizationId that differs
// from the context is rejected. Outside a context (startup, migrations,
// legacy workers) the historical single-tenant behaviour is unchanged.
const QUERY_OPERATIONS = [
  "countDocuments",
  "deleteMany",
  "deleteOne",
  "distinct",
  "find",
  "findOne",
  "findOneAndDelete",
  "findOneAndReplace",
  "findOneAndUpdate",
  "replaceOne",
  "updateMany",
  "updateOne",
];

const crossTenant = () =>
  new AppError("Resource belongs to another organization.", 404, "NOT_FOUND");

const sameOrganization = (a, b) =>
  String(a) === String(b) ||
  // Unstamped legacy records belong to the legacy organization.
  (a == null && isLegacyOrganization(b));

export function tenantScoped(schema) {
  schema.add({
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      immutable: true,
      index: true,
    },
  });

  schema.pre(QUERY_OPERATIONS, function scopeQuery() {
    const organizationId = activeOrganizationId();
    if (!organizationId) return;
    this.and([organizationFilter(organizationId)]);
    if (this.getOptions().upsert) {
      // Upserts create the record inside the current organization.
      const update = this.getUpdate() || {};
      if (!update.$setOnInsert?.organizationId)
        this.setUpdate({
          ...update,
          $setOnInsert: { ...(update.$setOnInsert || {}), organizationId },
        });
    }
  });

  schema.pre("aggregate", function scopeAggregate() {
    const organizationId = activeOrganizationId();
    if (!organizationId) return;
    const scope = organizationFilter(organizationId);
    const pipeline = this.pipeline();
    // $geoNear and Atlas $search must stay first.
    const first = pipeline[0] && Object.keys(pipeline[0])[0];
    const position = ["$geoNear", "$search", "$searchMeta"].includes(first) ? 1 : 0;
    pipeline.splice(position, 0, { $match: scope });
    scopeNestedPipelines(pipeline, scope);
  });

  schema.pre("save", function stampDocument() {
    const organizationId = activeOrganizationId();
    if (!organizationId) return;
    if (this.isNew && this.organizationId == null) {
      this.organizationId = organizationId;
      return;
    }
    if (!sameOrganization(this.organizationId, organizationId)) throw crossTenant();
  });

  schema.pre("insertMany", function stampMany(next, docs) {
    const organizationId = activeOrganizationId();
    if (organizationId)
      for (const doc of [].concat(docs || [])) {
        if (doc.organizationId == null) doc.organizationId = organizationId;
        else if (!sameOrganization(doc.organizationId, organizationId))
          return next(crossTenant());
      }
    next();
  });

  schema.pre("bulkWrite", function scopeBulkWrite(next, ops) {
    const organizationId = activeOrganizationId();
    if (organizationId)
      for (const op of ops || []) {
        const [kind] = Object.keys(op);
        const body = op[kind];
        if (kind === "insertOne") {
          if (body.document.organizationId == null)
            body.document.organizationId = organizationId;
          else if (!sameOrganization(body.document.organizationId, organizationId))
            return next(crossTenant());
        } else {
          body.filter = { $and: [body.filter || {}, organizationFilter(organizationId)] };
          if (body.upsert && body.update)
            body.update.$setOnInsert = { ...(body.update.$setOnInsert || {}), organizationId };
        }
      }
    next();
  });
}

// $unionWith and correlated $lookup stages read other collections; they get
// the same organization filter so a pipeline cannot pull foreign records.
function scopeNestedPipelines(pipeline, scope) {
  for (const stage of pipeline) {
    if (stage.$unionWith) {
      if (typeof stage.$unionWith === "string")
        stage.$unionWith = { coll: stage.$unionWith, pipeline: [{ $match: scope }] };
      else {
        stage.$unionWith.pipeline = [{ $match: scope }, ...(stage.$unionWith.pipeline || [])];
        scopeNestedPipelines(stage.$unionWith.pipeline, scope);
      }
    }
    if (stage.$lookup?.pipeline) {
      stage.$lookup.pipeline = [{ $match: scope }, ...stage.$lookup.pipeline];
      scopeNestedPipelines(stage.$lookup.pipeline, scope);
    }
    if (stage.$facet)
      for (const sub of Object.values(stage.$facet)) scopeNestedPipelines(sub, scope);
  }
}

// Inline form for models declared as mongoose.model(name, scoped(new Schema(...))).
export const scoped = (schema) => schema.plugin(tenantScoped);
