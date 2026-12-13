import mongoose from "mongoose";

// This ID names the existing database partition. It is never an API default.
export const legacyId = new mongoose.Types.ObjectId("6572702d6c65676163790001");
export const legacyModels = new Set();
export function legacyModel(name, schema) {
  if (process.env.PLATFORM_ENABLED === "true") {
    schema.set("toJSON", {
      transform: (_doc, value) => {
        delete value.organizationId;
        return value;
      },
    });
    schema.add({
      organizationId: {
        type: mongoose.Schema.Types.ObjectId,
        immutable: true,
        required: true,
        default: () => legacyId,
        select: false,
        validate: (value) => legacyId.equals(value),
      },
    });
  }
  const model = mongoose.model(name, schema);
  legacyModels.add(model);
  return model;
}
