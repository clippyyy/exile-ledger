// Follows the game's own log for two things: your level and the area you're
// in. The file also holds chat. Every other line is dropped as it is read.
const LEVEL = /^\S+ \S+ \d+ [0-9a-f]+ \[INFO Client \d+\] : (\S{1,40}) \([A-Za-z ]{1,30}\) is now level (\d{1,3})$/;
const AREA = /^\S+ \S+ \d+ [0-9a-f]+ \[DEBUG Client \d+\] Generating level (\d{1,3}) area "(\w{1,60})"/;
const MAX_FIRST = 8 * 1024 * 1024;

export interface Seen {
  name?: string;
  level?: number;
  act?: number | null;
  area?: number;
  /** towns sit at a level of their own, so they don't set the penalty */
  town?: boolean;
}
export function readLine(line: string): Seen | null {
  let m = line.match(LEVEL);
  if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 100 ? { name: m[1], level: Number(m[2]) } : null;
  m = line.match(AREA);
  if (!m) return null;
  // "G2_7" is act 2. Side areas and hideouts don't say which act they're in.
  const act = /^Map/.test(m[2]) ? 99 : Number(m[2].match(/^G(\d)_/)?.[1]) || null;
  return { act, area: Number(m[1]), town: /_town$/i.test(m[2]) };
}

/** Calls `on` for each event, oldest first, then keeps watching. */
export async function follow(path: string, on: (e: Seen) => void) {
  let at = -1, rest = "", id: number | null = null;
  let dec = new TextDecoder();
  const buf = new Uint8Array(256 * 1024);
  while (true) {
    try {
      const { size, ino } = await Deno.stat(path);
      if (at < 0) at = Math.max(0, size - MAX_FIRST);
      if (size < at || (id !== null && ino !== id)) [at, rest, dec] = [0, "", new TextDecoder()]; // the game started a new file
      id = ino;
      if (size > at) {
        const f = await Deno.open(path);
        try {
          await f.seek(at, Deno.SeekMode.Start);
          for (let n; (n = await f.read(buf)) !== null;) {
            at += n;
            const lines = (rest + dec.decode(buf.subarray(0, n), { stream: true })).split(/\r?\n/);
            rest = lines.pop()!.slice(-4096);
            for (const l of lines) {
              const e = readLine(l);
              if (e) on(e);
            }
          }
        } finally {
          f.close();
        }
      }
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) console.error("Can't read the game's log:", (e as Error).message);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
