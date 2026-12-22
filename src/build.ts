// Reads Path of Exile 2 Build Planner files (the .build format GGG documents
// at https://www.pathofexile.com/developer/docs/game) and says whether an item
// suits the build. Files come from other people, so every field is checked.
import { type Item, modKey, readStat, type StatTable } from "./items.ts";

export const MAX_BUILD_BYTES = 1024 * 1024;
const MAX_STAGES = 20;

interface Gem {
  /** the skills this gem supports; empty for a skill gem */
  supports: string[];
  level: number | null;
}
interface Slot {
  base: string;
  /** trade category; "" when the base is one we don't know */
  category: string;
  /** stat -> the roll the build shows */
  mods: Record<string, number | null>;
  level: number | null;
  /** the second weapon set: not what the build fights with */
  swap?: true;
}
export interface Stage {
  name: string;
  uniques: Record<string, number | null>;
  gems: Record<string, Gem>;
  slots: Slot[];
  /** gear slots we couldn't make sense of */
  unread: number;
}
export interface Build {
  title: string;
  author: string;
  link: string;
  /** lower-case class name, such as "duelist" */
  exile: string;
  stages: Stage[];
}
export interface Match {
  why: string;
  stages: string[];
  level: number | null;
  /** which of the item's mods the build asks for */
  mods: number[];
  /** only the base matches, none of the mods: a hint, not a reason to keep it */
  baseOnly?: true;
}

type Names = Record<string, [string, string]>;
const CLASSES = [
  "warrior",
  "marauder",
  "duelist",
  "huntress",
  "ranger",
  "shadow",
  "witch",
  "sorceress",
  "mercenary",
  "monk",
  "druid",
  "templar",
];
const text = (v: unknown, max: number) =>
  typeof v === "string"
    // deno-lint-ignore no-control-regex
    ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, max)
    : "";
// deno-lint-ignore no-explicit-any
const list = (v: unknown, max: number): any[] => Array.isArray(v) ? v.slice(0, max) : [];
const level = (v: unknown): number | null => {
  const n = Array.isArray(v) ? v[0] : v;
  return Number.isInteger(n) && n > 1 && n <= 100 ? n : null;
};
const lower = (a: number | null, b: number | null) =>
  a === null || b === null ? null : Math.min(a, b);
const plainBase = (s: string) => s.replace(/^Runeforged /, "");
/** Where a slot can only hold one kind of item. */
const SLOT: Record<string, string> = {
  Helm: "armour.helmet",
  BodyArmour: "armour.chest",
  Gloves: "armour.gloves",
  Boots: "armour.boots",
  Belt: "accessory.belt",
  Ring: "accessory.ring",
  Amulet: "accessory.amulet",
  Charm: "flask.charm",
};
/** Drop the planner's formatting: "<b>{ Life }" -> "Life". */
const plain = (s: string) => s.replace(/<[^<>{}]{1,40}>\s*\{/g, "").replaceAll("}", "");

function readStage(
  // deno-lint-ignore no-explicit-any
  raw: any,
  names: Names,
  equipment: Record<string, string>,
  stats: StatTable,
): Stage {
  const stage: Stage = { name: "", uniques: {}, gems: {}, slots: [], unread: 0 };
  const gemName = (id: unknown) =>
    typeof id === "string" && Object.hasOwn(names, id) ? names[id][0] : null;

  for (const s of list(raw.skills, 60)) {
    const skill = gemName(typeof s === "string" ? s : s?.id);
    if (!skill) continue;
    stage.gems[skill] ??= { supports: [], level: level(s.level_interval) };
    for (const p of list(s.support_skills, 10)) {
      const sup = gemName(typeof p === "string" ? p : p?.id);
      if (!sup) continue;
      const g = (stage.gems[sup] ??= { supports: [], level: level(p.level_interval) });
      if (!g.supports.includes(skill)) g.supports.push(skill);
    }
  }
  for (const s of list(raw.inventory_slots, 60)) {
    const unique = text(s?.unique_name, 80);
    if (unique) {
      stage.uniques[unique] = level(s.level_interval);
      continue;
    }
    const lines = plain(text(s?.additional_text, 4000)).split("\n").slice(0, 40)
      .map((l) => l.trim().replace(/^(\d+\.|[-*•])\s+/, "")).filter(Boolean);
    if (!lines.length) continue;
    // The base comes first; later lines are mods and can't name one.
    const base = lines.find((l) => Object.hasOwn(equipment, l)) ?? lines[0];
    const slotId = text(s?.inventory_id, 40), where = slotId.replace(/\d+$/, "");
    const category = Object.hasOwn(equipment, base)
      ? equipment[base]
      : Object.hasOwn(SLOT, where)
      ? SLOT[where]
      : "";
    const mods: Slot["mods"] = {};
    for (const l of lines) {
      const stat = readStat(l, stats, category);
      if (stat) mods[stat.key] ??= stat.value;
    }
    if (!category && !/^(Weapon|Offhand)/.test(where)) stage.unread++;
    else {stage.slots.push({
        base: plainBase(base),
        category,
        mods,
        level: level(s.level_interval),
        ...(/^(Weapon|Offhand)2$/.test(slotId) ? { swap: true as const } : {}),
      });}
  }
  return stage;
}

/** Read one or more .build files. Throws with a message meant for the user. */
export function readBuild(
  files: unknown,
  names: Names,
  equipment: Record<string, string>,
  stats: StatTable,
): Build {
  const build: Build = { title: "", author: "", link: "", exile: "", stages: [] };
  for (const f of list(files, MAX_STAGES)) {
    // deno-lint-ignore no-explicit-any
    let raw: any;
    try {
      raw = JSON.parse(String(f).replace(/^﻿/, ""));
    } catch {
      throw new Error("That file isn't a Path of Exile 2 build file");
    }
    if (
      !raw || typeof raw !== "object" ||
      !("skills" in raw || "inventory_slots" in raw || "passives" in raw)
    ) {
      throw new Error("That file isn't a Path of Exile 2 build file");
    }
    const stage = readStage(raw, names, equipment, stats);
    // Mobalytics names files "ACT 1 - [1.0] Guide name"
    const full = text(raw.name, 120) || `Stage ${build.stages.length + 1}`;
    const cut = full.indexOf(" - ");
    stage.name = (cut > 0 ? full.slice(0, cut) : full).slice(0, 60);
    // The planner cuts long names short, at different points in each stage, so
    // keep the longest and drop a cut-off "(Cyc".
    const title = (cut > 0 ? full.slice(cut + 3) : full).replace(/\s*\([^)]*$/, "").slice(0, 80);
    if (title.length > build.title.length) build.title = title;
    build.author ||= text(raw.author, 60);
    const link = text(raw.link, 300);
    if (!build.link && /^https:\/\/[a-z0-9.-]+\//i.test(link)) build.link = link;
    const cls = text(raw.ascendancy, 40).toLowerCase().replace(/\d+$/, "");
    if (!build.exile && CLASSES.includes(cls)) build.exile = cls;
    build.stages.push(stage);
  }
  if (!build.stages.length) throw new Error("No .build files found in there");
  return build;
}

const KIND: Record<string, string> = {
  "armour.chest": "body armour",
  "armour.helmet": "helmet",
  "armour.gloves": "gloves",
  "armour.boots": "boots",
  "armour.shield": "shield",
  "armour.buckler": "buckler",
  "armour.focus": "focus",
  "armour.quiver": "quiver",
  "accessory.ring": "rings",
  "accessory.amulet": "amulet",
  "accessory.belt": "belt",
  "jewel": "jewels",
  "flask.charm": "charms",
  "flask": "flasks",
};

/** The weapon the build fights with: the first one a stage lists. */
export const weaponOf = (stage: Stage | undefined) =>
  stage?.slots.find((s) => s.category.startsWith("weapon."))?.category ?? null;

/** Same direction, and at least half the roll the build shows. */
function goodRoll(have: number | null, want: number | null): boolean {
  if (have === null || want === null) return true;
  return Math.sign(have) === Math.sign(want) && Math.abs(have) >= Math.abs(want) / 2;
}

/** Does this item suit the build? `only` limits it to one stage. */
export function matchBuild(item: Item, build: Build, only: number | null): Match | null {
  const stages = build.stages.filter((_, i) => only === null || only === i);
  const names = (list: Stage[]) => list.map((s) => s.name);
  const lowest = (levels: (number | null)[]) => levels.reduce(lower);

  if (item.rarity === "Unique" && !item.category?.startsWith("gem.")) {
    const hit = item.identified ? stages.filter((s) => Object.hasOwn(s.uniques, item.name)) : [];
    if (!hit.length) return null;
    const level = lowest(hit.map((s) => s.uniques[item.name]));
    return { why: "Your build uses this unique", stages: names(hit), level, mods: [] };
  }
  if (item.rarity !== "Magic" && item.rarity !== "Rare") {
    const hit = stages.filter((s) => Object.hasOwn(s.gems, item.name));
    if (hit.length) {
      const gems = hit.map((s) => s.gems[item.name]);
      const on = [...new Set(gems.flatMap((g) => g.supports))];
      const more = on.length > 3 ? ` and ${on.length - 3} more` : "";
      const why = on.length
        ? `Your build links this to ${on.slice(0, 3).join(", ")}${more}`
        : "Your build uses this skill";
      return { why, stages: names(hit), level: lowest(gems.map((g) => g.level)), mods: [] };
    }
  }
  if (!item.category || !item.base) return null;

  const base = plainBase(item.base);
  const kind = KIND[item.category] ?? "weapon";
  let mods: number[] = [], wanted = 0;
  const byMods: Stage[] = [], byBase: Stage[] = [], levels: (number | null)[] = [];
  for (const stage of stages) {
    let good = false;
    for (const slot of stage.slots) {
      if (slot.swap) continue;
      const sameBase = slot.base === base;
      if (slot.category ? slot.category !== item.category : !sameBase) continue;
      const hits = item.mods.flatMap((m, n) => {
        const key = modKey(m.ids);
        return m.type !== "rune" && m.type !== "implicit" && Object.hasOwn(slot.mods, key) &&
            goodRoll(m.value, slot.mods[key])
          ? [n]
          : [];
      });
      // One shared mod, like life on a ring, says nothing by itself.
      if (hits.length >= 2) {
        good = true;
        if (hits.length > mods.length) [mods, wanted] = [hits, Object.keys(slot.mods).length];
      }
      if (sameBase) {
        if (byBase.at(-1) !== stage) byBase.push(stage);
        levels.push(slot.level);
      }
    }
    if (good) byMods.push(stage);
  }
  if (mods.length) {
    const why = `Has ${mods.length} of the ${wanted} mods your build wants on its ${kind}: ${mods.map((n) => item.mods[n].text).join(", ")}`;
    return { why, stages: names(byMods), level: null, mods };
  }
  if (!byBase.length) return null;
  const why = `Your build's ${kind} ${/s$/.test(kind) ? "use" : "uses"} this base`;
  return { why, stages: names(byBase), level: lowest(levels), mods: [], baseOnly: true };
}
