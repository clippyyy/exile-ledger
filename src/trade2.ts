// The official trade site's search, used only when you copy an item (never on a timer), to see what
// items like yours are listed for. It isn't a documented API: Exiled Exchange 2, Sidekick and Path
// of Building use it the same way, one search and a fetch or two per key press, and GGG tolerates
// that. Nothing about you is sent: no login, no cookie, only the search and the app's User-Agent.
import { fetchCached, fetchJson, Pacer, pausedFor, sleep } from "./util.ts";

const SITE = "https://www.pathofexile.com";
// The limits seen on 2026-12-21 for a client with no login, per IP. Each answer brings the real ones.
const SEARCH_LIMITS = "5:10:60,15:60:300,30:300:1800,600:21600:3600";
const FETCH_LIMITS = "12:4:10,16:12:300,50:300:300,1000:21600:1800";
/** Wait this long at most for a window to free up; past that, say so instead. */
const MAX_WAIT = 12_000;

export interface SearchAnswer {
  id: string;
  total: number;
  complexity?: number;
  result: string[];
}

/** What a price check needs from the trade site, so tests can stand in for it. */
export interface Market {
  /** searches (holding `keep` back) and fetches that could go now without filling a limit window */
  room(keep?: number): { searches: number; fetches: number; wait: number };
  search(league: string, body: unknown): Promise<SearchAnswer>;
  // deno-lint-ignore no-explicit-any
  fetch(ids: string[], query: string): Promise<any[]>;
}

export const searchLink = (league: string, body: unknown) =>
  `${SITE}/trade2/search/poe2/${encodeURIComponent(league)}?q=${encodeURIComponent(JSON.stringify(body))}`;

export class Trade implements Market {
  searches = new Pacer(SEARCH_LIMITS);
  fetches = new Pacer(FETCH_LIMITS);
  #leagues: { at: number; list: string[] } | null = null;

  constructor(private dir: string) {}

  room(keep = 0) {
    const paused = Math.max(pausedFor("trade-search"), pausedFor("trade-fetch"));
    return {
      searches: paused ? 0 : this.searches.room(keep),
      fetches: paused ? 0 : this.fetches.room(),
      wait: Math.max(paused, Math.ceil(Math.max(this.searches.waitMs(), this.fetches.waitMs()) / 1000)),
    };
  }

  /** Trade league names, which can differ from the exchange feed's. */
  async leagues(): Promise<string[]> {
    if (this.#leagues && Date.now() - this.#leagues.at < 3600_000) return this.#leagues.list;
    const list = await fetchCached(`${SITE}/api/trade2/data/leagues`, this.dir, 6 * 3600_000, (raw) => {
      const l = raw?.result;
      if (!Array.isArray(l)) throw new Error("unexpected leagues format");
      return l.filter((x) => typeof x?.id === "string" && (x.realm ?? "poe2") === "poe2").map((x) => x.id as string);
    });
    this.#leagues = { at: Date.now(), list };
    return list;
  }

  /** The trade league for the exchange league picked on the page, else the main softcore league. */
  async league(want: string | null): Promise<string | null> {
    const all = await this.leagues();
    if (want && all.includes(want)) return want;
    return all.find((l) => !/^(HC |Hardcore|Standard|SSF)/.test(l)) ?? all[0] ?? null;
  }

  async #paced(p: Pacer) {
    const wait = p.waitMs();
    if (wait > MAX_WAIT) throw new Error(`paused for ${Math.ceil(wait / 1000)}s to stay under the trade site's limit`);
    if (wait > 0) await sleep(wait + 250);
  }

  async search(league: string, body: unknown): Promise<SearchAnswer> {
    await this.#paced(this.searches);
    const r = await fetchJson(`${SITE}/api/trade2/search/poe2/${encodeURIComponent(league)}`, {
      method: "POST",
      body: JSON.stringify(body),
      bucket: "trade-search",
      pacer: this.searches,
    });
    if (typeof r?.id !== "string" || !Array.isArray(r.result)) throw new Error("unexpected search answer");
    return {
      id: r.id,
      total: Number(r.total) || 0,
      complexity: r.complexity,
      result: r.result.filter((x: unknown) => typeof x === "string" && /^[0-9a-f]{16,128}$/.test(x)),
    };
  }

  // deno-lint-ignore no-explicit-any
  async fetch(ids: string[], query: string): Promise<any[]> {
    if (!ids.length) return [];
    if (!/^[\w-]{1,512}$/.test(query)) throw new Error("unexpected search id");
    await this.#paced(this.fetches);
    const r = await fetchJson(`${SITE}/api/trade2/fetch/${ids.slice(0, 10).join(",")}?query=${query}&realm=poe2`, {
      bucket: "trade-fetch",
      pacer: this.fetches,
    });
    return Array.isArray(r?.result) ? r.result.filter((x: unknown) => x && typeof x === "object") : [];
  }
}
