import mongoose from "mongoose";
import { BUSINESSES } from "../../../shared/permissions.js";

const { Schema } = mongoose;
const schema = new Schema(
  {
    _id: { type: String, enum: BUSINESSES },
    profiles: [{ name: String, accountId: String, pixelId: String }],
    pages: [
      {
        name: String,
        url: String,
        profileId: Schema.Types.ObjectId,
        enabled: Boolean,
        events: [String],
      },
    ],
    credential: { type: String, select: false },
    hasCredential: { type: Boolean, default: false },
  },
  { optimisticConcurrency: true },
);
schema.index({ "pages._id": 1 });
export const MetaWorkspace = mongoose.model("MetaWorkspace", schema);
