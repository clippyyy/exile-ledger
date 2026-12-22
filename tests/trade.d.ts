import type { Item, Mod } from "../src/items.ts";
export function tradeUrl(
  item: Item,
  league: string,
  picked: Mod[],
  tolerance: number,
  atLeast: number,
  anyBase?: boolean,
): string;
export function canWiden(item: Item): boolean;
export function targetUrl(
  t: { category: string; level: number; str?: number; dex?: number; int?: number; pdps?: number; mods: { ids: string[]; value: number; must?: boolean }[] },
  league: string,
  budget?: number,
): string;
