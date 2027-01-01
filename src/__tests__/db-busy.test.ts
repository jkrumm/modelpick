import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "../db/index.js";

const dir = mkdtempSync(join(tmpdir(), "modelpick-busy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The lock is held by a second process: libsql waits synchronously, so nothing in this one
// could release it.
const HOLD_READ_LOCK = `
const { Database } = require("bun:sqlite");
const db = new Database(process.argv[1]);
db.run("begin");
db.query("select * from t").all();
console.log("locked");
setTimeout(() => db.run("commit"), 500);
`;

test("a write waits for a reader in another process instead of failing", async () => {
  const path = join(dir, "busy.db");
  const client = openSqlite(`file:${path}`);
  await client.execute("create table t (x integer)");

  const reader = Bun.spawn([process.execPath, "-e", HOLD_READ_LOCK, path], { stdout: "pipe" });
  await reader.stdout.getReader().read();

  await client.execute("insert into t values (1)");
  expect((await client.execute("select count(*) as n from t")).rows[0]?.["n"]).toBe(1);

  await reader.exited;
  client.close();
});
