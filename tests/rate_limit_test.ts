import { rateLimitWait } from "../src/util.ts";

const headers = (h: Record<string, string>) => new Headers(h);

Deno.test("rateLimitWait: no rate-limit headers, no wait", () => {
  if (rateLimitWait(headers({})) !== 0) throw new Error("expected 0");
});

Deno.test("rateLimitWait: room left in every window, no wait", () => {
  const h = headers({
    "X-Rate-Limit-Rules": "Ip",
    "X-Rate-Limit-Ip": "45:60:120,240:240:900",
    "X-Rate-Limit-Ip-State": "3:60:0,10:240:0",
  });
  if (rateLimitWait(h) !== 0) throw new Error("expected 0");
});

Deno.test("rateLimitWait: a full window waits out its period", () => {
  const h = headers({
    "X-Rate-Limit-Rules": "Ip",
    "X-Rate-Limit-Ip": "45:60:120,240:240:900",
    "X-Rate-Limit-Ip-State": "45:60:0,50:240:0",
  });
  const got = rateLimitWait(h);
  if (got !== 60) throw new Error(`expected 60, got ${got}`);
});

Deno.test("rateLimitWait: an active restriction waits it out, across rules", () => {
  const h = headers({
    "X-Rate-Limit-Rules": "Ip, Account",
    "X-Rate-Limit-Ip": "45:60:120",
    "X-Rate-Limit-Ip-State": "1:60:0",
    "X-Rate-Limit-Account": "10:10:300",
    "X-Rate-Limit-Account-State": "11:10:287",
  });
  const got = rateLimitWait(h);
  if (got !== 287) throw new Error(`expected 287, got ${got}`);
});
