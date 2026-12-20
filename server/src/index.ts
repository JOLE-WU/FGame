/**
 * FGame standalone server — replaces the closed WorkBuddy Space runtime.
 * Pure Node (no Bun, no Xcode): better-sqlite3 + node:http.
 *
 *   POST /actions        { action, args }  -> { ok, data } | { ok:false, error }
 *   GET  /blobs/<key>    stored avatar / image bytes
 *   GET  /health         liveness
 *   GET  /*              static web build (when FGAME_WEB_DIR is set)
 *
 * CORS is fully open on purpose: the iOS WKWebView origin
 * (capacitor://localhost) must be able to call the deployed API.
 */
import http from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, normalize, resolve } from "node:path";
import { Actions, warmAppRankings } from "./actions";
import { db, runMigrations } from "./db";
import type { Ctx } from "./sdk-shim";

// 3000 is what the WorkBuddy publish proxy probes; anything else makes the
// public URL answer 504 and the app hangs on its loading screen.
const PORT = Number(process.env.PORT ?? 3000);
const WEB_DIR = process.env.FGAME_WEB_DIR ? resolve(process.env.FGAME_WEB_DIR) : null;
const BLOBS_DIR = resolve(process.env.FGAME_BLOBS_DIR ?? "./blobs");
const DRIZZLE_DIR = resolve(process.env.FGAME_DRIZZLE_DIR ?? "./drizzle");
const SELF_ORIGIN = process.env.FGAME_PUBLIC_ORIGIN ?? `http://localhost:${PORT}`;
// Published links are protected by a `sharecode` credential. A browser gets
// an HttpOnly cookie from the page, but the iOS WKWebView loads <img> across
// origins without that cookie, so blob/avatar URLs must carry it too.
// The credential is read per request (see scopeFromRequest): the app runs
// behind a reverse proxy, so whatever the caller sent is the reliable source —
// the process env alone cannot know the public hostname or the caller's code.

/**
 * Per-request facts needed to build asset URLs that the *caller* can reach.
 * The same server is hit on localhost during development, on the public
 * gateway by the iOS shell and on the published page domain by browsers, so
 * a single startup-time origin is always wrong for somebody.
 */
type RequestScope = { origin: string; sharecode: string | null };
const requestScope = new AsyncLocalStorage<RequestScope>();

/** Asset-URL context for one request; "" origin means "resolve against the caller". */
function scopeFromRequest(req: http.IncomingMessage): RequestScope {
  const code = new URL(req.url ?? "/", "http://localhost").searchParams.get("sharecode");
  const sharecode = code || process.env.FGAME_SHARECODE || null;
  const fixed = process.env.FGAME_PUBLIC_ORIGIN?.trim();
  // Deliberately relative by default. The gateway rewrites Host to an internal
  // sandbox address that no device can reach, so any origin guessed here is
  // worse than none: the caller resolves "/blobs/…" itself — a browser against
  // the page origin, the native shell against its configured API base.
  return { origin: fixed ? fixed.replace(/\/+$/, "") : "", sharecode };
}

mkdirSync(BLOBS_DIR, { recursive: true });
const applied = runMigrations(DRIZZLE_DIR);
if (applied.length) console.log(`[fgame] applied ${applied.length} migration(s)`);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const cors: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });

/** Blob paths are confined to BLOBS_DIR (no traversal). */
function blobPath(key: string): string | null {
  const clean = normalize(key).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  if (clean.startsWith("..")) return null;
  const p = isAbsolute(clean) ? null : join(BLOBS_DIR, clean);
  if (!p || !p.startsWith(BLOBS_DIR)) return null;
  return p;
}

const ctx: Ctx = {
  db: () => db,
  blobs: {
    async getUrl(key) {
      const p = blobPath(key);
      if (!p) return null;
      let stamp: number;
      try {
        stamp = statSync(p).mtimeMs;
      } catch {
        return null;
      }
      const scope = requestScope.getStore();
      const origin = scope ? scope.origin : SELF_ORIGIN;
      const code = scope ? scope.sharecode : (process.env.FGAME_SHARECODE ?? null);
      const q = new URLSearchParams();
      if (code) q.set("sharecode", code);
      // The key is stable (avatars/<id>) while the bytes are replaced on every
      // upload, and both WKWebView and the gateway happily serve the previous
      // response — so the URL itself has to change.
      q.set("v", String(Math.round(stamp)));
      return `${origin}/blobs/${encodeURI(key)}?${q.toString()}`;
    },
    async put(key, bytes) {
      const p = blobPath(key);
      if (!p) throw new Error("invalid blob key");
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, bytes);
    },
    async delete(key) {
      const p = blobPath(key);
      if (p && existsSync(p)) unlinkSync(p);
    },
  },
  // Best-effort AI translation is unavailable standalone; every caller in
  // actions.ts catches the rejection and keeps the English original.
  inference: {
    async complete() {
      throw new Error("FGAME_LLM_ENDPOINT not configured");
    },
  },
  agent: {
    async spawnTask() {
      return { ok: false };
    },
  },
  invalidateQueries: () => {},
};

type ActionEntry = {
  request?: { safeParse(v: unknown): { success: boolean; data?: unknown; error?: { message: string } } };
  handler: (c: Ctx, a: any) => unknown | Promise<unknown>;
};

const registry = Actions as unknown as Record<string, ActionEntry>;

async function handleAction(body: unknown): Promise<Response> {
  if (typeof body !== "object" || body === null) return json({ ok: false, error: "invalid request" }, 400);
  const { action, args } = body as { action?: unknown; args?: unknown };
  if (typeof action !== "string" || !(action in registry)) {
    return json({ ok: false, error: `unknown action: ${String(action)}` }, 400);
  }
  const entry = registry[action]!;
  let parsed: unknown = args ?? {};
  if (entry.request) {
    const r = entry.request.safeParse(parsed);
    if (!r.success) return json({ ok: false, error: `参数错误：${r.error?.message ?? "invalid"}` }, 400);
    parsed = r.data;
  }
  try {
    const data = await entry.handler(ctx, parsed);
    return json({ ok: true, data: data ?? null });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[fgame] action ${action} failed:`, message);
    return json({ ok: false, error: message });
  }
}

function fileResponse(p: string): Response {
  const ext = extname(p);
  const buf = readFileSync(p);
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": MIME[ext] ?? "application/octet-stream", ...cors },
  });
}

/** Blob keys (avatars/<id>) have no extension, so sniff the magic bytes.
 *  Without a real image/* type the iOS WKWebView may refuse to render <img>. */
function blobMime(buf: Buffer): string {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.length > 6 && buf.subarray(0, 6).toString("ascii") === "GIF89a") return "image/gif";
  return "application/octet-stream";
}

/* ------------------------------------------------------------------ */
/* Cover proxy                                                         */
/* ------------------------------------------------------------------ */

/**
 * The phone cannot count on reaching the stores' CDNs: Steam's fastly edge
 * (shared.fastly.steamstatic.com) is routinely unreachable on mainland
 * mobile networks, and the iOS WKWebView gives no useful error — covers just
 * render as grey letter plates. This server has working egress, so it fetches
 * each cover once, downscales it to the width the layout actually uses, and
 * serves the WebP from disk for a month.
 *
 *   GET /img?u=<absolute source URL>&w=<css px width>   (w optional)
 */
const IMG_DIR = join(BLOBS_DIR, "imgcache");
/**
 * Reject anything that could reach our own network. An allow-list of store
 * hosts looked safer but broke whenever a feed introduced a new image host
 * (gamerpower, Apple's mzstatic…), so the rule is inverted: any public https
 * origin is fine, address literals and local names are not.
 */
function imgAllowed(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (!host) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":") || host.startsWith("[")) {
    return null;
  }
  if (/(?:^|\.)(?:localhost|local|internal|intranet|lan|home)$/.test(host)) return null;
  return url;
}
const IMG_MAX_BYTES = 12 * 1024 * 1024;
const IMG_TIMEOUT_MS = 30_000;
/** Same URL requested by many tiles at once must not fan out into N fetches. */
const imgInflight = new Map<string, Promise<Buffer | null>>();
/**
 * One library screen can hold hundreds of <img> tags, so the upstream fetch
 * itself needs a ceiling too: without it a cold cache opens one socket per
 * tile, the store CDN throttles us and every request dies at the timeout
 * instead of queueing. Six is enough to saturate the link without tripping
 * Steam's edge limiter.
 */
const IMG_PARALLEL = 6;
let imgActive = 0;
const imgWaiters: (() => void)[] = [];

async function withImgSlot<T>(fn: () => Promise<T | null>): Promise<T | null> {
  if (imgActive >= IMG_PARALLEL) {
    const admitted = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 20_000);
      imgWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!admitted) return null;
  }
  imgActive++;
  try {
    return await fn();
  } finally {
    imgActive--;
    imgWaiters.shift()?.();
  }
}

async function fetchAndShrink(url: URL, width: number): Promise<Buffer | null> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        // Some store CDNs 403 an empty UA; a normal one is also honest here.
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(IMG_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const type = res.headers.get("content-type") ?? "";
  if (!/^image\//i.test(type)) return null;
  let buf: Buffer;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
  if (!buf.length || buf.length > IMG_MAX_BYTES) return null;
  if (!width) return buf;
  try {
    return await sharp(buf)
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 76, effort: 4 })
      .toBuffer();
  } catch {
    // Animated GIF / SVG / anything libvips dislikes: ship the original.
    return buf;
  }
}

async function serveCover(url: URL, width: number): Promise<Response> {
  mkdirSync(IMG_DIR, { recursive: true });
  const key = createHash("sha1").update(`${width}|${url.href}`).digest("hex");
  const file = join(IMG_DIR, `${key}.bin`);
  const headers = {
    "Cache-Control": "public, max-age=2592000",
    ...cors,
  };
  if (existsSync(file)) {
    const buf = readFileSync(file);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": blobMime(buf), ...headers },
    });
  }
  let job = imgInflight.get(key);
  if (!job) {
    job = withImgSlot(() => fetchAndShrink(url, width))
      .then((buf) => {
        if (buf) {
          try {
            writeFileSync(file, buf);
          } catch {
            /* cache write is best-effort */
          }
        }
        return buf;
      })
      .finally(() => imgInflight.delete(key));
    imgInflight.set(key, job);
  }
  const buf = await job;
  if (!buf) {
    // Our egress failed (rate limit, timeout, transient 5xx). Bounce the
    // browser straight at the origin instead of showing a letter plate: on a
    // network where the CDN *is* reachable this still yields artwork, and on
    // one where it isn't the <img> simply errors as it would have anyway.
    return new Response(null, { status: 302, headers: { Location: url.href, ...cors } });
  }
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": blobMime(buf), ...headers },
  });
}

function serveStatic(pathname: string): Response {
  if (!WEB_DIR) return json({ ok: false, error: "web build not served here" }, 404);
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const p = join(WEB_DIR, rel);
  if (!p.startsWith(WEB_DIR) || !existsSync(p)) {
    const index = join(WEB_DIR, "index.html");
    return existsSync(index)
      ? fileResponse(index)
      : json({ ok: false, error: "not found" }, 404);
  }
  return fileResponse(p);
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method === "POST" && url.pathname === "/actions") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, error: "invalid JSON" }, 400);
    }
    return handleAction(body);
  }
  if (req.method === "GET" && url.pathname === "/health") {
    return json({
      ok: true,
      app: "FGame",
      actions: Object.keys(registry).length,
      autoRefresh: process.env.FGAME_AUTO_REFRESH === "1",
    });
  }
  if (req.method === "GET" && url.pathname === "/img") {
    const src = imgAllowed(url.searchParams.get("u") ?? "");
    if (!src) return json({ ok: false, error: "unsupported image source" }, 400);
    const w = Math.min(1600, Math.max(0, Number(url.searchParams.get("w") ?? 0) || 0));
    return serveCover(src, w);
  }
  if (req.method === "GET" && url.pathname.startsWith("/blobs/")) {
    const p = blobPath(decodeURIComponent(url.pathname.slice("/blobs/".length)));
    if (!p || !existsSync(p)) return json({ ok: false, error: "not found" }, 404);
    const buf = readFileSync(p);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": blobMime(buf), ...cors },
    });
  }
  if (req.method === "GET") return serveStatic(url.pathname);
  return json({ ok: false, error: "method not allowed" }, 405);
}

/* ---- node:http <-> Web Fetch adapter ---- */
async function toWebRequest(req: http.IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD" && body.length > 0;
  return new Request(`http://localhost:${PORT}${req.url ?? "/"}`, {
    method,
    headers: req.headers as HeadersInit,
    body: hasBody ? new Uint8Array(body) : undefined,
  });
}

/** Text payloads only: listDeals alone is ~530 KB of JSON, and on cellular
 *  that download dominated the iOS cold start. Images are already compressed. */
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|manifest)|image\/svg)/i;

async function writeResponse(web: Response, res: http.ServerResponse, accept: string): Promise<void> {
  const headers: Record<string, string> = {};
  web.headers.forEach((v, k) => (headers[k] = v));
  let buf = Buffer.from(await web.arrayBuffer());
  const type = headers["content-type"] ?? "";
  if (buf.length > 1024 && !headers["content-encoding"] && /\bgzip\b/.test(accept) && COMPRESSIBLE.test(type)) {
    buf = gzipSync(buf, { level: 6 });
    headers["content-encoding"] = "gzip";
    headers["vary"] = "Accept-Encoding";
    delete headers["content-length"];
  }
  res.writeHead(web.status, headers);
  res.end(buf.length ? buf : undefined);
}

const server = http.createServer((req, res) => {
  const startedAt = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - startedAt;
    // 只留慢请求和错误：正常 action 15–50ms，慢到秒级的多半是上游拖累，
    // 客户端下拉刷新（12 秒上限）失败时靠这几行日志定位。
    if (ms >= 1500 || res.statusCode >= 400) {
      console.error(`[fgame] ${req.method ?? "?"} ${(req.url ?? "").split("?")[0]} ${res.statusCode} ${ms}ms`);
    }
  });
  void (async () => {
    try {
      const scope = scopeFromRequest(req);
      const webReq = await toWebRequest(req);
      const web = await requestScope.run(scope, () => route(webReq));
      await writeResponse(web, res, String(req.headers["accept-encoding"] ?? ""));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error("[fgame] request error", message);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json", ...cors });
      }
      res.end(JSON.stringify({ ok: false, error: message }));
    }
  })();
});

// Bind 0.0.0.0 explicitly: the published app is reached through a reverse
// proxy that connects over IPv4, and some sandboxes resolve `listen(PORT)`'s
// default IPv6 wildcard in a way the proxy cannot reach.
server.listen(PORT, "0.0.0.0", () => {
  console.log(`[fgame] FGame API listening on :${PORT} (${Object.keys(registry).length} actions)`);
});

/* Optional daily refresh — the Space host used to run this as a cron job.
   Enable with FGAME_AUTO_REFRESH=1 and FGAME_REFRESH_MS (default 6h). */
if (process.env.FGAME_AUTO_REFRESH === "1") {
  const ms = Number(process.env.FGAME_REFRESH_MS ?? 6 * 60 * 60 * 1000);
  // Hard cap per run. refreshDeals upserts the main GamerPower / Epic feeds
  // early, so a run that reaches the cap has already refreshed everything a
  // user sees; the remaining best-effort enrichment is left to next cycle.
  const capMs = Number(process.env.FGAME_REFRESH_CAP_MS ?? 120_000);
  let running = false;
  const refresh = async () => {
    if (running) return; // never stack refreshes on top of each other
    const entry = registry["refreshDeals"];
    if (!entry) return;
    running = true;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let capped = false;
    try {
      await Promise.race([
        Promise.resolve()
          .then(() => entry.handler(ctx, {}))
          .then(() => console.log(`[fgame] refresh done in ${Date.now() - started}ms`))
          .catch((e) => console.error("[fgame] refresh failed", e)),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => { capped = true; resolve(); }, capMs);
        }),
      ]);
      if (capped) console.log("[fgame] refresh hit time cap; main feeds already stored");
    } finally {
      if (timer) clearTimeout(timer);
      running = false;
    }
  };
  setInterval(() => { void refresh(); }, ms);
  // Keep the 10-minute ranking cache warm independently of the (slow, capped)
  // deals refresh: the v2 software feed can take 20+s cold, past the client's
  // 20s timeout, so pre-fetch it in the background and re-warm periodically.
  setInterval(() => { void warmAppRankings(ctx); }, ms);
  // Let the HTTP server settle first; both jobs are async and never block.
  setTimeout(() => {
    void refresh();
    void warmAppRankings(ctx);
  }, 3000);
}
