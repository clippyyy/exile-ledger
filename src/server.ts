// Local web server. Listens on 127.0.0.1 only and runs under Deno permissions
// that allow: this folder (read), the data folder, two price hosts, and the trade site (only
// searched when you copy a rare or look at your shopping list).
import { Exchange } from "./exchange.ts";
import { Uniques } from "./uniques.ts";
import { Ledger } from "./ledger.ts";
import { MAX_ITEM_TEXT, parseItem } from "./items.ts";
import { MAX_BUILD_BYTES, readBuild } from "./build.ts";
import { Gear } from "./gear.ts";
import { ORBS } from "./craft.ts";
import { Filter } from "./filter.ts";
import { follow } from "./gamelog.ts";
import { sleep } from "./util.ts";
import { Trade } from "./trade2.ts";
import { Seller, uniqueDoubts } from "./sell.ts";
import { matchBuild } from "./build.ts";
import { Shop } from "./shop.ts";

// The game's log and documents folder are optional: without them you set your
// level yourself and no loot filter is written.
const [dataDir, portArg, logFile, docsDir] = Deno.args;
const port = Number(portArg);
if (!dataDir || !port) throw new Error("usage: server.ts <data dir> <port>");
const HOST = `127.0.0.1:${port}`;
const ORIGIN = `http://${HOST}`;
const root = new URL("../", import.meta.url);

const load = async (f: string) => JSON.parse(await Deno.readTextFile(new URL(f, root)));
const stats = await load("data/stats.json");
const equipment: Record<string, string> = await load("data/equipment.json");
const bases = Object.keys(equipment);
const items = await load("data/items.json");
const gearData = await load("data/gear.json");
const pools = await load("data/pools.json");

// --- access -----------------------------------------------------------------
const random = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]!);

async function secret(name: string): Promise<string> {
  const file = `${dataDir}/${name}`;
  try {
    const t = (await Deno.readTextFile(file)).trim();
    if (t.length >= 40) return t;
  } catch { /* first run */ }
  const t = random();
  await Deno.writeTextFile(file, t, { mode: 0o600 });
  return t;
}
const helperToken = await secret("helper-token"); // used by the copy helper
// The browser's, new at every start: cookies on 127.0.0.1 are shared by every
// local web app, so a copy of it shouldn't stay useful.
const session = random();
const COOKIE = "exile_ledger";
const loginCodes = new Map<string, number>(); // one-time code -> expiry

function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}
const isHelper = (r: Request) =>
  same(r.headers.get("authorization") ?? "", `Bearer ${helperToken}`);
const isBrowser = (r: Request) =>
  (r.headers.get("cookie") ?? "").split(/;\s*/).some((c) => same(c, `${COOKIE}=${session}`));

// --- state ------------------------------------------------------------------
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const enc = new TextEncoder();
let timer: ReturnType<typeof setTimeout> | undefined;
function push() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!clients.size) return;
    const msg = enc.encode(`data: ${JSON.stringify(view())}\n\n`);
    for (const c of clients) {
      try {
        // A tab that stopped reading would pile these up. It reconnects by itself.
        if ((c.desiredSize ?? 0) < -20) {
          clients.delete(c);
          c.close();
        } else c.enqueue(msg);
      } catch {
        clients.delete(c);
      }
    }
  }, 50);
}
const exchange = new Exchange(dataDir, push);
const uniques = new Uniques(dataDir);
const ledger = new Ledger(`${dataDir}/ledger.json`, items, exchange, uniques);
const gear = new Gear(`${dataDir}/character.json`, gearData, stats, pools);
// One for both, so they share the trade site's limits.
const trade = new Trade(dataDir);
const shop = new Shop(`${dataDir}/picks.json`, `${dataDir}/shop-cache.json`, trade);
// Asks the trade site what items like a copied rare sell for. Only ever on a copy.
const seller = new Seller(trade, await load("data/value_mods.json"), pools, gearData.bases, `${dataDir}/price-checks.jsonl`, push);
const filter = new Filter(`${dataDir}/filter.json`, docsDir || null, gearData);
await ledger.load();
await gear.load();
await filter.load();
await shop.load();

/** The stage you picked, or else the one for the act you're in. */
const stageNow = () => ledger.stage ?? gear.stageFor(ledger.build);
function view() {
  const v = ledger.view(), build = ledger.build, stage = stageNow(), costs = ledger.costs(ORBS);
  return {
    ...v,
    entries: // Crafting odds take some work, so only the newest items get them.
    v.entries.map((e, i) => {
      const sell = seller.peek(e.id);
      // Real listings of a unique like this one beat poe.ninja's price for any copy.
      const price = sell?.unique && sell.state === "done" && sell.ex
        ? { ...e.price, kind: "listing", ex: sell.ex, low: sell.low, high: sell.high, volume: sell.n, thin: (sell.n ?? 0) < 3, checked: true, ninja: (e.price as { ex?: number }).ex ?? null }
        : e.price;
      return { ...e, price, verdict: gear.judge(e.item, build, stage, i < 20 ? costs : undefined), sell };
    }),
    gear: gear.view(build, stage),
    filter: filter.view(),
  };
}
let filterTimer: ReturnType<typeof setTimeout> | undefined;
/** Rewrite the loot filter shortly after gear, level or prices change. */
function refilter() {
  if (!filter.on) return;
  clearTimeout(filterTimer);
  filterTimer = setTimeout(async () => {
    const { weak, weapon, flasks } = gear.weakSlots(ledger.build, stageNow());
    if (await filter.update({ level: gear.totals.level, weak, weapon, flasks, ...ledger.valuable(filter.sell) })) push();
  }, 1500);
}
// Notice when you pick another filter in the game, even for a moment: that one
// becomes the filter to build on.
if (docsDir) {
  let picked: string | null = null;
  setInterval(async () => {
    if (!filter.on) return;
    const now = await filter.chosen();
    if (!now || now === picked) return;
    picked = now;
    refilter();
  }, 2000);
}
if (logFile) {
  follow(logFile, (e) => {
    if (!gear.seen(e)) return;
    push();
    refilter();
  });
}
await exchange.loadCached();

async function ensureAll() {
  for (const e of ledger.view().entries) if (await ledger.ensure(e.item)) push();
}
(async () => {
  while (true) {
    const done = await exchange.refresh();
    await ensureAll();
    if (filter.on) await ledger.ensureUniques();
    refilter();
    // Next full hour plus a few minutes, spread out so copies don't sync up.
    // Short naps, checked against the clock, so a PC waking from sleep catches up.
    const toHour = 3_600_000 - (Date.now() % 3_600_000);
    const due = Date.now() + (done ? toHour : Math.min(toHour, 5 * 60_000)) +
      (3 + Math.random() * 4) * 60_000;
    while (Date.now() < due) await sleep(Math.min(30_000, due - Date.now()));
  }
})();
setInterval(() => {
  for (const c of clients) {
    try {
      c.enqueue(enc.encode(": ping\n\n"));
    } catch {
      clients.delete(c);
    }
  }
}, 25_000);

// --- http -------------------------------------------------------------------
const HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; " +
    "img-src 'self' https://web.poecdn.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "no-store",
};
const reply = (status: number, body: BodyInit | null = null, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...HEADERS, ...extra } });
const json = (data: unknown, status = 200) =>
  reply(status, JSON.stringify(data), { "content-type": "application/json" });

const FILES: Record<string, [string, string]> = {
  "/": ["web/index.html", "text/html; charset=utf-8"],
  "/shop": ["web/shop.html", "text/html; charset=utf-8"],
  "/shop.js": ["web/shop.js", "text/javascript; charset=utf-8"],
  "/app.js": ["web/app.js", "text/javascript; charset=utf-8"],
  "/trade.js": ["web/trade.js", "text/javascript; charset=utf-8"],
  "/unzip.js": ["web/unzip.js", "text/javascript; charset=utf-8"],
  "/style.css": ["web/style.css", "text/css; charset=utf-8"],
  "/icon.png": ["web/art/icon.png", "image/png"],
};

// Fonts and pixel art: exactly the files present at start, nothing computed
// from the request.
for (const [dir, ext, type] of [["art", ".png", "image/png"], ["fonts", ".woff2", "font/woff2"]]) {
  for await (const f of Deno.readDir(new URL(`web/${dir}/`, root))) {
    if (f.isFile && f.name.endsWith(ext)) {
      FILES[`/${dir}/${f.name}`] = [`web/${dir}/${f.name}`, type];
    }
  }
}

async function readBody(r: Request, max = MAX_ITEM_TEXT * 2): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of r.body ?? []) {
    size += c.byteLength;
    if (size > max) return null;
    chunks.push(c);
  }
  return await new Blob(chunks as BlobPart[]).text();
}

async function handle(r: Request): Promise<Response> {
  // Refuse any other host name, which blocks DNS rebinding.
  if (r.headers.get("host") !== HOST) return reply(403, "Wrong host");
  const url = new URL(r.url);
  const path = url.pathname;
  const origin = r.headers.get("origin");
  if (origin !== null && origin !== ORIGIN) return reply(403, "Wrong origin");

  if (r.method === "GET" && path === "/login") {
    const code = url.searchParams.get("code") ?? "";
    const expiry = loginCodes.get(code);
    loginCodes.delete(code);
    if (!expiry || expiry < Date.now()) {
      return reply(403, "This link was already used. Start Exile Ledger again to get a new one.");
    }
    return reply(303, null, {
      location: "/",
      "set-cookie": `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`,
    });
  }

  // Your character sheet's numbers, from "exile-ledger totals fire=51 ...".
  if (r.method === "POST" && path === "/api/totals" && isHelper(r)) {
    let ok = false;
    try {
      ok = gear.setTotals(JSON.parse(await readBody(r) ?? ""));
    } catch { /* not JSON */ }
    if (!ok) return json({ error: "Bad request" }, 400);
    push();
    refilter();
    return json({ ok });
  }

  // Otherwise the copy helper may do two things: add an item, get a login link.
  if (r.method === "POST" && (path === "/api/item" || path === "/api/login-code")) {
    if (!isHelper(r) && !(path === "/api/item" && origin === ORIGIN && isBrowser(r))) {
      return reply(401, "Not allowed");
    }
    if (path === "/api/login-code") {
      for (const [c, t] of loginCodes) if (t < Date.now()) loginCodes.delete(c);
      const code = random();
      loginCodes.set(code, Date.now() + 60_000);
      return json({ code });
    }
    const text = await readBody(r);
    const item = text === null ? null : parseItem(text, stats, bases);
    if (!item) return json({ error: "That isn't a Path of Exile item" }, 400);
    if (item.itemClass === "Quest Items") return json({ ok: false, name: item.name });
    const id = await ledger.add(item);
    gear.refresh(item);
    push();
    const loaded = ledger.ensure(item).then((changed) => changed && push());
    if (item.rarity === "Unique") {
      // poe.ninja has one price for every roll, and it can jump: look at real listings when that could mislead.
      loaded.then(() => {
        const v = gear.judge(item, ledger.build, stageNow()), build = ledger.build;
        const forYou = !!(v?.worn || v?.is === "up" || (build && matchBuild(item, build, ledger.stage)));
        return seller.considerUnique(id, item, uniqueDoubts(item, ledger.priceOf(item)), { forYou, league: ledger.league, ...ledger.rates() });
      }).catch((e) => console.error("Price check failed:", e.message));
    } else if (seller.appraise(item)) {
      // Searched only for one you won't use, unless it looks valuable. Copy it again to check anyway.
      const v = gear.judge(item, ledger.build, stageNow()), build = ledger.build;
      const match = build ? matchBuild(item, build, ledger.stage) : null;
      const forYou = !!(v?.worn || v?.is === "up" || (match && !match.baseOnly && !v));
      seller.consider(id, item, { forYou, league: ledger.league, ...ledger.rates() })
        .catch((e) => console.error("Price check failed:", e.message));
    }
    return json({ ok: true, name: item.name });
  }

  if (!isBrowser(r)) return reply(401, "Start Exile Ledger again to open this page. It keeps running if it already is.");

  if (r.method === "GET") {
    if (path === "/api/events") {
      let self: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          self = c;
          clients.add(c);
          c.enqueue(enc.encode(`data: ${JSON.stringify(view())}\n\n`));
        },
        cancel: () => void clients.delete(self),
      });
      return reply(200, stream, { "content-type": "text/event-stream" });
    }
    if (path === "/api/shop") {
      try {
        return json(await shop.view(ledger.rates().toEx));
      } catch (e) {
        return json({ error: (e as Error).message }, 500);
      }
    }
    const f = Object.hasOwn(FILES, path) ? FILES[path] : null;
    if (!f) return reply(404, "Not found");
    // Artwork may be kept, or icons blink each time the page is redrawn.
    const keep: Record<string, string> = /^\/(art|fonts)\//.test(path) ? { "cache-control": "private, max-age=3600" } : {};
    return reply(200, await Deno.readFile(new URL(f[0], root)), { "content-type": f[1], ...keep });
  }

  if (r.method === "POST" && path === "/api/build") {
    if (origin !== ORIGIN) return reply(403, "Wrong origin");
    const text = await readBody(r, MAX_BUILD_BYTES * 2);
    if (text === null) return json({ error: "That build is too large" }, 413);
    try {
      ledger.setBuild(readBuild(JSON.parse(text), items, equipment, stats));
    } catch (e) {
      const known = !(e instanceof SyntaxError) && !(e instanceof TypeError);
      return json({ error: known ? (e as Error).message : "Couldn't read that build" }, 400);
    }
    push();
    refilter();
    return json({ ok: true });
  }

  if (r.method === "POST" && path === "/api/shop") {
    if (origin !== ORIGIN) return reply(403, "Wrong origin");
    try {
      const c = JSON.parse(await readBody(r) ?? "");
      const id = String(c?.id);
      const ok = c?.do === "check" ? await shop.check(id, ledger.league) : c?.do === "done" ? await shop.setDone(id, c.value === true) : false;
      return ok ? json(await shop.view(ledger.rates().toEx)) : json({ error: "Bad request" }, 400);
    } catch {
      return json({ error: "Bad request" }, 400);
    }
  }

  if (r.method === "POST" && path === "/api/change") {
    if (origin !== ORIGIN) return reply(403, "Wrong origin");
    const text = await readBody(r);
    // deno-lint-ignore no-explicit-any
    let c: any;
    try {
      c = JSON.parse(text ?? "");
    } catch {
      return json({ error: "Bad request" }, 400);
    }
    let ok = true;
    if (c?.do === "qty") ok = ledger.setQty(String(c.id), c.qty);
    else if (c?.do === "remove") ledger.remove(String(c.id));
    else if (c?.do === "clear") ledger.clear();
    else if (c?.do === "highlight") ok = ledger.setHighlight(c.value);
    else if (c?.do === "no-build") ledger.setBuild(null);
    else if (c?.do === "stage") ok = ledger.setStage(c.value);
    else if (c?.do === "currency") ok = ledger.setCurrency(String(c.value));
    else if (c?.do === "wear") {
      const item = ledger.item(String(c.id));
      ok = !!item && gear.wear(item, String(c.slot), ledger.build, stageNow());
    } else if (c?.do === "undo") ok = gear.undo();
    else if (c?.do === "bare") ok = gear.bare();
    else if (c?.do === "totals") ok = gear.setTotals(c.value);
    else if (c?.do === "gem") gear.setGem(String(c.name).slice(0, 80), c.have === true);
    else if (c?.do === "filter") {
      ok = await filter.setOn(c.value);
      // Unique prices are only needed for every kind of item once there's a filter.
      if (ok && filter.on) ledger.ensureUniques().then(refilter);
    } else if (c?.do === "sell") ok = await filter.setSell(c.value);
    else if (c?.do === "reloaded") await filter.reloaded();
    else if (c?.do === "league") {
      ok = ledger.setLeague(String(c.value));
      if (ok) ensureAll();
    } else ok = false;
    if (ok) push();
    if (ok && ["wear", "bare", "undo", "totals", "filter", "sell", "stage", "no-build", "league"].includes(c.do)) refilter();
    return ok ? json({ ok }) : json({ error: "Bad request" }, 400);
  }
  return reply(404, "Not found");
}

try {
  Deno.serve({
    hostname: "127.0.0.1",
    port,
    onListen: () => console.log(`Exile Ledger is running on ${ORIGIN}`),
    onError: (e) => {
      console.error(e);
      return reply(500, "Something went wrong");
    },
  }, handle);
} catch (e) {
  if (!(e instanceof Deno.errors.AddrInUse)) throw e;
  console.error(
    `Port ${port} is in use by another program.`,
  );
  Deno.exit(1);
}
