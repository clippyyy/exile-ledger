// What you're wearing, how a new item compares with it, and what to look for
// next. Scores are in "points of life": everything else is converted to how
// much life it is roughly worth to a melee character, balanced between
// staying alive and hitting hard.
import { type Item, modKey, type StatTable } from "./items.ts";
import { type Build, weaponOf } from "./build.ts";
import { type Advice, advise, full, per, type Pools } from "./craft.ts";
import { readSaved, writeJson } from "./util.ts";

// [category, level, str, dex, int, armour, evasion, shield, min hit, max hit, attacks/s]
type Base = [string, number, number, number, number, number, number, number, number, number, number];
export interface GearData {
  bases: Record<string, Base>;
  /** slot -> stat -> [level it starts dropping at, lowest roll, highest roll] */
  tiers: Record<string, Record<string, [number, number, number][]>>;
  /** name -> [life or mana, level, amount restored, seconds, charges held] */
  flasks: Record<string, ["life" | "mana", number, number, number, number]>;
  /** name -> level */
  charms: Record<string, number>;
}

export const SLOTS = ["weapon", "helmet", "chest", "gloves", "boots", "belt", "amulet", "ring1", "ring2"] as const;
/** Kept apart from gear: they don't change your stats or count as weak slots. */
const FLASKS = ["lifeflask", "manaflask"] as const, CHARMS = ["charm1", "charm2", "charm3"] as const;
/** Gear too, but most characters with a two-hander leave it empty, and there's no data to
 *  suggest upgrades from. So it counts for your stats and is never weak or missing. */
const WORN = [...SLOTS, "offhand"] as const;
const EVERY = [...WORN, ...FLASKS, ...CHARMS];
export type SlotName = typeof EVERY[number];
const CATEGORY: Record<string, string> = {
  helmet: "armour.helmet",
  chest: "armour.chest",
  gloves: "armour.gloves",
  boots: "armour.boots",
  belt: "accessory.belt",
  amulet: "accessory.amulet",
  ring1: "accessory.ring",
  ring2: "accessory.ring",
};
const OFFHAND = new Set(["armour.shield", "armour.buckler"]);
const kind = (slot: SlotName) => slot === "offhand" ? "off-hand" : slot.replace(/\d$/, "");

type Stat =
  | "life" | "fire" | "cold" | "lightning" | "chaos" | "str" | "dex" | "int" | "speed" | "phys" | "ele"
  | "haste" | "melee" | "lifePct" | "armour" | "evasion" | "shield" | "mana" | "spirit" | "leech" | "regen" | "rarity"
  | "accuracy" | "lifeHit" | "lifeKill" | "armourEle" | "manaRegen";
type Sums = Partial<Record<Stat, number>>;
const RES = ["fire", "cold", "lightning"] as const;
const ATTR = ["str", "dex", "int"] as const;

// Mod text -> the stats it adds to.
const MODS: [string, Sums][] = [
  ["# to maximum Life", { life: 1 }],
  ["#% to Fire Resistance", { fire: 1 }],
  ["#% to Cold Resistance", { cold: 1 }],
  ["#% to Lightning Resistance", { lightning: 1 }],
  ["#% to Chaos Resistance", { chaos: 1 }],
  ["#% to all Elemental Resistances", { fire: 1, cold: 1, lightning: 1 }],
  ["#% to Fire and Cold Resistances", { fire: 1, cold: 1 }],
  ["#% to Fire and Lightning Resistances", { fire: 1, lightning: 1 }],
  ["#% to Cold and Lightning Resistances", { cold: 1, lightning: 1 }],
  ["#% to Fire and Chaos Resistances", { fire: 1, chaos: 1 }],
  ["#% to Cold and Chaos Resistances", { cold: 1, chaos: 1 }],
  ["#% to Lightning and Chaos Resistances", { lightning: 1, chaos: 1 }],
  ["# to Strength", { str: 1 }],
  ["# to Dexterity", { dex: 1 }],
  ["# to Intelligence", { int: 1 }],
  ["# to all Attributes", { str: 1, dex: 1, int: 1 }],
  ["# to Strength and Dexterity", { str: 1, dex: 1 }],
  ["# to Strength and Intelligence", { str: 1, int: 1 }],
  ["# to Dexterity and Intelligence", { dex: 1, int: 1 }],
  ["#% increased Movement Speed", { speed: 1 }],
  ["Adds # to # Physical Damage to Attacks", { phys: 1 }],
  ["Adds # to # Fire damage to Attacks", { ele: 1 }],
  ["Adds # to # Cold damage to Attacks", { ele: 1 }],
  ["Adds # to # Lightning damage to Attacks", { ele: 1 }],
  ["#% increased Attack Speed", { haste: 1 }],
  ["# to Level of all Melee Skills", { melee: 1 }],
  ["# to maximum Mana", { mana: 1 }],
  ["#% increased Mana Regeneration Rate", { manaRegen: 1 }],
  ["# to Spirit", { spirit: 1 }],
  ["Leech #% of Physical Attack Damage as Life", { leech: 1 }],
  ["Leeches #% of Physical Damage as Life", { leech: 1 }],
  ["#% increased maximum Life", { lifePct: 1 }],
  ["# to Armour", { armour: 1 }],
  ["# to Evasion Rating", { evasion: 1 }],
  ["# to maximum Energy Shield", { shield: 1 }],
  ["# Life Regeneration per second", { regen: 1 }],
  ["#% increased Rarity of Items found", { rarity: 1 }],
  ["# to Accuracy Rating", { accuracy: 1 }],
  ["Gain # Life per Enemy Hit with Attacks", { lifeHit: 1 }],
  ["Grants # Life per Enemy Hit", { lifeHit: 1 }],
  ["Gain # Life per enemy killed", { lifeKill: 1 }],
  ["#% of Armour also applies to Elemental Damage", { armourEle: 1 }],
  ["#% of Armour also applies to Fire Damage", { armourEle: 1 / 3 }],
  ["#% of Armour also applies to Cold Damage", { armourEle: 1 / 3 }],
  ["#% of Armour also applies to Lightning Damage", { armourEle: 1 / 3 }],
];

/** Bases that only exist as a unique, so there is no plain one to find. */
const UNIQUE_ONLY = new Set([
  "Ornate Ringmail", "Ancient Mail", "Ancient Visor", "Tenebrous Crown", "Ancient Gauntlets", "Ancient Leggings",
  "Maji Platemail", "Primal Markings", "Tethering Bands", "Covetous Blade", "Cursed Blade", "Primordial Blade",
]);

/** Points for one of each. Resistances and added damage depend on the rest of
 *  your character, so they are worked out below. */
const WORTH: Sums = {
  life: 1, str: 1.5, dex: 0.3, int: 0.1, speed: 10, mana: 0.2, spirit: 0.8, leech: 4, regen: 3, rarity: 0.5, lifeKill: 0.5, manaRegen: 0.3,
};
/** One percent more damage is worth this much of your life (two thirds of a
 *  percent). A fixed number of points would count for less with every level. */
const DAMAGE_LIFE = 1 / 150;
/** Elemental damage next to physical. Equal: every damage passive in the Knight
 *  build raises attack, sword or two-handed damage, whatever its type. */
const ELEMENTAL = 1;
const MELEE_LEVEL = 6; // percent damage per skill level: Charged Slash goes from 133% at 13 to 203% at 20
/** Attacks can miss, and monsters dodge more as they level, so a point of
 *  accuracy is worth more damage early than late: 100 at level 40 is about 1.5%. */
const ACCURACY = 0.6;
/** Life gained per hit is like regeneration while you attack. Area attacks hit
 *  several enemies, so count a little more than one hit per attack. */
const HITS_PER_ATTACK = 1.5;
const ON_HIT = 0.7; // of a point of regeneration, since it stops when you do
/** Evasion and energy shield next to armour. Armour/evasion bases score close to
 *  pure armour: most Strength-side passives and the Knight raise both. */
const EVASION = 0.7, SHIELD = 0.4;

/** Below this, an elemental resistance is a hole that big hits get through. */
export const RES_FLOOR = 30;
/** The most resistance that counts, before anything raises it. */
const CAP = 75;
/** Resistance is worth most when you have least of it. Past 75% the first
 *  10 points still count, since the next act's penalty takes exactly that much;
 *  after that, a little. Elemental points under the floor
 *  are worth far more, so a swap that opens a hole loses even if it adds life.
 *  Points just under the cap still count for more than a point of life: from 75%
 *  to 51% almost doubles the damage that element does to you. */
function resist(total: number, chaos = false): number {
  let v = 0, from = -60;
  const steps = chaos ? [[40, 2], [60, 1.5], [75, 1], [135, 0.1]] : [[RES_FLOOR, 10], [60, 3], [75, 2.5], [85, 1], [135, 0.1]];
  for (const [to, each] of steps) {
    v += Math.max(0, Math.min(total, to) - from) * each;
    from = to;
  }
  return chaos ? v * 0.35 : v;
}

/** The campaign's resistance penalty in 1.0: 10 points an act from Act 2, a
 *  second step late in Act 5 (area level 60 and up), 60 in maps (65 and up). Chaos is spared.
 *  Community guides agree on these; GGG's notes don't list them. */
export function penalty(act: number | null, zone: number | null): number | null {
  if (act === null) return null;
  if (act >= 99 || (zone ?? 0) >= 65) return 60;
  if (act >= 6 || (zone ?? 0) >= 60) return 50;
  if (act === 5) return zone !== null && zone >= 60 ? 50 : 40;
  return Math.max(0, (act - 1) * 10);
}
const PENALTY_STEPS = [0, 10, 20, 30, 40, 50, 60];

export interface Totals {
  name: string;
  level: number;
  fire: number;
  cold: number;
  lightning: number;
  chaos: number;
  str: number;
  dex: number;
  int: number;
}
const EMPTY: Totals = { name: "", level: 1, fire: 0, cold: 0, lightning: 0, chaos: 0, str: 0, dex: 0, int: 0 };
interface Saved {
  totals: Totals | null;
  worn: Partial<Record<SlotName, Item>>;
  /** what the last "Wearing it" replaced, for Undo */
  undo: { slot: SlotName; item: Item | null; totals: Totals | null; sheetAsk?: boolean } | null;
  gems: string[];
  act: number | null;
  area: number | null;
  /** level of the last act or map area, leaving out towns and hideouts */
  zone?: number | null;
  /** the penalty when the sheet's resistances were entered */
  sheetPenalty?: number | null;
  /** swaps since then, which the sheet's numbers only follow by sums */
  sheetSwaps?: number;
  /** a worn piece got another rune, or a first shield went on, and the sheet may or may not count it yet */
  sheetAsk?: boolean;
}

export interface Verdict {
  slot: SlotName;
  /** "first" when we don't know what you wear there yet */
  is: "up" | "same" | "down" | "first" | "unidentified";
  /** it is the piece you have on */
  worn?: true;
  /** whether currency would turn it into an upgrade */
  craft?: Advice;
  points: number;
  changes: { text: string; good: boolean }[];
  /** the reason, where "better than yours" doesn't cover it */
  say?: string;
  /** why you can't put it on right now */
  blocked: string[];
  /** other things worth knowing */
  notes: string[];
}

interface Line {
  text: string;
  /** what you have there now */
  now: string;
}
export interface Target {
  lines: Line[];
  base: string | null;
  gain: number;
  /** nothing realistic beats it before this level */
  goodUntil: number | null;
  craft: string | null;
  vendor: boolean;
  trade: Record<string, unknown> | null;
}

const LABEL: Record<string, string> = {
  life: "life", fire: "fire resistance", cold: "cold resistance", lightning: "lightning resistance",
  chaos: "chaos resistance", str: "Strength", dex: "Dexterity", int: "Intelligence", speed: "movement speed",
  phys: "added physical damage", ele: "added elemental damage", haste: "attack speed",
  melee: "level of melee skills", lifePct: "maximum life", armour: "armour", evasion: "evasion", shield: "energy shield", mana: "mana", spirit: "Spirit", leech: "life leech",
  regen: "life regeneration", rarity: "item rarity", accuracy: "accuracy", armourEle: "of armour against elemental", lifeHit: "life per hit",
  lifeKill: "life per kill", manaRegen: "mana regeneration",
};
/** Trade site totals, which count built-in stats and runes as well. */
const TOTAL: Record<string, string> = {
  fire: "pseudo.pseudo_total_fire_resistance", cold: "pseudo.pseudo_total_cold_resistance",
  lightning: "pseudo.pseudo_total_lightning_resistance", chaos: "pseudo.pseudo_total_chaos_resistance",
  str: "pseudo.pseudo_total_strength",
};
const PERCENT = new Set(["armourEle", "manaRegen", "fire", "cold", "lightning", "chaos", "speed", "haste", "leech", "rarity", "lifePct"]);
const r1 = (n: number) => Math.round(n * 10) / 10;
const amount = (stat: string, n: number) => `${r1(n)}${PERCENT.has(stat) ? "%" : ""} ${LABEL[stat]}`;

export class Gear {
  #state: Saved = { totals: null, worn: {}, undo: null, gems: [], act: null, area: null };
  #saving: Promise<void> = Promise.resolve();
  #mods = new Map<string, Sums>();
  #ids = new Map<string, string[]>();

  #advice = new Map<string, Advice | null>();

  constructor(private file: string, private data: GearData, stats: StatTable, private pools: Pools = {}) {
    for (const [text, sums] of MODS) {
      // Two spellings exist for a few ("damage"/"Damage"); skip what isn't there.
      const key = Object.keys(stats).find((k) => k.toLowerCase() === text.toLowerCase());
      for (const v of key ? stats[key] : []) {
        // Local to the item, so already in its printed damage or defences.
        if ((v.w === "WEAPON" && !sums.leech) || (v.w === "ARMOUR" && (sums.armour || sums.evasion || sums.shield))) continue;
        const ids = Object.values(v.ids)[0];
        this.#mods.set(modKey(ids), sums);
        const only = Object.keys(sums);
        if (only.length === 1) this.#ids.set(only[0], v.ids.explicit ?? ids);
      }
    }
  }

  async load() {
    const s = await readSaved<Saved>(this.file, (s) => !!s.worn && typeof s.worn === "object");
    if (!s) return;
    for (const k of EVERY) if (!Array.isArray(s.worn[k]?.mods) || !s.worn[k]?.props) delete s.worn[k];
    if (!Array.isArray(s.gems)) s.gems = [];
    if (s.totals && Object.entries(EMPTY).some(([k, v]) => typeof s.totals![k as keyof Totals] !== typeof v)) s.totals = null;
    this.#state = { ...this.#state, ...s };
  }
  #save() {
    const snapshot = structuredClone(this.#state);
    this.#saving = this.#saving.then(() => writeJson(this.file, snapshot)).catch((e) =>
      console.error("Could not save your gear:", e.message)
    );
  }

  /** Your sheet, with resistances moved for any penalty step since you entered it. */
  get totals(): Totals {
    const t = this.#state.totals;
    if (!t) return EMPTY;
    const d = this.#shift();
    return d ? { ...t, fire: t.fire - d, cold: t.cold - d, lightning: t.lightning - d } : t;
  }
  get penaltyNow(): number | null {
    return penalty(this.#state.act, this.#state.zone ?? null);
  }
  #shift(): number {
    const was = this.#state.sheetPenalty ?? null, now = this.penaltyNow;
    return was === null || now === null ? 0 : now - was;
  }
  get act() {
    return this.#state.act;
  }
  get area() {
    return this.#state.area;
  }

  // --- changes --------------------------------------------------------------
  setTotals(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const next: Totals = { ...(this.#state.totals ?? EMPTY) };
    for (const [k, v] of Object.entries(raw)) {
      if (k === "name" && typeof v === "string") next.name = v.trim().slice(0, 40);
      else if (Object.hasOwn(EMPTY, k) && k !== "name") {
        if (typeof v !== "number" || !Number.isInteger(v) || v < -200 || v > 5000) return false;
        (next as unknown as Record<string, number>)[k] = v;
      } else return false;
    }
    if (next.level < 1 || next.level > 100) return false;
    if (["fire", "cold", "lightning"].some((k) => Object.hasOwn(raw, k))) {
      this.#state.sheetPenalty = this.penaltyNow;
      this.#state.sheetSwaps = 0;
      this.#state.sheetAsk = false;
    }
    this.#state.totals = next;
    this.#save();
    return true;
  }
  /** From the game's log. True if anything changed. */
  seen(e: { name?: string; level?: number; act?: number | null; area?: number; town?: boolean }): boolean {
    const s = this.#state;
    if (e.level !== undefined) {
      if (!s.totals || e.name !== s.totals.name || e.level === s.totals.level) return false;
      s.totals.level = e.level;
    } else {
      const act = e.act ?? s.act;
      if (act === s.act && e.area === s.area) return false;
      s.act = act;
      s.area = e.area ?? null;
      if (e.act && !e.town) s.zone = e.area ?? null;
    }
    this.#save();
    return true;
  }
  setGem(name: string, have: boolean) {
    const g = new Set(this.#state.gems);
    if (have) g.add(name);
    else g.delete(name);
    this.#state.gems = [...g].slice(0, 300);
    this.#save();
  }
  wear(item: Item, slot: string, build: Build | null, stage: number | null): boolean {
    if (!this.#fits(item, build, stage).includes(slot as SlotName) || !item.identified) return false;
    const at = slot as SlotName, s = this.#state, old = s.worn[at] ?? null;
    if (old && same(old, item) && JSON.stringify(old.props) === JSON.stringify(item.props)) return true; // a double click, which would lose the undo
    s.undo = { slot: at, item: old, totals: structuredClone(s.totals), sheetAsk: s.sheetAsk };
    // The first item you tell us about is already part of your totals. A shield may well be
    // newer than your sheet, since that hand is often empty: ask instead of guessing.
    if (!old && at === "offhand" && s.totals && [...RES, "chaos", ...ATTR].some((k) => this.#sums(item)[k as Stat])) s.sheetAsk = true;
    if (old && s.totals) {
      const a = this.#sums(old), b = this.#sums(item), keys = [...RES, "chaos", ...ATTR] as const;
      if (samePiece(old, item)) {
        // Only its runes changed. Your sheet may already count them, so ask instead of adding them twice.
        if (keys.some((k) => (a[k] ?? 0) !== (b[k] ?? 0))) s.sheetAsk = true;
      } else {
        for (const k of keys) s.totals[k] = Math.round(s.totals[k] + (b[k] ?? 0) - (a[k] ?? 0));
        s.sheetSwaps = (s.sheetSwaps ?? 0) + 1;
      }
    }
    s.worn[at] = structuredClone(item);
    this.#save();
    return true;
  }
  /** You put your shield away, say for a two-hander. */
  bare(): boolean {
    const s = this.#state, old = s.worn.offhand;
    if (!old) return false;
    s.undo = { slot: "offhand", item: old, totals: structuredClone(s.totals), sheetAsk: s.sheetAsk };
    if (s.totals) {
      const a = this.#sums(old);
      for (const k of [...RES, "chaos", ...ATTR] as const) s.totals[k] = Math.round(s.totals[k] - (a[k] ?? 0));
      s.sheetSwaps = (s.sheetSwaps ?? 0) + 1;
    }
    delete s.worn.offhand;
    this.#save();
    return true;
  }
  /** A copy of something you wear may show new quality: keep the latest numbers. */
  refresh(item: Item) {
    const w = EVERY.map((s) => this.#state.worn[s]).find((w) => w && same(w, item));
    if (!w || JSON.stringify(w.props) === JSON.stringify(item.props)) return;
    w.props = structuredClone(item.props);
    this.#save();
  }
  undo(): boolean {
    const u = this.#state.undo;
    if (!u) return false;
    const t = this.#state.totals;
    // Take back only what the swap changed, so later edits and level-ups stay.
    const on = this.#state.worn[u.slot];
    if (u.item && on && samePiece(u.item, on)) this.#state.sheetAsk = !!this.#state.sheetAsk && !!u.sheetAsk;
    else if (u.item && t) {
      const a = this.#sums(on), b = this.#sums(u.item);
      for (const k of [...RES, "chaos", ...ATTR] as const) t[k] = Math.round(t[k] + (b[k] ?? 0) - (a[k] ?? 0));
    }
    if (!u.item) this.#state.sheetAsk = !!this.#state.sheetAsk && !!u.sheetAsk;
    if (u.item) this.#state.worn[u.slot] = u.item;
    else delete this.#state.worn[u.slot];
    this.#state.undo = null;
    this.#save();
    return true;
  }

  // --- comparing ------------------------------------------------------------
  /** "" until a build or the one you're wearing says what kind you use. */
  #weapon(build: Build | null, stage: number | null): string {
    return (stage === null ? null : weaponOf(build?.stages[stage])) ?? build?.stages.map(weaponOf).find(Boolean) ??
      this.#state.worn.weapon?.category ?? "";
  }
  #fits(item: Item, build: Build | null, stage: number | null): SlotName[] {
    if (!item.category) return [];
    const weapon = this.#weapon(build, stage);
    if (weapon ? item.category === weapon : item.category.startsWith("weapon.")) return ["weapon"];
    if (item.category === "flask") return [/Life/.test(item.itemClass) ? "lifeflask" : "manaflask"];
    if (item.category === "flask.charm") return CHARMS.slice(0, this.#charmSlots());
    if (OFFHAND.has(item.category)) return ["offhand"];
    return SLOTS.filter((s) => CATEGORY[s] === item.category);
  }

  // --- flasks and charms ----------------------------------------------------
  /** How good a flask is: what it restores, how fast, and how often. Rough, like
   *  all scores here. `as` scores another base with this one's mods and quality. */
  #flask(item: Item | null | undefined, as?: string) {
    const b = this.data.flasks[as ?? item?.base ?? ""];
    if (!b) return null;
    const sum = (re: RegExp) => (item?.mods ?? []).reduce((s, m) => {
      const n = parseFloat(m.text.match(re)?.[1] ?? "0");
      return s + (/reduced|less/.test(m.text) ? -n : n);
    }, 0);
    const amount = b[2] * (1 + (item?.props?.quality ?? 0) / 100) * (1 + sum(/^([\d.]+)% (?:increased|reduced) (?:Amount|Life|Mana) Recovered/) / 100);
    const low = sum(/^([\d.]+)% more Recovery if used while on Low/);
    const all = item?.mods.some((m) => /^Instant Recovery/.test(m.text));
    const instant = all ? 100 : sum(/^([\d.]+)% of Recovery applied Instantly/);
    const time = b[3] / (1 + sum(/^([\d.]+)% (?:increased|reduced) Recovery rate/) / 100) * (1 - instant / 100);
    const charges = b[4] * (1 + sum(/^([\d.]+)% (?:increased|reduced) maximum Charges/) / 100);
    const per = 10 * (1 + sum(/^([\d.]+)% (?:increased|reduced) Charges per use/) / 100);
    const gained = sum(/^([\d.]+)% (?:increased|reduced) Charges gained/);
    const refill = 1 + gained / 100 + sum(/^([\d.]+)% Chance to gain a charge when you kill/i) / 100 + sum(/^Gains ([\d.]+) Charges per Second/i) * 2;
    const score = amount * (1 + low / 200) * (4 / Math.max(0.5, time)) ** 0.3 * (charges / 75) ** 0.3 * refill ** 0.6 / (per / 10) ** 0.9;
    return { kind: b[0], level: b[1], amount, low, time, uses: Math.floor(charges / per + 1e-6), refill, score };
  }
  #compareFlask(item: Item, slot: SlotName): Verdict {
    const v: Verdict = { slot, is: "first", points: 0, changes: [], blocked: [], notes: [] };
    if (this.#state.totals && item.props!.level > this.totals.level) v.blocked.push(`needs level ${item.props!.level}`);
    if (!item.identified) return { ...v, is: "unidentified" };
    const a = this.#flask(this.#state.worn[slot]), b = this.#flask(item);
    if (!a || !b) return v;
    const say = (d: number, unit: string) => {
      if (d) v.changes.push({ text: `${d > 0 ? "+" : "−"}${Math.abs(d)}${unit}`, good: d > 0 });
    };
    say(Math.round(b.amount - a.amount), ` ${a.kind} per use`);
    const t = r1(a.time - b.time);
    if (t) v.changes.push({ text: `${Math.abs(t)} s ${t > 0 ? "faster" : "slower"}`, good: t > 0 });
    say(b.uses - a.uses, Math.abs(b.uses - a.uses) === 1 ? " use when full" : " uses when full");
    say(Math.round((b.refill / a.refill - 1) * 100), "% refill speed");
    say(Math.round(b.low - a.low), `% recovery on low ${a.kind}`);
    if (item.rarity === "Unique") v.notes.push("Its special effects aren't scored, so read them yourself.");
    v.points = (b.score / a.score - 1) * 100;
    v.is = v.points >= 8 ? "up" : v.points <= -8 ? "down" : "same";
    return v;
  }
  #flaskTarget(slot: SlotName): Target {
    const worn = this.#state.worn[slot], now = this.#flask(worn), kind = slot === "lifeflask" ? "life" : "mana";
    const out: Target = { lines: [], base: null, gain: 0, goodUntil: null, craft: null, vendor: false, trade: null };
    const better = this.#betterFlasks(slot), open = better.filter(([, b]) => b[1] <= this.totals.level);
    const best = open.sort((a, b) => this.#flask(worn, b[0])!.score - this.#flask(worn, a[0])!.score)[0]?.[0];
    if (!best) {
      out.goodUntil = Math.min(100, ...better.map(([, b]) => b[1]));
      if (worn && worn.rarity === "Normal" && !worn.corrupted) out.craft = "Yours has no mods yet. An Orb of Transmutation and an Orb of Augmentation are cheap and worth using on it.";
      else if (worn && worn.rarity === "Magic" && worn.mods.length === 1 && !worn.corrupted) out.craft = "Yours has one mod. An Orb of Augmentation adds a second.";
      return out;
    }
    const plain = this.#flask(null, best)!;
    out.lines = [{ text: best, now: now && worn ? worn.base : "" }];
    out.gain = now ? (this.#flask(worn, best)!.score / now.score - 1) * 100 : 0;
    out.craft = `A plain one restores ${plain.amount} ${kind} over ${plain.time} s. ${
      now && plain.score < now.score * 1.08 ? "It only beats yours once it has mods, so use" : "Use"
    } an Orb of Transmutation, then an Orb of Augmentation.`;
    out.vendor = !!now && now.level <= this.totals.level - 8;
    return out;
  }
  /** Flask bases that would beat yours if they had the same mods. */
  #betterFlasks(slot: SlotName) {
    const worn = this.#state.worn[slot], now = this.#flask(worn), kind = slot === "lifeflask" ? "life" : "mana";
    return Object.entries(this.data.flasks).filter(([n, b]) =>
      b[0] === kind && / (Life|Mana) Flask$/.test(n) && (!now || this.#flask(worn, n)!.score >= now.score * 1.08)
    );
  }

  /** Your belt says how many charms you can use. */
  #charmSlots(): number {
    const n = (this.#state.worn.belt?.mods ?? []).reduce((s, m) => s + Number(m.text.match(/(\d+) Charm Slots?$/)?.[1] ?? 0), 0);
    return Math.min(3, Math.max(1, n));
  }
  /** The charms your build uses, in its order, as many as you can use now. */
  #charms(build: Build | null, stage: number | null) {
    const listed = (i: number) => [...new Set((build?.stages[i]?.slots ?? []).filter((s) => s.category === "flask.charm" && s.base).map((s) => s.base!))];
    let all = stage === null ? [] : listed(stage);
    if (!all.length) all = (build?.stages ?? []).map((_, i) => listed(i)).findLast((l) => l.length) ?? [];
    const want = all.filter((c) => (this.data.charms[c] ?? 1) <= this.totals.level).slice(0, this.#charmSlots());
    const slots = CHARMS.slice(0, this.#charmSlots()), worn = slots.map((s) => this.#state.worn[s]?.base);
    const missing = want.filter((c) => !worn.includes(c));
    // Slots that are empty or hold a charm the build doesn't use, emptiest first.
    const open = slots.filter((_, i) => !want.includes(worn[i] ?? "")).sort((a, b) => Number(!!this.#state.worn[a]) - Number(!!this.#state.worn[b]));
    return { all, want, missing, open, slots };
  }
  #compareCharm(item: Item, build: Build | null, stage: number | null): Verdict {
    const { all, want, missing, open, slots } = this.#charms(build, stage), worn = this.#state.worn;
    const twin = slots.find((s) => worn[s]?.base === item.base);
    const slot = twin ?? open[0] ?? slots[0];
    const v: Verdict = { slot, is: "first", points: 0, changes: [], blocked: [], notes: [] };
    if (this.#state.totals && item.props!.level > this.totals.level) v.blocked.push(`needs level ${item.props!.level}`);
    if (!item.identified) return { ...v, is: "unidentified" };
    if (twin) return { ...v, is: "same", say: "It's the same kind as yours. Charms aren't scored, so compare the mods yourself." };
    if (!worn[slot]) return missing.includes(item.base) ? { ...v, say: "Your build uses this charm. Put it on if you aren't using it already." } : v;
    if (missing.includes(item.base)) return { ...v, is: "up", points: 50, say: "Your build uses this charm." };
    if (all.includes(item.base)) {
      const early = (this.data.charms[item.base] ?? 1) > this.totals.level;
      return { ...v, is: "down", say: early ? "Your build uses it later, so keep it for then." : "Your build uses it too, once you have another charm slot." };
    }
    return { ...v, is: "same", say: want.length ? `Your build uses ${want.join(" and ")} instead.` : "Your build doesn't say which charms to use, and charms aren't scored." };
  }
  #charmTarget(slot: SlotName, c: { missing: string[]; open: SlotName[] }): Target {
    const next = c.open.indexOf(slot) >= 0 ? c.missing[c.open.indexOf(slot)] : undefined, worn = this.#state.worn[slot];
    return {
      lines: next ? [{ text: next, now: worn?.base ?? "" }] : [], base: null, gain: next && worn ? 50 : 0, goodUntil: null, vendor: false, trade: null,
      craft: next ? "Your build lists it. Any one will do to start with." : null,
    };
  }
  /** Flask and charm names the loot filter should point out. */
  #pickups(build: Build | null, stage: number | null): string[] {
    const flasks = FLASKS.filter((s) => this.#flask(this.#state.worn[s])).flatMap((s) => this.#betterFlasks(s).map(([n]) => n));
    return [...flasks, ...this.#charms(build, stage).missing].sort();
  }
  #sums(item: Item | null | undefined, only?: (type: string) => boolean): Sums {
    const out: Sums = {};
    for (const m of item?.mods ?? []) {
      if (only && !only(m.type)) continue;
      const sums = this.#mods.get(modKey(m.ids));
      if (!sums || m.value === null) continue;
      for (const k of Object.keys(sums) as Stat[]) out[k] = (out[k] ?? 0) + m.value;
    }
    return out;
  }
  #dps(item: Item | null | undefined) {
    const p = item?.props;
    return p?.aps ? { phys: p.phys * p.aps, ele: p.ele * p.aps, all: (p.phys + p.ele * ELEMENTAL) * p.aps } : null;
  }
  /** Average hit of your weapon, to judge what a few points of added damage do. */
  #hit(): number {
    const p = this.#state.worn.weapon?.props;
    return p && p.phys + p.ele > 0 ? p.phys + p.ele * ELEMENTAL : 12 + this.totals.level * 1.6;
  }
  /** Points for one percent more damage: a share of your life, estimated from
   *  your level, Strength and the flat life on what you wear. */
  #damage(): number {
    const { level, str } = this.totals;
    const worn = WORN.reduce((n, s) => n + (this.#sums(this.#state.worn[s]).life ?? 0), 0);
    return (28 + 12 * level + 2 * str + worn) * DAMAGE_LIFE;
  }
  /** Points for these stats on top of the rest of your character. */
  #points(sums: Sums, defence: number, without: Totals): number {
    const L = this.totals.level;
    defence += (sums.armour ?? 0) + (sums.evasion ?? 0) * EVASION + (sums.shield ?? 0) * SHIELD;
    const perArmour = 0.2 * 28 / Math.max(28, L);
    // Armour that also stops elemental hits: as good as that much armour again.
    const armour = WORN.reduce((n, s) => n + (this.#state.worn[s]?.props?.armour ?? 0), 0);
    let v = (defence + (sums.armourEle ?? 0) / 100 * armour) * perArmour + (sums.lifePct ?? 0) * (28 + 12 * L + 2 * without.str) / 100;
    for (const [k, n] of Object.entries(sums) as [Stat, number][]) v += (WORTH[k] ?? 0) * n;
    for (const k of RES) v += resist(without[k] + (sums[k] ?? 0)) - resist(without[k]);
    v += resist(without.chaos + (sums.chaos ?? 0), true) - resist(without.chaos, true);
    const damage = ((sums.phys ?? 0) + (sums.ele ?? 0) * ELEMENTAL) / this.#hit() * 100 + (sums.haste ?? 0) +
      (sums.melee ?? 0) * MELEE_LEVEL + (sums.accuracy ?? 0) * ACCURACY / Math.max(10, L);
    v += (sums.lifeHit ?? 0) * (this.#state.worn.weapon?.props?.aps || 1.2) * HITS_PER_ATTACK * ON_HIT * WORTH.regen!;
    return v + damage * this.#damage();
  }
  #without(item: Item | null | undefined): Totals {
    const t = { ...this.totals }, s = this.#sums(item);
    for (const k of [...RES, "chaos", ...ATTR] as const) t[k] -= s[k] ?? 0;
    return t;
  }
  #defence = (i: Item | null | undefined) =>
    (i?.props?.armour ?? 0) + (i?.props?.evasion ?? 0) * EVASION + (i?.props?.shield ?? 0) * SHIELD;

  judge(item: Item, build: Build | null, stage: number | null, prices?: Record<string, number>): Verdict | null {
    const slots = this.#fits(item, build, stage);
    if (!slots.length || !item.props) return null;
    if (item.category!.startsWith("flask")) {
      const on = slots.find((s) => this.#state.worn[s] && same(this.#state.worn[s]!, item));
      if (on) return { slot: on, is: "same", worn: true, points: 0, changes: [], blocked: [], notes: [] };
      return item.category === "flask" ? this.#compareFlask(item, slots[0]) : this.#compareCharm(item, build, stage);
    }
    const on = slots.find((s) => {
      const w = this.#state.worn[s];
      return w && same(w, item);
    });
    // Rare names are random: the same one again is your own ring, just changed.
    const named = slots.filter((s) => {
      const w = this.#state.worn[s];
      return w && item.rarity === "Rare" && w.rarity === "Rare" && w.name === item.name && w.base === item.base;
    });
    const all = (on ? [on] : named.length === 1 ? named : slots).map((s) => this.#compare(item, s));
    if (on) all[0].worn = true;
    // Two rings: an empty finger first, then the one it improves most.
    const v = all.find((v) => v.is === "first") ?? all.sort((a, b) => b.points - a.points)[0];
    // There are no crafting odds for shields.
    if (prices && v.slot !== "offhand" && item.props.level <= this.totals.level + 2 && (on || v.is === "same" || v.is === "down")) {
      const a = this.#craft(item, v.slot, prices);
      const own = on ? null : this.#state.worn[v.slot], b = a && own ? this.#craft(own, v.slot, prices) : null;
      // Point to your own item when orbs do more there, whether or not this one is worth it alone.
      if (a) v.craft = b && b.call !== "save" && per(b) <= per(a)
        ? { ...a, call: "save", better: { steps: b.steps, cost: b.cost, chance: b.chance } }
        : a;
      const room = a?.call === "save" && !v.craft?.better ? null : this.#room(item, v.slot);
      if (room) v.notes.push(room);
    }
    return v;
  }

  /** The list of mods this item can roll. */
  #pool(item: Item, slot: SlotName) {
    const b = this.data.bases[item.base], armour = ["str", "dex", "int"].filter((_, i) => b?.[5 + i]).join("_");
    return this.pools[slot === "weapon" ? item.category! : item.category!.startsWith("armour") ? `${kind(slot)}.${armour}` : kind(slot)];
  }
  /** Says which useful mods can't be added any more, if its places are taken. */
  #room(item: Item, slot: SlotName): string | null {
    const f = full(item, this.#pool(item, slot));
    if (!f) return null;
    if (f.prefixes && f.suffixes) return "It already has six mods, so orbs can't add another.";
    const stats = new Set<string>();
    for (const k of f.out) {
      const [name, id] = k.includes(":") ? k.split(":") : [null, k];
      if (name === "physPct" || name === "physFlat") stats.add("phys");
      else if (name === "aps") stats.add("haste");
      else if (!name) for (const s of Object.keys(this.#mods.get(id) ?? {})) stats.add((RES as readonly string[]).includes(s) ? "res" : s);
    }
    const names = [["life", "life"], ["speed", "movement speed"], ["phys", "physical damage"], ["res", "resistances"], ["haste", "attack speed"],
      ["melee", "melee skill levels"], ["str", "Strength"]].filter(([k]) => stats.has(k)).map(([, n]) => n).slice(0, 4);
    if (!names.length) return null;
    return `Its ${f.prefixes ? "prefixes" : "suffixes"} are full, so orbs can't add ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ` : ""}${names.at(-1)}.`;
  }
  #craft(item: Item, slot: SlotName, prices: Record<string, number>): Advice | null {
    const worn = this.#state.worn[slot], p = item.props!;
    const key = JSON.stringify([item.mods, item.base, item.rarity, item.itemLevel, item.corrupted, p, slot, worn?.mods, worn?.props, this.totals, this.#hit(), prices]);
    if (this.#advice.has(key)) return this.#advice.get(key)!;
    const without = this.#without(worn), own = this.#sums(item), old = this.#dps(worn), mine = this.#points(this.#sums(worn), this.#defence(worn), without);
    // Percent bonuses already on the item share their effect with new ones.
    const percent = (re: RegExp) => item.mods.filter((m) => re.test(m.text)).reduce((s, m) => s + (m.value ?? 0), 0);
    const physNow = 1 + percent(/^\d+% increased Physical Damage$/) / 100, defNow = 1 + percent(/^\d+% increased (Armour|Evasion|Energy Shield)/) / 100;
    const hasteNow = 1 + percent(/^\d+% increased Attack Speed$/) / 100;
    const advice = advise(item, this.#pool(item, slot), prices, Math.max(8, slot === "weapon" ? 3 * this.#damage() : 0), (added) => {
      const sums = { ...own }, l: Record<string, number> = {};
      for (const [stat, n] of added) {
        const [name, id] = stat.includes(":") ? stat.split(":") : [null, stat];
        if (name) l[name] = (l[name] ?? 0) + n;
        else for (const k of Object.keys(this.#mods.get(id) ?? {}) as Stat[]) sums[k] = (sums[k] ?? 0) + n;
      }
      const g = (k: string) => l[k] ?? 0;
      if (slot === "weapon") {
        if (!old) return 0;
        const phys = (p.phys / physNow + g("physFlat")) * (physNow + g("physPct") / 100);
        const dps = (phys + (p.ele + g("eleFlat")) * ELEMENTAL) * p.aps * (hasteNow + g("aps") / 100) / hasteNow;
        return this.#points(sums, 0, without) - mine + (dps - old.all) / old.all * 100 * this.#damage();
      }
      const flat = g("armour") + g("evasion") * EVASION + g("shield") * SHIELD;
      const defence = (this.#defence(item) / defNow + flat) * (defNow + g("defPct") / 100);
      return this.#points(sums, defence, without) - mine;
    });
    if (this.#advice.size > 300) this.#advice.clear();
    this.#advice.set(key, advice);
    return advice;
  }

  /** The same item with its runes taken out. */
  #plain(item: Item): Item {
    const sum = (re: RegExp, rune: boolean) =>
      item.mods.filter((m) => re.test(m.text) && (!rune || m.type === "rune")).reduce((s, m) => s + (m.value ?? 0), 0);
    const left = (re: RegExp) => 1 - sum(re, true) / (100 + sum(re, false));
    const p = { ...item.props! }, def = left(/^\d+% increased (Armour|Evasion|Energy Shield)/);
    p.phys *= left(/^\d+% increased Physical Damage$/);
    p.ele = Math.max(0, p.ele - sum(/^Adds .* (Fire|Cold|Lightning|Chaos) Damage$/, true));
    p.aps *= left(/^\d+% increased Attack Speed$/);
    p.armour *= def;
    p.evasion *= def;
    p.shield *= def;
    return { ...item, props: p, mods: item.mods.filter((m) => m.type !== "rune") };
  }
  #compare(item: Item, slot: SlotName): Verdict {
    const worn = this.#state.worn[slot], t = this.totals, p = item.props!;
    const v: Verdict = { slot, is: "first", points: 0, changes: [], blocked: [], notes: [] };
    const without = this.#without(worn), now = this.#sums(worn), next = this.#sums(item);
    if (this.#state.totals) {
      if (p.level > t.level) v.blocked.push(`needs level ${p.level}`);
      for (const k of ATTR) {
        const have = without[k] + (next[k] ?? 0);
        if (p[k] > have) v.blocked.push(`needs ${p[k] - have} more ${LABEL[k]}`);
        else if (p[k] > without[k] && !(worn && same(worn, item))) {
          v.notes.push(`It needs ${p[k]} ${LABEL[k]} and you'd have ${without[k]} before putting it on. Its own +${next[k]} may not count towards that.`);
        }
      }
    }
    if (!item.identified) return { ...v, is: "unidentified" };
    if (slot === "offhand" && !(worn && same(worn, item))) v.notes.push(`Its block chance ${item.rarity === "Unique" ? "and special effects aren't" : "isn't"} scored, so compare ${item.rarity === "Unique" ? "those" : "that"} yourself.`);
    if (!worn) return v;

    const a = this.#dps(worn), b = this.#dps(item);
    if (slot === "weapon" && (!a || !b)) {
      return { ...v, is: "same", say: "Only weapons with attack damage are scored, so compare the mods yourself." };
    }
    const versus = (w: Item) => {
      const d = this.#dps(w);
      return this.#points(next, this.#defence(item), without) - this.#points(this.#sums(w), this.#defence(w), without) +
        (slot === "weapon" && d && b ? (b.all - d.all) / d.all * 100 * this.#damage() : 0);
    };
    v.points = versus(worn);
    if (slot === "weapon" && a && b) {
      for (const [k, name] of [["phys", "physical DPS"], ["ele", "elemental DPS"]] as const) {
        const d = Math.round(b[k] - a[k]);
        if (d) v.changes.push({ text: `${d > 0 ? "+" : "−"}${Math.abs(d)} ${name}`, good: d > 0 });
      }
    }
    for (const k of Object.keys(LABEL) as Stat[]) {
      const d = r1((next[k] ?? 0) - (now[k] ?? 0));
      // Half a point of damage isn't worth a mention.
      if (d && !(["phys", "ele"].includes(k) && Math.abs(d) < 1)) v.changes.push({ text: `${d > 0 ? "+" : "−"}${amount(k, Math.abs(d))}`, good: d > 0 });
    }
    for (const [k, name] of [["armour", "armour"], ["evasion", "evasion"], ["shield", "energy shield"]] as const) {
      const d = p[k] - (worn.props?.[k] ?? 0);
      if (d) v.changes.push({ text: `${d > 0 ? "+" : "−"}${Math.abs(d)} ${name}`, good: d > 0 });
    }
    const block = (p.block ?? 0) - (worn.props?.block ?? 0);
    if (block) v.changes.push({ text: `${block > 0 ? "+" : "−"}${Math.abs(block)}% block chance`, good: block > 0 });
    for (const k of ATTR) {
      const left = without[k] + (next[k] ?? 0);
      const bad = WORN.filter((s) => s !== slot && (this.#state.worn[s]?.props?.[k] ?? 0) > left);
      if (bad.length) v.notes.push(`You'd be short of ${LABEL[k]} for your ${bad.map(kind).join(" and ")}.`);
    }
    for (const k of RES) {
      const after = without[k] + (next[k] ?? 0), before = t[k];
      if (after >= before || after >= CAP) continue;
      if (before >= CAP) v.notes.push(`It would take your ${LABEL[k]} off the cap: ${before}% to ${after}%.`);
      else if (after < RES_FLOOR) v.notes.push(`It would drop your ${LABEL[k]} to ${after}%.`);
      else v.notes.push(`It would lower your ${LABEL[k]}, already under the cap, from ${before}% to ${after}%.`);
    }
    if (item.rarity === "Unique" && slot !== "offhand") v.notes.push("Its special effects aren't scored, so read them yourself.");
    if (worn.rarity === "Unique") v.notes.push(`You'd lose the special effects of ${worn.name}, which aren't scored.`);
    for (const m of worn.mods) {
      if (m.type === "enchant" && /^Allocates /.test(m.text) && !item.mods.some((n) => n.text === m.text)) {
        v.notes.push(`You'd lose your anointment (${m.text}), which isn't scored. Count the cost of anointing again.`);
      }
    }
    // Melee skills in 1.0 cost a lot of mana, and the sheet doesn't tell us your pool.
    const recoup = (i: Item) => i.mods.some((m) => /Recouped as Mana$/.test(m.text));
    const mana = Math.round((next.mana ?? 0) - (now.mana ?? 0));
    if (mana <= -40 || (recoup(worn) && !recoup(item))) {
      v.notes.push(`It would cost you ${mana < 0 ? `${-mana} maximum mana` : ""}${mana < 0 && recoup(worn) && !recoup(item) ? " and " : ""}${recoup(worn) && !recoup(item) ? "your damage recouped as mana" : ""}. Check that your skills don't run dry.`);
    }
    const enough = Math.max(8, slot === "weapon" ? 3 * this.#damage() : 0);
    v.is = v.points >= enough ? "up" : v.points <= -enough ? "down" : "same";
    // A Forgemark turns each marked mod into a random fractured one, once per item.
    // The plain ones are for item level 64 and below; Bloodvials take over from 65.
    if (v.is !== "down" && item.rarity === "Rare" && !item.corrupted && (item.itemLevel ?? 99) <= 64 && !item.mods.some((m) => m.type === "fractured")) {
      const dead = item.mods.filter((m) => m.type === "explicit" && !Object.keys(this.#mods.get(modKey(m.ids)) ?? {}).length);
      if (dead.length && dead.length <= 2) {
        v.notes.push(`${dead.map((m) => `“${m.text}”`).join(" and ")} ${dead.length > 1 ? "aren't" : "isn't"} scored for you. If you don't need ${dead.length > 1 ? "them" : "it"}, a Forgemark at the Reforging Bench turns ${dead.length > 1 ? "each" : "it"} into a random fractured mod (once per item).`);
      }
    }
    if (v.is !== "up" && !item.mods.some((m) => m.type === "rune") && versus(this.#plain(worn)) >= enough) {
      v.notes.push("Yours only wins because of its runes. With runes of its own, this one would be better.");
    }
    return v;
  }

  // --- what to look for next ------------------------------------------------
  #level(): number {
    return this.totals.level;
  }
  /** The roll to ask for: common at your level, or the next tier above what you have. */
  #roll(slot: string, stat: string, have: number, generous: boolean): number | null {
    const open = (this.data.tiers[slot]?.[stat] ?? []).filter((t) => t[0] <= this.#level());
    if (!open.length) return null;
    const usual = open[Math.max(0, open.length - (generous ? 1 : 2))][1];
    return have >= usual ? open.find((t) => t[1] > have)?.[1] ?? have : usual;
  }
  #expected(base: Base) {
    const pct = this.#roll("weapon", "localPct", 0, false) ?? 40;
    return { dps: (base[8] + base[9]) / 2 * (1 + pct / 100) * base[10], pct };
  }
  /** The best base you can put on, by attributes and level. */
  #bestBase(slot: SlotName, category: string): [string, Base] | null {
    if (!/^(weapon|armour)/.test(category)) return null;
    const t = this.totals, score = (b: Base) => category.startsWith("weapon") ? (b[8] + b[9]) * b[10] : b[5] + b[6] * EVASION;
    const free = this.#without(this.#state.worn[slot]);
    return Object.entries(this.data.bases)
      .filter(([name, b]) => b[0] === category && !UNIQUE_ONLY.has(name) && b[1] <= t.level && b[2] <= free.str && b[3] <= free.dex &&
        b[4] <= free.int && score(b) > 0)
      .sort((a, b) => score(b[1]) - score(a[1]))[0] ?? null;
  }

  target(slot: SlotName, category: string): Target {
    const worn = this.#state.worn[slot], now = this.#sums(worn), where = kind(slot), L = this.#level();
    const best = this.#bestBase(slot, category);
    const out: Target = { lines: [], base: best?.[0] ?? null, gain: 0, goodUntil: null, craft: null, vendor: false, trade: null };
    const wornLevel = worn ? this.data.bases[worn.base]?.[1] ?? 0 : 0;
    // Only what you could put on: your level, and attributes from your sheet if you entered it.
    const attrs = this.#state.totals ? { str: this.totals.str, dex: this.totals.dex, int: this.totals.int } : {};
    const trade = (extra: Record<string, unknown>) => ({ category, level: L, mods: [], ...attrs, ...extra });

    if (slot === "weapon") {
      const a = this.#dps(worn), p = best ? this.#expected(best[1]) : null;
      if (!p) return out;
      // Beats the whole sword you have: elemental damage and other mods too.
      const need = 1.1 + Math.max(0, this.#points(now, 0, this.#without(worn))) / 100 / this.#damage();
      const floor = Math.ceil(a ? Math.max(a.all * need, Math.min(a.all * 1.25, p.dps)) : p.dps);
      out.gain = a ? (p.dps - a.all) / a.all * 100 * this.#damage() : 0;
      // The ceiling: top damage tier and a decent flat roll on the best base.
      if (a && floor > p.dps * 1.5) {
        out.goodUntil = this.#nextBase(category, L);
        out.gain = 0;
        return out;
      }
      out.lines = [{ text: `${floor}+ physical DPS`, now: a ? `${Math.round(a.phys)}` : "" }];
      // Only suggest a new base or a vendor sword if an average one would beat yours.
      if (!a || p.dps > a.all) {
        out.craft = `A plain ${best![0]} with ${p.pct}%+ increased Physical Damage gets to about ${Math.round(p.dps)} DPS.`;
        out.vendor = wornLevel <= L - 8;
      } else out.base = null;
      out.trade = trade({ pdps: floor });
      return out;
    }

    const without = this.#without(worn), tiers = this.data.tiers[where] ?? {};
    // A ring's built-in stat comes with the base; a rune is yours to add again.
    const built = this.#sums(worn, (t) => t === "implicit"), rolled = this.#sums(worn, (t) => t !== "implicit" && t !== "rune");
    const wornPoints = this.#points(now, this.#defence(worn), without);
    const base = best ? best[1][5] + best[1][6] * EVASION : 0;
    for (const generous of [false, true]) {
      // Pick the three stats that help you most at a roll you can expect.
      const picks = Object.keys(tiers).map((s) => {
        const own = this.#roll(where, s, rolled[s as Stat] ?? 0, generous), roll = own === null ? null : own + (built[s as Stat] ?? 0);
        return { s: s as Stat, roll, worth: roll === null ? 0 : this.#points({ [s]: roll }, 0, without) };
      }).filter((x) => x.roll !== null).sort((a, b) => b.worth - a.worth).slice(0, 3);
      const sums = Object.fromEntries(picks.map((x) => [x.s, x.roll!])) as Sums;
      out.gain = this.#points(sums, base, without) - wornPoints;
      out.lines = picks.map((x) => ({ text: amount(x.s, x.roll!).replace(/^([\d.]+)(%?)/, "$1$2+"), now: worn ? amountShort(x.s, now[x.s] ?? 0) : "" }));
      const total = (p: typeof picks) => this.#points(Object.fromEntries(p.map((x) => [x.s, x.roll!])) as Sums, base, without) - wornPoints;
      out.trade = trade({
        mods: picks.filter((x) => TOTAL[x.s] || this.#ids.has(x.s)).map((x) => ({
          ids: TOTAL[x.s] ? [TOTAL[x.s]] : this.#ids.get(x.s),
          value: r1(x.roll!),
          // Without this one it would no longer beat yours.
          must: !!worn && total(picks.filter((y) => y !== x)) < 8,
        })),
      });
      if (!worn || out.gain >= 8) break;
    }
    if (worn && out.gain < 8) {
      const unlocks = Object.values(tiers).flatMap((t) => t.map((x) => x[0])).filter((l) => l > L);
      out.goodUntil = unlocks.length ? Math.min(...unlocks) : 100;
      out.lines = [];
      out.trade = null;
      out.gain = 0;
      return out;
    }
    out.vendor = !!worn && best !== null && wornLevel <= L - 10;
    out.craft = best
      ? `Start from a plain ${best[0]}. Transmutation, then Augmentation, and a Regal Orb if both mods are on this list.`
      : `Start from a plain ${where} with a resistance or life built in.`;
    return out;
  }
  #nextBase(category: string, level: number): number {
    const l = Object.values(this.data.bases).filter((b) => b[0] === category && b[1] > level).map((b) => b[1]);
    return l.length ? Math.min(...l) : 100;
  }

  /** The stage of the build that fits the act you're in. */
  stageFor(build: Build | null): number | null {
    const act = this.#state.act;
    if (!build || act === null) return null;
    // "ACT 3", "ACTS 3-6", "Act 1 & 2", "Act 4 to Endgame".
    const i = build.stages.findIndex((s) => {
      const m = /^acts?\s+(\d+)(?:\s*(?:-|–|&|to)\s*(\d+|endgame))?\b/i.exec(s.name);
      if (!m) return false;
      const hi = m[2] === undefined ? +m[1] : /endgame/i.test(m[2]) ? Infinity : +m[2];
      return act >= +m[1] && act <= hi;
    });
    return i >= 0 ? i : act > 6 ? build.stages.length - 1 : null;
  }

  view(build: Build | null, stage: number | null) {
    const weapon = this.#weapon(build, stage);
    const known = SLOTS.filter((s) => this.#state.worn[s]).length;
    const slots: { slot: SlotName; category: string; item: Item | null; has: string[]; target: Target; weak: boolean }[] = SLOTS.map((slot) => {
      const category = slot === "weapon" ? weapon : CATEGORY[slot];
      const item = this.#state.worn[slot] ?? null;
      const dps = this.#dps(item);
      const sums = this.#sums(item);
      const has = (Object.keys(LABEL) as Stat[]).filter((k) => sums[k]).map((k) => amount(k, sums[k]!));
      if (slot === "weapon" && dps) has.unshift(`${Math.round(dps.phys)} physical DPS`, ...(dps.ele ? [`${Math.round(dps.ele)} elemental DPS`] : []));
      else if (item?.props?.armour) has.push(`${item.props.armour} armour`);
      return { slot, category, item, has, target: this.target(slot, category), weak: false };
    });
    const off = this.#state.worn.offhand;
    if (off) {
      const sums = this.#sums(off), has = (Object.keys(LABEL) as Stat[]).filter((k) => sums[k]).map((k) => amount(k, sums[k]!));
      if (off.props?.armour) has.push(`${off.props.armour} armour`);
      if (off.props?.block) has.push(`${off.props.block}% block chance`);
      const target: Target = { lines: [], base: null, gain: 0, goodUntil: null, craft: null, vendor: false, trade: null };
      slots.splice(1, 0, { slot: "offhand", category: off.category!, item: off, has, target, weak: false });
    }
    const weak = slots.filter((s) => s.item && s.target.gain > 0).sort((a, b) => b.target.gain - a.target.gain).slice(0, 3);
    for (const s of weak) s.weak = known >= 5;
    const charms = this.#charms(build, stage);
    const extra = [...FLASKS, ...charms.slots].map((slot) => {
      const item = this.#state.worn[slot] ?? null, f = this.#flask(item), charm = slot.startsWith("charm");
      const has = f ? [`${Math.round(f.amount)} ${f.kind} over ${r1(f.time)} s`, `${f.uses} uses when full`] : [];
      return { slot, category: charm ? "flask.charm" : "flask", item, has, target: charm ? this.#charmTarget(slot, charms) : this.#flaskTarget(slot) };
    });
    const st = stage === null ? null : build?.stages[stage];
    return {
      totals: this.#state.totals && this.totals,
      sheet: this.#sheet(),
      act: this.#state.act,
      stage,
      known: known + (off ? 1 : 0),
      slots,
      flasks: extra,
      undo: this.#state.undo && this.#state.undo.slot,
      gems: st
        ? Object.entries(st.gems).map(([name, g]) => ({
          name, level: g.level, supports: g.supports, have: this.#state.gems.includes(name),
        }))
        : [],
    };
  }
  /** How far to trust the sheet, and what the next penalty step does to it. */
  #sheet() {
    if (!this.#state.totals) return null;
    const now = this.penaltyNow, t = this.totals, act = this.#state.act;
    const step = now === null ? null : PENALTY_STEPS.find((p) => p > now) ?? null;
    const where = act === null || step === null ? null : step === 60 ? "maps" : act === 5 && now === 40 ? "late Act 5" : `Act ${act + 1}`;
    return {
      penalty: now,
      shifted: this.#shift(),
      swaps: this.#state.sheetSwaps ?? 0,
      ask: this.#state.sheetAsk ?? false,
      next: step === null || now === null || !where ? null : {
        where, penalty: step,
        res: Object.fromEntries(RES.map((k) => [k, Math.min(CAP, t[k] - (step - now))])),
      },
    };
  }
  /** Slots the filter should shout about. A guess until we know most of your gear. */
  weakSlots(build: Build | null, stage: number | null): { weak: string[]; guess: boolean; weapon: string; flasks: string[] } {
    const v = this.view(build, stage), weak = v.slots.filter((s) => s.weak).map((s) => kind(s.slot));
    return {
      weak: v.known >= 5 ? [...new Set(weak)].sort() : ["boots", "ring", "weapon"],
      guess: v.known < 5,
      weapon: this.#weapon(build, stage),
      flasks: this.#pickups(build, stage),
    };
  }
}
/** Many flasks share a name, so there quality tells them apart. */
const same = (a: Item, b: Item) => JSON.stringify([a.name, a.base, a.mods, id(a)]) === JSON.stringify([b.name, b.base, b.mods, id(b)]);
/** The same piece, whatever runes are in it. */
const samePiece = (a: Item, b: Item) => {
  const bare = (i: Item): Item => ({ ...i, mods: i.mods.filter((m) => m.type !== "rune") });
  return a.itemLevel === b.itemLevel && same(bare(a), bare(b));
};
const id = (i: Item) => i.category?.startsWith("flask") ? i.props?.quality ?? 0 : null;
const amountShort = (stat: string, n: number) => `${r1(n)}${PERCENT.has(stat) ? "%" : ""}`;
