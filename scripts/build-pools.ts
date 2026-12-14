// Maintainer tool: rebuilds data/pools.json, the mods each kind of item can
// roll. Run after build-data.ts. Not used at runtime.
//   deno run --allow-net=repoe-fork.github.io --allow-read=data,src --allow-write=data scripts/build-pools.ts
import { readStat } from "../src/items.ts";
const FROM = "https://repoe-fork.github.io/poe2/";
// deno-lint-ignore no-explicit-any
const mods: any[] = Object.values(await (await fetch(FROM + "mods.min.json")).json());
const stats = JSON.parse(await Deno.readTextFile("data/stats.json"));
const ARMOUR = ["str", "dex", "int", "str_dex", "str_int", "dex_int"];
const KINDS: Record<string, [string, string[]]> = {
  ring: ["accessory.ring", ["ring"]],
  amulet: ["accessory.amulet", ["amulet"]],
  belt: ["accessory.belt", ["belt"]],
  "weapon.twosword": ["weapon.twosword", ["sword", "two_hand_weapon", "twohand", "weapon"]],
};
for (const [slot, cat, tag] of [["helmet", "helmet", "helmet"], ["chest", "chest", "body_armour"], ["gloves", "gloves", "gloves"], ["boots", "boots", "boots"]]) {
  for (const a of ARMOUR) KINDS[`${slot}.${a}`] = [`armour.${cat}`, [`${a}_armour`, tag, "armour"]];
}
const plain = (s: string) => s.replace(/\[([^\]|]+)\|([^\]]+)\]/g, "$2").replace(/\[([^\]]+)\]/g, "$1");
const pick = (s: string, n: 1 | 2) => s.replace(/\((-?[\d.]+)-(-?[\d.]+)\)/g, (_, a, b) => n === 1 ? a : b);
/** Mods that change the numbers printed on the item itself. */
function local(line: string, category: string): string | null {
  if (category.startsWith("weapon")) {
    if (/^\d+% increased Physical Damage$/.test(line)) return "physPct";
    if (/^Adds .* Physical Damage$/.test(line)) return "physFlat";
    if (/^Adds .* (Fire|Cold|Lightning) Damage$/.test(line)) return "eleFlat";
    if (/increased Attack Speed$/.test(line)) return "aps";
  } else if (category.startsWith("armour")) {
    if (/^\d+% increased (Armour|Evasion|Energy Shield)/.test(line)) return "defPct";
    if (/^\+\d+ to Armour$/.test(line)) return "armour";
    if (/^\+\d+ to Evasion/.test(line)) return "evasion";
    if (/^\+\d+ to maximum Energy Shield$/.test(line)) return "shield";
  }
  return null;
}
// kind -> families: [prefix?, tiers: [level, [[stat, low, high], ...]]]
const out: Record<string, [0 | 1, [number, [string, number, number][]][]][]> = {};
for (const [kind, [category, tags]] of Object.entries(KINDS)) {
  const fam = new Map<string, [0 | 1, [number, [string, number, number][]][]]>();
  for (const m of mods) {
    if (m.domain !== "item" || !["prefix", "suffix"].includes(m.generation_type)) continue;
    // deno-lint-ignore no-explicit-any
    const w = m.spawn_weights.find((x: any) => x.tag === "default" || tags.includes(x.tag));
    if (!w?.weight) continue;
    const key = `${m.generation_type}|${m.groups[0]}`;
    if (!fam.has(key)) fam.set(key, [m.generation_type === "prefix" ? 1 : 0, []]);
    const lines = plain(m.text ?? "").split("\n").flatMap((l): [string, number, number][] => {
      const low = pick(l, 1), high = pick(l, 2);
      const a = readStat(low, stats, category), b = readStat(high, stats, category);
      const name = local(low, category);
      return a && b ? [[name ? `${name}:${a.key}` : a.key, a.value ?? 1, b.value ?? 1]] : [];
    });
    fam.get(key)![1].push([m.required_level, lines]);
  }
  out[kind] = [...fam.values()].map(([p, t]) => [p, t.sort((a, b) => a[0] - b[0])]);
}
await Deno.writeTextFile("data/pools.json", JSON.stringify(out));
for (const [k, v] of Object.entries(out)) {
  console.log(k, v.filter((f) => f[0]).length, "prefixes", v.filter((f) => !f[0]).length, "suffixes", "unread tiers", v.flatMap((f) => f[1]).filter((t) => !t[1].length).length);
}
