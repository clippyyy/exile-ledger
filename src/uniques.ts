// Unique item prices from poe.ninja's documented economy endpoints.
// Asking prices from listings, not completed sales.
import { fetchCached, lastGood, reason } from "./util.ts";

const API = "https://poe.ninja/poe2/api/economy/stash/current/item/overview";
// Just under an hour, so the hourly refresh always finds it due.
const TTL = 55 * 60 * 1000;

const TYPES: [RegExp, string][] = [
  [/^weapon\./, "UniqueWeapons"],
  [/^armour\./, "UniqueArmours"],
  [/^accessory\./, "UniqueAccessories"],
  [/^flask\.charm$/, "UniqueCharms"],
  [/^flask$/, "UniqueFlasks"],
  [/^jewel$/, "UniqueJewels"],
  [/^sanctum\.relic$/, "UniqueSanctumRelics"],
  [/^map\.tablet$/, "UniqueTablets"],
];

export interface UniqueLine {
  name: string;
  base: string;
  variant: string | null;
  /** price in `unit` */
  value: number;
  unit: string;
  listings: number;
  /** the middle of the last week's prices, in `unit`; null without enough days */
  usual: number | null;
  corrupted: boolean;
  icon: string;
}

/** poe.ninja gives a week as percent changes since its first day; turn that into its middle price. */
function usual(value: number, change: unknown): number | null {
  const days = (Array.isArray(change) ? change : []).filter((x) => typeof x === "number" && x > -100).map((x) => 1 + x / 100);
  if (days.length < 4) return null;
  const s = [...days].sort((a, b) => a - b), n = s.length;
  return value / days[n - 1] * (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2);
}
/** A price this far from the week's middle is a jump, not a trend to trust. */
const JUMP = 1.75;
export const jumped = (now: number, usual: number | null) => usual !== null && usual > 0 && (now / usual >= JUMP || usual / now >= JUMP);

// deno-lint-ignore no-explicit-any
export function parseUniques(raw: any): UniqueLine[] {
  if (!Array.isArray(raw?.lines)) throw new Error("unexpected poe.ninja format");
  const unit = String(raw.core?.primary ?? "");
  // deno-lint-ignore no-explicit-any
  return raw.lines.filter((l: any) => l.primaryValue > 0).map((l: any) => ({
    name: String(l.name),
    base: String(l.baseType ?? ""),
    variant: l.variant ? String(l.variant) : null,
    value: Number(l.primaryValue),
    unit,
    listings: Number(l.listingCount) || 0,
    usual: usual(Number(l.primaryValue), l.sparkLine?.data),
    corrupted: !!l.corrupted,
    icon: String(l.icon ?? "").startsWith("https://web.poecdn.com/") ? l.icon : "",
  }));
}

export class Uniques {
  #lines = new Map<
    string,
    { at: number; good: number; lines: UniqueLine[]; error: string | null }
  >();
  #busy = new Map<string, Promise<void>>();

  constructor(private dir: string) {}

  typeOf(category: string | null): string | null {
    return TYPES.find(([re]) => re.test(category ?? ""))?.[1] ?? null;
  }

  /** Lines already held, without touching the network. */
  peek(league: string, category: string | null) {
    return this.#lines.get(`${league}|${this.typeOf(category)}`) ?? null;
  }

  /** Every kind that drops as ordinary loot, one request each. */
  async ensureAll(league: string) {
    for (const c of ["weapon.", "armour.", "accessory.ring", "flask.charm", "flask", "jewel"]) await this.ensure(league, c);
  }
  all(league: string): UniqueLine[] {
    return [...this.#lines].flatMap(([k, v]) => k.startsWith(`${league}|`) ? v.lines : []);
  }

  /** Load the one category needed, at most once an hour. */
  async ensure(league: string, category: string | null): Promise<boolean> {
    const type = this.typeOf(category);
    if (!type) return false;
    const key = `${league}|${type}`;
    const have = this.#lines.get(key);
    if (have && Date.now() - have.at < (have.error ? 5 * 60 * 1000 : TTL)) return false;
    if (!this.#busy.has(key)) {
      this.#busy.set(
        key,
        (async () => {
          const q = new URLSearchParams({ league, type });
          try {
            const lines = await fetchCached(`${API}?${q}`, this.dir, TTL, parseUniques);
            const now = Date.now();
            this.#lines.set(key, { at: now, good: now, lines, error: null });
          } catch (e) {
            const old = have?.good ? null : await lastGood(`${API}?${q}`, this.dir, parseUniques);
            const error = `Couldn't load poe.ninja prices (${reason(e)})`;
            this.#lines.set(key, {
              at: Date.now(),
              good: have?.good || old?.at || 0,
              lines: old?.data ?? have?.lines ?? [],
              error,
            });
          } finally {
            this.#busy.delete(key);
          }
        })(),
      );
    }
    await this.#busy.get(key);
    return true;
  }
}
