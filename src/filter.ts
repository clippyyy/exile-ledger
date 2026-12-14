// Writes ExileLedger.filter: the loot filter you already follow, with rules
// for your build and for valuable drops added near its top. One wrong name
// would stop the game loading the file, so item names are only used if the
// original filter uses them too; gear is picked by class and base armour.
import { readJson, sha256, writeJson } from "./util.ts";
import type { GearData } from "./gear.ts";

const CLASS: Record<string, string> = {
  helmet: "Helmets", chest: "Body Armours", gloves: "Gloves", boots: "Boots", belt: "Belts", amulet: "Amulets",
  ring: "Rings", "weapon.twosword": "Two Hand Swords", "weapon.onesword": "One Hand Swords",
  "weapon.twomace": "Two Hand Maces", "weapon.onemace": "One Hand Maces", "weapon.twoaxe": "Two Hand Axes",
  "weapon.oneaxe": "One Hand Axes", "weapon.warstaff": "Quarterstaves", "weapon.spear": "Spears",
  "weapon.flail": "Flails", "weapon.dagger": "Daggers", "weapon.claw": "Claws",
};
const PARTS = ["weapon", "helmet", "chest", "gloves", "boots", "belt", "amulet", "ring"];
const LOOK = {
  weak: ["SetFontSize 45", "SetTextColor 8 26 18 255", "SetBorderColor 255 255 255 255", "SetBackgroundColor 127 209 176 255",
    "PlayAlertSound 5 300", "PlayEffect Green", "MinimapIcon 0 Green Star"],
  build: ["SetFontSize 40", "SetTextColor 127 209 176 255", "SetBorderColor 127 209 176 255", "SetBackgroundColor 8 38 28 255"],
  craft: ["SetFontSize 36", "SetTextColor 127 209 176 255", "SetBorderColor 60 110 90 255", "SetBackgroundColor 8 38 28 200"],
  sell: ["SetFontSize 43", "SetTextColor 34 20 0 255", "SetBorderColor 255 255 255 255", "SetBackgroundColor 240 190 80 255",
    "PlayAlertSound 1 300", "PlayEffect Yellow", "MinimapIcon 0 Yellow Diamond"],
  jackpot: ["SetFontSize 45", "SetTextColor 150 60 0 255", "SetBorderColor 240 150 30 255", "SetBackgroundColor 255 255 255 255",
    "PlayAlertSound 6 300", "PlayEffect Red", "MinimapIcon 0 Red Diamond"],
};

export interface Wants {
  level: number;
  weapon: string;
  weak: string[];
  /** flask and charm bases that beat yours */
  flasks?: string[];
  /** names worth at least the limit, and at least a divine */
  sell: string[];
  jackpot: string[];
  /** bases that can hold a unique worth the limit */
  uniques: string[];
}
const step = (level: number) => Math.floor(level / 4) * 4;
/** Changes only when reloading the filter would change which gear it shows. */
export const signature = (w: Wants) => JSON.stringify([step(w.level), w.weapon, w.weak, w.flasks ?? []]);

/** Lowest base armour among the bases from around this level up. Some late
 *  bases trade armour for a built-in mod, so the newest isn't always highest. */
function armourAt(data: GearData, part: string, level: number, evasion: boolean): number {
  const all = Object.values(data.bases).filter((b) => b[0] === `armour.${part}` && b[5] && !!b[6] === evasion && !b[7]);
  const from = Math.max(0, ...all.map((b) => b[1]).filter((l) => l <= level));
  return Math.min(...all.filter((b) => b[1] >= from).map((b) => b[5]));
}

export function buildFilter(base: string, w: Wants, data: GearData): { text: string; left: string[] } {
  const known = new Set([...base.matchAll(/^[^#\r\n]*$/gm)].flatMap(([l]) => [...l.matchAll(/"([^"]+)"/g)].map((m) => m[1])));
  const classes = new Set(
    [...base.matchAll(/^\s*Class\b.*$/gm)].flatMap(([l]) => [...l.matchAll(/"([^"]+)"/g)].map((m) => m[1])),
  );
  const value: string[] = [], gear: string[] = [], craft: string[] = [], left: string[] = [];
  const rule = (title: string, when: string[], look: string[], to = gear) =>
    to.push(`# ${title}`, "Show", ...[...when, ...look].map((l) => `\t${l}`), "");
  const named = (names: string[]) => {
    const ok = [...new Set(names)].filter((n) => known.has(n) && !/^Uncut /.test(n)).sort();
    left.push(...names.filter((n) => !known.has(n)));
    return ok.length ? `BaseType == ${ok.map((n) => `"${n}"`).join(" ")}` : null;
  };

  const jackpot = named(w.jackpot), sell = named(w.sell), uniques = named(w.uniques);
  if (jackpot) rule("Worth a divine or more", [jackpot], LOOK.jackpot, value);
  if (sell) rule("Sells high", [sell], LOOK.sell, value);
  if (uniques) rule("Could be a unique worth a divine or more", ["Rarity Unique", uniques], LOOK.jackpot, value);
  for (const [names, look] of [[w.jackpot, LOOK.jackpot], [w.sell, LOOK.sell]]) {
    for (const n of new Set(names)) {
      const [, kind, lv] = n.match(/^(Uncut \w+ Gem) \(Level (\d+)\)$/) ?? [];
      if (kind && known.has(kind) && +lv < 20) rule(n, [`GemLevel ${lv}`, `BaseType "${kind}"`], look, value);
    }
  }

  const level = step(w.level);
  for (const weakOnes of [true, false]) {
    for (const part of PARTS.filter((p) => w.weak.includes(p) === weakOnes)) {
      const cls = CLASS[part === "weapon" ? w.weapon : part];
      if (!cls || !classes.has(cls)) continue;
      const armour = ["helmet", "chest", "gloves", "boots"].includes(part);
      const from = (l: number) => armour
        ? [true, false].map((ev) => [`BaseArmour >= ${armourAt(data, part, l, ev)}`, ev ? "BaseEvasion > 0" : "BaseEvasion 0", "BaseEnergyShield 0"])
        : [[]];
      for (const when of from(level - 12)) {
        rule(`${cls} for your build${weakOnes ? ", one of your weakest slots" : ""}`,
          [`Class == "${cls}"`, "Rarity Magic Rare", ...weakOnes ? [] : ["UnidentifiedItemTier <= 2"], ...when], weakOnes ? LOOK.weak : LOOK.build);
      }
      if (weakOnes) {
        for (const when of from(level - 2)) rule(`Plain ${cls} to craft on`, [`Class == "${cls}"`, "Rarity Normal", ...when], LOOK.craft, craft);
      }
    }
  }
  // NeverSink names most flasks by their first word, and only names it uses are safe.
  for (const [cls, end] of [["Life Flasks", " Life Flask"], ["Mana Flasks", " Mana Flask"], ["Charms", ""]]) {
    const ours = (w.flasks ?? []).filter((n) => end ? n.endsWith(end) : n.endsWith(" Charm"));
    const ok = ours.map((n) => [n, n.slice(0, n.length - end.length)].find((x) => known.has(x))).filter(Boolean);
    if (ok.length && classes.has(cls)) {
      rule(`${cls} better than yours, or that your build uses`, [`Class == "${cls}"`, "Rarity Normal Magic", `BaseType ${ok.map((n) => `"${n}"`).join(" ")}`], LOOK.build);
    }
  }
  const nl = base.includes("\r\n") ? "\r\n" : "\n";
  const block = (rules: string[]) => [
    "#" + "=".repeat(60),
    "# Added by Exile Ledger. This file is rewritten, so don't edit it.",
    "#" + "=".repeat(60),
    "",
    ...rules,
  ].join(nl) + nl;
  // Each goes after the NeverSink sections that should keep their own look:
  // gold, exotic and exceptional items; then good mods; then valuable bases
  // to craft on. In any other filter, all of it goes at the very top.
  let text = "", done = 0;
  for (const [section, rules] of [["0400", value], ["0500", gear], ["0800", craft]] as const) {
    const at = Math.max(done, base.search(new RegExp(`^#=+\\r?\\n# \\[\\[${section}\\]\\]`, "m")));
    text += base.slice(done, at) + (rules.length ? block(rules) : "");
    done = at;
  }
  return { text: text + base.slice(done), left };
}

interface Saved {
  /** nothing is written until you ask for it */
  on: boolean;
  /** file name of the filter we build on */
  base: string | null;
  sell: number;
  /** signature of the version you last loaded in game */
  loaded: string | null;
  loadedAt: number | null;
  /** the valuable names it had, to notice when prices have moved */
  loadedPrices: string | null;
}
export class Filter {
  #state: Saved = { on: false, base: null, sell: 1, loaded: null, loadedAt: null, loadedPrices: null };
  #prices = "";
  #queue: Promise<unknown> = Promise.resolve();
  #written = "";
  #sig: string | null = null;
  #baseName = "";
  error: string | null = null;

  constructor(private file: string, private docs: string | null, private data: GearData) {}
  async load() {
    const s = { ...this.#state, ...(await readJson<Saved>(this.file) ?? {}) };
    s.on = s.on === true;
    if (!(typeof s.sell === "number" && s.sell > 0)) s.sell = 1;
    if (typeof s.base !== "string" || !/^\w+$/.test(s.base)) s.base = null;
    this.#state = s;
  }
  get on() {
    return this.docs !== null && this.#state.on;
  }
  async setOn(on: unknown): Promise<boolean> {
    if (typeof on !== "boolean" || !this.docs) return false;
    this.#state.on = on;
    await writeJson(this.file, this.#state);
    return true;
  }
  get sell() {
    return this.#state.sell;
  }
  async setSell(n: unknown): Promise<boolean> {
    if (typeof n !== "number" || !(n >= 0.01) || n > 1e6) return false;
    this.#state.sell = n;
    this.#state.loaded &&= "limit changed";
    await writeJson(this.file, this.#state);
    return true;
  }
  async reloaded() {
    this.#state.loaded = this.#sig;
    this.#state.loadedAt = Date.now();
    this.#state.loadedPrices = this.#prices;
    await writeJson(this.file, this.#state);
  }

  /** The online filter chosen in the game's options, if it isn't ours. */
  async chosen(): Promise<string | null> {
    const ini = await Deno.readTextFile(`${this.docs}/poe2_production_Config.ini`).catch(() => "");
    return ini.match(/^item_filter=(\w+)\s*$/m)?.[1] ?? null;
  }
  async #base(): Promise<string> {
    const chosen = await this.chosen();
    const dir = `${this.docs}/OnlineFilters`;
    for (const name of [chosen, this.#state.base]) {
      if (!name) continue;
      const text = await Deno.readTextFile(`${dir}/${name}`).catch(() => null);
      if (text === null) continue;
      if (this.#state.base !== name) {
        this.#state.base = name;
        await writeJson(this.file, this.#state);
      }
      this.#baseName = text.match(/^#name:(.{1,60})$/m)?.[1].trim() ?? name;
      return text;
    }
    throw new Error("Choose an online loot filter in the game's options first, so there's one to build on.");
  }

  /** Rewrite the file if anything changed. One at a time, in order. */
  update(w: Wants): Promise<boolean> {
    const next = this.#queue.then(() => this.#update(w));
    this.#queue = next.catch(() => {});
    return next;
  }
  async #update(w: Wants): Promise<boolean> {
    if (!this.on) return false;
    const before = `${this.#sig}|${this.error}|${this.#stale()}`;
    try {
      const { text } = buildFilter(await this.#base(), w, this.data);
      const out = `${this.docs}/ExileLedger.filter`;
      if (text !== this.#written || !await Deno.stat(out).catch(() => null)) {
        await Deno.writeTextFile(`${out}.tmp`, text);
        await Deno.rename(`${out}.tmp`, out);
        this.#written = text;
      }
      this.#sig = signature(w) + this.#state.base;
      this.#prices = await sha256(JSON.stringify([w.jackpot, w.sell, w.uniques].map((l) => [...new Set(l)].sort())));
      this.error = null;
    } catch (e) {
      this.error = e instanceof Deno.errors.NotFound || e instanceof Deno.errors.PermissionDenied || e instanceof Deno.errors.NotCapable
        ? "Couldn't write the loot filter."
        : (e as Error).message;
    }
    return before !== `${this.#sig}|${this.error}|${this.#stale()}`;
  }
  /** Prices move every hour, so only mention it twice a day. */
  #stale(): boolean {
    const s = this.#state;
    return s.loadedAt !== null && !!this.#prices && s.loadedPrices !== this.#prices && Date.now() - s.loadedAt > 12 * 3600_000;
  }
  view() {
    return this.docs && {
      on: this.on,
      base: this.#baseName,
      sell: this.#state.sell,
      error: this.error,
      ready: this.#sig !== null,
      first: this.#state.loaded === null,
      stale: this.#stale(),
      reload: this.#sig !== null && this.#state.loaded !== this.#sig,
    };
  }
}
