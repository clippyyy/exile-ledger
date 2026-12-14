// Currency prices from GGG's public Currency Exchange feed: completed trades,
// summed per hour. https://www.pathofexile.com/developer/docs/reference
import { fetchJson, readJson, reason, sleep, writeJson } from "./util.ts";

const FEED = "https://web.poecdn.com/api/currency-exchange/poe2/";
export const EXALTED = "Metadata/Items/Currency/CurrencyAddModToRare";
export const DIVINE = "Metadata/Items/Currency/CurrencyModValues";
export const CHAOS = "Metadata/Items/Currency/CurrencyRerollRare";
const HOUR = 3600;
const KEEP_HOURS = 24 * 7;
const FIRST_LOAD_HOURS = 24;

// [item a, item b, traded a, traded b]
type Market = [string, string, number, number];
export type HourData = Record<string, Market[]>;

export type Core = "ex" | "chaos" | "div";
const CORE: Record<string, Core> = { [EXALTED]: "ex", [CHAOS]: "chaos", [DIVINE]: "div" };

export interface Paid {
  currency: Core;
  /** share of the traded value, 0 to 1 */
  share: number;
  /** average price in that currency, from trades paid in it */
  each: number;
}

// Per item: [exalted value, units], plus the same per payment currency as
// [exalted value, units, amount paid], and the rates of that hour.
type Tally = {
  ex: number;
  units: number;
  rates: Map<string, number>;
  by: Partial<Record<Core, [number, number, number]>>;
};

export interface ExchangePrice {
  /** Volume-weighted average, in exalted. Worked out in the currency most buyers
   *  pay with, then converted at today's rate, so a moving divine rate doesn't
   *  bend the price of something that always costs 2 divine. */
  ex: number;
  low: number;
  high: number;
  volume: number;
  /** length of the window, in hours */
  hours: number;
  thin: boolean;
  /** What buyers actually paid with, most used first. */
  paid: Paid[];
  history: (number | null)[];
}

// deno-lint-ignore no-explicit-any
export function compact(raw: any): HourData {
  const out: HourData = {};
  if (!Array.isArray(raw?.markets)) throw new Error("unexpected feed format");
  for (const m of raw.markets) {
    const [a, b] = m.market_pair ?? [];
    const va = Number(m.volume_traded?.[a]), vb = Number(m.volume_traded?.[b]);
    if (typeof m.league !== "string" || !(va > 0) || !(vb > 0)) continue;
    (out[m.league] ??= []).push([a, b, va, vb]);
  }
  return out;
}

/** Price one hour of trades in exalted. */
function priceHour(markets: Market[], lastRates: Map<string, number>) {
  const rates = new Map(lastRates).set(EXALTED, 1);
  for (const [a, b, va, vb] of markets) {
    for (const [x, y, vx, vy] of [[a, b, va, vb], [b, a, vb, va]] as Market[]) {
      if (y === EXALTED && (x === DIVINE || x === CHAOS)) rates.set(x, vy / vx);
    }
  }
  const out = new Map<string, Tally>();
  for (const [a, b, va, vb] of markets) {
    for (const [x, y, vx, vy] of [[a, b, va, vb], [b, a, vb, va]] as Market[]) {
      const rate = rates.get(y);
      if (rate === undefined || x === EXALTED) continue;
      const t = out.get(x) ?? { ex: 0, units: 0, rates, by: {} };
      // Divine and chaos are priced only against exalted, so errors cannot loop.
      // Their other trades still count towards what buyers pay with.
      if ((x !== DIVINE && x !== CHAOS) || y === EXALTED) {
        t.ex += vy * rate;
        t.units += vx;
      }
      const by = (t.by[CORE[y]] ??= [0, 0, 0]);
      by[0] += vy * rate;
      by[1] += vx;
      by[2] += vy;
      out.set(x, t);
    }
  }
  return { out, rates };
}

export function buildPrices(hours: [number, HourData][], league: string) {
  const perHour: Map<string, Tally>[] = [];
  let rates = new Map<string, number>();
  for (const [, data] of hours) {
    const r = priceHour(data[league] ?? [], rates);
    rates = r.rates;
    perHour.push(r.out);
  }
  const ids = new Set(perHour.flatMap((m) => [...m.keys()]));
  const prices = new Map<string, ExchangePrice>();
  // Enough to trust: 20 units, or a few of something worth 10 divines together.
  const bigTrade = 10 * (rates.get(DIVINE) ?? Infinity);
  const enough = (units: number, ex: number, hours: number) =>
    (units >= 20 || (units >= 3 && ex >= bigTrade)) && hours >= 2;
  // Divine and chaos first: the rest are converted at their rates.
  for (const id of [DIVINE, CHAOS, ...ids]) {
    if (prices.has(id)) continue;
    const series = perHour.map((m) => m.get(id)).map((x) => (x?.units ? x : undefined));
    // Use the freshest window that holds enough trades to mean something.
    let used: Tally[] = [], ex = 0, units = 0, hours = 0;
    for (const span of [3, 6, 24]) {
      hours = span;
      used = series.slice(-span).filter((x) => x !== undefined);
      ex = used.reduce((s, x) => s + x.ex, 0);
      units = used.reduce((s, x) => s + x.units, 0);
      if (enough(units, ex, used.length)) break;
    }
    if (!units) continue;
    const paid: Paid[] = (["ex", "chaos", "div"] as Core[]).flatMap((currency) => {
      const sum = used.reduce(
        (s, x) => (x.by[currency] ?? [0, 0, 0]).map((v, i) => s[i] + v),
        [0, 0, 0],
      );
      return sum[1] ? [{ currency, share: sum[0], each: sum[2] / sum[1] }] : [];
    }).sort((a, b) => b.share - a.share);
    const value = paid.reduce((s, p) => s + p.share, 0);
    for (const p of paid) p.share /= value;

    const main = id === DIVINE || id === CHAOS || paid[0].currency === "ex"
      ? EXALTED
      : paid[0].currency === "div"
      ? DIVINE
      : CHAOS;
    const now = prices.get(main)?.ex ?? 1;
    /** This hour's value, moved to today's rate. */
    const today = (x: Tally) => x.ex / (x.rates.get(main) ?? now) * now;
    const hourly = used.map((x) => today(x) / x.units);
    prices.set(id, {
      ex: used.reduce((s, x) => s + today(x), 0) / units,
      low: Math.min(...hourly),
      high: Math.max(...hourly),
      volume: units,
      hours,
      thin: !enough(units, ex, used.length),
      paid,
      history: series.slice(-48).map((x) => (x ? today(x) / x.units : null)),
    });
  }
  return prices;
}

export class Exchange {
  #hours = new Map<number, HourData>();
  #cache = new Map<string, Map<string, ExchangePrice>>();
  error: string | null = null;

  constructor(private dir: string, private onChange: () => void) {}

  get newest(): number | null {
    return this.#hours.size ? Math.max(...this.#hours.keys()) : null;
  }

  leagues(): string[] {
    const count = new Map<string, number>();
    const recent = [...this.#hours].sort((a, b) => b[0] - a[0]).slice(0, 6);
    for (const [, d] of recent) {
      for (const [l, m] of Object.entries(d)) count.set(l, (count.get(l) ?? 0) + m.length);
    }
    return [...count].filter(([l]) => !/\(PL\d+\)$/.test(l))
      .sort((a, b) => b[1] - a[1]).map(([l]) => l);
  }

  prices(league: string): Map<string, ExchangePrice> {
    let p = this.#cache.get(league);
    if (!p) {
      const newest = this.newest ?? 0;
      const hours: [number, HourData][] = [];
      for (let i = KEEP_HOURS - 1; i >= 0; i--) {
        const h = newest - i * HOUR;
        // Missing hours stay as gaps, so "last 3 hours" means clock time.
        if (hours.length || this.#hours.has(h)) hours.push([h, this.#hours.get(h) ?? {}]);
      }
      this.#cache.set(league, p = buildPrices(hours, league));
    }
    return p;
  }

  async loadCached() {
    for await (const f of Deno.readDir(this.dir)) {
      if (f.name.endsWith(".tmp")) { // left by a crash
        await Deno.remove(`${this.dir}/${f.name}`);
        continue;
      }
      const h = Number(f.name.match(/^hour-(\d+)\.json$/)?.[1]);
      if (!h) continue;
      if (h < Date.now() / 1000 - KEEP_HOURS * HOUR) await Deno.remove(`${this.dir}/${f.name}`);
      else {
        const d = await readJson<HourData>(`${this.dir}/${f.name}`);
        if (d && Object.values(d).every(Array.isArray)) this.#hours.set(h, d);
      }
    }
    this.#cache.clear();
  }

  /** Fetch every completed hour not held yet. Returns false if it should
   *  be tried again soon: an error, or the last hour isn't published yet. */
  async refresh(): Promise<boolean> {
    const last = Math.floor(Date.now() / 1000 / HOUR) * HOUR - HOUR;
    let late = false;
    try {
      // Newest first, so prices appear right away and history fills in after.
      for (let i = 0; i < FIRST_LOAD_HOURS; i++) {
        const h = last - i * HOUR;
        if (this.#hours.has(h)) continue;
        let raw;
        try {
          raw = await fetchJson(FEED + h);
        } catch (e) {
          if ((e as Error).message !== "HTTP 404") throw e;
          late ||= h === last; // not published yet, or never was
          await sleep(400);
          continue;
        }
        if (raw.next_change_id === h) continue; // GGG asks to wait for the next hour
        const data = compact(raw);
        this.#hours.set(h, data);
        this.#cache.clear();
        await writeJson(`${this.dir}/hour-${h}.json`, data);
        this.onChange();
        await sleep(400);
      }
      this.error = null;
    } catch (e) {
      this.error = `Couldn't load new currency prices (${
        reason(e)
      }). Trying again in a few minutes.`;
    }
    for (const h of this.#hours.keys()) {
      if (h >= last - KEEP_HOURS * HOUR) continue;
      this.#hours.delete(h);
      await Deno.remove(`${this.dir}/hour-${h}.json`).catch(() => {});
    }
    this.onChange();
    return this.error === null && !late;
  }
}
