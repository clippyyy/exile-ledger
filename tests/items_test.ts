import { parseItem } from "../src/items.ts";
import { buildPrices, CHAOS, DIVINE, EXALTED } from "../src/exchange.ts";
import { matchBuild, readBuild } from "../src/build.ts";
import { jumped, parseUniques } from "../src/uniques.ts";
// @ts-types="./trade.d.ts"
import { targetUrl, tradeUrl } from "../web/trade.js";

const root = new URL("../", import.meta.url);
const load = (f: string) => JSON.parse(Deno.readTextFileSync(new URL(f, root)));
const stats = load("data/stats.json"),
  gear = load("data/equipment.json"),
  names = load("data/items.json");
const equipment = Object.keys(gear);
const parse = (t: string) => parseItem(t, stats, equipment)!;
function eq(a: unknown, b: unknown) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`got ${x}\nwant ${y}`);
}

const RARE = `Item Class: Bows
Rarity: Rare
Oblivion Strike
Rider Bow
--------
Physical Damage: 36-61
Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 51, 103 (augmented) Dex
--------
Item Level: 80
--------
{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
Adds 5(1-5) to 82(62-89) Lightning Damage
{ Suffix Modifier "of Radiance" (Tier: 1) — Attack }
+57(41-60) to Accuracy Rating
15% increased Light Radius
`;

Deno.test("rare with detailed mods", () => {
  const i = parse(RARE);
  eq([i.rarity, i.name, i.base, i.category, i.itemLevel], [
    "Rare",
    "Oblivion Strike",
    "Rider Bow",
    "weapon.bow",
    80,
  ]);
  eq(i.mods.map((m) => m.value), [43.5, 57, 15]);
  eq(i.mods[1].ids, ["explicit.stat_691932474"]); // the weapon-only accuracy stat
});

Deno.test("accuracy on a ring is the global stat; plain copy with mod tags", () => {
  const i = parse(`Item Class: Rings
Rarity: Rare
Rune Loop
Prismatic Ring
--------
Requires: Level 45
--------
Item Level: 79
--------
+8% to all Elemental Resistances (implicit)
--------
+120 to Accuracy Rating
+15% to Cold Resistance (fractured)
12% increased Mana Regeneration Rate
--------
Corrupted`);
  eq(i.mods.map((m) => m.type), ["implicit", "explicit", "fractured", "explicit"]);
  eq(i.mods[1].ids, ["explicit.stat_803737631"]);
  eq(i.corrupted, true);
});

Deno.test("magic item base type", () => {
  const i = parse(`Item Class: Two Hand Maces
Rarity: Magic
Crackling Temple Maul of the Brute
--------
Item Level: 32
--------
Adds 1 to 50 Lightning Damage
+8 to Strength`);
  eq([i.base, i.mods.length], ["Temple Maul", 2]);
});

Deno.test("currency stack with thousands separators", () => {
  const i = parse(
    "Item Class: Stackable Currency\r\nRarity: Currency\r\nExalted Orb\r\n--------\r\nStack Size: 1,234/20\r\n--------\r\nAdds a modifier\r\n",
  );
  eq([i.name, i.stack, i.mods.length], ["Exalted Orb", 1234, 0]);
});

Deno.test("unidentified unique and superior base", () => {
  eq(
    parse(
      "Item Class: Foci\nRarity: Unique\nCrystal Focus\n--------\nItem Level: 81\n--------\nUnidentified",
    ).identified,
    false,
  );
  eq(
    parse("Item Class: Helmets\nRarity: Normal\nSuperior Divine Crown\n--------\nItem Level: 81")
      .base,
    "Divine Crown",
  );
});

Deno.test("rejects anything else", () => {
  for (
    const t of [
      "",
      "hunter2",
      "Item Class: ",
      "Item Class: Rings\nRarity: Rare",
      "Item Class: X\n" + "a".repeat(20000),
    ]
  ) {
    eq(parseItem(t, stats, equipment), null);
  }
  eq(parse("Item Class: __proto__\nRarity: Normal\nconstructor").category, null);
});

Deno.test("price is volume weighted and converts through divine", () => {
  const M = "Metadata/Mirror", W = "Metadata/Wisdom";
  const hour = (d: number) => ({
    L: [[DIVINE, EXALTED, 10, 10 * d], [M, DIVINE, 2, 100], [W, EXALTED, 3000, 30]] as [
      string,
      string,
      number,
      number,
    ][],
  });
  const p = buildPrices([[0, hour(100)], [3600, hour(200)]], "L");
  eq(p.get(DIVINE)!.ex, 150);
  eq(p.get(M)!.ex, (100 * 100 + 100 * 200) / 4);
  eq(p.get(W)!.ex, 0.01);
  eq([p.get(M)!.thin, p.get(W)!.thin, p.get(W)!.history], [false, false, [0.01, 0.01]]);
  eq(p.has(EXALTED), false);
  eq(p.get(M)!.paid, [{ currency: "div", share: 1, each: 50 }]);
});

Deno.test("one hour of small trades is marked thin", () => {
  const p = buildPrices([[0, { L: [["X", EXALTED, 1, 5]] }]], "L");
  eq([p.get("X")!.ex, p.get("X")!.thin], [5, true]);
});

Deno.test("poe.ninja parsing drops icons from other hosts", () => {
  const l = parseUniques({
    core: { primary: "exalted" },
    lines: [{
      name: "A",
      baseType: "B",
      primaryValue: 3,
      listingCount: 2,
      icon: "https://evil.example/x.png",
    }],
  });
  eq([l[0].value, l[0].unit, l[0].icon], [3, "exalted", ""]);
});

Deno.test("trade link", () => {
  const i = parse(RARE);
  const u = new URL(tradeUrl(i, "Conquerors of Wraeclast", i.mods, 0.15, 2));
  eq(
    u.origin + u.pathname,
    "https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast",
  );
  const q = JSON.parse(u.searchParams.get("q")!).query;
  // The same base unless you widen it: other bases have different damage or defences.
  eq([q.type, q.filters.type_filters.filters], [i.base, { rarity: { option: "nonunique" } }]);
  const wide = JSON.parse(
    new URL(tradeUrl(i, "Standard", i.mods, 0.15, 2, true)).searchParams.get("q")!,
  ).query;
  eq([wide.type, wide.filters.type_filters.filters.category.option], [undefined, "weapon.bow"]);
  eq([q.stats[0].value.min, q.stats[0].filters.length, q.stats[0].filters[2].value.min], [
    2,
    3,
    12.8,
  ]);
});

Deno.test("shows which currency an item is really paid in", () => {
  const J = "Metadata/Jeweller";
  const h = {
    L: [[DIVINE, EXALTED, 10, 400], [J, DIVINE, 30, 60], [J, EXALTED, 10, 600]] as [
      string,
      string,
      number,
      number,
    ][],
  };
  const p = buildPrices([[0, h], [3600, h]], "L").get(J)!;
  eq(p.paid, [{ currency: "div", share: 0.8, each: 2 }, { currency: "ex", share: 0.2, each: 60 }]);
  eq(p.ex, 75);
});

// Same shape as a Mobalytics export.
const id = (name: string) =>
  Object.keys(names).find((k) => names[k][0] === name && k.includes("Gem"))!;
const STAGE = (name: string, extra = {}) =>
  JSON.stringify({
    name: `${name} - [1.0] Test guide`,
    author: "Tester",
    link: "https://example.com/b",
    ascendancy: "Duelist2",
    skills: [{
      id: id("Cyclone"),
      level_interval: [22, 100],
      support_skills: [{ id: id("Gouge") }],
    }],
    inventory_slots: [
      {
        inventory_id: "Weapon1",
        level_interval: [65, 100],
        additional_text:
          "Rider Bow\n1. <b>{Adds 21 to 36 Lightning Damage}\n2. +50 to Accuracy Rating\n3. 20% increased Attack Speed",
      },
      { inventory_id: "Boots1", unique_name: "Birth of Fury" },
    ],
    ...extra,
  });
const build = () => readBuild([STAGE("ACT 1"), "\uFEFF" + STAGE("ACT 2")], names, gear, stats);

Deno.test("build: reads class, stages and wanted mods", () => {
  const b = build();
  eq([b.exile, b.title, b.stages.map((s) => s.name)], ["duelist", "[1.0] Test guide", [
    "ACT 1",
    "ACT 2",
  ]]);
  eq([b.stages[0].slots[0].category, Object.keys(b.stages[0].slots[0].mods).length], [
    "weapon.bow",
    3,
  ]);
});

Deno.test("build: matches gems, uniques and mods, and nothing else", () => {
  const b = build();
  const gem = (n: string) =>
    matchBuild(parse(`Item Class: Support Gems\nRarity: Gem\n${n}\n--------\nx`), b, null);
  eq([gem("Gouge")!.why, gem("Gouge")!.stages, gem("Momentum")], [
    "Your build links this to Cyclone",
    ["ACT 1", "ACT 2"],
    null,
  ]);
  eq(gem("Cyclone")!.level, 22);
  const bow = matchBuild(parse(RARE), b, 0)!;
  eq([bow.why, bow.mods, bow.stages], [
    "Has 2 of the 3 mods your build wants on its weapon: Adds 5 to 82 Lightning Damage, +57 to Accuracy Rating",
    [0, 1],
    ["ACT 1"],
  ]);
  const boots = (n: string) =>
    matchBuild(
      parse(
        `Item Class: Boots\nRarity: Unique\n${n}\nSecured Leggings\n--------\nItem Level: 60\n--------\n+5 to Strength`,
      ),
      b,
      null,
    );
  eq([boots("Birth of Fury")?.why, boots("Wanderlust")], ["Your build uses this unique", null]);
});

Deno.test("build: rejects junk without crashing", () => {
  for (const bad of [["nope"], ["[]"], ["null"], ["{}"], [], "x", null]) {
    let failed = false;
    try {
      readBuild(bad, names, gear, stats);
    } catch {
      failed = true;
    }
    eq(failed, true);
  }
  const odd = readBuild(
    [STAGE("A", {
      link: "javascript:alert(1)",
      ascendancy: 7,
      skills: [null, 3, { id: "__proto__" }],
      inventory_slots: [null, { additional_text: 5 }],
    })],
    names,
    gear,
    stats,
  );
  eq([odd.link, odd.exile, odd.stages[0].gems], ["", "", {}]);
});

const gear1 = (cls: string, base: string, mods: string[], rarity = "Rare") =>
  parse(
    `Item Class: ${cls}\nRarity: ${rarity}\nTest Name\n${base}\n--------\nItem Level: 60\n--------\n${
      mods.join("\n")
    }`,
  );
const slot = (inventory_id: string, additional_text: string) =>
  readBuild(
    [JSON.stringify({ name: "A", inventory_slots: [{ inventory_id, additional_text }] })],
    names,
    gear,
    stats,
  );

Deno.test("build: one shared mod, low rolls and opposite mods don't count", () => {
  const ring = slot("Ring1", "Sapphire Ring\n1. +10 to maximum Life");
  eq(matchBuild(gear1("Rings", "Iron Ring", ["+50 to maximum Life"]), ring, null), null);
  const sword = slot(
    "Weapon1",
    "Bastard Sword\n1. 40% increased Physical Damage\n2. Adds 10 to 20 Physical Damage",
  );
  const two = (a: string, b: string) =>
    matchBuild(gear1("Two Hand Swords", "Greatsword", [a, b]), sword, null)?.mods ?? null;
  eq(two("5% increased Physical Damage", "Adds 1 to 2 Physical Damage"), null);
  eq(two("60% increased Physical Damage", "Adds 9 to 18 Physical Damage"), [0, 1]);
  const fire = slot("Ring1", "Ruby Ring\n1. 18% increased Fire Damage\n2. +30 to maximum Life");
  eq(
    matchBuild(
      gear1("Rings", "Iron Ring", ["18% reduced Fire Damage", "+30 to maximum Life"]),
      fire,
      null,
    ),
    null,
  );
});

Deno.test("build: new, unknown and Runeforged bases", () => {
  const ultra = slot(
    "Weapon1",
    "Ultra Greatsword\n1. 135% increased Physical Damage\n2. 20% increased Attack Speed",
  );
  eq(
    matchBuild(
      gear1("Two Hand Swords", "Greatsword", [
        "120% increased Physical Damage",
        "18% increased Attack Speed",
      ]),
      ultra,
      null,
    )?.mods,
    [0, 1],
  );
  const gloves = slot("Gloves1", "Runeforged Vaal Gloves");
  for (const b of ["Vaal Gloves", "Runeforged Vaal Gloves"]) {
    eq(
      matchBuild(gear1("Gloves", b, ["+5 to Strength"]), gloves, null)?.why,
      "Your build's gloves use this base",
    );
  }
  eq(slot("Boots1", "Brand New Boots").stages[0].slots[0].category, "armour.boots");
  eq(slot("Flask1", "Brand New Flask").stages[0].unread, 1);
});

Deno.test("affix names don't change a mod's type; reduced mods search downwards", () => {
  const i = parse(
    `Item Class: Wands\nRarity: Rare\nDoom Call\nWithered Wand\n--------\nItem Level: 80\n--------\n{ Prefix Modifier "Enchanter's" (Tier: 1) }\n+3 to Level of all Spell Skills\n{ Suffix Modifier "of Runes" (Tier: 1) }\n25% reduced Attribute Requirements`,
  );
  eq(i.mods.map((m) => m.type), ["explicit", "explicit"]);
  const q = JSON.parse(
    new URL(tradeUrl(i, "Standard", [i.mods[1]], 0.2, 1)).searchParams.get("q")!,
  );
  eq(q.query.stats[0].filters[0].value, { max: -20 });
});

Deno.test("a price in divine holds still while the divine rate moves", () => {
  const hour = (d: number) => ({
    L: [[DIVINE, EXALTED, 10, 10 * d], [CHAOS, EXALTED, 100, 200], [CHAOS, DIVINE, 50, 1], [
      "X",
      DIVINE,
      30,
      60,
    ]] as [string, string, number, number][],
  });
  const p = buildPrices([[0, hour(40)], [3600, hour(40)], [7200, hour(100)]], "L");
  const rate = p.get(DIVINE)!.ex;
  eq([rate, p.get("X")!.ex / rate, p.get("X")!.low / rate, p.get("X")!.high / rate], [60, 2, 2, 2]);
  // Divine's own buyers paid in chaos too, without that changing its price.
  eq([p.get(CHAOS)!.ex, p.get(DIVINE)!.paid.map((x) => x.currency)], [2, ["ex", "chaos"]]);
});

Deno.test("build: a base the build names is a hint, not a keeper; the second weapon set is left out", () => {
  // A low rare Moon Dagger from a Khanda build's Early/Mid Endgame stage (copied 2026-12-21).
  const dagger = parse(`Item Class: Daggers
Rarity: Rare
Bramble Needle
Moon Dagger
--------
Physical Damage: 9-20
Fire Damage: 7-15 (fire)
--------
Requires: Level 20
--------
Item Level: 29
--------
Adds 7 to 15 Fire Damage
+86 to Accuracy Rating
+11 to Dexterity
Gain 9 Mana per enemy killed`);
  const main = slot("Weapon1", "Moon Dagger\n1. 60% increased Critical Hit Chance\n2. +3 to Level of all Melee Skills");
  const m = matchBuild(dagger, main, null)!;
  eq([m.why, m.mods, m.baseOnly], ["Your build's weapon uses this base", [], true]);
  // The same slot in the second weapon set doesn't match at all.
  eq(matchBuild(dagger, slot("Weapon2", "Moon Dagger\n1. 60% increased Critical Hit Chance"), null), null);
  // A matched mod pair is a real match, not base only.
  const sword = slot("Weapon1", "Bastard Sword\n1. 40% increased Physical Damage\n2. Adds 10 to 20 Physical Damage");
  eq(matchBuild(gear1("Two Hand Swords", "Bastard Sword", ["60% increased Physical Damage", "Adds 9 to 18 Physical Damage"]), sword, null)?.baseOnly, undefined);
});

Deno.test("a budget counts every currency, not only items priced in exalted", () => {
  const price = (budget?: number) =>
    JSON.parse(new URL(targetUrl({ category: "accessory.amulet", level: 66, mods: [] }, "Standard", budget)).searchParams.get("q")!).query.filters.trade_filters;
  eq(price(40), { filters: { price: { max: 40 } } });
  eq(price(), undefined);
});

Deno.test("poe.ninja: a price that jumped is told from the week's usual one", () => {
  const line = (data: unknown) => parseUniques({ core: { primary: "exalted" }, lines: [{ name: "A", baseType: "B", primaryValue: 11, sparkLine: { data } }] })[0];
  const l = line([0, 19.51, -24.18, -22.65, -49.43, 104.4, 177.6]);
  eq([Math.round(l.usual! * 10) / 10, jumped(11, l.usual)], [4, true]);
  eq(jumped(11, line([0, 2, 5, 3, 6, 8, 10]).usual), false);
  eq([line([0, 50]).usual, line(undefined).usual, line([null, 0, null, 5]).usual], [null, null, null]);
});

Deno.test("a line of a unique the app can't read is reported", () => {
  const i = parse("Item Class: Rings\nRarity: Unique\nX\nGold Ring\n--------\nItem Level: 73\n--------\n{ Unique Modifier }\n+5(1-9) to Something Unheard Of\n--------\nFlavour text.\n");
  eq(i.unread, ["+5 to Something Unheard Of"]);
});

Deno.test("regression: upgrade searches for jewellery have no attribute limits", () => {
  const req = (category: string) =>
    JSON.parse(new URL(targetUrl({ category, level: 80, str: 128, dex: 70, int: 31, mods: [] }, "Standard")).searchParams.get("q")!).query.filters.req_filters.filters;
  for (const c of ["accessory.ring", "accessory.belt", "accessory.amulet"]) eq(req(c), { lvl: { max: 80 } });
  eq(req("armour.gloves"), { lvl: { max: 80 }, str: { max: 128 }, dex: { max: 70 }, int: { max: 31 } });
});
