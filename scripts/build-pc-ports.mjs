#!/usr/bin/env node
/**
 * Build the "PC 移植 iOS" catalogue snapshot (data/pc-ports.json).
 *
 * Sources (all public, no API key):
 *   - Steam store search page   https://store.steampowered.com/search/?term=…  → appid, review summary (label/percent/count), release date, platforms, price
 *   - Steam appdetails API      https://store.steampowered.com/api/appdetails   → developer, publisher, genres, header image
 *   - Apple iTunes Search API   https://itunes.apple.com/search                  → the iOS App Store build (trackId, seller, rating…)
 *   - Apple iTunes Lookup API   https://itunes.apple.com/lookup?id=…&country=cn → 国区名称 / 上架日期 / 价格
 *
 * Every candidate is matched twice (Steam title ↔ App Store title) and the
 * chosen pair is printed to /tmp/pcports-report.txt for manual review.
 *
 * Usage: node scripts/build-pc-ports.mjs [--only=dead,hades]
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "data", "pc-ports.json");
const CACHE_FILE = "/tmp/pcports-cache.json";
const REPORT_FILE = "/tmp/pcports-report.txt";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const CHEAP_UA = "FGameCatalogue/1.0 (https://github.com/JOLE-WU/FGame)";

const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const ONLY = onlyArg ? onlyArg.slice(7).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : null;

/** q = Steam search term; steamName = expected Steam title; appTerm/appName = App Store side. */
// Curated catalogue: Steam AppID ↔ iOS App Store trackId pairs, verified by hand
// (duplicates / wrong games / delisted ports removed). Regenerate with the same
// two public APIs; q is used for --only= filtering.
const CANDIDATES = [
  { q: "Terraria", steamName: "Terraria", forceSteamId: 105600, forceTrackId: 640364616 },
  { q: "Stardew Valley", steamName: "Stardew Valley", forceSteamId: 413150, forceTrackId: 1406710800 },
  { q: "Among Us", steamName: "Among Us", forceSteamId: 945360, forceTrackId: 1351168404 },
  { q: "ARK: Survival Evolved", steamName: "ARK: Survival Evolved", forceSteamId: 346110, forceTrackId: 6639622324 },
  { q: "Bloons TD 6", steamName: "Bloons TD 6", forceSteamId: 960090, forceTrackId: 1118115766 },
  { q: "Subnautica", steamName: "Subnautica", forceSteamId: 264710, forceTrackId: 6478639011 },
  { q: "No Man's Sky", steamName: "No Man's Sky", forceSteamId: 275850, forceTrackId: 1615755735 },
  { q: "The Binding of Isaac: Rebirth", steamName: "The Binding of Isaac: Rebirth", forceSteamId: 250900, forceTrackId: 1069549814 },
  { q: "Vampire Survivors", steamName: "Vampire Survivors", forceSteamId: 1794680, forceTrackId: 6444525702 },
  { q: "Sid Meier’s Civilization® VI", steamName: "Sid Meier’s Civilization® VI", forceSteamId: 289070, forceTrackId: 1235863443 },
  { q: "Balatro", steamName: "Balatro", forceSteamId: 2379780, forceTrackId: 6502453075 },
  { q: "Divinity: Original Sin 2 - Definitive Edition", steamName: "Divinity: Original Sin 2 - Definitive Edition", forceSteamId: 435150, forceTrackId: 1458655678 },
  { q: "Slay the Spire", steamName: "Slay the Spire", forceSteamId: 646570, forceTrackId: 1491530147 },
  { q: "Resident Evil 4", steamName: "Resident Evil 4", forceSteamId: 2050650, forceTrackId: 6462360082 },
  { q: "Resident Evil Village", steamName: "Resident Evil Village", forceSteamId: 1196590, forceTrackId: 6450980545 },
  { q: "XCOM® 2", steamName: "XCOM® 2", forceSteamId: 268500, forceTrackId: 1288508230 },
  { q: "Dead Cells", steamName: "Dead Cells", forceSteamId: 588650, forceTrackId: 1389752090 },
  { q: "Plants vs. Zombies GOTY Edition", steamName: "Plants vs. Zombies GOTY Edition", forceSteamId: 3590, forceTrackId: 893677096 },
  { q: "Getting Over It with Bennett Foddy", steamName: "Getting Over It with Bennett Foddy", forceSteamId: 240720, forceTrackId: 1319618742 },
  { q: "Brotato", steamName: "Brotato", forceSteamId: 1942280, forceTrackId: 6445884925 },
  { q: "Don't Starve", steamName: "Don't Starve", forceSteamId: 219740, forceTrackId: 1012298403 },
  { q: "Human Fall Flat", steamName: "Human Fall Flat", forceSteamId: 477160, forceTrackId: 1438091392 },
  { q: "GRIS", steamName: "GRIS", forceSteamId: 683320, forceTrackId: 1445379072 },
  { q: "Alien: Isolation", steamName: "Alien: Isolation", forceSteamId: 214490, forceTrackId: 1573029040 },
  { q: "The Walking Dead", steamName: "The Walking Dead", forceSteamId: 207610, forceTrackId: 524731580 },
  { q: "INSIDE", steamName: "INSIDE", forceSteamId: 304430, forceTrackId: 1201642309 },
  { q: "This War of Mine", steamName: "This War of Mine", forceSteamId: 282070, forceTrackId: 982175678 },
  { q: "STAR WARS™ Knights of the Old Republic™", steamName: "STAR WARS™ Knights of the Old Republic™", forceSteamId: 32370, forceTrackId: 611436052 },
  { q: "DEATH STRANDING DIRECTOR'S CUT", steamName: "DEATH STRANDING DIRECTOR'S CUT", forceSteamId: 1850570, forceTrackId: 6449748961 },
  { q: "To the Moon", steamName: "To the Moon", forceSteamId: 206440, forceTrackId: 1159700098 },
  { q: "Little Nightmares", steamName: "Little Nightmares", forceSteamId: 424840, forceTrackId: 1620883955 },
  { q: "STAR WARS™ Knights of the Old Republic™ II - The Sith Lords™", steamName: "STAR WARS™ Knights of the Old Republic™ II - The Sith Lords™", forceSteamId: 208580, forceTrackId: 963230767 },
  { q: "Bastion", steamName: "Bastion", forceSteamId: 107100, forceTrackId: 1467063160 },
  { q: "Transistor", steamName: "Transistor", forceSteamId: 237930, forceTrackId: 948857526 },
  { q: "Bully: Scholarship Edition", steamName: "Bully: Scholarship Edition", forceSteamId: 12200, forceTrackId: 1148321705 },
  { q: "LIMBO", steamName: "LIMBO", forceSteamId: 48000, forceTrackId: 656951157 },
  { q: "Life is Strange: Before the Storm", steamName: "Life is Strange: Before the Storm", forceSteamId: 554620, forceTrackId: 1293250289 },
  { q: "Journey", steamName: "Journey", forceSteamId: 638230, forceTrackId: 1445593893 },
  { q: "Baba Is You", steamName: "Baba Is You", forceSteamId: 736260, forceTrackId: 1517281887 },
  { q: "Into the Breach", steamName: "Into the Breach", forceSteamId: 590380, forceTrackId: 1616542180 },
  { q: "Crypt of the NecroDancer", steamName: "Crypt of the NecroDancer", forceSteamId: 247080, forceTrackId: 6502583855 },
  { q: "My Time at Portia", steamName: "My Time at Portia", forceSteamId: 666140, forceTrackId: 1555184523 },
  { q: "Hyper Light Drifter", steamName: "Hyper Light Drifter", forceSteamId: 257850, forceTrackId: 1453875289 },
  { q: "Phoenix Wright: Ace Attorney Trilogy", steamName: "Phoenix Wright: Ace Attorney Trilogy", forceSteamId: 787480, forceTrackId: 1621065119 },
  { q: "Baldur's Gate: Enhanced Edition", steamName: "Baldur's Gate: Enhanced Edition", forceSteamId: 228280, forceTrackId: 515114051 },
  { q: "The Witness", steamName: "The Witness", forceSteamId: 210970, forceTrackId: 1230231705 },
  { q: "Sifu", steamName: "Sifu", forceSteamId: 2138710, forceTrackId: 6762813110 },
  { q: "Titan Quest Anniversary Edition", steamName: "Titan Quest Anniversary Edition", forceSteamId: 475150, forceTrackId: 1424977227 },
  { q: "Max Payne", steamName: "Max Payne", forceSteamId: 12140, forceTrackId: 512142109 },
  { q: "The Banner Saga", steamName: "The Banner Saga", forceSteamId: 237990, forceTrackId: 911006986 },
  { q: "FINAL FANTASY IX", steamName: "FINAL FANTASY IX", forceSteamId: 377840, forceTrackId: 1041260001 },
  { q: "Mini Metro", steamName: "Mini Metro", forceSteamId: 287980, forceTrackId: 837860959 },
  { q: "Streets of Rage 4", steamName: "Streets of Rage 4", forceSteamId: 985890, forceTrackId: 1601446687 },
  { q: "CHRONO TRIGGER®", steamName: "CHRONO TRIGGER®", forceSteamId: 613830, forceTrackId: 479431697 },
  { q: "Oxenfree", steamName: "Oxenfree", forceSteamId: 388880, forceTrackId: 1613438096 },
  { q: "Baldur's Gate II: Enhanced Edition", steamName: "Baldur's Gate II: Enhanced Edition", forceSteamId: 257350, forceTrackId: 633625517 },
  { q: "Grand Theft Auto: San Andreas – The Definitive Edition", steamName: "Grand Theft Auto: San Andreas – The Definitive Edition", forceSteamId: 1547000, forceTrackId: 763692274 },
  { q: "Little Inferno", steamName: "Little Inferno", forceSteamId: 221260, forceTrackId: 590250573 },
  { q: "Life is Strange Remastered", steamName: "Life is Strange Remastered", forceSteamId: 1265920, forceTrackId: 1180101534 },
  { q: "Neverwinter Nights: Enhanced Edition", steamName: "Neverwinter Nights: Enhanced Edition", forceSteamId: 704450, forceTrackId: 1466096721 },
  { q: "Machinarium", steamName: "Machinarium", forceSteamId: 40700, forceTrackId: 459189186 },
  { q: "Assassin's Creed Mirage", steamName: "Assassin's Creed Mirage", forceSteamId: 3035570, forceTrackId: 6472704261 },
  { q: "Company of Heroes - Legacy Edition", steamName: "Company of Heroes - Legacy Edition", forceSteamId: 4560, forceTrackId: 1464645812 },
  { q: "Tropico 4", steamName: "Tropico 4", forceSteamId: 57690, forceTrackId: 1264531625 },
  { q: "FINAL FANTASY TACTICS - The Ivalice Chronicles", steamName: "FINAL FANTASY TACTICS - The Ivalice Chronicles", forceSteamId: 1004640, forceTrackId: 446760220 },
  { q: "Grand Theft Auto: Vice City – The Definitive Edition", steamName: "Grand Theft Auto: Vice City – The Definitive Edition", forceSteamId: 1546990, forceTrackId: 578448682 },
  { q: "Grand Theft Auto III – The Definitive Edition", steamName: "Grand Theft Auto III – The Definitive Edition", forceSteamId: 1546970, forceTrackId: 479662730 },
  { q: "Planescape: Torment: Enhanced Edition", steamName: "Planescape: Torment: Enhanced Edition", forceSteamId: 466300, forceTrackId: 1138916291 },
  { q: "World of Goo", steamName: "World of Goo", forceSteamId: 22000, forceTrackId: 6443476726 },
  { q: "SteamWorld Heist", steamName: "SteamWorld Heist", forceSteamId: 322190, forceTrackId: 1093396572 },
  { q: "Flower", steamName: "Flower", forceSteamId: 966330, forceTrackId: 1279174518 },
  { q: "Icewind Dale: Enhanced Edition", steamName: "Icewind Dale: Enhanced Edition", forceSteamId: 321800, forceTrackId: 909472985 },
  { q: "RollerCoaster Tycoon® Classic", steamName: "RollerCoaster Tycoon® Classic", forceSteamId: 683900, forceTrackId: 1113736426 },
  { q: "Jade Empire™: Special Edition", steamName: "Jade Empire™: Special Edition", forceSteamId: 7110, forceTrackId: 1108475553 },
  { q: "RollerCoaster Tycoon® 3: Complete Edition", steamName: "RollerCoaster Tycoon® 3: Complete Edition", forceSteamId: 1368820, forceTrackId: 1008692660 },
  { q: "Exit the Gungeon", steamName: "Exit the Gungeon", forceSteamId: 1209490, forceTrackId: 6504852864 },
  { q: "FINAL FANTASY VII", steamName: "FINAL FANTASY VII", forceSteamId: 39140, forceTrackId: 1021566244 },
  { q: "暖雪 Warm Snow", steamName: "暖雪 Warm Snow", forceSteamId: 1296830, forceTrackId: 6447508479 },
  { q: "GRID Autosport", steamName: "GRID Autosport", forceSteamId: 255220, forceTrackId: 1179421849 },
  { q: "Rome: Total War™ - Collection", steamName: "Rome: Total War™ - Collection", forceSteamId: 4760, forceTrackId: 1106831630 },
  { q: "Brawlhalla", steamName: "Brawlhalla", forceSteamId: 291550, forceTrackId: 1491520571 },
  { q: "Warframe", steamName: "Warframe", forceSteamId: 230410, forceTrackId: 1520001008 },
  { q: "Moonlighter", steamName: "Moonlighter", forceSteamId: 606150, forceTrackId: 1612148433 },
];

const GENRE_ZH = {
  Action: "动作", Adventure: "冒险", "Role-Playing": "角色扮演", RPG: "角色扮演",
  Strategy: "策略", Simulation: "模拟", Indie: "独立", Casual: "休闲",
  Racing: "竞速", Sports: "体育", "Massively Multiplayer": "大型多人在线",
  "Early Access": "抢先体验", "Free to Play": "免费", Utilities: "工具",
  Education: "教育", Software: "软件", "Game Development": "游戏开发",
  "Animation & Modeling": "动画与建模", "Design & Illustration": "设计与插画",
  "Video Production": "视频制作", "Web Publishing": "网络出版", Accounting: "会计",
  "Audio Production": "音频制作", "Photo Editing": "照片编辑",
};
const REVIEW_ZH = {
  "Overwhelmingly Positive": "好评如潮",
  "Very Positive": "特别好评",
  "Positive": "好评",
  "Mostly Positive": "多半好评",
  Mixed: "褒贬不一",
  "Mostly Negative": "多半差评",
  Negative: "差评",
  "Very Negative": "特别差评",
  "Overwhelmingly Negative": "差评如潮",
  "No user reviews": "暂无评测",
};

const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) : {};
const saveCache = () => fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function norm(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\b(the|a|an|of|and|edition|enhanced|definitive|remastered|collection|director s cut|goty)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function decodeEntities(s) {
  return String(s ?? "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

async function fetchText(url, { timeout = 30000, retries = 3, headers = {} } = {}) {
  if (cache[url]) return cache[url];
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", ...headers },
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      cache[url] = text;
      saveCache();
      return text;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(4000 + attempt * 4000);
    }
  }
  throw lastErr ?? new Error("fetch failed");
}

async function steamSearch(term) {
  // CheapShark 的按名搜索：返回 external（游戏名）+ steamAppID，不经过 Steam 搜索页（易被限流）。
  const url = `https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(term)}&limit=25`;
  const data = JSON.parse(await fetchText(url, { timeout: 20000, headers: { "User-Agent": CHEAP_UA } }));
  const rows = [];
  for (const r of Array.isArray(data) ? data : []) {
    const appid = Number(r?.steamAppID);
    const title = String(r?.external ?? "").trim();
    if (Number.isFinite(appid) && appid > 0 && title) rows.push({ appid, title });
  }
  return rows;
}

/** CheapShark 的 Steam 交易接口顺带给出 Steam 评价：文字档位 / 好评率 / 评测数（与商店页英文口径一致）。 */
async function steamReview(appid) {
  const url = `https://www.cheapshark.com/api/1.0/deals?steamAppID=${appid}&storeID=1`;
  try {
    const data = JSON.parse(await fetchText(url, { timeout: 20000, headers: { "User-Agent": CHEAP_UA } }));
    const d = Array.isArray(data) ? data[0] : null;
    if (!d || !d.steamRatingText || d.steamRatingText === "No user reviews") return null;
    const pct = Number(String(d.steamRatingPercent ?? "").replace(/[^\d.]/g, ""));
    const count = Number(String(d.steamRatingCount ?? "").replace(/[^\d]/g, ""));
    return {
      desc: String(d.steamRatingText).trim(),
      pct: Number.isFinite(pct) ? Math.round(pct) : null,
      count: Number.isFinite(count) ? count : null,
    };
  } catch {
    return null;
  }
}

async function steamApp(appid) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${appid}&cc=us&l=english`;
  const data = JSON.parse(await fetchText(url, { timeout: 25000 }));
  const entry = data?.[String(appid)];
  if (!entry?.success) return null;
  return entry.data;
}

async function itunesSearch(term, country = "us", limit = 12) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&country=${country}&entity=software&limit=${limit}`;
  const data = JSON.parse(await fetchText(url, { timeout: 20000 }));
  return Array.isArray(data.results) ? data.results : [];
}
async function itunesLookup(id, country) {
  const url = `https://itunes.apple.com/lookup?id=${id}&country=${country}`;
  const data = JSON.parse(await fetchText(url, { timeout: 20000 }));
  return Array.isArray(data.results) ? data.results[0] ?? null : null;
}

function dateIso(s) {
  if (!s) return null;
  const t = Date.parse(s.length <= 12 ? `${s} UTC` : s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

function pickSteam(rows, cand) {
  const want = norm(cand.steamName ?? cand.q);
  const scored = rows.map((r) => {
    const n = norm(r.title);
    let score = 0;
    if (n === want) score += 100;
    else if (n.startsWith(want) && n.length <= want.length + 12) score += 60;
    else if (want.startsWith(n) && want.length <= n.length + 12) score += 40;
    else {
      const wt = new Set(want.split(" "));
      const hit = n.split(" ").filter((t) => wt.has(t)).length;
      score += Math.round((hit / Math.max(1, wt.size)) * 25);
    }
    if (r.review?.desc === "Overwhelmingly Negative" || r.review?.desc === "Very Negative") score -= 5;
    return { r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function pickApp(rows, cand, steam) {
  const wantNorm = norm(cand.appName ?? cand.q);
  const wantTokens = new Set(norm(cand.appName ?? cand.q).split(" ").filter((t) => t.length >= 2));
  const sellerNorms = [steam?.developers?.[0], steam?.publishers?.[0], steam?.name]
    .filter(Boolean)
    .map(norm);
  const scored = rows.map((r) => {
    const name = String(r.trackName ?? "");
    const n = norm(name.replace(/^playdead's\s+/i, ""));
    let score = 0;
    if (n === wantNorm) score += 100;
    else if (n.startsWith(wantNorm + " ") || n.includes(" " + wantNorm + " ") || n.endsWith(" " + wantNorm)) score += 60;
    else if (wantNorm && wantNorm.includes(n) && n.length >= 4) score += 45;
    else {
      const hit = n.split(" ").filter((t) => wantTokens.has(t)).length;
      if (hit) score += Math.round((hit / Math.max(1, wantTokens.size)) * 30);
    }
    const seller = norm(r.sellerName);
    if (seller && sellerNorms.some((s) => s && (s.includes(seller) || seller.includes(s)) && seller.length >= 4)) score += 60;
    else {
      // token-level publisher/developer overlap ("Playdigious" vs "Playdigious SAS")
      const st = new Set(sellerNorms.flatMap((s) => s.split(" ")));
      const hits = seller.split(" ").filter((t) => t.length >= 4 && st.has(t)).length;
      if (hits) score += 25;
    }
    if (/soundtrack|wallpaper|guide|wiki|companion|assistant/i.test(name)) score -= 200;
    if (name.trim().endsWith("+")) score -= 35; // Apple Arcade variant, prefer the normal release
    if (/netflix/i.test(name)) score -= 25;
    score += Number(r.price) > 0 ? 8 : 0;
    score += Math.min(8, Math.log10(Number(r.userRatingCount) || 1));
    return { r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/** 同名的 App Store 版本可能有多个（普通版 / Apple Arcade / Netflix），保留全部交给人工核对 */
async function processCandidate(cand) {
  const out = { cand, steam: null, app: null, cn: null, notes: [] };
  // 1. Steam：CheapShark 按名搜索 → appid；Steam appdetails 取开发商/类型；CheapShark 取评价
  let appid = cand.forceSteamId ?? null;
  if (!appid) {
    const rows = await steamSearch(cand.q);
    const ranked = pickSteam(rows, cand);
    const picked = ranked[0]?.r;
    out.steamCandidates = ranked.slice(0, 4).map((x) => ({ appid: x.r.appid, title: x.r.title, score: x.score }));
    if (!picked || ranked[0].score < 35) {
      out.notes.push(`steam-unmatched (top: ${ranked.slice(0, 3).map((x) => `${x.r.title}(${x.r.appid},${x.score})`).join(", ")})`);
      return out;
    }
    appid = picked.appid;
  }
  const detail = await steamApp(appid);
  if (!detail || detail.type !== "game") {
    out.notes.push(`steam-appdetails-failed ${appid}`);
    return out;
  }
  const review = await steamReview(appid);
  out.steam = {
    appid,
    name: detail.name,
    developers: detail.developers ?? [],
    publishers: detail.publishers ?? [],
    genres: (detail.genres ?? []).map((g) => g.description),
    releaseDate: dateIso(detail.release_date?.date ?? null),
    comingSoon: !!detail.release_date?.coming_soon,
    headerUrl: detail.header_image ?? null,
    review,
    priceUs: detail.price_overview?.final_formatted ?? null,
    isFree: !!detail.is_free,
    platforms: (detail.platforms ?? {}),
    recommendations: detail.recommendations?.total ?? null,
    shortDescription: detail.short_description ?? null,
  };
  // 2. App Store
  if (cand.forceTrackId) {
    out.app = await itunesLookup(cand.forceTrackId, "us");
  } else {
    const apps = await itunesSearch(cand.appTerm ?? cand.q);
    await sleep(400);
    const appRanked = pickApp(apps, cand, detail);
    out.appCandidates = appRanked.slice(0, 6).map((x) => ({
      trackId: x.r.trackId, name: x.r.trackName, seller: x.r.sellerName, price: x.r.formattedPrice, score: x.score,
    }));
    const top = appRanked[0];
    if (!top || top.score < 50) {
      out.notes.push(`app-unmatched (top: ${out.appCandidates.slice(0, 3).map((x) => `${x.name}(${x.score})`).join(", ")})`);
      return out;
    }
    out.app = top.r;
  }
  if (!out.app) {
    out.notes.push("app-lookup-empty");
    return out;
  }
  out.cn = await itunesLookup(out.app.trackId, "cn");
  await sleep(300);
  return out;
}

async function main() {
  const list = ONLY
    ? CANDIDATES.filter((c) => ONLY.some((o) => norm(c.q).includes(o) || (c.appName ?? "").toLowerCase().includes(o)))
    : CANDIDATES;
  console.log(`candidates: ${list.length}${ONLY ? " (only mode, no write)" : ""}`);
  const report = [];
  const results = [];
  const CONCURRENCY = 2;
  let idx = 0;
  async function worker() {
    while (idx < list.length) {
      const i = idx++;
      const cand = list[i];
      try {
        const r = await processCandidate(cand);
        results[i] = r;
        const ok = r.steam && r.app;
        console.log(`[${i + 1}/${list.length}] ${ok ? "OK " : "!! "}${cand.q} → steam:${r.steam?.name ?? "-"}(${r.steam?.appid ?? "-"}) app:${r.app?.trackName ?? "-"}(${r.app?.trackId ?? "-"})${r.notes.length ? " | " + r.notes.join("; ") : ""}`);
      } catch (e) {
        results[i] = { cand, steam: null, app: null, notes: [`error: ${e?.message ?? e}`] };
        console.log(`[${i + 1}/${list.length}] ERR ${cand.q}: ${e?.message ?? e}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));

  // report
  for (const r of results) {
    report.push(`\n=== ${r.cand.q} ===`);
    if (r.steam) {
      report.push(`steam: ${r.steam.name} [${r.steam.appid}] dev=${r.steam.developers.join("/")} pub=${r.steam.publishers.join("/")} genres=${r.steam.genres.join(",")} release=${r.steam.releaseDate} price=${r.steam.priceUs} review=${JSON.stringify(r.steam.review)}`);
      report.push(`  steam candidates: ${(r.steamCandidates ?? []).map((x) => `${x.title}(${x.appid},${x.score})`).join(" | ")}`);
    }
    if (r.appCandidates) {
      report.push(`  app candidates:\n` + r.appCandidates.map((x) => `    - ${x.name} [${x.trackId}] ${x.seller} ${x.price} (${x.score})`).join("\n"));
    }
    report.push(`picked app: ${r.app?.trackName ?? "-"} [${r.app?.trackId ?? "-"}] seller=${r.app?.sellerName ?? "-"} price=${r.app?.formattedPrice ?? "-"} | cn: ${r.cn?.trackName ?? "-"} ${r.cn?.formattedPrice ?? "-"}`);
    if (r.notes.length) report.push(`notes: ${r.notes.join("; ")}`);
  }
  fs.writeFileSync(REPORT_FILE, report.join("\n"));
  console.log(`report → ${REPORT_FILE}`);

  if (ONLY) return;

  const games = [];
  for (const r of results) {
    if (!r?.steam || !r?.app) continue;
    const s = r.steam;
    const a = r.app;
    const cn = r.cn;
    const genres = (s.genres ?? []).map((g) => GENRE_ZH[g]).filter(Boolean);
    const primary = genres.find((g) => !["独立", "抢先体验", "免费"].includes(g)) ?? genres[0] ?? null;
    const platforms = ["Steam"];
    const blob = `${s.developers.join(" ")} ${s.publishers.join(" ")}`.toLowerCase();
    if (blob.includes("ubisoft")) platforms.push("育碧");
    if (blob.includes("electronic arts")) platforms.push("EA");
    for (const p of r.cand.extraPlatforms ?? []) if (!platforms.includes(p)) platforms.push(p);
    const icon = String(a.artworkUrl100 ?? a.artworkUrl60 ?? "").replace(/\/\d+x\d+bb\.(jpg|png)$/i, "/200x200bb.$1");
    const apps = [a];
    const review = s.review;
    games.push({
      trackId: a.trackId,
      name: cn?.trackName || a.trackName,
      nameUs: a.trackName,
      iconUrl: icon || null,
      steamAppId: s.appid,
      steamName: s.name,
      developer: s.developers[0] ?? null,
      publisher: s.publishers[0] ?? null,
      genres,
      genre: primary,
      platforms,
      steamReviewLabel: review ? REVIEW_ZH[review.desc] ?? review.desc : null,
      steamReviewDesc: review?.desc ?? null,
      steamPositivePct: review?.pct ?? null,
      steamReviewCount: review?.count ?? null,
      steamPriceUs: s.priceUs,
      steamReleaseDate: s.releaseDate,
      iosReleaseDate: String(cn?.releaseDate ?? a.releaseDate ?? "").slice(0, 10) || null,
      alternatives: apps.filter((x) => x.trackId !== a.trackId).map((x) => x.trackId),
      netflix: /netflix/i.test(String(a.sellerName ?? "")),
    });
  }
  games.sort((x, y) => (y.steamReviewCount ?? 0) - (x.steamReviewCount ?? 0));
  const snapshot = {
    at: Date.now(),
    generatedAt: new Date().toISOString(),
    source: "Steam 商店搜索/详情 + Apple iTunes Search/Lookup",
    games,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(snapshot, null, 2));
  console.log(`wrote ${games.length} games → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
