// T3 Code usage shares, published daily by slopalytics.com as two static files (no API). Only shares
// are published, never absolute counts. Private use, no attribution shown (owner, 2026-12-16).
// One request per file per day: a run is due only after 03:00 UTC (the site refreshes about 02:17 UTC)
// and only when no answer was seen since that moment.

const USAGE_URL = "https://slopalytics.com/data/t3-usage.json";
const BALANCE_URL = "https://slopalytics.com/data/t3-balance-history.json";
const USER_AGENT = "usage-collector/1.0";

const USAGE_SCHEMA_VERSION = 4;
const BALANCE_SCHEMA_VERSION = 3;
const USAGE_KEYS = ["sent", "models", "metrics", "prices", "completed"] as const;
const BALANCE_COLUMNS = ["day", "claudeShare", "codexShare", "antigravityShare", "estimated"] as const;
/** The usage file's unit is "per 100,000 turns that day, all harnesses". */
const TURNS_PER_UNIT = 100_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface T3ToolDay {
  day: string;
  claude: number;
  codex: number;
  antigravity: number;
  estimated: number;
}

export interface T3ModelShare {
  /** The model name as published ("Opus 5.5", "Other models"). */
  model: string;
  /** The T3 Code harness it ran under (claudeAgent, codex, antigravity, …). */
  harness: string;
  share: number;
}

export interface T3ModelDay {
  day: string;
  /** Sorted by share, descending. */
  models: T3ModelShare[];
}

/** What the `t3_usage` row keeps: every published day of tool shares and the model shares of the newest day. */
export interface T3StoredSnapshot {
  days: T3ToolDay[];
  modelsDay: string;
  models: T3ModelShare[];
}

/** An accepted answer: the stored snapshot plus the model shares of every published day (own table). */
export interface T3Snapshot extends T3StoredSnapshot {
  /** Oldest first. */
  modelDays: T3ModelDay[];
}

export type T3Parse = { ok: true; snapshot: T3Snapshot } | { ok: false; reason: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseBalance(raw: unknown): { days: T3ToolDay[] } | string {
  if (!isRecord(raw)) return "balance history is not an object";
  if (raw["schemaVersion"] !== BALANCE_SCHEMA_VERSION) {
    return `balance history schemaVersion ${String(raw["schemaVersion"])}, expected ${BALANCE_SCHEMA_VERSION}`;
  }
  const columns = raw["columns"];
  if (!Array.isArray(columns) || columns.join() !== BALANCE_COLUMNS.join()) {
    return `balance history columns changed: ${JSON.stringify(columns)}`;
  }
  const rows = raw["rows"];
  if (!Array.isArray(rows) || rows.length === 0) return "balance history has no rows";
  const days: T3ToolDay[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== BALANCE_COLUMNS.length) return "balance history row has the wrong width";
    const [day, claude, codex, antigravity, estimated] = row as unknown[];
    if (typeof day !== "string" || !DAY.test(day)) return "balance history row has no day";
    if (!isNum(claude) || !isNum(codex) || !isNum(antigravity) || !isNum(estimated)) {
      return `balance history ${day} has a non-numeric share`;
    }
    days.push({ day, claude, codex, antigravity, estimated });
  }
  return { days };
}

function parseUsage(
  raw: unknown,
): { modelsDay: string; models: T3ModelShare[]; modelDays: T3ModelDay[] } | string {
  if (!isRecord(raw)) return "usage file is not an object";
  if (raw["schemaVersion"] !== USAGE_SCHEMA_VERSION) {
    return `usage schemaVersion ${String(raw["schemaVersion"])}, expected ${USAGE_SCHEMA_VERSION}`;
  }
  const missing = USAGE_KEYS.filter((k) => raw[k] === undefined || raw[k] === null);
  if (missing.length > 0) return `usage file lacks ${missing.join(", ")}`;
  const rows = raw["models"];
  if (!Array.isArray(rows) || rows.length === 0) return "usage file has no model rows";

  const parsed: { day: string; harness: string; model: string; turns: number }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) return "usage model row is not an object";
    const { day, harness, model, turns } = row;
    if (typeof day !== "string" || !DAY.test(day)) return "usage model row has no day";
    if (typeof harness !== "string" || typeof model !== "string" || !isNum(turns) || turns < 0) {
      return `usage model row of ${day} is malformed`;
    }
    const key = `${day}\u0000${harness}\u0000${model}`;
    if (seen.has(key)) return `usage model row of ${day} repeats ${harness} / ${model}`;
    seen.add(key);
    parsed.push({ day, harness, model, turns });
  }
  const byDay = new Map<string, T3ModelShare[]>();
  for (const r of parsed) {
    const shares = byDay.get(r.day) ?? [];
    shares.push({ model: r.model, harness: r.harness, share: r.turns / TURNS_PER_UNIT });
    byDay.set(r.day, shares);
  }
  const modelDays = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, models]) => ({ day, models: models.sort((a, b) => b.share - a.share) }));
  const newest = modelDays[modelDays.length - 1];
  if (!newest) return "usage file has no model rows";
  return { modelsDay: newest.day, models: newest.models, modelDays };
}

/** Parses both files; any change of version, key or row shape is a rejection with its reason. */
export function parseT3Usage(usageJson: unknown, balanceJson: unknown): T3Parse {
  const usage = parseUsage(usageJson);
  if (typeof usage === "string") return { ok: false, reason: usage };
  const balance = parseBalance(balanceJson);
  if (typeof balance === "string") return { ok: false, reason: balance };
  return { ok: true, snapshot: { days: balance.days, ...usage } };
}

/** Due after 03:00 UTC of a day when no answer was seen since that moment. */
export function isT3Due(now: Date, checkedAt: string | null): boolean {
  const gate = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3);
  if (now.getTime() < gate) return false;
  return checkedAt === null || Date.parse(checkedAt) < gate;
}

export interface T3Store {
  /** `checked_at` of the stored row, null when nothing is stored yet. */
  readCheckedAt: () => Promise<string | null>;
  /** An accepted answer: replaces the snapshot and each listed day's model shares whole. */
  saveSnapshot: (snapshot: T3Snapshot, at: string) => Promise<void>;
  /** A rejected answer: the last good snapshot stays, only the attempt is recorded. */
  markChecked: (at: string) => Promise<void>;
}

export interface T3Deps {
  store: T3Store;
  now?: () => Date;
}

export interface T3Result {
  status: "stored" | "skipped" | "rejected";
  message: string;
}

async function fetchJson(url: string): Promise<unknown> {
  const resp = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} on ${url}`);
  return resp.json();
}

/**
 * The daily run. A transport failure throws (nothing recorded, the next run retries); a rejected
 * answer is logged, recorded as an attempt and leaves the last good snapshot in place.
 */
export async function collectT3Usage({ store, now = () => new Date() }: T3Deps): Promise<T3Result> {
  const at = now();
  if (!isT3Due(at, await store.readCheckedAt())) {
    return { status: "skipped", message: "not due (once a day, after 03:00 UTC)" };
  }
  const [usageJson, balanceJson] = await Promise.all([fetchJson(USAGE_URL), fetchJson(BALANCE_URL)]);
  const parsed = parseT3Usage(usageJson, balanceJson);
  if (!parsed.ok) {
    console.warn(`[t3usage] answer rejected, last good snapshot kept: ${parsed.reason}`);
    await store.markChecked(at.toISOString());
    return { status: "rejected", message: parsed.reason };
  }
  await store.saveSnapshot(parsed.snapshot, at.toISOString());
  const { days, models, modelsDay } = parsed.snapshot;
  return { status: "stored", message: `${days.length} days, ${models.length} models on ${modelsDay}` };
}
