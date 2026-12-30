// The shopping list. Prices are looked up when you open or come back to this page, or press the
// button. Nothing here searches on a timer; the clock below only updates "checked 3 min ago".
const $ = (id) => document.getElementById(id);
const STALE = 5 * 60_000;
let picks = [], skew = 0;
const busy = new Set();
const NAMES = { exalted: "ex", divine: "div" };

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
const round = (n) => n >= 100 ? Math.round(n).toLocaleString() : String(+n.toFixed(1));

async function call(body) {
  const r = await fetch("/api/shop", body && {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = r && r.status !== 401 ? await r.json().catch(() => null) : null;
  const why = r?.ok ? "" : r?.status === 401
    ? "This tab is out of date. Start Exile Ledger again to get a new one."
    : data?.error ?? "That didn't go through. Is Exile Ledger still running?";
  $("error").textContent = why;
  $("error").hidden = !why;
  if (!r?.ok || !data) return false;
  picks = data.picks;
  skew = Date.now() - data.now;
  return true;
}

async function check(id) {
  if (busy.has(id)) return;
  busy.add(id);
  draw();
  const ok = await call({ do: "check", id });
  busy.delete(id);
  draw();
  if (ok) $("said").textContent = "Prices checked";
}
async function done(id, value) {
  if (await call({ do: "done", id, value })) draw();
}

function age(at) {
  if (!at) return "Not checked yet";
  const m = Math.floor((Date.now() - skew - at) / 60_000);
  return m < 1 ? "Checked just now" : m < 60 ? `Checked ${m} min ago` : m < 1440 ? `Checked ${Math.floor(m / 60)} h ago` : `Checked ${Math.floor(m / 1440)} d ago`;
}
const out = (href, cls, text) => el("a", { class: cls, href, target: "_blank", rel: "noreferrer" }, text);

function offer(found) {
  const o = found.offers[0];
  if (!o) {
    return el("li", {}, el("h4", {}, found.label), el("p", { class: "sub" }, found.total ? "None of the cheapest ones have the line you need." : "None for sale right now."),
      found.total > 0 && el("div", { class: "row" }, out(found.link, "btn", `See all ${found.total.toLocaleString()}`)));
  }
  const unit = NAMES[o.currency] ?? o.currency;
  return el("li", {},
    el("h4", {}, found.label),
    el("p", { class: "cost" }, el("b", {}, `${round(o.amount)} ${unit}`), o.ex !== null && unit !== "ex" && el("span", {}, `about ${round(o.ex)} ex`)),
    el("ul", { class: "lines" }, o.lines.map((l) => el("li", l.must ? { class: "must" } : {}, l.text)), o.corrupted && el("li", { class: "bad" }, "Corrupted")),
    el("div", { class: "row" }, out(o.link, "btn main", "Buy this one"), out(found.link, "btn", `See all ${found.total.toLocaleString()}`)));
}

function card(p) {
  const icon = p.found.flatMap((f) => f.offers).find((o) => o.icon)?.icon, wait = busy.has(p.id);
  return el("section", { class: `win pick${p.done ? " got" : ""}`, "aria-label": p.name, "aria-busy": String(wait) },
    el("div", { class: "about" },
      icon ? el("img", { src: icon, alt: "", referrerPolicy: "no-referrer" }) : el("span", { class: "blank" }),
      el("div", {},
        el("h3", {}, p.name),
        p.why && el("p", { class: "sub" }, p.why),
        el("p", { class: "age", "data-at": String(p.at ?? 0) }, wait ? "Checking prices…" : age(p.at)),
        p.error && el("p", { class: "thin" }, p.error),
        el("div", { class: "row" },
          !p.done && el("button", { type: "button", disabled: wait, onclick: () => check(p.id) }, "Check price now"),
          el("button", { type: "button", class: "quietly", onclick: () => done(p.id, !p.done) }, p.done ? "Put it back" : "Got it")))),
    !p.done && p.found.length > 0 && el("ul", { class: "offers" }, p.found.map(offer)));
}

function draw() {
  const order = [...picks].sort((a, b) => a.done - b.done);
  $("picks").replaceChildren(...order.map(card));
  if (!picks.length) $("picks").append(el("section", { class: "win body" }, el("p", {}, "Nothing on the list yet.")));
}

/** On opening the page or coming back to it: look up whatever is older than five minutes. */
async function arrive() {
  if (document.hidden || busy.size) return;
  if (!await call()) return;
  draw();
  for (const p of picks) if (!p.done && Date.now() - skew - (p.at ?? 0) > STALE) await check(p.id);
}
document.addEventListener("visibilitychange", arrive);
setInterval(() => {
  for (const n of document.querySelectorAll(".age")) if (!n.closest("[aria-busy=true]")) n.textContent = age(Number(n.dataset.at));
}, 20_000);
arrive();
