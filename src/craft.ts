// Is this item worth spending currency on? Finishes it a few hundred times
// with random mods and counts how often the result beats what you wear.
// The game doesn't publish mod chances, so: every kind of mod is equally
// likely, and better tiers are rarer. Treat the odds as rough.
import { type Item, modKey } from "./items.ts";

export type Pools = Record<string, [0 | 1, [number, [string, number, number][]][]][]>;
export interface Advice {
  call: "worth" | "spare" | "save";
  /** the orbs to use, in order */
  steps: string[];
  /** price of all of them, in exalted */
  cost: number;
  chance: number;
  /** usual improvement when it works, in points */
  gain: number;
  /** the same orbs do more on the one you have: what they'd do there */
  better?: { steps: string[]; cost: number; chance: number };
}
/** Spent per real improvement. */
export const per = (a: Advice) => a.chance ? a.cost / a.chance : Infinity;
const T = "Orb of Transmutation", A = "Orb of Augmentation", R = "Regal Orb", E = "Exalted Orb", AL = "Orb of Alchemy";
export const ORBS = [T, A, R, E, AL];
const RUNS = 2000;
/** Exalted spent per upgrade that should still feel cheap, or at least fair. */
const CHEAP = 2, FAIR = 6;

/** Small repeatable random numbers, so the odds don't flicker. */
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bare = (stat: string) => stat.replace(/^\w+:/, "");
/** Which prefixes and suffixes the item has, as positions in the pool: the
 *  fewest mods whose ranges add up to the numbers on the item. */
export function taken(item: Item, pool: Pools[string]): { used: Set<number>; prefixes: number; suffixes: number } {
  const known = new Set(pool.flatMap((f) => f[1].flatMap((t) => t[1].map((l) => bare(l[0])))));
  const want = new Map<string, number>(), unknown = new Set<string>();
  for (const m of item.mods) {
    if (["rune", "implicit", "enchant"].includes(m.type)) continue;
    const k = modKey(m.ids);
    // Two mods with the same stat add up.
    if (known.has(k)) want.set(k, (want.get(k) ?? 0) + Math.abs(m.value ?? 1));
    else unknown.add(k);
  }
  const SLACK = 0.06; // rounding
  const find = (deep: number, low: Record<string, number>, high: Record<string, number>, used: number[]): number[] | null => {
    const next = [...want].find(([k, v]) => (high[k] ?? 0) < v - SLACK)?.[0];
    if (!next) return used;
    if (!deep) return null;
    for (const [i, [prefix, tiers]] of pool.entries()) {
      if (used.includes(i) || used.filter((u) => pool[u][0] === prefix).length >= 3) continue;
      for (const [, lines] of tiers) {
        if (!lines.some((l) => bare(l[0]) === next)) continue;
        const lo = { ...low }, hi = { ...high };
        for (const [stat, a, b] of lines) {
          const k = bare(stat);
          lo[k] = (lo[k] ?? 0) + Math.min(Math.abs(a), Math.abs(b));
          hi[k] = (hi[k] ?? 0) + Math.max(Math.abs(a), Math.abs(b));
        }
        if (lines.some(([stat]) => lo[bare(stat)] > (want.get(bare(stat)) ?? -1) + SLACK)) continue;
        const all = find(deep - 1, lo, hi, [...used, i]);
        if (all) return all;
      }
    }
    return null;
  };
  let hit: number[] | null = null;
  for (let n = 0; n <= 6 && !hit; n++) hit = find(n, {}, {}, []);
  // A roll outside every range: at least one mod for each stat.
  hit ??= [...new Set([...want.keys()].map((k) => pool.findIndex((f) => f[1].some((t) => t[1].some((l) => bare(l[0]) === k)))))];
  let prefixes = hit.filter((i) => pool[i][0]).length, suffixes = hit.length - prefixes;
  // Anything unknown (desecrated, crafted) still fills a place.
  for (let n = unknown.size; n > 0; n--) suffixes < 3 ? suffixes++ : prefixes++;
  return { used: new Set(hit), prefixes, suffixes };
}

/** For a rare item with no room left for prefixes or suffixes: the mods that
 *  rules out, as stat keys. Null if both have room, or it isn't rare. */
export function full(item: Item, pool: Pools[string] | undefined): { prefixes: boolean; suffixes: boolean; out: Set<string> } | null {
  if (!pool || item.rarity !== "Rare" || !item.identified) return null;
  const have = taken(item, pool), prefixes = have.prefixes >= 3, suffixes = have.suffixes >= 3;
  if (!prefixes && !suffixes) return null;
  const left = pool.filter(([p], i) => !have.used.has(i) && (p ? prefixes : suffixes));
  return { prefixes, suffixes, out: new Set(left.flatMap((f) => f[1].flatMap((t) => t[1].map((l) => l[0])))) };
}

/** `points(added)` scores the item with these mods added, against what you wear. */
export function advise(
  item: Item,
  pool: Pools[string] | undefined,
  prices: Record<string, number>,
  enough: number,
  points: (added: [string, number][]) => number,
): Advice | null {
  if (!pool || item.corrupted || item.mirrored || !item.identified || !["Normal", "Magic", "Rare"].includes(item.rarity)) return null;
  const have = taken(item, pool), count = have.prefixes + have.suffixes, level = item.itemLevel ?? 1;
  const plans: string[][] = [];
  if (item.rarity === "Normal") plans.push([T, A], [T, A, R], [T, A, R, E], [AL], [AL, E]);
  else if (item.rarity === "Magic") {
    const first = count < 2 ? [A] : [];
    if (first.length) plans.push(first);
    plans.push([...first, R], [...first, R, E], [...first, R, E, E]);
  } else for (let n = 1; n <= Math.min(3, 6 - count); n++) plans.push(Array(n).fill(E));

  let best: Advice | null = null;
  for (const steps of plans) {
    if (steps.some((s) => !(prices[s] > 0))) continue;
    const cost = steps.reduce((s, x) => s + prices[x], 0), roll = dice(7);
    let wins = 0, sum = 0;
    for (let r = 0; r < RUNS; r++) {
      const used = new Set(have.used), added: [string, number][] = [];
      let { prefixes, suffixes } = have;
      const add = (max: number) => {
        const open = pool.map((_, i) => i).filter((i) =>
          !used.has(i) && (pool[i][0] ? prefixes < max : suffixes < max) && pool[i][1][0][0] <= level
        );
        if (!open.length) return;
        const i = open[Math.floor(roll() * open.length)], tiers = pool[i][1].filter((t) => t[0] <= level);
        // The lowest of n tiers is n times as likely as the highest.
        let n = roll() * tiers.length * (tiers.length + 1) / 2, k = 0;
        while (k < tiers.length - 1 && (n -= tiers.length - k) > 0) k++;
        for (const [stat, a, b] of tiers[k][1]) added.push([stat, a + (b - a) * roll()]);
        used.add(i);
        pool[i][0] ? prefixes++ : suffixes++;
      };
      for (const s of steps) {
        if (s === AL) for (let n = 0; n < 4; n++) add(3);
        else add(s === T || s === A ? 1 : 3);
      }
      const p = points(added);
      if (p >= enough) {
        wins++;
        sum += p;
      }
    }
    const chance = wins / RUNS, per = chance ? cost / chance : Infinity;
    const call = chance >= 0.25 && per <= CHEAP ? "worth" : chance >= 0.1 && per <= FAIR ? "spare" : "save";
    const advice: Advice = { call, steps, cost, chance, gain: wins ? sum / wins : 0 };
    // A better verdict first, then the least spent per upgrade.
    const rank = (a: Advice) => ["save", "spare", "worth"].indexOf(a.call);
    if (
      !best || rank(advice) > rank(best) ||
      (rank(advice) === rank(best) && per < best.cost / (best.chance || 1e-9))
    ) best = advice;
  }
  return best;
}
