import { canWiden, targetUrl, tradeUrl } from "/trade.js";
import { unzipBuilds } from "/unzip.js";

const $ = (id) => document.getElementById(id);
let state = null;
const choices = new Map(); // trade search choices per item, while the page is open
const local = { sort: "new", only: false };

/** Build an element. Text always goes through textContent, never HTML. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k in n) n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return n;
}
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// --- money ------------------------------------------------------------------
const NAMES = { ex: "exalted", div: "divine", chaos: "chaos" };
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
const digits = (n) =>
  n >= 1e6 ? compact.format(n)
    : n >= 1000 ? Math.round(n).toLocaleString()
    : n >= 100 ? n.toFixed(0)
    : n >= 10 ? String(+n.toFixed(1))
    : n >= 0.01 ? String(+n.toFixed(2))
    : n > 0 ? "<0.01" : "0";

/** Pick the currency to show an amount in, given what the item sells for. */
function unitFor(ex, sold) {
  const want = state.currency === "sold" ? sold : state.currency;
  if (want && state.rates[want]) return want;
  return state.rates.div && ex >= state.rates.div ? "div" : "ex";
}
const soldFor = (price) => price.paid?.[0]?.currency;
function money(ex, sold) {
  const u = unitFor(ex, sold);
  return [digits(ex / state.rates[u]), u === "chaos" ? "chaos" : u];
}
const say = (ex, sold) => money(ex, sold).join(" ");
function range(low, high, sold) {
  const u = unitFor(low, sold), r = state.rates[u];
  return `${digits(low / r)} to ${digits(high / r)} ${u}`;
}

// --- server -----------------------------------------------------------------
/** True if it went through. With `quiet`, gives the reason it failed, or null. */
async function send(path, body, quiet = false) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }).catch(() => null);
  if (r?.ok) return quiet ? null : true;
  const why = r?.status === 401
    ? "This tab is out of date. Start Exile Ledger again to get a new one."
    : (r && (await r.json().catch(() => null))?.error) ?? "That didn't go through. Is Exile Ledger still running?";
  if (quiet) return why;
  showError(why);
  return false;
}
const change = (body) => send("/api/change", body);

// Something the user just did wins over the feed's own status for 8 seconds.
let mistake = null, errorTimer;
function drawError() {
  const text = mistake ?? state?.error ?? "";
  if ($("error").textContent !== text) $("error").textContent = text;
  $("error").hidden = !text;
}
function showError(text) {
  clearTimeout(errorTimer);
  mistake = text;
  if (text) errorTimer = setTimeout(() => showError(null), 8000);
  drawError();
}

// --- the exile --------------------------------------------------------------
const EXILES = ["warrior", "huntress", "ranger", "sorceress", "witch", "monk", "mercenary", "druid", "duelist", "shadow"];
const FITS = [
  [/onemace|twomace|oneaxe|twoaxe|flail|armour\.(chest|shield)/, "warrior"],
  [/spear|buckler/, "huntress"],
  [/bow|quiver|armour\.boots/, "ranger"],
  [/weapon\.staff|accessory\.ring|gem\.active/, "sorceress"],
  [/wand|sceptre|focus|jewel|gem\.support/, "witch"],
  [/warstaff|armour\.gloves|accessory\.belt|sanctum/, "monk"],
  [/crossbow|armour\.helmet|map\./, "mercenary"],
  [/talisman|flask/, "druid"],
  [/sword|accessory\.amulet/, "duelist"],
  [/claw|dagger/, "shadow"],
];
const title1 = (s) => s[0].toUpperCase() + s.slice(1);
function exileFor(entry) {
  if (!entry) return state.build?.exile;
  if (entry.match && EXILES.includes(state.build?.exile)) return state.build.exile;
  const cat = entry.item.category ?? "";
  // "crossbow" contains "bow", so test the specific names first.
  if (/crossbow/.test(cat)) return "mercenary";
  if (/warstaff/.test(cat)) return "monk";
  const fit = FITS.find(([re]) => re.test(cat))?.[1];
  if (fit) return fit;
  let h = 0;
  for (const c of entry.item.name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return EXILES[h % EXILES.length];
}

let front = null;
function drawExile() {
  const box = $("exile");
  box.dataset.name = front;
  box.style.backgroundImage = `url(/art/${front}.png)`;
  replay(box, "enter");
}
/** Run a one-off CSS animation again. */
function replay(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

// --- items ------------------------------------------------------------------
function picture(entry) {
  if (entry.price.icon) {
    return el("img", { class: "pic", src: entry.price.icon, alt: "", referrerPolicy: "no-referrer" });
  }
  const f = el("span", { class: `pic glyph ${entry.item.rarity}` }, el("i"));
  f.firstChild.style.setProperty("--at", String(glyphFor(entry.item.category ?? "")));
  return f;
}
// Positions in art/icons.png, which art/icons.py draws in this order.
const GLYPHS = [/sword|dagger|claw/, /mace|axe|flail/, /bow|quiver/, /staff|wand|sceptre|spear|talisman/, /shield|buckler|focus/,
  /helmet/, /chest/, /gloves/, /boots/, /ring/, /amulet/, /belt/, /gem|jewel/, /flask/, /map|sanctum/];
const glyphFor = (cat) => {
  const i = GLYPHS.findIndex((re) => re.test(cat));
  return i < 0 ? GLYPHS.length : i;
};
const title = (item) =>
  item.identified || item.rarity !== "Unique" ? item.name : `Unidentified ${item.base}`;
function subtitle(item) {
  const parts = [];
  if (item.base && item.base !== item.name) parts.push(item.base);
  if (item.itemLevel) parts.push(`item level ${item.itemLevel}`);
  if (item.corrupted) parts.push("corrupted");
  return parts.join(", ") || item.itemClass;
}

function choice(entry) {
  let c = choices.get(entry.id);
  if (!c) {
    const own = entry.item.mods.map((m, i) => ({ ...m, i }))
      .filter((m) => !["rune", "implicit", "enchant"].includes(m.type)).map((m) => m.i);
    // Uniques are found by name; their mods only narrow the search if you ask.
    const on = entry.item.rarity === "Unique" ? [] : own;
    c = { on: new Set(on), tolerance: 0.15, atLeast: Math.max(1, on.length - 1), anyBase: false };
    choices.set(entry.id, c);
  }
  return c;
}
function link(entry) {
  const c = choice(entry);
  const picked = entry.item.mods.filter((_, i) => c.on.has(i));
  return tradeUrl(entry.item, state.league, picked, c.tolerance, Math.min(c.atLeast, picked.length), c.anyBase);
}
function tradeLink(entry, text, cls, key) {
  const a = el("a", { class: cls, href: link(entry), target: "_blank", rel: "noreferrer" }, text);
  a.dataset.trade = entry.id; // so a change to the search reaches every link to it
  a.dataset.key = `${key}-${entry.id}`;
  return a;
}

function spark(history) {
  const pts = history.map((v, i) => [i, v]).filter((p) => p[1] !== null);
  if (pts.length < 2) return null;
  const vs = pts.map((p) => p[1]);
  const lo = Math.min(...vs), span = Math.max(...vs) - lo;
  const x0 = pts[0][0], w = pts[pts.length - 1][0] - x0 + 1;
  const path = pts.map(([i, v], k) =>
    `${k ? "L" : "M"}${((i - x0) / (w - 1) * 116 + 2).toFixed(1)} ${(span ? 25 - (v - lo) / span * 20 : 15).toFixed(1)}`).join("");
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  svg.setAttribute("class", "spark");
  svg.setAttribute("viewBox", "0 0 120 30");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `From ${digits(vs[0])} to ${digits(vs[vs.length - 1])} exalted over ${plural(w, "hour")}`);
  svg.append(p);
  return svg;
}

// --- last item --------------------------------------------------------------
/** The numbers behind the price. The price itself is at the top of the page. */
function priceBlock(entry) {
  const { price } = entry, sold = soldFor(price), out = [];
  if (price.volume !== undefined) {
    const spread = price.ex !== null && price.high > price.low * 1.005 ? `, ${price.kind === "exchange" ? "hourly averages " : ""}from ${range(price.low, price.high, sold)}` : "";
    out.push(el("p", { class: "sub" }, price.kind === "exchange"
      ? `Average of ${price.volume.toLocaleString()} traded in the last ${price.hours} hours${spread}`
      : price.ex === null
      ? `Range of average asking prices, from ${plural(price.volume, "listing")}`
      : `${price.checked ? "Asking price of" : "Average asking price from"} ${plural(price.volume, "listing")}${price.checked ? " like it on the trade site" : ""}${spread}`));
  }
  if (price.staleSince) {
    const h = Math.max(1, Math.round((Date.now() - price.staleSince) / 3600e3));
    out.push(el("p", { class: "thin" }, `poe.ninja isn't answering. This price is ${plural(h, "hour")} old.`));
  }
  if (price.thin) out.push(el("p", { class: "thin" }, `Very few ${price.kind === "listing" ? "listings" : "sales"} to go on, so treat this as a rough guess.`));
  if (price.paid?.length) {
    const bar = el("div", { class: "split", "aria-hidden": "true" }, price.paid.map((p) => {
      const i = el("i", { class: p.currency });
      i.style.flexGrow = String(p.share);
      return i;
    }));
    out.push(el("div", { class: "paid" }, el("h4", {}, "Buyers pay with"), bar, el("ul", {}, price.paid.map((p) =>
      el("li", {}, el("i", { class: p.currency }),
        el("span", {}, `${title1(NAMES[p.currency])} ${p.share < 0.01 ? "<1" : Math.round(p.share * 100)}%`),
        el("span", {}, `${digits(p.each)} each`))))));
  }
  return out;
}

const open = new Set(); // which folded parts are open
/** A part that opens and closes, and stays that way when the page is redrawn. */
function fold(key, cls, summary, ...kids) {
  const d = el("details", { class: cls, open: open.has(key), ontoggle: () => d.open ? open.add(key) : open.delete(key) }, summary, ...kids);
  summary.dataset.key = `more-${key}`;
  return d;
}
function search(entry) {
  const { item } = entry, c = choice(entry);
  const update = () => {
    for (const a of document.querySelectorAll(`[data-trade="${entry.id}"]`)) a.href = link(entry);
  };
  const need = el("select", { onchange: () => { c.atLeast = Number(need.value); update(); } });
  need.dataset.key = `need-${entry.id}`;
  const needLabel = el("label", {}, "Match ", need);
  const fillNeed = () => {
    needLabel.hidden = c.on.size < 2;
    const n = Math.max(c.on.size, 1);
    need.replaceChildren(...Array.from({ length: n }, (_, i) =>
      el("option", { value: String(i + 1) }, i + 1 === n ? `all ${n}` : `at least ${i + 1}`)));
    need.value = String(Math.min(c.atLeast, n));
  };
  fillNeed();
  const set = el("fieldset", {}, el("legend", {}, "Mods to search for"), item.mods.map((m, i) => {
    const box = el("input", { type: "checkbox", checked: c.on.has(i), onchange: () => {
      if (box.checked) c.on.add(i);
      else c.on.delete(i);
      c.atLeast = Math.max(1, c.on.size - 1);
      fillNeed();
      update();
    } });
    box.dataset.key = `mod-${entry.id}-${i}`;
    return el("label", {}, box, el("span", {}, m.type === "explicit" ? m.text : `${m.text} (${m.type})`),
      entry.match?.mods.includes(i) && el("span", { class: "want" }, "in build"));
  }));
  const tol = el("select", { onchange: () => { c.tolerance = Number(tol.value); update(); } },
    [[0, "same or better"], [0.15, "within 15%"], [0.3, "within 30%"]].map(([v, t]) => el("option", { value: String(v) }, t)));
  tol.value = String(c.tolerance);
  tol.dataset.key = `tol-${entry.id}`;
  const base = canWiden(item) && el("select", { onchange: () => { c.anyBase = base.value === "any"; update(); } },
    el("option", { value: "same" }, `${item.base} only`), el("option", { value: "any" }, `all ${item.itemClass}`));
  if (base) {
    base.value = c.anyBase ? "any" : "same";
    base.dataset.key = `base-${entry.id}`;
  }
  const box = fold("search", "", el("summary", {}, "Change the trade search"), set,
    el("div", { class: "opts" }, base && el("label", {}, "Base ", base), needLabel, el("label", {}, "Rolls ", tol)),
    tradeLink(entry, "Search the trade site", "btn quietly go", "go"));
  return box;
}

// --- gear -------------------------------------------------------------------
const PART = { weapon: "Weapon", offhand: "Off-hand", helmet: "Helmet", chest: "Body armour", gloves: "Gloves", boots: "Boots", belt: "Belt", amulet: "Amulet", ring1: "Left ring", ring2: "Right ring",
  lifeflask: "Life flask", manaflask: "Mana flask", charm1: "Charm", charm2: "Second charm", charm3: "Third charm" };
const isFlask = (slot) => /flask|charm/.test(slot);
const slotOf = (name) => [...state.gear.slots, ...state.gear.flasks ?? []].find((s) => s.slot === name);
/** What you'd gain, then what you'd lose. */
const diff = (v) => v.changes.length > 0 && el("ul", { class: "diff" }, [true, false].flatMap((good) =>
  v.changes.filter((c) => c.good === good).map((c) => el("li", { class: good ? "good" : "bad" }, c.text))));
const blockedText = (v) => v.blocked.length > 0 && `You can't put it on yet: ${v.blocked.join(", ")}.`;
function wearButton(entry, slot, text, main, where = "wear") {
  const b = el("button", { type: "button", class: main ? "main" : "", onclick: () => change({ do: "wear", id: entry.id, slot }) }, text);
  b.dataset.key = `${where}-${entry.id}-${slot}`;
  return b;
}
function wearButtons(entry, main) {
  const v = entry.verdict;
  if (!v || v.worn || v.is === "unidentified") return [];
  if (!v.slot.startsWith("ring")) return [wearButton(entry, v.slot, isFlask(v.slot) ? "Using it" : "Wearing it", main)];
  const other = v.slot === "ring1" ? "ring2" : "ring1";
  return [v.slot, other].map((s, i) => wearButton(entry, s, `Wearing it, ${PART[s].toLowerCase()}`, main && !i));
}
/** "Orb of Transmutation, Regal Orb, then 2 Exalted Orbs" */
function orbs(steps) {
  const runs = [];
  for (const s of steps) runs.at(-1)?.[0] === s ? runs.at(-1)[1]++ : runs.push([s, 1]);
  const words = runs.map(([s, n]) => n > 1 ? `${n} ${s.replace(/^Orb/, "Orbs").replace(/Orb$/, "Orbs")}` : s);
  return words.length > 1 ? `${words.slice(0, -1).join(", ")}, then ${words.at(-1)}` : words[0];
}
// --- what to do with the last item -------------------------------------------
const list = (words) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0];
const are = (part) => /s$/.test(part) ? "are" : "is";
const odds = (c) => c.chance < 0.01 ? "almost no chance" : `about a ${Math.round(c.chance * 20) * 5 || Math.round(c.chance * 100)}% chance`;
const spend = (c) => `${c.steps.length > 1 ? "" : "one "}${orbs(c.steps)} ${c.steps.length > 1 ? "cost" : "costs"} ${digits(c.cost)}\u00a0ex, with ${odds(c)}`;
function craftText(v, part) {
  const c = v.craft;
  return `${spend(c).replace(/^one/, "One")} of ${v.worn ? "a real improvement" : `beating your ${part}`}.`;
}
function priceText({ price }) {
  if (price.ex > 0) return `${price.thin ? "about " : ""}${say(price.ex, soldFor(price))} each`;
  return price.kind === "listing" ? range(price.low, price.high) : null;
}
// --- is it worth selling? (the app searched the trade site when you copied it) -------
const sellRate = (s) => s.rate ?? state.rates.div;
/** "≈ 12 ex", or "≈ 1.4 div" from a divine up. */
function sellAmount(s, ex = s.ex) {
  const div = sellRate(s);
  return div && ex >= div ? `${digits(ex / div)} div` : `${digits(ex)} ex`;
}
const sellHead = (s) => s.band === "divine" ? `Divine-tier find ≈ ${sellAmount(s)}` : s.band === "list" ? `Worth listing ≈ ${sellAmount(s)}` : "Not worth listing";
const LOOSENED = ["", "loosened once", "loosened twice", "loosened three times"];
/** "8 to 20 ex · Medium confidence · 9 comparable listings · loosened once" */
function sellFacts(s) {
  const div = sellRate(s), inDiv = div && s.low >= div;
  const span = inDiv ? `${digits(s.low / div)} to ${digits(s.high / div)} div` : `${digits(s.low)} to ${sellAmount(s, s.high)}`;
  return [span, `${s.confidence} confidence`, plural(s.n, "comparable listing"), LOOSENED[s.step]].filter(Boolean).join(" · ");
}
const minutes = (sec) => sec >= 90 ? `${Math.ceil(sec / 60)} minutes` : "a minute";
/** The sell check, under the answer: one line, the numbers, the link. */
function sellBlock(entry, c) {
  const s = entry.sell;
  if (!s || s.state === "skipped") return null;
  const link = (text, main) => s.link && el("a", { class: main ? "btn main" : "btn", href: s.link, target: "_blank", rel: "noreferrer" }, text);
  if (s.state === "checking") return el("div", { class: "sell checking" }, el("p", {}, "Checking the trade site…"));
  if (s.state === "busy") {
    return el("div", { class: "sell" }, el("p", {}, `Trade searches are nearly used up for ${minutes(s.wait ?? 60)}, so I didn't search. Copy it again later, or look yourself.`),
      el("div", { class: "row" }, link("Search the trade site")));
  }
  if (s.state === "error") {
    return el("div", { class: "sell" }, el("p", {}, `Couldn't check the trade site (${s.message}).`), el("div", { class: "row" }, link("Search the trade site")));
  }
  const shown = c.head === sellHead(s);
  if (s.unread) {
    return el("div", { class: "sell" }, el("p", {}, `No price: I don't know the mod "${s.unread.join('", "')}", and it could be what sells it. Add it to the search yourself.`),
      el("div", { class: "row" }, link("Search the trade site")));
  }
  if (!s.n || s.ex === undefined) {
    return el("div", { class: "sell" }, el("p", {}, s.rows?.length ? "No price: only a few like it are listed, and what they ask is all over the place." : "No price: nothing like it is listed."), el("div", { class: "row" }, link("See the search")));
  }
  if (s.unique) {
    const { ninja, usual } = entry.price;
    return el("div", { class: "sell" },
      ninja > 0 && el("p", {}, `poe.ninja says ${sellAmount(s, ninja)} for any copy${usual ? `, but it was about ${sellAmount(s, usual)} for most of the week` : ""}. This is from real listings.`),
      el("p", { class: "facts" }, sellFacts(s)),
      el("div", { class: "row" }, link("See the listings", c.main === "sell" || c.main === "trade")));
  }
  return el("div", { class: `sell ${s.band}` },
    !shown && el("p", { class: s.band === "quiet" ? "" : "head" }, s.band === "quiet" ? `Not worth listing, about ${sellAmount(s)}.` : sellHead(s)),
    el("p", { class: "facts" }, sellFacts(s)),
    el("div", { class: "row" }, link("See the listings", c.main === "sell")));
}
/** Why it was searched and what was found: for the Details fold. */
function sellDetails(s) {
  if (!s) return [];
  if (s.state === "skipped") return [el("p", {}, "It looks like it's for you, so the trade site wasn't searched. Copy it again to check its price.")];
  const out = [];
  if (s.why?.length) out.push(el("p", {}, `${s.unique ? "Checked because" : "What sets its price:"} ${s.why.join("; ")}.`));
  for (const n of s.notes ?? []) out.push(el("p", {}, n));
  if (s.stepText && s.total !== undefined) out.push(el("p", {}, `Found with ${s.stepText}: ${plural(s.total, "listing")} in all, cheapest first.`));
  if (s.rows?.length) {
    out.push(el("table", { class: "comps" },
      el("thead", {}, el("tr", {}, el("th", { class: "n" }, "Asks"), el("th", { class: "n" }, "For yours"), el("th", { class: "n" }, "Age"), el("th", {}, "Has"))),
      el("tbody", {}, s.rows.map((r) => el("tr", { class: r.dropped ? "dropped" : "" },
        el("td", { class: "n" }, sellAmount(s, r.ex)),
        el("td", { class: "n" }, r.dropped ? "left out" : sellAmount(s, r.adjusted)),
        el("td", { class: "n" }, r.hours < 48 ? `${Math.max(1, Math.round(r.hours))}h` : `${Math.round(r.hours / 24)}d`),
        el("td", {}, [r.buyout ? "" : "whisper. ", r.dropped ? `${r.dropped}. ` : "", r.has || "no price mods"].join("")))))));
  }
  return out;
}

/** Wear it, craft on it, sell it or leave it: one answer, the reason, and the button to press. */
function decide(entry) {
  const { item, price, match } = entry, cost = priceText(entry);
  // Most two-handers leave the off-hand empty, so a first shield is only yours if you say so.
  const v = entry.verdict?.slot === "offhand" && entry.verdict.is === "first" ? null : entry.verdict;
  const part = v && PART[v.slot].toLowerCase(), worn = v && slotOf(v.slot)?.item;
  const answer = (head, why, tone = "", main = "", also = "") => ({ head, why, tone, main, also });
  const flask = v && isFlask(v.slot);
  if (v?.worn && flask) return answer("You're using this", v.slot.startsWith("charm") ? "" : "New finds are compared with it.");
  if (v?.worn) {
    return v.craft?.call === "worth"
      ? answer("Craft on it", `You're wearing it. ${craftText(v, part)}`, "gold")
      : answer("You're wearing this", "New finds are compared with it.");
  }
  if (!item.identified) {
    return answer("Identify it", v ? `It could replace your ${part}. Use a Scroll of Wisdom, then copy it again.` : "Use a Scroll of Wisdom, then copy it again.");
  }
  if (v?.is === "up") {
    const why = v.say ?? `Better than your ${part}, ${title(worn)}.`, wear = flask ? "Use it" : "Wear it";
    return v.blocked.length ? answer(`${wear} later`, `${why} It ${list(v.blocked)} first.`, "good") : answer(wear, why, "good", "wear");
  }
  if (v?.is === "first") return answer(`Are you ${flask ? "using" : "wearing"} this?`, v.say ?? `I don't know your ${part} yet. If this is the one you ${flask ? "use" : "wear"}, new finds are compared with it.`, "", "wear");
  if (price.kind === "loading") return answer("Looking up the price…", "");
  // A base the build names is only a hint: a rare with none of the mods it wants is no keeper.
  const mine = match && (item.rarity === "Unique" || (!v && !match.baseOnly));
  if (mine) return answer("Keep it for your build", `${match.why} (${[match.stages.join(", "), match.level && `from level ${match.level}`].filter(Boolean).join(", ")}).`, "good");
  const than = v && (v.say ?? (v.is === "same" ? `About as good as your ${part}, ${title(worn)}.` : `Your ${part}, ${title(worn)}, ${are(part)} better.`));
  const s = entry.sell;
  if (s?.state === "done" && s.n > 0 && s.band !== "quiet") {
    return answer(sellHead(s), s.band === "divine" ? "Listings like it ask a divine or more." : than ?? "", s.band === "divine" ? "divine" : "gold", "sell");
  }
  if (s?.state === "done" && s.n > 0 && !v && !s.unique) return answer(sellHead(s), `About ${sellAmount(s)}.`);
  // Your own "sells for" setting decides what's worth selling.
  if (price.kind === "listing" && price.ex >= (state.filter?.sell ?? 1)) return answer("Sell it", than ?? "", "gold", "trade");
  if (v?.craft?.call === "worth") return answer("Craft on it", craftText(v, part), "gold");
  if (v?.craft?.call === "spare") return answer("Maybe craft on it", `Only with currency to spare. ${craftText(v, part)}`, "gilt");
  if (v) return answer("Leave it", than, "", "", v.craft && (v.craft.better
    ? `Orbs do more on the ${part} you have. There, ${spend(v.craft.better)} of a real improvement. Here, ${spend(v.craft)}.`
    : `Save your currency. ${craftText(v, part)}`));
  if (price.kind === "exchange" && cost) return answer(cost, entry.qty > 1 ? `${entry.qty.toLocaleString()} are worth ${say(price.ex * entry.qty, soldFor(price))}.` : "");
  if (price.kind === "listing") return answer("Leave it", "");
  if (price.kind === "none") return answer("No price", `${price.note}.`);
  return state.gear && state.build && /^(weapon|armour)\./.test(item.category)
    ? answer("Not for your build", "Search the trade site to see what similar ones cost.", "", "trade")
    : answer("Check its price", "Search the trade site to see what similar ones cost.", "", "trade");
}
function hero(entry) {
  if (!entry) {
    return $("call").replaceChildren(el("h2", {}, "Copy an item to start"),
      el("p", { class: "why" }, "Hover over it in game and press ", el("kbd", {}, "Ctrl+C"), "."));
  }
  const { item, price, match, verdict: v } = entry, c = decide(entry), cost = priceText(entry);
  const keep = c.head === "Keep it for your build";
  const sell = sellBlock(entry, c), sellMore = sellDetails(entry.sell);
  // The sell check carries its own, more precise, trade link.
  const trade = item.category && !(sell && entry.sell.link) && tradeLink(entry, "Search the trade site", c.main === "trade" ? "btn main" : "btn", "hero");
  const undo = v?.worn && state.gear.undo === v.slot && el("button", { type: "button", onclick: () => change({ do: "undo" }) }, "Undo");
  if (undo) undo.dataset.key = `undo-${entry.id}`;
  const suits = match && !keep && !v?.worn && !v?.say && `${match.why} (${[match.stages.join(", "), match.level && `from level ${match.level}`].filter(Boolean).join(", ")}).`;
  // Only what you need before putting it on stays in view. The rest folds away.
  const on = v && ["up", "first", "unidentified"].includes(v.is), blocked = v && v.is !== "up" && blockedText(v);
  const warn = on ? [blocked, ...v.notes].filter(Boolean) : [];
  if (item.unread?.length && !entry.sell?.unread) warn.push(`I couldn't read "${item.unread.join('", "')}", so it isn't counted here.`);
  if (price.usual && !price.checked) warn.push(`This price is jumping: it was about ${digits(price.usual)}\u00a0ex for most of the week. Check the trade site before you list it.`);
  const rest = [c.also, ...on || !v ? [] : [blocked, ...v.notes], suits].filter(Boolean).map((n) => el("p", {}, n));
  rest.push(...sellMore);
  $("call").classList.toggle("divine", c.tone === "divine");
  $("call").replaceChildren(...[
    el("div", { class: "what" }, picture(entry), el("div", {}, el("p", { class: `name ${item.rarity}` }, title(item)), el("p", { class: "sub" }, subtitle(item)))),
    el("h2", { class: c.tone }, c.head),
    c.why && el("p", { class: "why" }, c.why),
    sell,
    cost && cost !== c.head && !(price.checked && c.head === sellHead(entry.sell)) && el("p", { class: "why" }, price.ex > 0 ? "Sells for " : "Could sell for ", el("b", {}, item.identified ? cost.replace(/ each$/, "") : cost), price.maybe && `. It could be ${price.maybe.join(" or ")}`, "."),
    price.thin && el("p", { class: "thin" }, `Very few ${price.kind === "listing" ? "listings" : "sales"} to go on, so treat the price as a rough guess.`),
    v && !v.worn && diff(v),
    warn.map((n) => el("p", { class: "thin" }, n)),
    el("div", { class: "row" }, wearButtons(entry, c.main === "wear"), undo, trade),
    rest.length > 0 && fold("why", "why-more", el("summary", {}, "Details"), rest),
  ].flat().filter(Boolean));
}

// --- what to upgrade -----------------------------------------------------------
/** "15%+ movement speed", with what you have now beside it. */
const lookFor = (t) => el("ul", { class: "seek" }, t.lines.map((l) => el("li", {}, el("b", {}, l.text),
  l.now && el("span", {}, parseFloat(l.now) === parseFloat(l.text) ? "same as now" : `now ${l.now}`))));
const sources = (t) => [
  t.vendor && el("p", {}, "Yours is well below your level, so check the town vendors too."),
  t.craft && el("p", {}, t.craft),
  t.base && el("p", {}, `Best base you can wear now: ${t.base}.`),
  t.trade && state.league && el("a", { class: "btn quietly", href: targetUrl(t.trade, state.league, budget()), target: "_blank", rel: "noreferrer" },
    budget() ? `Search the trade site, up to ${budget()} ex` : "Search the trade site"),
];
function slotPicture(s) {
  const pic = el("span", { class: `pic glyph ${s.item?.rarity ?? "sub"}` }, el("i"));
  pic.firstChild.style.setProperty("--at", String(glyphFor(s.category)));
  return pic;
}
/** The best upgrade for a slot among the items you've copied and not put on yet. */
function found(s) {
  const best = state.entries.filter((e) => e.verdict?.is === "up" && e.verdict.slot === s.slot)
    .sort((a, b) => b.verdict.points - a.verdict.points)[0];
  // The last item has all this at the top of the page.
  if (!best || best === state.entries[0]) return null;
  return el("li", {}, el("div", {}, el("p", {}, `You found a better ${PART[s.slot].toLowerCase().replace(/^(boots|gloves)$/, "pair of $1")}: `, el("strong", { class: best.item.rarity }, title(best.item))),
    diff(best.verdict), blockedText(best.verdict) && el("p", { class: "thin" }, blockedText(best.verdict))),
    wearButton(best, s.slot, isFlask(s.slot) ? "Using it" : "Wearing it", !best.verdict.blocked.length, "found"));
}
const wornName = (s) => s.item ? el("span", { class: s.item.rarity }, title(s.item)) : el("span", { class: "sub" }, "not known yet");
const hasText = (s) => el("p", { class: "has" }, s.item ? `Yours has ${s.has.join(", ") || "nothing your build needs"}.` : "Copy the one you're wearing with Ctrl+C.");
function weakCard(s) {
  return el("li", {}, el("div", { class: "slot" }, slotPicture(s), el("p", {}, el("b", {}, PART[s.slot]), wornName(s))),
    lookFor(s.target),
    fold(s.slot, "", el("summary", {}, "Where to get one"), hasText(s), sources(s.target)));
}
function takeOff() {
  const b = el("button", { type: "button", class: "quietly", onclick: () => change({ do: "bare" }) }, "I took it off");
  b.dataset.key = "bare";
  return b;
}
function slotRow(s) {
  const t = s.target;
  return el("li", {}, fold(s.slot, "", el("summary", { class: "slot" }, slotPicture(s),
    el("span", {}, el("b", {}, PART[s.slot]), wornName(s),
      isFlask(s.slot) ? flaskBrief(s) : el("span", { class: "brief" }, t.lines.length ? t.lines.map((l) => l.text).join(", ")
        : t.goodUntil !== null ? `Nothing needed until level ${t.goodUntil}`
        : s.slot === "offhand" ? s.has.join(", ") || "No suggestions for off-hands"
        : s.item ? "No suggestions for this kind of weapon" : "Copy the one you're using"))),
    el("div", { class: "more" }, (s.has.length > 0 || !s.item || !isFlask(s.slot)) && hasText(s), t.lines.length > 0 && !isFlask(s.slot) && lookFor(t), sources(t),
      s.slot === "offhand" && takeOff())));
}
function flaskBrief(s) {
  const t = s.target, next = t.lines[0]?.text;
  if (!next) return el("span", { class: "brief" }, !s.item ? "Copy the one you're using" : t.goodUntil === null ? "Nothing to change" : t.goodUntil >= 100 ? "The best base there is" : `Good until level ${t.goodUntil}`);
  return el("span", { class: t.gain > 0 ? "brief ready" : "brief" }, s.slot.startsWith("charm") ? `Your build uses a ${next}` : `You can use a ${next} now`);
}

/** Most you want to pay for an upgrade, in exalted orbs; 0 for no limit. Kept in this browser. */
const budget = () => Math.max(0, Math.floor(Number(localStorage.getItem("budget")) || 0));
const setBudget = (n) => Number.isFinite(n) && n > 0 ? localStorage.setItem("budget", String(Math.floor(n))) : localStorage.removeItem("budget");

const SHEET = [["level", "Level"], ["fire", "Fire"], ["cold", "Cold"], ["lightning", "Lightning"], ["chaos", "Chaos"], ["str", "Str"], ["dex", "Dex"], ["int", "Int"]];
let editing = false;
/** What the page knows about how current your sheet is, and what's coming. */
function sheetNotes(sh) {
  if (!sh) return [];
  const out = [];
  if (sh.shifted > 0) out.push(`Resistances shown ${sh.shifted}% lower than your sheet: the penalty went up since you entered it.`);
  else if (sh.shifted < 0) out.push(`Resistances shown ${-sh.shifted}% higher than your sheet: this area has a smaller penalty.`);
  if (sh.ask) out.push("You put on a shield or changed a rune, and I can't tell if your sheet counts it yet. Enter your sheet again (Edit stats) so resistances and attributes are right.");
  else if (sh.swaps >= 3) out.push(`Your sheet is ${sh.swaps} swaps old. Enter it again (Edit stats) so resistances stay right.`);
  const low = sh.next && Object.entries(sh.next.res).filter(([, v]) => v < 75);
  if (low?.length) out.push(`In ${sh.next.where} the penalty becomes −${sh.next.penalty}%: ${low.map(([k, v]) => `${k} ${v}%`).join(", ")}.`);
  return out;
}
function gearPanel() {
  const g = state.gear, t = g.totals;
  const stat = (name, n) => el("span", {}, `${name} `, el("b", {}, String(n)), " ");
  $("who").replaceChildren(...(t ? [
    stat("Level", t.level), g.act && g.act < 10 && stat("Act", g.act),
    ...["fire", "cold", "lightning", "chaos"].map((k) => stat(title1(k), `${t[k]}%`)),
    ...["str", "dex", "int"].map((k) => stat(title1(k), t[k])),
  ].filter(Boolean) : []));
  const edit = el("button", { type: "button", onclick: () => { editing = !editing; keepFocus(gearPanel); } }, editing ? "Cancel" : t ? "Edit stats" : "Enter your stats");
  edit.dataset.key = "sheet";
  const undo = g.undo && el("button", { type: "button", onclick: () => change({ do: "undo" }) }, `Undo ${PART[g.undo].toLowerCase()} swap`);
  if (undo) undo.dataset.key = "gear-undo";
  const spend = el("label", { class: "budget" }, "Spend up to ", el("input", {
    type: "number", min: "0", step: "1", placeholder: "any", defaultValue: budget() ? String(budget()) : "",
    onchange: (e) => { setBudget(e.target.valueAsNumber); keepFocus(gearPanel); },
  }), " ex");
  spend.dataset.key = "budget";
  $("gear-tools").replaceChildren(...[spend, undo, edit].filter(Boolean));
  if (editing) {
    const who = el("input", { type: "text", name: "name", defaultValue: t?.name ?? "", maxLength: 40, autocomplete: "off", spellcheck: false });
    const boxes = SHEET.map(([k]) => el("input", { type: "number", name: k, defaultValue: String(t?.[k] ?? 0), required: true }));
    $("gear-note").replaceChildren(el("form", { onsubmit: async (e) => {
      e.preventDefault();
      const value = { ...Object.fromEntries(boxes.map((b) => [b.name, b.valueAsNumber])), name: who.value };
      editing = false;
      document.activeElement?.blur();
      if (!(await change({ do: "totals", value }))) editing = true;
    } }, el("p", { class: "hint" }, "For resistances, enter the number in brackets on your character sheet: 75% (78%) is 78."),
      SHEET.map(([, label], i) => el("label", {}, label, boxes[i])),
      state.filter && el("label", { class: "who" }, "Character name, so your level updates by itself", who), el("button", { class: "main" }, "Save")));
  } else {
    $("gear-note").replaceChildren(...[
      g.known < g.slots.length && `${g.known} of ${g.slots.length} slots known. In game, hover over each piece you're wearing, press Ctrl+C, then click “Wearing it”.`,
      ...sheetNotes(g.sheet),
    ].filter(Boolean).map((t) => el("p", {}, t)));
  }
  // The slots to upgrade next come first, with the most to gain in front.
  $("found").replaceChildren(...[...g.slots, ...g.flasks ?? []].map(found).filter(Boolean));
  const weak = g.slots.filter((s) => s.weak).sort((a, b) => b.target.gain - a.target.gain);
  $("weak").hidden = !weak.length;
  $("weak-slots").replaceChildren(...weak.map(weakCard));
  $("rest").textContent = weak.length ? "Other slots, and what to look for" : "What to look for";
  $("slots").replaceChildren(...g.slots.filter((s) => !s.weak).map(slotRow));
  $("flask-head").hidden = !g.flasks;
  $("flasks").replaceChildren(...(g.flasks ?? []).map(slotRow));
}

function filterPanel() {
  const f = state.filter;
  $("filter").hidden = !f;
  if (!f) return;
  if (!f.on) {
    const make = el("button", { type: "button", class: "main", onclick: () => change({ do: "filter", value: true }) }, "Make my loot filter");
    make.dataset.key = "filter-on";
    return $("filter-body").replaceChildren(
      el("p", {}, "Adds your upgrades and valuable drops to the online filter you already use."),
      el("p", { class: "sub" }, "It writes one new file, ExileLedger.filter, in your game's settings folder. Your own filter isn't changed."),
      el("div", { class: "row" }, make));
  }
  const stop = el("button", { type: "button", onclick: () => change({ do: "filter", value: false }) }, "Stop updating it");
  stop.dataset.key = "filter-off";
  const weak = [...new Set(state.gear.slots.filter((s) => s.weak).map((s) => PART[s.slot].toLowerCase().replace(/^(left|right) /, "")))];
  const done = el("button", { type: "button", class: "main", onclick: () => change({ do: "reloaded" }) }, f.first ? "I've picked it" : "I've reloaded it");
  done.dataset.key = "filter-done";
  const sell = el("input", { type: "number", min: "0.1", step: "any", defaultValue: String(f.sell), onchange: () => change({ do: "sell", value: sell.valueAsNumber }) });
  sell.dataset.key = "filter-sell";
  $("filter-body").replaceChildren(...[
    f.error ? el("p", { class: "thin" }, f.error)
      : !f.ready ? el("p", { class: "sub" }, "Writing it…")
      : f.first ? el("p", {}, "It's ready. In the game's options, choose ExileLedger as your item filter.")
      : f.reload ? el("p", {}, "The filter changed, so reload it in the game's options.")
      : f.stale ? el("p", {}, "Prices have moved since you loaded the filter, so it's worth reloading.")
      : el("p", { class: "sub" }, "The game has the current version."),
    f.ready && (f.reload || f.stale) && el("div", { class: "row" }, done),
    el("ul", { class: "key" },
      el("li", {}, el("i", { class: "k-weak" }), `Upgrade soon: ${weak.join(", ") || "boots and rings, until I know your gear"}`),
      el("li", {}, el("i", { class: "k-build" }), "Other gear, flasks and charms for your build"),
      el("li", {}, el("i", { class: "k-sell" }), el("label", {}, "Currency and gems worth ", sell, " ex or more")),
      el("li", {}, el("i", { class: "k-jack" }), "Worth a divine or more, or a unique that could be")),
    f.base && el("p", { class: "sub" }, `Everything else looks the way it does in ${f.base}.`),
    el("div", { class: "row" }, stop),
  ].filter(Boolean));
}

/** The checklist: skills, each with the supports linked to it. */
function gemList() {
  const g = state.gear, level = g?.totals?.level ?? 100;
  if (!g?.gems.length) return null;
  const line = (gem, under) => {
    const box = el("input", { type: "checkbox", checked: gem.have, onchange: () => change({ do: "gem", name: gem.name, have: box.checked }) });
    box.dataset.key = `gem-${under ?? ""}-${gem.name}`;
    return el("label", { class: under ? "under" : "" }, box, el("span", {}, gem.name), gem.level > level && el("span", {}, `from level ${gem.level}`));
  };
  const skills = g.gems.filter((x) => !x.supports.length);
  const need = g.gems.filter((x) => !x.have && !(x.level > level)).length;
  return fold("gems", "gems", el("summary", {}, `Gems for ${state.build.stages[g.stage]}: ${need ? `${need} to get` : "you have them all"}`),
    el("fieldset", {}, el("legend", { class: "sr" }, "Gems you have"), skills.flatMap((s) =>
      [line(s), ...g.gems.filter((x) => x.supports.includes(s.name)).map((x) => line(x, s.name))])));
}

/** Price details and trade search for the last item. Hidden if there are neither. */
function latest(entry) {
  const box = $("latest"), details = entry ? priceBlock(entry) : [];
  const find = entry?.item.category && entry.item.mods.length > 0 && search(entry);
  box.hidden = !details.length && !find;
  if (box.hidden) return box.replaceChildren();
  box.replaceChildren(el("div", { class: "body" },
    details.length > 0 && el("h2", {}, "Price details"), details, find));
}

// --- build ------------------------------------------------------------------
// How the last attempt to load a build went. It stays until the next attempt.
let buildNote = null;
function noteBuild(text, bad = false) {
  buildNote = text && { text, bad };
  if (state) keepFocus(buildPanel);
  if (text) $("said").textContent = text;
}
const noteLine = () => buildNote && el("p", { class: buildNote.bad ? "note bad" : "note" }, buildNote.text);
/** Whether the build is doing anything for the items already in the list. */
function fitText() {
  const n = state.entries.filter((e) => e.match).length, all = state.entries.length;
  if (!all) return "Items that suit it will be marked as you copy them.";
  return n ? `${n} of the ${plural(all, "item")} in your ledger ${n === 1 ? "suits" : "suit"} it.`
    : "Nothing in your ledger suits it yet. Items that do will be marked as you copy them.";
}
function buildPanel() {
  const b = state.build;
  const pick = el("button", { type: "button", class: b ? "" : "main", onclick: () => $("build-file").click() }, b ? "Replace" : "Choose build file");
  pick.dataset.key = "build-pick";
  if (!b) {
    return $("build-body").replaceChildren(
      el("p", {}, "Load the build you're playing and the ledger marks items that suit it."),
      el("p", { class: "sub" }, "Use the download from your Mobalytics guide, or any Path of Exile 2 .build file. Drop the zip anywhere on this page."),
      ...[noteLine()].filter(Boolean),
      el("div", { class: "row" }, pick));
  }
  const stage = el("select", { onchange: () => change({ do: "stage", value: stage.value === "" ? null : Number(stage.value) }) },
    el("option", { value: "" }, "every stage"), b.stages.map((s, i) => el("option", { value: String(i) }, s)));
  stage.value = b.stage === null ? "" : String(b.stage);
  stage.dataset.key = "build-stage";
  const off = el("button", { type: "button", onclick: () => change({ do: "no-build" }) }, "Remove build");
  off.dataset.key = "build-off";
  const guide = b.link && el("a", { href: b.link, target: "_blank", rel: "noreferrer" }, "open guide");
  if (guide) guide.dataset.key = "build-link";
  $("build-body").replaceChildren(...[
    el("p", { class: "name" }, b.title),
    el("p", { class: "sub" }, b.author && `by ${b.author}`, b.author && guide && ", ", guide),
    b.unread > 0 && el("p", { class: "sub" }, `${plural(b.unread, "gear slot")} in this build couldn't be read, so items for ${b.unread === 1 ? "it" : "them"} aren't marked.`),
    b.stages.length > 1 && el("p", {}, el("label", {}, "Match against ", stage)),
    el("p", { class: "fit" }, fitText()),
    gemList(),
    noteLine(),
    el("div", { class: "row" }, pick, off),
  ].filter(Boolean));
}
const CANT_READ = "Your browser couldn't open that file. Restart the browser and try again, or move the file to your Downloads folder first.";
async function loadBuild(files) {
  if (!files.length) return noteBuild(CANT_READ, true);
  noteBuild("Loading the build…");
  try {
    const texts = [];
    for (const f of files) {
      if (f.size > 2 * 1024 * 1024) throw new Error("That file is too large to be a build");
      const zip = /\.zip$/i.test(f.name);
      if (!zip && !/\.build$/i.test(f.name)) throw new Error("Choose a .build file, or the zip it came in");
      const bytes = await f.arrayBuffer().catch(() => null);
      if (!bytes?.byteLength) throw new Error(CANT_READ);
      if (zip) texts.push(...(await unzipBuilds(bytes)).map((x) => x.text));
      else texts.push(new TextDecoder().decode(bytes));
    }
    const why = await send("/api/build", texts, true);
    noteBuild(why, true);
    if (!why) $("said").textContent = "Build loaded";
  } catch (e) {
    noteBuild(e instanceof RangeError || e instanceof TypeError ? "That zip can't be read" : e.message, true);
  }
}

// --- list -------------------------------------------------------------------
function row(entry) {
  const { item, price, match } = entry, sold = soldFor(price);
  const sold_ = entry.sell?.state === "done" && entry.sell.n > 0 ? entry.sell : null; // what the trade site says it would sell for
  const total = price.ex > 0 ? price.ex * entry.qty : null;
  const qty = el("input", { type: "number", min: "1", max: "1000000", defaultValue: String(entry.qty), "aria-label": `Quantity of ${title(item)}`,
    onchange: () => {
      const n = Number(qty.value);
      if (Number.isInteger(n) && n >= 1 && n <= 1e6) change({ do: "qty", id: entry.id, qty: n });
      else qty.value = String(entry.qty);
    },
    onkeydown: (e) => { if (e.key === "Enter") qty.blur(); } });
  qty.dataset.key = `qty-${entry.id}`;
  const each = price.ex > 0 ? (price.thin ? "~" : "") + say(price.ex, sold)
    : price.kind === "listing" ? range(price.low, price.high)
    : price.kind === "loading" ? "…"
    : sold_ && sold_.ex !== undefined ? `≈ ${sellAmount(sold_)}`
    : price.kind === "trade" ? el("span", { class: "sr" }, "only on the trade site") : "no price";
  const remove = el("button", { type: "button", class: "x", title: "Remove", "aria-label": `Remove ${title(item)}`, onclick: () => change({ do: "remove", id: entry.id }) }, "×");
  const trade = item.category && tradeLink(entry, "Trade site", "btn quietly", "trade");
  trade?.setAttribute("aria-label", `${title(item)} on the trade site`);
  remove.dataset.key = `remove-${entry.id}`;
  return el("tr", { class: total !== null && total >= state.highlight ? "worth" : "" },
    el("td", {}, el("div", { class: "item" }, picture(entry), el("div", {},
      el("strong", { class: item.rarity }, title(item)),
      entry.verdict?.worn ? el("span", { class: "chip plain" }, isFlask(entry.verdict.slot) ? "using" : "wearing")
        : entry.verdict?.is === "up" ? el("span", { class: "chip" }, "upgrade")
        : sold_?.band === "divine" ? el("span", { class: "chip divine" }, "divine-tier")
        : sold_?.band === "list" ? el("span", { class: "chip gold" }, "worth listing")
        : entry.verdict?.craft?.call === "worth" ? el("span", { class: "chip gold" }, "worth crafting")
        : match && !(match.baseOnly && item.rarity === "Rare") && el("span", { class: "chip", title: match.why }, "for your build"),
      el("div", { class: "sub" }, subtitle(item))))),
    el("td", { class: "n" }, price.kind === "exchange" || entry.qty > 1 ? qty : el("span", { class: "sub" }, "1")),
    el("td", { class: price.ex > 0 || price.kind === "listing" || sold_ ? "n" : "n quiet" }, each),
    el("td", { class: "n total" }, total === null ? "" : say(total, sold)),
    el("td", { class: "trend" }, spark(price.history ?? [])),
    el("td", {}, el("div", { class: "acts" }, trade, remove)));
}

function emptyText(filtered) {
  return filtered
    ? [el("p", {}, "Nothing for your build yet"), el("p", {}, "Untick “Only for my build” to see everything you've checked.")]
    : [el("p", {}, "Your ledger is empty"),
      el("p", {}, "In game, hover over an item and press ", el("kbd", {}, "Ctrl+C"), ". It lands here with its price."),
      el("p", {}, "If it doesn't, click this page and press ", el("kbd", {}, "Ctrl+V"), ".")];
}

function rates() {
  const one = (c) => state.rates[c] &&
    el("span", {}, `1 ${NAMES[c]} = `, el("b", {}, `${digits(state.rates[c])} ex`));
  $("rates").replaceChildren(...[one("div"), one("chaos")].filter(Boolean));
}
function setFresh(text, bad) {
  if ($("fresh").textContent !== text) $("fresh").textContent = text;
  $("fresh").classList.toggle("bad", !!bad);
}
function freshness() {
  if (!live) return setFresh( events.readyState === EventSource.CLOSED
    ? "Disconnected. Start Exile Ledger again to reconnect."
    : "Reconnecting. Is Exile Ledger still running?", true);
  if (!state?.newestHour) return setFresh("Loading prices…");
  const end = (state.newestHour + 3600) * 1000, age = Date.now() - end;
  const time = new Date(end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const old = age > 3 * 3600e3;
  setFresh(old ? `Prices are ${plural(Math.floor(age / 3600e3), "hour")} old` : `Prices up to ${time}`, old);
}

/** Is the user in the middle of an edit here? Being clicked earlier doesn't count. */
const busy = (box) => {
  const a = document.activeElement;
  return document.hasFocus() && box.contains(a) &&
    (a.tagName === "SELECT" || (a.type === "number" && a.value !== a.defaultValue));
};
/** Redraw without losing the keyboard user's place. */
function keepFocus(draw) {
  const a = document.activeElement, key = a?.dataset?.key;
  const at = [...$("rows").children].indexOf(a?.closest("tr"));
  draw();
  if (!key || document.activeElement?.dataset?.key === key) return;
  const rows = $("rows").children;
  // If its row was removed, carry on from the one that took its place.
  const next = [...document.querySelectorAll("[data-key]")].find((n) => n.dataset.key === key) ??
    (at >= 0 ? rows[Math.min(at, rows.length - 1)]?.querySelector(".x") : null) ?? (at >= 0 ? $("sort") : null) ??
    // "Wearing it" and "Undo" go away once used, so move to the button that takes their place.
    (/^(wear|found|undo|gear-undo)\b/.test(key) ? document.querySelector('[data-key="gear-undo"], [data-key="sheet"]') : null);
  next?.focus({ preventScroll: true });
}

let lastSeen = null, toSay = null;
const cheered = new Set();
function render() {
  const s = state, top = s.entries[0];
  const sel = $("league");
  const names = s.league && !s.leagues.includes(s.league) ? [s.league, ...s.leagues] : s.leagues;
  if (names.join("\n") !== [...sel.options].map((o) => o.value).join("\n")) {
    sel.replaceChildren(...names.map((l) => el("option", { value: l }, l)));
  }
  sel.value = s.league ?? "";
  rates();
  freshness();
  drawError();
  $("currency").value = s.currency;
  if (document.activeElement !== $("highlight")) $("highlight").value = String(s.highlight);

  const priced = s.entries.filter((e) => e.price.ex > 0);
  const left = s.entries.length > priced.length;
  const sum = priced.reduce((t, e) => t + e.price.ex * e.qty, 0);
  $("total").replaceChildren(...(priced.length ? [el("b", {}, say(sum)), left ? ` for ${priced.length} of ${plural(s.entries.length, "item")}` : ` for ${plural(priced.length, "item")}`] : []));

  $("only-wrap").hidden = !s.build;
  const shown = s.entries.filter((e) => !(local.only && s.build) || e.match);
  if (local.sort === "value") {
    shown.sort((a, b) => (b.price.ex ?? 0) * b.qty - (a.price.ex ?? 0) * a.qty);
  }
  keepFocus(() => {
    if (!busy($("rows"))) $("rows").replaceChildren(...shown.map(row));
    if (!busy($("build-body"))) buildPanel();
    hero(top);
    if (!busy($("latest"))) latest(top);
    $("gear").hidden = !s.gear; // a server from before this page was updated
    // Prices arrive while you type, and a redraw would empty the form.
    if (s.gear && !busy($("gear")) && !(editing && $("gear-note").querySelector("form"))) gearPanel();
    if (s.gear && !busy($("filter-body"))) filterPanel();
  });
  $("table").hidden = !shown.length;
  $("tools").hidden = !s.entries.length;
  $("empty").hidden = shown.length > 0;
  $("empty").replaceChildren(...emptyText(s.entries.length > 0));

  // Newer than anything seen so far; removing the top item doesn't count.
  const fresh = (top?.at ?? 0) > (lastSeen ?? -1);
  const who = exileFor(top) ?? "duelist";
  if (who !== front) {
    front = who;
    drawExile();
  }
  if (fresh && lastSeen !== null) {
    replay($("hall"), "flare");
    replay($("call"), "new");
    toSay = top.id;
  }
  // Say it once the price is known.
  // A divine-tier find lights the hall once.
  if (top?.sell?.state === "done" && top.sell.band === "divine" && !cheered.has(top.id)) {
    cheered.add(top.id);
    replay($("hall"), "jackpot");
  }
  if (toSay && top?.id === toSay && top.price.kind !== "loading" && top.sell?.state !== "checking") {
    const c = decide(top), price = priceText(top);
    $("said").textContent = [title(top.item), c.head, c.why, c.head !== price && price].filter(Boolean).map((t) => t.replace(/[.…]$/, "")).join(". ");
    toSay = null;
  }
  lastSeen = Math.max(lastSeen ?? 0, top?.at ?? 0);
}

// --- wiring -----------------------------------------------------------------
const onPick = (id, fn) => $(id).addEventListener("change", (e) => fn(e.target.value));
onPick("league", (value) => change({ do: "league", value }));
onPick("currency", (value) => change({ do: "currency", value }));
onPick("sort", (v) => { local.sort = v; render(); });
$("only").addEventListener("change", (e) => { local.only = e.target.checked; render(); });
$("highlight").addEventListener("change", (e) => {
  if (e.target.value !== "" && e.target.valueAsNumber >= 0) change({ do: "highlight", value: e.target.valueAsNumber });
  else e.target.value = String(state.highlight);
});
$("clear").addEventListener("click", () => { if (confirm("Remove every item from the ledger?")) change({ do: "clear" }); });
// After an edit, catch up on anything skipped while typing. The delay lets a
// click on another button land first.
document.addEventListener("focusout", (e) => {
  if (["INPUT", "SELECT"].includes(e.target.tagName)) setTimeout(() => state && render(), 300);
});

$("build-file").addEventListener("change", (e) => {
  loadBuild([...e.target.files]).then(() => { e.target.value = ""; });
});
// Some browsers report a file they can't reach as a cancelled choice.
$("build-file").addEventListener("cancel", () => noteBuild("No file was chosen. If you did choose one, restart your browser and try again."));
const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
document.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); $("drop").hidden = false; } });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").hidden = true; });
document.addEventListener("drop", (e) => {
  $("drop").hidden = true;
  if (!hasFiles(e)) return;
  e.preventDefault();
  loadBuild([...e.dataTransfer.files]);
});
document.addEventListener("paste", async (e) => {
  const text = e.clipboardData.getData("text/plain");
  if (!text.startsWith("Item Class: ")) return;
  e.preventDefault();
  await send("/api/item", text);
});

setInterval(freshness, 60_000);

let live = true;
const events = new EventSource("/api/events");
events.onmessage = (e) => { live = true; state = JSON.parse(e.data); render(); };
events.onerror = () => { live = false; freshness(); };
