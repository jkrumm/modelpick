import { createFileRoute } from "@tanstack/react-router";
import { db } from "~/db/index";
import { models } from "~/db/schema";
import { createIdResolver } from "~/server/collectors/normalize";
import { loadT3Usage } from "~/server/usage/t3";

// T3 Code usage shares from the stored snapshot (collected daily by the refresh, never fetched here).
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export const Route = createFileRoute("/api/usage/t3")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const catalog = await db.select({ id: models.id }).from(models);
          const body = await loadT3Usage(createIdResolver(catalog.map((m) => m.id)));
          return body ? json(body) : json({ error: "no snapshot yet (bun run t3usage)" }, 503);
        } catch (err) {
          return json({ error: String(err) }, 500);
        }
      },
    },
  },
});
