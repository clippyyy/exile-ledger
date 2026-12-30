// The shopping list: items worth buying, with what they're listed for on the trade site right now.
// The list is picks.json in the data folder. A check runs only when you open the page or press its
// button, never on a timer, and shares its rate limits with the price checks in sell.ts.
import { type Market, searchLink } from "./trade2.ts";

const COOLDOWN = 60_000;
const SHOWN = 10;

export interface Pick {
  id: string;
  name: string;
  why: string;
  /** Lines the item must have, as the game words them; # stands for any number. */
  must: string[];
  searches: { label: string; query: Record<string, unknown> }[];
  done: boolean;
}
export interface Offer {
  amount: number;
  currency: string;
  icon: string;
  corrupted: boolean;
  lines: { text: string; must: boolean }[];
  /** a search for exactly this one */
  link: string;
}
export interface Found {
  label: string;
  total: number;
  link: string;
  offers: Offer[];
}
export interface Checked {
  at: number;
  found: Found[];
  error: string | null;
}

// deno-lint-ignore no-explicit-any
const text = (v: any, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
/** "[Attributes|Attribute]" reads "Attribute", "[Evasion]" reads "Evasion". */
export const clean = (s: string) => s.replace(/\[(?:[^\]|]*\|)?([^\]|]*)\]/g, "$1").trim();
/** Whether a listing's line is the wanted one, word for word. */
export function sameLine(line: string, want: string): boolean {
  const re = want.trim().split("#").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\d.]+");
  return new RegExp(`^${re}$`, "i").test(line);
}

/** Only well-formed picks; one without a must-have line or a search is left out. */
export function readPicks(raw: unknown): Pick[] {
  if (!Array.isArray(raw)) return [];
  const out: Pick[] = [];
  for (const p of raw.slice(0, 30)) {
    const id = text(p?.id, 60), name = text(p?.name, 80);
    const must = (Array.isArray(p?.must) ? p.must : []).map((m: unknown) => text(m, 200)).filter(Boolean).slice(0, 8);
    const searches = (Array.isArray(p?.searches) ? p.searches : []).slice(0, 2)
      // deno-lint-ignore no-explicit-any
      .filter((s: any) => s?.query && typeof s.query === "object" && !Array.isArray(s.query))
      // deno-lint-ignore no-explicit-any
      .map((s: any) => ({ label: text(s.label, 40) || "Listings", query: s.query }));
    if (!/^[\w-]+$/.test(id) || !name || !must.length || !searches.length || out.some((o) => o.id === id)) continue;
    out.push({ id, name, why: text(p.why, 300), must, searches, done: p.done === true });
  }
  return out;
}

const withSort = (query: Record<string, unknown>) => ({ query, sort: { price: "asc" } });

/** One listing, or null if it has no price or lacks a must-have line. The seller is never read. */
// deno-lint-ignore no-explicit-any
export function readOffer(raw: any, must: string[], league: string): Offer | null {
  const price = raw?.listing?.price, item = raw?.item, amount = Number(price?.amount);
  if (!(amount > 0) || !/^[\w-]{1,40}$/.test(price?.currency ?? "") || !item) return null;
  const lines: Offer["lines"] = [], filters: unknown[] = [];
  for (const kind of ["implicitMods", "explicitMods", "fracturedMods", "desecratedMods", "craftedMods"]) {
    for (const m of Array.isArray(item[kind]) ? item[kind] : []) {
      for (const part of String(m?.description ?? m).split("\n")) {
        const line = clean(part).slice(0, 200);
        if (line) lines.push({ text: line, must: must.some((w) => sameLine(line, w)) });
      }
      const id = String(m?.hash ?? "").replace(/^stat\./, "");
      if (!/^[a-z]+\.stat_[\d|]+$/.test(id)) continue;
      const nums = clean(String(m.description)).match(/\d+(?:\.\d+)?/g) ?? [];
      // A line with two numbers, or a "reduced" one, is searched without its size.
      const exact = nums.length === 1 && !/reduced|less/.test(m.description);
      filters.push(exact ? { id, value: { min: +nums[0], max: +nums[0] } } : { id });
    }
  }
  if (!must.every((w) => lines.some((l) => sameLine(l.text, w)))) return null;
  const query: Record<string, unknown> = { status: { option: "securable" }, type: item.baseType, stats: [{ type: "and", filters }] };
  if (item.name) query.name = item.name;
  const icon = String(item.icon ?? "");
  return {
    amount,
    currency: price.currency,
    icon: icon.startsWith("https://web.poecdn.com/") ? icon : "",
    corrupted: item.corrupted === true,
    lines,
    link: searchLink(league, withSort(query)),
  };
}

export class Shop {
  #last: Record<string, Checked> = {};
  #busy = new Map<string, Promise<void>>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private file: string, private cacheFile: string, private market: Market & { league(want: string | null): Promise<string | null> }) {}

  async load() {
    try {
      this.#last = JSON.parse(await Deno.readTextFile(this.cacheFile)) ?? {};
    } catch { /* nothing checked yet */ }
  }
  /** Read each time, so a pick added to the file shows up on the next visit. */
  async picks(): Promise<Pick[]> {
    try {
      return readPicks(JSON.parse(await Deno.readTextFile(this.file)));
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return [];
      throw new Error("The shopping list file can't be read");
    }
  }

  async view(toEx: (currency: string) => number | null) {
    const picks = await this.picks();
    return {
      now: Date.now(),
      picks: picks.map((p) => {
        const last = this.#last[p.id];
        return {
          id: p.id,
          name: p.name,
          why: p.why,
          done: p.done,
          at: last?.at ?? null,
          error: last?.error ?? null,
          found: (last?.found ?? []).map((f) => ({
            ...f,
            offers: f.offers.map((o) => {
              const rate = toEx(o.currency);
              return { ...o, ex: rate === null ? null : o.amount * rate };
            }),
          })),
        };
      }),
    };
  }

  /** Look a pick up again, unless that just happened. False if there's no such pick. */
  async check(id: string, league: string | null, now = Date.now()): Promise<boolean> {
    const pick = (await this.picks()).find((p) => p.id === id);
    if (!pick) return false;
    const running = this.#busy.get(id);
    if (running) return await running, true;
    if (now - (this.#last[id]?.at ?? 0) < COOLDOWN) return true;
    const run = this.#queue.then(() => this.#run(pick, league, now));
    this.#queue = run.catch(() => {});
    this.#busy.set(id, run);
    try {
      await run;
    } finally {
      this.#busy.delete(id);
    }
    return true;
  }

  async #run(pick: Pick, want: string | null, now: number) {
    try {
      const league = await this.market.league(want);
      if (!league) throw new Error("no league");
      const found: Found[] = [];
      for (const s of pick.searches) {
        const body = withSort(s.query), r = await this.market.search(league, body);
        const raw = await this.market.fetch(r.result.slice(0, SHOWN), r.id);
        const offers = raw.map((x) => readOffer(x, pick.must, league)).filter((o): o is Offer => o !== null);
        found.push({ label: s.label, total: r.total, link: searchLink(league, body), offers });
      }
      this.#last[pick.id] = { at: now, found, error: null };
    } catch (e) {
      // Keep the old prices, with their age, and say why there are no new ones.
      const old = this.#last[pick.id];
      this.#last[pick.id] = { at: old?.at ?? 0, found: old?.found ?? [], error: `Couldn't check prices: ${(e as Error).message}` };
    }
    await Deno.writeTextFile(this.cacheFile, JSON.stringify(this.#last), { mode: 0o600 });
  }

  async setDone(id: string, done: boolean): Promise<boolean> {
    if (!(await this.picks()).some((p) => p.id === id)) return false;
    const raw = JSON.parse(await Deno.readTextFile(this.file));
    for (const p of raw) if (p?.id === id) p.done = done;
    await Deno.writeTextFile(this.file, JSON.stringify(raw, null, 2) + "\n");
    return true;
  }
}
