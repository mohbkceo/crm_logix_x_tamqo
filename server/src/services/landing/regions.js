import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Reference list of Algerian wilayas and communes: [code, name, [[id, name]]].
const REGIONS = path.resolve(import.meta.dirname, "../../../../landing-pages/nfc-plaques/config/regions-58.json");
let cache;
export const regions = () => (cache ??= existsSync(REGIONS) ? JSON.parse(readFileSync(REGIONS, "utf8")) : []);
