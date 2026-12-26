import { seedDecisionModels, seedModels, seedReplicateModels } from "../src/db/seed.js";
import { client } from "../src/db/index.js";

await seedModels();
await seedReplicateModels();
await seedDecisionModels();
console.log("Seed complete.");
await client.end();
