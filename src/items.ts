// Turns the text the game puts on the clipboard into a structured item.
// Everything here treats its input as untrusted.

export type Rarity = "Normal" | "Magic" | "Rare" | "Unique" | "Currency" | "Gem" | "Other";

export interface Mod {
  text: string;
  type: string;
  ids: string[];
  value: number | null;
  /** a "reduced" mod, where a lower number is better */
  low?: true;
}

/** What the game prints above the mods, with quality and local mods included. */
export interface Props {
  /** average damage per hit */
  phys: number;
  ele: number;
  aps: number;
  armour: number;
  evasion: number;
  shield: number;
  level: number;
  str: number;
  dex: number;
  int: number;
  quality?: number;
}

export interface Item {
  props?: Props;
  itemClass: string;
  rarity: Rarity;
  name: string;
  base: string;
  category: string | null;
  stack: number;
  itemLevel: number | null;
  tier: number | null;
  corrupted: boolean;
  /** nothing can be added to a mirrored item */
  mirrored?: true;
  identified: boolean;
  mods: Mod[];
}

export type Variant = {
  w?: string;
  ids: Record<string, string[]>;
  n?: 1;
  v?: number;
};
export type StatTable = Record<string, Variant[]>;

export const MAX_ITEM_TEXT = 16 * 1024;

// Item class as shown in game -> [trade site category, group]
const CLASSES: Record<string, [string, string]> = {
  "Amulets": ["accessory.amulet", "Amulet"],
  "Belts": ["accessory.belt", "Belt"],
  "Rings": ["accessory.ring", "Ring"],
  "Body Armours": ["armour.chest", "ARMOUR"],
  "Boots": ["armour.boots", "ARMOUR"],
  "Gloves": ["armour.gloves", "ARMOUR"],
  "Helmets": ["armour.helmet", "ARMOUR"],
  "Shields": ["armour.shield", "ARMOUR"],
  "Bucklers": ["armour.buckler", "ARMOUR"],
  "Foci": ["armour.focus", "ARMOUR"],
  "Quivers": ["armour.quiver", "Quiver"],
  "Bows": ["weapon.bow", "WEAPON"],
  "Crossbows": ["weapon.crossbow", "WEAPON"],
  "Claws": ["weapon.claw", "WEAPON"],
  "Daggers": ["weapon.dagger", "WEAPON"],
  "Flails": ["weapon.flail", "WEAPON"],
  "One Hand Axes": ["weapon.oneaxe", "WEAPON"],
  "One Hand Maces": ["weapon.onemace", "WEAPON"],
  "One Hand Swords": ["weapon.onesword", "WEAPON"],
  "Two Hand Axes": ["weapon.twoaxe", "WEAPON"],
  "Two Hand Maces": ["weapon.twomace", "WEAPON"],
  "Two Hand Swords": ["weapon.twosword", "WEAPON"],
  "Quarterstaves": ["weapon.warstaff", "WEAPON"],
  "Spears": ["weapon.spear", "WEAPON"],
  "Talismans": ["weapon.talisman", "WEAPON"],
  "Sceptres": ["weapon.sceptre", "Sceptre"],
  "Staves": ["weapon.staff", "WEAPON"],
  "Wands": ["weapon.wand", "WEAPON"],
  "Jewels": ["jewel", "Jewel"],
  "Charms": ["flask.charm", "Charm"],
  "Life Flasks": ["flask", "Flask"],
  "Mana Flasks": ["flask", "Flask"],
  "Relics": ["sanctum.relic", "Sanctum Relic"],
  "Tablet": ["map.tablet", "TowerAugment"],
  "Tablets": ["map.tablet", "TowerAugment"],
  "Waystones": ["map.waystone", "Waystone"],
  "Skill Gems": ["gem.activegem", "Gem"],
  "Support Gems": ["gem.supportgem", "Gem"],
  "Meta Gems": ["gem.metagem", "Gem"],
};

const SUFFIXES = ["implicit", "enchant", "rune", "fractured", "desecrated", "crafted"];
const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

function cleanLine(raw: string): { text: string; type: string | null } {
  let text = raw.trim().replace(/ — Unscalable Value$/, "");
  let type: string | null = null;
  // Plain copies mark some mods with a trailing "(rune)" and similar.
  for (let m; (m = text.match(/ \(([a-z]+)\)$/));) {
    if (SUFFIXES.includes(m[1])) type = m[1];
    else if (m[1] !== "augmented") break;
    text = text.slice(0, m.index);
  }
  // Detailed copies show the roll range: "27(20-30)% increased ..."
  text = text.replace(/(\d)\(-?[\d.]+(?:--?[\d.]+)?\)/g, "$1");
  return { text, type };
}

/** Find the stat whose template fits; literal numbers in templates are allowed. */
function matchStat(text: string, table: StatTable, group: string, kind: string) {
  const nums = [...text.matchAll(NUMBER)].slice(0, 5);
  const masks = Array.from({ length: 1 << nums.length }, (_, i) => i)
    .sort((a, b) => bits(b) - bits(a));
  for (const mask of masks) {
    let out = "", at = 0;
    const values: number[] = [];
    nums.forEach((m, i) => {
      if (!(mask & (1 << i))) return;
      out += text.slice(at, m.index) + "#";
      at = m.index! + m[0].length;
      values.push(Number(m[0]));
    });
    out += text.slice(at);
    if (!Object.hasOwn(table, out)) continue;
    const variants = table[out];
    const v = variants.find((x) => x.w === kind) ?? variants.find((x) => x.w === group) ??
      variants.find((x) => !x.w);
    if (!v) continue;
    // The trade site compares the average of two-number stats ("Adds # to #").
    let value = values.length
      ? values.slice(0, 2).reduce((a, b) => a + b, 0) / Math.min(values.length, 2)
      : v.v ?? null;
    if (value !== null && v.n) value = -value;
    return { variant: v, value };
  }
  return null;
}

function bits(n: number): number {
  let c = 0;
  for (; n; n &= n - 1) c++;
  return c;
}

const NOT_MODS =
  /^(Item Level|Requires|Requirements|Sockets|Quality|Level|Stack Size|Waystone Tier|Note|Corrupted|Mirrored|Unidentified|Limited to|Radius|Physical Damage|Elemental Damage|Fire Damage|Cold Damage|Lightning Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Reload Time|Armour|Evasion Rating|Energy Shield|Runic Ward|Block chance|Spirit)(:|$)/;

/** The stat a line of mod text describes, as a number shared by all mod types. */
export function readStat(line: string, stats: StatTable, category: string) {
  const cls = Object.entries(CLASSES).find(([, [c]]) => c === category);
  const hit = matchStat(cleanLine(line).text, stats, cls?.[1][1] ?? "", singular(cls?.[0] ?? ""));
  return hit && { key: modKey(Object.values(hit.variant.ids)[0]), value: hit.value };
}
/** "Shields" -> "Shield": a few stats apply to one armour type only. */
const singular = (itemClass: string) =>
  itemClass === "Gloves" ? itemClass : itemClass.replace(/s$/, "");
export const modKey = (ids: string[]) => ids[0].slice(ids[0].indexOf(".") + 1);

function readProps(lines: string[]): Props {
  const p: Props = {
    phys: 0, ele: 0, aps: 0, armour: 0, evasion: 0, shield: 0, level: 0, str: 0, dex: 0, int: 0,
  };
  const n = (s: string | undefined) => Number((s ?? "").replace(/,/g, "")) || 0;
  const damage = (s: string) =>
    [...s.matchAll(/([\d,]+)-([\d,]+)/g)].reduce((t, m) => t + (n(m[1]) + n(m[2])) / 2, 0);
  for (const l of lines) {
    const m = l.match(/^([A-Za-z ]+): (.+)$/);
    if (!m) continue;
    const [, name, rest] = m;
    if (name === "Physical Damage") p.phys = damage(rest);
    else if (/^(Elemental|Fire|Cold|Lightning|Chaos) Damage$/.test(name)) p.ele += damage(rest);
    else if (name === "Attacks per Second") p.aps = parseFloat(rest) || 0;
    else if (name === "Armour") p.armour = n(rest.match(/^[\d,]+/)?.[0]);
    else if (name === "Evasion Rating") p.evasion = n(rest.match(/^[\d,]+/)?.[0]);
    else if (name === "Quality") p.quality = n(rest.match(/\d+/)?.[0]);
    else if (name === "Energy Shield") p.shield = n(rest.match(/^[\d,]+/)?.[0]);
    else if (name === "Requires") {
      p.level = n(rest.match(/Level (\d+)/)?.[1]);
      const need = (a: string) =>
        n(rest.match(new RegExp(`(\\d+)(?: \\([a-z]+\\))? ${a}`))?.[1]);
      [p.str, p.dex, p.int] = [need("Str"), need("Dex"), need("Int")];
    }
  }
  return p;
}

export function parseItem(raw: string, stats: StatTable, equipment: string[]): Item | null {
  if (raw.length > MAX_ITEM_TEXT || !raw.startsWith("Item Class: ")) return null;
  const sections = raw.replace(/\r/g, "").split(/\n-{8}\n/)
    .map((s) => s.split("\n").map((l) => l.trim()).filter(Boolean));
  const head = sections[0].filter((l) => !l.startsWith("You cannot use this item"));
  const itemClass = head[0].slice("Item Class: ".length);
  const rarityLine = head.find((l) => l.startsWith("Rarity: "))?.slice(8) ?? "";
  const names = head.filter((l) => !/^(Item Class|Rarity):/.test(l));
  if (!names.length) return null;

  const known: Rarity[] = ["Normal", "Magic", "Rare", "Unique", "Currency", "Gem"];
  const rarity = known.find((r) => r === rarityLine) ?? "Other";
  const all = sections.slice(1).flat();
  const num = (re: RegExp) => {
    for (const l of all) {
      const m = l.match(re);
      if (m) return Number(m[1].replace(/[^\d]/g, ""));
    }
    return null;
  };

  const identified = !all.includes("Unidentified");
  const first = names[0].replace(/^Superior /, "").slice(0, 120);
  let base = (names[1] ?? first).replace(/^Superior /, "").slice(0, 120);
  if (names.length === 1 && rarity === "Magic") {
    // Magic names wrap the base type: "Crackling Temple Maul of the Brute"
    const padded = ` ${first} `;
    base = equipment.filter((b) => padded.includes(` ${b} `))
      .sort((a, b) => b.length - a.length)[0] ?? "";
  }
  const kind = singular(itemClass);
  const [category, group] = Object.hasOwn(CLASSES, itemClass) ? CLASSES[itemClass] : [null, ""];

  const mods: Mod[] = [];
  if (category && identified && ["Normal", "Magic", "Rare", "Unique"].includes(rarity)) {
    for (const lines of sections.slice(1)) {
      if (NOT_MODS.test(lines[0] ?? "")) continue;
      let type = "explicit";
      for (let i = 0; i < lines.length && mods.length < 30; i++) {
        const header = lines[i].match(/^\{ (.*) \}$/);
        if (header) {
          // The quoted affix name can hold any word: "Enchanter's", "of Runes".
          const h = header[1].replace(/"[^"]*"/g, "").toLowerCase();
          type = h.includes("implicit")
            ? "implicit"
            : h.includes("enhancement")
            ? "enchant"
            : SUFFIXES.find((s) => h.includes(s)) ?? "explicit";
          continue;
        }
        const one = cleanLine(lines[i]);
        let found = matchStat(one.text, stats, group, kind);
        let text = one.text;
        if (!found && i + 1 < lines.length) {
          const two = `${one.text}\n${cleanLine(lines[i + 1]).text}`;
          found = matchStat(two, stats, group, kind);
          if (found) {
            text = two.replace("\n", " ");
            i++;
          }
        }
        if (!found) continue;
        const t = one.type ?? type;
        const ids = found.variant.ids[t] ?? found.variant.ids.explicit;
        if (ids) {
          mods.push({
            text,
            type: t,
            ids,
            value: found.value,
            ...(found.variant.n ? { low: true as const } : {}),
          });
        }
      }
    }
  }

  return {
    itemClass: itemClass.slice(0, 60),
    rarity,
    name: first,
    base,
    category,
    stack: Math.min(Math.max(num(/^Stack Size: ([\d.,\s]+)\//) ?? 1, 1), 1_000_000),
    itemLevel: num(/^Item Level: (\d+)/),
    tier: num(/^Waystone Tier: (\d+)/),
    corrupted: all.some((l) => l === "Corrupted" || l === "Twice Corrupted"),
    ...(all.includes("Mirrored") ? { mirrored: true as const } : {}),
    identified,
    mods,
    ...(category ? { props: readProps(all) } : {}),
  };
}
