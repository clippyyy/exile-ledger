import { parseItem } from "../src/items.ts";
import { Gear } from "../src/gear.ts";
import { advise } from "../src/craft.ts";
import { buildFilter, signature } from "../src/filter.ts";
import { readLine } from "../src/gamelog.ts";
import { readBuild } from "../src/build.ts";

const root = new URL("../", import.meta.url);
const load = (f: string) => JSON.parse(Deno.readTextFileSync(new URL(f, root)));
const stats = load("data/stats.json"), equipment = load("data/equipment.json"), data = load("data/gear.json");
const parse = (t: string) => parseItem(t, stats, Object.keys(equipment))!;
function eq(a: unknown, b: unknown) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`got ${x}\nwant ${y}`);
}
const TOTALS = { name: "exile", level: 28, fire: 51, cold: 38, lightning: 48, chaos: 4, str: 78, dex: 38, int: 17 };
const fresh = () => {
  const g = new Gear("/nonexistent/x.json", data, stats);
  g.setTotals(TOTALS);
  return g;
};
console.error = () => {}; // saving fails here on purpose
const item = (cls: string, base: string, props: string, req: string, mods: string[], rarity = "Rare") =>
  parse(`Item Class: ${cls}\nRarity: ${rarity}\n${rarity === "Rare" ? "Dire Thing\n" : ""}${base}\n--------\n${props ? props + "\n--------\n" : ""}Requires: ${req}\n--------\nItem Level: 28\n--------\n${mods.join("\n")}\n`);
const sword = (phys: string, aps = "1.25", req = "Level 16, 21 Str, 16 Dex") =>
  item("Two Hand Swords", "Rippled Longsword", `Physical Damage: ${phys} (augmented)\nCritical Hit Chance: 5.00%\nAttacks per Second: ${aps}`, req, ["65% increased Physical Damage"]);
const ring = (...mods: string[]) => item("Rings", "Iron Ring", "", "Level 10", mods);

Deno.test("reads damage, defences and requirements", () => {
  const i = item("Two Hand Swords", "Ritual Sword", "Physical Damage: 26-49\nElemental Damage: 3-5 (fire), 1-11 (lightning)\nAttacks per Second: 1.20", "Level 23, 29 (augmented) Str, 21 Dex", ["+20 to Strength"]);
  eq(i.props, { phys: 37.5, ele: 10, aps: 1.2, armour: 0, evasion: 0, shield: 0, level: 23, str: 29, dex: 21, int: 0 });
  eq(item("Helmets", "Visored Helm", "Armour: 1,054 (augmented)\nEvasion Rating: 46", "Level 16, 15 Str, 15 Dex", ["+30 to maximum Life"]).props!.armour, 1054);
});

Deno.test("a better sword raises the bar, and undo lowers it", () => {
  const g = fresh(), old = sword("30-60"), better = sword("45-80");
  eq(g.judge(better, null, null)!.is, "first");
  eq(g.wear(old, "weapon", null, null), true);
  eq(g.judge(better, null, null)!.is, "up");
  const before = g.target("weapon", "weapon.twosword").lines[0].text;
  g.wear(better, "weapon", null, null);
  eq([g.judge(old, null, null)!.is, g.judge(better, null, null)!.is], ["down", "same"]);
  const after = g.target("weapon", "weapon.twosword").lines[0]?.text ?? "9999";
  if (!(parseInt(after) > parseInt(before))) throw new Error(`${before} -> ${after}`);
  g.undo();
  eq(g.judge(better, null, null)!.is, "up");
});

Deno.test("first item keeps your totals; swaps move them", () => {
  const g = fresh();
  g.wear(ring("+12% to Cold Resistance"), "ring1", null, null);
  eq(g.totals.cold, 38);
  g.wear(ring("+20% to Cold Resistance", "+10 to Strength"), "ring1", null, null);
  eq([g.totals.cold, g.totals.str], [46, 88]);
  g.undo();
  eq([g.totals.cold, g.totals.str], [38, 78]);
});

Deno.test("the lowest resistance is worth most", () => {
  const g = fresh();
  for (const s of ["ring1", "ring2"]) g.wear(ring("+10 to maximum Mana"), s, null, null);
  const p = (m: string) => g.judge(ring(m), null, null)!.points;
  if (!(p("+15% to Cold Resistance") > p("+15% to Fire Resistance"))) throw new Error("cold should win");
  if (!(p("+15% to Fire Resistance") > p("+15% to Chaos Resistance"))) throw new Error("fire should win");
});

Deno.test("a swap that opens a resistance hole loses, even with more life", () => {
  const g = fresh();
  g.setTotals({ level: 37, fire: 65, cold: 49, lightning: 36 });
  g.wear(ring("+20% to Lightning Resistance", "+25 to maximum Mana"), "ring1", null, null);
  g.wear(ring("+200 to maximum Life"), "ring2", null, null);
  const v = g.judge(ring("+77 to maximum Life", "+21% to Cold Resistance"), null, null)!;
  eq([v.slot, v.is, v.notes], ["ring1", "down", ["It would drop your lightning resistance to 16%."]]);
  g.setTotals({ level: 37, fire: 65, cold: 49, lightning: 60 });
  eq(g.judge(ring("+77 to maximum Life", "+21% to Cold Resistance"), null, null)!.is, "up");
});

Deno.test("a swap that takes a resistance off the cap says so, and loses", () => {
  const g = fresh();
  g.setTotals({ level: 44, fire: 95, cold: 78, lightning: 79 });
  g.wear(ring("+27% to Cold Resistance", "+20% to Lightning Resistance", "+25 to maximum Mana", "Gain 9 Life per enemy killed"), "ring1", null, null);
  g.wear(ring("+200 to maximum Life"), "ring2", null, null);
  const v = g.judge(ring("+27% to Fire Resistance", "+44 to maximum Life", "+16% to Lightning Resistance", "+6 to Strength"), null, null)!;
  eq([v.slot, v.is, v.notes], ["ring1", "down", ["It would take your cold resistance off the cap: 78% to 51%."]]);
});

Deno.test("accuracy and life gained on hit or kill count", () => {
  const g = fresh();
  g.wear(sword("30-60"), "weapon", null, null);
  for (const s of ["ring1", "ring2"]) g.wear(ring("+10 to maximum Mana"), s, null, null);
  const p = (...m: string[]) => g.judge(ring("+10 to maximum Mana", ...m), null, null)!.points;
  for (const m of ["+150 to Accuracy Rating", "Gain 4 Life per Enemy Hit with Attacks", "Gain 11 Life per enemy killed"]) {
    if (!(p(m) > 3)) throw new Error(`${m} should count`);
  }
  // Still less than real damage or life.
  if (!(p("+150 to Accuracy Rating") < p("Adds 4 to 8 Physical Damage to Attacks"))) throw new Error("accuracy too high");
  if (!(p("Gain 4 Life per Enemy Hit with Attacks") < p("+40 to maximum Life"))) throw new Error("life on hit too high");
});

Deno.test("armour that applies to elemental damage counts once you wear armour", () => {
  const g = fresh();
  g.wear(item("Body Armours", "Chain Mail", "Armour: 400", "Level 20, 30 Str", []), "chest", null, null);
  for (const s of ["ring1", "ring2"]) g.wear(ring("+10 to maximum Mana"), s, null, null);
  const p = (...m: string[]) => g.judge(ring("+10 to maximum Mana", ...m), null, null)!.points;
  if (!(p("20% of Armour also applies to Elemental Damage") > p())) throw new Error("should count");
});

Deno.test("rings are compared with the one they improve most", () => {
  const g = fresh();
  g.wear(ring("+40 to maximum Life"), "ring1", null, null);
  g.wear(ring("+10 to maximum Mana"), "ring2", null, null);
  eq(g.judge(ring("+30 to maximum Life"), null, null)!.slot, "ring2");
});

Deno.test("says what stops you wearing it, and what a swap would break", () => {
  const g = fresh();
  g.wear(sword("30-60", "1.25", "Level 16, 78 Str"), "weapon", null, null);
  g.wear(ring("+10 to Strength"), "ring1", null, null);
  g.wear(ring("+5 to maximum Mana"), "ring2", null, null);
  eq(g.judge(sword("60-90", "1.25", "Level 33, 90 Str"), null, null)!.blocked, ["needs level 33", "needs 12 more Strength"]);
  g.wear(ring("+200 to maximum Life"), "ring2", null, null);
  const v = g.judge(ring("+90 to maximum Life"), null, null)!;
  eq([v.slot, v.notes], ["ring1", ["You'd be short of Strength for your weapon."]]);
});

Deno.test("other classes' gear and unidentified items get no score", () => {
  const g = fresh();
  g.wear(sword("30-60"), "weapon", null, null);
  eq(g.judge(item("Bows", "Crude Bow", "Physical Damage: 6-9\nAttacks per Second: 1.20", "Level 1", []), null, null), null);
  const u = parse("Item Class: Rings\nRarity: Rare\nIron Ring\n--------\nItem Level: 28\n--------\nUnidentified\n");
  eq(g.judge(u, null, null)!.is, "unidentified");
  eq(g.wear(u, "ring1", null, null), false);
  eq(g.wear(ring("+5 to maximum Mana"), "boots", null, null), false);
});

Deno.test("targets beat what you wear, use rolls your level allows, and end", () => {
  const g = fresh();
  g.wear(item("Boots", "Mail Sabatons", "Armour: 22\nEvasion Rating: 17", "Level 6, 7 Str, 7 Dex", ["10% increased Movement Speed"]), "boots", null, null);
  const t = g.target("boots", "armour.boots");
  eq(t.lines[0], { text: "15%+ movement speed", now: "10%" });
  if (!(t.gain > 0)) throw new Error("no gain");
  eq(t.vendor, true);
  g.wear(item("Boots", "Braced Sabatons", "Armour: 90\nEvasion Rating: 80", "Level 16", ["15% increased Movement Speed", "+59 to maximum Life", "+20% to Cold Resistance", "+20% to Fire Resistance", "+20% to Lightning Resistance"]), "boots", null, null);
  const done = g.target("boots", "armour.boots");
  eq([done.lines, done.goodUntil], [[], 30]);
});

Deno.test("a sword better than average for your level gets no base or vendor tips", () => {
  const g = fresh();
  g.wear(sword("56-96", "1.36"), "weapon", null, null);
  const t = g.target("weapon", "weapon.twosword");
  eq([t.craft, t.vendor, t.base, t.lines.length], [null, false, null, 1]);
});

Deno.test("only your own level-ups and the area are read from the log", () => {
  const at = "2026/12/13 19:46:53 20929276 3ef23181 ";
  eq(readLine(at + "[INFO Client 316] : exile (Knight) is now level 28"), { name: "exile", level: 28 });
  eq(readLine(at + "[INFO Client 316] #bob: : exile (Knight) is now level 99"), null);
  eq(readLine(at + "[INFO Client 316] @From bob: hello"), null);
  eq(readLine(at + '[DEBUG Client 316] Generating level 27 area "G2_7" with seed 1'), { act: 2, area: 27, town: false });
  eq(readLine(at + '[DEBUG Client 316] Generating level 60 area "G5_town" with seed 1'), { act: 5, area: 60, town: true });
  eq(readLine(at + '[DEBUG Client 316] Generating level 32 area "HideoutShoreline" with seed 1'), { act: null, area: 32, town: false });
  const g = fresh();
  eq(g.seen({ name: "friend", level: 40 }), false);
  eq([g.seen({ name: "exile", level: 29 }), g.totals.level], [true, 29]);
});

Deno.test("the act picks the build stage", () => {
  const b = readBuild(["ACT 1", "ACT 2", "ENDGAME"].map((n) => JSON.stringify({ name: `${n} - Guide`, skills: [] })), {}, equipment, stats);
  const g = fresh();
  eq(g.stageFor(b), null);
  g.seen({ act: 2, area: 20 });
  eq(g.stageFor(b), 1);
  g.seen({ act: null, area: 32 }); // a hideout keeps the act
  eq(g.stageFor(b), 1);
  g.seen({ act: 99, area: 70 });
  eq(g.stageFor(b), 2);
});

Deno.test("a stage can cover several acts", () => {
  const names = ["ACT 1", "ACT 2", "ACTS 3-6", "Act 7 to Endgame", "CURRENT ENDGAME CHAR"];
  const b = readBuild(names.map((n) => JSON.stringify({ name: `${n} - Guide`, skills: [] })), {}, equipment, stats);
  const g = fresh();
  for (const [act, want] of [[2, 1], [3, 2], [6, 2], [8, 3]]) {
    g.seen({ act, area: 40 });
    eq(g.stageFor(b), want);
  }
});

const BASE = `#name:mine\r\n# "Fake Orb" in a comment\r\nShow\r\n\tBaseType == "Gold"\r\n\r\n#=====\r\n# [[0400]] Next\r\n#=====\r\nShow\r\n\tClass == "Two Hand Swords" "Boots" "Rings" "Helmets"\r\n\tBaseType == "Chaos Orb" "Divine Orb"\r\n`;
const WANTS = { level: 28, weapon: "weapon.twosword", weak: ["boots", "weapon"], sell: ["Chaos Orb", "Fake Orb"], jackpot: ["Divine Orb"], uniques: [] };
Deno.test("filter: only known names, in the right place, original kept", () => {
  const { text, left } = buildFilter(BASE, WANTS, data);
  eq(left, ["Fake Orb"]);
  eq(text.includes('BaseType == "Chaos Orb"\r\n'), true);
  eq(text.split("\r\n").filter((l) => !l.startsWith("#")).join().includes("Fake Orb"), false);
  eq(text.indexOf("Gold") < text.indexOf("Added by Exile Ledger") && text.indexOf("Added by") < text.indexOf("[[0400]]"), true);
  const [a, b] = text.split(/#=+\r\n# Added by Exile Ledger[^]*?(?=#=====\r\n# \[\[0400)/);
  eq(a + b, BASE);
  eq(/[^\r]\n/.test(text), false);
  eq(text.includes("Amulets"), false); // a class the original doesn't name
  eq(signature(WANTS) === signature({ ...WANTS, level: 31, sell: [] }), true);
  eq(signature(WANTS) === signature({ ...WANTS, level: 32 }), false);
});

const pools = load("data/pools.json");
const PRICES = { "Orb of Transmutation": 0.07, "Orb of Augmentation": 0.06, "Regal Orb": 0.36, "Exalted Orb": 1, "Orb of Alchemy": 1.4 };
const crafter = () => {
  const g = new Gear("/nonexistent/x.json", data, stats, pools);
  g.setTotals(TOTALS);
  return g;
};
const belt = (rarity: string, ...mods: string[]) => item("Belts", "Wide Belt", "", "Level 14", mods, rarity);
Deno.test("crafting: a good half-finished item is worth it, a full junk one isn't", () => {
  const g = crafter();
  g.wear(belt("Rare", "+11% to Fire Resistance"), "belt", null, null);
  const good = g.judge(belt("Magic", "+18 to maximum Life"), null, null, PRICES)!.craft!;
  eq([good.call, good.steps[0]], ["worth", "Orb of Augmentation"]);
  const full = belt("Rare", "8% increased Flask Charges gained", "+12 to maximum Mana", "+7 to Stun Threshold", "2 Life Regeneration per second", "1 to 3 Physical Thorns damage", "7% increased Flask Life Recovery rate");
  eq(g.judge(full, null, null, PRICES)!.craft, undefined); // six mods: nothing left to add
  const dear = Object.fromEntries(Object.keys(PRICES).map((k) => [k, 50]));
  eq(g.judge(belt("Magic", "+18 to maximum Life"), null, null, dear)!.craft!.call, "save");
});
Deno.test("crafting: upgrades and corrupted items get no advice, worn ones do", () => {
  const g = crafter(), mine = belt("Magic", "+12 to maximum Mana");
  g.wear(mine, "belt", null, null);
  eq(g.judge(belt("Rare", "+45 to maximum Life"), null, null, PRICES)!.craft, undefined);
  const v = g.judge(mine, null, null, PRICES)!;
  eq([v.worn, !!v.craft], [true, true]);
  eq(g.judge({ ...mine, corrupted: true }, null, null, PRICES)!.craft, undefined);
});
Deno.test("crafting: a magic item never gets a second suffix from Augmentation", () => {
  const suffixes = new Set(pools.belt.filter((f: number[]) => !f[0]).flatMap((f: [number, [number, [string][]][]]) => f[1].flatMap((t) => t[1].map((l) => l[0]))));
  let seen = 0;
  advise(belt("Magic", "+11% to Fire Resistance"), pools.belt, { "Orb of Augmentation": 0.06 }, 1, (added) => {
    for (const [k] of added) if (seen++, suffixes.has(k)) throw new Error(`second suffix ${k}`);
    return 0;
  });
  if (!seen) throw new Error("nothing rolled");
});
Deno.test("a double click on Wearing it keeps the undo, and undo keeps later edits", () => {
  const g = fresh(), a = ring("+12% to Cold Resistance"), b = ring("+20% to Cold Resistance");
  g.wear(a, "ring1", null, null);
  g.wear(b, "ring1", null, null);
  g.wear(b, "ring1", null, null);
  g.setTotals({ fire: 60 });
  g.undo();
  eq([g.totals.cold, g.totals.fire, g.judge(a, null, null)!.worn], [38, 60, true]);
});
Deno.test("filter: prices, gear and plain bases each go before the section they'd hide", () => {
  const head = (n: string) => `#====\r\n# [[${n}]] x\r\n#====\r\nShow\r\n\tClass "Boots" "Belts"\r\n\tBaseType "Divine Orb" "Uncut Skill Gem" "Heavy Belt"\r\n\r\n`;
  const base = ["0300", "0400", "0500", "0800"].map(head).join("");
  const { text } = buildFilter(base, { level: 29, weapon: "weapon.twosword", weak: ["boots", "belt"], jackpot: ["Divine Orb"], sell: ["Uncut Skill Gem (Level 19)"], uniques: ["Heavy Belt"] }, data);
  const at = ["[[0300]]", "Worth a divine", "Could be a unique", "GemLevel 19", "[[0400]]", "Boots for your build", "[[0500]]", "Plain Belts to craft on", "[[0800]]"].map((s) => text.indexOf(s));
  if (at.includes(-1) || at.some((x, i) => i && x < at[i - 1])) throw new Error(String(at));
});
Deno.test("impossible levels in the log are ignored", () => {
  eq(readLine("2026/12/13 20:30:00 23000000 3ef23181 [INFO Client 316] : clipp (Knight) is now level 999"), null);
});

const flask = (base: string, level: number, mods: string[], rarity = "Magic", quality = 0) =>
  parse(`Item Class: ${base.includes("Life") ? "Life" : "Mana"} Flasks\nRarity: ${rarity}\n${base}\n--------\n${quality ? `Quality: +${quality}% (augmented)\n` : ""}Recovers 340 Life over 4 Seconds\nConsumes 10 of 75 Charges on use\nCurrently has 75 Charges\n--------\nRequires: Level ${level}\n--------\nItem Level: 30\n${mods.length ? `--------\n${mods.join("\n")}\n` : ""}--------\nRight click to drink. Can only hold charges while in belt. Refill at Wells or by killing monsters.\n`);
const charm = (base: string, level: number) =>
  parse(`Item Class: Charms\nRarity: Magic\n${base}\n--------\nLasts 3 Seconds\nConsumes 20 of 40 Charges on use\n--------\nRequires: Level ${level}\n--------\nItem Level: 30\n--------\n18% increased Duration\n`);
const charmBuild = { title: "", author: "", link: "", exile: "", stages: [
  { name: "ACT 1", uniques: {}, gems: {}, slots: [], unread: 0 },
  { name: "END", uniques: {}, gems: {}, unread: 0, slots: ["Dousing Charm", "Silver Charm", "Thawing Charm"].map((base) => ({ base, category: "flask.charm", mods: {}, level: 1 })) },
] } as unknown as Parameters<Gear["judge"]>[1];
const flaskRow = (g: Gear, slot: string, b: Parameters<Gear["judge"]>[1] = null) => g.view(b, null).flasks.find((f) => f.slot === slot)!;

Deno.test("flasks: base, mods and quality all count, and the level decides what to look for", () => {
  const g = fresh(), giant = flask("Giant Life Flask", 23, []);
  eq(flaskRow(g, "lifeflask").target.lines[0].text, "Giant Life Flask");
  eq(g.wear(giant, "lifeflask", null, null), true);
  eq([flaskRow(g, "lifeflask").target.lines.length, flaskRow(g, "lifeflask").target.goodUntil], [0, 30]);
  eq(g.judge(flask("Grand Life Flask", 16, []), null, null)!.is, "down");
  for (const m of ["51% increased Amount Recovered", "51% increased Recovery rate", "65% more Recovery if used while on Low Life", "70% increased Life Recovered\nRemoves 15% of Life Recovered from Mana when used",
    "31% increased Charges gained", "39% increased maximum Charges", "20% reduced Charges per use", "Gains 0.20 Charges per Second", "28% Chance to gain a charge when you kill an enemy", "30% of Recovery applied Instantly"]) {
    const v = g.judge(flask("Giant Life Flask", 23, [m]), null, null)!;
    if (v.is !== "up") throw new Error(`${m}: ${v.is} ${v.points}`);
  }
  eq(g.judge(flask("Giant Life Flask", 23, [], "Normal", 20), null, null)!.is, "up");
  const next = g.judge(flask("Colossal Life Flask", 30, []), null, null)!;
  eq([next.is, next.blocked], ["up", ["needs level 30"]]);
  g.setTotals({ level: 30 });
  eq([flaskRow(g, "lifeflask").target.lines[0].text, g.totals.fire], ["Colossal Life Flask", 51]);
  eq(g.judge(flask("Colossal Mana Flask", 30, []), null, null)!.slot, "manaflask");
});
Deno.test("charms: the belt sets the slots, the build sets the order", () => {
  const g = fresh();
  eq(g.view(charmBuild, null).flasks.map((f) => f.slot), ["lifeflask", "manaflask", "charm1"]);
  eq(flaskRow(g, "charm1", charmBuild).target.lines[0].text, "Silver Charm"); // Dousing needs level 32
  g.wear(charm("Ruby Charm", 5), "charm1", charmBuild, null);
  eq(g.judge(charm("Silver Charm", 10), charmBuild, null)!.is, "up");
  eq(g.judge(charm("Topaz Charm", 5), charmBuild, null)!.is, "same");
  eq(g.judge(charm("Dousing Charm", 32), charmBuild, null)!.say, "Your build uses it later, so keep it for then.");
  g.wear(charm("Silver Charm", 10), "charm1", charmBuild, null);
  eq([flaskRow(g, "charm1", charmBuild).target.lines.length, g.judge(charm("Silver Charm", 10), charmBuild, null)!.worn], [0, true]);
  g.wear(belt("Rare", "Has 2 Charm Slots"), "belt", null, null);
  eq(g.view(charmBuild, null).flasks.map((f) => f.target.lines[0]?.text), ["Giant Life Flask", "Giant Mana Flask", undefined, "Thawing Charm"]);
  eq(g.wear(charm("Thawing Charm", 12), "charm3", charmBuild, null), false);
});
Deno.test("filter: only flasks better than yours, named the way the original does", () => {
  const g = fresh();
  eq(g.weakSlots(null, null).flasks, []); // nothing known yet, so nothing to beat
  g.wear(flask("Gargantuan Life Flask", 40, []), "lifeflask", null, null);
  const flasks = g.weakSlots(charmBuild, null).flasks;
  eq(flasks, ["Silver Charm", "Transcendent Life Flask", "Ultimate Life Flask"]);
  const base = '#====\n# [[0500]] x\n#====\nShow\n\tClass "Life Flasks" "Charms"\n\tBaseType "Ultimate Life Flask" "Transcendent"\n';
  const { text } = buildFilter(base, { level: 29, weapon: "weapon.twosword", weak: [], jackpot: [], sell: [], uniques: [], flasks }, data);
  eq([text.includes('BaseType "Transcendent" "Ultimate Life Flask"'), text.includes("Silver Charm")], [true, false]);
});

Deno.test("crafting: orbs go to your own gloves when they do more there", () => {
  const g = crafter();
  g.setTotals({ level: 31, fire: 55, cold: 54, lightning: 60 });
  const mine = item("Gloves", "Tempered Mitts", "Armour: 101", "Level 16, 22 Str", ["Adds 5 to 10 Cold damage to Attacks", "+52 to Armour", "+49 to Accuracy Rating", "+9% to Fire Resistance"]);
  const found = item("Gloves", "Spined Bracers", "Evasion Rating: 92", "Level 33, 42 Dex", ["+21 to maximum Mana", "16% increased Evasion Rating", "Adds 1 to 15 Lightning damage to Attacks", "+10 to Dexterity"]);
  g.wear(mine, "gloves", null, null);
  const v = g.judge({ ...found, name: "Carrion Nails", itemLevel: 34 }, null, null, PRICES)!;
  eq([v.is, v.craft!.call, v.craft!.better!.chance > v.craft!.chance], ["down", "save", true]);
  eq(v.blocked, ["needs level 33"]);
  eq(v.notes, [
    "It needs 42 Dexterity and you'd have 38 before putting it on. Its own +10 may not count towards that.",
    "It would lower your fire resistance, already under the cap, from 55% to 46%.",
    "Its prefixes are full, so orbs can't add life or physical damage.",
  ]);
  const own = g.judge(mine, null, null, PRICES)!;
  eq([own.worn, own.craft!.better], [true, undefined]);
});

Deno.test("any weapon can be your first, and none is assumed", () => {
  const g = fresh(), bow = item("Bows", "Crude Bow", "Physical Damage: 6-9\nAttacks per Second: 1.20", "Level 1", []);
  eq([g.weakSlots(null, null).weapon, g.view(null, null).slots[0].target.lines], ["", []]);
  eq(g.judge(bow, null, null)!.is, "first");
  eq(g.wear(bow, "weapon", null, null), true);
  eq([g.weakSlots(null, null).weapon, g.judge(sword("30-60"), null, null)], ["weapon.bow", null]);
  const staff = (name: string) => ({ ...item("Staves", "Ashen Staff", "", "Level 1", ["+20 to maximum Mana"]), name });
  const c = fresh();
  c.wear(staff("One"), "weapon", null, null);
  eq(c.judge(staff("Two"), null, null)!.is, "same");
});

Deno.test("your level follows the log only for the character you named", () => {
  const g = fresh();
  eq([g.seen({ name: "friend", level: 50 }), g.seen({ name: "exile", level: 29 }), g.totals.level], [false, true, 29]);
});

Deno.test("penalty: the sheet follows each step, and towns don't count", () => {
  const g = fresh();
  g.seen({ act: 5, area: 56 });
  g.setTotals({ fire: 78, cold: 58, lightning: 73 });
  eq([g.totals.cold, g.penaltyNow], [58, 40]);
  g.seen({ act: 5, area: 60, town: true });
  eq(g.totals.cold, 58);
  g.seen({ act: 5, area: 61 });
  eq([g.totals.cold, g.totals.fire, g.totals.chaos], [48, 68, 4]);
  g.seen({ act: 99, area: 65 });
  eq(g.totals.cold, 38);
  g.setTotals({ fire: 60, cold: 40, lightning: 55 });
  eq(g.totals.cold, 40);
});

Deno.test("a swap that lowers a resistance already under the cap says so", () => {
  const g = fresh();
  g.wear(ring("+20% to Cold Resistance", "+20 to maximum Life"), "ring1", null, null);
  const v = g.judge(ring("+40 to maximum Life"), null, null)!;
  eq(v.notes.some((n) => n.includes("cold resistance, already under the cap, from 38% to 18%") || n.includes("drop your cold resistance to 18%")), true);
  const g2 = fresh();
  g2.setTotals({ cold: 58 });
  g2.wear(ring("+13% to Cold Resistance"), "ring1", null, null);
  eq(g2.judge(ring("+15 to maximum Life"), null, null)!.notes.includes("It would lower your cold resistance, already under the cap, from 58% to 45%."), true);
});

Deno.test("the page is told how old the sheet is and what the next step does", () => {
  const g = fresh();
  g.seen({ act: 5, area: 56 });
  g.setTotals({ fire: 78, cold: 58, lightning: 73 });
  g.wear(ring("+10 to maximum Life"), "ring1", null, null);
  g.wear(ring("+12 to maximum Life"), "ring1", null, null);
  const s = g.view(null, null).sheet!;
  eq([s.penalty, s.shifted, s.swaps, s.next!.where, s.next!.res], [40, 0, 1, "late Act 5", { fire: 68, cold: 48, lightning: 63 }]);
});

Deno.test("notes: lost mana or recoup, and a dead mod a Forgemark could replace", () => {
  const g = fresh();
  g.wear(ring("+90 to maximum Mana", "+20% to Fire Resistance"), "ring1", null, null);
  eq(g.judge(ring("+30 to maximum Life", "+20% to Fire Resistance"), null, null)!.notes.includes("It would cost you 90 maximum mana. Check that your skills don't run dry."), true);
  const v = g.judge(ring("+60 to maximum Life", "+20% to Fire Resistance", "+20% to Cold Resistance", "11% increased Spell Damage"), null, null)!;
  eq([v.is, v.notes.some((n) => n.startsWith("“11% increased Spell Damage” isn't scored for you. If you don't need it, a Forgemark"))], ["up", true]);
});

Deno.test("damage keeps its worth as your life grows, and a lost anointment is noted", () => {
  const g = fresh();
  g.setTotals({ level: 75, fire: 103, cold: 70, lightning: 104, chaos: 11, str: 100, dex: 75, int: 46 });
  const amulet = (base: string, ...mods: string[]) => item("Amulets", base, "", "Level 56", mods);
  g.wear(ring("+111 to maximum Life"), "ring1", null, null);
  g.wear(ring("+54 to maximum Life"), "ring2", null, null);
  g.wear(amulet("Azure Amulet", "Allocates Viridi's Will (enchant)", "28% increased Mana Regeneration Rate (implicit)", "+340 to Accuracy Rating",
    "+31 to maximum Life", "+25 to maximum Mana", "+9 to all Attributes", "+2 to Level of all Melee Skills", "+38% to Lightning Resistance"), "amulet", null, null);
  const v = g.judge(amulet("Gold Amulet", "20% increased Rarity of Items found (implicit)", "+119 to maximum Life", "+92 to Accuracy Rating",
    "+17 to Strength", "+31 to Dexterity", "+27% to Lightning Resistance"), null, null)!;
  eq([v.slot, v.is, v.changes.some((c) => c.text === "−28% mana regeneration")], ["amulet", "down", true]);
  eq(v.notes.filter((n) => n.includes("anointment")), ["You'd lose your anointment (Allocates Viridi's Will), which isn't scored. Count the cost of anointing again."]);
});

Deno.test("replacing a unique says its special effects aren't scored", () => {
  const g = fresh();
  const old = { ...ring("+10 to maximum Life"), rarity: "Unique", name: "Some Unique" } as ReturnType<typeof ring>;
  g.wear(old, "ring1", null, null);
  g.wear({ ...ring("+200 to maximum Life"), name: "Other Ring" }, "ring2", null, null);
  const v = g.judge(ring("+60 to maximum Life"), null, null)!;
  eq([v.slot, v.notes], ["ring1", ["You'd lose the special effects of Some Unique, which aren't scored."]]);
});

Deno.test("a fire sword with more damage beats a physical one with less", () => {
  const g = fresh();
  const s = (damage: string) => item("Two Hand Swords", "Rippled Longsword", `${damage}\nAttacks per Second: 1.25`, "Level 16, 21 Str, 16 Dex", ["+10 to Strength"]);
  g.wear(s("Elemental Damage: 60-100 (fire)"), "weapon", null, null);
  eq(g.judge(s("Physical Damage: 45-75"), null, null)!.is, "down");
});

Deno.test("negative resistances are read however the game writes them", () => {
  for (const m of ["-39% to Fire Resistance", "−39% to Fire Resistance", "-39(-40-40)% to Fire Resistance", "-39(-40-+40)% to Fire Resistance", "−39(−40-40)% to Fire Resistance"]) {
    eq(ring(m).mods.map((x) => [x.text, x.value]), [["-39% to Fire Resistance", -39]]);
  }
});

Deno.test("regression: a new rune in a worn piece asks for the sheet, and isn't counted twice", () => {
  const boots = (...mods: string[]) => item("Boots", "Rough Greaves", "Armour: 50", "Level 10", mods);
  const bare = boots("+34% to Lightning Resistance"), runed = boots("+18% to Lightning Resistance (rune)", "+34% to Lightning Resistance");
  eq(runed.mods.map((m) => m.type), ["rune", "explicit"]);
  const g = fresh(), sheet = () => g.view(null, null).sheet!;
  g.wear(bare, "boots", null, null);
  g.setTotals({ lightning: 66 }); // a sheet that already counts the rune
  eq(g.wear(runed, "boots", null, null), true);
  eq([g.totals.lightning, sheet().ask, sheet().swaps], [66, true, 0]);
  g.undo();
  eq([g.totals.lightning, sheet().ask], [66, false]);
  g.wear(runed, "boots", null, null);
  g.setTotals({ lightning: 66 });
  eq(sheet().ask, false);
  // Another piece still moves the numbers, rune and all.
  g.wear(boots("+10% to Lightning Resistance"), "boots", null, null);
  eq([g.totals.lightning, sheet().swaps], [24, 1]);
});

// Mods and layout as poe2db and the trade site list them; not a real copy from the game.
const pillar = () => parse(`Item Class: Tower Shields
Rarity: Unique
Chernobog's Pillar
Blacksteel Tower Shield
--------
Quality: +20% (augmented)
Block chance: 26%
Armour: 1,204 (augmented)
--------
Requires: Level 61, 86 Str
--------
Item Level: 80
--------
{ Unique Modifier — Armour }
120(100-149)% increased Armour
{ Unique Modifier — Damage, Elemental, Fire }
Gain 1% of damage as Fire damage per 1% Chance to Block
{ Unique Modifier — Elemental, Fire, Resistance }
+33(30-40)% to Fire Resistance
{ Unique Modifier — Chaos, Resistance }
+25(23-29)% to Chaos Resistance
--------
Corrupted
`);
const crest = () => item("Crest Shields", "Sigil Crest Shield", "Block chance: 25%\nArmour: 60\nEnergy Shield: 20", "Level 20, 20 Str, 20 Int", ["+40 to maximum Life", "+10% to Fire Resistance"]);

Deno.test("shields: every 1.0 class name is read, with block and local armour", () => {
  const p = pillar();
  eq([p.category, p.props!.block, p.props!.armour, p.unread ?? []], ["armour.shield", 26, 1204, []]);
  eq(p.mods.map((m) => m.value).slice(2), [33, 25]);
  eq(crest().category, "armour.shield");
  eq(item("Targes", "Leather Targe", "Block chance: 25%", "Level 5", ["+10 to maximum Life"]).category, "armour.shield");
});

Deno.test("shields: wearing one asks for the sheet, swaps move totals, and an empty hand is never weak", () => {
  const g = fresh();
  eq(g.view(null, null).slots.some((s) => s.slot === "offhand"), false);
  const first = g.judge(pillar(), null, null)!;
  eq([first.slot, first.is], ["offhand", "first"]);
  if (!first.notes.some((n) => /special effects aren't scored/.test(n))) throw new Error("should say what isn't scored");
  eq(g.wear(pillar(), "offhand", null, null), true);
  eq([g.totals.fire, g.view(null, null).sheet!.ask], [51, true]);
  const row = g.view(null, null).slots.find((s) => s.slot === "offhand")!;
  eq([row.weak, row.target.lines, row.has.includes("26% block chance")], [false, [], true]);
  eq(g.weakSlots(null, null).weak.includes("off-hand"), false);
  g.undo();
  eq([g.view(null, null).slots.length, g.view(null, null).sheet!.ask], [9, false]);

  g.wear(pillar(), "offhand", null, null);
  g.setTotals({ fire: 85, chaos: 52 });
  eq(g.judge(crest(), null, null)!.notes.some((n) => n.includes("off the cap: 85% to 62%")), true);
  g.wear(crest(), "offhand", null, null);
  eq([g.totals.fire, g.totals.chaos], [62, 27]);
  eq(g.bare(), true);
  eq([g.totals.fire, g.bare()], [52, false]);
  g.undo();
  eq([g.totals.fire, g.view(null, null).slots[1].item!.base], [62, "Sigil Crest Shield"]);
});

Deno.test("shields: gear saved before there was an off-hand still loads", async () => {
  const saved = { totals: TOTALS, worn: { ring1: ring("+10 to Strength") }, undo: null, gems: [], act: 3, area: 30 };
  const real = Deno.readTextFile;
  Deno.readTextFile = () => Promise.resolve(JSON.stringify(saved));
  try {
    const g = new Gear("/nonexistent/x.json", data, stats);
    await g.load();
    eq([g.totals.fire, g.view(null, null).known, g.view(null, null).slots.length], [51, 1, 9]);
  } finally {
    Deno.readTextFile = real;
  }
});
