export const VERSION = "0.4.0";
// GGG's required form: "OAuth {clientId}/{version} (contact: {contact})". There's no registered
// client id (GGG isn't taking applications), so the app's name stands in, as in GGG's own example.
// https://www.pathofexile.com/developer/docs
export const USER_AGENT =
  `OAuth exile-ledger/${VERSION} (contact: https://github.com/clippyyy/exile-ledger/issues)`;
const MAX_BODY = 20 * 1024 * 1024;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const pausedUntil = new Map<string, number>();

/** Seconds to hold off, from GGG's X-Rate-Limit-* headers: a window already full, or a restriction
 *  in force. `X-Rate-Limit-<rule>` is "max:period:restriction,..." and its `-State` header
 *  "hits:period:restricted,...", for each rule named in `X-Rate-Limit-Rules`.
 *  https://www.pathofexile.com/developer/docs (rate limits) */
export function rateLimitWait(headers: Headers): number {
  let wait = 0;
  const rules = (headers.get("x-rate-limit-rules") ?? "").split(",").map((r) => r.trim());
  for (const rule of rules.filter(Boolean)) {
    const limits = (headers.get(`x-rate-limit-${rule}`) ?? "").split(",");
    const states = (headers.get(`x-rate-limit-${rule}-state`) ?? "").split(",");
    for (let i = 0; i < Math.min(limits.length, states.length); i++) {
      const [max, period] = limits[i].split(":").map(Number);
      const [hits, , restricted] = states[i].split(":").map(Number);
      if (restricted > 0) wait = Math.max(wait, restricted);
      else if (max > 0 && hits >= max && period > 0) wait = Math.max(wait, period);
    }
  }
  return Math.min(wait, 86400);
}

async function request(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const host = new URL(url).host;
  const wait = (pausedUntil.get(host) ?? 0) - Date.now();
  if (wait > 0) throw new Error(`paused for ${Math.ceil(wait / 1000)}s after a rate limit`);
  const r = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  // Stop before a limit is passed, not only after a refusal (GGG's feed sends these headers only
  // if it rate-limits; today's CDN answers carry none, so this is a safeguard).
  const hold = rateLimitWait(r.headers);
  if (hold > 0) {
    pausedUntil.set(host, Math.max(pausedUntil.get(host) ?? 0, Date.now() + hold * 1000));
  }
  if (r.status === 429 || r.status === 403 || r.status >= 500) {
    await r.body?.cancel();
    const s = Number(r.headers.get("retry-after"));
    const until = Date.now() + Math.min(Math.max(s || 300, 60), 86400) * 1000;
    pausedUntil.set(host, Math.max(pausedUntil.get(host) ?? 0, until)); // never cut a longer pause short
    throw new Error(`HTTP ${r.status}, backing off`);
  }
  if (!r.ok && r.status !== 304) {
    await r.body?.cancel();
    throw new Error(`HTTP ${r.status}`);
  }
  return r;
}

/** A short reason fit for the page; parser and socket errors are noise there. */
export function reason(e: unknown): string {
  const m = (e as Error).message;
  return /^(HTTP|paused|unexpected|response)/.test(m) ? m : "no usable answer";
}

async function body(r: Response): Promise<string> {
  let size = 0;
  const limit = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      size += chunk.byteLength;
      if (size > MAX_BODY) c.error(new Error("response too large"));
      else c.enqueue(chunk);
    },
  });
  return await new Response(r.body?.pipeThrough(limit)).text();
}

// deno-lint-ignore no-explicit-any
export async function fetchJson(url: string): Promise<any> {
  return JSON.parse(await body(await request(url)));
}

/** Like fetchJson, but keeps a copy on disk and revalidates it with its ETag.
 *  `parse` throws on a bad answer, so only good ones are kept. */
export async function fetchCached<T>(
  url: string,
  dir: string,
  ttl: number,
  // deno-lint-ignore no-explicit-any
  parse: (raw: any) => T,
): Promise<T> {
  const hash = await sha256(url);
  const file = `${dir}/cache-${hash.slice(0, 24)}.json`;
  const old = await readJson<{ at: number; etag: string | null; text: string }>(file);
  if (old && Date.now() - old.at < ttl) return parse(JSON.parse(old.text));
  const r = await request(url, old?.etag ? { "if-none-match": old.etag } : {});
  const text = r.status === 304 && old ? old.text : await body(r);
  const data = parse(JSON.parse(text));
  await writeJson(file, { at: Date.now(), etag: r.headers.get("etag") ?? old?.etag ?? null, text });
  return data;
}

/** The copy fetchCached kept, however old, for when the site can't be reached. */
export async function lastGood<T>(url: string, dir: string, parse: (raw: unknown) => T): Promise<{ at: number; data: T } | null> {
  const old = await readJson<{ at: number; text: string }>(`${dir}/cache-${(await sha256(url)).slice(0, 24)}.json`);
  try {
    return old && Date.now() - old.at < 48 * 3600_000 ? { at: old.at, data: parse(JSON.parse(old.text)) } : null;
  } catch {
    return null;
  }
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch {
    return null;
  }
}

/** Like readJson, for your own data: a damaged file is set aside, not lost. */
export async function readSaved<T>(path: string, ok: (data: T) => boolean): Promise<T | null> {
  const text = await Deno.readTextFile(path).catch(() => null);
  if (text === null) return null;
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && ok(data)) return data;
  } catch { /* damaged */ }
  console.error(`Couldn't read ${path}, so it was kept as ${path}.damaged`);
  await Deno.rename(path, `${path}.damaged`).catch(() => {});
  return null;
}

/** Write to a temporary file, then rename, so a crash never leaves half a file. */
export async function writeJson(path: string, data: unknown) {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await Deno.rename(tmp, path);
}
