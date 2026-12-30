import { parseItem } from "../src/items.ts";
import {
  appraise,
  band,
  bestRolls,
  buildQuery,
  check,
  clean,
  confidence,
  estimate,
  type Listing,
  minFor,
  poolFor,
  ratioFor,
  readListing,
  score,
  Seller,
  tierFromPool,
  topRange, checkUnique, uniqueDoubts, uniqueQuery } from "../src/sell.ts";
import type { Market, SearchAnswer } from "../src/trade2.ts";
import { Pacer } from "../src/util.ts";

const root = new URL("../", import.meta.url);
const load = (f: string) => JSON.parse(Deno.readTextFileSync(new URL(f, root)));
const stats = load("data/stats.json"), equipment = Object.keys(load("data/equipment.json"));
const table = load("data/value_mods.json"), pools = load("data/pools.json"), bases = load("data/gear.json").bases;
const searchSample = load("tests/fixtures/trade2_search_sample.json");
const fetchSample = load("tests/fixtures/trade2_fetch_sample.json");
const parse = (t: string) => parseItem(t, stats, equipment)!;
function eq(a: unknown, b: unknown) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`got ${x}\nwant ${y}`);
}
function ok(c: boolean, what: string) {
  if (!c) throw new Error(what);
}
// deno-lint-ignore no-explicit-any
const stat = (q: any, id: string) => q.query.stats.flatMap((g: any) => g.filters).find((f: any) => f.id === id);

const MACE = `Item Class: One Hand Maces
Rarity: Rare
Doom Knell
Crown Mace
--------
Quality: +20% (augmented)
Physical Damage: 181-362 (augmented)
Critical Hit Chance: 5.00%
Attacks per Second: 1.70 (augmented)
--------
Requires: Level 72, 149 Str
--------
Item Level: 81
--------
{ Prefix Modifier "Tyrannical" (Tier: 1) — Damage, Physical, Attack }
172(170-179)% increased Physical Damage
{ Prefix Modifier "Flaring" (Tier: 2) — Damage, Physical, Attack }
Adds 21(19-28) to 40(33-49) Physical Damage
{ Suffix Modifier "of Celebration" (Tier: 1) — Attack, Speed }
26(26-28)% increased Attack Speed
{ Suffix Modifier "of the Gorilla" (Tier: 5) — Attribute }
+21(21-24) to Strength
`;

const RING = `Item Class: Rings
Rarity: Rare
Gale Loop
Ruby Ring
--------
Item Level: 79
--------
+27% to Fire Resistance (implicit)
--------
Adds 7 to 13 Physical Damage to Attacks
+31% to Cold Resistance
+34% to Lightning Resistance
+52 to maximum Life
`;

Deno.test("a detailed copy keeps each mod's affix, tier, roll range and hybrid group", () => {
  const i = parse(`Item Class: Bows
Rarity: Rare
Oblivion Strike
Rider Bow
--------
Item Level: 80
--------
{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
Adds 5(1-5) to 82(62-89) Lightning Damage
{ Suffix Modifier "of Radiance" (Tier: 1) — Attack }
+57(41-60) to Accuracy Rating
15% increased Light Radius
`);
  eq(i.mods.map((m) => [m.affix, m.tier, m.range ?? null, m.group]), [
    ["prefix", 4, [31.5, 47], 1],
    ["suffix", 1, [41, 60], 2],
    ["suffix", 1, null, 2], // a fixed number has no range; same affix as the accuracy
  ]);
  // A plain copy has none of it.
  eq(parse(RING).mods.map((m) => [m.affix ?? null, m.tier ?? null, m.range ?? null]).at(-1), [null, null, null]);
});

Deno.test("tiers come from the tables when the copy has none", () => {
  eq(topRange("26-39 to 44-66 (T1 ilvl 75)"), [35, 52.5]);
  eq(topRange("170-179 (T1 ilvl 82); hybrid"), [170, 179]);
  eq(topRange("+4 (verify) (T1 ilvl 81)"), [4, 4]);
  eq(topRange("1H 88-101 to 133-154 / 2H 123-143 to 187-216 (ilvl 81)"), [110.5, 127.5]);
  eq(topRange("1H 88-101 to 133-154 / 2H 123-143 to 187-216", true), [155, 179.5]);
  const pool = pools["weapon.twosword"];
  eq(tierFromPool("stat_1940865751", 50, pool), { tier: 1, range: [46, 68.5], top: [46, 68.5] });
  eq(tierFromPool("stat_1940865751", 40, pool)?.tier, 2);
  const ring = parse(RING);
  ok(poolFor(ring, pools, bases) === pools.ring, "rings use the ring pool");
});

Deno.test("appraise: price mods at their tier, pDPS, open affixes", () => {
  const ap = appraise(parse(MACE), table, pools, bases)!;
  eq(ap.tops.map((t) => [t.pm.key, t.tier]), [["stat_1509134228", 1], ["stat_1940865751", 2], ["stat_210067635", 1]]);
  eq(Math.round(ap.pdps), 462);
  eq(ap.open, { prefixes: 1, suffixes: 1 });
  ok(ap.craftBase, "T1 mods, open affixes and item level 81 make a crafting base");
  ok(ap.grade >= 1, "a crafting base is worth a look");
  // A life-and-resistance ring is filler.
  const ring = appraise(parse(RING), table, pools, bases)!;
  ok(ring.grade <= 1, `ring grade ${ring.grade}`);
  eq(appraise(parse(MACE.replace("Rarity: Rare", "Rarity: Magic")), table, pools, bases), null);
});

Deno.test("Part 1: minimums follow the tier, and each step loosens the search", () => {
  const item = parse(MACE), ap = appraise(item, table, pools, bases)!;
  // max(bottom of tier, roll - 10% of the tier's width)
  eq(minFor(ap.tops[0], false), 171.1);
  eq(minFor(ap.tops[0], true), 137.6);
  const q0 = buildQuery(item, ap, 0);
  // deno-lint-ignore no-explicit-any
  const f = q0.query.filters as any;
  eq(q0.query.status, { option: "securable" });
  eq(f.type_filters.filters, { category: { option: "weapon.onemace" }, rarity: { option: "rare" }, ilvl: { min: 81 } });
  eq(f.equipment_filters.filters.pdps, { min: 424 });
  eq(f.misc_filters.filters.corrupted, { option: "false" });
  eq(f.trade_filters.filters, { indexed: { option: "1week" }, collapse: { option: "true" } });
  ok(!("type" in q0.query), "martial weapons search the whole class: pDPS stands for the base");
  // pDPS covers %phys and flat phys; attack speed and the open prefix stay.
  eq(stat(q0, "explicit.stat_1509134228"), undefined);
  eq(stat(q0, "explicit.stat_210067635"), { id: "explicit.stat_210067635", value: { min: 26 } });
  eq(stat(q0, "pseudo.pseudo_number_of_empty_prefix_mods"), { id: "pseudo.pseudo_number_of_empty_prefix_mods", value: { min: 1 } });
  eq(q0.sort, { price: "asc" });
  const q2 = buildQuery(item, ap, 2);
  eq(q2.query.status, { option: "available" });
  // deno-lint-ignore no-explicit-any
  eq((q2.query.filters as any).trade_filters.filters.indexed, { option: "2weeks" });
  eq(stat(q2, "pseudo.pseudo_number_of_empty_prefix_mods"), undefined);

  // Rings: resistances count as one, with the base left open.
  const ring = parse(RING), rq = buildQuery(ring, appraise(ring, table, pools, bases)!, 0);
  // deno-lint-ignore no-explicit-any
  const res = (rq.query.stats as any[]).find((g) => g.type === "count");
  eq(res.value, { min: 2 });
  eq(res.filters.map((x: { id: string }) => x.id), ["explicit.stat_3372524247", "explicit.stat_4220027924", "explicit.stat_1671376347"]);
  eq(res.filters[0].value, { min: 26 });
  ok(!("type" in rq.query), "jewellery searches every base");
});

const rates = { div: 300, toEx: (c: string) => ({ exalted: 1, divine: 300, chaos: 0.05 })[c] ?? null };

Deno.test("Part 2: listings from a real fetch", () => {
  const ls = fetchSample.result.map((r: unknown) => readListing(r, rates.toEx));
  eq(ls.map((l: Listing) => [l.ex, l.buyout, l.ilvl, Math.round(l.pdps)]), [[1, true, 80, 223], [1, true, 81, 267], [1, true, 79, 287]]);
  eq(ls[0].lines[0], { key: "stat_1509134228", value: 125, tier: "P4", text: "125% increased Physical Damage" });
  // A hybrid and a plain %phys add up on one line, with both tiers.
  eq(ls[1].lines[0].tier, "P2+P7");
  eq(readListing({ ...fetchSample.result[0], listing: { ...fetchSample.result[0].listing, price: { amount: 3, currency: "gold-coin" } } }, rates.toEx), null);
});

const at = Date.parse("2026-12-22T00:00:00Z");
function fake(ex: number, account: string, o: Partial<Listing> = {}): Listing {
  return { id: crypto.randomUUID(), ex, amount: ex, currency: "exalted", at: at - 3600_000, account, buyout: true, lines: [], pdps: 0, def: { ar: 0, ev: 0, es: 0 }, ilvl: 80, ...o };
}

Deno.test("cleaning: sellers, price fixers, stale, outliers, bait", () => {
  const ls = [
    ...[10, 11, 12, 13, 14, 15, 16, 18].map((p, i) => fake(p, `a${i}`)),
    fake(20, "a0"), fake(21, "a0"), // third from one seller
    fake(5, "fix"), fake(5, "fix"), fake(5.2, "fix"), // holding the price down
    fake(9, "old", { at: at - 20 * 86400_000 }),
    fake(900, "moon"),
  ];
  const { kept, dropped, fixers } = clean(ls, at);
  eq(fixers, 1);
  const why = Object.fromEntries(dropped.map((d) => [`${d.listing.account}:${d.listing.ex}`, d.why]));
  eq(why["a0:21"], "third from one seller");
  eq(why["fix:5.2"], "same seller, many at one low price");
  eq(why["old:9"], "listed over two weeks ago");
  eq(why["moon:900"], "far from the rest");
  eq(kept.map((l) => l.ex), [10, 11, 12, 13, 14, 15, 16, 18, 20]);
  // A whisper listing far under the rest is bait.
  const bait = clean([fake(1, "w", { buyout: false }), fake(10, "x"), fake(11, "y")], at);
  eq(bait.kept.map((l) => l.ex), [10, 11]);
});

Deno.test("estimate: a quick-sale price at the low end, with a confidence", () => {
  const ls = [10, 11, 12, 13, 14, 15, 16, 18].map((p, i) => fake(p, `a${i}`));
  // As good as these: undercut the cheapest of them.
  const same = estimate(ls, 2, () => 2, at)!;
  eq([same.ex, same.low, same.high], [10, 10, 13]);
  // Better than all of them lifts the price a little, never by the score ratio alone.
  const better = estimate(ls, 5.5, () => 2.5, at)!;
  eq([better.ex, better.high], [13.75, 16.25]);
  ok(estimate(ls, 5.5, () => 2.5, at, 2)!.ex === 11, "a loosened search doesn't lift the price at all");
  eq([ratioFor(9, 0), ratioFor(9, 0, 1), ratioFor(0, 9)], [1.25, 1, 0.5]);
  eq(confidence({ n: 8, step: 0, low: 10, high: 15, buyoutShare: 1, fixers: 0 }), "High");
  eq(confidence({ n: 5, step: 2, low: 10, high: 15, buyoutShare: 1, fixers: 0 }), "Medium");
  eq(confidence({ n: 8, step: 3, low: 2, high: 20, buyoutShare: 0.2, fixers: 1 }), "Low");
  eq(confidence({ n: 2, step: 0, low: 10, high: 11, buyoutShare: 1, fixers: 0 }), "Low");
  eq([band(4.9, 300), band(5, 300), band(299, 300), band(300, 300), band(1e6, null)], ["quiet", "list", "list", "divine", "list"]);
});

Deno.test("scores: the same sum for the item and each listing", () => {
  const item = parse(MACE), cls = table["weapon.onemace"], best = bestRolls(item, table, undefined);
  eq(best.get("stat_1509134228"), 179);
  // On martial weapons pDPS stands in for %phys, flat phys and attack speed.
  const s = score(cls, best, [{ key: "stat_1509134228", value: 179 }], 400, { ar: 0, ev: 0, es: 0 });
  eq(s, 2);
});

/** Stands in for the trade site: answers from the saved fixtures, and counts what it was asked. */
function market(totals: number[], room = { searches: 30, fetches: 50, wait: 0 }) {
  const asked: unknown[] = [], fetched: string[][] = [];
  const m: Market = {
    room: (keep = 0) => ({ ...room, searches: Math.max(0, room.searches - keep) }),
    search: (_league: string, body: unknown): Promise<SearchAnswer> => {
      asked.push(body);
      const total = totals[asked.length - 1] ?? 0;
      return Promise.resolve({ ...searchSample, total, result: searchSample.result.slice(0, Math.min(total, 20)) });
    },
    fetch: (ids: string[]) => {
      fetched.push(ids);
      return Promise.resolve(fetchSample.result);
    },
  };
  return { m, asked, fetched };
}

Deno.test("check: loosens when too few come back, at most three searches and two fetches", async () => {
  const item = parse(MACE), ap = appraise(item, table, pools, bases)!, cls = table["weapon.onemace"];
  const best = bestRolls(item, table, poolFor(item, pools, bases));
  // 1 found: jump two steps; 5 found: one more; then stop at three searches.
  const { m, asked, fetched } = market([1, 5, 40]);
  const r = await check(item, ap, cls, best, m, "Conquerors of Wraeclast", rates, at);
  eq(asked.length, 3);
  eq(r.searches!.map((s) => s.step), [0, 2, 3]);
  eq([r.step, r.total, r.state], [3, 40, "done"]);
  eq(fetched.map((f) => f.length), [10, 10]);
  ok(r.notes.some((n) => /thin/.test(n)), "a thin market is said");
  ok(r.link!.startsWith("https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast?q="), r.link!);
  // The fixture's maces ask 1 ex each; this one is better, but two T1 mods with room for more make a crafting base, so its floor holds.
  eq([r.band, r.ex, r.confidence], ["list", 20, "Low"]);

  // Enough at the first step: one search, and only as many fetches as needed.
  const one = market([8]);
  const r1 = await check(item, ap, cls, best, one.m, "Standard", rates, at);
  eq([one.asked.length, one.fetched.length, r1.step], [1, 1, 0]);
});

Deno.test("check: near the rate limit it gives the link instead of searching", async () => {
  const item = parse(MACE), ap = appraise(item, table, pools, bases)!;
  const { m, asked } = market([50], { searches: 2, fetches: 50, wait: 200 });
  const r = await check(item, ap, table["weapon.onemace"], new Map(), m, "Standard", rates, at);
  eq([r.state, asked.length, r.wait], ["busy", 0, 200]);
  ok(!!r.link, "the trade link is offered");
});

Deno.test("Pacer: counts each limit window, and believes the server's count", () => {
  let t = 0;
  const p = new Pacer("5:10:60,30:300:1800", () => t);
  eq(p.room(), 5);
  for (let i = 0; i < 5; i++) p.sent();
  eq(p.room(), 0);
  eq(p.waitMs(), 10_000);
  t = 11_000;
  eq(p.room(), 5);
  // Searches made in the browser count too: the server says 28 of 30.
  p.learn(new Headers({ "x-rate-limit-rules": "Ip", "x-rate-limit-ip": "5:10:60,30:300:1800", "x-rate-limit-ip-state": "1:10:0,28:300:0" }));
  eq(p.room(), 2);
  t = 400_000;
  eq(p.room(), 5);
});

Deno.test("Seller: one check per item for the session; one for you waits for a second copy", async () => {
  const item = parse(MACE), { m, asked } = market([40, 40, 40, 40]);
  let changes = 0;
  const seller = new Seller({ ...m, league: () => Promise.resolve("Standard") }, table, pools, bases, null, () => changes++);
  const ctx = { forYou: false, league: "Standard", ...rates };
  await seller.consider("a", item, ctx);
  await seller.consider("a", item, ctx); // copied again: no new search
  eq([asked.length, seller.peek("a")?.state], [1, "done"]);
  // Something for you that doesn't look valuable isn't searched until it's copied again.
  const ring = parse(RING);
  await seller.consider("b", ring, { ...ctx, forYou: true });
  eq([asked.length, seller.peek("b")?.state], [1, "skipped"]);
  await seller.consider("b", ring, { ...ctx, forYou: true });
  eq([asked.length, seller.peek("b")?.state], [2, "done"]);
  ok(changes >= 4, "the page hears of each change");
  eq(seller.appraise({ ...item, mirrored: true }), null);
});

const live = load("tests/fixtures/trade2_mace_live.json");
/** Plays back the live answers for the MACE check of 2026-12-21. */
function replay() {
  let i = 0, j = 0;
  const m: Market = {
    room: () => ({ searches: 30, fetches: 50, wait: 0 }),
    search: () => Promise.resolve(live.searches[i++].answer),
    fetch: () => Promise.resolve(live.fetches[j++] ?? []),
  };
  return m;
}

Deno.test("regression: the live Crown Mace check isn't inflated (was 48.8 div from asks of 4 to 60)", async () => {
  const item = parse(MACE), ap = appraise(item, table, pools, bases)!;
  const div = live.div, toEx = (c: string) => ({ exalted: 1, divine: div, chaos: live.chaos })[c] ?? null;
  const r = await check(item, ap, table["weapon.onemace"], bestRolls(item, table, poolFor(item, pools, bases)), replay(), "L", { div, toEx }, live.at);
  // 1 found at the precise search, so it loosened to step 2 and found 15.
  eq([r.searches!.map((s) => [s.step, s.total]), r.step], [[[0, 1], [2, 15]], 2]);
  const asks = r.rows!.map((x) => x.ex / div);
  eq(Math.round(Math.min(...asks)), 4);
  // List near the cheapest close match: at most twice it, and under the cheapest one as good (12 div).
  ok(r.ex! / div <= 8 + 1e-9 && r.ex! / div >= 4, `list at ${r.ex! / div} div`);
  ok(r.low! / div <= 4 + 1e-9, `low ${r.low! / div}`);
  ok(r.high! / div < 40, `high ${r.high! / div}`);
  eq(r.band, "divine");
  ok(r.confidence !== "High", "a loosened, wide market isn't High confidence");
  // The +3/+4 melee-level maces at 696 and 1500 div are a different item: shown, not counted.
  ok(r.rows!.filter((x) => x.ex / div > 600).every((x) => x.dropped === "much better than yours"), "far better ones left out");
  // Nothing is adjusted above its ask once the search was loosened.
  ok(r.rows!.every((x) => x.adjusted <= x.ex + 1e-9), "loosening never lifts a listing's price");
});

Deno.test("estimate never sits far above the cheapest close listing, whatever the scores", () => {
  // A cheap listing, then a run of dear ones: the dear ones can't drag the price up.
  const ls = [4, 30, 40, 50, 60, 70, 80, 90].map((p, i) => fake(p, `s${i}`));
  for (const [item, each] of [[2, 0.2], [2, 2], [10, 1], [1, 10]] as const) {
    const e = estimate(ls, item, () => each, at)!;
    const cheapest = Math.min(...e.rows.filter((r) => r.close).map((r) => r.adjusted));
    ok(e.ex <= 2 * cheapest + 1e-9 && e.low <= e.ex && e.ex <= e.high, `${item}/${each}: ${e.ex} vs ${cheapest}`);
  }
});

Deno.test("band edges: 5 ex and a divine", () => {
  eq([band(4.99, 300), band(5, 300), band(299.9, 300), band(300, 300)], ["quiet", "list", "list", "divine"]);
  // No divine rate: never says divine.
  eq(band(5000, null), "list");
});

Deno.test("Seller: two quick copies of one item search once; checks of two items never overlap", async () => {
  const item = parse(MACE), { m, asked } = market([40, 40, 40]);
  let busy = 0, most = 0;
  const slow: Market = {
    ...m,
    search: async (l, b) => {
      most = Math.max(most, ++busy);
      await new Promise((r) => setTimeout(r, 5));
      busy--;
      return m.search(l, b);
    },
  };
  const seller = new Seller({ ...slow, league: () => new Promise((r) => setTimeout(() => r("Standard"), 5)) }, table, pools, bases, null, () => {});
  const ctx = { forYou: false, league: "Standard", ...rates };
  await Promise.all([seller.consider("a", item, ctx), seller.consider("a", item, ctx), seller.consider("b", item, ctx)]);
  eq([asked.length, most], [2, 1]);
});

Deno.test("Pacer: holding searches back never shuts a window smaller than the reserve", () => {
  let t = 0;
  const p = new Pacer("5:10:60,15:60:300", () => t);
  eq([p.room(2), p.room(6)], [3, 5]); // not 5 - 6: an unpromising item could never be searched
  for (let i = 0; i < 9; i++) p.sent();
  t = 11_000;
  eq([p.room(), p.room(6)], [5, 0]); // 9 of 15 this minute: the last 6 are kept
});

Deno.test("Pacer: every rule in the answer counts", () => {
  const p = new Pacer("5:10:60", () => 0);
  p.learn(new Headers({
    "x-rate-limit-rules": "Ip,Client",
    "x-rate-limit-ip": "5:10:60,30:300:1800",
    "x-rate-limit-ip-state": "1:10:0,3:300:0",
    "x-rate-limit-client": "8:10:60",
    "x-rate-limit-client-state": "7:10:0",
  }));
  eq(p.room(), 1);
});

Deno.test("check: the trade site down or refusing gives the link, not a crash", async () => {
  const item = parse(MACE), ap = appraise(item, table, pools, bases)!;
  for (const message of ["HTTP 429, backing off", "HTTP 503, backing off", "The trade site didn't answer"]) {
    const down: Market = { room: () => ({ searches: 30, fetches: 50, wait: 0 }), search: () => Promise.reject(new Error(message)), fetch: () => Promise.resolve([]) };
    const r = await check(item, ap, table["weapon.onemace"], new Map(), down, "Standard", rates, at);
    eq([r.state, r.message, r.searches!.length], ["error", message, 1]);
    ok(r.link!.includes("/trade2/search/poe2/Standard?q="), "the link is offered");
  }
  // Searched fine, but the fetch failed.
  const { m } = market([12]);
  const r = await check(item, ap, table["weapon.onemace"], new Map(), { ...m, fetch: () => Promise.reject(new Error("HTTP 429, backing off")) }, "Standard", rates, at);
  eq([r.state, !!r.link], ["error", true]);
});

const ROSARY = (level: string) => `Item Class: Amulets
Rarity: Rare
Oblivion Rosary
Bloodstone Amulet
--------
Requires: Level 32
--------
Item Level: 67
--------
{ Implicit Modifier — Life }
+31(30-40) to maximum Life
--------
{ Prefix Modifier "Hale" (Tier: 3) — Life }
3(3-4)% increased maximum Life
{ Suffix Modifier "of Snares" (Tier: 2) }
${level}
{ Suffix Modifier "of Expertise" (Tier: 4) — Caster, Speed }
16(15-16)% increased Cast Speed
`;

Deno.test("+2 levels on an amulet set its price, traps included", async () => {
  const item = parse(ROSARY("+2 to Level of all Trap Skills")), ap = appraise(item, table, pools, bases)!;
  eq([ap.grade, item.unread], [1, undefined]);
  const { m, asked } = market([40]);
  await check(item, ap, table["accessory.amulet"], new Map(), m, "Standard", rates, at);
  // deno-lint-ignore no-explicit-any
  eq((asked[0] as any).query.stats[0].filters, [{ id: "explicit.stat_239953100", value: { min: 1.8 } }]);
});

Deno.test("a mod the app doesn't know gives no price, and no search", async () => {
  const item = parse(ROSARY("+2 to Level of all Brand New Skills")), ap = appraise(item, table, pools, bases)!;
  const { m, asked } = market([40]);
  const r = await check(item, ap, table["accessory.amulet"], new Map(), m, "Standard", rates, at);
  eq([r.unread, r.ex, r.n, asked.length], [["+2 to Level of all Brand New Skills"], undefined, 0, 0]);
});

const VENTOR = `Item Class: Rings
Rarity: Unique
Ventor's Gamble
Gold Ring
--------
Requires: Level 64
--------
Item Level: 73
--------
{ Implicit Modifier }
15(6-15)% increased Rarity of Items found
--------
{ Unique Modifier — Life }
+51(0-80) to maximum Life
{ Unique Modifier }
+3(0-20) to Spirit
{ Unique Modifier }
13(-25-25)% reduced Rarity of Items found
{ Unique Modifier — Elemental, Fire, Resistance }
-39(-40-40)% to Fire Resistance
{ Unique Modifier — Elemental, Cold, Resistance }
-22(-40-40)% to Cold Resistance
{ Unique Modifier — Elemental, Lightning, Resistance }
-4(-40-40)% to Lightning Resistance
`;

Deno.test("uniques: checked when the rolls vary, the price jumped, or there is none", () => {
  const i = parse(VENTOR);
  eq(i.mods.length, 7);
  eq(uniqueDoubts(i, { ex: 11 }).length, 1);
  eq(uniqueDoubts(i, { ex: 11, usual: 4 }).length, 2);
  eq(uniqueDoubts(i, { ex: 0.2 }), []);
  eq(uniqueDoubts(parse(MACE), { ex: null }), []);
  // The worst rolls set no floor, bad ones a low one, and the whole search stays in budget.
  const q = JSON.stringify(uniqueQuery(i, 5).body);
  ok(!q.includes("stat_3372524247"), "fire at its worst isn't asked for");
  ok(uniqueQuery(i, 5).body.query.stats.flatMap((x) => (x as { filters: unknown[] }).filters).length <= 5, q);
});

Deno.test("uniques: priced from copies like it, else from any copy with low confidence", async () => {
  const i = parse(VENTOR), one = market([20, 20]);
  const r = await checkUnique(i, ["x"], one.m, "Standard", rates, at);
  eq([r.state, r.unique, one.asked.length, r.stepText], ["done", true, 2, "rolls at least about as good as yours"]);
  ok(r.ex! >= r.low! && r.ex! <= r.high!, JSON.stringify([r.low, r.ex, r.high]));
  const none = market([0, 20]);
  const n = await checkUnique(i, ["x"], none.m, "Standard", rates, at);
  eq([none.asked.length, n.n! > 0 && n.confidence, n.stepText], [2, "Low", "any rolls"]);
  ok(n.notes.some((x) => /may be worth more/.test(x)), n.notes.join());
  const full = market([20], { searches: 1, fetches: 50, wait: 40 });
  eq((await checkUnique(i, ["x"], full.m, "Standard", rates, at)).state, "busy");
});

Deno.test("uniques: a search refused as too complex is asked again with fewer rolls", async () => {
  const one = market([20, 20, 20]), search = one.m.search;
  let refused = 0;
  one.m.search = (l, b) => refused++ ? search(l, b) : Promise.reject(new Error("HTTP 400: Query is too complex."));
  const r = await checkUnique(parse(VENTOR), ["x"], one.m, "Standard", rates, at);
  eq([r.state, r.searches!.length], ["done", 3]);
});

Deno.test("uniques: if the second search fails, the first answer still stands", async () => {
  const one = market([20]), search = one.m.search;
  let n = 0;
  one.m.search = (l, b) => n++ ? Promise.reject(new Error("HTTP 503")) : search(l, b);
  const r = await checkUnique(parse(VENTOR), ["x"], one.m, "Standard", rates, at);
  eq([r.state, r.n! > 0, r.ex! > 0], ["done", true, true]);
});

const JEWEL = `Item Class: Jewels
Rarity: Rare
Sol Essence
Sapphire
--------
Item Level: 74
--------
{ Prefix Modifier "Chilling" (Tier: 1) — Damage, Elemental, Cold }
10(8-12)% increased Cold Damage
{ Prefix Modifier "Mystic" (Tier: 1) — Damage, Caster }
10(8-12)% increased Spell Damage
{ Suffix Modifier "of Shocking" (Tier: 1) — Elemental, Lightning, Ailment }
12(12-18)% increased chance to Shock
{ Suffix Modifier "of Energy" (Tier: 1) — Mana }
12(8-12)% increased Mana Regeneration Rate
`;
const jewelKeys = ["stat_3291658075", "stat_2974417149", "stat_293638271", "stat_789117908"];

Deno.test("regression: a jewel is searched by its own mods, not as any rare jewel (was 1 ex, High)", async () => {
  const item = parse(JEWEL), ap = appraise(item, table, pools, bases)!;
  const q = buildQuery(item, ap, 0);
  // deno-lint-ignore no-explicit-any
  const group = q.query.stats as any;
  eq(group[0].filters.map((f: { id: string }) => f.id), jewelKeys.map((k) => `explicit.${k}`));
  eq(group[0].type, "and");
  // deno-lint-ignore no-explicit-any
  eq((buildQuery(item, ap, 2).query.stats as any)[0].value, { min: 3 });
  const listing = (ex: number, i: number) => ({
    id: `${i}`,
    listing: { indexed: new Date().toISOString(), account: { name: `a${i}` }, fee: 1, price: { amount: ex, currency: "exalted" } },
    item: { ilvl: 70, explicitMods: jewelKeys.map((k) => ({ hash: `explicit.${k}`, description: "10% increased" })) },
  });
  const asked: number[] = [], totals = [3, 4]; // a few at its exact rolls can all be wild asks
  const market: Market = {
    room: () => ({ searches: 10, fetches: 10, wait: 0 }),
    search: () => {
      const total = totals[asked.length];
      asked.push(total);
      return Promise.resolve({ id: "x", total, result: ["1", "2", "3", "4"].slice(0, total) } as SearchAnswer);
    },
    fetch: (ids) => Promise.resolve(ids.map((id) => listing([4, 5, 11, 12][Number(id) - 1], Number(id)))),
  };
  const r = await check(item, ap, table.jewel, bestRolls(item, table, undefined), market, "L", { div: 300, toEx: () => 1 });
  eq(asked, [3, 4]); // any roll of the same mods before giving one up
  ok(r.ex! >= 3.5 && r.ex! <= 6, `price ${r.ex}`);
  eq(r.stepText, "all of its mods at any roll of their tier");
});

Deno.test("no rare is ever priced by a search without filters", () => {
  const amulet = parse(`Item Class: Amulets
Rarity: Rare
Oblivion Rosary
Azure Amulet
--------
Item Level: 60
--------
+31 to maximum Life
2.8 Life Regeneration per second
`);
  for (const item of [amulet, parse(JEWEL)]) {
    const ap = appraise(item, table, pools, bases)!;
    // deno-lint-ignore no-explicit-any
    for (const step of [0, 1, 2, 3]) ok((buildQuery(item, ap, step).query.stats as any)[0].filters.length > 0, `${item.name} step ${step}`);
  }
});

Deno.test("regression: tier 3 Spirit on a chest is searched for (was priced as any chest with its evasion)", () => {
  const item = parse(`Item Class: Body Armours
Rarity: Rare
Hypnotic Ward
Rambler Jacket
--------
Evasion Rating: 349 (augmented)
Energy Shield: 111 (augmented)
--------
Requires: Level 70, 67 Dex, 67 Int
--------
Item Level: 74
--------
+101 to Evasion Rating
+35 to maximum Energy Shield
+53 to Spirit
+9% to Fire Resistance
65 to 134 Physical Thorns damage
`);
  const ap = appraise(item, table, pools, bases)!;
  const spirit = stat(buildQuery(item, ap, 0), "explicit.stat_2704225257");
  ok(spirit?.value.min > 50 && spirit.value.min <= 53, `Spirit filter: ${JSON.stringify(spirit)}`);
});

const NAILS = `Item Class: Gloves
Rarity: Rare
Cataclysm Nails
Furtive Wraps
--------
Quality: +19% (augmented)
Evasion Rating: 289 (augmented)
Energy Shield: 94 (augmented)
--------
Requires: Level 59, 37 Dex, 37 Int
--------
Item Level: 76
--------
{ Prefix Modifier "Cherub's" (Tier: 1) — Defences }
+74(65-78) to Evasion Rating
+25(22-25) to maximum Energy Shield
{ Prefix Modifier "Ephemeral" (Tier: 3) — Defences }
71(68-79)% increased Evasion and Energy Shield
{ Prefix Modifier "Rotund" (Tier: 3) — Life }
+106(100-119) to maximum Life
{ Suffix Modifier "of the Prodigy" (Tier: 1) — Attribute }
+33(31-33) to Intelligence
--------
Corrupted
`;

Deno.test("regression: half a hybrid isn't a top mod, and a good life roll is searched for (gloves said 196 ex)", async () => {
  const item = parse(NAILS), ap = appraise(item, table, pools, bases)!;
  eq(ap.tops.map((t) => t.mod.text), []);
  const q = buildQuery(item, ap, 0);
  ok(!JSON.stringify(q).includes("stat_4052037485"), "flat energy shield is already in the defences");
  ok(stat(q, "explicit.stat_3299347043")?.value.min >= 100, "life is searched for");
  // Few at first: the third and last search is the broadest.
  const { m, asked } = market([3, 3, 40]);
  const r = await check(item, ap, table["armour.gloves"], bestRolls(item, table, poolFor(item, pools, bases)), m, "L", rates, at);
  eq([asked.length, r.searches!.map((s) => s.step)], [3, [0, 1, 3]]);
});

Deno.test("regression: a few listings that disagree wildly give no price", async () => {
  const item = parse(NAILS), ap = appraise(item, table, pools, bases)!;
  const asks = [98.1, 367.5, 1102.4, 7349.5, 9186.9];
  const few: Market = {
    room: () => ({ searches: 10, fetches: 10, wait: 0 }),
    search: () => Promise.resolve({ id: "x", total: 5, result: asks.map((_, i) => `${i}`) } as SearchAnswer),
    fetch: (ids) => Promise.resolve(ids.map((id) => ({
      id, item: { ilvl: 80, explicitMods: [] },
      listing: { indexed: new Date(at - 3600_000).toISOString(), account: { name: id }, fee: 1, price: { amount: asks[Number(id)], currency: "exalted" } },
    }))),
  };
  const r = await check(item, ap, table["armour.gloves"], bestRolls(item, table, poolFor(item, pools, bases)), few, "L", { div: 367, toEx: () => 1 }, at);
  eq([r.state, r.ex, r.band, r.n, r.rows!.length], ["done", undefined, undefined, 0, 5]);
  ok(r.notes.some((n) => /no fair price/.test(n)), r.notes.join());
});

const GYRE = `Item Class: Rings
Rarity: Rare
Sol Gyre
Topaz Ring
--------
Requires: Level 43
--------
Item Level: 81
--------
{ Implicit Modifier — Elemental, Lightning, Resistance }
+27(20-30)% to Lightning Resistance
--------
{ Prefix Modifier "Virile" (Tier: 1) — Life }
+130(120-139) to maximum Life
{ Suffix Modifier "of Radiance" (Tier: 1) — Mana }
22(18-22)% increased Mana Regeneration Rate
15% increased Light Radius
{ Suffix Modifier "of the Walrus" (Tier: 4) — Elemental, Cold, Resistance }
+27(26-30)% to Cold Resistance
{ Suffix Modifier "of Sortilege" (Tier: 2) — Caster, Speed }
18(17-18)% increased Cast Speed
`;

Deno.test("regression: plenty of open-affix listings beat the crafting-base guess (ring said 10 ex, High, from asks of 1 to 5)", async () => {
  const item = parse(GYRE), ap = appraise(item, table, pools, bases)!;
  ok(ap.craftBase, "an open prefix beside top mods");
  const asks = [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 5];
  const market = (n: number): Market => ({
    room: () => ({ searches: 10, fetches: 10, wait: 0 }),
    search: () => Promise.resolve({ id: "x", total: n, result: asks.slice(0, n).map((_, i) => `${i}`) } as SearchAnswer),
    fetch: (ids) => Promise.resolve(ids.map((id) => ({
      id, item: { ilvl: 81, explicitMods: [{ description: "+131 to maximum Life", hash: "stat.explicit.stat_3299347043" }, { description: "18% increased Cast Speed", hash: "stat.explicit.stat_2891184298" }] },
      listing: { indexed: new Date(at - 20 * 3600_000).toISOString(), account: { name: id }, fee: 1, price: { amount: asks[Number(id)], currency: "exalted" } },
    }))),
  });
  const run = (n: number) => check(item, ap, table["accessory.ring"], bestRolls(item, table, poolFor(item, pools, bases)), market(n), "L", rates, at);
  const r = await run(1278);
  ok(r.ex! <= 2, `${r.ex} ex`);
  eq(r.band, "quiet");
  ok(!r.notes.some((n) => /crafting base/.test(n)), r.notes.join());
  // Too few to go by: the guess may stand, but never with confidence.
  const thin = await run(3);
  ok(thin.confidence === "Low", `${thin.confidence}`);
});

Deno.test("regression: a whole market from 1 to 379 ex gives no price (a jewel said 1 ex, Medium)", async () => {
  const item = parse(NAILS), ap = appraise(item, table, pools, bases)!;
  const asks = [1, 2, 27.1, 27.1, 108.3, 135.3, 351.9, 379];
  const m: Market = {
    room: () => ({ searches: 10, fetches: 10, wait: 0 }),
    search: () => Promise.resolve({ id: "x", total: 8, result: asks.map((_, i) => `${i}`) } as SearchAnswer),
    fetch: (ids) => Promise.resolve(ids.map((id) => ({
      id, item: { ilvl: 80, explicitMods: [] },
      listing: { indexed: new Date(at - 3600_000).toISOString(), account: { name: id }, fee: 1, price: { amount: asks[Number(id)], currency: "exalted" } },
    }))),
  };
  const r = await check(item, ap, table["armour.gloves"], bestRolls(item, table, poolFor(item, pools, bases)), m, "L", { div: 352, toEx: () => 1 }, at);
  eq([r.state, r.ex, r.band, r.confidence], ["done", undefined, undefined, "Low"]);
});
