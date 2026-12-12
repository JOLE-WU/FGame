/**
 * Pre-fill the cover proxy cache.
 *
 * The phone pulls art from /img (this server), which fetches from the store
 * CDN once and keeps a downscaled WebP on disk. Doing that lazily means the
 * first visit still waits on the origin (Steam's edge takes ~2-3s per image);
 * warming every stored cover up front turns that into a disk read.
 *
 *   node scripts/warm-covers.mjs [base] [width]
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const base = process.argv[2] ?? "http://127.0.0.1:3000";
const width = Number(process.argv[3] ?? 480);
const scope = process.argv[4] ?? "all";
const db = new Database(new URL("../fgame.db", import.meta.url).pathname, {
  readonly: true,
});

const queries = {
  library:
    "select distinct image_url as u from library_items where image_url is not null and image_url <> ''",
  deals: "select distinct image_url as u from deals where image_url is not null and image_url <> ''",
  all: `select distinct u from (
          select image_url as u from library_items where image_url is not null and image_url <> ''
          union all
          select image_url as u from deals where image_url is not null and image_url <> ''
        )`,
};

const urls = db
  .prepare(queries[scope] ?? queries.all)
  .all()
  .map((r) => r.u)
  .filter((u) => /^https:\/\//i.test(u));

console.log(`warming ${urls.length} covers at w=${width} via ${base}`);

const CONCURRENCY = 8;
let done = 0;
let failed = 0;
const failures = [];

async function one(url) {
  const target = `${base}/img?u=${encodeURIComponent(url)}&w=${width}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(target, { signal: AbortSignal.timeout(60_000) });
      if (res.ok) {
        await res.arrayBuffer();
        done++;
        return;
      }
      if (attempt === 2) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 2) {
        failed++;
        failures.push(`${url} :: ${err.message}`);
        return;
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
}

const queue = [...urls];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const url = queue.shift();
      await one(url);
      if ((done + failed) % 50 === 0) {
        console.log(`  ${done + failed}/${urls.length}  ok=${done} fail=${failed}`);
      }
    }
  }),
);

console.log(`done. ok=${done} failed=${failed}`);
if (failures.length) {
  console.log("--- failures ---");
  for (const f of failures.slice(0, 20)) console.log(f);
}
