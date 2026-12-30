// Builds a search link for the official trade site. Nothing is sent by the
// app itself: the search only runs when you open the link in your browser.

/** Whether a search can be widened from this exact base to every base of its kind. */
export const canWiden = (item) =>
  ["Rare", "Magic"].includes(item.rarity) && !!item.base && !!item.category && !/^(map|gem)\b/.test(item.category);

export function tradeUrl(item, league, picked, tolerance, atLeast, anyBase = false) {
  const type = {};
  const query = { status: { option: "securable" }, stats: [], filters: {} };

  if (item.rarity === "Unique" && item.identified) {
    query.name = item.name;
    query.type = item.base;
  } else if (anyBase && canWiden(item)) {
    type.category = { option: item.category };
    type.rarity = { option: "nonunique" };
  } else {
    if (item.base) query.type = item.base;
    else if (item.category) type.category = { option: item.category };
    if (item.rarity === "Unique") type.rarity = { option: "unique" };
    if (item.rarity === "Rare") type.rarity = { option: "nonunique" };
    if (item.rarity === "Normal" && item.itemLevel >= 75) type.ilvl = { min: item.itemLevel };
  }
  if (Object.keys(type).length) query.filters.type_filters = { filters: type };
  if (item.tier) query.filters.map_filters = { filters: { map_tier: { min: item.tier } } };

  const filter = (mod, id) => {
    if (mod.value === null) return { id };
    const slack = Math.abs(mod.value) * tolerance;
    return { id, value: mod.low ? { max: round(mod.value + slack) } : { min: round(mod.value - slack) } };
  };
  const simple = picked.filter((m) => m.ids.length === 1);
  const split = picked.filter((m) => m.ids.length > 1);
  if (simple.length) {
    const need = Math.min(Math.max(atLeast - split.length, 1), simple.length);
    query.stats.push({
      type: "count",
      value: { min: need },
      filters: simple.map((m) => filter(m, m.ids[0])),
    });
  }
  for (const m of split) {
    query.stats.push({ type: "count", value: { min: 1 }, filters: m.ids.map((id) => filter(m, id)) });
  }
  if (!query.stats.length) query.stats.push({ type: "and", filters: [] });

  const q = JSON.stringify({ query, sort: { price: "asc" } });
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}?q=${encodeURIComponent(q)}`;
}

/** Search for the next item to look for in a slot: any base, most of the stats.
 *  A budget in exalted orbs keeps out anything listed for more. */
export function targetUrl(t, league, budget = 0) {
  const query = {
    status: { option: "securable" },
    stats: [{ type: "and", filters: [] }],
    filters: {
      type_filters: { filters: { category: { option: t.category }, rarity: { option: "nonunique" } } },
      req_filters: { filters: { lvl: { max: t.level } } },
    },
  };
  // Jewellery needs no attributes, and the site finds no rings or belts with these limits on.
  if (!t.category.startsWith("accessory.")) for (const k of ["str", "dex", "int"]) if (t[k] > 0) query.filters.req_filters.filters[k] = { max: t[k] };
  if (t.pdps) query.filters.equipment_filters = { filters: { pdps: { min: t.pdps } } };
  // No currency option means "Exalted Orb Equivalent"; "exalted" would hide anything priced in chaos or divines.
  if (budget > 0) query.filters.trade_filters = { filters: { price: { max: budget } } };
  if (t.mods.length) {
    const filters = (mods) => mods.map((m) => ({ id: m.ids[0], value: { min: m.value } }));
    const must = t.mods.filter((m) => m.must), rest = t.mods.filter((m) => !m.must);
    query.stats = [{ type: "and", filters: filters(must) }];
    if (rest.length) query.stats.push({ type: "count", value: { min: Math.max(1, rest.length - 1) }, filters: filters(rest) });
  }
  const q = JSON.stringify({ query, sort: { price: "asc" } });
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}?q=${encodeURIComponent(q)}`;
}

const round = (n) => Math.round(n * 10) / 10;
