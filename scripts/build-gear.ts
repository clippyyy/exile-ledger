// Maintainer tool: rebuilds data/gear.json. Not used at runtime.
//   deno run --allow-net=repoe-fork.github.io --allow-write=data scripts/build-gear.ts
const FROM = "https://repoe-fork.github.io/poe2/";
// deno-lint-ignore no-explicit-any
async function get(f: string): Promise<Record<string, any>> {
  const r = await fetch(FROM + f, { headers: { "user-agent": "exile-ledger-data-build" } });
  if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
  return await r.json();
}
const CATEGORY: Record<string, string> = {
  "Body Armour": "armour.chest",
  "Helmet": "armour.helmet",
  "Gloves": "armour.gloves",
  "Boots": "armour.boots",
  "Ring": "accessory.ring",
  "Amulet": "accessory.amulet",
  "Belt": "accessory.belt",
  "One Hand Axe": "weapon.oneaxe",
  "One Hand Mace": "weapon.onemace",
  "One Hand Sword": "weapon.onesword",
  "Two Hand Axe": "weapon.twoaxe",
  "Two Hand Mace": "weapon.twomace",
  "Two Hand Sword": "weapon.twosword",
  "Warstaff": "weapon.warstaff",
  "Spear": "weapon.spear",
  "Flail": "weapon.flail",
  "Dagger": "weapon.dagger",
  "Claw": "weapon.claw",
};
// Item tags that decide which mods can roll, per slot.
const TAGS: Record<string, string[]> = {
  helmet: ["helmet", "armour", "str_dex_armour"],
  chest: ["body_armour", "armour", "str_dex_armour"],
  gloves: ["gloves", "armour", "str_dex_armour"],
  boots: ["boots", "armour", "str_dex_armour"],
  belt: ["belt"],
  amulet: ["amulet"],
  ring: ["ring"],
  weapon: ["sword", "two_hand_weapon", "twohand", "weapon"],
};
// Mod family in the game data -> our stat name.
const STATS: Record<string, string> = {
  IncreasedLife: "life",
  FireResistance: "fire",
  ColdResistance: "cold",
  LightningResistance: "lightning",
  ChaosResistance: "chaos",
  Strength: "str",
  MovementVelocity: "speed",
  PhysicalDamage: "phys",
  IncreasedAttackSpeed: "haste",
  GlobalIncreaseMeleeSkillGemLevel: "melee",
  LocalPhysicalDamagePercent: "localPct",
};

const bases: Record<string, (string | number)[]> = {};
// Flasks: [life or mana, level, amount restored, seconds, charges held]. Charms: level.
const flasks: Record<string, (string | number)[]> = {}, charms: Record<string, number> = {};
const KIND: Record<string, string> = { LifeFlask: "life", ManaFlask: "mana" };
for (const b of Object.values(await get("base_items.min.json"))) {
  if (b.release_state === "released" && b.name) {
    const kind = KIND[b.item_class], f = b.properties ?? {}, at = b.requirements?.level ?? b.drop_level ?? 1;
    if (kind) flasks[b.name] = [kind, at, f[`${kind}_per_use`], f.duration / 10, f.charges_max];
    if (b.item_class === "UtilityFlask") charms[b.name] = at;
  }
  const category = CATEGORY[b.item_class], p = b.properties ?? {}, r = b.requirements ?? {};
  if (!category || !b.name || b.release_state !== "released") continue;
  if (/^(Runeforged|Runemastered) /.test(b.name) || bases[b.name]) continue;
  bases[b.name] = [
    category,
    r.level ?? b.drop_level ?? 1,
    r.strength ?? 0,
    r.dexterity ?? 0,
    r.intelligence ?? 0,
    p.armour?.min ?? 0,
    p.evasion?.min ?? 0,
    p.energy_shield?.min ?? 0,
    p.physical_damage_min ?? 0,
    p.physical_damage_max ?? 0,
    p.attack_time ? Math.round(100000 / p.attack_time) / 100 : 0,
  ];
}

const tiers: Record<string, Record<string, number[][]>> = {};
const mods = Object.values(await get("mods.min.json")).filter((m) =>
  m.domain === "item" && ["prefix", "suffix"].includes(m.generation_type) && Object.hasOwn(STATS, m.type)
);
for (const [slot, tags] of Object.entries(TAGS)) {
  for (const m of mods) {
    // The first listed tag the item has decides whether the mod can appear.
    // deno-lint-ignore no-explicit-any
    const w = m.spawn_weights.find((x: any) => x.tag === "default" || tags.includes(x.tag));
    if (!w?.weight || m.stats.length > 2) continue;
    // deno-lint-ignore no-explicit-any
    const avg = (k: string) => m.stats.reduce((s: number, x: any) => s + x[k], 0) / m.stats.length;
    ((tiers[slot] ??= {})[STATS[m.type]] ??= []).push([m.required_level, avg("min"), avg("max")]);
  }
  for (const t of Object.values(tiers[slot])) t.sort((a, b) => a[0] - b[0]);
}
await Deno.writeTextFile("data/gear.json", JSON.stringify({ bases, tiers, flasks, charms }));
console.log(Object.keys(bases).length, "bases");
for (const [s, t] of Object.entries(tiers)) for (const [k, v] of Object.entries(t)) console.log(s, k, JSON.stringify(v));
