// Is this rare worth selling? Two parts:
// 1. A precise trade search: only the mods that set the price (per item class, data/value_mods.json),
//    each held to its own tier rather than a flat percentage, plus the filters that move price.
// 2. An estimate: run that search, loosen it if too few come back, read the cheapest listings, clean
//    them up, adjust each to this item's mods, and take a low weighted percentile (a quick sale),
//    capped by the cheapest listing as good as this one, with a confidence.
// The thresholds in value_mods.json are estimates: they decide whether to look, and break ties.
// The listings decide the number. Design: poe2-knowledge/research/rare-pricing.md.
import { type Item, type Mod, modKey } from "./items.ts";
import { type Pools, taken } from "./craft.ts";
import { type Market, searchLink } from "./trade2.ts";

export interface ValueMod {
  stat: string;
  key: string;
  /** the worst tier that still sets the price; 1 is the best */
  min_tier: number;
  weight: number;
  /** the best tier's range, as text: "170-179 (T1 ilvl 82)" */
  top?: string;
}
export interface ClassValue {
  kind?: string;
  price_mods: ValueMod[];
  // deno-lint-ignore no-explicit-any
  thresholds?: Record<string, any>;
}
// deno-lint-ignore no-explicit-any
export type ValueTable = Record<string, any>;
/** base name -> [category, ..., str, dex, int at 5-7, ...] as in data/gear.json */
export type Bases = Record<string, (string | number)[]>;

type Span = [number, number];
export interface Priced {
  /** position in item.mods */
  index: number;
  mod: Mod;
  pm: ValueMod;
  tier: number | null;
  /** the tier came from comparing the roll with the best tier, not from the game or the tables */
  guessed?: true;
  /** the rolled tier's range */
  range: Span | null;
  /** the best tier's range */
  top: Span | null;
}
export interface Appraisal {
  /** 0 not worth listing, 1 maybe about 5 ex, 2 maybe about a divine, 3 maybe several */
  grade: 0 | 1 | 2 | 3;
  why: string[];
  priced: Priced[];
  /** price mods at a good enough tier, best first */
  tops: Priced[];
  flags: string[];
  martial: boolean;
  pdps: number;
  /** at 20% quality */
  pdps20: number;
  edps: number;
  defence: { ar: number; ev: number; es: number };
  open: { prefixes: number; suffixes: number } | null;
  craftBase: boolean;
  /** S = sum of weight x roll / best roll, the same sum as for listings */
  score: number;
  /** Set when nothing on the price list describes it (always for jewels, where the combination is
   *  what sells): the item's own mods, to search for and compare by. May be empty. */
  own?: Mod[];
}

const SKIP = new Set(["rune", "implicit", "enchant"]);
/** pDPS already counts these, so martial weapons don't score them twice */
const PDPS_KEYS = new Set(["stat_1509134228", "stat_1940865751", "stat_210067635"]);
const RES_KEYS = ["stat_3372524247", "stat_4220027924", "stat_1671376347"];
const r1 = (n: number) => Math.round(n * 10) / 10;
const bare = (stat: string) => stat.replace(/^\w+:/, "");

/** "170-179 (T1 ilvl 82)" -> [170, 179]; "34-51 to 58-86" -> the averages [46, 68.5]. */
export function topRange(text: string | undefined, twoHand = false): Span | null {
  let head = (text ?? "").split(/[(;,]/)[0];
  // "1H 88-101 to 133-154 / 2H 123-143 to 187-216"
  if (/\b[12]H\b/.test(head)) head = (twoHand && head.includes("2H") ? head.slice(head.indexOf("2H")) : head.split("/")[0]).replace(/\b[12]H\b/g, "");
  const n = [...head.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  if (n.length >= 4 && / to /.test(head)) return [(n[0] + n[2]) / 2, (n[1] + n[3]) / 2];
  if (n.length >= 2) return [Math.min(n[0], n[1]), Math.max(n[0], n[1])];
  return n.length ? [n[0], n[0]] : null;
}

/** The mod list in pools.json for this item, if there is one. */
export function poolFor(item: Item, pools: Pools, bases: Bases): Pools[string] | undefined {
  const c = item.category ?? "";
  if (c.startsWith("weapon.")) return pools[c];
  if (c.startsWith("accessory.")) return pools[c.slice(10)];
  const slot = { "armour.chest": "chest", "armour.helmet": "helmet", "armour.gloves": "gloves", "armour.boots": "boots" }[c];
  const b = bases[item.base];
  if (!slot || !b) return undefined;
  const attrs = ["str", "dex", "int"].filter((_, i) => b[5 + i]).join("_");
  return pools[`${slot}.${attrs}`];
}

/** The tier a roll falls in, from the tables: tiers with one stat only, so hybrids don't confuse it. */
export function tierFromPool(key: string, value: number, pool: Pools[string] | undefined): { tier: number; range: Span; top: Span } | null {
  if (!pool) return null;
  const v = Math.abs(value);
  let best: { tier: number; range: Span; top: Span } | null = null;
  for (const [, tiers] of pool) {
    if (!tiers.length || !tiers.every((t) => t[1].length === 1 && bare(t[1][0][0]) === key)) continue;
    const spans = tiers.map((t) => {
      const [, a, b] = t[1][0];
      return [Math.min(Math.abs(a), Math.abs(b)), Math.max(Math.abs(a), Math.abs(b))] as Span;
    });
    // The highest tier whose range starts at or below the roll (rolls between ranges round down).
    let i = spans.length - 1;
    while (i > 0 && v < spans[i][0] - 0.06) i--;
    const hit = { tier: spans.length - i, range: spans[i], top: spans[spans.length - 1] };
    if (!best || hit.top[1] > best.top[1]) best = hit;
  }
  return best;
}

const TWO_HAND = /^weapon\.(two|warstaff|crossbow|staff)/;
const classOf = (table: ValueTable, item: Item): ClassValue | null =>
  item.category && Array.isArray(table[item.category]?.price_mods) ? table[item.category] : null;

/** Mods that change value on any item: maximum resistances, +1 to all skills. */
const flagsOf = (table: ValueTable) => new Set<string>((table.global?.value_flags ?? []).map((f: { key: string }) => f.key));

/** Physical damage per second, now and as it would be at 20% quality. */
function dps(item: Item) {
  const p = item.props;
  if (!p) return { pdps: 0, pdps20: 0, edps: 0 };
  const inc = item.mods.filter((m) => modKey(m.ids) === "stat_1509134228").reduce((s, m) => s + (m.value ?? 0), 0);
  const q = p.quality ?? 0, pdps = p.phys * p.aps;
  return { pdps, pdps20: q < 20 ? pdps * (100 + inc + 20) / (100 + inc + q) : pdps, edps: p.ele * p.aps };
}

/** Open prefixes and suffixes: counted from a detailed copy, or worked out from the mod tables. */
function openAffixes(item: Item, pool: Pools[string] | undefined): Appraisal["open"] {
  const max = item.category === "jewel" ? 2 : 3;
  const own = item.mods.filter((m) => !SKIP.has(m.type));
  if (own.length && own.every((m) => m.affix)) {
    const groups = (a: string) => new Set(own.filter((m) => m.affix === a).map((m) => m.group ?? m.text)).size;
    return { prefixes: Math.max(0, max - groups("prefix")), suffixes: Math.max(0, max - groups("suffix")) };
  }
  if (!pool) return null;
  const t = taken(item, pool);
  return { prefixes: Math.max(0, 3 - t.prefixes), suffixes: Math.max(0, 3 - t.suffixes) };
}

/** Defence ceilings for the class, if value_mods.json has them. */
function ceilings(cls: ClassValue): { ar?: number; ev?: number; es?: number } {
  const t = cls.thresholds ?? {}, c = t.defence_ceiling_q20 ?? t;
  return { ar: Number(c.armour) || undefined, ev: Number(c.evasion) || undefined, es: Number(c.es) || undefined };
}

/** The best roll each price mod can have, for scoring. */
export function bestRolls(item: Item, table: ValueTable, pool: Pools[string] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const pm of classOf(table, item)?.price_mods ?? []) {
    const fromPool = tierFromPool(pm.key, 1e9, pool)?.top[1];
    const best = fromPool ?? topRange(pm.top, TWO_HAND.test(item.category ?? ""))?.[1];
    if (best) out.set(pm.key, best);
  }
  return out;
}

export interface Line {
  key: string;
  value: number;
}
/** S = sum of weight x roll / best roll over the mods that set the price, plus pDPS or defence
 *  as a share of the class's best. The same sum scores this item and every listing. */
export function score(
  cls: ClassValue,
  best: Map<string, number>,
  lines: Line[],
  pdps: number,
  def: { ar: number; ev: number; es: number },
): number {
  const martial = cls.kind === "martial";
  let s = 0;
  for (const l of lines) {
    const pm = cls.price_mods.find((p) => p.key === l.key);
    const top = best.get(l.key);
    if (!pm || !top || (martial && PDPS_KEYS.has(l.key))) continue;
    s += pm.weight * Math.min(1.25, Math.abs(l.value) / top);
  }
  const ceiling = Number(cls.thresholds?.pdps_ceiling_q20);
  if (martial && ceiling > 0) s += 4 * Math.min(1.25, pdps / ceiling);
  const c = ceilings(cls);
  if (cls.kind === "armour") {
    for (const k of ["ar", "ev", "es"] as const) if (c[k] && def[k] > 0) s += 2 * Math.min(1.25, def[k] / c[k]!);
  }
  return s;
}

/** The mods to search a jewel by (all it can have), or a rare with no price mods (its best three). */
function ownMods(item: Item): Mod[] {
  const mods = item.mods.filter((m) => !SKIP.has(m.type) && modKey(m.ids).startsWith("stat_"));
  const once = mods.filter((m, i) => mods.findIndex((x) => modKey(x.ids) === modKey(m.ids)) === i);
  return item.category === "jewel" ? once.slice(0, 5) : once.sort((a, b) => (a.tier ?? 9) - (b.tier ?? 9)).slice(0, 3);
}

/** How much of the item's own mods a listing has: 1 for each at the same roll. */
export const ownScore = (own: Mod[], lines: Line[]) =>
  own.reduce((s, m) => {
    const l = lines.find((x) => x.key === modKey(m.ids));
    return s + (!l ? 0 : m.value && !m.low ? Math.min(1.25, Math.abs(l.value / m.value)) : 1);
  }, 0);

/** Two or more different resistances to search by. */
const resistances = (item: Item) =>
  item.mods.filter((m) => !SKIP.has(m.type) && RES_KEYS.includes(modKey(m.ids)) && (m.value ?? 0) > 0);

/** Part 1's first look: which mods set the price, and a rough grade from the thresholds. */
export function appraise(item: Item, table: ValueTable, pools: Pools, bases: Bases): Appraisal | null {
  const cls = classOf(table, item);
  if (!cls || item.rarity !== "Rare" || !item.identified) return null;
  const pool = poolFor(item, pools, bases), flagKeys = flagsOf(table), why: string[] = [];
  const priced: Priced[] = [];
  const flags: string[] = [];
  item.mods.forEach((mod, index) => {
    if (SKIP.has(mod.type) || mod.value === null || mod.low) return;
    const key = modKey(mod.ids);
    if (flagKeys.has(key)) flags.push(mod.text);
    const pm = cls.price_mods.find((p) => p.key === key);
    if (!pm) return;
    const fromPool = tierFromPool(key, mod.value, pool);
    const top = fromPool?.top ?? topRange(pm.top, TWO_HAND.test(item.category ?? ""));
    // Half of a hybrid: its tier is the hybrid's, so +25 energy shield can say "tier 1". Rate the roll itself.
    const half = mod.group !== undefined && item.mods.some((m) => m !== mod && m.group === mod.group && !SKIP.has(m.type) && modKey(m.ids) !== key);
    let tier = (half ? null : mod.tier) ?? fromPool?.tier ?? null, guessed: true | undefined;
    if (tier === null && top) {
      // No tier from the game or the tables: near the best roll is tier 1, a little under is tier 2.
      tier = mod.value >= top[0] - 1e-9 ? 1 : mod.value >= top[0] * 0.85 ? 2 : 3;
      guessed = true;
    }
    priced.push({ index, mod, pm, tier, ...(guessed ? { guessed } : {}), range: (half ? null : mod.range) ?? fromPool?.range ?? null, top });
  });
  const tops = priced.filter((p) => p.tier !== null && p.tier <= p.pm.min_tier)
    .sort((a, b) => b.pm.weight - a.pm.weight || (a.tier ?? 9) - (b.tier ?? 9));
  const martial = cls.kind === "martial";
  const { pdps, pdps20, edps } = dps(item);
  const p = item.props;
  const defence = { ar: p?.armour ?? 0, ev: p?.evasion ?? 0, es: p?.shield ?? 0 };
  const strong = tops.filter((t) => t.pm.weight >= 1.5 && !(martial && PDPS_KEYS.has(t.pm.key)));
  let grade = Math.min(3, strong.length >= 4 ? 3 : strong.length >= 2 ? 2 : strong.length);
  for (const t of strong) why.push(`${t.mod.text}${t.tier ? ` (tier ${t.tier}${t.guessed ? "?" : ""})` : ""}`);

  const th = cls.thresholds ?? {};
  if (martial && th.pdps_ceiling_q20) {
    const byPdps = pdps20 >= th.pdps_5div ? 3 : pdps20 >= th.pdps_div ? 2 : pdps20 >= th.pdps_5ex ? 1 : 0;
    why.unshift(`${Math.round(pdps20)} physical DPS at 20% quality, ${Math.round(pdps20 / th.pdps_ceiling_q20 * 100)}% of the best`);
    // Top +levels or attack speed lift a weapon a step past its pDPS alone.
    const lift = strong.some((t) => t.pm.weight >= 2.5) || tops.some((t) => t.pm.key === "stat_210067635" && t.tier === 1);
    grade = Math.max(grade, Math.min(3, byPdps + (byPdps && lift ? 1 : 0)));
    if (pdps20 < th.pdps_vendor_below && !strong.length) grade = 0;
  }
  if (item.category === "armour.boots" && th.ms_5ex) {
    const ms = item.mods.find((m) => modKey(m.ids) === "stat_2250533757")?.value ?? 0;
    const byMs = ms >= th.ms_5div ? 3 : ms >= th.ms_div ? 2 : ms >= th.ms_5ex ? 1 : 0;
    grade = ms >= th.ms_5ex ? Math.max(Math.min(grade, byMs + 1), byMs) : Math.min(grade, 1);
  }
  if (flags.length) {
    grade = Math.max(grade, 2);
    why.push(...flags);
  }
  if ((item.itemLevel ?? 0) < 65 && grade > 1) {
    grade = 1;
    why.push(`item level ${item.itemLevel} keeps it from the best tiers`);
  }
  const open = openAffixes(item, pool);
  const craftBase = !item.corrupted && !item.mirrored && (item.itemLevel ?? 0) >= 81 && !!open &&
    open.prefixes + open.suffixes > 0 && tops.length > 0;
  if (craftBase) why.push(`open ${[open!.prefixes && `prefix${open!.prefixes > 1 ? "es" : ""}`, open!.suffixes && `suffix${open!.suffixes > 1 ? "es" : ""}`].filter(Boolean).join(" and ")} on item level ${item.itemLevel}`);
  if (craftBase && grade < 1) grade = 1;
  const lines = item.mods.filter((m) => !SKIP.has(m.type) && m.value !== null).map((m) => ({ key: modKey(m.ids), value: m.value! }));
  // Without a price mod, physical DPS, a defence or resistances, the search would match every item of its kind.
  const described = tops.length > 0 || (martial && pdps > 0) || resistances(item).length >= 2 ||
    (!!item.category?.startsWith("armour.") && defence.ar + defence.ev + defence.es > 0);
  const own = item.category === "jewel" || !described ? ownMods(item) : null;
  return {
    ...(own ? { own } : {}),
    grade: grade as Appraisal["grade"],
    why,
    priced,
    tops,
    flags,
    martial,
    pdps,
    pdps20,
    edps,
    defence,
    open,
    craftBase,
    score: own ? ownScore(own, lines) : score(cls, bestRolls(item, table, pool), lines, pdps, defence),
  };
}

// --- Part 1: the search ---------------------------------------------------------

/** Item level brackets, as the best tiers need them. */
const ILVL = [82, 81, 78, 75, 65, 50];
export const STEPS = [
  "the precise search",
  "one price mod fewer",
  "listings from players online too, two weeks back",
  "every base of its kind, a tier lower",
];

/** The same for a search by the item's own mods. */
const OWN_STEPS = [
  "all of its mods at about your rolls",
  "all of its mods at any roll of their tier",
  "all but one of its mods",
  "all but one of its mods, at lower rolls",
];

/** The lowest roll that still counts as the same: the bottom of its tier, or 10% of the tier's
 *  width below the roll, whichever is higher. A step looser allows the tier below. */
export function minFor(p: Priced, looser: boolean): number {
  const v = p.mod.value!;
  const r = p.range;
  let min = r && r[1] > r[0] ? Math.max(r[0], v - 0.1 * (r[1] - r[0])) : v * 0.9;
  if (looser) min = Math.min(min, r ? r[0] - (r[1] - r[0]) : v * 0.8, v * 0.8);
  return Math.max(0, Math.floor(min * 10) / 10);
}

/** The strongest price mods one tier short of the cutoff, best first. They don't raise the grade, but
 *  buyers still pay for them: +53 Spirit on a chest is tier 3, and leaving it out of the search
 *  priced the chest as any chest with that much evasion. With no strong mod above the cutoff, a good
 *  life roll counts too: it's what sells the item. */
export const nearTops = (ap: Appraisal) =>
  ap.priced.filter((p) => p.tier !== null && p.tier === p.pm.min_tier + 1 && p.pm.weight >= (ap.tops.some((t) => t.pm.weight >= 1.5) ? 2.5 : 2))
    .sort((a, b) => b.pm.weight - a.pm.weight);

const explicitId = (m: Mod) => `explicit.${modKey(m.ids)}`;

/** One filter for one of the item's own mods. */
function ownFilter(m: Mod, step: number) {
  const id = explicitId(m), v = m.value;
  if (v === null || v <= 0 || m.low) return { id };
  const [lo, hi] = m.range ?? [v * 0.8, v];
  const min = step === 0 ? Math.max(lo, v - 0.25 * (hi - lo)) : step < 3 ? Math.min(lo, v) : Math.min(lo, v) * 0.8;
  return { id, value: { min: Math.floor(min * 10) / 10 } };
}

/** The search at loosening step 0 to 3. */
export function buildQuery(item: Item, ap: Appraisal, step: number) {
  const looser = step >= 3;
  const stats: unknown[] = [];
  // The trade site refuses searches past a small budget when you're not logged in: five stat filters at most.
  let budget = 5;
  const picks = [...ap.tops, ...nearTops(ap)]
    .filter((t) => !(ap.martial && PDPS_KEYS.has(t.pm.key) && t.pm.key !== "stat_210067635")).slice(0, 3);
  if (step >= 1 && picks.length > 1) picks.pop();
  const and = picks.map((p) => ({ id: explicitId(p.mod), value: { min: minFor(p, looser) } }));
  budget -= and.length;
  if (ap.craftBase && step < 2 && ap.open && budget > 0) {
    if (ap.open.prefixes) and.push({ id: "pseudo.pseudo_number_of_empty_prefix_mods", value: { min: 1 } });
    else and.push({ id: "pseudo.pseudo_number_of_empty_suffix_mods", value: { min: 1 } });
    budget--;
  }
  if (ap.own) {
    const filters = ap.own.map((m) => ownFilter(m, step));
    if (step >= 2 && filters.length > 2) stats.push({ type: "count", value: { min: filters.length - 1 }, filters });
    else stats.push({ type: "and", filters });
    budget = 0;
  } else if (and.length) stats.push({ type: "and", filters: and });
  // Resistances count as one: a ring with cold resistance is as good as one with fire.
  if (!item.category?.startsWith("weapon.") && budget >= 3) {
    const res = resistances(item);
    if (res.length >= 2) {
      const low = Math.floor(Math.min(...res.map((m) => m.value!)) * (looser ? 0.75 : 0.85));
      stats.push({ type: "count", value: { min: res.length }, filters: RES_KEYS.map((id) => ({ id: `explicit.${id}`, value: { min: low } })) });
    }
  }
  if (!stats.length) stats.push({ type: "and", filters: [] });

  const type: Record<string, unknown> = { category: { option: item.category }, rarity: { option: "rare" } };
  const ilvl = ILVL.find((l) => (item.itemLevel ?? 0) >= l);
  if (ilvl && item.category !== "jewel") type.ilvl = { min: ilvl };
  const filters: Record<string, unknown> = { type_filters: { filters: type } };
  const eq: Record<string, unknown> = {};
  if (ap.martial && ap.pdps > 0) eq.pdps = { min: Math.floor(ap.pdps * (step === 0 ? 0.92 : step < 3 ? 0.85 : 0.78)) };
  const d = ap.defence, main = (["es", "ar", "ev"] as const).filter((k) => d[k] > 0).sort((a, b) => d[b] - d[a])[0];
  if (main && item.category?.startsWith("armour.")) eq[main] = { min: Math.floor(d[main] * (step === 0 ? 0.88 : step < 3 ? 0.8 : 0.72)) };
  if (Object.keys(eq).length) filters.equipment_filters = { filters: eq };
  const misc: Record<string, unknown> = { corrupted: { option: String(item.corrupted) } };
  if (item.mods.some((m) => m.type === "fractured") && !looser) misc.fractured_item = { option: "true" };
  filters.misc_filters = { filters: misc };
  filters.trade_filters = { filters: { indexed: { option: step >= 2 ? "2weeks" : "1week" }, collapse: { option: "true" } } };

  // pDPS stands for the base on martial weapons, and jewellery bases differ only by their implicit.
  const query: Record<string, unknown> = { status: { option: step >= 2 ? "available" : "securable" }, stats, filters };
  if (!looser && !ap.martial && !/^(accessory\.|jewel)/.test(item.category ?? "") && item.base) query.type = item.base;
  return { query, sort: { price: "asc" } };
}

// --- Part 2: reading listings ------------------------------------------------------

export interface Listing {
  id: string;
  /** in exalted */
  ex: number;
  amount: number;
  currency: string;
  /** when it was listed, ms */
  at: number;
  account: string;
  /** Instant Buyout: listed with a gold fee */
  buyout: boolean;
  lines: (Line & { tier: string | null; text: string })[];
  pdps: number;
  def: { ar: number; ev: number; es: number };
  ilvl: number;
}

const MARKUP = /\[(?:[^|\]]*\|)?([^\]]*)\]/g;
/** One listing from a trade fetch. `toEx` prices its currency; unknown currencies are left out. */
// deno-lint-ignore no-explicit-any
export function readListing(raw: any, toEx: (currency: string) => number | null): Listing | null {
  const l = raw?.listing, item = raw?.item, price = l?.price;
  const amount = Number(price?.amount), rate = typeof price?.currency === "string" ? toEx(price.currency) : null;
  if (!(amount > 0) || !rate || typeof raw.id !== "string") return null;
  const lines: Listing["lines"] = [];
  for (const group of ["explicitMods", "fracturedMods", "desecratedMods"]) {
    for (const m of Array.isArray(item?.[group]) ? item[group] : []) {
      const text = String(m?.description ?? "").replace(MARKUP, "$1");
      const key = String(m?.hash ?? "").split(".").pop() ?? "";
      const nums = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0])).slice(0, 2);
      if (!key.startsWith("stat_") || !nums.length) continue;
      const tier = Array.isArray(m.mods) && typeof m.mods[0]?.tier === "string" ? m.mods.map((x: { tier: string }) => x.tier).join("+") : null;
      lines.push({ key, value: nums.reduce((a, b) => a + b, 0) / nums.length, tier, text: text.slice(0, 120) });
    }
  }
  const x = item?.extended ?? {};
  const at = Date.parse(l.indexed);
  return {
    id: raw.id,
    ex: amount * rate,
    amount,
    currency: price.currency,
    at: Number.isFinite(at) ? at : Date.now(),
    account: String(l.account?.name ?? ""),
    buyout: l.fee !== undefined && l.fee !== null,
    lines,
    pdps: Number(x.pdps) || 0,
    def: { ar: Number(x.ar) || 0, ev: Number(x.ev) || 0, es: Number(x.es) || 0 },
    ilvl: Number(item?.ilvl) || 0,
  };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};
const DAY = 86400_000;

/** Drops what would mislead: more than two from one seller, price fixers, stale and outlying prices,
 *  and a bait whisper listing far under the rest. */
export function clean(listings: Listing[], now = Date.now()) {
  const dropped: { listing: Listing; why: string }[] = [];
  const drop = (l: Listing, why: string) => dropped.push({ listing: l, why });
  let kept = [...listings].sort((a, b) => a.ex - b.ex);
  const mid = median(kept.map((l) => l.ex));
  let fixers = 0;
  const byAccount = new Map<string, Listing[]>();
  for (const l of kept) byAccount.set(l.account, [...byAccount.get(l.account) ?? [], l]);
  const out = new Set<Listing>();
  for (const [account, ls] of byAccount) {
    if (!account) continue;
    // Three or more near the same cheap price: someone holding the price down.
    if (ls.length >= 3 && ls[ls.length - 1].ex <= ls[0].ex * 1.1 && median(ls.map((l) => l.ex)) <= mid) {
      fixers++;
      for (const l of ls) out.add(l), drop(l, "same seller, many at one low price");
    } else for (const l of ls.slice(2)) out.add(l), drop(l, "third from one seller");
  }
  kept = kept.filter((l) => !out.has(l));
  const fresh = kept.filter((l) => now - l.at <= 14 * DAY);
  if (fresh.length >= 4) {
    for (const l of kept) if (now - l.at > 14 * DAY) drop(l, "listed over two weeks ago");
    kept = fresh;
  }
  if (kept.length >= 4) {
    const logs = kept.map((l) => Math.log(l.ex)), m = median(logs), mad = median(logs.map((x) => Math.abs(x - m))) * 1.4826;
    if (mad > 0) {
      const far = kept.filter((l) => Math.abs(Math.log(l.ex) - m) > 3 * mad);
      for (const l of far) drop(l, "far from the rest");
      kept = kept.filter((l) => !far.includes(l));
    }
  }
  if (kept.length >= 2 && !kept[0].buyout && kept[0].ex < 0.5 * kept[1].ex) {
    drop(kept[0], "a whisper listing under half the next");
    kept = kept.slice(1);
  }
  return { kept, dropped, fixers };
}

/** The weighted p-th percentile. */
function percentile(xs: { v: number; w: number }[], p: number): number {
  const s = [...xs].sort((a, b) => a.v - b.v), total = s.reduce((t, x) => t + x.w, 0);
  let run = 0;
  for (const x of s) if ((run += x.w) >= p * total) return x.v;
  return s.at(-1)?.v ?? NaN;
}

export interface Comparable {
  listing: Listing;
  /** the price moved to this item's mods */
  adjusted: number;
  weight: number;
  /** close enough to this item to price it; far better listings are shown but don't count */
  close: boolean;
}
/** How far a listing's price moves for this item, by score: a worse listing lifts it a little at
 *  most (none once the search was loosened, so loosening can't raise the price), a better one
 *  lowers it, by half at most. */
export const ratioFor = (itemScore: number, listingScore: number, step = 0) =>
  Math.min(step === 0 ? 1.25 : 1, Math.max(0.5, (itemScore + 0.5) / (listingScore + 0.5)));
/** A listing this much better than the item (in score + 0.5) is a different item. */
const CLOSE = 1.35;

/** A quick-sale price: you must undercut what's listed, so it sits at the low end of the close
 *  listings (their weighted 25th percentile, 20th when most are whisper prices, which run high),
 *  never above the cheapest listing at least as good as this item, and never above twice the
 *  cheapest close one. The range runs from the cheapest close one to their middle. */
export function estimate(kept: Listing[], itemScore: number, scoreOf: (l: Listing) => number, now = Date.now(), step = 0) {
  const rows: Comparable[] = kept.map((l) => {
    const s = scoreOf(l), ratio = ratioFor(itemScore, s, step);
    const age = Math.max(0, now - l.at) / 3600_000;
    const weight = Math.max(0.15, Math.exp(-age / 48)) * (l.buyout ? 1 : 0.6) * Math.exp(-Math.abs(Math.log(ratio)));
    return { listing: l, adjusted: l.ex * ratio, weight, close: s + 0.5 <= CLOSE * (itemScore + 0.5) };
  });
  if (!rows.length) return null;
  // If nearly all are far better, they're still the best guide there is (and the cap below holds).
  if (rows.filter((r) => r.close).length < 2) for (const r of rows) r.close = true;
  const close = rows.filter((r) => r.close);
  const xs = close.map((r) => ({ v: r.adjusted, w: r.weight }));
  const buyoutShare = close.filter((r) => r.listing.buyout).length / close.length;
  const cheapest = Math.min(...close.map((r) => r.adjusted));
  const asGood = rows.filter((r) => scoreOf(r.listing) >= itemScore).map((r) => r.listing.ex);
  const cap = Math.min(2 * cheapest, asGood.length ? Math.min(...asGood) : Infinity);
  const ex = Math.min(percentile(xs, buyoutShare >= 0.5 ? 0.25 : 0.2), cap);
  return { ex, low: Math.min(ex, cheapest), high: Math.max(ex, percentile(xs, 0.5)), rows, buyoutShare, n: close.length };
}

export type Confidence = "High" | "Medium" | "Low";
export function confidence(o: { n: number; step: number; low: number; high: number; buyoutShare: number; fixers: number }): Confidence {
  if (o.n < 3) return "Low";
  let s = o.n >= 8 ? 2 : o.n >= 4 ? 1 : -1;
  s += o.step === 0 ? 1 : o.step >= 2 ? -1 : 0;
  const spread = o.high / Math.max(o.low, 1e-9);
  s += spread <= 2 ? 1 : spread > 4 ? -1 : 0;
  if (o.buyoutShare < 0.5) s--;
  if (o.fixers) s--;
  return s >= 3 ? "High" : s >= 1 ? "Medium" : "Low";
}

/** Not worth listing under 5 ex; worth listing up to a divine; a divine-tier find from there. */
export type Band = "quiet" | "list" | "divine";
export const band = (ex: number, div: number | null): Band => ex >= (div ?? Infinity) ? "divine" : ex >= 5 ? "list" : "quiet";

/** What a crafter would pay for the base alone: open affixes beside top mods on a high item level.
 *  About the cost of an omen-forced exalt (sell-value.md rule 5), a guess. */
export const baseFloor = (ap: Appraisal) =>
  !ap.craftBase ? 0 : ap.tops.filter((t) => t.tier === 1).length >= 2 ? 20 : 10;

export interface SellResult {
  state: "checking" | "done" | "busy" | "error" | "skipped";
  at: number;
  grade: Appraisal["grade"];
  why: string[];
  link: string | null;
  ex?: number;
  low?: number;
  high?: number;
  /** ex per divine when checked */
  rate?: number | null;
  band?: Band;
  confidence?: Confidence;
  /** listings the estimate rests on, after cleaning */
  n?: number;
  /** what the search found in all */
  total?: number;
  step?: number;
  stepText?: string;
  notes: string[];
  searches?: { step: number; total: number; complexity?: number; error?: string }[];
  rows?: { ex: number; adjusted: number; hours: number; buyout: boolean; has: string; dropped?: string }[];
  /** seconds until the trade site's limits allow another check */
  wait?: number;
  message?: string;
  /** a unique, checked because poe.ninja's one price for every roll could mislead */
  unique?: true;
  /** mods the app doesn't know, so it gives no price */
  unread?: string[];
}

/** Searches kept back for promising items, and for your own searches in the browser. */
const RESERVE = 2, RESERVE_TRASH = 6, ENOUGH = 8, FETCH = 20;
/** The trade site stops counting here: a search this broad says little about one item. */
const MANY = 10_000;

/** One check: up to three searches, loosening each time too few come back, then two fetches. */
export async function check(
  item: Item,
  ap: Appraisal,
  cls: ClassValue,
  best: Map<string, number>,
  market: Market,
  league: string,
  rates: { div: number | null; toEx: (currency: string) => number | null },
  now = Date.now(),
): Promise<SellResult> {
  const base = { at: now, grade: ap.grade, why: ap.why, notes: [] as string[] };
  // A mod missing from data/stats.json can be the one that sells it: no price beats a wrong one.
  if (item.unread?.length) {
    return { ...base, state: "done", n: 0, confidence: "Low", unread: item.unread, link: searchLink(league, buildQuery(item, ap, 0)) };
  }
  // Never ask for "any rare of its kind": the cheapest of those say nothing about this one.
  if (ap.own && !ap.own.length) {
    return { ...base, state: "done", n: 0, confidence: "Low", link: searchLink(league, buildQuery(item, ap, 0)),
      notes: ["None of its mods can be searched for, so there's no price to compare. Check by hand."] };
  }
  const keep = ap.grade ? RESERVE : RESERVE_TRASH;
  const room = market.room(keep);
  let plan = Math.min(3, room.searches);
  if (!ap.grade && !ap.own && !nearTops(ap).length) plan = Math.min(plan, 1);
  // Once any roll will do, a few with every one of its mods say more than many that lack one.
  const enough = () => ap.own && step >= 1 ? 3 : ENOUGH;
  if (plan < 1 || room.fetches < 2) {
    return { ...base, state: "busy", link: searchLink(league, buildQuery(item, ap, 0)), wait: Math.max(room.wait, 30),
      message: "The trade site's search limit is nearly used up" };
  }
  const searches: NonNullable<SellResult["searches"]> = [];
  let last: { step: number; body: unknown; id: string; total: number; result: string[] } | null = null, step = 0, error = "";
  while (searches.length < plan) {
    // Searches made in the browser meanwhile, or the server's own count, can shrink the room.
    if (searches.length && market.room(keep).searches < 1) break;
    const body = buildQuery(item, ap, step);
    try {
      const a = await market.search(league, body);
      searches.push({ step, total: a.total, complexity: a.complexity });
      if (!last || a.total > 0) last = { step, body, ...a };
      if (a.total >= enough() || step >= 3) break;
      // The last search is the broadest one, so a handful of far better listings can't set the price.
      step = !ap.own && searches.length === plan - 1 && plan === 3 ? 3 : Math.min(3, step + (!ap.own && a.total < 3 && step <= 1 ? 2 : 1));
    } catch (e) {
      error = (e as Error).message;
      searches.push({ step, total: 0, error });
      // A refused search ("too complex") still counts; a looser one has fewer filters.
      if (!/^HTTP 400/.test(error) || step >= 3) break;
      step++;
    }
  }
  const link = searchLink(league, last?.body ?? buildQuery(item, ap, 0));
  if (!last) return { ...base, state: "error", link, searches, message: error || "The trade site didn't answer" };
  if (searches[0].total <= 2 && !searches[0].error) base.notes.push("Rare item: the market for this exact one is thin.");
  const common = { ...base, link, searches, total: last.total, step: last.step, stepText: (ap.own ? OWN_STEPS : STEPS)[last.step], rate: rates.div };
  if (!last.total) {
    return { ...common, state: "done", n: 0, confidence: "Low", band: undefined,
      notes: [...base.notes, "Nothing like it is listed, so there's no price to compare. Check by hand."] };
  }
  const raw: unknown[] = [];
  try {
    raw.push(...await market.fetch(last.result.slice(0, 10), last.id));
    if (last.result.length > 10) raw.push(...await market.fetch(last.result.slice(10, FETCH), last.id));
  } catch (e) {
    if (!raw.length) return { ...common, state: "error", message: (e as Error).message };
  }
  const listings = raw.map((r) => readListing(r, rates.toEx)).filter((l): l is Listing => l !== null);
  const { kept, dropped, fixers } = clean(listings, now);
  const scoreOf = (l: Listing) => ap.own ? ownScore(ap.own, l.lines) : score(cls, best, l.lines, l.pdps, l.def);
  const est = estimate(kept, ap.score, scoreOf, now, last.step);
  if (!est) return { ...common, state: "done", n: 0, confidence: "Low", notes: [...base.notes, "None of the listings could be read. Check by hand."] };
  let { ex, low, high } = est;
  // The floor is a guess. Once the search itself asked for the open affix, the listings already
  // show what such bases sell for, so they win.
  const pricedOpen = est.n >= 4 && JSON.stringify(last.body).includes("pseudo_number_of_empty_");
  const floor = pricedOpen ? 0 : baseFloor(ap), guessed = floor > ex;
  if (guessed) {
    base.notes.push("Might be worth it as a crafting base: top mods with room for more. This price is a guess, not from listings.");
    ex = floor;
    low = Math.max(low, floor * 0.7);
    high = Math.max(high, floor * 1.5);
  }
  let conf = confidence({ n: est.n, step: last.step, low, high, buyoutShare: est.buyoutShare, fixers });
  if (guessed) conf = "Low";
  if (ap.own && last.step >= 2) {
    conf = "Low";
    base.notes.push("Too few listings have all of its mods, so these lack one. Yours could be worth more.");
  } else if (last.total >= MANY && conf === "High") {
    conf = "Medium";
    base.notes.push("Thousands match, so this is what the cheapest go for. Its other mods could make it worth more.");
  }
  // A few listings that disagree this much are asking prices, not a market.
  // The same when every listing was read and they still run past ten times the cheapest.
  const scattered = last.total <= FETCH && high > 10 * low;
  if (scattered) conf = "Low";
  const unsure = scattered || (conf === "Low" && est.n < ENOUGH && high > 4 * low);
  if (unsure) base.notes.push(`Only ${est.n} like it ${est.n === 1 ? "is" : "are"} listed, asking anywhere from ${r1(low)} to ${r1(high)} ex, so there's no fair price to give. Check by hand.`);
  else if (conf === "Low") base.notes.push("Range only: check the listings by hand.");
  if (fixers) base.notes.push("Someone is holding the price down with many cheap copies; those were left out.");
  const has = (l: Listing) =>
    l.lines.filter((x) => (ap.own ? ap.own.some((m) => modKey(m.ids) === x.key) : cls.price_mods.some((p) => p.key === x.key))).map((x) => `${x.text}${x.tier ? ` (${x.tier})` : ""}`).join(", ");
  const rows = [
    ...est.rows.map((r) => ({ ex: r.listing.ex, adjusted: r.adjusted, hours: (now - r.listing.at) / 3600_000, buyout: r.listing.buyout, has: has(r.listing),
      ...(r.close ? {} : { dropped: "much better than yours" }) })),
    ...dropped.map((d) => ({ ex: d.listing.ex, adjusted: d.listing.ex, hours: (now - d.listing.at) / 3600_000, buyout: d.listing.buyout, has: has(d.listing), dropped: d.why })),
  ].sort((a, b) => a.ex - b.ex).slice(0, FETCH);
  if (unsure) return { ...common, notes: base.notes, state: "done", n: 0, confidence: conf, band: undefined, rows };
  return {
    ...common,
    notes: base.notes,
    state: "done",
    ex: r1(ex),
    low: r1(low),
    high: r1(high),
    band: band(ex, rates.div),
    confidence: conf,
    n: est.n,
    rows,
  };
}

// --- uniques: does poe.ninja's one price fit this one? ------------------------------

const RARITY_KEY = "stat_3917489142";
/** Mods that roll within a range, best roll first, with a floor a little under yours. Your worst
 *  rolls set no floor: every other copy is at least that good. */
export function uniqueRolls(item: Item) {
  return item.mods.flatMap((m) => {
    if (m.value === null || !m.range || ["rune", "enchant"].includes(m.type)) return [];
    const [a, b] = m.range, width = b - a, key = modKey(m.ids);
    // "reduced" mods can be good or bad to have, so only the ones known to be bad are compared.
    if (width <= 0 || (m.low && key !== RARITY_KEY && !RES_KEYS.includes(key))) return [];
    return [{ mod: m, at: (m.value - a) / width, wide: width / Math.max(Math.abs(a), Math.abs(b)), min: Math.floor((m.value - width * 0.15) * 10) / 10 }];
  }).sort((x, y) => y.at - x.at);
}

/** Why poe.ninja's price may not fit this unique, or nothing if it should. */
export function uniqueDoubts(item: Item, price: { ex?: number | null; thin?: boolean; usual?: number } | null): string[] {
  if (item.rarity !== "Unique" || !item.identified || item.mirrored || !item.category) return [];
  const why: string[] = [], ex = price?.ex ?? null;
  if (ex === null) why.push("poe.ninja has no price for it");
  if (price?.usual) why.push("poe.ninja's price jumped this week");
  if (price?.thin) why.push("poe.ninja has very few listings");
  // Not worth a search for the cheapest ones, whose rolls rarely matter.
  if (uniqueRolls(item).some((r) => r.wide >= 0.3) && (ex === null || ex >= 1 || price?.usual)) why.push("its rolls vary a lot, and poe.ninja has one price for all of them");
  return why;
}

export function uniqueQuery(item: Item, budget: number) {
  const stats: unknown[] = [], and: unknown[] = [];
  for (const r of uniqueRolls(item)) {
    if (r.at <= 0.15 || r.mod.ids.length > budget) continue;
    budget -= r.mod.ids.length;
    const filters = r.mod.ids.map((id) => ({ id, value: { min: r.min } }));
    if (filters.length === 1) and.push(filters[0]);
    else stats.push({ type: "count", value: { min: 1 }, filters });
  }
  const filtered = stats.length + and.length > 0;
  if (and.length || !filtered) stats.unshift({ type: "and", filters: and });
  return {
    filtered,
    body: {
      query: {
        status: { option: "securable" }, name: item.name, type: item.base, stats,
        filters: {
          misc_filters: { filters: { corrupted: { option: String(item.corrupted) } } },
          trade_filters: { filters: { indexed: { option: "2weeks" }, collapse: { option: "true" } } },
        },
      },
      sort: { price: "asc" },
    },
  };
}

/** Between what any copy asks and what the cheapest one at least as good asks: nobody pays more for
 *  yours than for a better one. Good rolls put it near the top, bad ones near the bottom. */
export async function checkUnique(item: Item, why: string[], market: Market, league: string, rates: { div: number | null; toEx: (currency: string) => number | null }, now = Date.now()): Promise<SellResult> {
  const first = uniqueQuery(item, 5), base = { at: now, grade: 0 as const, why, unique: true as const, notes: [] as string[] };
  const room = market.room(RESERVE);
  if (room.searches < 1 || room.fetches < 1) {
    return { ...base, state: "busy", link: searchLink(league, first.body), wait: Math.max(room.wait, 30), message: "The trade site's search limit is nearly used up" };
  }
  const searches: NonNullable<SellResult["searches"]> = [];
  const look = async (body: unknown, step: number) => {
    const a = await market.search(league, body);
    searches.push({ step, total: a.total, complexity: a.complexity });
    const raw = a.result.length ? await market.fetch(a.result.slice(0, 10), a.id) : [];
    const { kept, dropped } = clean(raw.map((r) => readListing(r, rates.toEx)).filter((l): l is Listing => l !== null), now);
    return { total: a.total, kept: kept.sort((x, y) => x.ex - y.ex), dropped, link: searchLink(league, body) };
  };
  // The second cheapest: the very cheapest is often gone or a mistake.
  const ask = (ls: Listing[]) => ls[Math.min(1, ls.length - 1)].ex;
  let link = searchLink(league, first.body);
  try {
    const like = first.filtered
      ? await look(first.body, 0).catch((e) => {
        // "Query is too complex": ask again for only the two best rolls.
        if (!/^HTTP 400/.test((e as Error).message) || market.room(RESERVE).searches < 1) throw e;
        searches.push({ step: 0, total: 0, error: (e as Error).message });
        return look(uniqueQuery(item, 2).body, 1);
      })
      : null;
    if (like) link = like.link;
    const more = market.room(RESERVE), any = !like
      ? await look(uniqueQuery(item, 0).body, 2)
      // The first answer still stands if this one fails.
      : more.searches > 0 && more.fetches > 0
      ? await look(uniqueQuery(item, 0).body, 2).catch(() => null)
      : null;
    const few = !!like && like.kept.length < 3, shown = like && !few ? like : any?.kept.length ? any : like!;
    link = shown.link;
    const common = { ...base, link, searches, total: shown.total, stepText: shown === like ? "rolls at least about as good as yours" : "any rolls", step: 0, rate: rates.div };
    if (!shown.kept.length) return { ...common, state: "done", n: 0, confidence: "Low", notes: ["None is listed for sale right now. Check by hand."] };
    const top = like?.kept[0]?.ex ?? null, floor = any?.kept.length ? Math.min(ask(any.kept), top ?? Infinity) : null;
    const rolls = uniqueRolls(item), good = rolls.reduce((t, r) => t + r.at, 0) / (rolls.length || 1);
    let ex = floor ?? top!, low = any?.kept[0]?.ex ?? top!, high = top ?? any!.kept[Math.min(any!.kept.length - 1, 5)].ex;
    if (few) base.notes.push(`${like!.kept.length ? "Very few" : "None"} with rolls like yours ${like!.kept.length === 1 ? "is" : "are"} listed, so this is what any copy asks. Yours may be worth more.`);
    else if (top !== null && floor !== null) {
      ex = floor + (top - floor) * good;
      base.notes.push(`Any copy asks about ${r1(floor)} ex. The cheapest at least as good as yours asks ${r1(top)} ex. Your rolls are ${Math.round(good * 100)}% of the way up on average.`);
    }
    low = Math.min(low, ex), high = Math.max(high, ex);
    const row = (l: Listing, dropped?: string) => ({ ex: l.ex, adjusted: l.ex, hours: (now - l.at) / 3600_000, buyout: l.buyout, has: l.lines.map((x) => x.text).join(", "), ...(dropped ? { dropped } : {}) });
    return {
      ...common, state: "done", ex: r1(ex), low: r1(low), high: r1(high), band: band(ex, rates.div), n: shown.kept.length,
      confidence: few || shown.kept.length < 3 ? "Low" : shown.kept.length >= 6 && high <= low * 2 ? "High" : "Medium",
      rows: [...shown.kept.map((l) => row(l)), ...shown.dropped.map((d) => row(d.listing, d.why))].sort((a, b) => a.ex - b.ex),
    };
  } catch (e) {
    return { ...base, state: "error", link, searches, message: (e as Error).message };
  }
}

// --- the checks of this session -----------------------------------------------------

export interface Context {
  /** an upgrade, worn, or picked by the build: then only a promising one is checked by itself */
  forYou: boolean;
  /** the league picked on the page (exchange feed name) */
  league: string | null;
  div: number | null;
  toEx: (currency: string) => number | null;
}

/** Remembers each item's check for the session, so copying it again doesn't search again, and logs
 *  every finished check (price-checks.jsonl in the data folder) so the thresholds can be tuned. */
export class Seller {
  #results = new Map<string, SellResult>();
  #queue: Promise<unknown> = Promise.resolve();
  #pending = new Set<string>();

  constructor(
    private market: Market & { league(want: string | null): Promise<string | null> },
    private table: ValueTable,
    private pools: Pools,
    private bases: Bases,
    private log: string | null,
    private onChange: () => void,
  ) {}

  peek(id: string): SellResult | null {
    return this.#results.get(id) ?? null;
  }

  /** Whether it can be priced at all: identified rares of the classes in value_mods.json. */
  appraise(item: Item): Appraisal | null {
    return item.mirrored ? null : appraise(item, this.table, this.pools, this.bases);
  }

  /** Called on each Ctrl+C. A second copy of a skipped or unfinished one checks it. */
  async consider(id: string, item: Item, ctx: Context): Promise<void> {
    const ap = this.appraise(item);
    if (!ap) return;
    const old = this.#results.get(id);
    if (old?.state === "checking" || old?.state === "done" || this.#pending.has(id)) return;
    // Two quick copies of one item must not both get past here while the league is looked up.
    this.#pending.add(id);
    try {
      await this.#consider(id, item, ap, old, ctx);
    } finally {
      this.#pending.delete(id);
    }
  }

  /** The same for a unique whose poe.ninja price may not fit it. */
  async considerUnique(id: string, item: Item, why: string[], ctx: Context): Promise<void> {
    const old = this.#results.get(id);
    if (!why.length || old?.state === "checking" || old?.state === "done" || this.#pending.has(id)) return;
    this.#pending.add(id);
    try {
      const league = await this.market.league(ctx.league).catch(() => null) ?? ctx.league;
      if (!league) return;
      const start = { at: Date.now(), grade: 0 as const, why, unique: true as const, link: searchLink(league, uniqueQuery(item, 5).body), notes: [] };
      if (ctx.forYou && old?.state !== "skipped") return this.#set(id, { ...start, state: "skipped" });
      this.#set(id, { ...start, state: "checking" });
      const run = this.#queue.then(() => checkUnique(item, why, this.market, league, { div: ctx.div, toEx: ctx.toEx }));
      this.#queue = run.catch(() => {});
      const r = await run;
      this.#set(id, r);
      if (r.state === "done" || r.searches?.length) await this.#write(item, league, r);
    } finally {
      this.#pending.delete(id);
    }
  }

  async #consider(id: string, item: Item, ap: Appraisal, old: SellResult | undefined, ctx: Context) {
    let league: string | null = null;
    try {
      league = await this.market.league(ctx.league);
    } catch { /* the league names usually match */ }
    league ??= ctx.league;
    if (!league) return this.#set(id, { state: "error", at: Date.now(), grade: ap.grade, why: ap.why, link: null, notes: [], message: "Couldn't reach the trade site" });
    if (ctx.forYou && !ap.grade && old?.state !== "skipped") {
      return this.#set(id, { state: "skipped", at: Date.now(), grade: ap.grade, why: ap.why, link: searchLink(league, buildQuery(item, ap, 0)), notes: [] });
    }
    this.#set(id, { state: "checking", at: Date.now(), grade: ap.grade, why: ap.why, link: searchLink(league, buildQuery(item, ap, 0)), notes: [] });
    const cls = classOf(this.table, item)!, best = bestRolls(item, this.table, poolFor(item, this.pools, this.bases));
    // One check at a time, so two quick copies can't both spend the same room under the limits.
    const run = this.#queue.then(() => check(item, ap, cls, best, this.market, league!, { div: ctx.div, toEx: ctx.toEx }));
    this.#queue = run.catch(() => {});
    let r: SellResult;
    try {
      r = await run;
    } catch (e) {
      r = { state: "error", at: Date.now(), grade: ap.grade, why: ap.why, link: this.#results.get(id)?.link ?? null, notes: [], message: (e as Error).message };
    }
    this.#set(id, r);
    if (r.state === "done" || r.searches?.length) await this.#write(item, league, r);
  }

  #set(id: string, r: SellResult) {
    this.#results.delete(id);
    this.#results.set(id, r);
    if (this.#results.size > 500) this.#results.delete(this.#results.keys().next().value!);
    this.onChange();
  }

  async #write(item: Item, league: string, r: SellResult) {
    if (!this.log) return;
    const line = JSON.stringify({
      at: new Date(r.at).toISOString(), league, state: r.state,
      item: { name: item.name, base: item.base, category: item.category, ilvl: item.itemLevel, corrupted: item.corrupted,
        mods: item.mods.map((m) => [m.type, m.text, m.tier ?? null]) },
      grade: r.grade, ex: r.ex ?? null, low: r.low ?? null, high: r.high ?? null, rate: r.rate ?? null, band: r.band ?? null,
      confidence: r.confidence ?? null, n: r.n ?? null, total: r.total ?? null, step: r.step ?? null, searches: r.searches ?? [],
      listings: (r.rows ?? []).map((x) => [r1(x.ex), r1(x.adjusted), Math.round(x.hours), x.buyout, x.dropped ?? null]),
      link: r.link,
    });
    try {
      const size = await Deno.stat(this.log).then((s) => s.size).catch(() => 0);
      if (size > 4 * 1024 * 1024) await Deno.rename(this.log, `${this.log}.old`).catch(() => {});
      await Deno.writeTextFile(this.log, `${line}\n`, { append: true, mode: 0o600 });
    } catch (e) {
      console.error("Couldn't log the price check:", (e as Error).message);
    }
  }
}
