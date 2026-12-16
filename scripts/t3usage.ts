import { collectT3Usage } from "../src/server/collectors/t3usage.js";
import { createT3Store } from "../src/server/usage/t3.js";
import { client } from "../src/db/index.js";

// Standalone run of the refresh's T3 step (also the first fill after a deploy): `bun run t3usage`.
const result = await collectT3Usage({ store: createT3Store() });
console.log(`[t3usage] ${result.status}: ${result.message}`);
await client.end();
process.exit(result.status === "rejected" ? 1 : 0);
