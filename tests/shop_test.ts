import { clean, readOffer, readPicks, sameLine, Shop } from "../src/shop.ts";

function eq(a: unknown, b: unknown, what = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
const MUST = "Equipment has no Attribute Requirements";
const pick = { id: "vertex", name: "The Vertex", why: "", must: [MUST], searches: [{ label: "Cheapest", query: { name: "The Vertex" } }] };
const mod = (description: string, n: number) => ({ description, hash: `stat.explicit.stat_${n}` });
const listing = (...mods: unknown[]) => ({
  listing: { price: { amount: 20, currency: "chaos" }, account: { name: "SELLER" }, whisper: "SELLER hi" },
  item: { name: "The Vertex", baseType: "Tribal Mask", corrupted: true, icon: "https://web.poecdn.com/x.png", explicitMods: mods },
});
const right = listing(mod("[Equipment] has no [Attributes|Attribute] Requirements", 1), mod("25% increased [Critical|Critical Hit] Chance", 2));
const local = listing(mod("Has no [Attributes|Attribute] Requirements", 3));
const gems = listing(mod("Skill Gems have no [Attributes|Attribute] Requirements", 4));

Deno.test("shop: the trade site's markup is cleaned", () => {
  eq(clean("[Equipment] has no [Attributes|Attribute] Requirements"), MUST);
});
Deno.test("shop: a must-have line has to match in full", () => {
  eq(sameLine(MUST, MUST), true);
  eq(sameLine("Has no Attribute Requirements", MUST), false);
  eq(sameLine("+17% to Chaos Resistance", "+#% to Chaos Resistance"), true);
});
Deno.test("shop: a listing without the must-have line is refused", () => {
  eq(readOffer(local, [MUST], "L"), null);
  eq(readOffer(gems, [MUST], "L"), null);
});
Deno.test("shop: an offer has its price and exact search, and nothing about the seller", () => {
  const o = readOffer(right, [MUST], "L")!;
  eq([o.amount, o.currency, o.lines.map((l) => l.must)], [20, "chaos", [true, false]]);
  if (JSON.stringify(o).includes("SELLER")) throw new Error("the seller got through");
  const q = JSON.parse(new URL(o.link).searchParams.get("q")!);
  eq(q.query.stats[0].filters, [{ id: "explicit.stat_1" }, { id: "explicit.stat_2", value: { min: 25, max: 25 } }]);
});
Deno.test("shop: picks that make no sense are left out", () => {
  eq(readPicks([pick, pick, { ...pick, id: "a b" }, { ...pick, id: "c", must: [] }, { ...pick, id: "d", searches: [] }, null]).map((p) => p.id), ["vertex"]);
  eq(readPicks({}), []);
});

Deno.test("shop: checks share one search, cool down, keep old prices on failure, and remember 'Got it'", async () => {
  const files = new Map([["picks", JSON.stringify([pick])]]);
  const { readTextFile, writeTextFile } = Deno;
  // The tests may only read the project, so files live in memory.
  Deno.readTextFile = (f) => files.has(String(f)) ? Promise.resolve(files.get(String(f))!) : Promise.reject(new Deno.errors.NotFound());
  Deno.writeTextFile = (f, t) => (files.set(String(f), String(t)), Promise.resolve());
  try {
    let searches = 0, fail = false;
    const shop = new Shop("picks", "cache", {
      room: () => ({ searches: 5, fetches: 5, wait: 0 }),
      league: () => Promise.resolve("L"),
      search: () => (searches++, fail ? Promise.reject(new Error("paused")) : Promise.resolve({ id: "q", total: 3, result: ["a", "b"] })),
      fetch: () => Promise.resolve([local, right]),
    });
    const see = async () => (await shop.view((c) => c === "chaos" ? 22 : null)).picks[0];
    eq((await see()).at, null);
    await Promise.all([shop.check("vertex", null, 1e9), shop.check("vertex", null, 1e9)]);
    eq(searches, 1, "two at once:");
    eq((await see()).found[0].offers.map((o) => o.ex), [440]);
    await shop.check("vertex", null, 1e9 + 30_000);
    eq(searches, 1, "cooldown:");
    fail = true;
    await shop.check("vertex", null, 1e9 + 90_000);
    const after = await see();
    eq([after.at, after.found[0].offers.length, after.error], [1e9, 1, "Couldn't check prices: paused"]);
    eq(await shop.check("nope", null), false);
    eq(await shop.setDone("vertex", true), true);
    eq((await see()).done, true);
  } finally {
    Object.assign(Deno, { readTextFile, writeTextFile });
  }
});
