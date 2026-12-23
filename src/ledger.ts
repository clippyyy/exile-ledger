// The running list, and the prices attached to it.
import { CHAOS, type Core, DIVINE, EXALTED, Exchange, type ExchangePrice } from "./exchange.ts";
import { jumped, type UniqueLine, Uniques } from "./uniques.ts";
import type { Item } from "./items.ts";
import { type Build, matchBuild } from "./build.ts";
import { readSaved, sha256, writeJson } from "./util.ts";

export interface Entry {
  id: string;
  item: Item;
  qty: number;
  /** the user typed the quantity, so copying the item again keeps it */
  typed?: true;
  at: number;
}
interface Saved {
  league: string | null;
  highlight: number;
  currency: Show;
  build: Build | null;
  /** index into build.stages; null means all of them */
  stage: number | null;
  entries: Entry[];
}

/** "sold" shows each price in the currency the item mostly sells for. */
type Show = "sold" | Core;
const MAX_ENTRIES = 500;
/** The trade site's currency ids, besides exalted, divine and chaos. */
const TRADE_CURRENCY: Record<string, string> = {
  regal: "Regal Orb", alch: "Orb of Alchemy", vaal: "Vaal Orb", annul: "Orb of Annulment",
  aug: "Orb of Augmentation", transmute: "Orb of Transmutation", chance: "Orb of Chance", mirror: "Mirror of Kalandra",
};

export class Ledger {
  #state: Saved = {
    league: null,
    highlight: 10,
    currency: "sold",
    build: null,
    stage: null,
    entries: [],
  };
  #byName = new Map<string, string[]>();
  #saving: Promise<void> = Promise.resolve();

  constructor(
    private file: string,
    private items: Record<string, [string, string]>,
    private exchange: Exchange,
    private uniques: Uniques,
  ) {
    for (const [id, [name]] of Object.entries(items)) {
      const list = this.#byName.get(name) ?? [];
      list.push(id);
      this.#byName.set(name, list);
    }
  }

  async load() {
    const s = await readSaved<Saved>(this.file, (s) => Array.isArray(s.entries));
    if (!s) return;
    s.entries = s.entries.filter((e) => e?.id && Array.isArray(e.item?.mods));
    this.#state = { ...this.#state, ...s };
    const stages: unknown = s.build?.stages;
    if (
      !Array.isArray(stages) || !stages.every((x) => Array.isArray(x?.slots) && x.gems && x.uniques)
    ) {
      this.#state.build = this.#state.stage = null;
    }
  }

  #save() {
    const snapshot = structuredClone(this.#state);
    this.#saving = this.#saving.then(() => writeJson(this.file, snapshot)).catch((e) =>
      console.error("Could not save the list:", e.message)
    );
  }

  get league(): string | null {
    const all = this.exchange.leagues();
    const want = this.#state.league;
    if (want) return want;
    // Default to the busiest softcore challenge league.
    const temp = all.filter((l) => !/^(HC |Standard$|Hardcore$|Early Access$)/.test(l));
    return temp[0] ?? all[0] ?? null;
  }

  /** Adds it, or moves it to the top if it's there already. Returns its id. */
  async add(item: Item): Promise<string> {
    // Pressing the key again on the same thing updates it, never double counts.
    const stackable = this.#tradable(item);
    const id = (await sha256(
      stackable
        ? `s|${item.name}`
        : JSON.stringify([item.itemClass, item.name, item.base, item.itemLevel, item.mods]),
    )).slice(0, 16);
    const e = this.#state.entries;
    const i = e.findIndex((x) => x.id === id);
    const old = i >= 0 ? e.splice(i, 1)[0] : null;
    const kept = old?.typed ? { qty: old.qty, typed: old.typed } : { qty: item.stack };
    e.unshift({ id, item, ...kept, at: Date.now() });
    e.length = Math.min(e.length, MAX_ENTRIES);
    this.#save();
    return id;
  }

  setQty(id: string, qty: number): boolean {
    const e = this.#state.entries.find((x) => x.id === id);
    if (!e || !Number.isInteger(qty) || qty < 1 || qty > 1_000_000) return false;
    e.qty = qty;
    e.typed = true;
    this.#save();
    return true;
  }
  remove(id: string) {
    this.#state.entries = this.#state.entries.filter((x) => x.id !== id);
    this.#save();
  }
  clear() {
    this.#state.entries = [];
    this.#save();
  }
  setLeague(l: string): boolean {
    if (!this.exchange.leagues().includes(l)) return false;
    this.#state.league = l;
    this.#save();
    return true;
  }
  setHighlight(n: number): boolean {
    if (!Number.isFinite(n) || n < 0 || n > 1e9) return false;
    this.#state.highlight = n;
    this.#save();
    return true;
  }

  setCurrency(c: string): boolean {
    if (!["sold", "ex", "chaos", "div"].includes(c)) return false;
    this.#state.currency = c as Show;
    this.#save();
    return true;
  }

  setBuild(b: Build | null) {
    this.#state.build = b;
    this.#state.stage = null;
    this.#save();
  }
  setStage(n: unknown): boolean {
    const count = this.#state.build?.stages.length ?? 0;
    if (n !== null && !(Number.isInteger(n) && (n as number) >= 0 && (n as number) < count)) {
      return false;
    }
    this.#state.stage = n as number | null;
    this.#save();
    return true;
  }

  get build() {
    return this.#state.build;
  }
  get stage() {
    return this.#state.stage;
  }
  item(id: string): Item | null {
    return this.#state.entries.find((e) => e.id === id)?.item ?? null;
  }

  /** Today's price of these currencies, in exalted. */
  costs(names: string[]): Record<string, number> {
    const prices = this.league ? this.exchange.prices(this.league) : new Map<string, ExchangePrice>();
    return Object.fromEntries(names.flatMap((n) => {
      const ids = this.#byName.get(n) ?? [];
      const ex = ids.includes(EXALTED) ? 1 : ids.map((i) => prices.get(i)?.ex).find((x) => x);
      return ex ? [[n, Math.round(ex * 100) / 100]] : [];
    }));
  }

  /** Today's divine and chaos rates in exalted, and a price in exalted for a trade site currency id. */
  rates(): { div: number | null; toEx: (currency: string) => number | null } {
    const prices = this.league ? this.exchange.prices(this.league) : new Map<string, ExchangePrice>();
    const div = prices.get(DIVINE)?.ex ?? null, chaos = prices.get(CHAOS)?.ex ?? null;
    const named = this.costs(Object.values(TRADE_CURRENCY));
    return {
      div,
      toEx: (c) => c === "exalted" ? 1 : c === "divine" ? div : c === "chaos" ? chaos : named[TRADE_CURRENCY[c] ?? ""] ?? null,
    };
  }

  async ensureUniques() {
    if (this.league) await this.uniques.ensureAll(this.league);
  }
  /** What the loot filter should mark as selling for at least this many exalted. */
  valuable(min: number): { sell: string[]; jackpot: string[]; uniques: string[] } {
    const league = this.league, out = { sell: [] as string[], jackpot: [] as string[], uniques: [] as string[] };
    if (!league) return out;
    const prices = this.exchange.prices(league), div = prices.get(DIVINE)?.ex ?? Infinity;
    const add = (id: string, ex: number) => {
      const name = this.items[id]?.[0];
      if (name && ex >= min) (ex >= div ? out.jackpot : out.sell).push(name);
    };
    add(EXALTED, 1);
    // One odd hour can lift the average, so the middle hour has to agree.
    const middle = (p: ExchangePrice) => {
      const h = p.history.slice(-p.hours).filter((x) => x !== null).sort((a, b) => a - b);
      return h[(h.length - 1) >> 1] ?? p.ex;
    };
    for (const [id, p] of prices) if (!p.thin) add(id, Math.min(p.ex, middle(p)));
    // Dropped uniques don't say which one they are, and almost every base has one
    // worth an exalted, so only point out bases that could be worth a divine.
    for (const l of this.uniques.all(league)) {
      const rate = l.unit === "exalted" ? 1 : l.unit === "divine" ? div : prices.get(CHAOS)?.ex ?? 0;
      if (l.listings >= 5 && !l.corrupted && l.value * rate >= Math.max(min, div)) out.uniques.push(l.base);
    }
    return out;
  }

  #tradable(item: Item): boolean {
    return !["Magic", "Rare", "Unique"].includes(item.rarity) && this.#byName.has(item.name);
  }

  /** Make sure unique prices for this item are loaded. True if anything changed. */
  async ensure(item: Item): Promise<boolean> {
    const league = this.league;
    if (!league || item.rarity !== "Unique") return false;
    return await this.uniques.ensure(league, item.category);
  }

  #price(item: Item, league: string, prices: Map<string, ExchangePrice>) {
    if (this.#tradable(item)) {
      const ids = this.#byName.get(item.name)!;
      const icon = ids.map((i) => this.items[i][1]).find(Boolean) ?? "";
      if (ids.includes(EXALTED)) {
        return {
          kind: "exchange",
          ex: 1,
          low: 1,
          high: 1,
          thin: false,
          icon,
          paid: [],
          history: [],
        };
      }
      const hit = ids.map((i) => prices.get(i)).filter((p) => p !== undefined)
        .sort((a, b) => b.volume - a.volume)[0];
      return hit ? { kind: "exchange", icon, ...hit } : item.category // cut gems trade between players, not on the exchange
        ? { kind: "trade", icon }
        : { kind: "none", icon, note: "No trades in this league yet" };
    }
    if (item.rarity === "Unique") {
      const got = this.uniques.peek(league, item.category);
      if (!this.uniques.typeOf(item.category)) return { kind: "trade", icon: "" };
      if (!got) return { kind: "loading", icon: "" };
      let lines: UniqueLine[] = got.lines.filter((l) =>
        item.identified ? l.name === item.name : l.base === item.base
      );
      const same = lines.filter((l) => l.corrupted === item.corrupted);
      if (same.length) lines = same;
      const toEx = (l: UniqueLine) =>
        l.value *
        (l.unit === "exalted"
          ? 1
          : prices.get(l.unit === "divine" ? DIVINE : l.unit === "chaos" ? CHAOS : "")?.ex ?? NaN);
      const vals = lines.map(toEx).filter(Number.isFinite).sort((a, b) => a - b);
      if (!vals.length) {
        return { kind: "none", icon: "", note: got.error ?? "Not listed on poe.ninja yet" };
      }
      const listings = lines.reduce((s, l) => s + l.listings, 0);
      const weight = lines.reduce((s, l) => s + Math.max(l.listings, 1), 0);
      const ex = lines.reduce((s, l) => s + toEx(l) * Math.max(l.listings, 1), 0) / weight;
      return {
        kind: "listing",
        // Several uniques can share a base, so an unidentified one only has a range.
        ex: item.identified ? ex : null,
        low: vals[0],
        high: vals[vals.length - 1],
        volume: listings,
        thin: listings < 5,
        // A jump since the week's usual price, for the one line this item can be.
        ...(item.identified && lines.length === 1 && jumped(lines[0].value, lines[0].usual)
          ? { usual: ex * lines[0].usual! / lines[0].value }
          : {}),
        // Still showing the last good answer: say how old it is.
        ...(got.error ? { staleSince: got.good } : {}),
        icon: lines[0].icon,
        history: [],
        ...(item.identified ? {} : { maybe: [...new Set(lines.map((l) => l.name))].slice(0, 6) }),
      };
    }
    if (item.category) return { kind: "trade", icon: "" };
    return { kind: "none", icon: "", note: "No price source for this item" };
  }

  /** This item's price as the page shows it, once its prices are loaded. */
  priceOf(item: Item) {
    const league = this.league;
    return league ? this.#price(item, league, this.exchange.prices(league)) : null;
  }

  view() {
    const league = this.league;
    const prices = league ? this.exchange.prices(league) : new Map<string, ExchangePrice>();
    const b = this.#state.build;
    return {
      build: b && {
        title: b.title,
        author: b.author,
        link: b.link,
        exile: b.exile,
        stages: b.stages.map((s) => s.name),
        stage: this.#state.stage,
        unread: b.stages.reduce((n, s) => n + s.unread, 0),
      },
      league,
      leagues: this.exchange.leagues(),
      rates: { ex: 1, div: prices.get(DIVINE)?.ex ?? null, chaos: prices.get(CHAOS)?.ex ?? null },
      rateHistory: {
        div: prices.get(DIVINE)?.history ?? [],
        chaos: prices.get(CHAOS)?.history ?? [],
      },
      currency: this.#state.currency,
      highlight: this.#state.highlight,
      newestHour: this.exchange.newest,
      error: this.exchange.error,
      entries: this.#state.entries.map((e) => ({
        ...e,
        match: b ? matchBuild(e.item, b, this.#state.stage) : null,
        price: league ? this.#price(e.item, league, prices) : { kind: "loading", icon: "" },
      })),
    };
  }
}
