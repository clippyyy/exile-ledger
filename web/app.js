import { canWiden, tradeUrl } from "/trade.js";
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
const tradeLink = (entry, text, cls) =>
  el("a", { class: cls, href: link(entry), target: "_blank", rel: "noreferrer" }, text);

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
function priceBlock(entry) {
  const { price } = entry, sold = soldFor(price);
  if (price.kind === "loading") return [el("p", { class: "big mid" }, "Looking up the price…")];
  if (price.kind === "none") return [el("p", { class: "big mid" }, price.note)];
  if (price.kind === "trade") return [];
  const out = [];
  if (price.ex === null) {
    out.push(
      el("p", { class: "big mid" }, range(price.low, price.high)),
      el("p", { class: "sub" }, `Could be ${price.maybe.join(", ")}`),
    );
  } else {
    const [n, unit] = money(price.ex, sold);
    out.push(el("p", { class: "big" }, n, el("small", {}, ` ${unit} each`)));
    if (entry.qty > 1) out.push(el("p", {}, `${entry.qty.toLocaleString()} are worth ${say(price.ex * entry.qty, sold)}`));
  }
  if (price.volume !== undefined) {
    const spread = price.ex !== null && price.high > price.low * 1.005 ? `, ${price.kind === "exchange" ? "hourly averages " : ""}from ${range(price.low, price.high, sold)}` : "";
    out.push(el("p", { class: "sub" }, price.kind === "exchange"
      ? `Average of ${price.volume.toLocaleString()} traded in the last ${price.hours} hours${spread}`
      : price.ex === null
      ? `Range of average asking prices, from ${plural(price.volume, "listing")}`
      : `Average asking price from ${plural(price.volume, "listing")}${spread}`));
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

function search(entry) {
  const { item } = entry, c = choice(entry);
  const go = tradeLink(entry, "Find similar on the trade site", "btn main go");
  go.dataset.key = `go-${entry.id}`;
  if (!item.mods.length) return [go];
  const update = () => {
    go.href = link(entry);
    const inRow = document.querySelector(`[data-key="trade-${entry.id}"]`);
    if (inRow) inRow.href = go.href;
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
  return [set, el("div", { class: "opts" }, base && el("label", {}, "Base ", base), needLabel, el("label", {}, "Rolls ", tol)), go];
}

function latest(entry) {
  const box = $("latest");
  box.hidden = !entry;
  if (!entry) return;
  const { item, match } = entry;
  box.replaceChildren(
    el("div", { class: "body" },
      el("div", { class: `head ${item.rarity}` }, picture(entry),
        el("div", {}, el("h3", { class: item.rarity }, title(item)), el("p", { class: "sub" }, subtitle(item)))),
      match && el("div", { class: "forbuild" }, el("b", {}, "For your build"), el("p", {}, match.why),
        el("p", { class: "sub" }, [match.stages.join(", "), match.level && `from level ${match.level}`].filter(Boolean).join(", "))),
      priceBlock(entry),
      item.category && search(entry)),
  );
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
    el("p", { class: "loaded" }, "Loaded"),
    el("p", { class: "name" }, b.title),
    el("p", { class: "sub" }, b.author && `by ${b.author}`, b.author && guide && ", ", guide),
    b.unread > 0 && el("p", { class: "sub" }, `${plural(b.unread, "gear slot")} in this build couldn't be read, so items for ${b.unread === 1 ? "it" : "them"} aren't marked.`),
    b.stages.length > 1 && el("p", {}, el("label", {}, "Match against ", stage)),
    el("p", { class: "fit" }, fitText()),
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
    : price.kind === "loading" ? "…" : price.kind === "trade" ? "see trade" : "no price";
  const remove = el("button", { type: "button", class: "x", title: "Remove", "aria-label": `Remove ${title(item)}`, onclick: () => change({ do: "remove", id: entry.id }) }, "×");
  const trade = item.category && tradeLink(entry, "Trade site", "btn quietly");
  trade?.setAttribute("aria-label", `${title(item)} on the trade site`);
  if (trade) trade.dataset.key = `trade-${entry.id}`;
  remove.dataset.key = `remove-${entry.id}`;
  return el("tr", { class: total !== null && total >= state.highlight ? "worth" : "" },
    el("td", {}, el("div", { class: "item" }, picture(entry), el("div", {},
      el("strong", { class: item.rarity }, title(item)),
      match && el("span", { class: "chip", title: match.why }, "for your build"),
      el("div", { class: "sub" }, subtitle(item))))),
    el("td", { class: "n" }, price.kind === "exchange" || entry.qty > 1 ? qty : "1"),
    el("td", { class: price.ex > 0 || price.kind === "listing" ? "n" : "n quiet" }, each),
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
  setFresh(old ? `Prices are ${plural(Math.floor(age / 3600e3), "hour")} old` : `Trades up to ${time}`, old);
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
    (at >= 0 ? rows[Math.min(at, rows.length - 1)]?.querySelector(".x") : null) ?? (at >= 0 ? $("sort") : null);
  next?.focus({ preventScroll: true });
}

let lastSeen = null, toSay = null;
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
  const left = s.entries.length - priced.length;
  const sum = priced.reduce((t, e) => t + e.price.ex * e.qty, 0);
  $("total").classList.toggle("words", !priced.length);
  if (priced.length) {
    const [n, unit] = money(sum);
    $("total").replaceChildren(n, el("small", {}, unit));
  } else $("total").textContent = "What's it worth, exile?";
  $("total-note").textContent = priced.length
    ? `for ${plural(priced.length, "item")} in your ledger${left ? `, plus ${left} without a price` : ""}`
    : "Hover over an item in game and press Ctrl+C to find out.";

  $("only-wrap").hidden = !s.build;
  const shown = s.entries.filter((e) => !(local.only && s.build) || e.match);
  if (local.sort === "value") {
    shown.sort((a, b) => (b.price.ex ?? 0) * b.qty - (a.price.ex ?? 0) * a.qty);
  }
  keepFocus(() => {
    if (!busy($("rows"))) $("rows").replaceChildren(...shown.map(row));
    if (!busy($("build-body"))) buildPanel();
    if (!busy($("latest"))) latest(top);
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
    toSay = top.id;
  }
  // Say it once the price is known.
  if (toSay && top?.id === toSay && top.price.kind !== "loading") {
    const p = top.price;
    const price = p.ex > 0 ? `${say(p.ex, soldFor(p))} each`
      : p.kind === "listing" ? range(p.low, p.high)
      : p.kind === "trade" ? "check the trade site" : "no price";
    $("said").textContent = `${title(top.item)}, ${price}${top.match ? ", for your build" : ""}`;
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
