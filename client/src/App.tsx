import {
Fragment,
memo,
useDeferredValue,
useEffect,
useLayoutEffect,
useMemo,
useRef,
useState,
type CSSProperties,
type FormEvent,
type ReactNode,
type RefObject,
type TouchEvent as ReactTouchEvent,
} from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, SafeAreaBottomScrim, oauthPublicBase, oauthSharecode, clearPersistedQueryCache, resolveMediaUrl, coverUrl } from "./sdk-shim";
import { api, type ApiResponse } from "./api";
import { isNativePlatform, openPlatformLoginNative, onPlatformAuthCode } from "./auth-bridge";
import { isNativeClaimAvailable, openEpicClaimNative, onClaimResult, type ClaimOffer } from "./claim-bridge";

// Injected by vite.config.ts from FGAME_VERSION / FGAME_BUILD (CI) or
// package.json (local). Shown at the bottom of the "我的" page so any
// sideloaded .ipa can always be identified by version.
declare const __FGAME_VERSION__: string;
declare const __FGAME_BUILD__: string;

type Deal = ApiResponse<typeof api, "listDeals">["deals"][number];
type AppPrice = ApiResponse<typeof api, "listAppPrices">["apps"][number];
type StoreApp = ApiResponse<typeof api, "searchAppStore">["apps"][number];
type RankingApp = ApiResponse<typeof api, "appStoreRanking">["apps"][number];
type ArcadeGame = ApiResponse<typeof api, "appleArcadeGames">["games"][number];
type PcPort = ApiResponse<typeof api, "pcPortGames">["games"][number];
type PcPortMeta = { cc: string; regionLabel: string };
type AppStoreDetailData = ApiResponse<typeof api, "appStoreDetail">;
type TranslateTextData = ApiResponse<typeof api, "translateText">;
type AccountData = ApiResponse<typeof api, "getAccounts">;
type PlatformStatus = AccountData["platforms"][number];
type LibraryGroup = ApiResponse<typeof api, "listLibrary">["groups"][number];
type LibraryEntry = LibraryGroup["entries"][number];
type BatchVerifyData = ApiResponse<typeof api, "verifyBatchClaim">;
type BatchVerifyResult = BatchVerifyData["results"][number];

type MainTab = "today" | "apps" | "games" | "cloud" | "mine";

// iOS 限免按 App Store 区服推荐。region code 与服务端 deals.regions 一致。
// "all" 只用于 UI 的默认「全部区服」，不是落库值。
const IOS_REGION_TABS: { code: string; cc: string; label: string }[] = [
  { code: "all", cc: "cn", label: "全部区服" },
  { code: "cn", cc: "cn", label: "国区" },
  { code: "us", cc: "us", label: "美区" },
  { code: "jp", cc: "jp", label: "日区" },
  { code: "in", cc: "in", label: "印度区" },
  { code: "hk", cc: "hk", label: "港区" },
];
const IOS_REGION_LABEL: Record<string, string> = {
  cn: "国区", us: "美区", jp: "日区", in: "印度区", hk: "港区",
};
type InnerTab = "today" | "all" | "claimed";
type PlatformKey = "epic" | "steam" | "gog";

const CATEGORIES = [
  { key: "all", label: "全部" },
  { key: "game", label: "游戏" },
  { key: "ios", label: "iOS 应用" },
  { key: "dlc", label: "DLC / 道具" },
  { key: "cloud", label: "云服务" },
  { key: "ai", label: "AI 额度" },
  { key: "other", label: "其他" },
] as const;

const GAME_PLATFORMS = [
  { key: "all", label: "全部" },
  { key: "epic", label: "Epic" },
  { key: "steam", label: "Steam" },
  { key: "gog", label: "GOG" },
  { key: "prime", label: "Prime 会员" },
  { key: "other", label: "其他" },
] as const;

const PLATFORM_NAMES: Record<PlatformKey, string> = { epic: "Epic", steam: "Steam", gog: "GOG" };

/* 品牌皮肤：深浅三段底色 + 一束主光（含更亮的光核）+ 一束补光。
   平台账号卡与游戏库分组头共用这份配色，两处的视觉语言才对得上。 */
type BrandSkin = {
  /** 底色三段：亮 → 中 → 暗，撑出体积 */
  tint: [string, string, string];
  /** 主光 */
  bloom: string;
  /** 主光核心：让"发光"有焦点，而不是糊成一团雾 */
  core: string;
  /** 对面的补光，拉开冷暖 */
  bloom2: string;
  /** 顶部 1px 品牌描边 */
  line: string;
  /** 图标底座的品牌辉光 */
  halo: string;
  /** 投影色 */
  shadow: string;
};
const BRAND_SKIN: Record<PlatformKey, BrandSkin> = {
  epic: {
    tint: ["#2b2c3a", "#191a24", "#0a0b11"],
    bloom: "rgba(122,134,236,.40)",
    core: "rgba(172,182,255,.26)",
    bloom2: "rgba(140,150,255,.22)",
    line: "rgba(180,190,255,.55)",
    halo: "rgba(150,160,255,.45)",
    shadow: "rgba(105,115,185,.45)",
  },
  steam: {
    tint: ["#14415c", "#0c2334", "#05121b"],
    bloom: "rgba(48,158,225,.46)",
    core: "rgba(120,215,255,.26)",
    bloom2: "rgba(70,150,240,.22)",
    line: "rgba(120,212,255,.60)",
    halo: "rgba(90,200,255,.50)",
    shadow: "rgba(35,125,195,.50)",
  },
  gog: {
    tint: ["#241748", "#170e33", "#090416"],
    bloom: "rgba(118,84,214,.36)",
    core: "rgba(176,138,255,.22)",
    bloom2: "rgba(205,105,235,.20)",
    line: "rgba(196,160,255,.60)",
    halo: "rgba(172,126,255,.50)",
    shadow: "rgba(115,75,215,.50)",
  },
};
/* 平台账号卡品牌视觉：品牌皮肤 + 大号 logo 水印（官方 simple-icons path） */
const PLATFORM_BRAND: Record<PlatformKey, { path: string }> = {
  epic: {
    path: "M3.537 0C2.165 0 1.66.506 1.66 1.879V18.44a4.262 4.262 0 00.02.433c.031.3.037.59.316.92.027.033.311.245.311.245.153.075.258.13.43.2l8.335 3.491c.433.199.614.276.928.27h.002c.314.006.495-.071.928-.27l8.335-3.492c.172-.07.277-.124.43-.2 0 0 .284-.211.311-.243.28-.33.285-.621.316-.92a4.261 4.261 0 00.02-.434V1.879c0-1.373-.506-1.88-1.878-1.88zm13.366 3.11h.68c1.138 0 1.688.553 1.688 1.696v1.88h-1.374v-1.8c0-.369-.17-.54-.523-.54h-.235c-.367 0-.537.17-.537.539v5.81c0 .369.17.54.537.54h.262c.353 0 .523-.171.523-.54V8.619h1.373v2.143c0 1.144-.562 1.71-1.7 1.71h-.694c-1.138 0-1.7-.566-1.7-1.71V4.82c0-1.144.562-1.709 1.7-1.709zm-12.186.08h3.114v1.274H6.117v2.603h1.648v1.275H6.117v2.774h1.74v1.275h-3.14zm3.816 0h2.198c1.138 0 1.7.564 1.7 1.708v2.445c0 1.144-.562 1.71-1.7 1.71h-.799v3.338h-1.4zm4.53 0h1.4v9.201h-1.4zm-3.13 1.235v3.392h.575c.354 0 .523-.171.523-.54V4.965c0-.368-.17-.54-.523-.54zm-3.74 10.147a1.708 1.708 0 01.591.108 1.745 1.745 0 01.49.299l-.452.546a1.247 1.247 0 00-.308-.195.91.91 0 00-.363-.068.658.658 0 00-.28.06.703.703 0 00-.224.163.783.783 0 00-.151.243.799.799 0 00-.056.299v.008a.852.852 0 00.056.31.7.7 0 00.157.245.736.736 0 00.238.16.774.774 0 00.303.058.79.79 0 00.445-.116v-.339h-.548v-.565H7.37v1.255a2.019 2.019 0 01-.524.307 1.789 1.789 0 01-.683.123 1.642 1.642 0 01-.602-.107 1.46 1.46 0 01-.478-.3 1.371 1.371 0 01-.318-.455 1.438 1.438 0 01-.115-.58v-.008a1.426 1.426 0 01.113-.57 1.449 1.449 0 01.312-.46 1.418 1.418 0 01.474-.309 1.58 1.58 0 01.598-.111 1.708 1.708 0 01.045 0zm11.963.008a2.006 2.006 0 01.612.094 1.61 1.61 0 01.507.277l-.386.546a1.562 1.562 0 00-.39-.205 1.178 1.178 0 00-.388-.07.347.347 0 00-.208.052.154.154 0 00-.07.127v.008a.158.158 0 00.022.084.198.198 0 00.076.066.831.831 0 00.147.06c.062.02.14.04.236.061a3.389 3.389 0 01.43.122 1.292 1.292 0 01.328.17.678.678 0 01.207.24.739.739 0 01.071.337v.008a.865.865 0 01-.081.382.82.82 0 01-.229.285 1.032 1.032 0 01-.353.18 1.606 1.606 0 01-.46.061 2.16 2.16 0 01-.71-.116 1.718 1.718 0 01-.593-.346l.43-.514c.277.223.578.335.9.335a.457.457 0 00.236-.05.157.157 0 00.082-.142v-.008a.15.15 0 00-.02-.077.204.204 0 00-.073-.066.753.753 0 00-.143-.062 2.45 2.45 0 00-.233-.062 5.036 5.036 0 01-.413-.113 1.26 1.26 0 01-.331-.16.72.72 0 01-.222-.243.73.73 0 01-.082-.36v-.008a.863.863 0 01.074-.359.794.794 0 01.214-.283 1.007 1.007 0 01.34-.185 1.423 1.423 0 01.448-.066 2.006 2.006 0 01.025 0zm-9.358.025h.742l1.183 2.81h-.825l-.203-.499H8.623l-.198.498h-.81zm2.197.02h.814l.663 1.08.663-1.08h.814v2.79h-.766v-1.602l-.711 1.091h-.016l-.707-1.083v1.593h-.754zm3.469 0h2.235v.658h-1.473v.422h1.334v.61h-1.334v.442h1.493v.658h-2.255zm-5.3.897l-.315.793h.624zm-1.145 5.19h8.014l-4.09 1.348z",
  },
  steam: {
    path: "M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z",
  },
  gog: {
    path: "M7.15 15.24H4.36a.4.4 0 0 0-.4.4v2c0 .21.18.4.4.4h2.8v1.32h-3.5c-.56 0-1.02-.46-1.02-1.03v-3.39c0-.56.46-1.02 1.03-1.02h3.48v1.32zM8.16 11.54c0 .58-.47 1.05-1.05 1.05H2.63v-1.35h3.78a.4.4 0 0 0 .4-.4V6.39a.4.4 0 0 0-.4-.4H4.39a.4.4 0 0 0-.41.4v2.02c0 .23.18.4.4.4H6v1.35H3.68c-.58 0-1.05-.46-1.05-1.04V5.68c0-.57.47-1.04 1.05-1.04H7.1c.58 0 1.05.47 1.05 1.04v5.86zM21.36 19.36h-1.32v-4.12h-.93a.4.4 0 0 0-.4.4v3.72h-1.33v-4.12h-.93a.4.4 0 0 0-.4.4v3.72h-1.33v-4.42c0-.56.46-1.02 1.03-1.02h5.61v5.44zM21.37 11.54c0 .58-.47 1.05-1.05 1.05h-4.48v-1.35h3.78a.4.4 0 0 0 .4-.4V6.39a.4.4 0 0 0-.4-.4h-2.03a.4.4 0 0 0-.4.4v2.02c0 .23.18.4.4.4h1.62v1.35H16.9c-.58 0-1.05-.46-1.05-1.04V5.68c0-.57.47-1.04 1.05-1.04h3.43c.58 0 1.05.47 1.05 1.04v5.86zM13.72 4.64h-3.44c-.58 0-1.04.47-1.04 1.04v3.44c0 .58.46 1.04 1.04 1.04h3.44c.57 0 1.04-.46 1.04-1.04V5.68c0-.57-.47-1.04-1.04-1.04m-.3 1.75v2.02a.4.4 0 0 1-.4.4h-2.03a.4.4 0 0 1-.4-.4V6.4c0-.22.17-.4.4-.4H13c.23 0 .4.18.4.4zM12.63 13.92H9.24c-.57 0-1.03.46-1.03 1.02v3.39c0 .57.46 1.03 1.03 1.03h3.39c.57 0 1.03-.46 1.03-1.03v-3.39c0-.56-.46-1.02-1.03-1.02m-.3 1.72v2a.4.4 0 0 1-.4.4v-.01H9.94a.4.4 0 0 1-.4-.4v-1.99c0-.22.18-.4.4-.4h2c.22 0 .4.18.4.4zM23.49 1.1a1.74 1.74 0 0 0-1.24-.52H1.75A1.74 1.74 0 0 0 0 2.33v19.34a1.74 1.74 0 0 0 1.75 1.75h20.5A1.74 1.74 0 0 0 24 21.67V2.33c0-.48-.2-.92-.51-1.24m0 20.58a1.23 1.23 0 0 1-1.24 1.24H1.75A1.23 1.23 0 0 1 .5 21.67V2.33a1.23 1.23 0 0 1 1.24-1.24h20.5a1.24 1.24 0 0 1 1.24 1.24v19.34z",
  },
};
// Library groups also include the Prime redemption channels that have no
// bindable account of their own.
const LIBRARY_GROUP_NAMES: Record<string, string> = {
  epic: "Epic",
  steam: "Steam",
  gog: "GOG",
  amazon: "Amazon Games App",
  legacy: "Legacy Games",
};

// Group-card look for the game library headers. Each shelf is a "tinted glass"
// plate: a brand-tinted dark base for volume, a soft brand bloom on the left
// (behind the logo), a cooler counter-light top-right, a 1px brand hairline on
// the top edge and a fine grain so the surface does not look like flat paint.
// A plain 135° gradient read cheap on OLED; layering light over a tinted base
// keeps the colour identity without turning the shelf into a candy bar.
type LibGroupBrand = BrandSkin & { path?: string; mark: string; en: string };
const LIBRARY_GROUP_BRAND: Record<string, LibGroupBrand> = {
  epic: {
    path: PLATFORM_BRAND.epic.path,
    mark: "E",
    en: "EPIC GAMES",
    ...BRAND_SKIN.epic,
  },
  steam: {
    path: PLATFORM_BRAND.steam.path,
    mark: "S",
    en: "STEAM",
    ...BRAND_SKIN.steam,
  },
  gog: {
    path: PLATFORM_BRAND.gog.path,
    mark: "G",
    en: "GOG.COM",
    ...BRAND_SKIN.gog,
  },
  amazon: {
    mark: "P",
    en: "PRIME GAMING",
    tint: ["#14344f", "#0c1e30", "#050d16"],
    bloom: "rgba(30,110,190,.44)",
    core: "rgba(90,170,255,.24)",
    bloom2: "rgba(255,150,45,.18)",
    line: "rgba(255,176,72,.50)",
    halo: "rgba(255,168,60,.42)",
    shadow: "rgba(175,115,40,.42)",
  },
  legacy: {
    mark: "L",
    en: "LEGACY GAMES",
    tint: ["#332619", "#22180f", "#0e0904"],
    bloom: "rgba(160,112,58,.42)",
    core: "rgba(255,208,140,.22)",
    bloom2: "rgba(232,180,110,.18)",
    line: "rgba(238,198,132,.50)",
    halo: "rgba(232,192,120,.40)",
    shadow: "rgba(165,125,75,.42)",
  },
};

// In-app account session: the token is issued by the server at register /
// login, persisted here, restored on open, and sent as `authToken` so
// bindings, library and marks resolve to the signed-in account.
type Session = { token: string; username: string };
const SESSION_TOKEN_KEY = "baipiao-session-token";
const SESSION_USER_KEY = "baipiao-session-user";
function loadSession(): Session | null {
  try {
    const t = localStorage.getItem(SESSION_TOKEN_KEY);
    const u = localStorage.getItem(SESSION_USER_KEY);
    return t && u ? { token: t, username: u } : null;
  } catch {
    return null;
  }
}
function storeSession(s: Session | null) {
  try {
    if (s) {
      localStorage.setItem(SESSION_TOKEN_KEY, s.token);
      localStorage.setItem(SESSION_USER_KEY, s.username);
    } else {
      localStorage.removeItem(SESSION_TOKEN_KEY);
      localStorage.removeItem(SESSION_USER_KEY);
    }
  } catch {
    // storage unavailable — the session simply won't persist
  }
}

// UI theme (AURORA GLASS light/dark). The choice is applied by setting
// data-theme on <html>; the pre-paint script in index.html restores the
// localStorage value before first paint so there is no flash, and the
// App state below keeps it in sync (and mirrors it to the account
// server-side while signed in).
type UiTheme = "light" | "dark";
const THEME_KEY = "baipiao-theme";
function loadTheme(): UiTheme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}
function applyThemeAttr(t: UiTheme) {
  try {
    document.documentElement.dataset.theme = t;
  } catch {
    // no document (never in practice) — ignore
  }
  // Tell the iOS shell what colour the page base is. The Capacitor web view
  // is inset by the safe area, so the strips above (status bar) and below
  // (home indicator) are painted by the native window — they used to be pure
  // white on the cream page. The shell paints itself with this colour.
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    const bridge = (window as unknown as { webkit?: { messageHandlers?: { fgameTheme?: { postMessage: (v: string) => void } } } }).webkit
      ?.messageHandlers?.fgameTheme;
    if (bg && bridge) bridge.postMessage(bg);
  } catch {
    // web build (no native bridge) — nothing to paint
  }
}

function ThemeToggleButton({ theme, onToggle }: { theme: UiTheme; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
      title={theme === "dark" ? "浅色模式" : "深色模式"}
      onClick={onToggle}
      className="grid h-[34px] w-[34px] flex-none place-items-center rounded-full border border-[var(--glass-edge)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--glass-hi)] backdrop-blur-md"
    >
      {theme === "dark" ? (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}

// Amazon's official Prime Gaming home (login happens ONLY on Amazon's own
// pages; this app never shows an Amazon password field) and GOG's official
// redemption page, where a code claimed on Amazon is redeemed.
const AMAZON_HOME_URL = "https://gaming.amazon.com/home";
const GOG_REDEEM_URL = "https://www.gog.com/redeem";
const AVATAR_COLORS = ["#f04a22", "#1d6b48", "#514d40", "#17160f", "#b8860b", "#5b4a8a"];

type AvatarInfo = ApiResponse<typeof api, "getSessionUser">["avatar"];

/** The account avatar: the uploaded photo, or the initial-letter placeholder. */
function AvatarBadge({ username, avatar, size }: { username: string; avatar: AvatarInfo; size: number }) {
  const src = resolveMediaUrl(avatar?.imageUrl);
  // A URL that no longer resolves (stale host, deleted blob) must fall back to
  // the letter placeholder instead of leaving an empty <img> hole in the card.
  const [broken, setBroken] = useState<string | null>(null);
  if (src && broken !== src) {
    return (
      <img
        src={src}
        alt=""
        onError={() => setBroken(src)}
        className="flex-none rounded-full bg-[var(--surface2)] object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  const bg = AVATAR_COLORS[username.length % AVATAR_COLORS.length] ?? "#514d40";
  const glyph = (username.trim()[0] ?? "羊").toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="flex flex-none items-center justify-center rounded-full font-serif font-black text-white"
      style={{ width: size, height: size, backgroundColor: bg, fontSize: Math.round(size * 0.42) }}
    >
      {glyph}
    </span>
  );
}

/**
 * Centre-crop a picked photo to a square and compress it to a JPEG data URL
 * of at most 256×256 and ~200KB, stepping quality (then size) down until it
 * fits — the server enforces the same 200KB cap on the decoded bytes.
 */
async function compressAvatarImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image load failed"));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    const render = (target: number, quality: number): string => {
      const canvas = document.createElement("canvas");
      canvas.width = target;
      canvas.height = target;
      const c2d = canvas.getContext("2d");
      if (!c2d) return "";
      c2d.drawImage(img, sx, sy, side, side, 0, 0, target, target);
      return canvas.toDataURL("image/jpeg", quality);
    };
    const fits = (dataUrl: string) => dataUrl.length > 0 && (dataUrl.length * 3) / 4 <= 200 * 1024;
    for (const q of [0.85, 0.72, 0.6, 0.48]) {
      const d = render(256, q);
      if (fits(d)) return d;
    }
    for (const q of [0.7, 0.55, 0.45]) {
      const d = render(192, q);
      if (fits(d)) return d;
    }
    return render(192, 0.4);
  } finally {
    URL.revokeObjectURL(url);
  }
}

type SortKey = "expiry" | "newest" | "worth";
const PAGE_SIZE = 24;

// ---------- formatting helpers ----------

function money(cents: number | null): string | null {
  if (cents == null || cents <= 0) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

function priceText(cents: number, currency: string): string {
  if (cents === 0) return "免费";
  return currency === "USD" ? `$${(cents / 100).toFixed(2)}` : `${(cents / 100).toFixed(2)} ${currency}`;
}

/**
 * 解析本地化价格字符串。土耳其/欧洲区把逗号当小数点（"₺114,99"），
 * 直接删掉非数字会把 114,99 读成 11499，所以先判断哪个符号是小数点。
 */
function parsePriceAmount(label: string): number | null {
  const raw = String(label ?? "").replace(/[^\d.,]/g, "");
  if (!raw) return null;
  const lastDot = raw.lastIndexOf(".");
  const lastComma = raw.lastIndexOf(",");
  let normalized = raw;
  if (lastDot >= 0 && lastComma >= 0) {
    normalized = lastComma > lastDot ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(/,/g, "");
  } else if (lastComma >= 0) {
    // 只有逗号：三位整数位当千分位（1,234），否则当小数点（4,99）。
    normalized = raw.length - lastComma - 1 === 3 ? raw.replace(/,/g, "") : raw.replace(",", ".");
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/**
 * 外区榜单价格补一个人民币参考价。`rate` 是「1 CNY 兑多少该币种」，
 * 所以人民币 = 原价 / rate。数据取不到就返回 null（前端直接不显示）。
 */
function priceToCny(priceLabel: string, rate: number | undefined): number | null {
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  const amount = parsePriceAmount(priceLabel);
  if (amount == null || amount <= 0) return null;
  const cny = amount / rate;
  return Number.isFinite(cny) && cny > 0 ? cny : null;
}

function cnyApprox(priceLabel: string, rate: number | undefined): string | null {
  const cny = priceToCny(priceLabel, rate);
  return cny == null ? null : `≈¥${cnyAmount(cny)}`;
}

/** 付费榜 + 外区才需要人民币换算；国区本身就是 ¥。 */
function needsCnyPrice(cc: string, chart: string): boolean {
  return chart === "paid" && cc !== "cn";
}

/** 接口偶尔给空 currency，用区服兜底，避免整行换算消失。 */
const CC_CURRENCY: Record<string, string> = {
  cn: "CNY", us: "USD", jp: "JPY", hk: "HKD", in: "INR",
  tw: "TWD", gb: "GBP", kr: "KRW", sg: "SGD", au: "AUD",
};

function rateFor(rates: Record<string, number> | null | undefined, currency: string, cc: string): number | undefined {
  if (!rates) return undefined;
  const code = (currency || CC_CURRENCY[cc] || "").toUpperCase();
  return code ? rates[code] : undefined;
}

/** 榜单/详情共用的汇率查询，同一 queryKey 只打一次后端。 */
function useCnyRates(enabled: boolean) {
  const query = useQuery({
    queryKey: ["fxRates"],
    queryFn: () =>
      api.fxRates({
        symbols: [
          "CNY", "USD", "HKD", "JPY", "INR", "GBP", "KRW", "SGD", "TWD",
          "AUD", "EUR", "CAD", "MOP", "TRY", "NGN", "EGP",
        ],
      }),
    staleTime: 6 * 60 * 60_000,
    enabled,
  });
  return query.data?.rates ?? null;
}

function countdown(endAt: string | null, now: number): { text: string; urgent: boolean } | null {
  if (!endAt) return null;
  const diff = new Date(endAt).getTime() - now;
  if (diff <= 0) return { text: "已结束", urgent: true };
  const mins = Math.floor(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (days >= 2) return { text: `剩 ${days} 天`, urgent: false };
  if (days === 1) return { text: `剩 1 天 ${hours} 小时`, urgent: true };
  if (hours >= 1) return { text: `剩 ${hours} 小时 ${m} 分`, urgent: true };
  return { text: `剩 ${m} 分钟`, urgent: true };
}

function fmtDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function isSameLocalDay(iso: string | null, ref: Date): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate();
}

function endsWithin(endAt: string | null, now: number, hours: number): boolean {
  if (!endAt) return false;
  const t = new Date(endAt).getTime();
  return t > now && t - now <= hours * 3600000;
}

/** 把英文平台名翻成中文说法，专有名词保留。 */
function platformZh(raw: string): string {
  if (!raw) return "";
  let s = raw;
  s = s.replace(/Epic Games Store/gi, "Epic 商城");
  s = s.replace(/Steam/gi, "Steam");
  s = s.replace(/GOG\.com|GOG/gi, "GOG");
  s = s.replace(/Android/gi, "安卓");
  s = s.replace(/\bPC\b/g, "电脑");
  s = s.replace(/Itch\.io/gi, "Itch.io");
  s = s.replace(/Humble Bundle/gi, "Humble 慈善包");
  s = s.replace(/IndieGala/gi, "IndieGala");
  s = s.replace(/, /g, " · ");
  return s;
}

/**
 * 是否来自 Epic 的限免（含手游）。Epic 官方手游 epicMobile / gamePlatform
 * 能直接判定；GamerPower 镜像的手游限免（如 Lonesome Village (Mobile)）
 * 数据层没归到 epic，但领取说明里写明了 Epic Games Store，这里一并认出，
 * 好让列表卡片能挂上 Epic 来源标签，而不是只显示安卓/iOS。
 */
function isEpicGiveaway(deal: Deal): boolean {
  if (deal.gamePlatform === "epic" || deal.epicMobile) return true;
  if (deal.epicOffers.length > 0) return true;
  const note = `${deal.instructions ?? ""} ${deal.instructionsZh ?? ""}`;
  return /epic games store|epic 手游|epic 商城|epic games/i.test(note);
}
/** 平台文案里是否已经带了 Epic 字样（避免重复挂 Epic 胶囊）。 */
function platLineHasEpic(deal: Deal): boolean {
  return /epic/i.test(`${deal.platform ?? ""} ${categoryLabel(deal)}`);
}
/** 限免卡片上需要补一个 Epic 来源标签：Epic 手游，但平台文案没写 Epic。 */
function showEpicBadge(deal: Deal): boolean {
  if (!isEpicGiveaway(deal) || platLineHasEpic(deal)) return false;
  return deal.epicMobile || deal.tags.includes("ios") || /android|ios/i.test(deal.platform);
}
/**
 * 游戏页平台筛选的归类键：GamerPower 镜像的 Epic 手游（如 Lonesome Village）
 * 数据层 gamePlatform 仍是 other、卡片却挂了 Epic 标签，点「Epic」筛选时
 * 会漏掉、跑到「其他」里。这里把「实为 Epic」的手游统一归到 epic，让它
 * 只出现在 Epic 分类下；Steam/GOG/Prime 仍按自身平台归类，不受影响。
 */
function gamePlatBucket(deal: Deal): string {
  if (deal.gamePlatform === "steam" || deal.gamePlatform === "gog" || deal.gamePlatform === "prime") {
    return deal.gamePlatform;
  }
  if (isEpicGiveaway(deal)) return "epic";
  return deal.gamePlatform;
}

function categoryLabel(deal: Deal): string {
  if (deal.tags.includes("ai")) return "AI 免费额度";
  if (deal.tags.includes("cloud")) return "云服务";
  // 内购限免（tags 里的 iap）与「App 本体限免」是两种东西：本体可能
  // 一直免费，值钱的是某个内购当前 0 元，所以分类名分开叫。
  if (deal.tags.includes("iap")) return "iOS 内购限免";
  if (deal.tags.includes("ios") && !deal.tags.includes("game")) return "iOS 应用";
  if (deal.tags.includes("dlc")) return "DLC / 道具";
  if (deal.tags.includes("game")) return deal.tags.includes("ios") ? "手游" : "游戏";
  return "其他";
}

function dealTitle(deal: Deal): string {
  return deal.titleZh?.trim() || deal.title;
}

// ---------- shared editorial pieces ----------

function SectionHead({ no, title, en, right }: { no: string; title: string; en: string; right?: ReactNode }) {
  return (
    <div className="mb-3.5 mt-7 flex items-center justify-between gap-3 first:mt-0">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-[10px] font-medium tracking-[0.08em] text-[var(--accent)]">{no} /</span>
        <h2 className="font-serif text-[20px] font-bold leading-none tracking-[0.03em] text-[var(--text)]">{title}</h2>
        <span className="font-mono text-[9px] font-medium uppercase tracking-[0.14em] text-[var(--dim2)]">{en}</span>
      </div>
      {right ?? null}
    </div>
  );
}

function Chip({
  active,
  onClick,
  label,
  count,
  ariaLabel,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={ariaLabel}
      onClick={onClick}
      className={`flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-[7px] text-[11px] font-medium leading-none backdrop-blur-md transition-colors ${
        active
          ? "border-transparent bg-grad font-bold text-[var(--accent-ink)] shadow-[0_0_16px_var(--accent-glow)]"
          : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim)]"
      }`}
    >
      {label}
      {count != null ? <em className="font-mono text-[10px] not-italic opacity-60">{count}</em> : null}
    </button>
  );
}

function ChipsRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="-mx-4 flex gap-[7px] overflow-x-auto px-4 pb-1 pt-3.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </div>
  );
}

/**
 * Cover image with a designed failure state, shared by EVERY image source
 * (Epic / Steam / GOG / deal feeds): when the URL errors — a dead CDN
 * link, a wrong image variant — the <img> swaps to the same themed
 * initial-letter placeholder used for missing covers, so the browser's
 * broken-image icon never shows. (Motivating case: GOG sync stored a
 * `_product_tile_256x256.jpg` URL variant GOG's image service answers
 * HTTP 400, which tiled the whole GOG library with broken-image icons.)
 */
function SafeImg({
  src,
  alt,
  className,
  style,
  label,
  phFontSize,
  loading,
  decoding,
  fallbacks,
  imgWidth,
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
  style?: CSSProperties;
  label: string;
  phFontSize?: number;
  loading?: "lazy" | "eager";
  decoding?: "async" | "auto" | "sync";
  // Tried in order after `src` when it 404s. Library covers use this to walk
  // Steam's portrait → header → capsule artwork before falling back to the
  // letter plate, so a game whose stored cover is missing still shows art.
  fallbacks?: (string | null | undefined)[];
  // Rendered width in CSS px; the proxy downscales to this so a phone never
  // downloads a 1200px store asset to paint a 110px tile.
  imgWidth?: number;
}) {
  const [dead, setDead] = useState<string[]>([]);
  const proxied = (u: string | null | undefined, w?: number) => coverUrl(u, w ?? imgWidth);
  const candidates = [proxied(src), ...(fallbacks ?? []).map((u) => proxied(u))].filter(
    (u): u is string => typeof u === "string" && u.length > 0 && !dead.includes(u),
  );
  const usable = candidates[0];
  if (!usable) {
    return (
      <div aria-hidden="true" className={`${className ?? ""} flex items-center justify-center font-serif font-bold text-[var(--dim)]`} style={style}>
        <span style={phFontSize ? { fontSize: phFontSize } : undefined}>{(label.replace(/[《》]/g, "").trim()[0] ?? "游").toUpperCase()}</span>
      </div>
    );
  }
  return (
    <img
      src={usable}
      alt={alt}
      className={className}
      style={style}
      loading={loading}
      decoding={decoding}
      onError={() => setDead((d) => (d.includes(usable) ? d : [...d, usable]))}
    />
  );
}

function CoverTile({ deal, size }: { deal: Deal; size: number }) {
  const [logoBad, setLogoBad] = useState(false);
  // Cloud/AI entries show their brand logo on the plate (contain, never
  // cropped); everything else keeps the photo cover.
  if (deal.logoUrl && (deal.tags.includes("cloud") || deal.tags.includes("ai")) && !logoBad) {
    return (
      <div
        aria-hidden="true"
        className="flex-none overflow-hidden rounded-[10px] border border-[var(--border)]"
        style={{ width: size, height: size, background: "var(--logo-plate)" }}
      >
        <img
          src={coverUrl(deal.logoUrl, size * 2) ?? ""}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setLogoBad(true)}
          className="h-full w-full object-contain p-[16%]"
        />
      </div>
    );
  }
  return (
    <SafeImg
      src={deal.imageUrl}
      alt=""
      label={dealTitle(deal)}
      phFontSize={size * 0.36}
      loading="lazy"
      decoding="async"
      className="flex-none rounded-[10px] bg-[var(--surface2)] object-cover"
      style={{ width: size, height: size }}
    />
  );
}

/** 紧凑左图右文行：整行点击进详情。传了 onToggleSave 时右侧多一颗星，
 *  点星只切换关注、不打开详情（「我关注的」列表靠它攒条目）。 */
const MiniRow = memo(function MiniRow({
  deal,
  now,
  onOpen,
  badge,
  onToggleSave,
}: {
  deal: Deal;
  now: number;
  onOpen: (deal: Deal) => void;
  badge?: string;
  onToggleSave?: (deal: Deal) => void;
}) {
  const cd = countdown(deal.endAt, now);
  const worth = money(deal.worthCents);
  const title = dealTitle(deal);
  // 内购条目：平台字段本身已经写了「iOS · 内购 0 元」，前面再缀一个
  // 「iOS 内购限免」分类会变成同一句话说两遍，这里只留平台行。
  const platLine = (
    deal.tags.includes("iap")
      ? "iOS · 内购"
      : [categoryLabel(deal), platformZh(deal.platform)].filter(Boolean).join(" · ")
  ).toUpperCase();
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`查看详情：${title}`}
      data-deal-row
      onClick={() => onOpen(deal)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(deal);
        }
      }}
      className={`flex cursor-pointer items-center gap-3 rounded-[14px] border p-[9px] shadow-[var(--glass-hi)] backdrop-blur-md transition-colors ${
        deal.claimed
          ? "border-[var(--claimed-card-line)] bg-[var(--claimed-card-bg)]"
          : "border-[var(--border)] bg-[var(--surface)]"
      } ${deal.hidden ? "opacity-60" : ""}`}
    >
      <CoverTile deal={deal} size={72} />
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-[13px] font-bold leading-[1.3] text-[var(--text)]">{title}</h4>
        <div className="mb-2 mt-[5px] flex items-center gap-1.5">
          <p className="min-w-0 truncate font-mono text-[9.5px] tracking-[0.03em] text-[var(--dim2)]">{platLine}</p>
          {showEpicBadge(deal) ? (
            <span className="flex-none rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--accent)]">
              Epic
            </span>
          ) : null}
          {deal.epicMobile ? (
            <span className="flex-none rounded-full bg-[var(--free-bg)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--free-ink)]">
              手游版 {deal.mobilePlatforms.map((p) => (p === "android" ? "安卓" : "iOS")).join("/")}
            </span>
          ) : null}
          {deal.regionLocked ? (
            <span className="flex-none rounded-full bg-[var(--warn-bg)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--warn)]">锁区</span>
          ) : null}
          {/* Already owned: the same game is in this account's library
              (bound platform or claimed earlier). Shown right on the row so
              it is visible without opening the detail page. */}
          {deal.inLibrary && !deal.claimed ? (
            <span className="flex-none rounded-full bg-[var(--free-bg)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--free-ink)]">已在库</span>
          ) : null}
          {deal.tags.includes("iap") ? (
            <span className="flex-none rounded-full bg-[var(--iap-bg)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--iap-ink)]">
              {deal.platform.includes("内购限免") ? "内购限免" : "内购 0 元"}
            </span>
          ) : null}
          {badge ? (
            <span className="flex-none rounded-full bg-[var(--free-bg)] px-1.5 py-[2px] text-[9px] font-bold leading-none text-[var(--free-ink)]">{badge}</span>
          ) : null}
        </div>
        <div className="flex items-baseline gap-[7px]">
          {deal.status === "upcoming" ? (
            <b className="text-xs font-bold text-[var(--text)]">{worth ? `原价 ${worth}` : "即将免费"}</b>
          ) : (
            <>
              <b className="text-xs font-bold text-[var(--free-ink)]">免费</b>
              {worth ? <s className="font-mono text-[10px] text-[var(--dim2)]">{worth}</s> : null}
            </>
          )}
          <span className={`ml-auto flex-none font-mono text-[9.5px] font-medium ${deal.claimed ? "text-[var(--free-ink)]" : "text-[var(--accent)]"}`}>
            {deal.claimed
              ? "已领取"
              : deal.status === "upcoming"
                ? (deal.publishedAt ? `${fmtDate(deal.publishedAt)} 开始` : "即将开始")
                : cd
                  ? cd.text
                  : deal.tags.includes("iap")
                    ? "可领取"
                    : deal.externalId.startsWith("iosfree-")
                      ? "限免中"
                      : "长期"}
          </span>
        </div>
      </div>
      {onToggleSave ? (
        <button
          type="button"
          aria-label={deal.saved ? `取消关注 ${title}` : `关注 ${title}`}
          aria-pressed={deal.saved}
          onClick={(e) => {
            // 整行是详情入口，星标只切关注，点击不能冒泡上去。
            e.stopPropagation();
            onToggleSave(deal);
          }}
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-full border text-[16px] leading-none transition-colors ${
            deal.saved
              ? "border-transparent bg-grad text-[var(--accent-ink)]"
              : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim2)]"
          }`}
        >
          {deal.saved ? "★" : "☆"}
        </button>
      ) : null}
    </article>
  );
});

/**
 * 游戏页专用行包装：长按（450ms）多选。指针按下起计时，移动超过 10px
 * （滚动/滑动）即取消，所以正常滑动和点进详情不受影响；长按触发后紧
 * 跟的那次 click 被吞掉，避免刚选中又被点掉。多选模式下整行点击改为
 * 切换选中（capture 阶段拦截，不进详情）；已在库里的行显示「已入库」
 * 且不可选。正常模式下行为与 MiniRow 完全一致。
 */
function SelectableGameRow({
  deal,
  now,
  selecting,
  selected,
  onOpen,
  onToggle,
  onLongPressFire,
}: {
  deal: Deal;
  now: number;
  selecting: boolean;
  selected: boolean;
  onOpen: (d: Deal) => void;
  onToggle: (d: Deal) => void;
  onLongPressFire: (d: Deal) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedAtRef = useRef(0);
  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => clearTimer, []);
  const inLib = deal.inLibrary;
  return (
    <div
      className={`relative rounded-[14px] [-webkit-touch-callout:none] ${selected ? "shadow-[0_0_0_2px_var(--accent)]" : ""} ${selecting && inLib ? "opacity-70" : ""}`}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        startRef.current = { x: e.clientX, y: e.clientY };
        clearTimer();
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          firedAtRef.current = Date.now();
          try {
            navigator.vibrate?.(12);
          } catch {
            // 震动不支持就静默
          }
          onLongPressFire(deal);
        }, 450);
      }}
      onPointerMove={(e) => {
        const s = startRef.current;
        if (!s) return;
        if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) clearTimer();
      }}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      onPointerLeave={clearTimer}
      onContextMenu={(e) => e.preventDefault()}
      onClickCapture={(e) => {
        // 长按触发后紧跟的 click 一律吞掉（进/出多选都不该再触发行点击）
        if (Date.now() - firedAtRef.current < 400) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (selecting) {
          e.preventDefault();
          e.stopPropagation();
          if (!inLib) onToggle(deal);
        }
      }}
      onKeyDownCapture={(e) => {
        if (selecting && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          e.stopPropagation();
          if (!inLib) onToggle(deal);
        }
      }}
    >
      <MiniRow deal={deal} now={now} onOpen={onOpen} />
      {selecting ? (
        inLib ? (
          <span className="absolute right-2 top-2 z-10 rounded-full border border-[var(--free-ink)] bg-[var(--free-bg)] px-2 py-1 text-[10px] font-bold leading-none text-[var(--free-ink)]">
            已入库
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`absolute left-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 text-[13px] font-black leading-none ${
              selected ? "border-transparent bg-grad text-[var(--accent-ink)]" : "border-[var(--glass-edge-strong)] bg-[rgba(8,14,34,0.55)] text-transparent"
            }`}
          >
            ✓
          </span>
        )
      ) : null}
    </div>
  );
}

/** 主推大卡：封面角标 + 墨黑倒计时条，整卡点击进详情。 */
function HeroCard({ deal, now, onOpen }: { deal: Deal; now: number; onOpen: (deal: Deal) => void }) {
  const cd = countdown(deal.endAt, now);
  const worth = money(deal.worthCents);
  const title = dealTitle(deal);
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`查看详情：${title}`}
      onClick={() => onOpen(deal)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(deal);
        }
      }}
      className="cursor-pointer overflow-hidden rounded-[20px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--shadow)] backdrop-blur-md"
    >
      <div className="relative h-[196px] overflow-hidden bg-[var(--surface2)]">
        <SafeImg src={deal.imageUrl} alt={title} label={title} phFontSize={60} className="h-full w-full bg-[var(--surface2)] object-cover" />
        <span className={`absolute left-3 top-3 z-[4] rounded-[8px] px-[9px] py-[7px] font-mono text-[10px] font-semibold leading-none tracking-[0.08em] text-[var(--accent-ink)] ${deal.claimed ? "bg-[var(--free-ink)]" : "bg-grad shadow-[0_0_16px_var(--accent-glow)]"}`}>
          {deal.claimed ? "已入库" : deal.status === "upcoming" ? "即将免费" : "限免 FREE"}
        </span>
        {worth ? (
          <span className="absolute right-3 top-3 z-[4] img-chip rounded-[8px] px-[9px] py-[7px] font-mono text-[10px] leading-none line-through decoration-[var(--accent)] decoration-[1.5px]">
            原价 {worth}
          </span>
        ) : null}
        {cd && deal.status !== "upcoming" && !deal.claimed ? (
          <div className="absolute bottom-2 right-2 z-[4] flex items-center gap-1.5 img-chip rounded-[12px] border border-[var(--border)] px-3 py-[9px] font-mono text-[10px] leading-none tracking-[0.04em]">
            <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
            剩 <b className="font-semibold text-[var(--accent)]">{cd.text.replace("剩 ", "")}</b>
            {deal.endAt ? <span>· {fmtDate(deal.endAt)} 截止</span> : null}
          </div>
        ) : null}
      </div>
      <div className="p-4 pb-[14px]">
        <div className="mb-[11px] flex flex-wrap gap-1.5">
          <span className="border border-[var(--accent)] bg-[var(--accent-soft)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--accent)]">
            {deal.status === "upcoming" ? "下期预告" : "限时领取"}
          </span>
          <span className="border border-[var(--border)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--dim)]">
            {categoryLabel(deal)}
          </span>
          {deal.platform ? (
            <span className="border border-[var(--border)] px-[7px] py-[5px] font-mono text-[9.5px] uppercase leading-none text-[var(--dim)]">
              {platformZh(deal.platform)}
            </span>
          ) : null}
          {showEpicBadge(deal) ? (
            <span className="border border-[var(--accent)] bg-[var(--accent-soft)] px-[7px] py-[5px] font-mono text-[9.5px] font-bold leading-none text-[var(--accent)]">
              Epic
            </span>
          ) : null}
          {deal.epicMobile ? (
            <span className="border border-[var(--free-ink)] bg-[var(--free-bg)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--free-ink)]">
              手游版 {deal.mobilePlatforms.map((p) => (p === "android" ? "安卓" : "iOS")).join("/")}
            </span>
          ) : null}
          {deal.regionLocked ? (
            <span className="border border-[var(--warn)] bg-[var(--warn-bg)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--warn)]">本周锁区</span>
          ) : null}
        </div>
        <h3 className="font-serif text-[19px] font-bold leading-[1.4] text-[var(--text)]">{title}</h3>
        <p className="mb-4 mt-1 text-[11.5px] leading-[1.5] text-[var(--dim2)]">
          {deal.claimed ? "已领取，永久入库" : deal.status === "upcoming" ? "即将开启免费领取" : "免费领取，领取后永久保留"}
        </p>
        <div className="flex items-baseline gap-2">
          <span className="font-serif text-[22px] font-bold leading-none text-[var(--free-ink)]">{deal.status === "upcoming" ? (worth ?? "免费") : "免费"}</span>
          {worth && deal.status !== "upcoming" ? <s className="font-mono text-[11px] text-[var(--dim2)]">{worth}</s> : null}
        </div>
      </div>
    </article>
  );
}

function EmptyNote({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-[var(--border)] px-5 py-[38px] text-center">
      <b className="mb-1 block font-serif text-[15px] font-bold text-[var(--dim)]">{title}</b>
      {sub ? <p className="text-xs leading-[1.8] text-[var(--dim2)]">{sub}</p> : null}
    </div>
  );
}

// ---------- detail page ----------

const enrichAttempted = new Set<number>();

// Epic 手游 / PC 限免都在同一个网页结算页下单：
//   https://store.epicgames.com/purchase?offers=1-<namespace>-<offerId>
// 小黑盒等「一键领取」用的就是这个链接本身（安卓、iOS 各一个 offer，
// 或合并成一条）。结算页要求「同一个浏览器里已经登录 Epic 账号」，
// 但登录必须是独立的第 1 步：登录态留在浏览器，再点结算页下 0 元订单。
// 把结算页塞进 /id/login?redirectUrl= 在 iOS WKWebView / 系统浏览器里
// 登录后不会回跳到结算页，反而落到 Epic 商店首页的 PC 游戏列表 ——
// 这正是「点进去还是 PC 端游戏」的原因。所以主按钮直接给结算页，
// 另给一个不带回跳的登录入口让登录态留在浏览器。
const EPIC_SIGNIN_URL = "https://www.epicgames.com/id/login/guided?lang=zh-CN";
const EPIC_LOGIN_HOP_NOTE =
  "先点「① 登录 Epic」在浏览器里登录（登录态会留住），再点「打开 0 元结算页」；核对金额为 0 后点「下订单」，页面变黑就是领成功了。国区暂未上架 Epic 手游 App，也能先在网页领取，权益进 Epic 账号后用安卓设备或外区 iOS 下载。";

/** Epic 登录入口（不带 redirectUrl，登录态留在浏览器供结算页使用）。 */
function epicSignInUrl(): string {
  return EPIC_SIGNIN_URL;
}

/**
 * 从 Epic 0 元结算页链接里解析出 {namespace, offerId}。
 * purchaseUrl 形如 …/purchase?offers=1-<ns>-<id>&offers=1-<ns2>-<id2>，
 * 该链接本身就是服务端从官方 discover feed 的 namespace/offerId 拼出来的。
 */
function claimOffersFromDeal(deal: Deal, title: string): ClaimOffer[] {
  return parseClaimOffers([ deal.claimUrl ?? "", ...deal.epicOffers.map((o) => o.purchaseUrl), deal.combinedPurchaseUrl ?? "" ], title);
}

/** 从一条或多条 Epic purchase URL 里解析出去重的 {namespace, offerId}。 */
function parseClaimOffers(urls: string[], title: string): ClaimOffer[] {
  const out: ClaimOffer[] = [];
  const seen = new Set<string>();
  for (const u of urls) {
    let parsed: URL;
    try { parsed = new URL(u); } catch { continue; }
    for (const value of parsed.searchParams.getAll("offers")) {
      const m = /^1-([a-z0-9]+)-([a-z0-9]+)$/i.exec(value.trim());
      if (!m) continue;
      const ns = m[1]!, oid = m[2]!;
      const key = `${ns}:${oid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ namespace: ns, offerId: oid, title });
    }
  }
  return out;
}

function DealDetail({ deal, now, onClose, authToken, onQueueClaim }: { deal: Deal; now: number; onClose: () => void; authToken?: string; onQueueClaim?: (d: Deal) => void }) {
  const queryClient = useQueryClient();
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [logoBad, setLogoBad] = useState(false);
  const mark = useMutation({
    mutationFn: (kind: "saved" | "claimed" | "hidden") => api.toggleMark({ dealId: deal.id, kind, authToken }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteCustomDeal({ dealId: deal.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      onClose();
    },
  });
  const enrich = useMutation({
    mutationFn: () => api.enrichGallery({ dealId: deal.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["deals"] }),
  });

  // Epic 一键入库（仅 iOS 原生壳）：领取结果回来后标记已领并刷新游戏库。
  // 原生回传的 claimed（本次新下单成功）和 owned（本来就在 Epic 库里，
  // 「already own」/「in library」）都算「已在库」——对用户来说游戏确实
  // 进账号了，卡片必须标已领取。此前只看 claimed，导致「Epic 已拥有的
  // 游戏」一键入库后卡片永远停在「限免 FREE」。
  const [claimNote, setClaimNote] = useState<string | null>(null);
  useEffect(() => {
    return onClaimResult((r) => {
      const owned = Array.isArray(r.owned) ? r.owned : [];
      const inAccount = r.claimed.length + owned.length;
      if (inAccount > 0) {
        // 已在库（新领 or 本来就有）都标记当前 deal 已领取。
        api.toggleMark({ dealId: deal.id, kind: "claimed", authToken }).catch(() => {});
        queryClient.invalidateQueries({ queryKey: ["deals"] });
        queryClient.invalidateQueries({ queryKey: ["library"] });
        const parts: string[] = [];
        if (r.claimed.length) parts.push(`新领取 ${r.claimed.length} 款`);
        if (owned.length) parts.push(`${owned.length} 款本来就在库中，已同步标记`);
        if (r.failed.length) parts.push(`${r.failed.length} 款自动领取失败，请点下方「去领取」在 Epic 官网手动完成`);
        setClaimNote(`✓ ${parts.join("；")}`);
      } else {
        setClaimNote(r.total
          ? "Epic 自动下单未成功（可能是页面报错或需要验证码），请用下方「去领取」在官网手动完成"
          : "未识别到可领取的项目");
      }
    });
  }, [deal.id, authToken, queryClient]);
  const dealId = deal.id;
  const isGameOrApp = deal.tags.includes("game") || deal.tags.includes("ios");
  // iOS 限免条目改用「App Store 官方资料」区块统一承载介绍与截图，
  // 避免与下面原来的「应用介绍 / 简介」两段重复。
  const isIosFreeApp = deal.appStore === true && /^ios(?:free|iap)-/.test(deal.externalId);
  const iosTrackId = isIosFreeApp ? iosDealTrackId(deal) : null;
  const iosCountry = /apps\.apple\.com\/([a-z]{2})\//i.exec(deal.claimUrl ?? "")?.[1] ?? "us";
  const needsEnrich = isGameOrApp && (deal.gallery.length === 0 || !deal.aboutZh);
  useEffect(() => {
    if (!needsEnrich || enrichAttempted.has(dealId)) return;
    enrichAttempted.add(dealId);
    enrich.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, needsEnrich]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (lightbox != null) setLightbox(null);
        else onClose();
      }
      if (lightbox != null && deal.gallery.length > 1) {
        if (e.key === "ArrowRight") setLightbox((i) => (i == null ? i : (i + 1) % deal.gallery.length));
        if (e.key === "ArrowLeft") setLightbox((i) => (i == null ? i : (i - 1 + deal.gallery.length) % deal.gallery.length));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, lightbox, deal.gallery.length]);

  const cd = countdown(deal.endAt, now);
  const worth = money(deal.worthCents);
  const mainTitle = dealTitle(deal);
  const enTitle = deal.titleZh?.trim() && deal.title !== deal.titleZh ? deal.title : null;
  const metaLine = [categoryLabel(deal), platformZh(deal.platform)].filter(Boolean).join(" · ");
  const desc = deal.descriptionZh?.trim() || deal.description?.trim() || "";
  const instructions = deal.instructionsZh?.trim() || deal.instructions?.trim() || "";
  const intro = deal.aboutZh?.trim() || (deal.externalId.startsWith("epic-") ? desc : "");
  const introHeading = deal.tags.includes("game") ? "游戏介绍" : "应用介绍";
  // The main CTA is Epic's purchase deep link when claimUrl IS the
  // combined purchase URL assembled from the real offer ids — true for
  // epic-* rows and for GamerPower mobile duplicates the sync mirrored
  // the official offers onto. Mobile-ness follows the offers themselves
  // (all android/ios), so a mirrored GP row gets the same per-platform
  // buttons and app-download hop note as the official mobile row.
  // Cloud/AI entries lead with their brand logo on the plate (contain,
  // never cropped like the photo cover); a failed logo falls back to the
  // photo cover below.
  const brandLogo =
    deal.logoUrl && (deal.tags.includes("cloud") || deal.tags.includes("ai")) && !logoBad ? deal.logoUrl : null;
  const purchaseMain = deal.combinedPurchaseUrl != null && deal.claimUrl === deal.combinedPurchaseUrl;
  const mobileDeal =
    deal.epicMobile ||
    (purchaseMain && deal.epicOffers.length > 0 && deal.epicOffers.every((o) => o.platform === "android" || o.platform === "ios"));
  // Epic 结算页在 iOS 上用系统浏览器(target=_blank)打开会被 Epic 按 UA 重定向到
  // 「下载 App」引导页，而不是 0 元购物车。原生壳里把可解析 offer 的 epic 结算
  // deal 统一走内嵌领取 WebView（桌面 UA），「去领取」也复用同一条链路。
  const epicClaimOffers = claimOffersFromDeal(deal, mainTitle);
  const nativeEpicClaim = isNativeClaimAvailable() && deal.status === "active" &&
    (deal.gamePlatform === "epic" || purchaseMain) && epicClaimOffers.length > 0;
  const thumbUrl = (u: string) => u.replace("/0x0ss.jpg", "/643x0w.jpg");

  const toggleCls = (active: boolean) =>
    `h-11 flex-1 rounded-[14px] border text-sm font-medium backdrop-blur-md transition-colors ${
      active
        ? "border-transparent bg-grad font-bold text-[var(--accent-ink)]"
        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
    }`;

  // 右滑返回：从屏幕左侧约 1/3 内起手、横向位移明显大于纵向时才认，
  // 并避开页面里的横向滚动区（截图画廊），免得和左右翻图打架。拖动时
  // 整页跟手位移，松手超过 96px 就关闭，否则弹回原位。
  const swipeStart = useRef<{ x: number; y: number; ok: boolean } | null>(null);
  const swipeDx = useRef(0);
  const [swipeX, setSwipeX] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const finishSwipe = (commit: boolean) => {
    const s = swipeStart.current;
    const dx = swipeDx.current;
    swipeStart.current = null;
    swipeDx.current = 0;
    setSwiping(false);
    setSwipeX(0);
    if (commit && s?.ok && dx > 96) onClose();
  };
  const onSwipeStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t || e.touches.length !== 1 || lightbox != null) return;
    const edge = Math.min(120, window.innerWidth * 0.32);
    const el = e.target as HTMLElement | null;
    if (t.clientX > edge || el?.closest?.(".overflow-x-auto")) return;
    swipeStart.current = { x: t.clientX, y: t.clientY, ok: true };
    swipeDx.current = 0;
    setSwiping(true);
  };
  const onSwipeMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    const s = swipeStart.current;
    const t = e.touches[0];
    if (!s?.ok || !t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) {
      s.ok = false;
      swipeDx.current = 0;
      setSwipeX(0);
      return;
    }
    const next = dx > 0 ? Math.min(dx, 320) : 0;
    swipeDx.current = next;
    setSwipeX(next);
  };

  return (
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`详情：${mainTitle}`}
      onTouchStart={onSwipeStart}
      onTouchMove={onSwipeMove}
      onTouchEnd={() => finishSwipe(true)}
      onTouchCancel={() => finishSwipe(false)}
      style={{
        transform: swipeX > 0 ? `translateX(${swipeX}px)` : undefined,
        transition: swiping ? "none" : "transform 180ms cubic-bezier(.2,.8,.2,1)",
      }}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center px-4 py-3">
          <button
            type="button"
            aria-label="返回列表"
            onClick={onClose}
            className="flex h-[34px] w-[34px] items-center justify-center rounded-full border border-[var(--glass-edge)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--glass-hi)] backdrop-blur-md"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-4 pb-14">
        {brandLogo ? (
          <div className="relative aspect-[16/9] w-full overflow-hidden rounded-[20px] border border-[var(--border)]" style={{ background: "var(--logo-plate)" }}>
            <img
              src={brandLogo}
              alt={mainTitle}
              onError={() => setLogoBad(true)}
              className="absolute inset-0 m-auto max-h-[56%] max-w-[60%] object-contain"
            />
            <span className="absolute left-3 top-3 rounded-[8px] bg-grad px-[9px] py-[7px] font-mono text-[10px] font-semibold leading-none tracking-[0.08em] text-[var(--accent-ink)] shadow-[0_0_16px_var(--accent-glow)]">
              {deal.status === "upcoming" ? "即将免费" : "限免 FREE"}
            </span>
            {worth ? (
              <span className="absolute right-3 top-3 img-chip rounded-[8px] px-[9px] py-[7px] font-mono text-[10px] leading-none line-through decoration-[var(--accent)] decoration-[1.5px]">
                原价 {worth}
              </span>
            ) : null}
          </div>
        ) : deal.imageUrl ? (
          <div className="relative aspect-[16/9] w-full overflow-hidden rounded-[20px] border border-[var(--border)] bg-[var(--surface2)]">
            <SafeImg src={deal.imageUrl} alt={mainTitle} label={mainTitle} phFontSize={60} className="absolute inset-0 h-full w-full bg-[var(--surface2)] object-cover" />
            <span className="absolute left-3 top-3 rounded-[8px] bg-grad px-[9px] py-[7px] font-mono text-[10px] font-semibold leading-none tracking-[0.08em] text-[var(--accent-ink)] shadow-[0_0_16px_var(--accent-glow)]">
              {deal.status === "upcoming" ? "即将免费" : "限免 FREE"}
            </span>
            {worth ? (
              <span className="absolute right-3 top-3 img-chip rounded-[8px] px-[9px] py-[7px] font-mono text-[10px] leading-none line-through decoration-[var(--accent)] decoration-[1.5px]">
                原价 {worth}
              </span>
            ) : null}
          </div>
        ) : null}

        {deal.gallery.length > 0 ? (
          <div className="mt-3 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="官方截图">
            {deal.gallery.map((u, i) => (
              <button key={u} type="button" aria-label={`放大查看截图 ${i + 1}`} onClick={() => setLightbox(i)} className="aspect-[16/10] w-[148px] flex-none snap-start overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] sm:w-[200px]">
                <SafeImg src={thumbUrl(u)} alt={`${mainTitle} 官方截图 ${i + 1}`} label={mainTitle} phFontSize={28} className="h-full w-full bg-[var(--surface2)] object-cover" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
        ) : null}

        <p className="mt-5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--dim2)]">{metaLine}</p>
        <h1 className="mt-1.5 font-serif text-[24px] font-black leading-[1.35] text-[var(--text)]">{mainTitle}</h1>
        {enTitle ? <p className="mt-1 font-mono text-[11px] text-[var(--dim2)]">{enTitle}</p> : null}

        <div className="mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {deal.status === "upcoming" ? (
            <span className="font-serif text-xl font-bold text-[var(--text)]">{worth ? `原价 ${worth}` : "免费"}</span>
          ) : (
            <>
              <span className="font-serif text-xl font-bold text-[var(--free-ink)]">免费</span>
              {worth ? <s className="font-mono text-xs text-[var(--dim2)]">{worth}</s> : null}
            </>
          )}
          {/* App Store 限免：价格行右侧「获取」胶囊（同 App Store 的 GET 按钮样式），
              点击跳转 App Store 领取。h-7 与「免费」文字行高一致，中心偏差 0；
              仅 App Store 来源显示（Epic/Prime 有各自专属按钮）。 */}
          {deal.status === "active" && deal.claimUrl && deal.claimUrl.includes("apps.apple.com") ? (
            <a
              href={deal.claimUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`跳转 App Store 获取 ${mainTitle}`}
              className="ml-auto inline-flex h-7 shrink-0 self-center items-center justify-center rounded-full border px-3.5 text-xs font-bold tracking-[0.02em] transition active:translate-y-px"
              style={{ color: "var(--free-ink)", background: "var(--free-bg)", borderColor: "color-mix(in srgb, var(--free-ink) 35%, transparent)" }}
            >
              获取
            </a>
          ) : null}
          {deal.saved ? <span className="text-[13px] font-medium text-[var(--accent)]">★ 已收藏</span> : null}
          {deal.claimed ? <span className="text-[13px] font-medium text-[var(--free-ink)]">已领取</span> : null}
          {deal.hidden ? <span className="text-[13px] font-medium text-[var(--warn)]">不感兴趣</span> : null}
        </div>

        <dl className="mt-5 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm shadow-[var(--glass-hi)] backdrop-blur-md">
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">状态</dt>
            <dd className="text-right text-[var(--text)]">{deal.status === "upcoming" ? "即将开始" : deal.status === "expired" ? "已结束" : "可领取"}</dd>
          </div>
          {deal.status === "upcoming" && deal.publishedAt ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">开始时间</dt>
              <dd className="text-right text-[var(--text)]">{fmtDate(deal.publishedAt)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">到期</dt>
            <dd className={`text-right ${cd?.urgent ? "font-medium text-[var(--warn)]" : "text-[var(--text)]"}`}>
              {deal.endAt
                ? `${cd ? `${cd.text} · ` : ""}${fmtDate(deal.endAt)} 截止`
                : deal.externalId.startsWith("iosfree-")
                  ? "限时免费 · 恢复收费即下架"
                  : deal.gamePlatform === "prime"
                    ? "截止日待确认（官方未公布，以领取页为准）"
                    : "长期有效"}
            </dd>
          </div>
          {deal.publishedAt && deal.status !== "upcoming" ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">发布时间</dt>
              <dd className="text-right text-[var(--text)]">{fmtDate(deal.publishedAt)}</dd>
            </div>
          ) : null}
          {deal.usersCount != null && deal.usersCount > 0 ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">已领取</dt>
              <dd className="text-right text-[var(--text)]">{deal.usersCount.toLocaleString()} 人</dd>
            </div>
          ) : null}
          {deal.source ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">来源</dt>
              <dd className="text-right text-[var(--text)]">{deal.source}</dd>
            </div>
          ) : null}
          {deal.epicMobile ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">版本</dt>
              <dd className="text-right text-[var(--text)]">
                手游版 · {deal.mobilePlatforms.map((p) => (p === "android" ? "安卓" : "iOS")).join(" + ")}
                <span className="block text-xs text-[var(--dim2)]">与 PC 版是两个独立商品，别领错</span>
              </dd>
            </div>
          ) : null}
          {deal.regionLocked ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">地区</dt>
              <dd className="text-right font-medium text-[var(--warn)]">本周国区锁区，需外区 Epic 账号领取</dd>
            </div>
          ) : null}
        </dl>

        {/* 内购限免条目的曲线画的是「App 本体价格」，本体本来就免费，
            永远是一条「观测期内始终免费」的直线 —— 对用户没有信息量，
            这一块直接不显示。 */}
        {deal.externalId.startsWith("iosiap-") ? null : <AppPriceHistory deal={deal} />}

        {isIosFreeApp ? (
          <AppStoreProfile
            trackId={iosTrackId}
            country={iosCountry}
            introZh={deal.aboutZh?.trim() || deal.descriptionZh?.trim() || ""}
            fallbackImages={deal.gallery}
          />
        ) : null}

        {intro && !isIosFreeApp ? <TranslatedIntro text={intro} heading={introHeading} /> : null}

        {desc && desc !== intro && !isIosFreeApp ? <TranslatedIntro text={desc} heading="简介" /> : null}

        {instructions ? (
          <section className="mt-6">
            <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">领取方式</h2>
            <p className="mt-2 whitespace-pre-line text-sm leading-[1.7] text-[var(--dim)]">{instructions}</p>
          </section>
        ) : null}

        <div className="mt-8 grid gap-3">
          {nativeEpicClaim ? (
            <button
              type="button"
              aria-label={`一键入库 ${mainTitle}（自动领取本体与免费附加内容）`}
              onClick={() => { setClaimNote(null); openEpicClaimNative(epicClaimOffers); }}
              className="cta-hard flex items-center justify-center gap-2 rounded-[14px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-[13px] text-center text-[15px] font-bold text-[var(--accent)]"
            >
              ⚡ 一键入库{epicClaimOffers.length > 1 ? `（${epicClaimOffers.length} 项含免费附加内容）` : ""}
            </button>
          ) : null}
          {claimNote ? (
            <p className="text-center text-xs font-medium leading-relaxed text-[var(--accent)]">{claimNote}</p>
          ) : null}
          {deal.status === "upcoming" ? (
            <span className="rounded-[14px] bg-[var(--surface2)] px-4 py-3.5 text-center text-[15px] font-medium text-[var(--dim)]">未开始</span>
          ) : nativeEpicClaim ? (
            <button
              type="button"
              aria-label={`去领取 ${mainTitle}（App 内结算，无需下载 Epic 客户端）`}
              onClick={() => { setClaimNote(null); openEpicClaimNative(epicClaimOffers); }}
              className="cta-hard flex items-center justify-center gap-3 rounded-[14px] bg-grad px-4 py-[13px] text-center text-[15px] font-bold tracking-[0.04em] text-[var(--accent-ink)]"
            >
              去领取 <span aria-hidden="true" className="font-mono text-base">→</span>
            </button>
          ) : deal.claimUrl ? (
            <a
              href={deal.claimUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`去领取 ${mainTitle}`}
              className="cta-hard flex items-center justify-center gap-3 rounded-[14px] bg-grad px-4 py-[13px] text-center text-[15px] font-bold tracking-[0.04em] text-[var(--accent-ink)]"
            >
              去领取 <span aria-hidden="true" className="font-mono text-base">→</span>
            </a>
          ) : (
            <span className="rounded-[14px] bg-[var(--surface2)] px-4 py-3.5 text-center text-[15px] font-medium text-[var(--dim)]">
              {deal.source.includes("Epic") ? "Epic 商城领取" : "来源平台领取"}
            </span>
          )}
          {purchaseMain && deal.claimUrl && !nativeEpicClaim ? (
            <a
              href={epicSignInUrl()}
              target="_blank"
              rel="noreferrer"
              aria-label="先登录 Epic 账号，登录态留在浏览器"
              className="flex h-[46px] items-center justify-center gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] text-sm font-bold text-[var(--text)] backdrop-blur-md"
            >
              ① 登录 Epic（登录后回来点「去领取」）
            </a>
          ) : null}
          {deal.gamePlatform === "prime" ? (
            <p className="text-center text-xs leading-relaxed text-[var(--dim2)]">领取需 Amazon Prime 会员 · 点「去领取」直达官方领取页，按标注渠道兑换入库</p>
          ) : null}
          {deal.status === "active" && purchaseMain ? (
            <>
              <p className="text-center text-xs leading-relaxed text-[var(--dim2)]">
                {mobileDeal && deal.epicOffers.length > 1
                  ? "「去领取」是 Epic 官方 0 元结算页，一条链接带上安卓 + iOS 两端；只想领一端用下面两个按钮"
                  : "「去领取」是 Epic 官方 0 元结算页，核对金额为 0 后点「下订单」即领完"}
              </p>
              <p className="text-center text-xs font-medium leading-relaxed text-[var(--warn)]">
                {nativeEpicClaim
                  ? "在 App 内结算，无需下载 Epic 客户端；若尚未登录，领取页会引导你在页面内登录并自动继续。"
                  : EPIC_LOGIN_HOP_NOTE}
              </p>
              {mobileDeal && deal.epicOffers.length > 1 ? (
                <div className="flex gap-2.5">
                  {deal.epicOffers.map((o) => {
                    const oneOffer = parseClaimOffers([o.purchaseUrl], mainTitle);
                    const label = `只领${o.platform === "android" ? "安卓" : "iOS"}版`;
                    if (nativeEpicClaim && oneOffer.length > 0) {
                      return (
                        <button
                          key={o.platform}
                          type="button"
                          aria-label={`${label} ${mainTitle}（App 内结算）`}
                          onClick={() => { setClaimNote(null); openEpicClaimNative(oneOffer); }}
                          className="flex h-11 flex-1 items-center justify-center rounded-[14px] border border-[var(--border)] bg-[var(--surface)] text-sm font-bold text-[var(--text)] backdrop-blur-md"
                        >
                          {label}
                        </button>
                      );
                    }
                    return (
                      <a
                        key={o.platform}
                        href={o.purchaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${label} ${mainTitle}`}
                        className="flex h-11 flex-1 items-center justify-center rounded-[14px] border border-[var(--border)] bg-[var(--surface)] text-sm font-bold text-[var(--text)] backdrop-blur-md"
                      >
                        {label}
                      </a>
                    );
                  })}
                </div>
              ) : null}
            </>
          ) : null}
          {(deal.gamePlatform === "epic" || purchaseMain) && deal.epicOffers.length > 0 && deal.epicOffers[0]?.productUrl ? (
            <a
              href={deal.epicOffers[0].productUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`查看商品页 ${mainTitle}`}
              className="text-center text-xs font-medium leading-relaxed text-[var(--accent)]"
            >
              打不开下单页？去 Epic 商品页领取 →
            </a>
          ) : null}
          {onQueueClaim && deal.status === "active" && deal.gamePlatform !== "prime" && (deal.tags.includes("game") || deal.tags.includes("dlc")) ? (
            deal.inLibrary ? (
              <span className="rounded-[14px] bg-[var(--free-bg)] px-4 py-3.5 text-center text-[15px] font-bold text-[var(--free-ink)]">已在游戏库</span>
            ) : (
              <button
                type="button"
                aria-label={`去官方领取 ${mainTitle}（排队验库）`}
                onClick={() => onQueueClaim(deal)}
                className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-center text-[15px] font-bold text-[var(--text)] backdrop-blur-md"
              >
                去官方领取（排队验库）
              </button>
            )
          ) : null}
          <div className="flex gap-2.5">
            <button type="button" aria-label={deal.saved ? `取消收藏 ${mainTitle}` : `收藏 ${mainTitle}`} aria-pressed={deal.saved} onClick={() => mark.mutate("saved")} className={toggleCls(deal.saved)}>
              {deal.saved ? "★ 已收藏" : "☆ 收藏"}
            </button>
            <button type="button" aria-label={deal.claimed ? `取消已领 ${mainTitle}` : `标记已领 ${mainTitle}`} aria-pressed={deal.claimed} onClick={() => mark.mutate("claimed")} className={toggleCls(deal.claimed)}>
              {deal.claimed ? "已领取" : "标记已领"}
            </button>
            <button
              type="button"
              aria-label={deal.hidden ? `取消不感兴趣 ${mainTitle}` : `标记不感兴趣 ${mainTitle}`}
              aria-pressed={deal.hidden}
              onClick={() => mark.mutate("hidden")}
              className={`h-11 flex-1 rounded-[14px] border text-sm font-medium backdrop-blur-md transition-colors ${deal.hidden ? "border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"}`}
            >
              {deal.hidden ? "恢复显示" : "不感兴趣"}
            </button>
          </div>
          {deal.isCustom ? (
            <button type="button" aria-label={`删除 ${mainTitle}`} disabled={del.isPending} onClick={() => del.mutate()} className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm font-medium text-[var(--warn)] disabled:opacity-50">
              {del.isPending ? "删除中…" : "删除这条"}
            </button>
          ) : null}
        </div>
      </div>

      {lightbox != null && deal.gallery[lightbox] ? (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/95" role="dialog" aria-modal="true" aria-label="截图大图">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="font-mono text-sm text-white/70">{lightbox + 1} / {deal.gallery.length}</span>
            <button type="button" aria-label="关闭大图" onClick={() => setLightbox(null)} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-base text-white">✕</button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center px-2">
            <SafeImg src={deal.gallery[lightbox]} alt={`${mainTitle} 官方截图 ${lightbox + 1}`} label={mainTitle} phFontSize={40} className="max-h-full max-w-full rounded-lg object-contain" />
          </div>
          {deal.gallery.length > 1 ? (
            <div className="flex items-center justify-center gap-3 py-5">
              <button type="button" aria-label="上一张截图" onClick={() => setLightbox((lightbox - 1 + deal.gallery.length) % deal.gallery.length)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-xl text-white">‹</button>
              <button type="button" aria-label="下一张截图" onClick={() => setLightbox((lightbox + 1) % deal.gallery.length)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-xl text-white">›</button>
            </div>
          ) : (
            <div className="py-5" />
          )}
        </div>
      ) : null}
    </div>
  );
}

// ---------- add form ----------

function AddForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<"game" | "ios" | "cloud" | "ai" | "dlc" | "other">("other");
  const [url, setUrl] = useState("");
  const [worth, setWorth] = useState("");
  const [endDate, setEndDate] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () =>
      api.addCustomDeal({
        title: title.trim(),
        category,
        claimUrl: url.trim() ? url.trim() : undefined,
        worthCents: worth.trim() ? Math.round(parseFloat(worth) * 100) : null,
        endDate: endDate ? endDate : null,
        note: note.trim() ? note.trim() : undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "添加失败"),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError("先填个标题");
      return;
    }
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
      setError("链接要以 http:// 或 https:// 开头");
      return;
    }
    add.mutate();
  }

  const inputCls = "w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-sm text-[var(--text)] outline-none backdrop-blur-md focus:border-[var(--accent)]";
  return (
    <form onSubmit={submit} className="rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-5">
      <h2 className="font-serif text-base font-bold text-[var(--text)]">添加羊毛</h2>
      <div className="mt-4 grid gap-3.5">
        <div>
          <label htmlFor="add-title" className="text-xs font-medium text-[var(--dim)]">标题 *</label>
          <input id="add-title" aria-label="标题" className={`${inputCls} mt-1`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：某某云新用户免费 3 个月" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="add-cat" className="text-xs font-medium text-[var(--dim)]">分类</label>
            <select id="add-cat" aria-label="分类" className={`${inputCls} mt-1`} value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
              <option value="game">游戏</option>
              <option value="ios">iOS 应用</option>
              <option value="cloud">云服务</option>
              <option value="ai">AI 额度</option>
              <option value="dlc">DLC / 道具</option>
              <option value="other">其他</option>
            </select>
          </div>
          <div>
            <label htmlFor="add-worth" className="text-xs font-medium text-[var(--dim)]">原价（美元，可空）</label>
            <input id="add-worth" aria-label="原价美元" className={`${inputCls} mt-1`} inputMode="decimal" value={worth} onChange={(e) => setWorth(e.target.value)} placeholder="如 9.99" />
          </div>
        </div>
        <div>
          <label htmlFor="add-url" className="text-xs font-medium text-[var(--dim)]">领取链接</label>
          <input id="add-url" aria-label="领取链接" className={`${inputCls} mt-1`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="add-end" className="text-xs font-medium text-[var(--dim)]">截止日期（可空）</label>
            <input id="add-end" aria-label="截止日期" type="date" className={`${inputCls} mt-1`} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <div>
            <label htmlFor="add-note" className="text-xs font-medium text-[var(--dim)]">备注</label>
            <input id="add-note" aria-label="备注" className={`${inputCls} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="领取条件、注意事项…" />
          </div>
        </div>
        {error ? <p className="text-xs font-medium text-[var(--warn)]">{error}</p> : null}
        <div className="flex gap-2 pt-1">
          <button type="submit" disabled={add.isPending} className="flex-1 rounded-[14px] bg-grad px-3 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50">
            {add.isPending ? "添加中…" : "添加"}
          </button>
          <button type="button" onClick={onDone} className="border border-[var(--border)] px-5 py-2.5 text-sm font-medium text-[var(--dim)]">取消</button>
        </div>
      </div>
    </form>
  );
}

// ---------- today page (masthead / brief / inner tabs) ----------

function InnerTabs({
  tab,
  setTab,
  counts,
}: {
  tab: InnerTab;
  setTab: (t: InnerTab) => void;
  counts: { today: number; all: number; claimed: number };
}) {
  const defs: { key: InnerTab; label: string; count: number }[] = [
    { key: "today", label: "今日可领", count: counts.today },
    { key: "all", label: "全部羊毛", count: counts.all },
    { key: "claimed", label: "已领取", count: counts.claimed },
  ];
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [ink, setInk] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const idx = defs.findIndex((d) => d.key === tab);
    const el = btnRefs.current[idx];
    if (el) setInk({ left: el.offsetLeft, width: el.offsetWidth });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, counts.today, counts.all, counts.claimed]);
  return (
    <nav aria-label="今日页选项卡" className="relative flex gap-[22px] border-b border-[var(--border)]">
      {defs.map((d, i) => (
        <button
          key={d.key}
          ref={(el) => {
            btnRefs.current[i] = el;
          }}
          type="button"
          aria-pressed={tab === d.key}
          aria-label={`${d.label}，共 ${d.count} 条`}
          onClick={() => setTab(d.key)}
          className={`relative whitespace-nowrap pb-[13px] text-[13px] leading-none transition-colors ${tab === d.key ? "font-bold text-[var(--text)]" : "font-medium text-[var(--dim2)]"}`}
        >
          {d.label}
          <em className={`ml-[5px] font-mono text-[10px] not-italic ${tab === d.key ? "text-[var(--accent)]" : "text-[var(--dim2)]"}`}>{d.count}</em>
        </button>
      ))}
      <span
        aria-hidden="true"
        className="absolute -bottom-px left-0 h-[2.5px] bg-grad transition-all duration-300"
        style={{ width: ink.width, transform: `translateX(${ink.left}px)` }}
      />
    </nav>
  );
}

type TodayProps = {
  deals: Deal[];
  now: number;
  onOpen: (d: Deal) => void;
  innerTab: InnerTab;
  setInnerTab: (t: InnerTab) => void;
  onlySaved: boolean;
  setOnlySaved: (v: boolean | ((p: boolean) => boolean)) => void;
  showAdd: boolean;
  setShowAdd: (v: boolean | ((p: boolean) => boolean)) => void;
  hideClaimed: boolean;
  setHideClaimed: (v: boolean) => void;
  hideHidden: boolean;
  setHideHidden: (v: boolean) => void;
  authToken?: string;
  theme: UiTheme;
  onToggleTheme: () => void;
};

function TodayPage(p: TodayProps) {
  const [unclaimedOnly, setUnclaimedOnly] = useState(false);
  const [category, setCategory] = useState<string>("all");
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const deferredSearch = useDeferredValue(search);
  const [sort, setSort] = useState<SortKey>("expiry");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // 报头「羊毛日报」支持双击改字：标题只存本机，不跟账号走。
  // 移动端 WKWebView 不保证派发 dblclick，所以另做一次轻量的双 tap 判定。
  const MASTHEAD_DEFAULT = "羊毛日报";
  const [mastheadTitle, setMastheadTitle] = useState<string>(() => {
    try { return localStorage.getItem("fgame-masthead-title") || MASTHEAD_DEFAULT; }
    catch { return MASTHEAD_DEFAULT; }
  });
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleCancelRef = useRef(false);
  const lastTitleTapRef = useRef(0);
  const startEditTitle = () => {
    titleCancelRef.current = false;
    setTitleDraft(mastheadTitle);
    setEditingTitle(true);
  };
  const commitTitle = () => {
    if (titleCancelRef.current) {
      titleCancelRef.current = false;
      setEditingTitle(false);
      return;
    }
    const next = titleDraft.trim().slice(0, 12) || MASTHEAD_DEFAULT;
    setMastheadTitle(next);
    try { localStorage.setItem("fgame-masthead-title", next); } catch { /* 隐私模式忽略 */ }
    setEditingTitle(false);
  };
  useEffect(() => {
    if (!editingTitle) return;
    const el = titleInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [editingTitle]);
  const onTitleDoubleTap = () => {
    const now = Date.now();
    if (now - lastTitleTapRef.current < 340) {
      lastTitleTapRef.current = 0;
      startEditTitle();
    } else {
      lastTitleTapRef.current = now;
    }
  };

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [category, deferredSearch, sort, p.onlySaved, p.hideClaimed, p.hideHidden]);

  const { deals, now } = p;
  const hiddenCount = useMemo(() => deals.filter((d) => d.hidden).length, [deals]);
  const claimedCount = useMemo(() => deals.filter((d) => d.claimed).length, [deals]);

  const applyHide = useMemo(
    () => (list: Deal[]) => list.filter((d) => (!p.hideClaimed || !d.claimed) && (!p.hideHidden || !d.hidden)),
    [p.hideClaimed, p.hideHidden],
  );

  const focus = useMemo(() => {
    const pool = applyHide(deals);
    const active = pool.filter((d) => d.status === "active");
    const epicActive = active.filter((d) => d.externalId.startsWith("epic-"));
    const todayRef = new Date(now);
    const expiringSoon = active
      .filter((d) => !d.externalId.startsWith("epic-") && endsWithin(d.endAt, now, 48))
      .sort((a, b) => new Date(a.endAt ?? 0).getTime() - new Date(b.endAt ?? 0).getTime());
    const publishedToday = active
      .filter((d) => !d.externalId.startsWith("epic-") && isSameLocalDay(d.publishedAt, todayRef))
      .sort((a, b) => new Date(b.publishedAt ?? 0).getTime() - new Date(a.publishedAt ?? 0).getTime());
    const latest = [...active]
      .filter((d) => !d.externalId.startsWith("epic-"))
      .sort((a, b) => new Date(b.publishedAt ?? 0).getTime() - new Date(a.publishedAt ?? 0).getTime())
      .slice(0, 6);
    const ordered: Deal[] = [];
    const seen = new Set<number>();
    for (const d of [...epicActive, ...expiringSoon.slice(0, 8), ...(publishedToday.length ? publishedToday.slice(0, 8) : latest)]) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      ordered.push(d);
    }
    const upcoming = pool.filter((d) => d.externalId.startsWith("epic-") && d.status === "upcoming");
    return { ordered, upcoming };
  }, [deals, now, applyHide]);

  const visibleFocus = useMemo(
    () => (unclaimedOnly ? focus.ordered.filter((d) => !d.claimed) : focus.ordered),
    [focus, unclaimedOnly],
  );
  const focusClaimed = useMemo(() => focus.ordered.filter((d) => d.claimed).length, [focus]);
  const hero = visibleFocus[0] ?? null;
  const restFocus = visibleFocus.slice(1);

  const visibleAll = useMemo(() => {
    let list = [...deals];
    if (category !== "all") list = list.filter((d) => d.tags.includes(category));
    if (p.onlySaved) list = list.filter((d) => d.saved);
    list = applyHide(list);
    const q = deferredSearch.trim().toLowerCase();
    if (q) list = list.filter((d) => `${d.title} ${d.titleZh ?? ""} ${d.description} ${d.descriptionZh ?? ""} ${d.platform} ${platformZh(d.platform)} ${d.source}`.toLowerCase().includes(q));
    if (sort === "expiry") {
      list.sort((a, b) => {
        if (!a.endAt && !b.endAt) return 0;
        if (!a.endAt) return 1;
        if (!b.endAt) return -1;
        return new Date(a.endAt).getTime() - new Date(b.endAt).getTime();
      });
    } else if (sort === "newest") {
      list.sort((a, b) => new Date(b.publishedAt ?? 0).getTime() - new Date(a.publishedAt ?? 0).getTime());
    } else {
      list.sort((a, b) => (b.worthCents ?? 0) - (a.worthCents ?? 0));
    }
    return list;
  }, [deals, category, p.onlySaved, applyHide, deferredSearch, sort]);

  const pagedAll = useMemo(() => visibleAll.slice(0, visibleCount), [visibleAll, visibleCount]);

  const claimedList = useMemo(
    () =>
      deals
        .filter((d) => d.claimed && (!p.hideHidden || !d.hidden))
        .sort((a, b) => new Date(b.publishedAt ?? 0).getTime() - new Date(a.publishedAt ?? 0).getTime()),
    [deals, p.hideHidden],
  );

  const todayDate = new Date(now);
  const dayOfYear = Math.floor((Date.UTC(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()) - Date.UTC(todayDate.getFullYear(), 0, 0)) / 86400000);
  const weekEn = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][todayDate.getDay()] ?? "";
  const dateLine = `${todayDate.getFullYear()}.${String(todayDate.getMonth() + 1).padStart(2, "0")}.${String(todayDate.getDate()).padStart(2, "0")} / ${weekEn}`;
  const filtersOn = unclaimedOnly || p.hideClaimed || p.hideHidden;
  const resetFilters = () => {
    setUnclaimedOnly(false);
    p.setHideClaimed(false);
    p.setHideHidden(false);
  };

  return (
    <div>
      {/* masthead */}
      <header>
        <div className="flex items-center justify-between pb-2 pt-3.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.12em] text-[var(--dim2)]">
          <span>
            VOL.{String(dayOfYear).padStart(3, "0")} <span className="text-[var(--accent)]">●</span> 每日限免情报
          </span>
          <span>{dateLine}</span>
        </div>
        <div className="flex items-end justify-between gap-2.5">
          <div className="flex flex-col gap-2">
            {editingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                value={titleDraft}
                maxLength={12}
                aria-label="编辑日报标题"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitTitle();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    titleCancelRef.current = true;
                    setEditingTitle(false);
                  }
                }}
                className="grad-text w-[min(58vw,220px)] border-b border-[var(--accent)] bg-transparent font-serif text-[34px] font-semibold leading-none tracking-[0.04em] outline-none"
              />
            ) : (
              <h1
                onDoubleClick={startEditTitle}
                onTouchEnd={onTitleDoubleTap}
                title="双击编辑标题"
                className="grad-text cursor-text select-none font-serif text-[34px] font-semibold leading-none tracking-[0.04em] [-webkit-touch-callout:none]"
              >
                {mastheadTitle}
              </h1>
            )}
            <span className="whitespace-nowrap font-mono text-[9px] font-semibold tracking-[0.2em] text-[var(--dim2)]">FREE GAME DAILY</span>
          </div>
          <ThemeToggleButton theme={p.theme} onToggle={p.onToggleTheme} />
        </div>
        <div className="double-rule mt-4" aria-hidden="true" />
        <div className="flex justify-between pt-1.5 font-mono text-[9px] font-medium uppercase leading-none tracking-[0.16em] text-[var(--dim2)]">
          <span>今日战报 / TODAY'S BRIEF</span>
        </div>
      </header>

      {/* brief */}
      <section aria-label="今日战报" className="flex items-center gap-4 pb-[18px] pt-5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grad-text font-num text-[58px] font-light leading-[0.82]">{String(focus.ordered.length).padStart(2, "0")}</span>
          <span>
            <b className="mb-1 block text-[13px] font-bold leading-[1.3] text-[var(--text)]">今日可领</b>
            <span className="block whitespace-nowrap font-mono text-[10px] leading-[1.4] text-[var(--dim2)]">待领 {focus.ordered.length - focusClaimed} 款</span>
          </span>
        </div>
        <div aria-hidden="true" className="h-[42px] w-px flex-none bg-[var(--border)]" />
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grad-text-mint font-num text-[58px] font-light leading-[0.82]">{deals.length}</span>
          <span>
            <b className="mb-1 block text-[13px] font-bold leading-[1.3] text-[var(--text)]">全部羊毛</b>
            <span className="block whitespace-nowrap font-mono text-[10px] leading-[1.4] text-[var(--dim2)]">持续收录中</span>
          </span>
        </div>
      </section>
      <div className="relative mb-[18px] h-1 overflow-hidden rounded-full bg-[var(--seg-track)]" role="progressbar" aria-label="今日领取进度" aria-valuenow={focusClaimed} aria-valuemax={Math.max(1, focus.ordered.length)}>
        <i className="absolute inset-y-0 left-0 bg-grad transition-all duration-500" style={{ width: `${focus.ordered.length ? (focusClaimed / focus.ordered.length) * 100 : 0}%` }} />
      </div>
      <div className="-mt-3 mb-5 flex justify-between font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.1em] text-[var(--dim2)]">
        <span>领取进度 / CLAIMED</span>
        <em className="not-italic text-[var(--accent)]">{focusClaimed} / {focus.ordered.length}</em>
      </div>

      <InnerTabs tab={p.innerTab} setTab={p.setInnerTab} counts={{ today: focus.ordered.length, all: deals.length, claimed: claimedCount }} />

      {p.innerTab !== "claimed" ? (
        <ChipsRow label="筛选">
          <Chip active={!filtersOn} onClick={resetFilters} label="全部" ariaLabel="显示全部（清除筛选）" />
          <Chip active={unclaimedOnly} onClick={() => setUnclaimedOnly((v) => !v)} label="未领取" ariaLabel="只看未领取" />
          <Chip active={p.hideClaimed} onClick={() => p.setHideClaimed(!p.hideClaimed)} label="隐藏已领" count={claimedCount} ariaLabel="隐藏已领取" />
          <Chip active={p.hideHidden} onClick={() => p.setHideHidden(!p.hideHidden)} label="不感兴趣" count={hiddenCount} ariaLabel="隐藏不感兴趣" />
          <button type="button" aria-label="重置筛选" onClick={resetFilters} className="flex flex-none items-center gap-1 whitespace-nowrap px-1.5 font-mono text-[10px] font-medium tracking-[0.06em] text-[var(--dim2)]">
            <span aria-hidden="true" className="text-[13px]">↺</span> 重置
          </button>
          {p.innerTab === "all" ? (
            <button
              type="button"
              aria-expanded={p.showAdd}
              aria-label="添加一条羊毛"
              onClick={() => p.setShowAdd(!p.showAdd)}
              className={`flex-none whitespace-nowrap rounded-full border px-3 py-[7px] text-[11px] font-medium leading-none ${p.showAdd ? "border-transparent bg-grad font-bold text-[var(--accent-ink)]" : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim)]"}`}
            >
              ＋ 添加羊毛
            </button>
          ) : null}
        </ChipsRow>
      ) : null}

      {p.innerTab === "today" ? (
        <>
          {hero ? (
            <>
              <SectionHead no="01" title="今日主推" en="EDITOR'S PICK" />
              <HeroCard deal={hero} now={now} onOpen={p.onOpen} />
            </>
          ) : null}
          <SectionHead no="02" title="最近上新" en="NEW ARRIVALS" />
          {restFocus.length > 0 ? (
            <div className="flex flex-col gap-[9px]">
              {restFocus.map((d) => (
                <MiniRow key={d.id} deal={d} now={now} onOpen={p.onOpen} />
              ))}
            </div>
          ) : hero ? null : (
            <EmptyNote title="今日暂无可领" sub="换个筛选条件，或到「全部羊毛」里看看。" />
          )}
          {focus.upcoming.length > 0 ? (
            <>
              <SectionHead no="03" title="下期预告" en="COMING UP" />
              <div className="flex flex-col gap-[9px]">
                {focus.upcoming.map((d) => (
                  <MiniRow key={d.id} deal={d} now={now} onOpen={p.onOpen} />
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : p.innerTab === "all" ? (
        <>
          <div className="flex flex-wrap gap-[7px] pt-3" role="group" aria-label="分类筛选">
            {CATEGORIES.map((c) => (
              <Chip key={c.key} active={category === c.key} onClick={() => setCategory(c.key)} label={c.label} ariaLabel={`分类 ${c.label}`} />
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <div className="relative min-w-0 flex-1">
              <input
                ref={searchRef}
                aria-label="搜索羊毛"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索"
                className="w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] py-2.5 pl-3.5 pr-10 text-sm text-[var(--text)] outline-none backdrop-blur-md focus:border-[var(--accent)]"
              />
              {search ? (
                <SearchClearButton
                  onClear={() => {
                    setSearch("");
                    searchRef.current?.focus();
                  }}
                />
              ) : null}
            </div>
            <select aria-label="排序方式" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="shrink-0 rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-2.5 py-2.5 text-[13px] font-medium text-[var(--text)] backdrop-blur-md">
              <option value="expiry">即将过期</option>
              <option value="newest">最新发布</option>
              <option value="worth">价值最高</option>
            </select>
            <Chip active={p.onlySaved} onClick={() => p.setOnlySaved(!p.onlySaved)} label="只看收藏" ariaLabel="只看我的收藏" />
          </div>
          {p.showAdd ? (
            <div className="mt-4">
              <AddForm onDone={() => p.setShowAdd(false)} />
            </div>
          ) : null}
          <div className="mt-5">
            {visibleAll.length === 0 ? (
              <EmptyNote
                title="没有符合条件的条目"
                sub={p.hideClaimed || p.hideHidden ? "有些条目被隐藏开关挡住了。" : undefined}
              />
            ) : (
              <>
                <div className="flex flex-col gap-[9px]">
                  {pagedAll.map((d) => (
                    <MiniRow key={d.id} deal={d} now={now} onOpen={p.onOpen} />
                  ))}
                </div>
                {visibleAll.length > pagedAll.length ? (
                  <button type="button" aria-label="加载更多羊毛" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)} className="mt-4 w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm font-medium text-[var(--text)] backdrop-blur-md">
                    加载更多（还剩 {visibleAll.length - pagedAll.length} 条）
                  </button>
                ) : null}
              </>
            )}
          </div>
        </>
      ) : (
        <div className="mt-5">
          {claimedList.length === 0 ? (
            <EmptyNote title="还没有领取记录" sub="在详情页点「标记已领」后会出现在这里。" />
          ) : (
            <div className="flex flex-col gap-[9px]">
              {claimedList.map((d) => (
                <MiniRow key={d.id} deal={d} now={now} onOpen={p.onOpen} />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-8 flex justify-between border-t border-[var(--border)] pt-3 font-mono text-[9px] font-medium uppercase leading-none tracking-[0.16em] text-[var(--dim2)]">
        <span>END OF ISSUE · VOL.{String(dayOfYear).padStart(3, "0")}</span>
        <span>每日更新</span>
      </div>
    </div>
  );
}

// ---------- apps page ----------

function PriceRow({
  app,
  watched,
  onToggleWatch,
  onOpen,
}: {
  app: AppPrice;
  /** 降价行的关注存在本机（trackId 列表），不依赖它有没有关联 deal。 */
  watched?: boolean;
  onToggleWatch?: (app: AppPrice) => void;
  /** 点整行进站内详情页（价格曲线 + 官方资料），不再直接跳 App Store。 */
  onOpen: (app: AppPrice) => void;
}) {
  const inner = (
    <>
      {app.iconUrl ? (
        <SafeImg src={app.iconUrl} alt="" label={app.name} phFontSize={22} className="h-[54px] w-[54px] flex-none rounded-[12px] border border-[var(--border)] bg-[var(--surface2)] object-cover" loading="lazy" decoding="async" />
      ) : (
        <div aria-hidden="true" className="flex h-[54px] w-[54px] flex-none items-center justify-center rounded-[12px] bg-[var(--surface2)] font-serif text-xl font-bold text-[var(--dim)]">
          {(app.name.trim()[0] ?? "A").toUpperCase()}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-[13px] font-bold leading-[1.3] text-[var(--text)]">{app.name}</h4>
        <p className="mt-1 font-mono text-[9.5px] uppercase tracking-[0.03em] text-[var(--dim2)]">APP STORE · 美区价格</p>
        <div className="mt-1.5 flex items-baseline gap-[7px]">
          <b className={`text-xs font-bold ${app.currentCents === 0 ? "text-[var(--free-ink)]" : "text-[var(--text)]"}`}>{priceText(app.currentCents, app.currency)}</b>
          {app.isDrop ? (
            <>
              <s className="font-mono text-[10px] text-[var(--dim2)]">{priceText(app.wasCents, app.currency)}</s>
              <span className="font-mono text-[10px] font-semibold text-[var(--accent)]">-{app.dropPct}%</span>
            </>
          ) : (
            <span className="font-mono text-[9.5px] text-[var(--dim2)]">自 {app.firstSnapshotDate} 起记录</span>
          )}
        </div>
      </div>
      {/* 有星标时尾部只留一个动作，免得「→ ☆」两个符号挤在一起。 */}
      {onToggleWatch ? null : (
        <span aria-hidden="true" className="flex-none font-mono text-sm text-[var(--dim2)]">→</span>
      )}
      {onToggleWatch ? (
        <button
          type="button"
          aria-label={watched ? `取消关注 ${app.name}` : `关注 ${app.name}`}
          aria-pressed={watched}
          onClick={(e) => {
            e.stopPropagation();
            onToggleWatch(app);
          }}
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-full border text-[16px] leading-none transition-colors ${
            watched
              ? "border-transparent bg-grad text-[var(--accent-ink)]"
              : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim2)]"
          }`}
        >
          {watched ? "★" : "☆"}
        </button>
      ) : null}
    </>
  );
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`查看降价详情：${app.name}`}
      data-drop-row
      onClick={() => onOpen(app)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(app);
        }
      }}
      className="flex w-full cursor-pointer items-center gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-[9px] text-left shadow-[var(--glass-hi)] backdrop-blur-md"
    >
      {inner}
    </div>
  );
}

/**
 * 降价条目详情：先给站内的价格曲线与官方资料，再由用户决定去 App Store
 * 还是加关注。没关联 deal 的降价行原先点一下就直接跳商店，站内看不到
 * 任何依据，也和榜单 / Arcade 的交互不一致。
 */
function DropDetail({
  app,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  app: AppPrice;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 价格快照和「历史限免」曲线同一个数据源：按 trackId 取每日实测价。
  const history = useQuery({
    queryKey: ["freeHistory"],
    queryFn: () => api.freeHistory({}),
    staleTime: 30 * 60_000,
  });
  const rec = history.data?.apps.find((a) => a.trackId === app.trackId);
  const dev = useAppStoreDeveloper(app.trackId, "us");
  const points: PricePoint[] = (rec?.points ?? []).map((p) => ({ date: p.date, cents: p.cents }));
  const rows: [string, string][] = [
    ["当前价格", priceText(app.currentCents, app.currency)],
    ["历史最高", priceText(app.wasCents, app.currency)],
    ["降幅", app.isDrop ? `-${app.dropPct}%` : "较记录高点未降"],
    ["首次记录", app.firstSnapshotDate],
    ["最近核验", app.lastCheckedAt.slice(0, 10)],
  ];

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`降价详情：${app.name}`}
      data-drop-detail
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回降价列表"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">APP STORE · PRICE DROP</span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {app.iconUrl ? (
            <img src={app.iconUrl} alt="" className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover" />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(app.name.trim()[0] ?? "A").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            {app.isDrop ? (
              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">PRICE DROP · -{app.dropPct}%</div>
            ) : (
              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--dim2)]">PRICE WATCH</div>
            )}
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{app.name}</h1>
            <div className="mt-1.5 flex items-baseline gap-2">
              <b className={`text-[17px] font-bold ${app.currentCents === 0 ? "text-[var(--free-ink)]" : "text-[var(--text)]"}`}>
                {priceText(app.currentCents, app.currency)}
              </b>
              {app.isDrop ? (
                <s className="font-mono text-[12px] text-[var(--dim2)]">{priceText(app.wasCents, app.currency)}</s>
              ) : null}
            </div>
          </div>
          <AppStoreGetFollow
            getLabel={app.currentCents === 0 ? "获取" : priceText(app.currentCents, app.currency)}
            storeUrl={app.storeUrl}
            watched={watched}
            onToggleWatch={onToggleWatch}
          />
        </div>

        <DeveloperLink name={dev?.artistName ?? null} artistId={dev?.artistId ?? null} onOpen={onOpenDeveloper} />

        <section className="mt-6" data-drop-chart>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">价格曲线</h2>
            <span className="font-mono text-[9px] text-[var(--dim2)]">APP STORE · 美区实测</span>
          </div>
          <div className="mt-2 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[var(--glass-hi)]">
            {history.isPending ? (
              <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取历史价格…</p>
            ) : points.length >= 2 ? (
              <PriceChart points={points} currency={app.currency} name={app.name} />
            ) : (
              <p className="py-10 text-center text-sm text-[var(--dim)]">这款应用的每日快照还不够画曲线，几天后会自动补上。</p>
            )}
          </div>
          <dl className="mt-3 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
                <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 font-mono text-[9px] leading-[1.7] text-[var(--dim2)]">
            价格由本站每天调用 Apple 官方 Lookup 记录一次（美区），现价低于记录到的最高价才标为降价；不是实时行情，下单前以 App Store 显示为准。
          </p>
        </section>

        <AppStoreProfile trackId={app.trackId} country="us" />
      </div>
    </div>,
    document.body,
  );
}

/**
 * 全库搜索结果详情：在站内先看图标、价格、评分与 App Store 官方介绍
 * （截图 + 详细介绍 + 中文翻译），再点底部按钮去商店下载。搜索出来的
 * 应用和游戏都走这一个详情层，不再整行直接跳转 store。
 */
function StoreDetail({
  app,
  country,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  app: StoreApp;
  country: string;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const dev = useAppStoreDeveloper(app.trackId, country);
  // 全库搜索详情也支持「各区价格对比」：本体价 + 内购起价，点某区可进该区详情。
  const [regionRow, setRegionRow] = useState<RegionPriceRow | null>(null);
  // 外区价格要折成人民币做参照；国区本身就是 ¥，和榜单详情同一口径。
  const rates = useCnyRates(true);

  const rows: [string, string][] = [
    ["当前价格", app.price === 0 ? "免费" : app.formattedPrice],
    ["类别", app.genre || "—"],
  ];
  if (app.rating != null && app.rating > 0) {
    const count = app.ratingCount ? ` · ${app.ratingCount} 个评分` : "";
    rows.push(["评分", `★ ${app.rating.toFixed(1)}${count}`]);
  }
  rows.push(["区服", IOS_REGION_LABEL[country] ?? country.toUpperCase()]);

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`应用详情：${app.name}`}
      data-store-detail
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回搜索结果"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">
            APP STORE · SEARCH
          </span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {app.iconUrl ? (
            <img
              src={app.iconUrl}
              alt=""
              className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover"
            />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(app.name.trim()[0] ?? "A").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            {app.tag ? (
              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">
                {app.tag === "内购限免" ? "IN-APP FREE" : app.tag === "降价" ? "PRICE DROP" : "APP FREE"}
              </div>
            ) : (
              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--dim2)]">APP STORE</div>
            )}
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{app.name}</h1>
            {app.tag ? (
              <span
                className={`mt-2 inline-block rounded-full px-1.5 py-[2px] text-[9px] font-bold leading-none ${
                  app.tag === "内购限免"
                    ? "bg-[var(--iap-bg)] text-[var(--iap-ink)]"
                    : app.tag === "降价"
                      ? "bg-[var(--warn-bg)] text-[var(--warn)]"
                      : "bg-[var(--free-bg)] text-[var(--free-ink)]"
                }`}
              >
                {app.tag}
              </span>
            ) : null}
          </div>
          <AppStoreGetFollow
            getLabel={app.price === 0 ? "获取" : app.formattedPrice}
            storeUrl={app.storeUrl}
            watched={watched}
            onToggleWatch={onToggleWatch}
          />
        </div>

        <DeveloperLink
          name={dev?.artistName ?? app.sellerName}
          artistId={dev?.artistId ?? null}
          onOpen={onOpenDeveloper}
        />

        <dl className="mt-6 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
              <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>

        <RegionPriceCompare
          trackId={app.trackId}
          currentCc={country}
          currentName={app.name}
          rates={rates}
          onOpenRegion={setRegionRow}
          defaultView="iap"
        />

        <AppStoreProfile trackId={app.trackId} country={country} fallbackImages={app.iconUrl ? [app.iconUrl] : undefined} />
      </div>

      {regionRow ? (
        <RegionAppSheet
          row={regionRow}
          baseName={app.name}
          watched={watched}
          onToggleWatch={onToggleWatch}
          onClose={() => setRegionRow(null)}
          onOpenDeveloper={onOpenDeveloper}
        />
      ) : null}
    </div>,
    document.body,
  );
}

/**
 * A result from the WHOLE App Store catalogue (not a collected deal). Tapping
 * opens the in-app detail sheet (intro / screenshots / price) instead of
 * jumping straight to the store — the store button lives inside that sheet.
 * 未传 onOpen 时退回原来的「整行商店链接」行为。
 */
function StoreRow({
  app,
  watched,
  onToggleWatch,
  onOpen,
}: {
  app: StoreApp;
  watched?: boolean;
  onToggleWatch?: (app: StoreApp) => void;
  onOpen?: (app: StoreApp) => void;
}) {
  const cls =
    "flex w-full items-center gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-[9px] text-left shadow-[var(--glass-hi)] backdrop-blur-md";
  const inner = (
    <>
      {app.iconUrl ? (
        <SafeImg
          src={app.iconUrl}
          alt=""
          label={app.name}
          phFontSize={22}
          className="h-[54px] w-[54px] flex-none rounded-[12px] border border-[var(--border)] bg-[var(--surface2)] object-cover"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <div
          aria-hidden="true"
          className="flex h-[54px] w-[54px] flex-none items-center justify-center rounded-[12px] bg-[var(--surface2)] font-serif text-xl font-bold text-[var(--dim)]"
        >
          {(app.name.trim()[0] ?? "A").toUpperCase()}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-[13px] font-bold leading-[1.3] text-[var(--text)]">{app.name}</h4>
        <p className="mt-1 truncate font-mono text-[9.5px] uppercase tracking-[0.03em] text-[var(--dim2)]">
          {[app.sellerName, app.genre].filter(Boolean).join(" · ") || "APP STORE"}
        </p>
        <div className="mt-1.5 flex items-baseline gap-[7px]">
          <b className={`text-xs font-bold ${app.price === 0 ? "text-[var(--free-ink)]" : "text-[var(--text)]"}`}>
            {app.price === 0 ? "免费" : app.formattedPrice}
          </b>
          {app.tag ? (
            <span
              className={`flex-none rounded-full px-1.5 py-[2px] text-[9px] font-bold leading-none ${
                app.tag === "内购限免"
                  ? "bg-[var(--iap-bg)] text-[var(--iap-ink)]"
                  : app.tag === "降价"
                    ? "bg-[var(--warn-bg)] text-[var(--warn)]"
                    : "bg-[var(--free-bg)] text-[var(--free-ink)]"
              }`}
            >
              {app.tag}
            </span>
          ) : null}
          {app.rating != null && app.rating > 0 ? (
            <span className="ml-auto flex-none font-mono text-[9.5px] text-[var(--dim2)]">★ {app.rating.toFixed(1)}</span>
          ) : null}
        </div>
      </div>
      {onOpen || !onToggleWatch ? (
        <span aria-hidden="true" className="flex-none font-mono text-sm text-[var(--dim2)]">→</span>
      ) : null}
      {onToggleWatch ? (
        <button
          type="button"
          aria-label={watched ? `取消关注 ${app.name}` : `关注 ${app.name}`}
          aria-pressed={watched}
          onClick={(e) => {
            // The whole row is an App Store link; the star must only toggle
            // the watch and never follow that link.
            e.preventDefault();
            e.stopPropagation();
            onToggleWatch(app);
          }}
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-full border text-[16px] leading-none transition-colors ${
            watched
              ? "border-transparent bg-grad text-[var(--accent-ink)]"
              : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim2)]"
          }`}
        >
          {watched ? "★" : "☆"}
        </button>
      ) : null}
    </>
  );
  if (onOpen) {
    // 用 div[role=button] 而不是 <button>：卡片里还有 ☆ 关注按钮，
    // 按钮嵌套按钮是非法结构，部分浏览器会把内层点击当成外层提交。
    return (
      <div
        role="button"
        tabIndex={0}
        aria-label={`查看 ${app.name} 详情`}
        className={`${cls} cursor-pointer`}
        onClick={() => onOpen(app)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(app);
          }
        }}
      >
        {inner}
      </div>
    );
  }
  if (app.storeUrl) {
    return (
      <a href={app.storeUrl} target="_blank" rel="noreferrer" aria-label={`在 App Store 打开 ${app.name}`} className={cls}>
        {inner}
      </a>
    );
  }
  return <div className={cls}>{inner}</div>;
}

// 搜索框右侧的一键清除：只在有输入时出现，清空后把焦点还给输入框，
// 这样用户不用手动删字、也不用重新点输入框就能直接开始下一次搜索。
function SearchClearButton({ onClear }: { onClear: () => void }) {
  return (
    <button
      type="button"
      aria-label="清除搜索内容"
      onClick={onClear}
      className="absolute right-2 top-1/2 flex h-[22px] w-[22px] -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface2)] text-[11px] font-bold leading-none text-[var(--dim)] transition-colors active:text-[var(--text)]"
    >
      ✕
    </button>
  );
}

// ---------- App 页三个板块：限免情报 / App Store 排行榜 / Apple Arcade ----------

const APP_SUB_TABS = [
  { key: "free", label: "限免情报" },
  { key: "ranking", label: "排行榜" },
  { key: "arcade", label: "Arcade" },
  { key: "pc", label: "PC 移植" },
] as const;
type AppSubTab = (typeof APP_SUB_TABS)[number]["key"];

const RANK_REGIONS = [
  { cc: "cn", label: "国区" },
  { cc: "us", label: "美区" },
  { cc: "jp", label: "日区" },
  { cc: "hk", label: "港区" },
  { cc: "in", label: "印度区" },
  { cc: "tr", label: "土耳其区" },
  { cc: "ng", label: "尼日利亚区" },
  { cc: "eg", label: "埃及区" },
];
// 详情页「各区价格对比」用的地区中文名（比筛选标签更正式，含港澳台表述）。
const PRICE_REGION_LABEL: Record<string, string> = {
  cn: "中国", hk: "中国香港", tw: "中国台湾", jp: "日本", kr: "韩国", sg: "新加坡",
  us: "美国", gb: "英国", ca: "加拿大", au: "澳大利亚", in: "印度",
  tr: "土耳其", ng: "尼日利亚", eg: "埃及",
};
// App Store 官方游戏分类 ID（与 appark 榜单源一致）。6014 = 游戏总榜。
const RANK_GAME_GENRES = [
  { id: 6014, label: "全部游戏" },
  { id: 7001, label: "动作" },
  { id: 7002, label: "冒险" },
  { id: 7003, label: "休闲" },
  { id: 7004, label: "桌面" },
  { id: 7005, label: "卡牌" },
  { id: 7006, label: "娱乐场" },
  { id: 7007, label: "骰子" },
  { id: 7008, label: "教育类" },
  { id: 7009, label: "家庭聚会" },
  { id: 7011, label: "音乐" },
  { id: 7012, label: "益智解谜" },
  { id: 7013, label: "竞速" },
  { id: 7014, label: "角色扮演" },
  { id: 7015, label: "模拟" },
  { id: 7016, label: "体育" },
  { id: 7017, label: "策略" },
  { id: 7018, label: "问答" },
  { id: 7019, label: "字谜" },
];
// App Store 官方应用分类 ID（appark 分类体系；0 = 不筛，后端走应用大组 5000）。
const RANK_APP_GENRES = [
  { id: 0, label: "全部软件" },
  { id: 6007, label: "效率" },
  { id: 6002, label: "工具" },
  { id: 6016, label: "娱乐" },
  { id: 6008, label: "摄影与录像" },
  { id: 6005, label: "社交" },
  { id: 6024, label: "购物" },
  { id: 6015, label: "财务" },
  { id: 6017, label: "教育" },
  { id: 6012, label: "生活" },
  { id: 6013, label: "健康健美" },
  { id: 6011, label: "音乐" },
  { id: 6010, label: "导航" },
  { id: 6003, label: "旅游" },
  { id: 6004, label: "体育" },
  { id: 6000, label: "商务" },
  { id: 6026, label: "软件开发工具" },
  { id: 6009, label: "新闻" },
  { id: 6018, label: "图书" },
  { id: 6023, label: "美食佳饮" },
  { id: 6001, label: "天气" },
  { id: 6027, label: "图形和设计" },
  { id: 6020, label: "医疗" },
  { id: 6006, label: "参考资料" },
  { id: 6021, label: "报刊杂志" },
  { id: 6022, label: "商品指南" },
  { id: 6025, label: "贴纸" },
];
const ARCADE_KINDS = [
  { key: "all", label: "全部" },
  { key: "Arcade 原创", label: "原创" },
  { key: "App Store Greats", label: "Greats" },
  { key: "Arcade 版", label: "Arcade 版" },
];

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex-none whitespace-nowrap rounded-full border px-2.5 py-[5px] text-[10.5px] font-medium leading-none transition-colors ${
        active
          ? "border-transparent bg-grad font-bold text-[var(--accent-ink)]"
          : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim)]"
      }`}
    >
      {children}
    </button>
  );
}

function FilterRow({ label, children, wrap }: { label: string; children: ReactNode; wrap?: boolean }) {
  return (
    <div className={wrap ? "mt-2.5 flex items-start gap-2" : "mt-2.5 flex items-center gap-2"}>
      <span className={`flex-none font-mono text-[9px] font-semibold uppercase tracking-[0.12em] text-[var(--dim2)] ${wrap ? "pt-[7px]" : ""}`}>{label}</span>
      <div
        className={`-mx-1 flex flex-1 gap-[6px] px-1 [scrollbar-width:none] ${
          wrap ? "flex-wrap [&::-webkit-scrollbar]:hidden" : "overflow-x-auto [&::-webkit-scrollbar]:hidden"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

/** 榜单条目点进详情页时附带的上下文（区服 / 榜单），详情页拿它做说明。 */
type RankingMeta = {
  cc: string;
  regionLabel: string;
  boardLabel: string;
  chartLabel: string;
};

/** 榜单条目落进本地「我关注的」时，补齐 StoreApp 需要的字段。 */
function rankingToStoreApp(a: RankingApp): StoreApp {
  const priceNum = Number(String(a.price ?? "").replace(/[^\d.]/g, "")) || 0;
  return {
    trackId: a.trackId,
    name: a.name,
    iconUrl: a.iconUrl,
    storeUrl: a.storeUrl,
    sellerName: a.sellerName,
    genre: a.genre,
    price: priceNum,
    formattedPrice: a.price || "免费",
    currency: a.currency,
    rating: null,
    ratingCount: null,
    collected: false,
    tag: null,
    dealId: null,
  };
}

/** Arcade 条目落进本地「我关注的」时补齐 StoreApp 字段（订阅制，无单独售价）。 */
function arcadeToStoreApp(g: ArcadeGame): StoreApp {
  return {
    trackId: g.trackId,
    name: g.name,
    iconUrl: g.iconUrl,
    storeUrl: g.storeUrl,
    sellerName: g.sellerName,
    genre: g.genre,
    price: 0,
    formattedPrice: "Apple Arcade",
    currency: "USD",
    rating: g.rating,
    ratingCount: null,
    collected: false,
    tag: null,
    dealId: null,
  };
}

/** 详情页右滑返回：与 DealDetail 同一套手感，独立实例互不干扰。 */
function useRankingSwipeBack(onClose: () => void) {
  const start = useRef<{ x: number; y: number; ok: boolean } | null>(null);
  const dxRef = useRef(0);
  const [x, setX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const finish = (commit: boolean) => {
    const s = start.current;
    const dx = dxRef.current;
    start.current = null;
    dxRef.current = 0;
    setDragging(false);
    setX(0);
    if (commit && s?.ok && dx > 96) onClose();
  };
  return {
    handlers: {
      onTouchStart: (e: ReactTouchEvent<HTMLDivElement>) => {
        const t = e.touches[0];
        if (!t || e.touches.length !== 1) return;
        const edge = Math.min(120, window.innerWidth * 0.32);
        if (t.clientX > edge || (e.target as HTMLElement | null)?.closest?.(".overflow-x-auto")) return;
        start.current = { x: t.clientX, y: t.clientY, ok: true };
        dxRef.current = 0;
        setDragging(true);
      },
      onTouchMove: (e: ReactTouchEvent<HTMLDivElement>) => {
        const s = start.current;
        const t = e.touches[0];
        if (!s?.ok || !t) return;
        const dx = t.clientX - s.x;
        const dy = t.clientY - s.y;
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) {
          s.ok = false;
          dxRef.current = 0;
          setX(0);
          return;
        }
        const next = dx > 0 ? Math.min(dx, 320) : 0;
        dxRef.current = next;
        setX(next);
      },
      onTouchEnd: () => finish(true),
      onTouchCancel: () => finish(false),
    },
    style: {
      transform: x > 0 ? `translateX(${x}px)` : undefined,
      transition: dragging ? "none" : "transform 180ms cubic-bezier(.2,.8,.2,1)",
    } as CSSProperties,
  };
}

/** 人民币金额：小额留两位、大额取整，避免一列数字位数乱跳。 */
function cnyAmount(cny: number): string {
  // 三位数以上取整，其余固定两位，跨区对比时一列数字才是齐的。
  if (cny >= 100) return String(Math.round(cny));
  return cny.toFixed(2);
}

/**
 * Apple 各区的 formattedPrice 有时只给一个「$」或「¥」，在跨区对比里会和
 * 美元 / 人民币撞脸（台湾区就是 "$235.00"），补上当地惯用符号。
 */
const PRICE_SYMBOL_FIX: Record<string, { from: string; to: string }> = {
  TWD: { from: "$", to: "NT$" },
  CAD: { from: "$", to: "CA$" },
  AUD: { from: "$", to: "A$" },
  SGD: { from: "$", to: "S$" },
  MXN: { from: "$", to: "MX$" },
  JPY: { from: "¥", to: "JP¥" },
};

function displayPrice(formatted: string | null, currency: string): string {
  if (!formatted) return "—";
  const fix = PRICE_SYMBOL_FIX[currency.toUpperCase()];
  if (fix && formatted.trimStart().startsWith(fix.from)) {
    return fix.to + formatted.trimStart().slice(fix.from.length);
  }
  return formatted;
}

type RegionPriceRow = ApiResponse<typeof api, "appStoreRegionPrices">["prices"][number];

/** 跨区标题会本地化（日区片假名、土区副标题都换过），比较时只保留主体。 */
function sameTitle(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (v: string) =>
    v
      .toLowerCase()
      .replace(/[:：|｜·・\-–—_,，.。!！?？'"“”‘’()（）[\]【】/]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  if (!a || !b) return true;
  return norm(a) === norm(b);
}

/**
 * 从「各区价格对比」点进来的某个区详情：这个 storefront 自己的一套资料
 * （本区名称、本区价格、本区截图与评价），全部按该区 country 取。
 */
function RegionAppSheet({
  row,
  baseName,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  row: RegionPriceRow;
  baseName: string;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  const dev = useAppStoreDeveloper(row.trackId, row.cc);
  const label = PRICE_REGION_LABEL[row.cc] ?? row.cc.toUpperCase();
  const name = row.name ?? baseName;
  const isLocalRelease = row.match === "alias";
  const price = row.price === 0 ? "免费" : displayPrice(row.formattedPrice, row.currency);
  // 上游「各区价格对比」每行都带 ≈¥，点进来只剩本币就失去了参照系：这里补同一套换算。
  const rates = useCnyRates(row.price !== 0 && Boolean(row.formattedPrice));
  const cny = row.price === 0 ? 0 : priceToCny(row.formattedPrice ?? "", rateFor(rates, row.currency, row.cc));
  useEffect(() => {
    // 捕获阶段截住 Esc，否则会连带把下面的榜单详情一起关掉。
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label={`${label}区详情：${name}`}
      data-region-app={row.cc}
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回各区价格对比"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">
            {row.cc.toUpperCase()} · APP STORE
          </span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {row.iconUrl ? (
            <img
              src={row.iconUrl}
              alt=""
              className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover"
            />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(name.trim()[0] ?? "A").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">
              {label} · {row.cc.toUpperCase()}
            </div>
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{name}</h1>
          </div>
          <AppStoreGetFollow
            getLabel={row.price === 0 ? "获取" : price}
            storeUrl={row.storeUrl}
            watched={watched}
            onToggleWatch={onToggleWatch}
            showFollow={watched !== false && row.match === "same"}
          />
        </div>

        <DeveloperLink name={dev?.artistName ?? row.artistName} artistId={dev?.artistId ?? null} onOpen={onOpenDeveloper} />

        <dl className="mt-6 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]" data-region-app-facts>
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">本区价格</dt>
            <dd className="text-right font-medium text-[var(--text)]" data-region-app-price>
              {price}
              {cny != null && cny > 0 ? (
                <span className="ml-1.5 font-normal text-[var(--dim)]">≈ ¥{cnyAmount(cny)}</span>
              ) : null}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">区服</dt>
            <dd className="text-right font-medium text-[var(--text)]">{label} · {row.cc.toUpperCase()}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">上架版本</dt>
            <dd className="text-right font-medium text-[var(--text)]">
              {isLocalRelease ? "本区单独上架" : "与其它区同一个 App"}
            </dd>
          </div>
          {!sameTitle(name, baseName) ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">你所在区名称</dt>
              <dd className="min-w-0 truncate text-right font-medium text-[var(--text)]">{baseName}</dd>
            </div>
          ) : null}
          {row.aliasOf ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">对应版本</dt>
              <dd className="min-w-0 truncate text-right font-medium text-[var(--text)]" data-region-alias-of>
                {row.aliasOf}
              </dd>
            </div>
          ) : null}
          {row.bundleId ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">Bundle ID</dt>
              <dd className="min-w-0 truncate text-right font-mono text-[11px] text-[var(--dim)]">{row.bundleId}</dd>
            </div>
          ) : null}
        </dl>

        <AppStoreProfile trackId={row.trackId} country={row.cc} />
      </div>
    </div>,
    document.body,
  );
}

/**
 * 详情页「各区价格对比」：同一个 App 在 14 个 storefront 的实际售价。
 * Apple 给每个 App 一个全局 trackId，但标题会按区本地化，所以行里带上该区自己的名字，
 * 名称对不上时用 bundleId / 标题匹配补位，并标出「本地发行版」。
 */
/** 默认着重高亮的区：国/印/日/美是主流比价口径，扫一眼就能定位。用户可在标题行下拉里自行勾选。 */
const PRICE_FOCUS_DEFAULT = ["cn", "in", "jp", "us"];
const PRICE_FOCUS_KEY = "fgame-price-focus-regions";
function loadPriceFocus(): Set<string> {
  try {
    const raw = localStorage.getItem(PRICE_FOCUS_KEY);
    if (raw == null) return new Set(PRICE_FOCUS_DEFAULT);
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === "string" && x in PRICE_REGION_LABEL));
    return new Set(PRICE_FOCUS_DEFAULT);
  } catch {
    return new Set(PRICE_FOCUS_DEFAULT);
  }
}
function savePriceFocus(set: Set<string>) {
  try { localStorage.setItem(PRICE_FOCUS_KEY, JSON.stringify([...set])); } catch { /* 隐私模式忽略 */ }
}

/** 标题行右侧的「高亮区」多选下拉：勾选的区在价格表里着重显示。 */
function RegionFocusPicker({
  selected,
  available,
  onToggle,
  onReset,
}: {
  selected: Set<string>;
  available: string[];
  onToggle: (cc: string) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [open]);
  // 当前这批有价格的区优先列出，再补上对照表里其余的区，方便预先勾选。
  const codes = [...new Set([...available, ...Object.keys(PRICE_REGION_LABEL)])];
  return (
    <div className="relative" ref={boxRef} data-focus-picker>
      <button
        type="button"
        aria-label="选择要着重高亮的区"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1 rounded-full border px-[9px] py-[4px] text-[10px] font-bold leading-none transition-colors ${
          open ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface2)] text-[var(--dim)]"
        }`}
      >
        高亮区
        {selected.size ? <span className="font-mono">{selected.size}</span> : null}
        <svg viewBox="0 0 12 12" className={`h-[9px] w-[9px] transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>
      {open ? (
        <div
          className="absolute right-0 top-[calc(100%+6px)] z-40 w-[248px] rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-2 shadow-[var(--glass-hi)] backdrop-blur-xl"
          data-focus-menu
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[10px] font-bold text-[var(--dim2)]">勾选要着重高亮的区</span>
          </div>
          <div className="grid max-h-[240px] grid-cols-2 gap-0.5 overflow-y-auto">
            {codes.map((cc) => {
              const on = selected.has(cc);
              return (
                <button
                  key={cc}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  data-focus-code={cc}
                  onClick={() => onToggle(cc)}
                  className={`flex items-center gap-1.5 rounded-[8px] px-1.5 py-[6px] text-left text-[11px] transition-colors ${
                    on ? "bg-[var(--accent)]/[0.08] text-[var(--accent)]" : "text-[var(--text)]"
                  }`}
                >
                  <span className={`flex h-[13px] w-[13px] flex-none items-center justify-center rounded-[3px] border ${
                    on ? "border-[var(--accent)] bg-[var(--accent)]" : "border-[var(--border)]"
                  }`}>
                    {on ? (
                      <svg viewBox="0 0 12 12" className="h-[9px] w-[9px]" fill="none" stroke="var(--accent-ink)" strokeWidth="2" aria-hidden="true">
                        <path d="M2.5 6.2 5 8.6 9.5 3.6" />
                      </svg>
                    ) : null}
                  </span>
                  <span className="truncate">{PRICE_REGION_LABEL[cc] ?? cc.toUpperCase()}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 flex items-center gap-2 border-t border-[var(--border)] px-1 pt-2">
            <button type="button" onClick={onReset} className="text-[10px] font-bold text-[var(--accent)]">恢复默认</button>
            <span className="ml-auto text-[9px] text-[var(--dim2)]">选择会保存</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function RegionPriceCompare({
  trackId,
  currentCc,
  currentName,
  rates,
  onOpenRegion,
  defaultView = "base",
}: {
  trackId: number;
  currentCc: string;
  currentName: string;
  rates: Record<string, number> | null;
  onOpenRegion: (row: RegionPriceRow) => void;
  /** 全库搜索详情默认落在内购口径：搜出来的多为免费 App，本体价全是 0 没意义。 */
  defaultView?: "base" | "iap";
}) {
  const query = useQuery({
    queryKey: ["regionPrices", trackId, currentCc, currentName],
    queryFn: () => api.appStoreRegionPrices({ trackId, cc: currentCc, name: currentName }),
    staleTime: 6 * 60 * 60_000,
  });
  // 「本体 | 内购」不像以前那样上下叠两块表，改成标题行右侧的切换：
  // 同一块位置切两种口径，手机上少滚一屏。
  const [priceView, setPriceView] = useState<"base" | "iap">(defaultView);
  // 用户可勾选要着重高亮的区（默认国/印/日/美），选择记在本地。
  const [focusRegions, setFocusRegions] = useState<Set<string>>(loadPriceFocus);
  const toggleFocus = (cc: string) => {
    setFocusRegions((prev) => {
      const next = new Set(prev);
      if (next.has(cc)) next.delete(cc); else next.add(cc);
      savePriceFocus(next);
      return next;
    });
  };
  const rows = (query.data?.prices ?? [])
    .map((p) => {
      const rate = rateFor(rates, p.currency, p.cc);
      const cny = p.price != null && p.price > 0 && rate ? p.price / rate : p.price === 0 ? 0 : null;
      return { ...p, cny };
    })
    .sort((a, b) => {
      if (a.cny == null) return b.cny == null ? a.cc.localeCompare(b.cc) : 1;
      if (b.cny == null) return -1;
      return a.cny - b.cny;
    });
  // 大部分 App 只在一部分区上架（国区独占很常见），未上架的别占一整行。
  const withPrice = rows.filter((r) => r.cny != null);
  const missing = rows.filter((r) => r.cny == null);
  // 对照表（国/美/港/台/日/韩）记过这些区的官方名：说明上架过，只是这次没取到价格，
  // 和「这个区根本没上架」不是一回事。
  const listedNoPrice = missing.filter((r) => r.localName);
  const notListed = missing.filter((r) => !r.localName);
  // 免费（含内购）的本地版没有可比价，0 元不参与「最低」；其余含本地发行版一起排。
  const cheapest = withPrice.find((r) => r.cny != null && r.cny > 0) ?? null;

  return (
    <section className="mt-6" data-region-prices data-price-view={priceView}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="flex-none text-[13px] font-bold leading-none text-[var(--text)]">各区价格对比</h2>
        {/* 右侧：高亮区下拉 + 口径切换（本体 / 内购），一组对齐。 */}
        <div className="ml-auto flex flex-none items-center gap-1.5">
        <RegionFocusPicker
          selected={focusRegions}
          available={rows.map((r) => r.cc)}
          onToggle={toggleFocus}
          onReset={() => { setFocusRegions(new Set(PRICE_FOCUS_DEFAULT)); savePriceFocus(new Set(PRICE_FOCUS_DEFAULT)); }}
        />
        {/* 口径切换：本体价 / 内购起价，位置就在标题右侧这块空白。 */}
        <div
          role="tablist"
          aria-label="价格对比口径"
          data-price-switch
          className="flex flex-none items-center gap-[2px] rounded-full border border-[var(--border)] bg-[var(--surface2)] p-[2px]"
        >
          {([
            ["base", "本体"],
            ["iap", "内购"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={priceView === id}
              data-price-tab={id}
              onClick={() => setPriceView(id)}
              className={`rounded-full px-[9px] py-[3.5px] text-[10.5px] font-bold leading-none transition-colors ${
                priceView === id ? "bg-grad text-[var(--accent-ink)]" : "text-[var(--dim)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        </div>
      </div>
      {priceView === "iap" ? (
        withPrice.length ? (
          <IapPriceCompare trackId={trackId} rows={withPrice} rates={rates} focusRegions={focusRegions} onOpenRegion={onOpenRegion} />
        ) : (
          <p className="rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-3 py-6 text-center text-[12px] text-[var(--dim)]">
            正在读取各区价格…
          </p>
        )
      ) : query.isPending ? (
        <p className="rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-3 py-6 text-center text-[12px] text-[var(--dim)]">
          正在读取各区价格…
        </p>
      ) : query.isError || rows.length === 0 ? (
        <p className="rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-3 py-6 text-center text-[12px] text-[var(--dim)]">
          暂时读不到各区价格，稍后再试
        </p>
      ) : (
        <>
          <div className="overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--glass-hi)]">
            {withPrice.map((r, i) => {
              const isLow = cheapest != null && r.cc === cheapest.cc && r.cny != null && r.cny > 0;
              const renamedHere = !sameTitle(r.name, currentName);
              const focused = focusRegions.has(r.cc);
              return (
                <button
                  key={r.cc}
                  type="button"
                  onClick={() => onOpenRegion(r)}
                  data-region-row={r.cc}
                  data-region-match={r.match}
                  data-region-focus={focused ? "1" : undefined}
                  aria-label={`${PRICE_REGION_LABEL[r.cc] ?? r.cc.toUpperCase()} 价格 ${displayPrice(r.formattedPrice, r.currency)}，查看该区详情`}
                  className={`flex w-full items-center gap-2 px-3 py-[9px] text-left ${i ? "border-t border-[var(--border)]" : ""} ${
                    r.cc === currentCc && !focused ? "bg-[var(--surface2)]" : ""
                  } ${focused ? "bg-[var(--accent)]/[0.07] shadow-[inset_3px_0_0_var(--accent)]" : ""} active:opacity-70`}
                >
                  <span
                    className={`w-[22px] flex-none font-mono text-[9px] font-bold tracking-[0.04em] ${
                      focused ? "text-[var(--accent)]" : "text-[var(--dim2)]"
                    }`}
                  >
                    {r.cc.toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-[12px] ${
                        focused ? "font-bold text-[var(--text)]" : "text-[var(--text)]"
                      }`}
                    >
                      {PRICE_REGION_LABEL[r.cc] ?? r.cc.toUpperCase()}
                      {r.cc === currentCc ? <span className="font-mono text-[9px] text-[var(--dim2)]">{" · 当前"}</span> : null}
                    </span>
                    {renamedHere ? (
                      <span className="mt-[2px] block truncate text-[10px] leading-snug text-[var(--dim2)]" data-region-name>
                        {r.name}
                      </span>
                    ) : null}
                  </span>
                  <span className="w-[76px] flex-none text-right text-[11px] font-medium text-[var(--dim)]">
                    {displayPrice(r.formattedPrice, r.currency)}
                  </span>
                  <span className="w-[58px] flex-none text-right">
                    <span className="block font-mono text-[12px] font-bold leading-tight text-[var(--accent)]">
                      {r.cny === 0 ? "免费" : `¥${cnyAmount(r.cny as number)}`}
                    </span>
                    {isLow || r.match === "alias" ? (
                      <span
                        className={`mt-[2px] block text-[9px] font-bold leading-none ${
                          isLow ? "text-[var(--accent)]" : "text-[var(--dim2)]"
                        }`}
                      >
                        {isLow ? "最低价" : "本地版"}
                      </span>
                    ) : null}
                  </span>
                  <span aria-hidden className="flex-none font-mono text-[11px] text-[var(--dim2)]">›</span>
                </button>
              );
            })}
            {missing.length ? (
              <div className="border-t border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[10px] leading-relaxed text-[var(--dim2)]" data-region-missing>
                {notListed.length ? (
                  <p>
                    未上架：
                    {notListed.map((r) => `${r.cc.toUpperCase()} ${PRICE_REGION_LABEL[r.cc] ?? ""}`.trim()).join(" · ")}
                  </p>
                ) : null}
                {listedNoPrice.length ? (
                  <p className={notListed.length ? "mt-1" : ""} data-region-listed>
                    对照表记过这些区上架、这次没取到价：
                    {listedNoPrice
                      .map((r) => `${r.cc.toUpperCase()} ${PRICE_REGION_LABEL[r.cc] ?? ""}（${r.localName}）`)
                      .join(" · ")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * 「本体 | 内购」切换里的内购表。Apple 的 iTunes 接口不返回内购，内购价只能从各区商品页读取，
 * 而且各区页面按访问来源放开（境外区在境内会被 302 重定向）——读不到的区合并成一句说明，
 * 不占十几行「—」，也绝不拿别区的价格顶替。
 */
function IapPriceCompare({
  trackId,
  rows,
  rates,
  focusRegions,
  onOpenRegion,
}: {
  trackId: number;
  rows: { cc: string; currency: string; formattedPrice: string | null; price: number | null }[];
  rates: Record<string, number> | null;
  focusRegions: Set<string>;
  onOpenRegion: (row: RegionPriceRow) => void;
}) {
  const query = useQuery({
    queryKey: ["regionIap", trackId],
    queryFn: () => api.appStoreIapPrices({ trackId }),
    staleTime: 12 * 60 * 60_000,
    retry: 1,
  });
  if (!rows.length) return null;
  const byCc = new Map((query.data?.rows ?? []).map((r) => [r.cc, r]));
  // 内购价统一折成人民币当主口径（和本体列右列一致），本币只做副行备注。
  const enriched = rows.map((r) => {
    const iap = byCc.get(r.cc);
    const rate = rateFor(rates, iap?.currency ?? r.currency, r.cc);
    const cny = iap?.minPrice != null && rate ? iap.minPrice / rate : null;
    return { r, iap, cny };
  });
  const readable = enriched
    .filter((x) => x.iap?.available)
    .sort((a, b) => {
      if (a.cny == null) return b.cny == null ? 0 : 1;
      if (b.cny == null) return -1;
      return a.cny - b.cny;
    });
  const unreadable = enriched.filter((x) => !x.iap?.available);
  return (
    <div data-iap-prices>
      {query.isPending ? (
        <p className="rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-3 py-5 text-center text-[12px] text-[var(--dim)]">
          正在读取各区内购…
        </p>
      ) : readable.length === 0 ? (
        <p className="rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-3 py-5 text-center text-[12px] text-[var(--dim)]">
          这 {rows.length} 个区的内购价都没读到，稍后再试
        </p>
      ) : (
        <div className="overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--glass-hi)]">
          <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface2)] px-3 py-[6px] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--dim2)]">
            <span className="w-[22px] flex-none">区</span>
            <span className="min-w-0 flex-1">区服</span>
            <span className="w-[70px] flex-none text-right">本体</span>
            <span className="w-[84px] flex-none text-right">内购起价</span>
            <span className="w-[11px] flex-none" />
          </div>
          {readable.map(({ r, iap, cny }, i) => {
            const focused = focusRegions.has(r.cc);
            const sameCcy = (iap?.currency ?? "").toUpperCase() === "CNY";
            return (
              <button
                key={r.cc}
                type="button"
                onClick={() => onOpenRegion(r as RegionPriceRow)}
                data-iap-row={r.cc}
                className={`flex w-full items-center gap-2 px-3 py-[8px] text-left ${i ? "border-t border-[var(--border)]" : ""} ${
                  focused ? "bg-[var(--accent)]/[0.07] shadow-[inset_3px_0_0_var(--accent)]" : ""
                } active:opacity-70`}
              >
                <span
                  className={`w-[22px] flex-none font-mono text-[9px] font-bold ${
                    focused ? "text-[var(--accent)]" : "text-[var(--dim2)]"
                  }`}
                >
                  {r.cc.toUpperCase()}
                </span>
                <span className={`min-w-0 flex-1 truncate text-[12px] ${focused ? "font-bold" : ""} text-[var(--text)]`}>
                  {PRICE_REGION_LABEL[r.cc] ?? r.cc.toUpperCase()}
                </span>
                <span className="w-[70px] flex-none text-right text-[11px] font-medium text-[var(--dim)]">
                  {r.price === 0 ? "免费" : displayPrice(r.formattedPrice, r.currency)}
                </span>
                <span className="w-[84px] flex-none text-right" data-iap-cny={cny != null ? cny.toFixed(2) : undefined}>
                  {iap?.minPrice != null ? (
                    <>
                      <span className="block font-mono text-[12px] font-bold leading-tight text-[var(--accent)]">
                        {cny != null ? `¥${cnyAmount(cny)}` : "—"}
                      </span>
                      <span className="block text-[9px] leading-tight text-[var(--dim2)]">
                        {cny == null ? "汇率缺失" : sameCcy ? "起" : `${displayPrice(iap.minFormatted, iap.currency)} 起`}
                      </span>
                    </>
                  ) : (
                    <span className="text-[11px] text-[var(--dim2)]">无内购</span>
                  )}
                </span>
                <span aria-hidden className="w-[11px] flex-none font-mono text-[10px] text-[var(--dim2)]">›</span>
              </button>
            );
          })}
          {unreadable.length ? (
            <div
              className="border-t border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[10px] leading-relaxed text-[var(--dim2)]"
              data-iap-unreadable
            >
              读不到 {unreadable.length} 个区：{unreadable.map((x) => x.r.cc.toUpperCase()).join(" · ")}
              （Apple 按访问地区限制商品页，不拿别区价格顶替）
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * 榜单条目详情：先落在应用内，再让用户决定去 App Store 或加关注。
 * 用 portal 挂到 body，避免被下拉刷新给 <main> 加的 transform 困住。
 */
function RankingDetail({
  app,
  meta,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  app: RankingApp;
  meta: RankingMeta;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const dev = useAppStoreDeveloper(app.trackId, meta.cc);
  const [regionRow, setRegionRow] = useState<RegionPriceRow | null>(null);
  const isPaid = meta.chartLabel === "付费榜";
  const showCny = needsCnyPrice(meta.cc, isPaid ? "paid" : "free");
  // 付费榜详情要用汇率做「各区价格对比」，国区也不例外。
  const rates = useCnyRates(isPaid);
  const cny = showCny ? priceToCny(app.price, rateFor(rates, app.currency, meta.cc)) : null;

  const release = app.releaseDate ? String(app.releaseDate).slice(0, 10) : "";
  const rows: [string, string][] = [
    ["当前排名", `# ${app.rank}`],
    ["区服", `${meta.regionLabel} · ${meta.cc.toUpperCase()}`],
    ["榜单", `${meta.chartLabel} · ${meta.boardLabel}`],
    ["类别", app.genre || "—"],
    ["价格", cny ? `${app.price || "免费"}（≈¥${cnyAmount(cny)}）` : app.price || "免费"],
  ];
  if (typeof app.rankChange === "number") {
    rows.push([
      "较前日",
      app.rankChange > 0 ? `▲ ${app.rankChange}` : app.rankChange < 0 ? `▼ ${Math.abs(app.rankChange)}` : "持平",
    ]);
  }
  if (typeof app.rankDays === "number" && app.rankDays > 0) rows.push(["霸榜天数", `${app.rankDays} 天`]);
  if (app.isIap) rows.push(["内购", "有"]);
  if (release) rows.push(["上架日期", release]);

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`榜单详情：${app.name}`}
      data-ranking-detail
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回排行榜"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">APP STORE · RANKING</span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {app.iconUrl ? (
            <img src={app.iconUrl} alt="" className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover" />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(app.name.trim()[0] ?? "A").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">NO. {app.rank}</div>
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{app.name}</h1>
          </div>
          <AppStoreGetFollow
            getLabel={app.price === "免费" ? "获取" : app.price}
            storeUrl={app.storeUrl}
            watched={watched}
            onToggleWatch={onToggleWatch}
          />
        </div>

        <DeveloperLink
          name={dev?.artistName ?? app.sellerName}
          artistId={dev?.artistId ?? null}
          onOpen={onOpenDeveloper}
        />

        <dl className="mt-6 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
              <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>

        {isPaid ? (
          <RegionPriceCompare
            trackId={app.trackId}
            currentCc={meta.cc}
            currentName={app.name}
            rates={rates}
            onOpenRegion={setRegionRow}
          />
        ) : null}

        <AppStoreProfile trackId={app.trackId} country={meta.cc} />
      </div>

      {regionRow ? (
        <RegionAppSheet
          row={regionRow}
          baseName={app.name}
          watched={watched}
          onToggleWatch={onToggleWatch}
          onClose={() => setRegionRow(null)}
          onOpenDeveloper={onOpenDeveloper}
        />
      ) : null}
    </div>,
    document.body,
  );
}

/**
 * Arcade 条目详情：与排行榜详情同一套交互（portal + 右滑返回 + 商店/关注），
 * 字段按 Arcade 订阅制的特点展示。用 portal 挂到 body 避免被下拉刷新的 transform 困住。
 */
function ArcadeDetail({
  game,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  game: ArcadeGame;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const dev = useAppStoreDeveloper(game.trackId, "us");

  const release = game.releaseDate ? String(game.releaseDate).slice(0, 10) : "";
  const rows: [string, string][] = [
    ["收录类型", game.arcadeKind || "Apple Arcade"],
    ["类别", game.genre || "—"],
    ["评分", game.rating != null ? `${game.rating.toFixed(1)} / 5` : "—"],
    ["获取方式", "Apple Arcade 订阅"],
  ];
  if (release) rows.push(["上架日期", release]);

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`Arcade 详情：${game.name}`}
      data-arcade-detail
      data-app-detail
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回 Arcade 清单"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">APPLE ARCADE · DETAIL</span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {game.iconUrl ? (
            <img src={game.iconUrl} alt="" className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover" />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(game.name.trim()[0] ?? "A").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">APPLE ARCADE</div>
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{game.name}</h1>
          </div>
          <AppStoreGetFollow
            getLabel="获取"
            storeUrl={game.storeUrl}
            watched={watched}
            onToggleWatch={onToggleWatch}
          />
        </div>

        <DeveloperLink
          name={dev?.artistName ?? game.sellerName}
          artistId={dev?.artistId ?? null}
          onOpen={onOpenDeveloper}
        />

        <dl className="mt-6 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
              <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>

        <AppStoreProfile trackId={game.trackId} country="us" />
      </div>
    </div>,
    document.body,
  );
}

function RankRow({ app, cny, onOpen }: { app: RankingApp; cny?: string | null; onOpen?: (app: RankingApp) => void }) {
  const change = typeof app.rankChange === "number" ? app.rankChange : null;
  const inner = (
    <>
      <span className="w-6 flex-none text-center font-mono text-[13px] font-black text-[var(--dim2)]">{app.rank}</span>
      {app.iconUrl ? (
        <img src={app.iconUrl} alt="" loading="lazy" className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)] object-cover" />
      ) : (
        <div className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)]" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-bold text-[var(--text)]">{app.name}</span>
          {app.isIap ? (
            <span className="flex-none rounded bg-[var(--surface2)] px-1 py-[1px] font-mono text-[8px] font-semibold text-[var(--dim)]">内购</span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px] text-[var(--dim)]">
          <span className="truncate">{[app.sellerName, app.genre].filter(Boolean).join(" · ")}</span>
          {change != null && change !== 0 ? (
            <span className={`flex-none font-mono font-semibold ${change > 0 ? "text-[var(--accent)]" : "text-[var(--dim2)]"}`}>
              {change > 0 ? `▲${change}` : `▼${Math.abs(change)}`}
            </span>
          ) : null}
          {app.rankDays != null && app.rankDays > 0 ? (
            <span className="flex-none font-mono text-[var(--dim2)]">霸榜{app.rankDays}天</span>
          ) : null}
        </div>
      </div>
      <div className="flex-none text-right">
        <div className="flex items-baseline justify-end gap-2 whitespace-nowrap">
          <span className="text-[11px] font-bold text-[var(--accent)]">{app.price || "免费"}</span>
          {cny ? (
            <span data-cny-price title="按当日汇率折算，仅供参考" className="font-mono text-[9px] font-semibold text-[var(--dim2)]">
              {cny}
            </span>
          ) : null}
        </div>
        <div className="font-mono text-[9px] text-[var(--dim2)]">{onOpen ? "详情 →" : "商店 ↗"}</div>
      </div>
    </>
  );
  const cls = "flex w-full items-center gap-3 rounded-[14px] border border-[var(--glass-edge)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--glass-hi)] backdrop-blur-md active:opacity-70";
  if (onOpen) {
    return (
      <button type="button" data-rank-row onClick={() => onOpen(app)} aria-label={`查看榜单详情：${app.name}`} className={cls}>
        {inner}
      </button>
    );
  }
  return (
    <a href={app.storeUrl ?? "#"} target="_blank" rel="noreferrer" data-rank-row className={cls}>
      {inner}
    </a>
  );
}

function RankingBoard({
  initialRegion,
  search,
  onOpen,
}: {
  initialRegion: string;
  /** 页头那个搜索胶囊的输入：只筛当前榜单，不另发请求。 */
  search?: string;
  onOpen?: (app: RankingApp, meta: RankingMeta) => void;
}) {
  const [cc, setCc] = useState(() => (initialRegion === "all" ? "cn" : initialRegion));
  const [kind, setKind] = useState<"apps" | "games">("apps");
  const [chart, setChart] = useState<"free" | "paid" | "grossing">("free");
  const [genre, setGenre] = useState(6014);
  const [appGenre, setAppGenre] = useState(0);
  const regionLabel = RANK_REGIONS.find((r) => r.cc === cc)?.label ?? cc.toUpperCase();
  const genreLabel = RANK_GAME_GENRES.find((g) => g.id === genre)?.label ?? "游戏";
  const appGenreLabel = RANK_APP_GENRES.find((g) => g.id === appGenre)?.label ?? "全部软件";
  const query = useQuery({
    queryKey: ["appRanking", cc, kind, chart, kind === "games" ? genre : appGenre],
    queryFn: () =>
      api.appStoreRanking({
        country: cc,
        kind,
        chart,
        genre: kind === "games" ? genre : appGenre || undefined,
        // appark / Apple 榜单上限 100 条（appark 游客 page_size=50：后端翻 2 页拼满）。
        // 这里取满 100，搜索的覆盖面跟着变成前 100。
        limit: 100,
      }),
    staleTime: 10 * 60_000,
  });
  const apps = query.data?.apps ?? [];
  // 榜内搜索直接在本地筛这 100 条：名称和开发者都命中的才算。
  const term = (search ?? "").trim().toLowerCase();
  const shown = term
    ? apps.filter((a) => a.name.toLowerCase().includes(term) || (a.sellerName ?? "").toLowerCase().includes(term))
    : apps;
  const showCny = needsCnyPrice(cc, chart);
  const rates = useCnyRates(showCny);
  const chartLabel = chart === "free" ? "免费榜" : chart === "paid" ? "付费榜" : "畅销榜";
  const meta: RankingMeta = {
    cc,
    regionLabel,
    boardLabel: kind === "games" ? `${genreLabel}榜` : appGenre ? `${appGenreLabel}榜` : "App 总榜",
    chartLabel,
  };
  return (
    <div className="mt-4 pb-2" data-board="ranking">
      <FilterRow label="区服" wrap>
        {RANK_REGIONS.map((r) => (
          <FilterChip key={r.cc} active={cc === r.cc} onClick={() => setCc(r.cc)}>{r.label}</FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="内容">
        <FilterChip active={kind === "apps"} onClick={() => setKind("apps")}>软件</FilterChip>
        <FilterChip active={kind === "games"} onClick={() => setKind("games")}>游戏</FilterChip>
      </FilterRow>
      <FilterRow label="榜单">
        <FilterChip active={chart === "free"} onClick={() => setChart("free")}>免费榜</FilterChip>
        <FilterChip active={chart === "paid"} onClick={() => setChart("paid")}>付费榜</FilterChip>
        <FilterChip active={chart === "grossing"} onClick={() => setChart("grossing")}>畅销榜</FilterChip>
      </FilterRow>
      {kind === "games" ? (
        <FilterRow label="种类">
          {RANK_GAME_GENRES.map((g) => (
            <FilterChip key={g.id} active={genre === g.id} onClick={() => setGenre(g.id)}>{g.label}</FilterChip>
          ))}
        </FilterRow>
      ) : (
        <FilterRow label="种类">
          {RANK_APP_GENRES.map((g) => (
            <FilterChip key={g.id} active={appGenre === g.id} onClick={() => setAppGenre(g.id)}>{g.label}</FilterChip>
          ))}
        </FilterRow>
      )}
      {query.isPending ? (
        <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取{regionLabel}榜单…</p>
      ) : query.isError ? (
        <EmptyNote title="榜单暂时读不到" sub="榜单接口没响应或网络超时，稍后重试；切回「限免情报」不受影响。" />
      ) : apps.length === 0 ? (
        <EmptyNote title="这个组合暂时没有数据" sub="换个区服、免费/付费/畅销，或换一个种类看看。" />
      ) : (
        <div className="mt-3 flex flex-col gap-[9px]">
          {showCny ? (
            <p className="text-right font-mono text-[9px] text-[var(--dim)]">≈¥ 为人民币参考价</p>
          ) : null}
          {shown.length === 0 ? (
            <EmptyNote
              title="这一榜里没有匹配"
              sub={`「${(search ?? "").trim()}」不在${regionLabel}这个榜的前 100 名里。换区服或切榜单试试；要搜全库请到「限免情报」页的搜索框。`}
            />
          ) : (
            shown.map((a) => (
              <RankRow
                key={`${a.trackId}-${a.rank}`}
                app={a}
                cny={showCny ? cnyApprox(a.price, rateFor(rates, a.currency, cc)) : null}
                onOpen={onOpen ? (x) => onOpen(x, meta) : undefined}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ---------- PC 移植 iOS 游戏（Steam / 育碧 / Epic / GOG / EA） ----------

const PC_SORT_OPTIONS = [
  { key: "default", label: "默认" },
  { key: "pct", label: "好评率" },
  { key: "reviews", label: "评测数" },
  { key: "priceAsc", label: "价格↑" },
  { key: "priceDesc", label: "价格↓" },
  { key: "rating", label: "iOS 评分" },
] as const;
type PcSortKey = (typeof PC_SORT_OPTIONS)[number]["key"];

const PC_CHARGE_OPTIONS = [
  { key: "all", label: "全部" },
  { key: "free", label: "免费" },
  { key: "paid", label: "收费" },
] as const;
type PcChargeKey = (typeof PC_CHARGE_OPTIONS)[number]["key"];

function steamReviewTone(pct: number | null): string {
  if (pct == null) return "text-[var(--dim2)]";
  if (pct >= 90) return "text-[var(--accent)]";
  if (pct >= 75) return "text-[var(--text)]";
  if (pct >= 60) return "text-[var(--warn)]";
  return "text-[var(--dim)]";
}

/** PC 移植条目落进本地「我关注的」时补齐 StoreApp 字段。 */
function pcPortToStoreApp(g: PcPort, cc: string): StoreApp {
  return {
    trackId: g.trackId,
    name: g.name,
    iconUrl: g.iconUrl,
    storeUrl: g.storeUrl,
    sellerName: g.developer ?? g.publisher ?? null,
    genre: g.genre,
    price: g.price ?? 0,
    formattedPrice: g.formattedPrice ?? (g.price === 0 ? "免费" : ""),
    currency: g.currency || CC_CURRENCY[cc] || "USD",
    rating: g.appRating,
    ratingCount: g.appRatingCount,
    collected: false,
    tag: null,
    dealId: null,
  };
}

function PcPortRow({
  game,
  index,
  cny,
  onOpen,
}: {
  game: PcPort;
  index: number;
  cny: string | null;
  onOpen?: (g: PcPort) => void;
}) {
  const extra = game.platforms.filter((p) => p !== "Steam");
  const inner = (
    <>
      <span className="w-5 flex-none text-center font-mono text-[12px] font-black text-[var(--dim2)]">{index}</span>
      {game.iconUrl ? (
        <img src={game.iconUrl} alt="" loading="lazy" className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)] object-cover" />
      ) : (
        <div className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)]" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-bold text-[var(--text)]">{game.name}</span>
          {extra.map((p) => (
            <span key={p} className="flex-none rounded bg-[var(--surface2)] px-1 py-[1px] font-mono text-[8px] font-semibold text-[var(--accent)]">{p}</span>
          ))}
          {game.netflix ? (
            <span className="flex-none rounded bg-[var(--surface2)] px-1 py-[1px] font-mono text-[8px] font-semibold text-[var(--dim)]">Netflix</span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px] text-[var(--dim)]">
          <span className="truncate">{[game.developer, game.genre].filter(Boolean).join(" · ")}</span>
          {game.steamReviewLabel ? (
            <span data-steam-review className={`flex-none font-mono font-semibold ${steamReviewTone(game.steamPositivePct)}`}>
              {game.steamReviewLabel}
              {game.steamPositivePct != null ? ` ${game.steamPositivePct}%` : ""}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex-none text-right">
        {game.available ? (
          <div className="flex items-baseline justify-end gap-2 whitespace-nowrap">
            <span className={`text-[11px] font-bold ${game.price === 0 ? "text-[var(--accent)]" : "text-[var(--text)]"}`}>
              {game.price === 0 ? "免费" : game.formattedPrice ?? "—"}
            </span>
            {cny ? (
              <span data-cny-price title="按当日汇率折算，仅供参考" className="font-mono text-[9px] font-semibold text-[var(--dim2)]">
                {cny}
              </span>
            ) : null}
          </div>
        ) : (
          <div className="font-mono text-[10px] text-[var(--dim2)]">该区未上架</div>
        )}
        <div className="font-mono text-[9px] text-[var(--dim2)]">{onOpen ? "详情 →" : "Steam ↗"}</div>
      </div>
    </>
  );
  const cls = "flex w-full items-center gap-2.5 rounded-[14px] border border-[var(--glass-edge)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--glass-hi)] backdrop-blur-md active:opacity-70";
  if (onOpen) {
    return (
      <button type="button" data-pc-row onClick={() => onOpen(game)} aria-label={`查看 PC 移植详情：${game.name}`} className={cls}>
        {inner}
      </button>
    );
  }
  return (
    <a href={`https://store.steampowered.com/app/${game.steamAppId}/`} target="_blank" rel="noreferrer" data-pc-row className={cls}>
      {inner}
    </a>
  );
}

function PcPortBoard({
  initialRegion,
  search,
  onOpen,
}: {
  initialRegion: string;
  /** 页头搜索胶囊：本地筛名称 / Steam 名 / 开发商 / 发行商。 */
  search?: string;
  onOpen?: (game: PcPort, meta: PcPortMeta) => void;
}) {
  // 国区 App Store 缺很多海外买断游戏，默认落美区（上架最全），用户可切回其它区。
  const [cc, setCc] = useState(() =>
    initialRegion && initialRegion !== "all" && initialRegion !== "cn" && RANK_REGIONS.some((r) => r.cc === initialRegion)
      ? initialRegion
      : "us",
  );
  const [sort, setSort] = useState<PcSortKey>("default");
  const [charge, setCharge] = useState<PcChargeKey>("all");
  const [platform, setPlatform] = useState("全部");
  const [genre, setGenre] = useState("全部");
  const [showCount, setShowCount] = useState(40);
  useEffect(() => { setShowCount(40); }, [platform, genre, charge, search, sort]);
  const regionLabel = RANK_REGIONS.find((r) => r.cc === cc)?.label ?? cc.toUpperCase();
  const query = useQuery({
    queryKey: ["pcPortGames", cc],
    queryFn: () => api.pcPortGames({ country: cc }),
    staleTime: 10 * 60_000,
  });
  const games = query.data?.games ?? [];
  const rates = useCnyRates(cc !== "cn");
  const extraPlatforms = useMemo(
    () => [...new Set(games.flatMap((g) => g.platforms).filter((p) => p !== "Steam"))],
    [games],
  );
  const genres = useMemo(
    () => [...new Set(games.map((g) => g.genre).filter((x): x is string => !!x))],
    [games],
  );
  const term = (search ?? "").trim().toLowerCase();
  const shown = useMemo(() => {
    const list = games.filter((g) => {
      if (platform !== "全部" && !g.platforms.includes(platform)) return false;
      if (genre !== "全部" && g.genre !== genre) return false;
      // 免费/收费按「当前所选区服」的实时 App Store 价格判定；未上架/价格未知的游戏两类都不收，仅在「全部」里可见。
      if (charge === "free" && !(g.available && g.price === 0)) return false;
      if (charge === "paid" && !(g.available && g.price != null && g.price > 0)) return false;
      if (term && !`${g.name} ${g.nameUs} ${g.steamName} ${g.developer ?? ""} ${g.publisher ?? ""}`.toLowerCase().includes(term)) return false;
      return true;
    });
    const arr = [...list];
    const priceAsc = (g: PcPort) => (g.available && g.price != null ? g.price : Number.POSITIVE_INFINITY);
    const priceDesc = (g: PcPort) => (g.available && g.price != null ? g.price : -1);
    if (sort === "pct") {
      arr.sort((a, b) => (b.steamPositivePct ?? -1) - (a.steamPositivePct ?? -1) || (b.steamReviewCount ?? 0) - (a.steamReviewCount ?? 0));
    } else if (sort === "reviews") {
      arr.sort((a, b) => (b.steamReviewCount ?? 0) - (a.steamReviewCount ?? 0));
    } else if (sort === "priceAsc") {
      arr.sort((a, b) => priceAsc(a) - priceAsc(b) || (b.steamReviewCount ?? 0) - (a.steamReviewCount ?? 0));
    } else if (sort === "priceDesc") {
      arr.sort((a, b) => priceDesc(b) - priceDesc(a) || (b.steamReviewCount ?? 0) - (a.steamReviewCount ?? 0));
    } else if (sort === "rating") {
      arr.sort((a, b) => (b.appRating ?? -1) - (a.appRating ?? -1) || (b.appRatingCount ?? 0) - (a.appRatingCount ?? 0));
    }
    return arr;
  }, [games, platform, genre, charge, term, sort]);

  return (
    <div className="mt-4 pb-2" data-board="pcport">
      <FilterRow label="区服" wrap>
        {RANK_REGIONS.map((r) => (
          <FilterChip key={r.cc} active={cc === r.cc} onClick={() => setCc(r.cc)}>{r.label}</FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="排序">
        {PC_SORT_OPTIONS.map((o) => (
          <FilterChip key={o.key} active={sort === o.key} onClick={() => setSort(o.key)}>{o.label}</FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="费用" wrap>
        {PC_CHARGE_OPTIONS.map((o) => (
          <FilterChip key={o.key} active={charge === o.key} onClick={() => setCharge(o.key)}>{o.label}</FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="平台">
        {["全部", ...extraPlatforms].map((p) => (
          <FilterChip key={p} active={platform === p} onClick={() => setPlatform(p)}>{p}</FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="类型">
        {["全部", ...genres].map((gname) => (
          <FilterChip key={gname} active={genre === gname} onClick={() => setGenre(gname)}>{gname}</FilterChip>
        ))}
      </FilterRow>
      <p className="mt-2.5 text-[10px] leading-relaxed text-[var(--dim2)]">
        收录 Steam / 育碧 / EA 等 PC 平台移植到 iOS 的游戏，共 {games.length} 款（名录按 App Store × Steam 逐条核验：PC 版先于 iOS 版发售）· 价格为{regionLabel} App Store 现价（实时核价，10 分钟缓存）· Steam 评价来自 Steam 商店页。
      </p>
      {query.isPending ? (
        <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取 PC 移植游戏…</p>
      ) : query.isError ? (
        <EmptyNote title="PC 移植游戏暂时读不到" sub="接口没响应或网络超时，稍后重试；切回「限免情报」不受影响。" />
      ) : games.length === 0 ? (
        <EmptyNote title="暂时没有收录数据" sub="稍后再来看看。" />
      ) : (
        <div className="mt-3 flex flex-col gap-[9px]">
          {shown.length === 0 ? (
            <EmptyNote title="没有匹配的游戏" sub="换个平台、类型、费用或搜索词试试。" />
          ) : (
            <>
              {shown.slice(0, showCount).map((g, i) => (
                <PcPortRow
                  key={g.trackId}
                  game={g}
                  index={i + 1}
                  cny={cc === "cn" ? null : cnyApprox(g.formattedPrice ?? "", rateFor(rates, g.currency, cc))}
                  onOpen={onOpen ? (x) => onOpen(x, { cc, regionLabel }) : undefined}
                />
              ))}
              {shown.length > showCount ? (
                <button
                  type="button"
                  onClick={() => setShowCount((n) => n + 60)}
                  className="mt-1 rounded-[14px] border border-[var(--glass-edge)] bg-[var(--surface)] py-2.5 text-center text-[12px] font-bold text-[var(--accent)] active:opacity-70"
                >
                  显示更多（还有 {shown.length - showCount} 款）
                </button>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function PcPortDetail({
  game,
  meta,
  watched,
  onToggleWatch,
  onClose,
  onOpenDeveloper,
}: {
  game: PcPort;
  meta: PcPortMeta;
  watched: boolean;
  onToggleWatch: () => void;
  onClose: () => void;
  onOpenDeveloper: (artistId: number, name: string) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const dev = useAppStoreDeveloper(game.trackId, meta.cc);
  const [regionRow, setRegionRow] = useState<RegionPriceRow | null>(null);
  const rates = useCnyRates(true);
  const cny = meta.cc === "cn" ? null : priceToCny(game.formattedPrice ?? "", rateFor(rates, game.currency, meta.cc));
  const priceLabel = !game.available ? "该区未上架" : game.price === 0 ? "免费" : game.formattedPrice ?? "—";
  const reviewText = game.steamReviewLabel
    ? `${game.steamReviewLabel}${game.steamPositivePct != null ? ` · ${game.steamPositivePct}% 好评` : ""}${game.steamReviewCount != null ? ` · ${game.steamReviewCount.toLocaleString("en-US")} 条评测` : ""}`
    : "暂无评测";
  const rows: [string, string][] = [
    ["PC 平台", game.platforms.join(" / ")],
    ["Steam 评价", reviewText],
    ["原版开发商", game.developer ?? "—"],
    ["原版发行商", game.publisher ?? "—"],
    ["游戏类型", game.genres.length ? game.genres.join(" / ") : "—"],
    ["App Store 区服", `${meta.regionLabel} · ${meta.cc.toUpperCase()}`],
    ["本区价格", cny != null ? `${priceLabel}（≈¥${cnyAmount(cny)}）` : priceLabel],
  ];
  if (game.appRating != null) {
    rows.push([
      "iOS 评分",
      `${game.appRating.toFixed(1)} / 5${game.appRatingCount ? `（${game.appRatingCount.toLocaleString("en-US")} 人评分）` : ""}`,
    ]);
  }
  if (game.iosReleaseDate) rows.push(["iOS 上架", game.iosReleaseDate]);
  if (game.steamReleaseDate) rows.push(["原版发行", game.steamReleaseDate]);
  if (game.netflix) rows.push(["iOS 版本", "Netflix 会员可玩"]);

  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`PC 移植详情：${game.name}`}
      data-pc-detail
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回 PC 移植榜"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">PC → iOS · PORT</span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-[22px] pb-10 pt-6">
        <div className="flex items-start gap-4">
          {game.iconUrl ? (
            <img src={game.iconUrl} alt="" className="h-[92px] w-[92px] flex-none rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] object-cover" />
          ) : (
            <div className="grid h-[92px] w-[92px] flex-none place-items-center rounded-[22px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-3xl font-black text-[var(--dim2)]">
              {(game.name.trim()[0] ?? "P").toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[var(--accent)]">
              {game.platforms.join(" · ")}
            </div>
            <h1 className="mt-1 font-serif text-[22px] font-black leading-[1.25] text-[var(--text)]">{game.name}</h1>
            {game.nameUs && game.nameUs !== game.name ? (
              <p className="mt-1 truncate text-[11px] text-[var(--dim)]">{game.nameUs}</p>
            ) : null}
            {game.steamReviewLabel ? (
              <div className={`mt-1.5 font-mono text-[10px] font-semibold ${steamReviewTone(game.steamPositivePct)}`}>
                Steam {game.steamReviewLabel}
                {game.steamPositivePct != null ? ` · ${game.steamPositivePct}%` : ""}
              </div>
            ) : null}
          </div>
          <AppStoreGetFollow
            getLabel={!game.available ? "未上架" : game.price === 0 ? "获取" : game.formattedPrice ?? "获取"}
            storeUrl={game.available ? game.storeUrl : null}
            watched={watched}
            onToggleWatch={onToggleWatch}
          />
        </div>

        <DeveloperLink
          name={dev?.artistName ?? game.publisher ?? game.developer}
          artistId={dev?.artistId ?? null}
          onOpen={onOpenDeveloper}
        />

        <dl className="mt-6 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
              <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>

        <a
          href={`https://store.steampowered.com/app/${game.steamAppId}/`}
          target="_blank"
          rel="noreferrer"
          className="mt-3 flex items-center justify-center gap-1.5 rounded-[12px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-[12px] font-bold text-[var(--text)] active:opacity-70"
        >
          在 Steam 查看原版 · {game.steamName} ↗
        </a>

        <RegionPriceCompare
          trackId={game.trackId}
          currentCc={meta.cc}
          currentName={game.name}
          rates={rates}
          onOpenRegion={setRegionRow}
        />

        <AppStoreProfile trackId={game.trackId} country={meta.cc} />
      </div>

      {regionRow ? (
        <RegionAppSheet
          row={regionRow}
          baseName={game.name}
          watched={watched}
          onToggleWatch={onToggleWatch}
          onClose={() => setRegionRow(null)}
          onOpenDeveloper={onOpenDeveloper}
        />
      ) : null}
    </div>,
    document.body,
  );
}

function ArcadeRow({ game, onOpen }: { game: ArcadeGame; onOpen?: (g: ArcadeGame) => void }) {
  const date = game.releaseDate ? String(game.releaseDate).slice(0, 10) : "";
  const inner = (
    <>
      {game.iconUrl ? (
        <img src={game.iconUrl} alt="" loading="lazy" className="h-14 w-14 flex-none rounded-[13px] bg-[var(--surface2)] object-cover" />
      ) : (
        <div className="h-14 w-14 flex-none rounded-[13px] bg-[var(--surface2)]" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-bold text-[var(--text)]">{game.name}</div>
        <div className="mt-0.5 truncate text-[10px] text-[var(--dim)]">{[game.sellerName, game.genre].filter(Boolean).join(" · ")}</div>
        <div className="mt-1 flex items-center gap-1.5">
          <span className="rounded-full bg-[var(--surface2)] px-2 py-[2px] font-mono text-[9px] text-[var(--accent)]">{game.arcadeKind}</span>
          {date ? <span className="font-mono text-[9px] text-[var(--dim2)]">{date}</span> : null}
        </div>
      </div>
      <span className="flex-none font-mono text-[9px] text-[var(--dim2)]">{onOpen ? "详情 →" : "商店 ↗"}</span>
    </>
  );
  const cls = "flex w-full items-center gap-3 rounded-[14px] border border-[var(--glass-edge)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--glass-hi)] backdrop-blur-md active:opacity-70";
  if (onOpen) {
    return (
      <button type="button" data-arcade-row onClick={() => onOpen(game)} aria-label={`查看 Arcade 详情：${game.name}`} className={cls}>
        {inner}
      </button>
    );
  }
  return (
    <a href={game.storeUrl ?? "#"} target="_blank" rel="noreferrer" data-arcade-row className={cls}>
      {inner}
    </a>
  );
}

function ArcadeBoard({ onOpen }: { onOpen?: (g: ArcadeGame) => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const query = useQuery({
    queryKey: ["arcadeGames"],
    queryFn: () => api.appleArcadeGames({}),
    staleTime: 6 * 60 * 60_000,
  });
  const games = query.data?.games ?? [];
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return games.filter(
      (g) =>
        (kind === "all" || g.arcadeKind === kind) &&
        (!t || g.name.toLowerCase().includes(t) || (g.sellerName ?? "").toLowerCase().includes(t)),
    );
  }, [games, kind, q]);
  return (
    <div className="mt-4 pb-2" data-board="arcade">
      <div className="relative mt-3">
        <input
          aria-label="搜索 Arcade 游戏"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索游戏名或开发者"
          className="w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-2.5 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]"
        />
      </div>
      <FilterRow label="类型">
        {ARCADE_KINDS.map((k) => (
          <FilterChip key={k.key} active={kind === k.key} onClick={() => setKind(k.key)}>{k.label}</FilterChip>
        ))}
      </FilterRow>
      {query.isPending ? (
        <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取 Arcade 清单…</p>
      ) : query.isError ? (
        <EmptyNote title="Arcade 清单暂时读不到" sub="Apple 接口没响应或网络超时，稍后重试。" />
      ) : shown.length === 0 ? (
        <EmptyNote title="没有匹配的游戏" sub="换个关键词，或把类型切回「全部」。" />
      ) : (
        <div className="mt-3 flex flex-col gap-[9px]">
          {shown.map((g) => <ArcadeRow key={g.trackId} game={g} onOpen={onOpen} />)}
        </div>
      )}
    </div>
  );
}

/** 价格以美区 USD 分计；0 表示当时处于限免。 */
function fmtCents(cents: number, currency = "USD"): string {
  if (cents === 0) return "免费";
  const sym = currency === "CNY" ? "¥" : "$";
  return `${sym}${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
}

/** 曲线上的一个点：inferred 表示「本站收录时标注的原价」，不是每日实测快照。 */
type PricePoint = { date: string; cents: number; inferred?: boolean };

/** 阶梯价格线：底部绿带是免费区间，实线为每日实测、虚线为收录原价锚点。 */
function PriceChart({
  points,
  currency,
  name,
  xLabels,
}: {
  points: PricePoint[];
  currency: string;
  name: string;
  xLabels?: { left: string; mid: string; right: string };
}) {
  const W = 320, H = 146, PL = 12, PR = 12, PT = 18, PB = 28;
  const n = points.length;
  if (n === 0) return null;
  const px = (i: number) => PL + (n <= 1 ? 0 : (i * (W - PL - PR)) / (n - 1));
  const max = Math.max(1, ...points.map((p) => p.cents));
  const realMax = Math.max(0, ...points.map((p) => p.cents));
  const py = (c: number) => PT + (1 - c / max) * (H - PT - PB);
  const step = (from: number, to: number) => {
    let d = `M ${px(from)} ${py(points[from]!.cents)}`;
    for (let i = from + 1; i <= to; i++) d += ` L ${px(i)} ${py(points[i - 1]!.cents)} L ${px(i)} ${py(points[i]!.cents)}`;
    return d;
  };
  const firstReal = points.findIndex((p) => !p.inferred);
  const cut = firstReal < 0 ? n - 1 : firstReal;
  const dashed = cut > 0 ? step(0, cut) : null;
  const solid = firstReal >= 0 && cut < n - 1 ? step(cut, n - 1) : null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 146 }} role="img" aria-label={`${name} 历史价格曲线`}>
      <rect x={PL} y={py(0) - 4} width={W - PL - PR} height={8} rx={4} fill="var(--free-bg)" />
      <line x1={PL} x2={W - PR} y1={py(0)} y2={py(0)} stroke="var(--free-ink)" strokeWidth={0.7} strokeDasharray="3 3" opacity={0.7} />
      {dashed ? <path d={dashed} fill="none" stroke="var(--dim2)" strokeWidth={1.8} strokeDasharray="4 3" strokeLinejoin="round" /> : null}
      {solid ? <path d={solid} fill="none" stroke="var(--text)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /> : null}
      {points.map((p, i) => (
        <circle
          key={i}
          cx={px(i)}
          cy={py(p.cents)}
          r={i === n - 1 ? 3.4 : 2.2}
          fill={p.inferred ? "var(--surface)" : p.cents === 0 ? "var(--free-ink)" : "var(--accent)"}
          stroke={p.inferred ? "var(--dim2)" : "none"}
          strokeWidth={p.inferred ? 1.3 : 0}
        />
      ))}
      <text x={PL} y={12} fontSize={9} fill="var(--dim2)" fontFamily="monospace">最高 {fmtCents(realMax, currency)}</text>
      {realMax === 0 ? <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={10} fill="var(--dim2)" fontFamily="monospace">观测期内始终免费</text> : null}
      <text x={PL} y={H - 7} fontSize={9} fill="var(--dim2)" fontFamily="monospace">{xLabels?.left ?? points[0]!.date.slice(5)}</text>
      <text x={W - PR} y={H - 7} textAnchor="end" fontSize={9} fill="var(--dim2)" fontFamily="monospace">{xLabels?.right ?? points[n - 1]!.date.slice(5)}</text>
      <text x={W / 2} y={H - 7} textAnchor="middle" fontSize={9} fill="var(--dim2)" fontFamily="monospace">{xLabels?.mid ?? `${n} 个点`}</text>
    </svg>
  );
}

/** 从 iosfree- / iosiap- 条目的 externalId 或领取链接里取 App Store ID。 */
function iosDealTrackId(deal: Deal): number | null {
  const m = /^ios(?:free|iap)-(\d+)/.exec(deal.externalId) ?? /\/id(\d+)/.exec(deal.claimUrl ?? "");
  return m?.[1] ? Number(m[1]) : null;
}

/** Apple 返回的是 /0x0ss.jpg 原图，列表里换成中等尺寸省流量。 */
function appShotThumb(u: string): string {
  return u.replace("/0x0ss.jpg", "/460x0w.jpg");
}
function fmtAppBytes(n: number | null): string {
  if (n == null || n <= 0) return "—";
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
}
function fmtAppDate(s: string | null): string {
  return s ? s.slice(0, 10) : "—";
}

/**
 * 三类 App 详情页共用的「App Store 官方资料」：官方大图、完整介绍、评分与规格。
 * 数据走服务端聚合的 Apple Lookup；接口失败时退回本站已收录的截图与中文介绍，
 * 不会让整个详情页空白。
 */
/**
 * 非 iOS 详情页（Epic / Steam / GOG 等）的介绍正文：非中文时自动补中文译文。
 * 译文走服务端 translateText，按文本指纹缓存；生成期间轮询，不阻塞首屏。
 */
function TranslatedIntro({
  text,
  heading,
  sourceLabel,
  collapsible = true,
}: {
  text: string;
  heading: string;
  sourceLabel?: string;
  collapsible?: boolean;
}) {
  const [view, setView] = useState<"zh" | "raw">("zh");
  const [expanded, setExpanded] = useState(false);
  const query = useQuery({
    queryKey: ["translateText", text],
    queryFn: () => api.translateText({ text }),
    enabled: text.length > 0,
    staleTime: Infinity,
    refetchInterval: (q) => {
      const data = q.state.data as TranslateTextData | undefined;
      return data?.translating ? 2500 : false;
    },
  });
  const zh = query.data?.zh ?? "";
  const hasZh = zh.length > 0;
  const shown = hasZh && view === "zh" ? zh : text;
  return (
    <section className="mt-6" data-translated-intro>
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">{heading}</h2>
          {sourceLabel ? <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--dim2)]">{sourceLabel}</span> : null}
        </div>
        {hasZh ? <span className="font-mono text-[9px] text-[var(--dim2)]">中文翻译 · 仅供参考</span> : null}
      </div>
      {hasZh ? (
        <div className="mt-2 flex gap-1 rounded-[9px] bg-[var(--surface2)] p-0.5" role="tablist" aria-label="介绍语言">
          {(["zh", "raw"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={`flex-1 rounded-[7px] px-2 py-1.5 text-[11px] font-bold ${view === v ? "bg-[var(--surface)] text-[var(--text)] shadow-[var(--glass-hi)]" : "text-[var(--dim2)]"}`}
            >
              {v === "zh" ? "中文" : "原文"}
            </button>
          ))}
        </div>
      ) : null}
      {query.data?.translating && !hasZh ? (
        <p data-translated-pending className="mt-2 font-mono text-[10px] text-[var(--dim2)]">正在生成中文翻译，稍后自动显示…</p>
      ) : null}
      <p data-translated-body className={`mt-2 whitespace-pre-line text-sm leading-[1.7] text-[var(--dim)] ${collapsible && !expanded ? "line-clamp-6" : ""}`}>{shown}</p>
      {collapsible && shown.length > 220 ? (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-1.5 font-mono text-[10px] font-bold text-[var(--accent)]">
          {expanded ? "收起 ∧" : "展开全文 ∨"}
        </button>
      ) : null}
    </section>
  );
}

function AppStoreProfile({
  trackId,
  country,
  introZh,
  fallbackImages = [],
}: {
  trackId: number | null;
  country?: string;
  introZh?: string | null;
  fallbackImages?: string[];
}) {
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [showIntro, setShowIntro] = useState(false);
  const [showOfficial, setShowOfficial] = useState(false);
  const [descView, setDescView] = useState<"zh" | "raw">("zh");
  const query = useQuery({
    queryKey: ["appStoreDetail", trackId, country ?? "us"],
    queryFn: () => api.appStoreDetail({ trackId: trackId!, country }),
    enabled: trackId != null,
    staleTime: 30 * 60_000,
    // 中文译文是后台生成的，生成期间每 2.5 秒回来取一次。
    refetchInterval: (q) => {
      const data = q.state.data as AppStoreDetailData | undefined;
      return data?.translating ? 2500 : false;
    },
  });
  const d: AppStoreDetailData | undefined = query.data;
  const officialShots = [...(d?.screenshots ?? []), ...(d?.ipadScreenshots ?? [])];
  const images = officialShots.length ? officialShots : fallbackImages;
  const shotCount = images.length;
  useEffect(() => {
    if (lightbox == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
      if (e.key === "ArrowRight") setLightbox((i) => (i == null ? i : (i + 1) % Math.max(1, shotCount)));
      if (e.key === "ArrowLeft") setLightbox((i) => (i == null ? i : (i - 1 + shotCount) % Math.max(1, shotCount)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, shotCount]);
  if (trackId == null) return null;

  const zh = (introZh ?? "").trim();
  const official = d?.description?.trim() ?? "";
  // 有些新收录的条目中文介绍字段里其实是未翻译的英文，和官方原文重复；
  // 只在确实含中文（或没有原文可读）时才单独展示「应用介绍」。
  const showZh = zh.length > 0 && (/[\u4e00-\u9fff]/.test(zh) || !official);
  const zhDesc = d?.descriptionZh?.trim() ?? "";
  const hasZhDesc = zhDesc.length > 0;
  const translatingDesc = d?.translating === true && !hasZhDesc;
  const shownDesc = hasZhDesc && descView === "zh" ? zhDesc : official;
  const big = lightbox != null ? images[lightbox] : null;
  const allRows: [string, string][] = [
    ["开发者", d?.sellerName ?? "—"],
    ["类别", d?.genres?.length ? d.genres.join(" / ") : "—"],
    ["当前版本", d?.version ?? "—"],
    ["应用大小", fmtAppBytes(d?.fileSizeBytes ?? null)],
    ["系统要求", d?.minOsVersion ? `iOS ${d.minOsVersion} 或更高` : "—"],
    ["支持语言", d?.languages?.length ? `${d.languages.length} 种` : "—"],
    ["年龄分级", d?.contentRating ?? "—"],
    ["上架日期", fmtAppDate(d?.releaseDate ?? null)],
    ["最近更新", fmtAppDate(d?.updatedDate ?? null)],
  ];
  const rows = allRows.filter(([, v]) => v !== "—");
  const rating = d?.rating ?? null;
  const ratingCount = d?.ratingCount ?? null;

  return (
    <section className="mt-6" data-app-store-profile>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">App Store 官方资料</h2>
        <span className="font-mono text-[9px] text-[var(--dim2)]">APP STORE · DETAIL</span>
      </div>

      {query.isPending ? (
        <p className="mt-2 py-8 text-center text-sm text-[var(--dim)]">正在读取 App Store 官方资料…</p>
      ) : null}
      {query.isError || d?.ok === false ? (
        <p className="mt-2 font-mono text-[9px] leading-[1.6] text-[var(--warn)]">官方资料接口暂时没响应，截图与介绍改用本站已收录的内容。</p>
      ) : null}

      {rating != null && rating > 0 ? (
        <div className="mt-2 flex items-center gap-4 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 shadow-[var(--glass-hi)]">
          <div className="flex-none text-center">
            <div className="font-num text-[26px] font-bold leading-none text-[var(--text)]">{rating.toFixed(1)}</div>
            <div className="mt-1 font-mono text-[9px] text-[var(--dim2)]">满分 5 分</div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-bold text-[var(--accent)]">★ {rating.toFixed(1)}</div>
            <div className="mt-1 truncate font-mono text-[9px] text-[var(--dim2)]">
              {ratingCount != null ? `${ratingCount.toLocaleString()} 个评分` : "用户评分"}
              {d?.contentRating ? ` · ${d.contentRating}` : ""}
              {d?.genres?.[0] ? ` · ${d.genres[0]}` : ""}
            </div>
          </div>
          {d?.formattedPrice ? (
            <div className="flex-none text-right">
              <div className="text-[13px] font-bold text-[var(--free-ink)]">{d.formattedPrice}</div>
              <div className="mt-1 font-mono text-[9px] text-[var(--dim2)]">{d.country.toUpperCase()} 区现价</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {images.length ? (
        <>
          <div className="mt-4 flex items-baseline justify-between">
            <h3 className="text-[12px] font-bold text-[var(--text)]">应用截图</h3>
            <span className="font-mono text-[9px] text-[var(--dim2)]">共 {images.length} 张 · 点开看大图</span>
          </div>
          <div className="mt-2 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="App Store 官方截图">
            {images.map((u, i) => (
              <button
                key={`${u}-${i}`}
                type="button"
                data-app-shot
                onClick={() => setLightbox(i)}
                aria-label={`查看截图 ${i + 1}`}
                className="h-[248px] w-[140px] flex-none snap-start overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--surface2)]"
              >
                <img src={appShotThumb(u)} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        </>
      ) : null}

      {showZh ? (
        <div className="mt-4">
          <h3 className="text-[12px] font-bold text-[var(--text)]">应用介绍</h3>
          <p className={`mt-2 whitespace-pre-line text-[13px] leading-[1.8] text-[var(--dim)] ${showIntro ? "" : "line-clamp-6"}`}>{zh}</p>
          {zh.length > 180 ? (
            <button type="button" onClick={() => setShowIntro((v) => !v)} className="mt-1.5 font-mono text-[10px] font-bold text-[var(--accent)]">
              {showIntro ? "收起 ∧" : "展开全文 ∨"}
            </button>
          ) : null}
        </div>
      ) : null}

      {official ? (
        <div className="mt-4 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--glass-hi)]" data-app-desc>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[12px] font-bold text-[var(--text)]">详细介绍</h3>
            <span className="flex-none font-mono text-[9px] text-[var(--dim2)]">
              {hasZhDesc && descView === "zh"
                ? d?.descZhSource === "cn-store" ? "国区官方中文" : "中文翻译"
                : "APPLE 官方"}
            </span>
          </div>
          {hasZhDesc ? (
            <div className="mt-2 flex gap-1 rounded-[9px] bg-[var(--surface2)] p-0.5" role="tablist" aria-label="介绍语言">
              {(["zh", "raw"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={descView === v}
                  onClick={() => setDescView(v)}
                  className={`flex-1 rounded-[7px] px-2 py-1.5 text-[11px] font-bold ${descView === v ? "bg-[var(--surface)] text-[var(--text)] shadow-[var(--glass-hi)]" : "text-[var(--dim2)]"}`}
                >
                  {v === "zh" ? "中文" : "原文"}
                </button>
              ))}
            </div>
          ) : null}
          {translatingDesc ? (
            <p data-app-desc-pending className="mt-2 font-mono text-[10px] leading-[1.6] text-[var(--dim2)]">正在生成中文翻译，稍后自动显示；可先查看原文。</p>
          ) : null}
          <p data-app-desc-body className={`mt-2 whitespace-pre-line text-[12px] leading-[1.75] text-[var(--dim)] ${showOfficial ? "" : "line-clamp-5"}`}>{shownDesc}</p>
          {shownDesc.length > 220 ? (
            <button type="button" onClick={() => setShowOfficial((v) => !v)} className="mt-1.5 font-mono text-[10px] font-bold text-[var(--accent)]">
              {showOfficial ? "收起 ∧" : "展开全文 ∨"}
            </button>
          ) : null}
          {d?.releaseNotes && showOfficial ? (
            <p className="mt-3 border-t border-[var(--border)] pt-3 font-mono text-[10px] leading-[1.6] text-[var(--dim2)]">此版本更新：{d.releaseNotesZh ?? d.releaseNotes}</p>
          ) : null}
        </div>
      ) : null}

      <AppStoreReviews trackId={trackId} country={country ?? "us"} />

      {rows.length ? (
        <dl className="mt-4 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
              <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <p className="mt-2 font-mono text-[9px] leading-[1.7] text-[var(--dim2)]">
        截图、介绍与规格来自 Apple 官方 App Store{d?.country ? `（${d.country.toUpperCase()} 区）` : ""}，每 30 分钟刷新；实际价格与下载以商店页为准。{d?.descZhSource === "cn-store" ? " 中文介绍取自该 App 在国区 App Store 的官方文案。" : d?.descZhSource === "machine" ? " 中文介绍由机器翻译，仅供参考，以官方原文为准。" : ""}
      </p>

      {big
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" role="dialog" aria-modal="true" aria-label="截图大图" onClick={() => setLightbox(null)}>
              <img src={big} alt="" onClick={(e) => e.stopPropagation()} className="max-h-[86vh] max-w-full rounded-[12px] object-contain" />
              {images.length > 1 ? (
                <>
                  <button type="button" aria-label="上一张" onClick={(e) => { e.stopPropagation(); setLightbox((i) => (i == null ? i : (i - 1 + images.length) % images.length)); }} className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-2xl leading-none text-white">‹</button>
                  <button type="button" aria-label="下一张" onClick={(e) => { e.stopPropagation(); setLightbox((i) => (i == null ? i : (i + 1) % images.length)); }} className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-2xl leading-none text-white">›</button>
                </>
              ) : null}
              <button type="button" onClick={() => setLightbox(null)} aria-label="关闭大图" className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-lg text-white">✕</button>
              <span className="absolute bottom-6 left-0 right-0 text-center font-mono text-[11px] text-white/70">
                {(lightbox ?? 0) + 1} / {images.length}
              </span>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

/** 复用一个已缓存的 App Store 详情查询，只取开发者信息（artistId / artistName）。
 *  与 AppStoreProfile 共用 queryKey，命中 30 分钟缓存，不会重复打 Apple。 */
function useAppStoreDeveloper(trackId: number | null, country: string) {
  const query = useQuery({
    queryKey: ["appStoreDetail", trackId, country ?? "us"],
    queryFn: () => api.appStoreDetail({ trackId: trackId!, country }),
    enabled: trackId != null,
    staleTime: 30 * 60_000,
  });
  return query.data;
}

/** 详情页头部右侧的「获取 / 关注」按钮组，仿 App Store 排版：
 *  上一个是跳转商店的「获取」（显示 免费 / 价格），下一个是 star 切换的「关注」。 */
function AppStoreGetFollow({
  getLabel,
  storeUrl,
  watched,
  onToggleWatch,
  showFollow = true,
}: {
  getLabel: string;
  storeUrl: string | null | undefined;
  watched: boolean;
  onToggleWatch: () => void;
  showFollow?: boolean;
}) {
  return (
    <div className="flex flex-none flex-col items-stretch gap-2 self-start">
      {storeUrl ? (
        <a
          href={storeUrl}
          target="_blank"
          rel="noreferrer"
          aria-label="在 App Store 获取"
          className="flex h-9 min-w-[88px] items-center justify-center rounded-full bg-grad px-5 text-[13px] font-bold text-[var(--accent-ink)] active:opacity-80"
        >
          {getLabel}
        </a>
      ) : (
        <span className="flex h-9 min-w-[88px] items-center justify-center rounded-full bg-[var(--surface2)] px-5 text-[13px] font-bold text-[var(--dim2)]">
          {getLabel}
        </span>
      )}
      {showFollow ? (
      <button
        type="button"
        onClick={onToggleWatch}
        aria-pressed={watched}
        aria-label={watched ? "取消关注" : "关注"}
        className={`flex h-9 min-w-[88px] items-center justify-center gap-1 rounded-full border px-5 text-[13px] font-bold transition-colors ${
          watched ? "border-transparent bg-grad text-[var(--accent-ink)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
        }`}
      >
        <span className="text-[14px] leading-none">{watched ? "★" : "☆"}</span>
        关注
      </button>
      ) : null}
    </div>
  );
}

/** 详情页标题下方可点击的开发者入口（仿 App Store：蓝色名称 + 右箭头）。 */
function DeveloperLink({
  name,
  artistId,
  onOpen,
}: {
  name: string | null;
  artistId: number | null;
  onOpen: (artistId: number, name: string) => void;
}) {
  if (!artistId || !name) return null;
  return (
    <button
      type="button"
      onClick={() => onOpen(artistId, name)}
      className="mt-3 flex w-full items-center justify-between rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left shadow-[var(--glass-hi)] active:opacity-80"
      aria-label={`查看开发者 ${name} 的全部应用`}
    >
      <div className="min-w-0">
        <div className="truncate text-[15px] font-bold text-[var(--accent)]">{name}</div>
        <div className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--dim2)]">开发者 · DEVELOPER</div>
      </div>
      <span className="ml-2 flex-none text-[20px] leading-none text-[var(--dim2)]">›</span>
    </button>
  );
}

type AppStoreReview = {
  id: string;
  author: string | null;
  title: string | null;
  content: string | null;
  rating: number | null;
  version: string | null;
  updated: string | null;
};

function fmtReviewDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(iso);
  if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  return iso;
}

const reviewStars = (rating: number | null) => {
  const n = Math.max(0, Math.min(5, Math.round(rating ?? 0)));
  return "★".repeat(n) + "☆".repeat(5 - n);
};

function ReviewItem({ review }: { review: AppStoreReview }) {
  // 点「译」才发翻译请求；服务端是异步翻译（先回 translating:true 再后台生成），
  // 所以这里按 translating 轮询，译文就绪后自动替换，不需要用户再点一次。
  const [wanted, setWanted] = useState(false);
  const [view, setView] = useState<"zh" | "raw">("zh");
  const content = review.content ?? "";
  const hasLatin = /[A-Za-z]/.test(content);
  const query = useQuery({
    queryKey: ["translateText", content],
    queryFn: () => api.translateText({ text: content }),
    enabled: wanted && content.length > 0,
    staleTime: Infinity,
    refetchInterval: (q) => {
      const data = q.state.data as TranslateTextData | undefined;
      return data?.translating ? 2500 : false;
    },
  });
  const zh = query.data?.zh ?? "";
  const hasZh = zh.length > 0;
  const pending = wanted && !hasZh && (query.isPending || query.data?.translating === true);
  const failed = wanted && !hasZh && !pending && query.isSuccess && query.data?.needed === true;
  // 服务端判定这段文字本来就不需要翻译（中文占比已经足够）：直接收起按钮。
  const notNeeded = wanted && !hasZh && !pending && query.isSuccess && query.data?.needed === false;
  const shown = wanted && hasZh && view === "zh" ? zh : content;
  return (
    <div className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-[var(--glass-hi)]" data-review>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-bold text-[var(--text)]">{review.author ?? "匿名用户"}</span>
        <span className="flex-none font-mono text-[10px] text-[var(--accent)]">{reviewStars(review.rating)}</span>
      </div>
      <div className="mt-0.5 flex items-center gap-2 font-mono text-[9px] text-[var(--dim2)]">
        {review.version ? <span>v{review.version}</span> : null}
        {review.updated ? <span>{fmtReviewDate(review.updated)}</span> : null}
        {hasZh ? <span className="text-[var(--accent)]">中文翻译</span> : null}
      </div>
      {review.title ? <div className="mt-2 text-[13px] font-bold text-[var(--text)]">{review.title}</div> : null}
      <p className="mt-1 whitespace-pre-line text-[12.5px] leading-[1.7] text-[var(--dim)]">{shown}</p>
      {hasLatin && !notNeeded ? (
        <button
          type="button"
          data-review-translate
          onClick={() => {
            if (pending) return;
            if (hasZh) setView((v) => (v === "zh" ? "raw" : "zh"));
            else if (failed) void query.refetch();
            else setWanted(true);
          }}
          className="mt-2 font-mono text-[10px] font-bold text-[var(--accent)]"
        >
          {pending ? "翻译中…" : hasZh ? (view === "zh" ? "查看原文" : "看译文") : failed ? "译（暂不可用，点击重试）" : "译"}
        </button>
      ) : null}
    </div>
  );
}

/** 用户评价区：拉取 Apple customer-reviews，逐条可点「译」翻译成中文。 */
function AppStoreReviews({ trackId, country }: { trackId: number | null; country: string }) {
  const query = useQuery({
    queryKey: ["appStoreReviews", trackId, country ?? "us"],
    queryFn: () => api.appStoreReviews({ trackId: trackId!, country }),
    enabled: trackId != null,
    staleTime: 30 * 60_000,
  });
  if (trackId == null) return null;
  const reviews = query.data?.reviews ?? [];
  return (
    <section className="mt-6" data-app-reviews>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">用户评价</h2>
        <span className="font-mono text-[9px] text-[var(--dim2)]">APPLE REVIEWS</span>
      </div>
      {query.isPending ? (
        <p className="mt-2 py-6 text-center text-sm text-[var(--dim)]">正在读取用户评价…</p>
      ) : query.isError ? (
        <p className="mt-2 font-mono text-[9px] text-[var(--warn)]">评价接口暂无响应。</p>
      ) : reviews.length === 0 ? (
        <p className="mt-2 text-[12px] text-[var(--dim)]">该应用在 App Store 暂无用户评价。</p>
      ) : (
        <div className="mt-3 flex flex-col gap-2.5">
          {reviews.map((r) => (
            <ReviewItem key={r.id} review={r} />
          ))}
        </div>
      )}
    </section>
  );
}

type DeveloperApp = {
  trackId: number;
  name: string;
  iconUrl: string | null;
  genre: string | null;
  rating: number | null;
  ratingCount: number | null;
  formattedPrice: string | null;
  price: number | null;
  storeUrl: string | null;
};

/** 应用内「开发者」页：列出该开发者在 App Store 的全部应用，点条目进详情。 */
function DeveloperView({
  artistId,
  name,
  country,
  onClose,
  onOpenApp,
}: {
  artistId: number;
  name: string | null;
  country: string;
  onClose: () => void;
  onOpenApp: (app: DeveloperApp) => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const query = useQuery({
    queryKey: ["developerApps", artistId, country ?? "us"],
    queryFn: () => api.developerApps({ artistId, country }),
    staleTime: 30 * 60_000,
  });
  const apps = query.data?.apps ?? [];
  return createPortal(
    <div
      className="v-scroll-only fixed inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={`开发者：${name ?? ""}`}
      data-developer-view
      {...swipe.handlers}
      style={swipe.style}
    >
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回"
            className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]"
          >
            ← 返回
          </button>
          <div className="min-w-0">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--dim2)]">DEVELOPER</div>
            <div className="truncate text-[15px] font-bold text-[var(--text)]">{name ?? "开发者"}</div>
          </div>
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-[22px] pb-24 pt-5">
        {query.isPending ? (
          <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取开发者应用…</p>
        ) : query.isError || query.data?.ok === false ? (
          <p className="py-10 text-center font-mono text-[10px] text-[var(--warn)]">开发者应用接口暂无响应。</p>
        ) : apps.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-[var(--dim)]">该开发者在 App Store 暂无其它应用。</p>
        ) : (
          <div className="flex flex-col gap-2">
            {apps.map((a) => {
              const rating = a.rating != null && a.rating > 0 ? `★ ${a.rating.toFixed(1)}` : null;
              return (
                <button
                  key={a.trackId}
                  type="button"
                  onClick={() => onOpenApp(a)}
                  className="flex w-full items-center gap-3 rounded-[14px] border border-[var(--glass-edge)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--glass-hi)] backdrop-blur-md active:opacity-70"
                >
                  {a.iconUrl ? (
                    <img src={a.iconUrl} alt="" loading="lazy" className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)] object-cover" />
                  ) : (
                    <div className="h-12 w-12 flex-none rounded-[12px] bg-[var(--surface2)]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-bold text-[var(--text)]">{a.name}</div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--dim)]">
                      {[a.genre, rating].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="flex-none text-right">
                    <div className="text-[11px] font-bold text-[var(--accent)]">{a.price === 0 ? "免费" : a.formattedPrice ?? ""}</div>
                    <div className="font-mono text-[9px] text-[var(--dim2)]">详情 →</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** 限免 App 详情页里的历史价格曲线：实线是本站每日的 Apple 官方价格快照，
 *  应用进入观察名单之前的时段，用收录时标注的原价补一个虚线锚点作为降价起点。 */
function AppPriceHistory({ deal }: { deal: Deal }) {
  const isIos = deal.appStore === true && /^ios(?:free|iap)-/.test(deal.externalId);
  const trackId = isIos ? iosDealTrackId(deal) : null;
  const query = useQuery({
    queryKey: ["freeHistory"],
    queryFn: () => api.freeHistory({}),
    enabled: trackId != null,
    staleTime: 30 * 60_000,
  });
  if (!isIos || trackId == null) return null;

  const rec = query.data?.apps.find((a) => a.trackId === trackId);
  const currency = rec?.currency ?? "USD";
  const baseCents = deal.worthCents ?? 0;
  const pubDate = (deal.publishedAt ?? "").slice(0, 10);
  const until = query.data?.until ?? new Date().toISOString().slice(0, 10);
  const real: PricePoint[] = (rec?.points ?? []).map((p) => ({ date: p.date, cents: p.cents }));
  const firstReal = real[0];
  const points: PricePoint[] = [];
  // 只有首个实测点已是 0 元（或还没有实测点）时才接原价锚点，
  // 否则会凭空画出一段并不存在的涨价。
  if (baseCents > 0 && pubDate && (!firstReal || pubDate < firstReal.date) && (!real.length || real[0]!.cents === 0)) {
    points.push({ date: pubDate, cents: baseCents, inferred: true });
  }
  points.push(...real);
  if (points.length === 0) {
    points.push({ date: pubDate || query.data?.since || until, cents: baseCents, inferred: true });
    points.push({ date: until, cents: 0, inferred: true });
  } else if (points.every((p) => p.inferred)) {
    points.push({ date: until, cents: 0, inferred: true });
  }

  const currentCents = rec?.currentCents ?? 0;
  const wasCents = rec?.wasCents ?? baseCents;
  const freeDays = rec?.freeDays ?? points.filter((p) => p.cents === 0).length;
  const freeWindows = rec?.freeWindows ?? (points.some((p) => p.cents === 0) ? 1 : 0);
  const hasSnapshot = real.length > 0;
  const hasAnchor = points.some((p) => p.inferred);
  const isIap = deal.externalId.startsWith("iosiap-");
  const resumed = hasSnapshot && currentCents > 0 && deal.status === "active";
  const rows: [string, string][] = [
    ["最新快照价", fmtCents(currentCents, currency)],
    ["收录原价", baseCents > 0 ? fmtCents(baseCents, "USD") : "未标注"],
    ["历史最高", fmtCents(wasCents, currency)],
    ["限免次数", `${freeWindows} 次`],
    ["免费天数", `${freeDays} 天`],
    ["观测区间", hasSnapshot ? `${rec?.firstDate ?? ""} → ${rec?.lastDate ?? ""}` : "尚未开始累积"],
  ];
  return (
    <section className="mt-6" data-app-price-history>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-serif text-[16px] font-bold text-[var(--text)]">历史价格曲线</h2>
        <span className="font-mono text-[9px] text-[var(--dim2)]">APP STORE · PRICE HISTORY</span>
      </div>
      <div className="mt-2 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[var(--glass-hi)]">
        {query.isPending ? (
          <p className="py-10 text-center text-sm text-[var(--dim)]">正在读取历史价格…</p>
        ) : query.isError ? (
          <p className="py-10 text-center text-sm text-[var(--dim)]">历史价格暂时读不到，稍后重试</p>
        ) : (
          <>
            <PriceChart
              points={points}
              currency={currency}
              name={deal.title}
              xLabels={hasSnapshot ? undefined : { left: "收录时", mid: "原价 → 现价", right: "今日" }}
            />
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 font-mono text-[9px] text-[var(--dim2)]">
              {hasSnapshot ? <span><i className="mr-1 inline-block h-[2px] w-3 align-middle" style={{ background: "var(--text)" }} />每日实测</span> : null}
              {hasAnchor ? <span><i className="mr-1 inline-block h-[2px] w-3 align-middle" style={{ background: "var(--dim2)" }} />收录原价（虚线）</span> : null}
              <span><i className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: "var(--free-ink)" }} />底部绿带 = 0 元免费线</span>
            </div>
          </>
        )}
      </div>
      <dl className="mt-3 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] shadow-[var(--glass-hi)]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
            <dd className="text-right font-medium text-[var(--text)]">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 font-mono text-[9px] leading-[1.7] text-[var(--dim2)]">
        {hasSnapshot
          ? "实线为本站每日调用 Apple 官方 Lookup 记录的美区价格（0 元即当日限免），不是连续监控；应用首次进入观察名单之前没有实测数据。"
          : "该应用尚未进入每日价格观察名单，曲线暂以本站收录时标注的原价与当前核验价绘制；进入名单后会逐日累积实测快照。"}
        {hasAnchor ? " 虚线段为收录时标注的原价，用于标出降价起点。" : ""}
        {isIap ? " 本条为内购限免，曲线记录的是 App 本体价格，内购项价格不在其中。" : ""}
        {resumed ? " 注意：最近一次快照已恢复原价，领取前请在 App Store 确认当前价格。" : ""}
      </p>
    </section>
  );
}

function AppsPage({
  deals,
  now,
  onOpen,
  hideClaimed,
  hideHidden,
  authToken,
}: {
  deals: Deal[];
  now: number;
  onOpen: (d: Deal) => void;
  hideClaimed: boolean;
  hideHidden: boolean;
  authToken?: string;
}) {
  const [chip, setChip] = useState<"free" | "iap" | "drop" | "watch">("free");
  const [subTab, setSubTab] = useState<AppSubTab>("free");
  // 排行榜条目先落在应用内详情页，由详情页再决定去商店或加关注。
  const [detailRank, setDetailRank] = useState<{ app: RankingApp; meta: RankingMeta } | null>(null);
  // Arcade 条目同样先落在应用内详情页。
  const [detailArcade, setDetailArcade] = useState<ArcadeGame | null>(null);
  // PC 移植游戏同样先落应用内详情页（Steam 评价 + 各区价格对比）。
  const [detailPc, setDetailPc] = useState<{ game: PcPort; meta: PcPortMeta } | null>(null);
  // 降价条目也先落在应用内详情页（价格曲线 + 官方资料），再由用户决定去商店。
  const [detailDrop, setDetailDrop] = useState<AppPrice | null>(null);
  const [detailStore, setDetailStore] = useState<StoreApp | null>(null);
  // 详情页点开发者名进「开发者」页：列出该开发者全部 App。
  const [developerView, setDeveloperView] = useState<{ artistId: number; name: string | null; country: string } | null>(null);
  const queryClient = useQueryClient();
  // 关注直接复用详情页那颗「收藏」（同一张 marks 表），所以两边状态天然一致。
  const toggleSave = useMutation({
    mutationFn: (deal: Deal) => api.toggleMark({ dealId: deal.id, kind: "saved", authToken }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["deals"] });
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    },
  });
  const onToggleSave = (deal: Deal) => toggleSave.mutate(deal);
  // 降价 App 是价格跟踪表里的一行、不一定是 deal，所以它的关注存在本机
  //（trackId 列表）：换设备会丢，但不会和别人共享同一个后端时串号。
  const [watchTracks, setWatchTracks] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem("fgame-watch-tracks");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x): x is number => typeof x === "number") : [];
    } catch {
      return [];
    }
  });
  const toggleTrack = (trackId: number) => {
    setWatchTracks((prev) => {
      const next = prev.includes(trackId) ? prev.filter((x) => x !== trackId) : [...prev, trackId];
      try {
        localStorage.setItem("fgame-watch-tracks", JSON.stringify(next));
      } catch {
        /* 隐私模式下写不了，至少本次会话内有效 */
      }
      return next;
    });
  };
  // Full-catalogue search hits are neither deals nor rows in the price-watch
  // table, so there is no dealId to write into `marks`. Store the complete
  // entry locally (same trade-off as price-drop watches) and list them in
  // their own section on the 关注 page.
  const [storeWatch, setStoreWatch] = useState<StoreApp[]>(() => {
    try {
      const raw = localStorage.getItem("fgame-store-watch");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr)
        ? arr.filter((x): x is StoreApp => !!x && typeof x.trackId === "number" && typeof x.name === "string")
        : [];
    } catch {
      return [];
    }
  });
  const toggleStoreWatch = (app: StoreApp) => {
    setStoreWatch((prev) => {
      const next = prev.some((x) => x.trackId === app.trackId)
        ? prev.filter((x) => x.trackId !== app.trackId)
        : [app, ...prev];
      try {
        localStorage.setItem("fgame-store-watch", JSON.stringify(next));
      } catch {
        /* 隐私模式下写不了，至少本次会话内有效 */
      }
      return next;
    });
  };
  const storeWatchIds = useMemo(() => new Set(storeWatch.map((x) => x.trackId)), [storeWatch]);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const deferredSearch = useDeferredValue(search);
  // 区服在分类行右侧的小下拉里切换（默认国区），只影响「本体限免」的
  // 筛选口径与全库搜索的 storefront。
  const [region, setRegion] = useState<string>(() => {
    try {
      const saved = localStorage.getItem("fgame-ios-region");
      if (saved && IOS_REGION_TABS.some((t) => t.code === saved)) return saved;
    } catch { /* ignore */ }
    return "cn";
  });
  const changeRegion = (code: string) => {
    setRegion(code);
    try { localStorage.setItem("fgame-ios-region", code); } catch { /* ignore */ }
  };
  const pricesQuery = useQuery({ queryKey: ["appPrices"], queryFn: () => api.listAppPrices({}) });

  const q = deferredSearch.trim().toLowerCase();
  const activeTab = IOS_REGION_TABS.find((t) => t.code === region) ?? IOS_REGION_TABS[1]!;
  const storeCountry = activeTab.cc;
  // The search box used to filter ONLY the collected deals / price drops, so
  // any app not currently on a giveaway showed three empty sections. Now it
  // also queries Apple's full catalogue for the selected storefront.
  const storeQuery = useQuery({
    queryKey: ["appStoreSearch", storeCountry, deferredSearch.trim()],
    queryFn: () => api.searchAppStore({ query: deferredSearch.trim(), country: storeCountry }),
    enabled: deferredSearch.trim().length >= 2,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const storeHits = storeQuery.data?.apps ?? [];

  // 把某区服下可见的 iOS 限免条目取出，并把领取链接换成该区 App Store。
  // 旧数据（regions 为空）按「国区」兜底，保持兼容。
  const regionFree = useMemo(() => {
    return deals
      .filter((d) => {
        if (!d.appStore || d.status !== "active") return false;
        const codes = d.regions && d.regions.length ? d.regions : ["cn"];
        if (region === "all") return true;
        return codes.includes(region);
      })
      .map((d) => {
        if (region === "all" || !d.claimUrl) return d;
        const swapped = d.claimUrl.replace(
          /(apps\.apple\.com\/)([a-z]{2})(\/)/i,
          (_m, a, _cc, c) => `${a}${activeTab.cc}${c}`,
        );
        return { ...d, claimUrl: swapped };
      });
  }, [deals, region, activeTab.cc]);

  // 两组分开：iosfree-* 是「App 本体限免」，iosiap-* 是「内购限免」
  //（本体本来免费，值钱的是某个内购现在 0 元）。合并行两样都算，但仍
  // 归在「本体限免」组里，靠卡片上的紫色内购徽标提示。
  const visibleApps = useMemo(
    () =>
      regionFree.filter(
        (d) =>
          (!hideClaimed || !d.claimed) &&
          (!hideHidden || !d.hidden) &&
          (!q || `${d.title} ${d.titleZh ?? ""}`.toLowerCase().includes(q)),
      ),
    [regionFree, hideClaimed, hideHidden, q],
  );
  // 内购限免条目只核验了国区（内购价格按 cn 页面读的），所以不跟着
  // 上面的区服切换走，也不做链接换区 —— 否则切到美区会整组消失。
  const iapOnlyApps = useMemo(
    () =>
      deals.filter(
        (d) =>
          d.externalId.startsWith("iosiap-") &&
          d.status === "active" &&
          (!hideClaimed || !d.claimed) &&
          (!hideHidden || !d.hidden) &&
          (!q || `${d.title} ${d.titleZh ?? ""}`.toLowerCase().includes(q)),
      ),
    [deals, hideClaimed, hideHidden, q],
  );
  const freeApps = useMemo(
    () => visibleApps.filter((d) => !d.externalId.startsWith("iosiap-")),
    [visibleApps],
  );
  const apps = pricesQuery.data?.apps ?? [];
  const drops = apps.filter((a) => a.isDrop && (!q || a.name.toLowerCase().includes(q)));

  // 「我关注的」= 收藏过的应用条目（本体限免 + 内购限免，跨区服，不跟
  // 区服切换走；隐藏/已领开关也不影响，关注了就该看得见）+ 收藏过的
  // 降价 App（降价行本身不是一个 deal，靠 dealId 关联到详情条目）。
  const watchHit = (d: Deal) => !q || `${d.title} ${d.titleZh ?? ""}`.toLowerCase().includes(q);
  const watchFree = useMemo(
    () => deals.filter((d) => d.appStore && d.saved && !d.externalId.startsWith("iosiap-") && watchHit(d)),
    [deals, q],
  );
  const watchIap = useMemo(
    () => deals.filter((d) => d.externalId.startsWith("iosiap-") && d.saved && watchHit(d)),
    [deals, q],
  );
  const watchDrops = useMemo(
    () => apps.filter((a) => a.isDrop && watchTracks.includes(a.trackId) && (!q || a.name.toLowerCase().includes(q))),
    [apps, watchTracks, q],
  );
  const watchStore = useMemo(
    () => storeWatch.filter((a) => !q || a.name.toLowerCase().includes(q)),
    [storeWatch, q],
  );
  // 分类行不再显示计数，只保留「关注」是否有内容来判断空态。
  const countWatch =
    deals.filter((d) => d.appStore && d.saved && !d.externalId.startsWith("iosiap-")).length +
    deals.filter((d) => d.externalId.startsWith("iosiap-") && d.saved).length +
    apps.filter((a) => a.isDrop && watchTracks.includes(a.trackId)).length +
    storeWatch.length;

  // 板块切换条要落在每个板块的「01 / xxx」标题之下，所以由父级生成、各板块
  // 自己插到标题后面；否则它会变成压在标题上方的第二条横条。
  const subTabsRow = (
    <div
      role="group"
      aria-label="应用板块切换"
      data-app-subtabs
      className="mb-1 mt-1 flex gap-1 rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] p-1"
    >
      {APP_SUB_TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          aria-pressed={subTab === t.key}
          onClick={() => setSubTab(t.key)}
          className={`flex-1 rounded-[10px] py-2 text-[11.5px] font-bold leading-none transition-colors ${
            subTab === t.key ? "bg-grad text-[var(--accent-ink)]" : "text-[var(--dim)]"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );

  const openDeveloperApp = (a: DeveloperApp) => {
    setDetailStore({
      trackId: a.trackId,
      name: a.name,
      iconUrl: a.iconUrl,
      storeUrl: a.storeUrl,
      sellerName: developerView?.name ?? null,
      genre: a.genre,
      price: a.price ?? 0,
      formattedPrice: a.formattedPrice ?? (a.price === 0 ? "免费" : ""),
      currency: "USD",
      rating: a.rating,
      ratingCount: a.ratingCount,
      collected: false,
      tag: null,
      dealId: null,
    });
  };

  return (
    <div>
      {developerView ? (
        <DeveloperView
          artistId={developerView.artistId}
          name={developerView.name}
          country={developerView.country}
          onClose={() => setDeveloperView(null)}
          onOpenApp={(a) => {
            setDeveloperView(null);
            openDeveloperApp(a);
          }}
        />
      ) : null}
      {detailRank ? (
        <RankingDetail
          app={detailRank.app}
          meta={detailRank.meta}
          watched={storeWatchIds.has(detailRank.app.trackId)}
          onToggleWatch={() => toggleStoreWatch(rankingToStoreApp(detailRank.app))}
          onClose={() => setDetailRank(null)}
          onOpenDeveloper={(id, n) => setDeveloperView({ artistId: id, name: n, country: detailRank.meta.cc })}
        />
      ) : null}
      {detailDrop ? (
        <DropDetail
          app={detailDrop}
          watched={watchTracks.includes(detailDrop.trackId)}
          onToggleWatch={() => toggleTrack(detailDrop.trackId)}
          onClose={() => setDetailDrop(null)}
          onOpenDeveloper={(id, n) => setDeveloperView({ artistId: id, name: n, country: "us" })}
        />
      ) : null}
      {detailStore ? (
        <StoreDetail
          app={detailStore}
          country={storeCountry}
          watched={storeWatchIds.has(detailStore.trackId)}
          onToggleWatch={() => toggleStoreWatch(detailStore)}
          onClose={() => setDetailStore(null)}
          onOpenDeveloper={(id, n) => setDeveloperView({ artistId: id, name: n, country: storeCountry })}
        />
      ) : null}
      {detailArcade ? (
        <ArcadeDetail
          game={detailArcade}
          watched={storeWatchIds.has(detailArcade.trackId)}
          onToggleWatch={() => toggleStoreWatch(arcadeToStoreApp(detailArcade))}
          onClose={() => setDetailArcade(null)}
          onOpenDeveloper={(id, n) => setDeveloperView({ artistId: id, name: n, country: "us" })}
        />
      ) : null}
      {detailPc ? (
        <PcPortDetail
          game={detailPc.game}
          meta={detailPc.meta}
          watched={storeWatchIds.has(detailPc.game.trackId)}
          onToggleWatch={() => toggleStoreWatch(pcPortToStoreApp(detailPc.game, detailPc.meta.cc))}
          onClose={() => setDetailPc(null)}
          onOpenDeveloper={(id, n) => setDeveloperView({ artistId: id, name: n, country: detailPc.meta.cc })}
        />
      ) : null}
      <div className="flex items-end gap-2 pb-1 pt-4">
        <h1 className="font-serif text-[26px] font-black leading-none text-[var(--text)]">应用</h1>
        <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-[var(--dim2)]">iOS APPS</span>
        {/* 搜索框缩成标题行右侧的小胶囊，和「限免情报」同一位置：限免页筛条目 +
            App Store 全库，排行榜页筛当前榜单，PC 移植页筛移植名录。
            Arcade 有自己的搜索框，切过去时不显示。 */}
        {subTab === "free" || subTab === "ranking" || subTab === "pc" ? (
          <div className="relative ml-auto w-[45%] max-w-[186px] flex-none">
            <input
              ref={searchRef}
              aria-label={subTab === "ranking" ? "搜索当前榜单" : subTab === "pc" ? "搜索 PC 移植游戏" : "搜索应用"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                // 手机上点键盘的「搜索 / 确认」后必须主动收键盘，否则键盘
                // 挂在下面挡住 App Store 全库结果；blur 在 WKWebView 里
                // 也能可靠触发键盘下落。中文输入法候选未上屏时（isComposing）
                // 的 Enter 是「选字」，不能收键盘。
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              enterKeyHint="search"
              placeholder={subTab === "ranking" ? "搜索当前榜单" : subTab === "pc" ? "搜索移植游戏" : "搜索应用 / 全库"}
              className="h-[26px] w-full rounded-full border border-[var(--border)] bg-[var(--surface2)] pl-3 pr-8 text-[11.5px] leading-none text-[var(--text)] outline-none backdrop-blur-md focus:border-[var(--accent)]"
            />
            {search ? (
              <SearchClearButton
                onClear={() => {
                  setSearch("");
                  searchRef.current?.focus();
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {/* 三个板块切换条紧贴「应用」标题，正文里的「01 / xxx」再往下排。 */}
      <div className="mt-3">{subTabsRow}</div>
      {subTab === "ranking" ? (
        <RankingBoard initialRegion={region} search={search} onOpen={(app, meta) => setDetailRank({ app, meta })} />
      ) : subTab === "arcade" ? (
        <ArcadeBoard onOpen={(g) => setDetailArcade(g)} />
      ) : subTab === "pc" ? (
        <PcPortBoard initialRegion={region} search={search} onOpen={(g, meta) => setDetailPc({ game: g, meta })} />
      ) : (
        <div className="mt-4">
      {/* 极简分类行：本体｜内购｜降价｜关注。板块大标题、计数、区服行与
          说明文字都去掉，这一页只留切换与列表。 */}
      <div role="tablist" aria-label="限免分类" data-free-tabs className="mt-1 flex items-center gap-2.5">
        {(
          [
            { key: "free", label: "本体" },
            { key: "iap", label: "内购" },
            { key: "drop", label: "降价" },
            { key: "watch", label: "关注" },
          ] as const
        ).map((t, i) => (
          <Fragment key={t.key}>
            {i > 0 ? <span className="text-[11px] leading-none text-[var(--dim2)]">|</span> : null}
            <button
              type="button"
              role="tab"
              aria-selected={chip === t.key}
              onClick={() => setChip(t.key)}
              // 固定 18px 行高 + 伪元素下划线：不用 padding-bottom + border，
              // 那样文字会被顶高，和右侧区服下拉的文字不在同一条水平线。
              className={`relative h-[18px] text-[13px] leading-[18px] transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full ${
                chip === t.key
                  ? "font-bold text-[var(--text)] after:bg-[var(--accent)]"
                  : "text-[var(--dim2)] after:bg-transparent"
              }`}
            >
              {t.label}
            </button>
          </Fragment>
        ))}
        {/* 区服只留一个很小的下拉，别把刚精简掉的整条筛选行搬回来。 */}
        <label className="relative ml-auto flex flex-none items-center" data-region-select>
          <span className="sr-only">App Store 区服</span>
          <select
            aria-label="App Store 区服"
            value={region}
            onChange={(e) => changeRegion(e.target.value)}
            className="h-[18px] appearance-none rounded-full border border-[var(--border)] bg-[var(--surface2)] py-0 pl-2.5 pr-[19px] text-[11px] font-semibold leading-none text-[var(--dim)] outline-none focus:border-[var(--accent)]"
          >
            {IOS_REGION_TABS.map((t) => (
              <option key={t.code} value={t.code}>
                {t.label}
              </option>
            ))}
          </select>
          {/* 原生 select 的自带小箭头会被 appearance-none 干掉，自绘一个
              细 chevron，比文字 ▾ 在小字号下清楚。 */}
          <svg
            aria-hidden="true"
            viewBox="0 0 10 6"
            fill="none"
            className="pointer-events-none absolute right-[7px] h-[4px] w-[7px] text-[var(--dim2)]"
          >
            <path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </label>
      </div>

      {q.length >= 2 ? (
        <>
          <SectionHead no="01" title="App Store 全库" en={`SEARCH · ${activeTab.label.toUpperCase()}`} />
          {storeQuery.isPending ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">正在搜索 App Store…</p>
          ) : storeQuery.isError ? (
            <EmptyNote title="App Store 搜索暂时不可用" sub="Apple 接口没响应或网络超时，稍后重试；下方本站收录清单不受影响。" />
          ) : storeHits.length > 0 ? (
            <>
              <div className="flex flex-col gap-[9px]">
                {storeHits.map((a) => (
                  <StoreRow
                    key={a.trackId}
                    app={a}
                    watched={storeWatchIds.has(a.trackId)}
                    onToggleWatch={toggleStoreWatch}
                    onOpen={(x) => setDetailStore(x)}
                  />
                ))}
              </div>
              <p className="mt-2 font-mono text-[9px] leading-[1.5] text-[var(--dim2)]">
                点右侧 ☆ 关注任意应用，之后在「关注」页随时回看（关注存在本设备）。
              </p>
            </>
          ) : (
            <EmptyNote
              title={`${activeTab.label}没找到「${deferredSearch.trim()}」`}
              sub="换个名字或少打几个字试试；下方是本站收录清单的匹配结果。"
            />
          )}
          {storeHits.some((a) => a.tag) ? (
            <p className="mt-2 font-mono text-[9px] leading-[1.5] text-[var(--dim2)]">
              带徽标的应用本站也已收录（本体限免 / 内购限免 / 降价），往下看对应区块可点进详情。
            </p>
          ) : null}
        </>
      ) : null}

      {chip === "free" ? (
        <>
          {freeApps.length > 0 ? (
            <div className="mt-4 flex flex-col gap-[9px]">
              {freeApps.map((d) => {
                const codes = d.regions && d.regions.length ? d.regions : ["cn"];
                const badge = codes.map((c) => IOS_REGION_LABEL[c] ?? c).join("·");
                return <MiniRow key={d.id} deal={d} now={now} onOpen={onOpen} badge={badge} onToggleSave={onToggleSave} />;
              })}
            </div>
          ) : (
            <EmptyNote
              title={q ? "本站收录里没有匹配的限免应用" : region === "all" ? "暂无限免应用" : `${activeTab.label}暂无限免应用`}
              sub={
                q
                  ? "这不是页面没数据：上方是 App Store 全库结果，本站只收录经官方核验为 ¥0 的限免。清空搜索框可看全部收录。"
                  : region === "all"
                    ? "本页只收录 App Store 限免，确认上架的才会出现在这里。"
                    : "每条限免都经 App Store 官方价格核验才会收录。"
              }
            />
          )}
        </>
      ) : null}

      {chip === "iap" ? (
        <>
          {iapOnlyApps.length > 0 ? (
            <div className="mt-4 flex flex-col gap-[9px]">
              {iapOnlyApps.map((d) => {
                const codes = d.regions && d.regions.length ? d.regions : ["cn"];
                const badge = codes.map((c) => IOS_REGION_LABEL[c] ?? c).join("·");
                return <MiniRow key={d.id} deal={d} now={now} onOpen={onOpen} badge={badge} onToggleSave={onToggleSave} />;
              })}
            </div>
          ) : (
            <EmptyNote
              title={q ? "本站收录里没有匹配的内购限免" : "暂无内购限免"}
              sub={
                q
                  ? "上方 App Store 全库结果不受收录范围限制；清空搜索框可看全部已核验的内购限免。"
                  : "每一轮都会逐区打开 App Store 官方应用页读内购标价（国区 / 美区 / 港区 / 日区 / 英区），发现本体免费且内购标 0 元就收进来。候选池 2000 多个 App 轮流扫，这一批暂时没扫到 0 元项。"
              }
            />
          )}
        </>
      ) : null}

      {chip === "drop" ? (
        <>
          {pricesQuery.isPending ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">加载中…</p>
          ) : drops.length > 0 ? (
            <div className="mt-4 flex flex-col gap-[9px]">
              {drops.map((a) => (
                <PriceRow
                  key={a.trackId}
                  app={a}
                  watched={watchTracks.includes(a.trackId)}
                  onToggleWatch={(x) => toggleTrack(x.trackId)}
                  onOpen={(x) => setDetailDrop(x)}
                />
              ))}
            </div>
          ) : (
            <EmptyNote
              title={q ? "本站收录里没有匹配的降价应用" : "暂无真实降价"}
              sub={q ? "上方 App Store 全库结果可查任意应用当前价；本站只对追踪中的应用记录历史价并标真实降价。" : "价格每天记录一次快照，现价低于记录到的历史价才会出现在这里。"}
            />
          )}
        </>
      ) : null}

      {chip === "watch" ? (
        countWatch === 0 ? (
          <EmptyNote
            title="还没有关注的 App"
            sub="在卡片右侧点 ☆（App Store 全库搜索结果、本体限免、内购限免、降价都能关注），或进详情点「收藏」；关注过的条目会一直留在这里，不受「隐藏已领」影响。"
          />
        ) : (
          <>
            {watchFree.length > 0 ? (
              <>
                <div className="mt-4 flex flex-col gap-[9px]">
                  {watchFree.map((d) => {
                    const codes = d.regions && d.regions.length ? d.regions : ["cn"];
                    const badge = codes.map((c) => IOS_REGION_LABEL[c] ?? c).join("·");
                    return <MiniRow key={d.id} deal={d} now={now} onOpen={onOpen} badge={badge} onToggleSave={onToggleSave} />;
                  })}
                </div>
              </>
            ) : null}
            {watchIap.length > 0 ? (
              <>
                <div className="mt-4 flex flex-col gap-[9px]">
                  {watchIap.map((d) => {
                    const codes = d.regions && d.regions.length ? d.regions : ["cn"];
                    const badge = codes.map((c) => IOS_REGION_LABEL[c] ?? c).join("·");
                    return <MiniRow key={d.id} deal={d} now={now} onOpen={onOpen} badge={badge} onToggleSave={onToggleSave} />;
                  })}
                </div>
              </>
            ) : null}
            {watchDrops.length > 0 ? (
              <>
                <div className="mt-4 flex flex-col gap-[9px]">
                  {watchDrops.map((a) => (
                    <PriceRow
                      key={a.trackId}
                      app={a}
                      watched={watchTracks.includes(a.trackId)}
                      onToggleWatch={(x) => toggleTrack(x.trackId)}
                      onOpen={(x) => setDetailDrop(x)}
                    />
                  ))}
                </div>
              </>
            ) : null}
            {watchStore.length > 0 ? (
              <>
                {/* 这一组原来漏了 mt-4：只关注了 App Store 应用（没有限免/降价）时，
                    卡片会直接顶到「本体｜内购｜降价｜关注」这行标签上。 */}
                <div className="mt-4 flex flex-col gap-[9px]">
                  {watchStore.map((a) => (
                    <StoreRow
                      key={a.trackId}
                      app={a}
                      watched
                      onToggleWatch={toggleStoreWatch}
                      onOpen={(x) => setDetailStore(x)}
                    />
                  ))}
                </div>
              </>
            ) : null}
          </>
        )
      ) : null}
        </div>
      )}
    </div>
  );
}

function GamesPage({
  deals,
  now,
  onOpen,
  hideClaimed,
  setHideClaimed,
  hideHidden,
  setHideHidden,
  onlySaved,
  setOnlySaved,
  onOpenPrimeClaim,
  session,
  onNeedLogin,
  onOpenBatchClaim,
}: {
  deals: Deal[];
  now: number;
  onOpen: (d: Deal) => void;
  hideClaimed: boolean;
  setHideClaimed: (v: boolean) => void;
  hideHidden: boolean;
  setHideHidden: (v: boolean) => void;
  onlySaved: boolean;
  setOnlySaved: (v: boolean | ((p: boolean) => boolean)) => void;
  onOpenPrimeClaim: () => void;
  session: Session | null;
  onNeedLogin: () => void;
  onOpenBatchClaim: (items: Deal[]) => void;
}) {
  const qc = useQueryClient();
  const [plat, setPlat] = useState<string>("all");
  // Prime 会员游戏阵容每月更新，且 Amazon 只在其博客公布、没有官方 API。
  // 打开游戏页时静默拉取一次服务端已接入的实时镜像（FreeToKeep），成功后
  // 让 deals 失效重取。6 小时节流 + 单挂载只跑一次，避免每次切 tab 都请求。
  const primeSyncDone = useRef(false);
  useEffect(() => {
    if (primeSyncDone.current) return;
    primeSyncDone.current = true;
    const KEY = "fgame-prime-sync-at";
    const last = Number(localStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    api.refreshPrimeLineup({})
      .then((r) => {
        localStorage.setItem(KEY, String(Date.now()));
        if (r.count > 0) void qc.invalidateQueries({ queryKey: ["deals"] });
      })
      .catch(() => { /* offline / mirror down: keep cached lineup */ });
  }, [qc]);

  // 与首页同一套筛选开关（共享状态），另加一个只在本页生效的「未领取」。
  const [unclaimedOnly, setUnclaimedOnly] = useState(false);
  const gameDeals = useMemo(() => deals.filter((d) => d.tags.includes("game") || d.tags.includes("dlc")), [deals]);
  const claimedCount = useMemo(() => gameDeals.filter((d) => d.claimed).length, [gameDeals]);
  const hiddenCount = useMemo(() => gameDeals.filter((d) => d.hidden).length, [gameDeals]);
  const savedCount = useMemo(() => gameDeals.filter((d) => d.saved).length, [gameDeals]);
  const filtersOn = plat !== "all" || unclaimedOnly || hideClaimed || hideHidden || onlySaved;
  const resetFilters = () => {
    setPlat("all");
    setUnclaimedOnly(false);
    setHideClaimed(false);
    setHideHidden(false);
    setOnlySaved(false);
  };
  // 长按多选：selecting 为多选模式开关，selOrder 按选中先后记条目 id
  // （队列就按这个顺序逐款领取）；状态挂在页面组件上，切平台 chip 不丢。
  const [selecting, setSelecting] = useState(false);
  const [selOrder, setSelOrder] = useState<number[]>([]);
  const exitSelecting = () => {
    setSelecting(false);
    setSelOrder([]);
  };
  const toggleSelect = (d: Deal) => {
    setSelOrder((prev) => (prev.includes(d.id) ? prev.filter((x) => x !== d.id) : [...prev, d.id]));
  };
  const handleLongPress = (d: Deal) => {
    if (selecting) {
      exitSelecting();
    } else {
      setSelecting(true);
      setSelOrder(d.inLibrary ? [] : [d.id]);
    }
  };
  const primeUnclaimed = useMemo(
    () => deals.filter((d) => d.gamePlatform === "prime" && d.status === "active" && !d.claimed).length,
    [deals],
  );
  const list = useMemo(
    () =>
      deals
        .filter(
          (d) =>
            (d.tags.includes("game") || d.tags.includes("dlc")) &&
            // Epic 手游不再单列分栏：和 PC 版一样进「Epic」/「全部」，
            // 卡片上仍保留「手游版 安卓/iOS」属性标签以便区分。
            // GamerPower 镜像的 Epic 手游 gamePlatform 仍是 other，用
            // gamePlatBucket 按「实为 Epic」归到 Epic，不再漏到「其他」。
            (plat === "all" ? true : gamePlatBucket(d) === plat) &&
            (!hideClaimed || !d.claimed) &&
            (!hideHidden || !d.hidden) &&
            (!onlySaved || d.saved) &&
            (!unclaimedOnly || !d.claimed),
        )
        .sort((a, b) => {
          if (plat === "prime") {
            // Prime 会员游戏：可领的按领取截止日从近到远，未上线的排最后按上线日。
            const au = a.status === "upcoming" ? 1 : 0;
            const bu = b.status === "upcoming" ? 1 : 0;
            if (au !== bu) return au - bu;
            if (au === 1) {
              return new Date(a.publishedAt ?? 0).getTime() - new Date(b.publishedAt ?? 0).getTime();
            }
            if (!a.endAt && !b.endAt) return 0;
            if (!a.endAt) return 1;
            if (!b.endAt) return -1;
            return new Date(a.endAt).getTime() - new Date(b.endAt).getTime();
          }
          if (!a.endAt && !b.endAt) return 0;
          if (!a.endAt) return 1;
          if (!b.endAt) return -1;
          return new Date(a.endAt).getTime() - new Date(b.endAt).getTime();
        }),
    [deals, plat, hideClaimed, hideHidden, onlySaved, unclaimedOnly],
  );
  const visibleSelectable = useMemo(() => list.filter((d) => !d.inLibrary), [list]);
  const selectAllVisible = () => {
    setSelOrder((prev) => {
      const next = [...prev];
      for (const d of visibleSelectable) {
        if (!next.includes(d.id)) next.push(d.id);
      }
      return next;
    });
  };
  const startClaim = () => {
    if (!session) {
      // 未登录站内账号：先去「我的」登录，绑定与验库都记在账号名下
      onNeedLogin();
      return;
    }
    const chosen = selOrder
      .map((id) => deals.find((d) => d.id === id))
      .filter((d): d is Deal => !!d);
    if (chosen.length === 0) return;
    exitSelecting();
    onOpenBatchClaim(chosen);
  };
  return (
    <div>
      <div className="flex items-end gap-2 pb-1 pt-4">
        <h1 className="font-serif text-[26px] font-black leading-none text-[var(--text)]">游戏</h1>
        <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-[var(--dim2)]">GAME GIVEAWAYS</span>
      </div>
      {selecting ? (
        <p className="pb-1 text-xs leading-relaxed text-[var(--dim)]">多选模式：点游戏切换选中，已入库的不可选；选好后点下方「一键入库」，逐款在官方页领取。</p>
      ) : null}
      <ChipsRow label="游戏平台筛选">
        {GAME_PLATFORMS.map((g) => (
          <Chip key={g.key} active={plat === g.key} onClick={() => setPlat(g.key)} label={g.label} ariaLabel={`游戏平台 ${g.label}`} />
        ))}
      </ChipsRow>
      {/* 和首页一致的筛选行：库里已有的游戏现在自动算「已领」，所以
          「隐藏已领」会一并把它们藏掉。计数只算游戏，不含应用/云服务。 */}
      {/* 短名 + 排序是为了 390px 一屏尽量放得下：常用的「隐藏已领 /
          不感兴趣 / 收藏」排前，重复的「未领」放最后，横滑一下就到。
          点「全部」即清空所有筛选，不用再单独放一个重置按钮。 */}
      <ChipsRow label="游戏筛选">
        <Chip active={!filtersOn} onClick={resetFilters} label="全部" ariaLabel="显示全部游戏（清除筛选）" />
        <Chip active={hideClaimed} onClick={() => setHideClaimed(!hideClaimed)} label="隐藏已领" count={claimedCount} ariaLabel="隐藏已领取游戏" />
        <Chip active={hideHidden} onClick={() => setHideHidden(!hideHidden)} label="不感兴趣" count={hiddenCount} ariaLabel="隐藏不感兴趣游戏" />
        <Chip active={onlySaved} onClick={() => setOnlySaved(!onlySaved)} label="收藏" count={savedCount} ariaLabel="只看我收藏的游戏" />
        <Chip active={unclaimedOnly} onClick={() => setUnclaimedOnly((v) => !v)} label="未领" ariaLabel="只看未领取游戏" />
      </ChipsRow>
      {plat === "prime" ? (
        <section className="mt-4 flex items-center gap-3 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="font-serif text-[15px] font-bold leading-tight text-[var(--text)]">一键领取 Prime 游戏</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
              {primeUnclaimed > 0 ? `${primeUnclaimed} 款未领，按截止日排队逐款领` : "当前没有未领的 Prime 游戏"}
            </p>
          </div>
          <button
            type="button"
            aria-label="打开 Prime 一键领取队列"
            onClick={onOpenPrimeClaim}
            className="cta-hard flex-none rounded-[14px] bg-grad px-4 py-2.5 text-[13px] font-bold text-[var(--accent-ink)]"
          >
            一键领取
          </button>
        </section>
      ) : null}
      <div className="mt-4">
        {plat === "prime" ? <SectionHead no="01" title="Prime 会员游戏" en="INCLUDED WITH PRIME" /> : null}
        {list.length > 0 ? (
          <>
            <div className="flex flex-col gap-[9px]">
              {list.map((d) => (
                <SelectableGameRow
                  key={d.id}
                  deal={d}
                  now={now}
                  selecting={selecting}
                  selected={selOrder.includes(d.id)}
                  onOpen={onOpen}
                  onToggle={toggleSelect}
                  onLongPressFire={handleLongPress}
                />
              ))}
            </div>
          </>
        ) : (
          <EmptyNote
            title={filtersOn ? "当前筛选没有游戏" : "这个平台暂时没有限免"}
            sub={filtersOn ? "关掉「隐藏已领」「只看收藏」等筛选，或点上面「重置」看看。" : "每日同步会按平台补齐 Epic / Steam / GOG 的赠送；Prime 会员游戏按官方领取截止日收录，过截止日的自动下架。"}
          />
        )}
      </div>
      {selecting ? (
        <>
          <div className="h-28" aria-hidden="true" />
          <div className="fixed inset-x-0 z-30" style={{ bottom: "calc(62px + env(safe-area-inset-bottom, 0px))" }}>
            <div className="mx-auto w-full max-w-3xl px-[22px]">
              <div className="flex items-center gap-2 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--chrome-bg-strong)] p-2.5 shadow-[var(--shadow)] backdrop-blur-[18px]">
                <span className="flex-none pl-1.5 text-[13px] font-bold text-[var(--text)]" aria-live="polite">
                  已选 {selOrder.length} 款
                </span>
                <button
                  type="button"
                  aria-label="全选当前筛选列表"
                  disabled={visibleSelectable.length === 0}
                  onClick={selectAllVisible}
                  className="flex-none rounded-full border border-[var(--border)] px-3 py-2 text-xs font-bold text-[var(--text)] disabled:opacity-40"
                >
                  全选
                </button>
                <span className="flex-1" />
                <button
                  type="button"
                  aria-label="退出多选模式"
                  onClick={exitSelecting}
                  className="flex-none rounded-full border border-[var(--border)] px-3 py-2 text-xs font-bold text-[var(--dim)]"
                >
                  退出
                </button>
                <button
                  type="button"
                  aria-label="一键入库：打开官方领取队列"
                  disabled={selOrder.length === 0}
                  onClick={startClaim}
                  className="cta-hard flex-none rounded-full bg-grad px-4 py-2 text-[13px] font-bold text-[var(--accent-ink)] disabled:opacity-40"
                >
                  一键入库
                </button>
              </div>
              <p className="mt-1.5 text-center text-[10.5px] leading-relaxed text-[var(--dim2)]">在官方页领取，空间负责排队与同步验库</p>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ---------- cloud page ----------

// Designed cover for cloud/AI entries whose official site publishes no
// usable cover image (or whose image failed to load): the service's
// brand-colour gradient + its name's initial. Never a stock photo or a
// fake screenshot. Known image-less curated services get their real
// brand hues; anything else derives a stable hue pair from its id.
const CLOUD_COVER_BRANDS: Record<string, { from: string; to: string }> = {
  "curated-ai-siliconflow": { from: "#3b4cc0", to: "#0e9de8" },
  "curated-ai-volcengine": { from: "#1664ff", to: "#00b8ff" },
};
const CLOUD_COVER_FALLBACKS: { from: string; to: string }[] = [
  { from: "#0f766e", to: "#2dd4bf" },
  { from: "#9a3412", to: "#f59e0b" },
  { from: "#334155", to: "#7d8aa5" },
  { from: "#065f46", to: "#34d399" },
  { from: "#7c2d12", to: "#fb923c" },
  { from: "#155e75", to: "#38bdf8" },
];

function cloudCoverDesign(deal: Deal): { from: string; to: string; initial: string; name: string } {
  const brand = CLOUD_COVER_BRANDS[deal.externalId];
  let pair = brand;
  if (!pair) {
    let h = 0;
    for (let i = 0; i < deal.externalId.length; i++) h = (h * 31 + deal.externalId.charCodeAt(i)) >>> 0;
    pair = CLOUD_COVER_FALLBACKS[h % CLOUD_COVER_FALLBACKS.length] ?? CLOUD_COVER_FALLBACKS[0];
  }
  const full = dealTitle(deal);
  const name = (full.split("·")[0] ?? full).trim() || full;
  const initial = (name.replace(/^[《「"'\s]+/, "").charAt(0) || "羊").toUpperCase();
  return { from: pair?.from ?? "#334155", to: pair?.to ?? "#64748b", initial, name };
}

/** 云服务 / AI 卡：横向长条（用户要求「不要大方块」）。
 * 左侧一枚方形品牌板（logo 优先，contain 不裁切），右侧标题 / 平台 /
 * 价格 / 时间一屏读完。整卡点击进详情，键盘可操作。 */
function CloudCard({ deal, now, onOpen }: { deal: Deal; now: number; onOpen: (deal: Deal) => void }) {
  const [imgFailed, setImgFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const cd = countdown(deal.endAt, now);
  const worth = money(deal.worthCents);
  const title = dealTitle(deal);
  const platLine = [categoryLabel(deal), platformZh(deal.platform)].filter(Boolean).join(" · ").toUpperCase();
  const design = cloudCoverDesign(deal);
  const showLogo = !!deal.logoUrl && !logoFailed;
  const showImg = !showLogo && !!deal.imageUrl && !imgFailed;
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`查看详情：${title}`}
      onClick={() => onOpen(deal)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(deal);
        }
      }}
      className={`flex cursor-pointer items-stretch gap-3 overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-2.5 shadow-[var(--glass-hi)] backdrop-blur-md transition-colors ${deal.hidden ? "opacity-60" : ""}`}
    >
      {/* square brand plate — never a wide 16:9 block */}
      <div className="relative h-[76px] w-[76px] flex-none overflow-hidden rounded-[12px] bg-[var(--surface2)]">
        {showLogo ? (
          <div className="absolute inset-0" style={{ background: "var(--logo-plate)" }}>
            <img
              src={deal.logoUrl ?? ""}
              alt=""
              loading="lazy"
              onError={() => setLogoFailed(true)}
              className="absolute inset-0 m-auto max-h-[62%] max-w-[68%] object-contain"
            />
          </div>
        ) : showImg ? (
          <img
            src={coverUrl(deal.imageUrl, 720) ?? ""}
            alt=""
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 flex flex-col items-center justify-center gap-0.5"
            style={{ background: `linear-gradient(120deg, ${design.from}, ${design.to})` }}
          >
            <span className="font-serif text-[30px] font-black leading-none text-white/95">{design.initial}</span>
            <span className="max-w-[86%] truncate text-[8px] font-bold tracking-[0.06em] text-white/85">{design.name}</span>
          </div>
        )}
        {deal.regionLocked ? (
          <span className="absolute left-1 top-1 rounded-full px-1.5 py-[2px] text-[8px] font-bold leading-none" style={{ background: "var(--warn-bg)", color: "var(--warn)" }}>锁区</span>
        ) : null}
      </div>

      {/* details column */}
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-[5px]">
        <h4 className="truncate text-[13px] font-bold leading-[1.25] text-[var(--text)]">{title}</h4>
        <p className="truncate font-mono text-[9px] tracking-[0.03em] text-[var(--dim2)]">{platLine}</p>
        <div className="flex items-baseline gap-[7px]">
          {deal.status === "upcoming" ? (
            <b className="text-xs font-bold text-[var(--text)]">{worth ? `原价 ${worth}` : "即将免费"}</b>
          ) : (
            <>
              <b className="text-xs font-bold text-[var(--free-ink)]">免费</b>
              {worth ? <s className="font-mono text-[10px] text-[var(--dim2)]">{worth}</s> : null}
            </>
          )}
          <span className={`ml-auto flex-none font-mono text-[9.5px] font-medium ${deal.claimed ? "text-[var(--free-ink)]" : "text-[var(--accent)]"}`}>
            {deal.claimed ? "已领取" : deal.status === "upcoming" ? (deal.publishedAt ? `${fmtDate(deal.publishedAt)} 开始` : "即将开始") : cd ? cd.text : "长期"}
          </span>
        </div>
      </div>
    </article>
  );
}

// ---------- 订阅追踪：云服务页入口卡片 + 二级页 ----------
type Subscription = {
  id: string;
  name: string;
  initial: string;
  color: string;
  region: string;
  plan: string;
  price: number;
  currency: string;
  billingDay: number | null;
  autoRenew: boolean;
  standalone: number | null; // 单买原价（本币），算「比单独订阅省多少」
};

const SUB_KEY = "fgame-subscriptions";
// 首次进入给一组示例订阅，打开就能看到「本月订阅」的样子，之后完全由用户增删改。
const DEFAULT_SUBSCRIPTIONS: Subscription[] = [
  { id: "sub-netflix", name: "Netflix", initial: "N", color: "#E50914", region: "us", plan: "高级版", price: 15.49, currency: "USD", billingDay: 14, autoRenew: true, standalone: 22 },
  { id: "sub-spotify", name: "Spotify", initial: "S", color: "#1DB954", region: "hk", plan: "家庭版", price: 44, currency: "HKD", billingDay: 21, autoRenew: true, standalone: null },
  { id: "sub-icloud", name: "iCloud+", initial: "i", color: "#3b82f6", region: "cn", plan: "2TB · 与家人共享", price: 6, currency: "CNY", billingDay: 21, autoRenew: true, standalone: null },
  { id: "sub-yt", name: "YouTube Premium", initial: "Y", color: "#FF0033", region: "in", plan: "个人版", price: 129, currency: "INR", billingDay: 3, autoRenew: true, standalone: null },
  { id: "sub-chatgpt", name: "ChatGPT Plus", initial: "C", color: "#10A37F", region: "us", plan: "", price: 20, currency: "USD", billingDay: 8, autoRenew: true, standalone: null },
  { id: "sub-applemusic", name: "Apple Music", initial: "A", color: "#FA57C1", region: "cn", plan: "学生版", price: 6, currency: "CNY", billingDay: null, autoRenew: false, standalone: null },
];
const SUB_REGION_LABEL: Record<string, string> = {
  cn: "国区", us: "美区", hk: "港区", tw: "中国台湾", jp: "日区", kr: "韩区",
  in: "印度区", sg: "新加坡区", gb: "英区", ca: "加区", au: "澳区", tr: "土耳其区",
};
const SUB_CURRENCIES = ["CNY", "USD", "HKD", "JPY", "INR", "GBP", "KRW", "SGD", "TWD", "AUD", "EUR", "CAD"];
const SUB_COLORS = ["#E50914", "#1DB954", "#3b82f6", "#FF0033", "#10A37F", "#FA57C1", "#f59e0b", "#8b5cf6", "#64748b"];

function loadSubscriptions(): Subscription[] {
  try {
    const raw = localStorage.getItem(SUB_KEY);
    if (raw == null) return DEFAULT_SUBSCRIPTIONS;
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v)) {
      return v
        .filter((x): x is Subscription => !!x && typeof x === "object" && typeof (x as Subscription).id === "string" && typeof (x as Subscription).name === "string")
        .map((x) => ({
          ...x,
          color: typeof x.color === "string" ? x.color : SUB_COLORS[0]!,
          region: typeof x.region === "string" ? x.region : "us",
          currency: typeof x.currency === "string" ? x.currency : "USD",
          plan: typeof x.plan === "string" ? x.plan : "",
          price: Number.isFinite(x.price) ? x.price : 0,
          billingDay: x.billingDay == null ? null : Math.min(31, Math.max(1, Number(x.billingDay) || 1)),
          autoRenew: x.autoRenew !== false,
          standalone: x.standalone == null ? null : Number(x.standalone),
          initial: typeof x.initial === "string" && x.initial ? x.initial : x.name.slice(0, 1).toUpperCase(),
        }));
    }
    return DEFAULT_SUBSCRIPTIONS;
  } catch {
    return DEFAULT_SUBSCRIPTIONS;
  }
}
function saveSubscriptions(list: Subscription[]) {
  try { localStorage.setItem(SUB_KEY, JSON.stringify(list)); } catch { /* 隐私模式忽略 */ }
}
function subCny(sub: Subscription, rates: Record<string, number> | null): number {
  const rate = rateFor(rates, sub.currency, sub.region) ?? 1;
  return rate > 0 ? sub.price / rate : sub.price;
}
function subRegionLabel(cc: string): string {
  return SUB_REGION_LABEL[cc] ?? cc.toUpperCase();
}
function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}
/** 下一个扣费日：过了本月 this 号就顺延到下月，31 号遇小月取当月最后一天。 */
function nextBillingDate(day: number, now: Date): Date {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = new Date(y, m, Math.min(day, daysInMonth(y, m)));
  if (d.getTime() < new Date(y, m, now.getDate()).getTime()) {
    return new Date(y, m + 1, Math.min(day, daysInMonth(y, m + 1)));
  }
  return d;
}

/** 云服务页顶部的「订阅追踪」入口卡：本月订阅总额 + 项数 + 省多少 + 柱状图装饰。 */
function SubscriptionEntryCard({
  subs,
  rates,
  onOpen,
}: {
  subs: Subscription[];
  rates: Record<string, number> | null;
  onOpen: () => void;
}) {
  const total = subs.reduce((s, x) => s + subCny(x, rates), 0);
  const saved = subs.reduce((s, x) => {
    if (x.standalone == null) return s;
    const rate = rateFor(rates, x.currency, x.region) ?? 1;
    return s + (x.standalone > x.price ? (x.standalone - x.price) / (rate || 1) : 0);
  }, 0);
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`管理我的订阅，本月订阅约 ${cnyAmount(total)} 元，共 ${subs.length} 项`}
      data-subscription-entry
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      className="relative cursor-pointer overflow-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--glass-hi)] backdrop-blur-md transition-colors active:opacity-80"
      style={{ background: "linear-gradient(135deg, var(--surface) 0%, var(--surface2) 100%)" }}
    >
      <div className="flex items-center gap-2 font-mono text-[9px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">
        <span className="text-[var(--accent)]">01 /</span> MY SUBSCRIPTIONS
        <span className="ml-auto flex items-center gap-0.5 text-[var(--dim)]">管理 <span aria-hidden>›</span></span>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono text-[12px] font-semibold text-[var(--dim)]">¥</span>
            <span className="font-serif text-[38px] font-black leading-none tracking-tight text-[var(--text)]">{cnyAmount(total)}</span>
          </div>
          <p className="mt-2 text-[11px] text-[var(--dim2)]">
            {subs.length} 项服务{saved > 0 ? ` · 比单独订阅省 ¥${cnyAmount(saved)}` : ""}
          </p>
        </div>
        <div className="flex h-11 flex-none items-end gap-[3px] opacity-70" aria-hidden="true">
          {[9, 16, 12, 22, 15, 28, 19].map((h, i) => (
            <span key={i} className="w-[4px] rounded-t-[2px] bg-grad" style={{ height: `${h}px`, opacity: 0.35 + i * 0.09 }} />
          ))}
        </div>
      </div>
    </article>
  );
}

/** 订阅编辑弹层（新增 / 编辑），复用全屏 portal。 */
function SubscriptionEditor({
  initial,
  onSave,
  onDelete,
  onClose,
}: {
  initial: Subscription | null;
  onSave: (s: Subscription) => void;
  onDelete: ((id: string) => void) | null;
  onClose: () => void;
}) {
  const blank: Subscription = {
    id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: "", initial: "", color: SUB_COLORS[0]!, region: "us", plan: "",
    price: 0, currency: "USD", billingDay: 1, autoRenew: true, standalone: null,
  };
  const [form, setForm] = useState<Subscription>(initial ? { ...initial } : blank);
  const set = <K extends keyof Subscription>(k: K, v: Subscription[K]) => setForm((f) => ({ ...f, [k]: v }));
  const canSave = form.name.trim().length > 0 && Number.isFinite(form.price) && form.price >= 0;
  const submit = () => {
    if (!canSave) return;
    onSave({
      ...form,
      name: form.name.trim(),
      initial: (form.initial.trim() || form.name.trim().slice(0, 1).toUpperCase()),
    });
  };
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60" role="dialog" aria-modal="true" aria-label={initial ? "编辑订阅" : "添加订阅"} onClick={onClose}>
      <div className="w-full max-w-3xl rounded-t-[20px] border-t border-[var(--border)] bg-[var(--surface)] px-5 pb-8 pt-4 shadow-[var(--glass-hi)]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-serif text-[18px] font-bold text-[var(--text)]">{initial ? "编辑订阅" : "添加订阅"}</h3>
          <button type="button" aria-label="关闭" onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)]">✕</button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="col-span-2 block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">服务名称</span>
            <input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="如 Netflix" className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">区服</span>
            <select value={form.region} onChange={(e) => { const cc = e.target.value; set("region", cc); if (CC_CURRENCY[cc]) set("currency", CC_CURRENCY[cc]!); }} className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none">
              {Object.entries(SUB_REGION_LABEL).map(([cc, label]) => <option key={cc} value={cc}>{label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">套餐 / 备注</span>
            <input value={form.plan} onChange={(e) => set("plan", e.target.value)} placeholder="如 家庭版" className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">价格（本币）</span>
            <input type="number" min="0" step="0.01" value={form.price} onChange={(e) => set("price", Number(e.target.value))} className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">币种</span>
            <select value={form.currency} onChange={(e) => set("currency", e.target.value)} className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none">
              {SUB_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">每月扣费日</span>
            <input type="number" min="1" max="31" value={form.billingDay ?? ""} onChange={(e) => set("billingDay", e.target.value === "" ? null : Math.min(31, Math.max(1, Number(e.target.value))))} placeholder="不自动扣费则留空" className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">单买原价（可选）</span>
            <input type="number" min="0" step="0.01" value={form.standalone ?? ""} onChange={(e) => set("standalone", e.target.value === "" ? null : Number(e.target.value))} placeholder="用于算省多少" className="w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]" />
          </label>
          <div className="col-span-2 flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2">
            <span className="text-[12px] font-bold text-[var(--text)]">自动续费</span>
            <button type="button" role="switch" aria-checked={form.autoRenew} onClick={() => set("autoRenew", !form.autoRenew)} className={`relative h-[22px] w-[40px] rounded-full transition-colors ${form.autoRenew ? "bg-grad" : "bg-[var(--border)]"}`}>
              <span className={`absolute top-[3px] h-4 w-4 rounded-full bg-white transition-all ${form.autoRenew ? "left-[21px]" : "left-[3px]"}`} />
            </button>
          </div>
          <div className="col-span-2">
            <span className="mb-1 block text-[10px] font-bold text-[var(--dim2)]">标识色</span>
            <div className="flex flex-wrap gap-2">
              {SUB_COLORS.map((c) => (
                <button key={c} type="button" aria-label={`选择颜色 ${c}`} onClick={() => set("color", c)} className={`h-6 w-6 rounded-full border-2 ${form.color === c ? "border-[var(--accent)]" : "border-transparent"}`} style={{ background: c }} />
              ))}
            </div>
          </div>
        </div>
        <div className="mt-5 flex items-center gap-3">
          {onDelete ? (
            <button type="button" onClick={() => onDelete(form.id)} className="rounded-full border border-[var(--warn)] px-4 py-2 text-[12px] font-bold text-[var(--warn)]">删除</button>
          ) : null}
          <button type="button" onClick={submit} disabled={!canSave} className="ml-auto rounded-full bg-grad px-6 py-2 text-[13px] font-bold text-[var(--accent-ink)] disabled:opacity-40">保存</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 订阅追踪二级页：01 本月订阅 / 02 订阅中的服务 / 03 即将扣费。 */
function SubscriptionPage({
  rates,
  now,
  onClose,
}: {
  rates: Record<string, number> | null;
  now: number;
  onClose: () => void;
}) {
  const swipe = useRankingSwipeBack(onClose);
  const [subs, setSubs] = useState<Subscription[]>(loadSubscriptions);
  const [editing, setEditing] = useState<Subscription | null | undefined>(undefined);
  useEffect(() => { saveSubscriptions(subs); }, [subs]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && editing === undefined) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, editing]);

  const total = subs.reduce((s, x) => s + subCny(x, rates), 0);
  const saved = subs.reduce((s, x) => {
    if (x.standalone == null) return s;
    const rate = rateFor(rates, x.currency, x.region) ?? 1;
    return s + (x.standalone > x.price ? (x.standalone - x.price) / (rate || 1) : 0);
  }, 0);
  const today = new Date(now);
  const upcoming = subs
    .filter((x) => x.autoRenew && x.billingDay != null)
    .map((x) => ({ sub: x, date: nextBillingDate(x.billingDay!, today) }))
    .map((x) => ({ ...x, days: Math.round((x.date.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000) }))
    .filter((x) => x.days <= 7)
    .sort((a, b) => a.days - b.days);

  const upsert = (s: Subscription) => {
    setSubs((list) => {
      const i = list.findIndex((x) => x.id === s.id);
      if (i < 0) return [...list, s];
      const next = [...list]; next[i] = s; return next;
    });
    setEditing(undefined);
  };
  const remove = (id: string) => { setSubs((list) => list.filter((x) => x.id !== id)); setEditing(undefined); };

  return createPortal(
    <div className="v-scroll-only fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="订阅追踪" data-subscription-page {...swipe.handlers} style={swipe.style}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          <button type="button" onClick={onClose} aria-label="返回云服务" className="flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-bold text-[var(--text)]">← 返回</button>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--dim2)]">SUBSCRIPTIONS</span>
          <button type="button" onClick={() => setEditing(null)} aria-label="添加订阅" className="ml-auto rounded-full bg-grad px-3 py-[7px] text-[11px] font-bold text-[var(--accent-ink)]">＋ 添加</button>
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-[22px] pb-12 pt-6">
        {/* 01 本月订阅 */}
        <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim2)]"><span className="text-[var(--accent)]">01 /</span> 本月订阅 <span className="text-[var(--dim2)]">THIS MONTH</span></div>
        <div className="mt-3 rounded-[18px] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--glass-hi)]" style={{ background: "linear-gradient(135deg, var(--surface) 0%, var(--surface2) 100%)" }}>
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="flex items-baseline gap-1.5"><span className="font-mono text-[14px] font-semibold text-[var(--dim)]">¥</span><span className="font-serif text-[42px] font-black leading-none text-[var(--text)]">{cnyAmount(total)}</span></div>
              <p className="mt-2 text-[11px] text-[var(--dim2)]">{subs.length} 项服务{saved > 0 ? ` · 比单独订阅省 ¥${cnyAmount(saved)}` : ""}</p>
            </div>
            <div className="flex h-12 flex-none items-end gap-[3px] opacity-70" aria-hidden="true">
              {[9, 16, 12, 22, 15, 28, 19].map((h, i) => <span key={i} className="w-[4px] rounded-t-[2px] bg-grad" style={{ height: `${h}px`, opacity: 0.35 + i * 0.09 }} />)}
            </div>
          </div>
        </div>

        {/* 02 订阅中的服务 */}
        <div className="mt-7 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim2)]"><span className="text-[var(--accent)]">02 /</span> 订阅中的服务 <span className="text-[var(--dim2)]">ACTIVE</span></div>
        <div className="mt-3 overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--glass-hi)]">
          {subs.length ? subs.map((x, i) => {
            const cny = subCny(x, rates);
            const meta = [subRegionLabel(x.region), x.plan, x.billingDay != null ? `每月 ${x.billingDay} 日续费` : "无扣费日"].filter(Boolean).join(" · ");
            return (
              <button key={x.id} type="button" onClick={() => setEditing(x)} aria-label={`编辑订阅 ${x.name}`} className={`flex w-full items-center gap-3 px-3 py-[11px] text-left ${i ? "border-t border-[var(--border)]" : ""} active:opacity-70`}>
                <span className="flex h-[38px] w-[38px] flex-none items-center justify-center rounded-[11px] text-[17px] font-black text-white" style={{ background: x.color }}>{x.initial}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-bold text-[var(--text)]">{x.name}</span>
                    {x.autoRenew ? <span className="h-[6px] w-[6px] flex-none rounded-full bg-[#22c55e]" aria-label="自动续费中" /> : null}
                  </span>
                  <span className="mt-[3px] block truncate text-[10px] text-[var(--dim2)]">{x.autoRenew ? meta : `${subRegionLabel(x.region)}${x.plan ? ` · ${x.plan}` : ""} · 已关闭自动续费`}</span>
                </span>
                <span className="flex-none text-right">
                  <span className="block font-mono text-[12px] font-bold text-[var(--text)]">¥{cnyAmount(cny)}<span className="text-[9px] font-medium text-[var(--dim2)]">/月</span></span>
                  {x.currency !== "CNY" ? <span className="block font-mono text-[9px] text-[var(--dim2)]">{x.currency} {x.price}</span> : null}
                </span>
              </button>
            );
          }) : <p className="px-3 py-6 text-center text-[11px] text-[var(--dim2)]">还没有订阅，点右上「＋ 添加」录入</p>}
        </div>

        {/* 03 即将扣费 */}
        <div className="mt-7 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim2)]"><span className="text-[var(--accent)]">03 /</span> 即将扣费 <span className="text-[var(--dim2)]">UPCOMING</span></div>
        <div className="mt-3 overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--glass-hi)]">
          {upcoming.length ? upcoming.map(({ sub: x, date, days }, i) => (
            <button key={x.id} type="button" onClick={() => setEditing(x)} className={`flex w-full items-center gap-3 px-3 py-[11px] text-left ${i ? "border-t border-[var(--border)]" : ""} active:opacity-70`}>
              <span className="flex h-[38px] w-[38px] flex-none items-center justify-center rounded-[11px] text-[16px] font-black text-white" style={{ background: x.color }}>{x.initial}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-[var(--text)]">{x.name}</span>
                <span className="mt-[3px] block truncate text-[10px] text-[var(--dim2)]">{date.getMonth() + 1}月{date.getDate()}日 · {x.plan || "自动续费"}{days === 0 ? " · 今天" : ""}</span>
              </span>
              <span className="flex-none font-mono text-[12px] font-bold text-[var(--warn)]">¥{cnyAmount(subCny(x, rates))}</span>
            </button>
          )) : <p className="px-3 py-6 text-center text-[11px] text-[var(--dim2)]">未来 7 天没有待扣费的订阅</p>}
        </div>
        <p className="mt-4 text-center font-mono text-[9px] leading-relaxed text-[var(--dim2)]">价格按当前汇率折算成人民币，仅供参考 · 实际扣费以各订阅平台账单为准</p>
      </div>
      {editing !== undefined ? (
        <SubscriptionEditor
          initial={editing}
          onSave={upsert}
          onDelete={editing ? remove : null}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
    </div>,
    document.body,
  );
}

function CloudPage({
  deals, now, onOpen, hideClaimed, hideHidden, onOpenSubscriptions,
}: {
  deals: Deal[]; now: number; onOpen: (d: Deal) => void; hideClaimed: boolean; hideHidden: boolean;
  onOpenSubscriptions: () => void;
}) {
  const [chip, setChip] = useState<"all" | "cloud" | "ai">("all");
  const subs = useMemo(loadSubscriptions, []);
  const subRates = useCnyRates(true);
  const list = useMemo(
    () =>
      deals.filter(
        (d) =>
          (chip === "all" ? d.tags.includes("cloud") || d.tags.includes("ai") : d.tags.includes(chip)) &&
          (!hideClaimed || !d.claimed) &&
          (!hideHidden || !d.hidden),
      ),
    [deals, chip, hideClaimed, hideHidden],
  );
  return (
    <div>
      <div className="flex items-end gap-2 pb-1 pt-4">
        <h1 className="font-serif text-[26px] font-black leading-none text-[var(--text)]">云服务</h1>
        <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-[var(--dim2)]">CLOUD &amp; AI</span>
      </div>
      <div className="mt-3">
        <SubscriptionEntryCard subs={subs} rates={subRates} onOpen={onOpenSubscriptions} />
      </div>
      <div className="mt-6">
        <ChipsRow label="云服务筛选">
        <Chip active={chip === "all"} onClick={() => setChip("all")} label="全部" ariaLabel="全部云服务与 AI" />
        <Chip active={chip === "cloud"} onClick={() => setChip("cloud")} label="云服务" ariaLabel="只看云服务" />
        <Chip active={chip === "ai"} onClick={() => setChip("ai")} label="AI" ariaLabel="只看 AI 额度" />
        </ChipsRow>
      </div>
      <div className="mt-4">
        {list.length > 0 ? (
          <div className="flex flex-col gap-3">
            {list.map((d) => (
              <CloudCard key={d.id} deal={d} now={now} onOpen={onOpen} />
            ))}
          </div>
        ) : (
          <EmptyNote title="暂无内容" />
        )}
      </div>
    </div>
  );
}

// ---------- Steam official OpenID login ("Sign in through Steam") ----------
// Steam's official third-party login is OpenID 2.0: the panel opens
// steamcommunity.com's login page with openid.return_to set to THIS
// page's own address plus a one-time bind ticket (steamOpenIdStart).
// The user types their Steam password only on Steam's site; Steam then
// redirects back to this page with a signed assertion in the query
// string. The returned page instance reads the assertion from its own
// address bar and submits it to steamOpenIdVerify, which relays it to
// Steam's check_authentication endpoint — no copying, no pasting, and
// the password never touches this app. The ticket (not the browser
// session) ties the return to the right in-app account, so the flow
// still completes when the popup lives in a different browser context.
function buildSteamOpenIdUrl(ticket: string): string {
  // Steam OpenID only accepts an http(s) realm, and return_to must live under
  // it. In the native app `window.location.origin` is `capacitor://localhost`,
  // which Steam rejects with a BLANK page — the exact "steamcommunity.com
  // white screen" seen on device. Always use the public https origin instead.
  // The sharecode must survive the round trip: the callback page is a fresh
  // browser context with no access cookie yet.
  const base = oauthPublicBase();
  const sc = oauthSharecode();
  const returnTo = `${base}/?sharecode=${encodeURIComponent(sc)}&steam_ticket=${encodeURIComponent(ticket)}`;
  const q = new URLSearchParams({
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "checkid_setup",
    "openid.return_to": returnTo,
    "openid.realm": base,
    "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
    "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
  });
  return `https://steamcommunity.com/openid/login?${q.toString()}`;
}

/**
 * steamcommunity.com 在国内网络下经常整站不可达（TCP 直接超时）。
 * 这种情况下打开登录页只会得到一个没有内容、也没有关闭按钮的白屏，
 * 用户只能杀进程。用一次 4 秒上限的探测把这种情况提前识别出来，
 * 改走不需要访问 Steam 网页的 SteamID 绑定。
 *
 * no-cors 只关心「请求有没有到达」：被墙时 fetch 会 reject（超时/DNS
 * 失败），能通时返回一个 opaque response。
 */
async function probeSteamLoginReachable(): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    await fetch("https://steamcommunity.com/favicon.ico?fgame_probe=1", {
      mode: "no-cors",
      cache: "no-store",
      signal: ctrl.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

type SteamReturn = { params: Record<string, string>; ticket: string | null };

function steamReturnFromSearch(search: string): SteamReturn | null {
  let sp: URLSearchParams;
  try {
    sp = new URLSearchParams(search);
  } catch {
    return null;
  }
  if (!sp.get("openid.claimed_id") && sp.get("openid.mode") !== "id_res") return null;
  const params: Record<string, string> = {};
  sp.forEach((v, k) => {
    if (k.startsWith("openid.")) params[k] = v;
  });
  if (Object.keys(params).length === 0) return null;
  return { params, ticket: sp.get("steam_ticket") };
}

/** Parse a pasted Steam return address (or a bare query string) into the
 *  assertion params + ticket for steamOpenIdVerify. */
function steamReturnFromText(text: string): SteamReturn | null {
  const s = text.trim();
  if (!s) return null;
  try {
    return steamReturnFromSearch(new URL(s).search);
  } catch {
    const q = s.includes("?") ? s.slice(s.indexOf("?")) : s;
    return steamReturnFromSearch(q.startsWith("?") ? q : `?${q}`);
  }
}

/** The page Steam redirected back to: submits the signed assertion from
 *  its own address bar to the server for Steam-side verification, then
 *  shows the outcome. Rendered instead of the whole app for that load. */
function SteamReturnView({ ret, authToken }: { ret: SteamReturn; authToken?: string }) {
  const ranRef = useRef(false);
  const [result, setResult] = useState<{ ok: boolean; displayName: string | null; note: string } | null>(null);
  useEffect(() => {
    // Strip the assertion params from the address bar immediately: they
    // are single-purpose and a refresh must not resubmit them.
    try {
      window.history.replaceState(null, "", `${window.location.origin}${window.location.pathname}`);
    } catch {
      // noop — the params staying visible is cosmetic only
    }
  }, []);
  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    api
      .steamOpenIdVerify({ params: ret.params, ticket: ret.ticket ?? undefined, authToken })
      .then((r) => setResult(r))
      .catch((e) => setResult({ ok: false, displayName: null, note: `绑定失败：${e instanceof Error ? e.message : String(e)}` }));
  }, [ret, authToken]);
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="font-serif text-2xl font-bold text-[var(--text)]">Steam 绑定</h1>
      {result === null ? (
        <p className="mt-4 text-sm leading-[1.8] text-[var(--dim)]">正在向 Steam 核验这次登录…</p>
      ) : result.ok ? (
        <>
          <p className="mt-4 text-base font-bold text-[var(--free-ink)]">绑定成功{result.displayName ? `：${result.displayName}` : ""}</p>
          <p className="mt-2 text-sm leading-[1.8] text-[var(--dim)]">{result.note}</p>
        </>
      ) : (
        <>
          <p className="mt-4 text-base font-bold text-[var(--warn)]">绑定没有完成</p>
          <p className="mt-2 text-sm leading-[1.8] text-[var(--dim)]">{result.note}</p>
        </>
      )}
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          aria-label="关闭此页"
          onClick={() => window.close()}
          className="rounded-[14px] bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]"
        >
          关闭此页
        </button>
        <button
          type="button"
          aria-label="回到空间"
          onClick={() => window.location.replace(`${window.location.origin}${window.location.pathname}`)}
          className="rounded-[14px] border border-[var(--border)] px-5 py-2.5 text-sm font-bold text-[var(--text)]"
        >
          回到空间
        </button>
      </div>
      <p className="mt-4 text-xs leading-[1.7] text-[var(--dim2)]">如果是在弹窗里登录的，关掉此页回到空间即可，绑定状态会自动刷新。</p>
    </main>
  );
}

// ---------- mine page ----------

function PlatformLoginPanel({
  platform,
  status,
  loginUrl,
  onDone,
  onBound,
  authToken,
}: {
  platform: PlatformKey;
  status: PlatformStatus;
  loginUrl: string | null;
  onDone: () => void;
  onBound?: () => void;
  authToken?: string;
}) {
  const [code, setCode] = useState("");
  const [steamId, setSteamId] = useState(status.accountRef ?? "");
  const [apiKey, setApiKey] = useState("");
  const [note, setNote] = useState<string | null>(null);
  // Failure notes (incl. the platform's raw error text) render in the warn
  // colour so they are not mistaken for the panel's grey helper text.
  const [noteBad, setNoteBad] = useState(false);
  // Popup login flow (Epic / GOG): the platform's official login page opens
  // in a popup window. The authorization code itself stays on the platform's
  // origin (browser same-origin policy — a web page cannot read a
  // cross-origin popup's URL or page content, unlike a native app's embedded
  // webview), so completion here is ONE click on 「完成绑定」, which reads
  // the clipboard content the user copied on the platform's post-login page
  // and submits it. The paste field survives only as a fallback.
  const popupRef = useRef<Window | null>(null);
  // Single-flight submit lock, set SYNCHRONOUSLY on the first tap: an Epic
  // authorization code can be exchanged exactly once, and this panel has two
  // submit paths for the same code (clipboard completion + paste submit).
  // The clipboard path awaits readText() before the mutation's isPending
  // turns true, so without this lock a second tap inside that window fires
  // a second exchange of the same code — which Epic answers with
  // authorization_code_not_found, and whose failure then masks the first
  // attempt's outcome. The server independently refuses a resubmitted code
  // fingerprint; this lock keeps the duplicate from being sent at all.
  const submitLockRef = useRef(false);
  const [phase, setPhase] = useState<"start" | "waiting">("start");
  const [popupClosed, setPopupClosed] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  // The paste field starts OPEN: the Epic code's ~5-minute clock starts when
  // the code page appears, so making the user first hunt for a “手动粘贴”
  // toggle wastes the very seconds the bind has. It stays toggleable.
  const [showPaste, setShowPaste] = useState(true);
  const [clipNote, setClipNote] = useState<string | null>(null);
  // 原生 iOS 壳：网页登录成功后由 AppDelegate 的 WKWebView 自动回传授权码，
  // 无需再让用户复制粘贴。Web 端恒为 false，保持原流程。
  const nativeMode = platform !== "steam" && isNativePlatform();
  const [autoLink, setAutoLink] = useState<"idle" | "waiting" | "linking" | "done">("idle");

  useEffect(() => {
    if (phase !== "waiting") return;
    const t = window.setInterval(() => {
      const w = popupRef.current;
      if (!w) return;
      let closed = false;
      try {
        closed = w.closed;
      } catch {
        closed = false;
      }
      if (closed) setPopupClosed(true);
    }, 1500);
    return () => window.clearInterval(t);
  }, [phase]);

  const handleLoginResult = (r: { ok: boolean; note: string }) => {
    setNote(r.note);
    setNoteBad(!r.ok);
    setAutoLink((prev) => (prev === "idle" ? prev : r.ok ? "done" : "idle"));
    onDone();
    if (r.ok) {
      try {
        popupRef.current?.close();
      } catch {
        // cross-origin popup handle may already be gone — the binding is done anyway
      }
      popupRef.current = null;
      onBound?.();
    }
  };

  const epicLogin = useMutation({
    mutationFn: (c: string) => api.epicLogin({ code: c, authToken }),
    onSuccess: handleLoginResult,
    onError: (e) => {
      setNote(`绑定失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
      setAutoLink("idle");
    },
    onSettled: () => {
      submitLockRef.current = false;
    },
  });
  const gogLogin = useMutation({
    mutationFn: (c: string) => api.gogLogin({ code: c, authToken }),
    onSuccess: handleLoginResult,
    onError: (e) => {
      setNote(`绑定失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
      setAutoLink("idle");
    },
    onSettled: () => {
      submitLockRef.current = false;
    },
  });
  // 原生自动回连：网页登录成功后，AppDelegate 的 WKWebView 抓到授权码并
  // 以 CustomEvent 回传。这里直接复用与手动粘贴完全相同的 epicLogin /
  // gogLogin 动作，因此兑换、验重、诊断日志、进度刷新全部一致。
  const nativeSubmitRef = useRef<(code: string) => void>(() => {});
  nativeSubmitRef.current = (code: string) => {
    if (submitLockRef.current) return;
    if (platform !== "epic" && platform !== "gog") return;
    submitLockRef.current = true;
    setAutoLink("linking");
    setNote(null);
    setNoteBad(false);
    if (platform === "epic") epicLogin.mutate(code);
    else gogLogin.mutate(code);
  };
  useEffect(() => {
    if (!nativeMode) return;
    return onPlatformAuthCode((payload) => {
      if (payload.platform !== platform) return;
      // nativeSubmitRef 内部会把 autoLink 置为 "linking"。
      nativeSubmitRef.current(payload.code);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeMode, platform]);

  const steamBind = useMutation({
    mutationFn: () => api.steamBind({ steamId: steamId.trim(), apiKey: apiKey.trim() ? apiKey.trim() : undefined, authToken }),
    onSuccess: (r) => {
      setNote(r.note);
      setNoteBad(!r.ok);
      onDone();
    },
    onError: (e) => {
      setNote(`绑定失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
    },
  });
  // Steam official OpenID flow: a one-time ticket is fetched up front so
  // the login URL is ready synchronously inside the tap handler (popup
  // blockers reject window.open calls made after an await).
  const [steamLoginUrl, setSteamLoginUrl] = useState<string | null>(null);
  const [steamUrlText, setSteamUrlText] = useState("");
  // 默认展开手动绑定：国内网络下 steamcommunity.com 常整站不可达，
  // OpenID 登录页打不开（白屏），SteamID 绑定才是真正能走通的路径。
  const [showLegacyForm, setShowLegacyForm] = useState(true);
  // steamcommunity.com 可达性探测结果（只在点登录时测一次，4 秒上限）。
  const [steamNet, setSteamNet] = useState<"unknown" | "checking" | "ok" | "down">("unknown");
  const steamStart = useMutation({
    mutationFn: () => api.steamOpenIdStart({ authToken }),
    onSuccess: (r) => {
      try {
        setSteamLoginUrl(buildSteamOpenIdUrl(r.ticket));
      } catch {
        setSteamLoginUrl(null);
      }
    },
    onError: (e) => {
      setNote(`准备 Steam 登录链接失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
    },
  });
  const steamVerify = useMutation({
    mutationFn: (ret: SteamReturn) => api.steamOpenIdVerify({ params: ret.params, ticket: ret.ticket ?? undefined, authToken }),
    onSuccess: handleLoginResult,
    onError: (e) => {
      setNote(`绑定失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
    },
  });
  // Key save for an ALREADY bound Steam account (the key is optional and
  // only gates library sync — it never gates the binding itself).
  const steamSaveKey = useMutation({
    mutationFn: () =>
      api.steamBind({ steamId: (status.accountRef ?? steamId).trim(), apiKey: apiKey.trim() ? apiKey.trim() : undefined, authToken }),
    onSuccess: (r) => {
      setNote(r.note);
      setNoteBad(!r.ok);
      onDone();
    },
    onError: (e) => {
      setNote(`保存失败：${e instanceof Error ? e.message : String(e)}`);
      setNoteBad(true);
    },
  });
  const steamTicketAskedRef = useRef(false);
  useEffect(() => {
    if (platform !== "steam" || steamTicketAskedRef.current) return;
    steamTicketAskedRef.current = true;
    steamStart.mutate();
    // only on mount — the ticket is refreshed by re-opening the panel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform]);
  // While waiting for the Steam return, poll the binding status: the
  // binding completes on the RETURNED page (possibly another browser
  // context), so this window learns about it from getAccounts, not from
  // a local mutation.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (platform !== "steam" || phase !== "waiting") return;
    const t = window.setInterval(() => onDoneRef.current(), 4000);
    return () => window.clearInterval(t);
  }, [platform, phase]);
  useEffect(() => {
    if (platform !== "steam" || phase !== "waiting" || !status.bound) return;
    setPhase("start");
    onBound?.();
  }, [platform, phase, status.bound, onBound]);

  const inputCls = "w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-sm text-[var(--text)] outline-none backdrop-blur-md focus:border-[var(--accent)]";
  const pending = epicLogin.isPending || gogLogin.isPending || steamBind.isPending || steamVerify.isPending || steamSaveKey.isPending;

  const startLogin = () => {
    setClipNote(null);
    setPopupBlocked(false);
    setPopupClosed(false);
    setNote(null);
    setNoteBad(false);

    // 原生 iOS：交给 AppDelegate 的内嵌 WKWebView。登录成功后原生层自动
    // 回传授权码（fgameOAuthCode 事件），由上面的 effect 自动完成绑定，
    // 用户全程不需要复制 / 粘贴任何东西。
    if (nativeMode && loginUrl && (platform === "epic" || platform === "gog")) {
      if (openPlatformLoginNative(platform, loginUrl)) {
        setPhase("waiting");
        setAutoLink("waiting");
        setShowPaste(false);
        return;
      }
    }

    let w: Window | null = null;
    try {
      w = window.open(loginUrl ?? undefined, `platform-login-${platform}`, "width=520,height=800");
    } catch {
      w = null;
    }
    if (w) {
      popupRef.current = w;
      try {
        w.focus();
      } catch {
        // noop — popup is open either way
      }
      setPhase("waiting");
    } else {
      // Popup blocked by the browser/webview: fall back to a plain link plus
      // the manual paste field instead of leaving the user stuck.
      setPopupBlocked(true);
      setShowPaste(true);
    }
  };

  const finishFromClipboard = async () => {
    // Locked synchronously, before the clipboard await — see submitLockRef.
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setClipNote(null);
    let text = "";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        text = await navigator.clipboard.readText();
      }
    } catch {
      text = "";
    }
    const c = (text ?? "").trim();
    const looksRight =
      platform === "epic"
        ? c.includes("authorizationCode") || /^[A-Za-z0-9_-]{16,}$/.test(c)
        : /[?&]code=/.test(c) || /^[A-Za-z0-9._~-]{16,}$/.test(c);
    if (c.length >= 4 && looksRight) {
      // The mutation's onSettled releases the submit lock.
      if (platform === "epic") epicLogin.mutate(c);
      else gogLogin.mutate(c);
    } else {
      submitLockRef.current = false;
      setClipNote(
        c.length >= 4
          ? platform === "gog"
            ? "剪贴板里的内容不像 GOG 成功页链接：请在登录后的白屏成功页复制地址栏整条链接，再点一次「完成绑定」。"
            : "剪贴板里的内容不像登录代码：请在登录成功的页面重新复制，再点一次「完成绑定」。"
          : platform === "gog"
            ? "没读到剪贴板：请先在登录后的白屏成功页复制地址栏整条链接，再点一次「完成绑定」；或用手动粘贴。"
            : "没读到剪贴板：请先在登录成功的页面复制好内容，再点一次「完成绑定」；或用手动粘贴。",
      );
      setShowPaste(true);
    }
  };

  const submitPaste = () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    if (platform === "epic") epicLogin.mutate(code.trim());
    else gogLogin.mutate(code.trim());
  };

  const startSteamLogin = async () => {
    setClipNote(null);
    setPopupBlocked(false);
    setPopupClosed(false);
    if (!steamLoginUrl) {
      // Ticket prefetch has not landed yet (or failed): fetch now — the
      // popup may then be blocked, in which case the fallback link below
      // (same URL) is offered instead.
      if (!steamStart.isPending) steamStart.mutate();
      setClipNote("登录链接正在准备，稍候再点一次按钮。");
      return;
    }
    // steamcommunity.com 在国内网络下经常整站不可达：直接打开登录页只会
    // 得到一个没有内容、也退不回来的白屏。先探测（4 秒上限），不通就
    // 不开窗，直接引导到不需要访问 Steam 网页的 SteamID 绑定。
    if (steamNet !== "ok") {
      setSteamNet("checking");
      const reachable = await probeSteamLoginReachable();
      setSteamNet(reachable ? "ok" : "down");
      if (!reachable) {
        setShowLegacyForm(true);
        setClipNote(
          "当前网络打不开 Steam 官方登录页（steamcommunity.com），打开只会是白屏。请用下面的 SteamID 绑定：不用访问 Steam 网页，填 17 位 ID 就能绑定。",
        );
        return;
      }
      // window.open 在 await 之后会被浏览器当成非用户手势而拦截，
      // 所以探测通过后请用户再点一次（此时走同步分支）。
      setClipNote("网络正常，再点一次「打开 Steam 官方登录页」。");
      return;
    }
    let w: Window | null = null;
    try {
      w = window.open(steamLoginUrl, "platform-login-steam", "width=520,height=800");
    } catch {
      w = null;
    }
    if (w) {
      popupRef.current = w;
      try {
        w.focus();
      } catch {
        // noop — popup is open either way
      }
      setPhase("waiting");
    } else {
      setPopupBlocked(true);
    }
  };

  const submitSteamPaste = () => {
    const ret = steamReturnFromText(steamUrlText);
    if (!ret) {
      setClipNote("这段内容里没有读到 Steam 的跳回参数：请粘贴 Steam 登录成功后跳回页面地址栏里的整条地址。");
      return;
    }
    setClipNote(null);
    steamVerify.mutate(ret);
  };

  if (platform === "steam") {
    const steamDiag =
      status.bindAttempts.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-xs font-bold text-[var(--dim)]">服务端记录 · 最近 {status.bindAttempts.length} 次提交</p>
          {status.bindAttempts.map((a, i) => (
            <p key={`${i}-${a}`} className="text-xs leading-[1.7] text-[var(--warn)]">
              {a}
            </p>
          ))}
        </div>
      ) : status.lastBindError ? (
        <p className="text-xs font-medium leading-[1.7] text-[var(--warn)]">服务端记录 · {status.lastBindError}</p>
      ) : null;
    // bind-status: .bind-clean 会隐藏所有 <p>，但绑定结果 / 失败原因是功能
    // 反馈而不是引导文案，必须可见（尤其网络不通时，否则用户只看到「没反应」）。
    const steamNote = note ? (
      <p className={`bind-status text-xs font-medium leading-[1.7] ${noteBad ? "text-[var(--warn)]" : "text-[var(--dim)]"}`}>{note}</p>
    ) : null;

    if (status.bound) {
      // Bound: the binding stands on the OpenID login alone. The Web API
      // Key lives here as an OPTIONAL extra that only unlocks library
      // sync / playtime — never a condition of being bound.
      return (
        <div className="grid gap-3">
          <p className="text-xs leading-[1.7] text-[var(--dim)]">
            已绑定{status.displayName ? `：${status.displayName}` : ""}。绑定不需要 API Key；下面的 Key 只是同步游戏库时才用。
          </p>
          <div>
            <label htmlFor="steam-key" className="text-xs font-medium text-[var(--dim)]">
              Steam Web API Key（可选，仅用于同步游戏库）{status.hasApiKey ? `（已保存 ${status.apiKeyMasked ?? ""}，留空不改）` : ""}
            </label>
            <input id="steam-key" aria-label="Steam Web API Key" type="password" autoComplete="off" className={`${inputCls} mt-1`} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="在 steamcommunity.com/dev/apikey 免费申请，只存服务端" />
          </div>
          <p className="text-xs leading-[1.7] text-[var(--dim2)]">
            同步走 Steam 官方 Web API，需要你的 Key，且资料里「游戏详情」要设为公开。不填 Key 也算绑定成功，只是暂时不能同步游戏库和时长。
          </p>
          {steamNote}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-label="保存 Steam API Key 并同步游戏库"
              disabled={pending || !apiKey.trim()}
              onClick={() => steamSaveKey.mutate()}
              className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
            >
              {steamSaveKey.isPending ? "同步中…" : "保存 Key 并同步"}
            </button>
            <button
              type="button"
              aria-label="重新打开 Steam 官方登录页"
              onClick={startSteamLogin}
              className="rounded-[14px] border border-[var(--border)] px-3 py-2.5 text-xs font-medium text-[var(--dim)]"
            >
              重新用 Steam 登录
            </button>
          </div>
          {popupBlocked && steamLoginUrl ? (
            <a
              href={steamLoginUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="在新页面打开 Steam 官方登录页"
              className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-center text-sm font-bold text-[var(--text)]"
            >
              弹窗被拦截：在新页面打开 Steam 登录页 →
            </a>
          ) : null}
          {steamDiag}
        </div>
      );
    }

    return (
      <div className="grid gap-3">
        {phase === "start" ? (
          <>
            <div className="text-xs leading-[1.7] text-[var(--dim)]">
              Steam 官方登录页在部分网络下打不开（表现为白屏）。点按钮会先探测 4 秒：通就打开官方登录页，不通会直接改用下面的 SteamID 绑定。
            </div>
            <button
              type="button"
              aria-label="打开 Steam 官方登录页"
              disabled={(steamStart.isPending && !steamLoginUrl) || steamNet === "checking"}
              onClick={startSteamLogin}
              className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
            >
              {steamNet === "checking"
                ? "正在检查 Steam 网络…"
                : steamLoginUrl
                  ? "打开 Steam 官方登录页"
                  : "正在准备登录链接…"}
            </button>
            {steamNet === "down" ? (
              <p className="bind-status text-xs font-medium leading-[1.7] text-[var(--warn)]">
                已确认：当前网络访问不了 steamcommunity.com，Steam 官方登录在这台设备上用不了。请直接用下面的 SteamID 绑定——不需要打开任何 Steam 网页。
              </p>
            ) : null}
          </>
        ) : (
          <>
            <p className="text-xs leading-[1.7] text-[var(--dim)]">
              {popupClosed ? "Steam 登录窗口已关闭。" : "Steam 登录窗口开着，在窗口里完成登录。"}
              登录成功后 Steam 会自动跳回本页完成绑定，绑定状态会自动刷新；如果跳回的页面停在「绑定成功」上，关掉它回到这里即可。
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-label="重新打开 Steam 登录窗口"
                onClick={startSteamLogin}
                className="border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--dim)]"
              >
                重新打开登录窗口
              </button>
              <button
                type="button"
                aria-label="手动粘贴 Steam 跳回地址"
                aria-expanded={showPaste}
                onClick={() => setShowPaste((v) => !v)}
                className="border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--dim)]"
              >
                手动粘贴跳回地址
              </button>
            </div>
          </>
        )}
        {popupBlocked ? (
          <div className="grid gap-2">
            <p className="text-xs font-medium leading-[1.7] text-[var(--dim)]">
              弹窗被浏览器拦截了：用下面的链接在新页面登录，登录后 Steam 会跳回本页自动完成绑定。
            </p>
            {steamLoginUrl ? (
              <a
                href={steamLoginUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="在新页面打开 Steam 官方登录页"
                className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-center text-sm font-bold text-[var(--text)]"
              >
                打开 Steam 官方登录页 →
              </a>
            ) : null}
          </div>
        ) : null}
        {clipNote ? <p className="bind-status text-xs font-medium leading-[1.7] text-[var(--dim)]">{clipNote}</p> : null}
        {showPaste ? (
          <div className="grid gap-2 border-t border-[var(--border)] pt-3">
            <div>
              <label htmlFor="steam-return-url" className="text-xs font-medium text-[var(--dim)]">
                跳回地址（备用粘贴）
              </label>
              <textarea
                id="steam-return-url"
                aria-label="Steam 跳回地址"
                rows={3}
                className={`${inputCls} mt-1 resize-none font-mono text-xs`}
                value={steamUrlText}
                onChange={(e) => setSteamUrlText(e.target.value)}
                placeholder="粘贴 Steam 登录后跳回页面地址栏里的整条地址"
              />
            </div>
            <button
              type="button"
              aria-label="提交 Steam 跳回地址并完成绑定"
              disabled={pending || !steamUrlText.trim()}
              onClick={submitSteamPaste}
              className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
            >
              {steamVerify.isPending ? "核验中…" : "提交并完成绑定"}
            </button>
          </div>
        ) : null}
        {steamNote}
        {steamDiag}
        <div className="border-t border-[var(--border)] pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-xs font-bold text-[var(--text)]">SteamID 绑定（不需要打开 Steam 网页）</div>
            <button
              type="button"
              aria-label="展开或收起 SteamID 绑定表单"
              aria-expanded={showLegacyForm}
              onClick={() => setShowLegacyForm((v) => !v)}
              className="flex-none text-xs font-medium text-[var(--dim2)] underline underline-offset-4"
            >
              {showLegacyForm ? "收起" : "展开"}
            </button>
          </div>
          <div className="mt-1 text-xs leading-[1.7] text-[var(--dim2)]">
            Steam App →「个人资料」→「分享个人资料」→ 复制链接，粘到下面即可；链接里的 17 位数字就是 SteamID64，也可以直接填数字。
          </div>
          {showLegacyForm ? (
            <div className="mt-3 grid gap-3">
              <div>
                <label htmlFor="steam-id" className="text-xs font-medium text-[var(--dim)]">SteamID64（17 位数字，或个人资料链接）</label>
                <input id="steam-id" aria-label="SteamID64" className={`${inputCls} mt-1`} value={steamId} onChange={(e) => setSteamId(e.target.value)} placeholder="7656119xxxxxxxxxx" />
              </div>
              <div>
                <label htmlFor="steam-key-legacy" className="text-xs font-medium text-[var(--dim)]">
                  我的 Steam Web API Key{status.hasApiKey ? `（已保存 ${status.apiKeyMasked ?? ""}，留空不改）` : ""}
                </label>
                <input id="steam-key-legacy" aria-label="Steam Web API Key" type="password" autoComplete="off" className={`${inputCls} mt-1`} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="在 steamcommunity.com/dev/apikey 申请，只存服务端" />
              </div>
              <div className="text-xs leading-[1.7] text-[var(--dim2)]">
                API Key 只在同步游戏库时才需要，可以先留空——绑定本身就完成了。申请页 steamcommunity.com/dev/apikey 在国内网络可能打不开；有 Key 时还要求资料里「游戏详情」设为公开。
              </div>
              <button
                type="button"
                aria-label="保存 Steam 绑定并同步游戏库"
                disabled={pending || !steamId.trim()}
                onClick={() => steamBind.mutate()}
                className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
              >
                {steamBind.isPending ? "保存中…" : apiKey.trim() ? "保存并同步游戏库" : "保存绑定"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const isEpic = platform === "epic";
  const name = PLATFORM_NAMES[platform];

  // ── 原生 iOS：网页登录 → 应用自动回连（小黑盒式，无需复制粘贴）──
  // Web 端不会进入此分支，沿用下面完整的 popup + 剪贴板流程。
  if (nativeMode) {
    return (
      <div className="grid gap-3">
        {autoLink === "done" ? (
          <div className="grid gap-2">
            <p className="bind-status text-sm font-bold leading-[1.7] text-[var(--free-ink)]">✓ 已自动绑定 {name} 账号</p>
          </div>
        ) : (
          <>
            <p className="text-xs leading-[1.7] text-[var(--dim)]">
              点按钮打开 {name} 官方登录页，在页面里登录（密码只输在官网）。<b className="text-[var(--text)]">登录成功后应用会自动完成绑定</b>，不用复制粘贴任何代码或链接。
            </p>
            {autoLink === "waiting" ? (
              <p className="text-xs font-medium leading-[1.7] text-[var(--accent)]">● 登录页已打开，正在等待你在网页里完成登录…</p>
            ) : null}
            {autoLink === "linking" ? (
              <p className="text-xs font-medium leading-[1.7] text-[var(--accent)]">● 已收到登录结果，正在自动绑定 {name}…</p>
            ) : null}
            <button
              type="button"
              aria-label={`打开 ${name} 官方登录页`}
              disabled={!loginUrl || autoLink === "linking"}
              onClick={startLogin}
              className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
            >
              {autoLink === "waiting" ? "重新打开登录页" : `打开 ${name} 官方登录页`}
            </button>
          </>
        )}
        {note ? (
          <p className={`text-xs font-medium leading-[1.7] ${noteBad ? "text-[var(--warn)]" : "text-[var(--dim)]"}`}>{note}</p>
        ) : null}
        {status.bindAttempts.length > 0 ? (
          <div className="grid gap-1">
            <p className="text-xs font-bold text-[var(--dim)]">服务端记录 · 最近 {status.bindAttempts.length} 次提交</p>
            {status.bindAttempts.map((a, i) => (
              <p key={`${i}-${a}`} className="text-xs leading-[1.7] text-[var(--warn)]">{a}</p>
            ))}
          </div>
        ) : status.lastBindError ? (
          <p className="text-xs font-medium leading-[1.7] text-[var(--warn)]">服务端记录 · {status.lastBindError}</p>
        ) : null}
        {/* 兜底：原生自动回连万一失败，仍可手动粘贴（复用同一兑换动作） */}
        <div className="border-t border-[var(--border)] pt-3">
          <button
            type="button"
            aria-label="手动粘贴授权码"
            aria-expanded={showPaste}
            onClick={() => setShowPaste((v) => !v)}
            className="text-xs font-medium text-[var(--dim2)] underline underline-offset-4"
          >
            自动绑定没成功？手动粘贴授权码
          </button>
          {showPaste ? (
            <div className="mt-3 grid gap-2">
              <div>
                <label htmlFor="native-auth-code" className="text-xs font-medium text-[var(--dim)]">
                  授权码 / 登录成功页链接
                </label>
                <textarea
                  id="native-auth-code"
                  aria-label="授权码"
                  rows={3}
                  className={`${inputCls} mt-1 resize-none font-mono text-xs`}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="粘贴 Epic 显示的代码，或 GOG 成功页地址栏整条链接"
                />
              </div>
              <button
                type="button"
                aria-label="提交授权码并完成绑定"
                disabled={pending || !code.trim()}
                onClick={submitPaste}
                className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] px-4 py-2.5 text-sm font-bold text-[var(--text)] backdrop-blur-md disabled:opacity-50"
              >
                {pending ? "绑定同步中…" : "提交并完成绑定"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {phase === "start" ? (
        <>
          <p className="text-xs leading-[1.7] text-[var(--dim)]">
            点按钮弹出 {name} 官方登录页，在页面里登录，密码只输在官网。登录成功后回到这里，点一次「完成绑定」即可。
          </p>
          {!isEpic ? (
            <p className="text-xs font-medium leading-[1.7] text-[var(--warn)]">
              先说清：GOG 登录成功后页面会变白，那是成功页，别等——复制地址栏整条链接，回来点「完成绑定」。
            </p>
          ) : null}
          <button
            type="button"
            aria-label={`打开 ${name} 官方登录弹窗`}
            disabled={!loginUrl}
            onClick={startLogin}
            className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
          >
            打开 {name} 官方登录页
          </button>
        </>
      ) : (
        <>
          <p className="text-xs leading-[1.7] text-[var(--dim)]">
            {popupClosed ? `${name} 登录窗口已关闭。` : `${name} 登录窗口开着，在窗口里完成登录。`}
            {isEpic
              ? "登录成功后页面会显示一段代码内容，全选复制整段，再点下面按钮。同一个码只能提交一次：复制后立刻回来点「完成绑定」，不要重复点、也不要两次用不同的按钮提交同一个码——重复提交只会让 Epic 回“码不存在”。"
              : "登录成功后页面会变白——那就是成功页，没卡住。复制地址栏里的整条链接（里面带授权码），回来点下面按钮。"}
          </p>
          <button
            type="button"
            aria-label={`完成 ${name} 绑定`}
            disabled={pending}
            onClick={() => void finishFromClipboard()}
            className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
          >
            {pending ? "绑定同步中…" : "完成绑定"}
          </button>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-label={`重新打开 ${name} 登录窗口`}
              onClick={startLogin}
              className="border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--dim)]"
            >
              重新打开登录窗口
            </button>
            <button
              type="button"
              aria-label="手动粘贴授权码"
              aria-expanded={showPaste}
              onClick={() => setShowPaste((v) => !v)}
              className="border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--dim)]"
            >
              手动粘贴授权码
            </button>
          </div>
        </>
      )}
      {popupBlocked ? (
        <div className="grid gap-2">
          <p className="text-xs font-medium leading-[1.7] text-[var(--dim)]">
            弹窗被浏览器拦截了：用下面的链接在新页面登录，登录后照样复制内容，回来点「完成绑定」。
          </p>
          {loginUrl ? (
            <a
              href={loginUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`在新页面打开 ${name} 官方登录页`}
              className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-center text-sm font-bold text-[var(--text)]"
            >
              打开 {name} 官方登录页 →
            </a>
          ) : null}
          {phase === "start" ? (
            <button
              type="button"
              aria-label={`完成 ${name} 绑定`}
              disabled={pending}
              onClick={() => void finishFromClipboard()}
              className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
            >
              {pending ? "绑定同步中…" : "完成绑定"}
            </button>
          ) : null}
        </div>
      ) : null}
      {clipNote ? <p className="text-xs font-medium leading-[1.7] text-[var(--dim)]">{clipNote}</p> : null}
      {status.bindAttempts.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-xs font-bold text-[var(--dim)]">服务端记录 · 最近 {status.bindAttempts.length} 次提交</p>
          {status.bindAttempts.map((a, i) => (
            <p key={`${i}-${a}`} className="text-xs leading-[1.7] text-[var(--warn)]">
              {a}
            </p>
          ))}
        </div>
      ) : status.lastBindError ? (
        <p className="text-xs font-medium leading-[1.7] text-[var(--warn)]">服务端记录 · {status.lastBindError}</p>
      ) : null}
      {showPaste ? (
        <div className="grid gap-2 border-t border-[var(--border)] pt-3">
          <div>
            <label htmlFor={`auth-code-${platform}`} className="text-xs font-medium text-[var(--dim)]">
              授权码（备用粘贴）
            </label>
            <textarea
              id={`auth-code-${platform}`}
              aria-label={`${name} 授权码`}
              rows={3}
              className={`${inputCls} mt-1 resize-none font-mono text-xs`}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={isEpic ? "粘贴 authorizationCode 或整段 JSON" : "粘贴成功页（白屏页）地址栏里的整条链接，或单独的 code"}
            />
          </div>
          <button
            type="button"
            aria-label={`提交 ${name} 授权码并同步`}
            disabled={pending || !code.trim()}
            onClick={submitPaste}
            className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
          >
            {pending ? "绑定同步中…" : "提交并同步游戏库"}
          </button>
        </div>
      ) : null}
      {note ? <p className={`text-xs font-medium leading-[1.7] ${noteBad ? "text-[var(--warn)]" : "text-[var(--dim)]"}`}>{note}</p> : null}
    </div>
  );
}

type LibView = "list" | "grid" | "compact";
type LibSort = "default" | "playtime" | "name" | "recent" | "rating";
type LibGroupKey = LibraryGroup["platform"];

/** Full playtime label for library entries: real hours, 未玩过 for a
 *  platform-verified 0, and an honest 暂无时长记录 when never synced. */
function playtimeLabel(minutes: number | null): string {
  if (minutes == null) return "暂无时长记录";
  if (minutes <= 0) return "未玩过";
  if (minutes < 60) return `${minutes} 分钟`;
  const h = minutes / 60;
  return `${h >= 100 ? Math.round(h) : h.toFixed(1)} 小时`;
}

function fmtDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function libOriginLabel(origin: LibraryEntry["origin"]): string {
  return origin === "sync" ? "平台同步入库" : origin === "claimed" ? "领取入库" : "手动添加（早期）";
}

/** Steam review percentage chip shown on library covers / rows. The number
 *  is the all-language share of positive reviews on the game's Steam page —
 *  green ≥90, cool blue ≥70, amber ≥40, red below, neutral dash when the
 *  game has no Steam review data at all. Fixed 15px height so it lines up
 *  exactly with the playtime chip on the opposite corner of a cover. */
function ratingTone(score: number): string {
  return score >= 90 ? "#57d99b" : score >= 70 ? "#7fd4ff" : score >= 40 ? "#f2c14e" : "#f07a7a";
}

function RatingBadge({ score, count, className }: { score: number | null; count?: number | null; className?: string }) {
  const tone = score == null ? "var(--dim2)" : ratingTone(score);
  const title =
    score == null
      ? "Steam 好评率：暂无数据"
      : `Steam 好评率 ${score}%${count ? ` · ${count.toLocaleString("zh-CN")} 篇评测` : ""}`;
  return (
    <span
      title={title}
      aria-label={title}
      className={`img-chip inline-flex h-[15px] flex-none items-center gap-[3px] rounded-full px-[6px] font-mono text-[9px] font-bold leading-none ${className ?? ""}`}
    >
      <svg viewBox="0 0 24 24" className="h-[9px] w-[9px] flex-none" fill="none" stroke={tone} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 21.5V11M7 11l4.1-8a1.7 1.7 0 0 1 3.1 1.1V9h4.5a2 2 0 0 1 1.96 2.4l-1.2 6.9a2 2 0 0 1-1.97 1.7H7" />
      </svg>
      <span style={{ color: tone }}>{score == null ? "—" : `${score}%`}</span>
    </span>
  );
}

/** Extra Steam CDN artwork to try when a library cover is missing or dead.
 *  Portrait capsule (the stored URL) is preferred; header and the small
 *  capsule are near-universal fallbacks, and they exist for DLC/tool entries
 *  that have no portrait asset — the case that used to show a bare letter. */
function steamCoverFallbacks(entry: LibraryEntry): string[] {
  const id = entry.steamAppId ?? entry.storeUrl?.match(/\/app\/(\d+)/)?.[1] ?? null;
  if (!id) return [];
  return [
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`,
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/capsule_231x87.jpg`,
  ];
}

/** 分组头背景用的封面墙：取该平台前几张封面（都用列表里已加载的图，命中缓存不额外请求），
    没有封面的条目跳过；一张都没有时返回空数组，卡片退回纯品牌色。 */
function libGroupCovers(entries: LibraryEntry[], slots = 4): string[] {
  const picked: string[] = [];
  for (const e of entries) {
    // Proxy hop too: the group wall is the first thing painted on the library
    // tab, so it must not depend on a store CDN the phone may not reach.
    const src = coverUrl(e.imageUrl || steamCoverFallbacks(e)[0], 360);
    if (src && !picked.includes(src)) picked.push(src);
    if (picked.length >= slots) break;
  }
  // 库里只有一两款时，把已有的封面循环铺满整条，否则每格被拉成一张大图，
  // 各平台卡片的节奏就不一致了。
  if (picked.length === 0) return [];
  return Array.from({ length: slots }, (_, i) => picked[i % picked.length]!);
}

/** 游戏库搜索的归一化：全角半角统一、大小写无关、去掉标点与空格。 */
function normLibSearch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function libSearchTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .map(normLibSearch)
    .filter(Boolean);
}

/**
 * 库条目是否命中搜索词。名字池 = 平台原名 + iOS 名称 + 服务端挂上来的
 * aliases（Steam 官方中文名、通行中文译名、中文领取标题）。中英文一视同仁：
 * 搜「哈迪斯」命中 Hades，搜「Hades」或「celeste」也能命中带中文名的条目。
 */
function libEntryMatchesTerms(entry: LibraryEntry, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const pool = [entry.title, entry.iosName ?? "", ...entry.aliases].map(normLibSearch).filter(Boolean);
  return terms.every((t) => pool.some((name) => name.includes(t)));
}

function sortLibEntries(entries: LibraryEntry[], sort: LibSort): LibraryEntry[] {
  if (sort === "default") return entries;
  const arr = [...entries];
  if (sort === "rating") {
    // Highest Steam score first; unmatched games (null) always last.
    arr.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title, "zh"));
  } else if (sort === "playtime") {
    arr.sort((a, b) => (b.playtimeMinutes ?? -1) - (a.playtimeMinutes ?? -1) || a.title.localeCompare(b.title, "zh"));
  } else if (sort === "name") {
    arr.sort((a, b) => a.title.localeCompare(b.title, "zh"));
  } else {
    // recent: newest addedAt first. addedAt is the platform's own
    // acquisition date where the platform reports one (Epic), else the
    // row's preserved first-sync time — either way it is a real per-game
    // date, not the last sync day. Ties (same-day acquisitions) fall back
    // to the row id — with title as the final tiebreak the order would
    // collapse back into name order and look like the sort did nothing.
    arr.sort(
      (a, b) =>
        new Date(b.addedAt ?? 0).getTime() - new Date(a.addedAt ?? 0).getTime() ||
        (b.itemId ?? 0) - (a.itemId ?? 0) ||
        a.title.localeCompare(b.title, "zh"),
    );
  }
  return arr;
}

function useRemoveLibraryEntry(entry: LibraryEntry, authToken: string | undefined, onRemoveClaimed: (dealId: number) => void, after?: () => void) {
  const queryClient = useQueryClient();
  const removeItem = useMutation({
    mutationFn: () => api.removeLibraryItem({ itemId: entry.itemId ?? 0, authToken }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["library"] });
      after?.();
    },
  });
  const remove = () => {
    if (entry.itemId != null) removeItem.mutate();
    else if (entry.dealId != null) {
      onRemoveClaimed(entry.dealId);
      after?.();
    }
  };
  return { remove, pending: removeItem.isPending };
}

/**
 * Epic 库专用设备标记：深色小胶囊里的线性 SVG —— 电脑（显示器）= PC
 * 版权益，手机 = 手游版权益，双平台就两个图标并排在同一胶囊里。数据
 * 来自服务端按 Epic 目录平台证据存下的 devicePlatforms，只对 Epic
 * 同步条目非空，Steam/GOG 与已领/手动条目不渲染。
 */
function DevicePlatformMarks({ platforms, className }: { platforms: ("pc" | "mobile")[]; className?: string }) {
  if (!platforms || platforms.length === 0) return null;
  const label = platforms.map((p) => (p === "pc" ? "电脑" : "手机")).join(" + ");
  return (
    <span
      role="img"
      aria-label={`可玩平台：${label}`}
      title={`可玩平台：${label}`}
      className={`img-chip pointer-events-none inline-flex flex-none items-center gap-[5px] rounded-full px-[7px] py-[4px] ${className ?? ""}`}
    >
      {platforms.includes("pc") ? (
        <svg viewBox="0 0 24 24" className="h-[11px] w-[11px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4.5" width="18" height="12" rx="1.8" />
          <path d="M9.5 20.5h5M12 16.5v4" />
        </svg>
      ) : null}
      {platforms.includes("mobile") ? (
        <svg viewBox="0 0 24 24" className="h-[11px] w-[11px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
          <path d="M10.8 18.6h2.4" />
        </svg>
      ) : null}
    </span>
  );
}

function LibraryEntryRow({ entry, onRemoveClaimed, onOpen, authToken, showAlias }: { entry: LibraryEntry; onRemoveClaimed: (dealId: number) => void; onOpen: (entry: LibraryEntry) => void; authToken?: string; showAlias?: boolean }) {
  const { remove, pending } = useRemoveLibraryEntry(entry, authToken, onRemoveClaimed);
  const alias = showAlias && entry.nameZh && normLibSearch(entry.nameZh) !== normLibSearch(entry.title) ? entry.nameZh : null;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`查看游戏详情：${entry.title}`}
      onClick={() => onOpen(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(entry);
        }
      }}
      className="flex cursor-pointer items-center gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-[9px] shadow-[var(--glass-hi)] backdrop-blur-md"
    >
      <SafeImg src={entry.imageUrl} fallbacks={steamCoverFallbacks(entry)} alt="" label={entry.title} phFontSize={20} className="h-[54px] w-[54px] flex-none rounded-[10px] bg-[var(--surface2)] object-cover" loading="lazy" decoding="async" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <h4 className="min-w-0 truncate text-[13px] font-bold leading-[1.3] text-[var(--text)]">{entry.title}</h4>
          <IosPortTag appId={entry.iosAppId} name={entry.iosName} />
          <DevicePlatformMarks platforms={entry.devicePlatforms} />
          <RatingBadge score={entry.rating} count={entry.ratingCount} className="ml-auto" />
        </div>
        <p className="mt-1 truncate font-mono text-[9.5px] uppercase tracking-[0.03em] text-[var(--dim2)]">
          {alias ? <span className="normal-case tracking-normal text-[var(--accent)]">{alias} · </span> : null}
          {entry.origin === "sync" ? "同步" : entry.origin === "claimed" ? "已领" : "手动"}
          {` · ${playtimeLabel(entry.playtimeMinutes)}`}
        </p>
      </div>
      <button
        type="button"
        aria-label={`从库中移除 ${entry.title}`}
        disabled={pending}
        onClick={(e) => {
          e.stopPropagation();
          remove();
        }}
        className="flex h-8 w-8 flex-none items-center justify-center rounded-full border border-[var(--border)] text-[13px] text-[var(--dim)] disabled:opacity-50"
      >
        ✕
      </button>
    </div>
  );
}

/** "iOS" tag on library entries whose game also has an App Store release.
 *  Purely informational: it never replaces the entry's own store link, and a
 *  missing tag only means no standalone App Store page was found (Netflix and
 *  Apple Arcade exclusives have none). */
function IosPortTag({ appId, name, className }: { appId: string | null; name?: string | null; className?: string }) {
  if (!appId) return null;
  const label = name ? `也有 iOS 版：${name}` : "也有 iOS 版";
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`img-chip inline-flex h-[15px] flex-none items-center gap-[3px] rounded-full px-[6px] font-mono text-[9px] font-bold leading-none tracking-[-0.01em] ${className ?? ""}`}
      style={{ color: "#8ecdff" }}
    >
      <svg viewBox="0 0 24 24" className="h-[10px] w-[10px] flex-none" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />
        <path d="M10.6 18.8h2.8" />
      </svg>
      iOS
    </span>
  );
}

/**
 * Grid tile: the WHOLE card is one fixed 3:4 cover box and the image is
 * absolutely stretched over it (object-cover), so every card is full-bleed
 * whatever the source art's orientation — portrait key art (1200×1600),
 * near-square art (1280×1440) and landscape art all fill the tile with no
 * themed strip showing. There is deliberately NO info block under the
 * cover: the title rides on a dark scrim at the cover's bottom edge and
 * the playtime is a badge ON the cover (img-chip, readable on photos in
 * both themes), never a row of its own. (The old layout — a 4:3 cover box
 * over a title+playtime block — left a pale strip under the first card's
 * cover in light mode whenever its art was shorter than its neighbours'.)
 */
function LibraryEntryGridCard({ entry, onOpen, showAlias }: { entry: LibraryEntry; onOpen: (entry: LibraryEntry) => void; showAlias?: boolean }) {
  const alias = showAlias && entry.nameZh && normLibSearch(entry.nameZh) !== normLibSearch(entry.title) ? entry.nameZh : null;
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`查看游戏详情：${entry.title}`}
      onClick={() => onOpen(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(entry);
        }
      }}
      className="relative aspect-[3/4] cursor-pointer overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] shadow-[var(--glass-hi)]"
    >
      <SafeImg src={entry.imageUrl} fallbacks={steamCoverFallbacks(entry)} alt="" label={entry.title} phFontSize={30} className="absolute inset-0 h-full w-full object-cover" loading="lazy" decoding="async" />
      {/* One flex row for both chips: same top edge, same 15px height, so the
          rating and the playtime always sit on one visual line no matter how
          wide either label is. */}
      <span className="absolute inset-x-1.5 top-1.5 z-[2] flex items-start justify-between gap-1">
        {/* Stacked, not side by side: the tile is only ~110px wide, so a
            second chip next to the rating would eat into the playtime. */}
        <span className="flex min-w-0 flex-col items-start gap-1">
          <RatingBadge score={entry.rating} count={entry.ratingCount} />
          <IosPortTag appId={entry.iosAppId} name={entry.iosName} />
        </span>
        {entry.playtimeMinutes != null ? (
          <span className="img-chip inline-flex h-[15px] flex-none items-center whitespace-nowrap rounded-full px-[6px] font-mono text-[9px] leading-none">
            {playtimeLabel(entry.playtimeMinutes)}
          </span>
        ) : null}
      </span>
      {entry.devicePlatforms.length > 0 ? (
        <span className="absolute bottom-1.5 right-1.5 z-[2]">
          <DevicePlatformMarks platforms={entry.devicePlatforms} />
        </span>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] bg-gradient-to-t from-[rgba(5,8,20,0.82)] via-[rgba(5,8,20,0.38)] to-transparent px-2 pb-1.5 pt-7">
        <h4 className="line-clamp-2 text-[11px] font-bold leading-[1.25] text-white">{entry.title}</h4>
        {alias ? (
          <p className="mt-0.5 truncate text-[9.5px] font-medium leading-tight text-white/75">{alias}</p>
        ) : null}
      </div>
    </article>
  );
}

function LibraryEntryCompactRow({ entry, onOpen, showAlias }: { entry: LibraryEntry; onOpen: (entry: LibraryEntry) => void; showAlias?: boolean }) {
  const alias = showAlias && entry.nameZh && normLibSearch(entry.nameZh) !== normLibSearch(entry.title) ? entry.nameZh : null;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`查看游戏详情：${entry.title}`}
      onClick={() => onOpen(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(entry);
        }
      }}
      className="flex cursor-pointer items-center gap-2.5 border-b border-[var(--border)] py-2"
    >
      <h4 className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text)]">{entry.title}</h4>
      {alias ? <span className="max-w-[90px] flex-none truncate text-[10px] text-[var(--dim2)]">{alias}</span> : null}
      <IosPortTag appId={entry.iosAppId} name={entry.iosName} />
      <DevicePlatformMarks platforms={entry.devicePlatforms} />
      <RatingBadge score={entry.rating} count={entry.ratingCount} />
      <span className="flex-none font-mono text-[9.5px] text-[var(--dim2)]">{playtimeLabel(entry.playtimeMinutes)}</span>
    </div>
  );
}

/**
 * Full-screen detail for one library game: everything the library actually
 * knows about it (cover, platform, real playtime + when it was refreshed,
 * how it entered the library, when) plus the official store link built
 * server-side from the identifiers captured at sync time.
 */
function LibraryGameDetail({
  entry,
  groupPlatform,
  playtimeNote,
  onClose,
  onRemoveClaimed,
  authToken,
}: {
  entry: LibraryEntry;
  groupPlatform: string;
  playtimeNote: string | null;
  onClose: () => void;
  onRemoveClaimed: (dealId: number) => void;
  authToken?: string;
}) {
  const { remove, pending } = useRemoveLibraryEntry(entry, authToken, onRemoveClaimed, onClose);
  const groupName = LIBRARY_GROUP_NAMES[groupPlatform] ?? groupPlatform;
  const storeName = groupPlatform === "epic" ? "Epic" : groupPlatform === "steam" ? "Steam" : groupPlatform === "gog" ? "GOG" : null;
  const ptUpdated = fmtDateTime(entry.playtimeUpdatedAt);
  const added = fmtDateTime(entry.addedAt);
  const [lightbox, setLightbox] = useState<number | null>(null);
  // Substantive content about the game itself (official intro, screenshots,
  // type / developer / publisher / release date) is fetched server-side from
  // the platform's official store page and cached; the library row alone
  // only knows title/cover/playtime.
  const detailQuery = useQuery({
    queryKey: ["libGameDetail", entry.itemId ?? 0, entry.dealId ?? 0],
    queryFn: () =>
      api.getLibraryGameDetail({
        itemId: entry.itemId ?? undefined,
        dealId: entry.dealId ?? undefined,
        authToken,
      }),
    enabled: entry.itemId != null || entry.dealId != null,
    staleTime: 5 * 60 * 1000,
  });
  const gd = detailQuery.data;
  const gdGallery = gd?.gallery ?? [];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (lightbox != null) setLightbox(null);
        else onClose();
      }
      if (lightbox != null && gdGallery.length > 1) {
        if (e.key === "ArrowRight") setLightbox((i) => (i == null ? i : (i + 1) % gdGallery.length));
        if (e.key === "ArrowLeft") setLightbox((i) => (i == null ? i : (i - 1 + gdGallery.length) % gdGallery.length));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, lightbox, gdGallery.length]);
  return (
    <div className="v-scroll-only fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`游戏详情：${entry.title}`}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="sticky top-0 z-10 bg-[var(--sticky-bg)] backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-3xl items-center px-4 py-3">
          <button
            type="button"
            aria-label="返回游戏库"
            onClick={onClose}
            className="flex h-[34px] w-[34px] items-center justify-center rounded-full border border-[var(--glass-edge)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--glass-hi)] backdrop-blur-md"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <span className="ml-3 font-mono text-[9px] font-medium uppercase tracking-[0.16em] text-[var(--dim2)]">{groupName} · 游戏详情</span>
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-14">
        {entry.imageUrl ? (
          <div className="relative aspect-[16/9] w-full overflow-hidden rounded-[20px] border border-[var(--border)] bg-[var(--surface2)]">
            <SafeImg src={entry.imageUrl} fallbacks={steamCoverFallbacks(entry)} alt={entry.title} label={entry.title} phFontSize={60} className="absolute inset-0 h-full w-full bg-[var(--surface2)] object-cover" />
          </div>
        ) : (
          <div aria-hidden="true" className="flex aspect-[16/9] w-full items-center justify-center rounded-[20px] border border-[var(--border)] bg-[var(--surface2)] font-serif text-6xl font-black text-[var(--dim2)]">
            {(entry.title.replace(/[《》]/g, "").trim()[0] ?? "游").toUpperCase()}
          </div>
        )}
        {gdGallery.length > 0 ? (
          <div className="mt-3 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="官方截图">
            {gdGallery.map((u, i) => (
              <button key={u} type="button" aria-label={`放大查看截图 ${i + 1}`} onClick={() => setLightbox(i)} className="aspect-[16/10] w-[148px] flex-none snap-start overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface2)] sm:w-[200px]">
                <SafeImg src={u} alt={`${entry.title} 官方截图 ${i + 1}`} label={entry.title} phFontSize={28} className="h-full w-full bg-[var(--surface2)] object-cover" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
        ) : null}
        <h1 className="mt-4 font-serif text-[24px] font-bold leading-[1.35] text-[var(--text)]">{entry.title}</h1>
        {entry.nameZh && normLibSearch(entry.nameZh) !== normLibSearch(entry.title) ? (
          <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">中文名：{entry.nameZh}</p>
        ) : null}
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <span className="rounded-[8px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--accent)]">{groupName}</span>
          <span className="rounded-[8px] border border-[var(--border)] px-[7px] py-[5px] font-mono text-[9.5px] leading-none text-[var(--dim)]">{libOriginLabel(entry.origin)}</span>
          <RatingBadge score={entry.rating} count={entry.ratingCount} />
          <IosPortTag appId={entry.iosAppId} name={entry.iosName} />
        </div>
        <dl className="mt-5 grid gap-2.5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm shadow-[var(--glass-hi)] backdrop-blur-md">
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">平台</dt>
            <dd className="text-right text-[var(--text)]">{groupName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">Steam 好评率</dt>
            <dd className="text-right text-[var(--text)]">
              {entry.rating != null ? (
                <>
                  <span className="font-mono font-bold" style={{ color: ratingTone(entry.rating) }}>{entry.rating}%</span>
                  {entry.ratingCount ? (
                    <span className="ml-1.5 font-mono text-[11px] text-[var(--dim2)]">{entry.ratingCount.toLocaleString("zh-CN")} 篇评测</span>
                  ) : null}
                </>
              ) : (
                <span className="text-[var(--dim)]">暂无 / 未收录</span>
              )}
            </dd>
          </div>
          {entry.iosAppId ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">iOS 版</dt>
              <dd className="text-right text-[var(--text)]">
                {/* Two independent store links: the game can be owned on PC
                    and separately available on the App Store. */}
                <button
                  type="button"
                  onClick={() => window.open(`https://apps.apple.com/app/id${entry.iosAppId}`, "_blank")}
                  className="text-[13px] font-medium underline decoration-dotted underline-offset-2"
                  style={{ color: "#4da3ff" }}
                  aria-label={`在 App Store 查看 ${entry.iosName ?? entry.title}`}
                >
                  {entry.iosName ?? "App Store"}
                </button>
              </dd>
            </div>
          ) : null}
          {entry.devicePlatforms.length > 0 ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">可玩设备</dt>
              <dd className="text-right text-[var(--text)]">{entry.devicePlatforms.map((p) => (p === "pc" ? "电脑" : "手机")).join(" / ")}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">游戏时长</dt>
            <dd className="text-right text-[var(--text)]">
              {entry.playtimeMinutes != null ? (
                <>
                  {playtimeLabel(entry.playtimeMinutes)}
                  {ptUpdated ? <span className="block text-xs text-[var(--dim2)]">更新于 {ptUpdated}</span> : null}
                </>
              ) : playtimeNote ? (
                <span className="text-[var(--dim)]">{playtimeNote}</span>
              ) : (
                "暂无时长记录"
              )}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="shrink-0 text-[var(--dim)]">入库来源</dt>
            <dd className="text-right text-[var(--text)]">{libOriginLabel(entry.origin)}</dd>
          </div>
          {added ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">{entry.addedAtKind === "first-sync" ? "首次入库（同步）" : "入库时间"}</dt>
              <dd className="text-right text-[var(--text)]">
                {added}
                {entry.addedAtKind === "platform" ? <span className="block text-xs text-[var(--dim2)]">Epic 记录的获取日期</span> : null}
                {entry.addedAtKind === "first-sync" ? <span className="block text-xs text-[var(--dim2)]">平台不提供获取日期，以首次同步到本库为准</span> : null}
              </dd>
            </div>
          ) : null}
          {gd && gd.genres.length > 0 ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">游戏类型</dt>
              <dd className="text-right text-[var(--text)]">{gd.genres.join(" / ")}</dd>
            </div>
          ) : null}
          {gd?.developer ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">开发商</dt>
              <dd className="text-right text-[var(--text)]">{gd.developer}</dd>
            </div>
          ) : null}
          {gd?.publisher ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">发行商</dt>
              <dd className="text-right text-[var(--text)]">{gd.publisher}</dd>
            </div>
          ) : null}
          {gd?.releaseDate ? (
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-[var(--dim)]">发行日期</dt>
              <dd className="text-right text-[var(--text)]">{gd.releaseDate}</dd>
            </div>
          ) : null}
        </dl>
        {detailQuery.isPending ? (
          <p className="mt-6 text-center text-sm text-[var(--dim)]">正在从官方商店读取这款游戏的介绍和截图…</p>
        ) : gd?.about ? (
          <TranslatedIntro text={gd.about} heading="游戏介绍" sourceLabel={gd.sourceLabel} collapsible={false} />
        ) : (
          <p className="mt-6 rounded-[14px] border border-dashed border-[var(--border)] px-4 py-4 text-center text-xs leading-relaxed text-[var(--dim2)]">
            官方商店暂时没有取到这款游戏的详细介绍{gd && gdGallery.length > 0 ? "，上方截图来自官方商店" : ""}，点下方按钮可以去商店页查看完整内容。
          </p>
        )}
        <div className="mt-8 grid gap-3">
          {entry.storeUrl && storeName ? (
            <a
              href={entry.storeUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`在 ${storeName} 打开 ${entry.title}`}
              className="cta-hard flex items-center justify-center gap-3 rounded-[14px] bg-grad px-4 py-[13px] text-center text-[15px] font-bold tracking-[0.04em] text-[var(--accent-ink)]"
            >
              在 {storeName} 打开 <span aria-hidden="true" className="font-mono text-base">→</span>
            </a>
          ) : null}
          <button
            type="button"
            aria-label={entry.origin === "claimed" ? `取消 ${entry.title} 的已领标记` : `从库中移除 ${entry.title}`}
            disabled={pending}
            onClick={remove}
            className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm font-medium text-[var(--warn)] backdrop-blur-md disabled:opacity-50"
          >
            {pending ? "处理中…" : entry.origin === "claimed" ? "取消已领标记" : "从库中移除"}
          </button>
        </div>
      </div>
      {lightbox != null && gdGallery[lightbox] ? (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/95" role="dialog" aria-modal="true" aria-label="截图预览">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="font-mono text-sm text-white/70">{lightbox + 1} / {gdGallery.length}</span>
            <button type="button" aria-label="关闭截图预览" onClick={() => setLightbox(null)} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-lg text-white">✕</button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center px-3 pb-4">
            <SafeImg src={gdGallery[lightbox]} alt={`${entry.title} 官方截图 ${lightbox + 1}`} label={entry.title} phFontSize={40} className="max-h-full max-w-full rounded-lg object-contain" />
          </div>
          {gdGallery.length > 1 ? (
            <div className="flex items-center justify-center gap-6 pb-8">
              <button type="button" aria-label="上一张截图" onClick={() => setLightbox((lightbox - 1 + gdGallery.length) % gdGallery.length)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-xl text-white">‹</button>
              <button type="button" aria-label="下一张截图" onClick={() => setLightbox((lightbox + 1) % gdGallery.length)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-xl text-white">›</button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Scrolls whichever layer owns the page: the SDK shell pins
 *  [data-generated-space-root] as the scroller, while the standalone WKWebView
 *  scrolls window/documentElement. Both are driven so the jump works in every
 *  host. */
function scrollPageToTop() {
  const behavior: ScrollBehavior = "smooth";
  window.scrollTo({ top: 0, behavior });
  document.documentElement.scrollTo?.({ top: 0, behavior });
  document.querySelector<HTMLElement>("[data-generated-space-root]")?.scrollTo?.({ top: 0, behavior });
}

/** Jumps to an element inside the page. Used by the library back-to-top button:
 *  "top" there means the first platform card, not the page header — jumping to
 *  the very top would dump the user back on the account cards they just
 *  scrolled past. The 72px reserve keeps the floating top bar from covering
 *  the target. */
function scrollPageTo(el: HTMLElement | null, reserve = 72) {
  if (!el) {
    scrollPageToTop();
    return;
  }
  const behavior: ScrollBehavior = "smooth";
  const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
  const scrollable = scroller && scroller.scrollHeight > scroller.clientHeight + 4 ? scroller : null;
  if (scrollable) {
    const delta = el.getBoundingClientRect().top - scrollable.getBoundingClientRect().top;
    scrollable.scrollTo({ top: Math.max(0, scrollable.scrollTop + delta - reserve), behavior });
    return;
  }
  const y = (window.scrollY || document.documentElement.scrollTop || 0) + el.getBoundingClientRect().top - reserve;
  const top = Math.max(0, y);
  window.scrollTo({ top, behavior });
  document.documentElement.scrollTo?.({ top, behavior });
}

/** Tracks whether the game library is actually being browsed: the section must
 *  be on screen AND the page must be scrolled a full screen past the top. The
 *  second condition is what keeps the button from appearing over the account
 *  cards — it only shows once the user is deep inside the list. */
function useLibraryBackToTop(enabled: boolean) {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setShown(false);
      return;
    }
    const el = anchorRef.current;
    if (!el) return;
    const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
    const depth = () =>
      Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0,
        scroller ? scroller.scrollTop || 0 : 0,
      );
    let inView = false;
    const update = () => setShown(inView && depth() > 480);
    const io = new IntersectionObserver(
      (entries) => {
        inView = entries.some((e) => e.isIntersecting);
        update();
      },
      { root: scroller ?? null, threshold: 0 },
    );
    io.observe(el);
    window.addEventListener("scroll", update, { passive: true });
    scroller?.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      io.disconnect();
      window.removeEventListener("scroll", update);
      scroller?.removeEventListener("scroll", update);
    };
  }, [enabled]);
  return { anchorRef, shown };
}

/** Portalled to <body> because the pull-to-refresh gesture transforms <main>,
 *  which would otherwise trap a position:fixed child inside the page flow. */
function LibraryBackToTop({ shown, onJump }: { shown: boolean; onJump: () => void }) {
  return createPortal(
    <button
      type="button"
      aria-label="回到游戏库顶部"
      aria-hidden={!shown}
      tabIndex={shown ? 0 : -1}
      onClick={onJump}
      className={`fixed right-3.5 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--accent-border)] bg-[var(--surface)] text-[var(--accent)] shadow-[0_10px_28px_rgba(8,12,26,0.28)] backdrop-blur-xl transition-all duration-200 ${
        shown ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0"
      }`}
      style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 72px)" }}
    >
      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 19V6" />
        <path d="m5.5 12.5 6.5-6.5 6.5 6.5" />
      </svg>
    </button>,
    document.body,
  );
}

/* ---------- 个人信息卡自定义背景 ---------- */

type ProfileCover = { src: string; blur: number };
const PROFILE_COVER_KEY = "fgame-profile-cover-v1";
const COVER_W = 960;
const COVER_H = 250;

function loadProfileCover(): ProfileCover | null {
  try {
    const raw = localStorage.getItem(PROFILE_COVER_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<ProfileCover>;
    if (typeof v?.src === "string" && v.src.startsWith("data:image")) {
      return { src: v.src, blur: Math.min(24, Math.max(0, Number(v.blur) || 0)) };
    }
  } catch {
    /* 存坏了就当没设过 */
  }
  return null;
}

/** 双击个人信息卡进入这里：选图 → 在固定比例的取景框里拖动/缩放 → 调模糊 → 保存。
 *  导出的是「已裁好但未模糊」的 JPEG，模糊在渲染时用 CSS 做——
 *  这样用户事后调模糊度不需要重新裁切，也不会把边缘糊出黑边。 */
function ProfileCoverEditor({
  initial,
  onCancel,
  onSave,
}: {
  initial: ProfileCover | null;
  onCancel: () => void;
  onSave: (cover: ProfileCover | null) => void;
}) {
  const [src, setSrc] = useState<string | null>(initial?.src ?? null);
  const [blur, setBlur] = useState(initial?.blur ?? 0);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [ready, setReady] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 载入图片
  useEffect(() => {
    if (!src) {
      setReady(false);
      return;
    }
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setReady(true);
    };
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [src]);

  // 每次参数变化重绘（canvas 就是最终导出的分辨率，所见即所得）
  useEffect(() => {
    const cv = canvasRef.current;
    const img = imgRef.current;
    if (!cv || !img || !ready) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const base = Math.max(cv.width / img.naturalWidth, cv.height / img.naturalHeight);
    const s = base * zoom;
    const dw = img.naturalWidth * s;
    const dh = img.naturalHeight * s;
    ctx.fillStyle = "#0b0f18";
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, (cv.width - dw) / 2 + offset.x, (cv.height - dh) / 2 + offset.y, dw, dh);
  }, [ready, zoom, offset, src]);

  const clampOffset = (next: { x: number; y: number }, z: number) => {
    const cv = canvasRef.current;
    const img = imgRef.current;
    if (!cv || !img) return next;
    const base = Math.max(cv.width / img.naturalWidth, cv.height / img.naturalHeight);
    const s = base * z;
    const maxX = Math.max(0, (img.naturalWidth * s - cv.width) / 2);
    const maxY = Math.max(0, (img.naturalHeight * s - cv.height) / 2);
    return { x: Math.min(maxX, Math.max(-maxX, next.x)), y: Math.min(maxY, Math.max(-maxY, next.y)) };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const cv = canvasRef.current;
    if (!d || !cv) return;
    const k = cv.width / cv.getBoundingClientRect().width;
    const next = { x: offset.x + (e.clientX - d.x) * k, y: offset.y + (e.clientY - d.y) * k };
    dragRef.current = { x: e.clientX, y: e.clientY };
    setOffset(clampOffset(next, zoom));
  };

  const pickFile = (file: File | null | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setSrc(String(reader.result));
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setBlur(0);
    };
    reader.readAsDataURL(file);
  };

  const commit = () => {
    const cv = canvasRef.current;
    if (!cv) return;
    onSave({ src: cv.toDataURL("image/jpeg", 0.86), blur });
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-[#070a10]/95 backdrop-blur-md" role="dialog" aria-modal="true" aria-label="设置个人信息卡背景">
      <div className="flex items-center justify-between px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
        <div>
          <h2 className="font-serif text-[17px] font-bold text-white">卡片背景</h2>
          <p className="mt-0.5 text-[11px] text-white/55">拖动图片选位置，滑块调缩放与模糊</p>
        </div>
        <button type="button" aria-label="关闭背景设置" onClick={onCancel} className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-white/80">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.currentTarget.value = "";
          }}
        />
        {src && ready ? (
          <div
            className="relative overflow-hidden rounded-[18px] border border-white/12 bg-[#0b0f18]"
            style={{ aspectRatio: `${COVER_W} / ${COVER_H}`, touchAction: "none" }}
            onPointerDown={(e) => {
              dragRef.current = { x: e.clientX, y: e.clientY };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={onPointerMove}
            onPointerUp={() => (dragRef.current = null)}
            onPointerCancel={() => (dragRef.current = null)}
          >
            {/* 模糊在预览层做：canvas 本身保持清晰，导出才不会糊边 */}
            <div className="h-full w-full" style={{ filter: `blur(${blur}px)`, transform: "scale(1.06)" }}>
              <canvas ref={canvasRef} width={COVER_W} height={COVER_H} className="h-full w-full" />
            </div>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent px-3 pb-2 pt-6 text-[10px] text-white/70">
              拖动调整位置 · 这就是卡片里显示的范围
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-white/25 bg-white/[0.04] py-16 text-white/70"
            style={{ aspectRatio: `${COVER_W} / ${COVER_H}` }}
          >
            <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <circle cx="9" cy="10" r="1.6" />
              <path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5" />
            </svg>
            <span className="text-[13px] font-bold">从相册选择图片</span>
          </button>
        )}

        <div className="mt-5 grid gap-4">
          <label className="block">
            <span className="mb-1.5 flex items-center justify-between text-[11px] text-white/60">
              <span>缩放</span><span className="font-mono">{zoom.toFixed(2)}×</span>
            </span>
            <input
              type="range" min={1} max={2.4} step={0.01} value={zoom}
              onChange={(e) => {
                const z = Number(e.target.value);
                setZoom(z);
                setOffset((o) => clampOffset(o, z));
              }}
              className="w-full accent-[var(--accent)]"
              aria-label="背景图缩放"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 flex items-center justify-between text-[11px] text-white/60">
              <span>模糊</span><span className="font-mono">{blur}px</span>
            </span>
            <input
              type="range" min={0} max={24} step={1} value={blur}
              onChange={(e) => setBlur(Number(e.target.value))}
              className="w-full accent-[var(--accent)]"
              aria-label="背景图模糊度"
            />
          </label>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <button type="button" onClick={() => fileRef.current?.click()} className="rounded-[12px] border border-white/18 py-2.5 text-[12px] font-medium text-white/80">
          换一张
        </button>
        <button
          type="button"
          onClick={() => onSave(null)}
          disabled={!initial}
          className="rounded-[12px] border border-white/18 py-2.5 text-[12px] font-medium text-white/80 disabled:opacity-40"
        >
          移除背景
        </button>
        <button
          type="button"
          onClick={commit}
          disabled={!src || !ready}
          className="rounded-[12px] bg-grad py-2.5 text-[12px] font-bold text-[var(--accent-ink)] disabled:opacity-40"
        >
          保存
        </button>
      </div>
    </div>
  );
}

function MinePage({
  session,
  onSessionChange,
  onShowSaved,
  onOpenPrimeClaim,
}: {
  session: Session | null;
  onSessionChange: (s: Session | null) => void;
  onShowSaved: () => void;
  onOpenPrimeClaim: () => void;
}) {
  const queryClient = useQueryClient();
  const authToken = session?.token;
  // Keys carry the session identity (same pattern as primeQueue below):
  // a bare ["library"] key keeps serving the signed-out legacy-pool result
  // after login, because the refetch races the session state update and
  // runs with the old token-less closure.
  const accountsQuery = useQuery({ queryKey: ["accounts", session?.username ?? ""], queryFn: () => api.getAccounts({ authToken }) });
  const libraryQuery = useQuery({ queryKey: ["library", session?.username ?? ""], queryFn: () => api.listLibrary({ authToken }) });
  const primeQueueQuery = useQuery({
    queryKey: ["primeQueue", session?.username ?? ""],
    queryFn: () => api.listPrimeClaimQueue({ authToken }),
  });
  const [openPanel, setOpenPanel] = useState<PlatformKey | null>(null);
  const [loginGateMsg, setLoginGateMsg] = useState<string | null>(null);

  // --- account panel (opened by tapping the avatar on the account card):
  // the single home for account operations — avatar upload / reset and
  // password change. The card itself carries no other account links. ---
  const sessionUserQuery = useQuery({
    queryKey: ["sessionUser", session?.token ?? ""],
    queryFn: () => api.getSessionUser({ authToken: session?.token }),
    enabled: !!session,
  });
  const avatar = sessionUserQuery.data?.avatar ?? null;
  const [accountPanelOpen, setAccountPanelOpen] = useState(false);
  const [avatarNote, setAvatarNote] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarFileRef = useRef<HTMLInputElement | null>(null);
  const setAvatarMutation = useMutation({
    mutationFn: (a: { mode: "image" | "clear"; imageBase64?: string }) =>
      api.setAvatar({ authToken: session?.token ?? "", ...a }),
    onSuccess: (r) => {
      setAvatarNote(r.note);
      if (r.ok) queryClient.invalidateQueries({ queryKey: ["sessionUser"] });
    },
    onError: (e) => setAvatarNote(e instanceof Error ? e.message : String(e)),
  });
  // --- change password (verified server-side against the current hash) ---
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwNote, setPwNote] = useState<string | null>(null);
  const [pwDone, setPwDone] = useState(false);
  const changePasswordMutation = useMutation({
    mutationFn: () =>
      api.changePassword({ authToken: session?.token ?? "", currentPassword: pwCurrent, newPassword: pwNew }),
    onSuccess: (r) => {
      setPwNote(r.note);
      setPwDone(r.ok);
      if (r.ok) {
        setPwCurrent("");
        setPwNew("");
        setPwConfirm("");
      }
    },
    onError: (e) => {
      setPwDone(false);
      setPwNote(e instanceof Error ? e.message : String(e));
    },
  });
  const submitPasswordChange = () => {
    setPwDone(false);
    if (pwNew.length < 6) {
      setPwNote("新密码至少 6 位");
      return;
    }
    if (pwNew !== pwConfirm) {
      setPwNote("两次输入的新密码不一致");
      return;
    }
    changePasswordMutation.mutate();
  };
  const handleAvatarFile = async (file: File | undefined) => {
    if (!file) return;
    setAvatarBusy(true);
    setAvatarNote(null);
    try {
      const dataUrl = await compressAvatarImage(file);
      setAvatarMutation.mutate({ mode: "image", imageBase64: dataUrl });
    } catch {
      setAvatarNote("这张图片读不了，换一张试试");
    } finally {
      setAvatarBusy(false);
    }
  };

  // --- in-app account (real registration / login) ---
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [usernameInput, setUsernameInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [authNote, setAuthNote] = useState<string | null>(null);
  const authMutation = useMutation({
    mutationFn: () =>
      authMode === "register"
        ? api.registerAccount({ username: usernameInput.trim(), password: passwordInput })
        : api.loginAccount({ username: usernameInput.trim(), password: passwordInput }),
    onSuccess: (r) => {
      if (r.ok && r.token && r.username) {
        setAuthNote(null);
        setPasswordInput("");
        onSessionChange({ token: r.token, username: r.username });
        // The accounts/library/prime queries were fetched signed-out (the
        // legacy pool) under session-independent keys; without this they
        // keep serving the empty signed-out result after login until the
        // page happens to remount.
        queryClient.invalidateQueries({ queryKey: ["accounts"] });
        queryClient.invalidateQueries({ queryKey: ["library"] });
        queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
      } else {
        setAuthNote(r.note);
      }
    },
    onError: (e) => setAuthNote(e instanceof Error ? e.message : String(e)),
  });
  const logoutMutation = useMutation({
    mutationFn: () => api.logoutAccount({ authToken: authToken ?? "" }),
    onSettled: () => onSessionChange(null),
  });

  const invalidateAccountData = () => {
    queryClient.invalidateQueries({ queryKey: ["accounts"] });
    queryClient.invalidateQueries({ queryKey: ["library"] });
    queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
  };

  const syncPlatform = useMutation({
    mutationFn: (platform: PlatformKey) => api.syncPlatformLibrary({ platform, authToken }),
    onSuccess: () => { invalidateAccountData(); },
  });
  const [syncAllNote, setSyncAllNote] = useState<string | null>(null);
  const syncAll = useMutation({
    mutationFn: () => api.syncAllPlatformLibraries({ authToken }),
    onSuccess: (r) => {
      invalidateAccountData();
      const failed = r.results.filter((x) => x.bound && !x.ok);
      setSyncAllNote(
        failed.length
          ? `${failed.map((x) => PLATFORM_NAMES[x.platform]).join("、")} 未成功`
          : r.bound > 0
            ? `已同步 ${r.synced}/${r.bound} 个平台`
            : "还没有绑定任何平台",
      );
    },
    onError: (e) => setSyncAllNote(`同步失败：${e instanceof Error ? e.message : String(e)}`),
  });
  const unbind = useMutation({
    mutationFn: (platform: PlatformKey) => api.unbindPlatform({ platform, authToken }),
    onSuccess: (_r, platform) => {
      setOpenPanel((cur) => (cur === platform ? null : cur));
      invalidateAccountData();
    },
  });
  const unclaim = useMutation({
    mutationFn: (dealId: number) => api.toggleMark({ dealId, kind: "claimed", authToken }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
    },
  });

  // --- library view mode / sort / folded groups (remembered per account server-side) ---
  const [libView, setLibView] = useState<LibView>("list");
  const [libSort, setLibSort] = useState<LibSort>("default");
  const [libFolded, setLibFolded] = useState<LibGroupKey[]>([]);
  // 「已移植 iOS」筛选：跨平台把所有带 App Store 版号的游戏拉成一条平铺列表。
  // 只在本次会话生效，不进服务端偏好——它是临时视图，不是一个长期习惯。
  const [libIosOnly, setLibIosOnly] = useState(false);
  // 库内搜索：本地过滤、即时生效（中英文名/别名都参与匹配），不落服务端偏好。
  const [libQuery, setLibQuery] = useState("");
  // iOS 移植版是分批查的（一次 45 条，多了会被 App Store 限流）。服务端说还有
  // 没查完的，就隔一分钟自己再来一轮，用户不用反复进出页面。
  const [ratingsTick, setRatingsTick] = useState(0);
  const iosRetryRef = useRef(0);
  // 个人信息卡背景：双击卡片进入取景编辑器，结果存在本机（不上传）。
  const [cover, setCover] = useState<ProfileCover | null>(() => loadProfileCover());
  const [coverEditorOpen, setCoverEditorOpen] = useState(false);
  const applyCover = (next: ProfileCover | null) => {
    setCover(next);
    setCoverEditorOpen(false);
    try {
      if (next) localStorage.setItem(PROFILE_COVER_KEY, JSON.stringify(next));
      else localStorage.removeItem(PROFILE_COVER_KEY);
    } catch {
      /* 存不下（隐私模式/配额满）就先只管本次会话 */
    }
  };
  const prefsOwnerRef = useRef<string | null>(null);
  // Set the moment the user picks a view/sort in THIS mount. The prefs
  // effect below must never overwrite a choice the user just made — the
  // concrete failure: open 我的, change the sort while the library query
  // is still loading, and the arriving server prefs (the OLD value) snap
  // the select and the list back, making the sort look dead.
  const libPrefsTouchedRef = useRef(false);
  const [libGame, setLibGame] = useState<{ entry: LibraryEntry; group: string } | null>(null);
  const [ptNotes, setPtNotes] = useState<string[] | null>(null);
  const savePrefs = useMutation({
    mutationFn: (p: { view: LibView; sort: LibSort; folded: LibGroupKey[] }) => api.saveLibraryPrefs({ ...p, authToken }),
  });
  const applyLibPrefs = (view: LibView, sort: LibSort, folded: LibGroupKey[] = libFolded) => {
    libPrefsTouchedRef.current = true;
    setLibView(view);
    setLibSort(sort);
    setLibFolded(folded);
    if (session) savePrefs.mutate({ view, sort, folded });
  };
  const toggleLibFold = (platform: LibGroupKey) => {
    applyLibPrefs(libView, libSort, libFolded.includes(platform) ? libFolded.filter((g) => g !== platform) : [...libFolded, platform]);
  };
  const refreshPt = useMutation({
    mutationFn: () => api.refreshPlaytimes({ authToken }),
    onSuccess: (r) => {
      setPtNotes(r.results.filter((x) => x.state !== "not-bound").map((x) => `${PLATFORM_NAMES[x.platform]}：${x.note}`));
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
    onError: (e) => setPtNotes([e instanceof Error ? e.message : String(e)]),
  });
  useEffect(() => {
    const prefs = libraryQuery.data?.prefs;
    if (!prefs) return;
    if (libPrefsTouchedRef.current) return;
    const owner = session?.username ?? "guest";
    if (prefsOwnerRef.current === owner) return;
    prefsOwnerRef.current = owner;
    setLibView(prefs.view);
    setLibSort(prefs.sort);
    setLibFolded(prefs.folded.filter((g): g is LibGroupKey => g === "epic" || g === "steam" || g === "gog" || g === "amazon" || g === "legacy"));
  }, [libraryQuery.data?.prefs, session?.username]);

  const data = accountsQuery.data;
  const groups = libraryQuery.data?.groups ?? [];
  const backToTop = useLibraryBackToTop(groups.length > 0);
  // 搜索词与过滤：命中任一名字字段即可（title / nameZh / aliases / iosName），
  // 空格分开的多个词要求全部命中。搜索时平台分组自动展开并只留有命中的组。
  const libTerms = useMemo(() => libSearchTerms(libQuery), [libQuery]);
  const libSearching = libTerms.length > 0;
  const libMatchEntry = (e: LibraryEntry) => !libSearching || libEntryMatchesTerms(e, libTerms);
  const libVisibleGroups = useMemo(
    () =>
      groups
        .map((g) => ({ platform: g.platform, entries: g.entries.filter(libMatchEntry), total: g.entries.length }))
        .filter((g) => !libSearching || g.entries.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups, libSearching, libTerms],
  );
  const libTotalCount = groups.reduce((n, g) => n + g.entries.length, 0);
  const libIosTotalCount = groups.reduce((n, g) => n + g.entries.filter((e) => !!e.iosAppId).length, 0);
  const libMatchCount = libSearching
    ? libVisibleGroups.reduce((n, g) => n + g.entries.length, 0)
    : libTotalCount;
  // 跨平台的 iOS 移植清单。排序沿用当前 sort，但要在整条列表上排，
  // 所以先算出 key 的全局名次再按名次回填，避免每个平台各排一遍。
  const iosLibrary = (() => {
    const pairs = groups.flatMap((g) =>
      g.entries.filter((e) => !!e.iosAppId && libMatchEntry(e)).map((e) => ({ entry: e, platform: g.platform })),
    );
    if (pairs.length <= 1) return pairs;
    const rank = new Map(sortLibEntries(pairs.map((p) => p.entry), libSort).map((e, i) => [e.key, i]));
    return [...pairs].sort((a, b) => (rank.get(a.entry.key) ?? 0) - (rank.get(b.entry.key) ?? 0));
  })();

  // 三种视图共用一份渲染，分组列表和「已移植 iOS」平铺列表走同一个出口，
  // 免得两处各写一遍三套模板、以后改样式漏一处。
  const renderLibEntries = (items: { entry: LibraryEntry; platform: LibGroupKey }[]) => {
    if (libView === "grid") {
      return (
        <div className="grid grid-cols-3 gap-2">
          {items.map(({ entry, platform }) => (
            <LibraryEntryGridCard key={entry.key} entry={entry} onOpen={(e) => setLibGame({ entry: e, group: platform })} showAlias={libSearching} />
          ))}
        </div>
      );
    }
    if (libView === "compact") {
      return (
        <div>
          {items.map(({ entry, platform }) => (
            <LibraryEntryCompactRow key={entry.key} entry={entry} onOpen={(e) => setLibGame({ entry: e, group: platform })} showAlias={libSearching} />
          ))}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-[9px]">
        {items.map(({ entry, platform }) => (
          <LibraryEntryRow
            key={entry.key}
            entry={entry}
            authToken={authToken}
            onOpen={(e) => setLibGame({ entry: e, group: platform })}
            onRemoveClaimed={(dealId) => unclaim.mutate(dealId)}
            showAlias={libSearching}
          />
        ))}
      </div>
    );
  };
  const playtimeStatus = libraryQuery.data?.playtimeStatus ?? [];
  const primeLeft = primeQueueQuery.data?.items.length ?? 0;
  const openStatus = openPanel ? (data?.platforms ?? []).find((s) => s.platform === openPanel) ?? null : null;

  // Resolve Steam review percentages for every library game. Titles are
  // cached server-side, so only unseen games cost a real fetch — but each one
  // is a full Steam store page, so the work is streamed in small batches
  // instead of one giant request that would outlive the client timeout. Each
  // finished batch refetches the library, so percentages fill in
  // progressively and the "按好评率" sort is correct as soon as its games land.
  const ratingsSigRef = useRef<string | null>(null);
  const ratingsRoundRef = useRef(0);
  useEffect(() => {
    if (!libraryQuery.data) return;
    const games = groups.flatMap((g) =>
      g.entries.map((e) => {
        const m = e.storeUrl?.match(/\/app\/(\d+)/);
        return { title: e.title, appid: g.platform === "steam" ? (m?.[1] ?? null) : null };
      }),
    );
    if (games.length === 0) return;
    const sig = games.map((x) => `${x.title}\u0000${x.appid ?? ""}`).join("\u0001");
    if (ratingsSigRef.current === sig) return;
    ratingsSigRef.current = sig;
    const round = ++ratingsRoundRef.current;
    const queue = [...games];
    const BATCH = 40;
    let pendingRef = false;
    const pump = async () => {
      while (queue.length) {
        // A newer library replaced this run — stop feeding stale titles.
        if (ratingsRoundRef.current !== round) return;
        const batch = queue.splice(0, BATCH);
        try {
          const r = await api.libraryRatings({ games: batch });
          if (r.iosPending) pendingRef = true;
        } catch {
          // Backend busy or offline: keep whatever resolved so far and let
          // the next library open continue where this one stopped (the
          // server cached every game it did reach).
          return;
        }
        queryClient.invalidateQueries({ queryKey: ["library", session?.username ?? ""] });
      }
      // 最多自己续 8 轮（约 8 分钟），够把一千个标题补完；再多就是服务端
      // 那边一直限流，继续等也没意义。
      if (pendingRef && ratingsRoundRef.current === round && iosRetryRef.current < 8) {
        iosRetryRef.current++;
        window.setTimeout(() => {
          if (ratingsRoundRef.current !== round) return;
          ratingsSigRef.current = null;
          setRatingsTick((t) => t + 1);
        }, 65_000);
      }
    };
    void pump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryQuery.data, groups, ratingsTick]);

  const gateOrToggle = (platform: PlatformKey) => {
    if (!session) {
      setLoginGateMsg("先登录站内账号：登录后绑定会记在你的账号名下，换设备登录同一账号就能恢复。");
      return;
    }
    setLoginGateMsg(null);
    setOpenPanel((cur) => (cur === platform ? null : platform));
  };

  const inputCls = "w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-sm text-[var(--text)] outline-none backdrop-blur-md focus:border-[var(--accent)]";

  return (
    <div>
      <div className="flex items-end gap-2 pb-1 pt-4">
        <h1 className="font-serif text-[26px] font-black leading-none text-[var(--text)]">我的</h1>
        <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-[var(--dim2)]">ACCOUNT &amp; LIBRARY</span>
      </div>

      {/* in-app account — 不再单独占一行标题：右上角主题开关已在顶部栏，
          这里直接用卡片承接「我的」，视线少一次跳跃。 */}
      {session ? (
        <section
          onDoubleClick={() => setCoverEditorOpen(true)}
          className="relative isolate mt-2.5 overflow-hidden rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-3.5"
          aria-label={cover ? "个人信息卡（已设置背景，双击可更换）" : "个人信息卡（双击可设置背景）"}
        >
          {cover ? (
            <>
              <img
                src={cover.src}
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10 h-full w-full object-cover"
                style={{ filter: `blur(${cover.blur}px)`, transform: "scale(1.08)" }}
              />
              {/* 图片内容不可控，用左重右轻的压暗保证名字与按钮都能读 */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10"
                style={{ backgroundImage: "linear-gradient(90deg, rgba(4,7,14,.66) 0%, rgba(4,7,14,.40) 48%, rgba(4,7,14,.18) 100%)" }}
              />
            </>
          ) : null}
          <div className="flex items-center gap-3">
            <div className="relative flex-none">
              <button
                type="button"
                aria-label="账号操作：更换头像、修改密码"
                aria-haspopup="dialog"
                aria-expanded={accountPanelOpen}
                onClick={() => setAccountPanelOpen(true)}
                className="block rounded-full"
              >
                <AvatarBadge username={session.username} avatar={avatar} size={52} />
              </button>
              {/* 双击是隐藏手势，给一个看得见的入口 */}
              <button
                type="button"
                aria-label="更换个人信息卡背景"
                onClick={(e) => {
                  e.stopPropagation();
                  setCoverEditorOpen(true);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className="absolute -bottom-0.5 -right-0.5 flex h-[19px] w-[19px] items-center justify-center rounded-full border border-white/45 bg-black/55 text-white/90 backdrop-blur-sm"
              >
                <svg viewBox="0 0 24 24" className="h-[10px] w-[10px]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="14" rx="3" />
                  <circle cx="9" cy="10" r="1.5" />
                  <path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5" />
                </svg>
              </button>
            </div>
            <p className={`min-w-0 flex-1 truncate font-serif text-[17px] font-bold ${cover ? "text-white drop-shadow-[0_1px_3px_rgba(0,0,0,.6)]" : "text-[var(--text)]"}`}>{session.username}</p>
            <div className="flex w-[104px] flex-none flex-col gap-2" onDoubleClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-label="退出登录"
                disabled={logoutMutation.isPending}
                onClick={() => logoutMutation.mutate()}
                className="w-full rounded-full border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[13px] font-medium text-[var(--dim)] backdrop-blur-md disabled:opacity-50"
              >
                退出登录
              </button>
              <button
                type="button"
                aria-label="查看我的收藏"
                onClick={onShowSaved}
                className={`w-full rounded-full border px-3 py-2 text-[13px] font-medium backdrop-blur-md ${cover ? "border-white/30 bg-white/15 text-white" : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text)]"}`}
              >
                我的收藏
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-4">
          <div className="mb-3.5 flex gap-2" role="group" aria-label="登录或注册">
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={authMode === m}
                aria-label={m === "login" ? "切换到登录" : "切换到注册"}
                onClick={() => {
                  setAuthMode(m);
                  setAuthNote(null);
                }}
                className={`flex-1 border px-3 py-2 text-[13px] font-bold ${authMode === m ? "border-transparent bg-grad text-[var(--accent-ink)]" : "border-[var(--border)] text-[var(--dim)]"}`}
              >
                {m === "login" ? "登录" : "注册"}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (usernameInput.trim().length >= 2 && passwordInput.length >= 6) authMutation.mutate();
            }}
            className="grid gap-3"
          >
            <div>
              <label htmlFor="auth-username" className="text-xs font-medium text-[var(--dim)]">用户名</label>
              <input
                id="auth-username"
                aria-label="用户名"
                autoComplete="username"
                className={`${inputCls} mt-1`}
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                placeholder="至少 2 个字符"
              />
            </div>
            <div>
              <label htmlFor="auth-password" className="text-xs font-medium text-[var(--dim)]">密码</label>
              <input
                id="auth-password"
                aria-label="密码"
                type="password"
                autoComplete={authMode === "register" ? "new-password" : "current-password"}
                className={`${inputCls} mt-1`}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="至少 6 位"
              />
            </div>
            {authMode === "register" ? (
              <p className="text-xs leading-relaxed text-[var(--dim2)]">没有邮箱找回：密码忘了无法找回，请牢记。</p>
            ) : null}
            {authNote ? <p className="text-xs font-medium leading-[1.7] text-[var(--warn)]">{authNote}</p> : null}
            <button
              type="submit"
              aria-label={authMode === "register" ? "注册站内账号" : "登录站内账号"}
              disabled={authMutation.isPending || usernameInput.trim().length < 2 || passwordInput.length < 6}
              className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
            >
              {authMutation.isPending ? "处理中…" : authMode === "register" ? "注册并登录" : "登录"}
            </button>
          </form>
        </section>
      )}

      {/* account panel: opened by tapping the avatar; the only home for
          avatar upload/reset and password change */}
      {session && accountPanelOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label="账号操作">
          <button
            type="button"
            aria-label="关闭账号操作面板"
            className="absolute inset-0 bg-black/55"
            onClick={() => setAccountPanelOpen(false)}
          />
          <div className="v-scroll-only relative max-h-[86vh] w-full max-w-md rounded-t-[22px] border border-[var(--glass-edge)] shadow-[var(--shadow)]">
            <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-[var(--glass-edge-strong)]" aria-hidden="true" />
            <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3">
              <div className="flex items-center gap-3">
                <AvatarBadge username={session.username} avatar={avatar} size={44} />
                <p className="min-w-0 flex-1 truncate font-serif text-[16px] font-bold text-[var(--text)]">{session.username}</p>
                <button
                  type="button"
                  aria-label="关闭账号操作面板"
                  onClick={() => setAccountPanelOpen(false)}
                  className="grid h-9 w-9 flex-none place-items-center rounded-full border border-[var(--glass-edge)] bg-[var(--surface)] text-lg leading-none text-[var(--text)] shadow-[var(--glass-hi)] backdrop-blur-md"
                >
                  ×
                </button>
              </div>

              <p className="mt-5 text-xs font-semibold text-[var(--dim)]">更换头像</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-label="从相册上传头像照片"
                  disabled={setAvatarMutation.isPending || avatarBusy}
                  onClick={() => avatarFileRef.current?.click()}
                  className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
                >
                  {avatarBusy ? "处理中…" : "从相册上传照片"}
                </button>
                {avatar ? (
                  <button
                    type="button"
                    aria-label="恢复默认头像"
                    disabled={setAvatarMutation.isPending || avatarBusy}
                    onClick={() => setAvatarMutation.mutate({ mode: "clear" })}
                    className="rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] px-4 py-2.5 text-sm font-medium text-[var(--dim)] backdrop-blur-md disabled:opacity-50"
                  >
                    恢复默认头像
                  </button>
                ) : null}
                <input
                  ref={avatarFileRef}
                  type="file"
                  accept="image/*"
                  aria-label="选择头像图片文件"
                  className="hidden"
                  onChange={(e) => {
                    void handleAvatarFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
              {avatarNote ? <p className="mt-2 text-xs font-medium leading-[1.7] text-[var(--dim)]">{avatarNote}</p> : null}

              <div className="mt-6 border-t border-[var(--border)] pt-5">
                <p className="text-xs font-semibold text-[var(--dim)]">修改密码</p>
                <form
                  className="mt-3 grid gap-3"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    submitPasswordChange();
                  }}
                >
                  <div>
                    <label htmlFor="pw-current" className="text-xs font-medium text-[var(--dim)]">当前密码</label>
                    <input
                      id="pw-current"
                      aria-label="当前密码"
                      type="password"
                      autoComplete="current-password"
                      className={`${inputCls} mt-1`}
                      value={pwCurrent}
                      onChange={(e) => setPwCurrent(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="pw-new" className="text-xs font-medium text-[var(--dim)]">新密码</label>
                    <input
                      id="pw-new"
                      aria-label="新密码"
                      type="password"
                      autoComplete="new-password"
                      className={`${inputCls} mt-1`}
                      value={pwNew}
                      onChange={(e) => setPwNew(e.target.value)}
                      placeholder="至少 6 位"
                    />
                  </div>
                  <div>
                    <label htmlFor="pw-confirm" className="text-xs font-medium text-[var(--dim)]">再输入一次新密码</label>
                    <input
                      id="pw-confirm"
                      aria-label="再输入一次新密码"
                      type="password"
                      autoComplete="new-password"
                      className={`${inputCls} mt-1`}
                      value={pwConfirm}
                      onChange={(e) => setPwConfirm(e.target.value)}
                    />
                  </div>
                  {pwNote ? (
                    <p className={`text-xs font-medium leading-[1.7] ${pwDone ? "text-[var(--free-ink)]" : "text-[var(--warn)]"}`}>{pwNote}</p>
                  ) : null}
                  <button
                    type="submit"
                    aria-label="确认修改密码"
                    disabled={changePasswordMutation.isPending || !pwCurrent || !pwNew || !pwConfirm}
                    className="rounded-[14px] bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
                  >
                    {changePasswordMutation.isPending ? "处理中…" : "确认修改"}
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* platform bindings — compact small cards, one row of three */}
      <SectionHead
        no="01"
        title="平台账号"
        en="GAME ACCOUNTS"
        right={
          <button
            type="button"
            aria-label="同步所有已绑定平台的游戏库"
            disabled={syncAll.isPending}
            onClick={() => { setSyncAllNote(null); syncAll.mutate(); }}
            className="flex-none self-center rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] px-3 py-1.5 text-xs font-bold text-[var(--text)] backdrop-blur-md disabled:opacity-50"
          >
            {syncAll.isPending ? "同步中…" : "同步所有平台"}
          </button>
        }
      />
      {syncAllNote ? (
        <div className="mb-2 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--dim)]" title={syncAllNote}>{syncAllNote}</span>
          <button type="button" aria-label="关闭同步结果" onClick={() => setSyncAllNote(null)} className="flex-none px-1 text-[13px] leading-none text-[var(--dim2)]">×</button>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-2">
        {(data?.platforms ?? []).map((status) => {
          const group = groups.find((g) => g.platform === status.platform);
          const totalInLibrary = group?.entries.length ?? 0;
          const isOpen = openPanel === status.platform;
          const brand = PLATFORM_BRAND[status.platform];
          const skin = BRAND_SKIN[status.platform];
          return (
            <div
              key={status.platform}
              className={`relative isolate min-h-[100px] overflow-hidden rounded-[16px] border px-2.5 py-2.5 transition-[border-color] ${
                isOpen ? "border-white/70" : "border-white/15"
              }`}
              style={{
                backgroundImage: `radial-gradient(48% 88% at 14% 6%, ${skin.core}, transparent 74%), radial-gradient(78% 110% at 8% 0%, ${skin.bloom}, transparent 68%), radial-gradient(90% 120% at 96% 108%, ${skin.bloom2}, transparent 66%), linear-gradient(158deg, ${skin.tint[0]} 0%, ${skin.tint[1]} 52%, ${skin.tint[2]} 100%)`,
                boxShadow: `inset 0 1px 0 rgba(255,255,255,.16), inset 0 -16px 24px -20px rgba(0,0,0,.85), 0 10px 22px -14px ${skin.shadow}`,
              }}
            >
              {/* 品牌 logo 水印背景（压到很淡，只当纹理，不做主角） */}
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="pointer-events-none absolute -right-4 -top-3 h-[84px] w-[84px] -rotate-12"
                style={{ fill: "rgba(255,255,255,0.12)" }}
              >
                <path d={brand.path} />
              </svg>
              {/* 顶部品牌描边 */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-2 top-0 h-px"
                style={{ backgroundImage: `linear-gradient(90deg, transparent, ${skin.line}, transparent)` }}
              />
              {/* 细颗粒 */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-[0.14]"
                style={{
                  backgroundImage: "radial-gradient(rgba(255,255,255,.55) .5px, transparent .5px)",
                  backgroundSize: "4px 4px",
                  WebkitMaskImage: "radial-gradient(120% 100% at 50% 0%, #000, transparent 78%)",
                  maskImage: "radial-gradient(120% 100% at 50% 0%, #000, transparent 78%)",
                }}
              />
              {/* 顶部玻璃高光 */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{ backgroundImage: "linear-gradient(to bottom, rgba(255,255,255,.12), transparent 46%)" }}
              />
              <div className="relative z-[1] flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-[7px] w-[7px] flex-none rounded-full"
                  style={{
                    backgroundColor: status.bound ? "#57d99b" : "rgba(255,255,255,0.5)",
                    boxShadow: status.bound ? "0 0 7px #57d99b" : "none",
                  }}
                />
                <h3 className="truncate font-serif text-[15px] font-bold leading-tight text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.35)]">{PLATFORM_NAMES[status.platform]}</h3>
              </div>
              <p className="relative z-[1] mt-1 truncate text-[11px] leading-tight text-white/70">
                {status.bound ? `${status.displayName ?? "已绑定"} · ${totalInLibrary} 款` : "未绑定"}
              </p>
              <button
                type="button"
                aria-label={status.bound ? `管理 ${PLATFORM_NAMES[status.platform]} 绑定` : `登录绑定 ${PLATFORM_NAMES[status.platform]}`}
                aria-expanded={isOpen}
                onClick={() => gateOrToggle(status.platform)}
                className={`relative z-[1] mt-2 w-full px-1 py-1.5 text-[11px] font-bold ${
                  status.bound
                    ? "rounded-[10px] border border-white/30 bg-white/10 text-white backdrop-blur-md"
                    : "rounded-[10px] bg-white/95 text-[#111]"
                }`}
              >
                {status.bound ? "管理" : "登录绑定"}
              </button>
            </div>
          );
        })}
        {accountsQuery.isPending ? <p className="col-span-3 py-4 text-center text-sm text-[var(--dim)]">加载中…</p> : null}
      </div>
      {loginGateMsg ? <p className="mt-2.5 text-xs font-medium leading-[1.7] text-[var(--warn)]">{loginGateMsg}</p> : null}
      {openStatus && data ? (
        <section aria-label={`${PLATFORM_NAMES[openStatus.platform]} 绑定管理`} className="mt-2.5 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-4">
          <div className="flex items-center gap-2.5">
            <h3 className="min-w-0 flex-1 truncate font-serif text-[15px] font-bold text-[var(--text)]">
              {PLATFORM_NAMES[openStatus.platform]}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                {openStatus.bound ? `${openStatus.displayName ?? "已绑定"}${openStatus.platform === "steam" && openStatus.accountRef ? ` · ${openStatus.accountRef}` : ""}` : "未绑定"}
              </span>
            </h3>
            {openStatus.bound ? (
              <>
                <button
                  type="button"
                  aria-label={`同步 ${PLATFORM_NAMES[openStatus.platform]} 游戏库`}
                  disabled={syncPlatform.isPending}
                  onClick={() => syncPlatform.mutate(openStatus.platform)}
                  className="flex-none rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-3 py-1.5 text-xs font-bold text-[var(--text)] disabled:opacity-50"
                >
                  {syncPlatform.isPending && syncPlatform.variables === openStatus.platform ? "同步中…" : "同步"}
                </button>
                <button
                  type="button"
                  aria-label={`解绑 ${PLATFORM_NAMES[openStatus.platform]} 账号`}
                  disabled={unbind.isPending}
                  onClick={() => unbind.mutate(openStatus.platform)}
                  className="flex-none px-1.5 py-1.5 text-xs font-medium text-[var(--warn)] disabled:opacity-50"
                >
                  解绑
                </button>
              </>
            ) : null}
          </div>
          <div className="bind-clean mt-3 border-t border-[var(--border)] pt-3.5">
            <PlatformLoginPanel
              platform={openStatus.platform}
              status={openStatus}
              loginUrl={openStatus.platform === "epic" ? data.loginUrls.epic : openStatus.platform === "gog" ? data.loginUrls.gog : null}
              onDone={invalidateAccountData}
              onBound={() => setOpenPanel(null)}
              authToken={authToken}
            />
          </div>
        </section>
      ) : null}

      {/* prime one-click claim */}
      <SectionHead no="02" title="Prime 一键领取" en="PRIME CLAIM" />
      {(() => {
        const amzCovers = libGroupCovers(groups.find((g) => g.platform === "amazon")?.entries ?? [], 4);
        const amzSkin = LIBRARY_GROUP_BRAND.amazon!;
        return (
          <section
            className="relative isolate flex items-center gap-3 overflow-hidden rounded-[16px] border border-white/12 p-3.5"
            style={{
              backgroundImage: `radial-gradient(24% 120% at 4% 50%, ${amzSkin.core}, transparent 72%), radial-gradient(58% 150% at 0% 50%, ${amzSkin.bloom}, transparent 68%), radial-gradient(56% 118% at 100% -30%, ${amzSkin.bloom2}, transparent 62%), linear-gradient(112deg, ${amzSkin.tint[0]} 0%, ${amzSkin.tint[1]} 46%, ${amzSkin.tint[2]} 100%)`,
              boxShadow: `inset 0 1px 0 rgba(255,255,255,.16), 0 12px 26px -14px ${amzSkin.shadow}, 0 2px 6px rgba(6,10,22,.16)`,
            }}
          >
            {/* 和游戏库分组头同一套做法：Prime 库的封面铺右半侧，统一到品牌蓝里 */}
            {amzCovers.length > 0 ? (
              <>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-2 flex overflow-hidden"
                  style={{
                    filter: "saturate(1.12) brightness(.92) contrast(1.04) blur(2.5px)",
                    WebkitMaskImage: "linear-gradient(90deg, rgba(0,0,0,.25) 0%, rgba(0,0,0,.55) 22%, #000 48%)",
                    maskImage: "linear-gradient(90deg, rgba(0,0,0,.25) 0%, rgba(0,0,0,.55) 22%, #000 48%)",
                  }}
                >
                  {amzCovers.map((src, i) => (
                    <span
                      key={`${src}-${i}`}
                      className="flex-1"
                      style={{
                        backgroundImage: `url("${src}")`,
                        backgroundSize: "cover",
                        backgroundPosition: "center 18%",
                        boxShadow: i === 0 ? "none" : "inset 1px 0 0 rgba(0,0,0,.4)",
                      }}
                    />
                  ))}
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-[0.26]"
                  style={{ backgroundImage: `linear-gradient(112deg, ${amzSkin.tint[0]} 0%, ${amzSkin.tint[1]} 52%, ${amzSkin.tint[2]} 100%)` }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    backgroundImage:
                      "linear-gradient(90deg, rgba(0,0,0,.52) 0%, rgba(0,0,0,.28) 28%, rgba(0,0,0,.04) 56%, rgba(0,0,0,.20) 100%)",
                  }}
                />
              </>
            ) : null}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-0 h-px"
              style={{ backgroundImage: `linear-gradient(90deg, transparent, ${amzSkin.line}, transparent)` }}
            />
            <div className="relative min-w-0 flex-1">
              <p className="text-[13px] font-bold leading-tight text-white">一键领取 Prime 游戏</p>
              <p className="mt-0.5 text-xs leading-relaxed text-white/72">
                {primeQueueQuery.isPending ? "读取未领清单中…" : primeLeft > 0 ? `${primeLeft} 款未领，按截止日排队` : "当前没有未领的 Prime 游戏"}
              </p>
            </div>
            <button
              type="button"
              aria-label="打开 Prime 一键领取队列"
              onClick={onOpenPrimeClaim}
              className="cta-hard relative flex-none rounded-[14px] bg-white px-4 py-2.5 text-[13px] font-bold text-[#0b1220]"
            >
              一键领取
            </button>
          </section>
        );
      })()}

      {/* library */}
      <SectionHead no="03" title="游戏库" en="MY LIBRARY" />
      <div className="relative mb-2">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim2)]" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="h-[15px] w-[15px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
        </span>
        <input
          type="search"
          value={libQuery}
          onChange={(e) => setLibQuery(e.target.value)}
          placeholder="搜索游戏库：中英文名都可以，如 哈迪斯 / Hades"
          aria-label="搜索游戏库（支持中英文名）"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-10 w-full rounded-[14px] border border-[var(--border)] bg-[var(--surface2)] pl-9 pr-10 text-sm text-[var(--text)] outline-none backdrop-blur-md placeholder:text-[var(--dim2)] focus:border-[var(--accent)] [&::-webkit-search-cancel-button]:hidden"
        />
        {libQuery ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => setLibQuery("")}
            className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[11px] text-[var(--dim)]"
          >
            ✕
          </button>
        ) : null}
      </div>
      {libSearching && libMatchCount > 0 ? (
        <p className="mb-2.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-relaxed text-[var(--dim)]" aria-live="polite">
          <span>找到</span>
          <span className="font-mono text-[12px] font-bold text-[var(--accent)]">{libMatchCount}</span>
          <span>款 / 共 {libIosOnly ? libIosTotalCount : libTotalCount} 款</span>
          <span className="text-[var(--dim2)]">· 中英文名与别名自动匹配</span>
        </p>
      ) : null}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex h-8 items-center rounded-full bg-[var(--seg-track)] p-[3px] backdrop-blur-md" role="group" aria-label="游戏库展示方式">
          {(
            [
              { key: "list", label: "列表" },
              { key: "grid", label: "网格" },
              { key: "compact", label: "紧凑" },
            ] as { key: LibView; label: string }[]
          ).map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={libView === v.key}
              aria-label={`游戏库按${v.label}展示`}
              onClick={() => applyLibPrefs(v.key, libSort)}
              className={`flex h-full items-center rounded-full px-3 text-[11px] leading-none transition-colors ${libView === v.key ? "bg-grad font-bold text-[var(--accent-ink)]" : "font-medium text-[var(--dim)]"}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor="lib-sort">游戏库排序</label>
        <select
          id="lib-sort"
          aria-label="游戏库排序"
          value={libSort}
          onChange={(e) => applyLibPrefs(libView, e.target.value as LibSort)}
          className="h-8 rounded-full border border-[var(--border)] bg-[var(--surface2)] px-3 text-[11px] font-medium text-[var(--dim)] backdrop-blur-md"
        >
          <option value="default">默认排序</option>
          <option value="rating">按好评率</option>
          <option value="playtime">按游戏时长</option>
          <option value="name">按名称</option>
          <option value="recent">按最近入库</option>
        </select>
        <button
          type="button"
          aria-label="更新游戏时长"
          disabled={refreshPt.isPending}
          onClick={() => refreshPt.mutate()}
          className="inline-flex h-8 items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 text-[11px] font-bold leading-none text-[var(--accent)] backdrop-blur-md disabled:opacity-50"
        >
          {refreshPt.isPending ? "更新中…" : "↻ 更新时长"}
        </button>
        {groups.length > 0 ? (
          <button
            type="button"
            aria-pressed={libIosOnly}
            aria-label={libIosOnly ? "取消「已移植 iOS」筛选，回到分平台列表" : "只看已经移植到 iOS 的游戏"}
            onClick={() => setLibIosOnly((v) => !v)}
            className={`inline-flex h-8 items-center gap-1 rounded-full border px-3 text-[11px] leading-none backdrop-blur-md transition-colors ${
              libIosOnly
                ? "border-transparent bg-grad font-bold text-[var(--accent-ink)]"
                : "border-[var(--border)] bg-[var(--surface2)] font-medium text-[var(--dim)]"
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-[11px] w-[11px] flex-none" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />
              <path d="M10.6 18.8h2.8" />
            </svg>
            已移植 iOS
            {iosLibrary.length > 0 ? (
              <span className={`font-mono text-[9.5px] ${libIosOnly ? "text-[var(--accent-ink)]/70" : "text-[var(--dim2)]"}`}>
                {iosLibrary.length}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      {ptNotes ? (
        <div className="mb-3 grid gap-1">
          {ptNotes.map((n) => (
            <p key={n} className="text-xs leading-[1.7] text-[var(--dim)]">{n}</p>
          ))}
        </div>
      ) : null}
      <div ref={backToTop.anchorRef} className={libIosOnly ? "" : "grid gap-3"}>
        {libIosOnly ? (
          iosLibrary.length > 0 ? (
            <div>
              <p className="mb-2.5 flex items-baseline gap-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
                <span>所有平台里已经上架 App Store 的游戏，点开可看 App Store 链接</span>
                <span className="font-mono text-[10px] text-[var(--dim2)]">· {iosLibrary.length} 款</span>
              </p>
              {renderLibEntries(iosLibrary)}
            </div>
          ) : (
            <p className="rounded-[14px] border border-dashed border-[var(--border)] px-4 py-5 text-center text-xs text-[var(--dim2)]">
              {libSearching ? "已移植 iOS 的游戏里没有匹配项" : "游戏库里还没有识别到 iOS 移植版"}
            </p>
          )
        ) : libSearching && libMatchCount === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--border)] px-4 py-7 text-center">
            <p className="text-sm font-bold text-[var(--text)]">没有找到「{libQuery.trim()}」</p>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              支持中文名、英文名与常见别名自动匹配，试试只输入几个字（例如「哈迪斯」或「Hades」）。
            </p>
            <button
              type="button"
              onClick={() => setLibQuery("")}
              className="mt-3 rounded-full border border-[var(--border)] bg-[var(--surface2)] px-4 py-1.5 text-xs font-medium text-[var(--dim)]"
            >
              清空搜索
            </button>
          </div>
        ) : (
          libVisibleGroups.map((group) => {
          const sorted = sortLibEntries(group.entries, libSort);
          const ptStatus = playtimeStatus.find((s) => s.platform === group.platform);
          const folded = libSearching ? false : libFolded.includes(group.platform);
          const groupName = LIBRARY_GROUP_NAMES[group.platform] ?? group.platform;
          return (
            <section key={group.platform} aria-label={`${groupName} 游戏库`}>
              {(() => {
                const brand = LIBRARY_GROUP_BRAND[group.platform] ?? LIBRARY_GROUP_BRAND.epic!;
                const covers = libGroupCovers(group.entries);
                return (
                  <button
                    type="button"
                    aria-expanded={!folded}
                    aria-label={libSearching ? `${groupName}游戏库（搜索时已自动展开）` : `${folded ? "展开" : "收起"}${groupName}游戏库`}
                    onClick={() => {
                      // 搜索时分组强制展开：这里不再折叠，免得命中结果被藏起来。
                      if (!libSearching) toggleLibFold(group.platform);
                    }}
                    className={`relative isolate flex min-h-[62px] w-full items-center gap-3 overflow-hidden rounded-[18px] border border-white/10 px-3 py-3 text-left transition-transform duration-200 active:scale-[0.985] ${folded ? "" : "mb-2.5"}`}
                    style={{
                      backgroundImage: `radial-gradient(26% 92% at 5% 50%, ${brand.core}, transparent 72%), radial-gradient(52% 150% at 2% 52%, ${brand.bloom}, transparent 68%), radial-gradient(56% 118% at 100% -30%, ${brand.bloom2}, transparent 62%), linear-gradient(112deg, ${brand.tint[0]} 0%, ${brand.tint[1]} 44%, ${brand.tint[2]} 100%)`,
                      boxShadow: `inset 0 1px 0 rgba(255,255,255,.18), inset 0 -18px 26px -20px rgba(0,0,0,.9), 0 14px 30px -16px ${brand.shadow}, 0 2px 6px rgba(6,10,22,.18)`,
                    }}
                  >
                    {/* 封面墙：本平台的真实游戏封面铺在右半侧，左侧渐隐给文字让位。
                        直接用列表里已经加载过的 imageUrl，命中缓存、不额外发请求。 */}
                    {covers.length > 0 ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-2 flex overflow-hidden"
                        style={{
                          filter: "saturate(1.1) brightness(.78) contrast(1.04) blur(3px)",
                          // 左三分之一留纯品牌色给标题，图片从 1/3 处渐入，构图才像"色块 + 照片"而不是糊一条
                          WebkitMaskImage: "linear-gradient(90deg, rgba(0,0,0,.3) 0%, rgba(0,0,0,.6) 18%, #000 44%)",
                          maskImage: "linear-gradient(90deg, rgba(0,0,0,.3) 0%, rgba(0,0,0,.6) 18%, #000 44%)",
                        }}
                      >
                        {covers.map((src, i) => (
                          <span
                            key={`${src}-${i}`}
                            className="flex-1"
                            style={{
                              backgroundImage: `url("${src}")`,
                              backgroundSize: "cover",
                              // 往上取景：Steam 竖版封面的 logo 多在中下部，抬高取景区能避开一半
                              backgroundPosition: "center 18%",
                              boxShadow: i === 0 ? "none" : "inset 1px 0 0 rgba(0,0,0,.45)",
                            }}
                          />
                        ))}
                      </span>
                    ) : null}
                    {/* 品牌染色：让风格迥异的封面（红/蓝/绿）统一到平台色里 */}
                    {covers.length > 0 ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 opacity-[0.32]"
                        style={{
                          backgroundImage: `linear-gradient(112deg, ${brand.tint[0]} 0%, ${brand.tint[1]} 52%, ${brand.tint[2]} 100%)`,
                        }}
                      />
                    ) : null}
                    {/* 左侧压暗：文字区必须干净，图片只做背景 */}
                    {covers.length > 0 ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0"
                        style={{
                          backgroundImage:
                            "linear-gradient(90deg, rgba(0,0,0,.52) 0%, rgba(0,0,0,.30) 26%, rgba(0,0,0,.06) 52%, rgba(0,0,0,.02) 80%, rgba(0,0,0,.22) 100%)",
                        }}
                      />
                    ) : null}
                    {/* 底部压暗，把亮光收在左上，卡片才有体积而不是一块色板 */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[46%]"
                      style={{ backgroundImage: "linear-gradient(to top, rgba(0,0,0,.30), transparent)" }}
                    />
                    {/* 顶部 1px 品牌描边：像玻璃被打亮的那一条棱 */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-4 top-0 h-px"
                      style={{ backgroundImage: `linear-gradient(90deg, transparent, ${brand.line}, transparent)` }}
                    />
                    {/* 细颗粒，去掉纯色渐变的塑料感（只在右上渐隐，避免糊字） */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 opacity-[0.16]"
                      style={{
                        backgroundImage: "radial-gradient(rgba(255,255,255,.55) .55px, transparent .55px)",
                        backgroundSize: "5px 5px",
                        WebkitMaskImage: "radial-gradient(122% 112% at 90% -10%, #000, transparent 72%)",
                        maskImage: "radial-gradient(122% 112% at 90% -10%, #000, transparent 72%)",
                      }}
                    />
                    {/* 斜向掠光：一层极淡的镜面高光扫过，比纯渐变更像实体材质 */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{ backgroundImage: "linear-gradient(102deg, transparent 40%, rgba(255,255,255,.055) 50%, transparent 60%)" }}
                    />
                    {/* 顶部高光 */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{ backgroundImage: "linear-gradient(to bottom, rgba(255,255,255,.12), transparent 38%)" }}
                    />
                    <span
                      className="relative flex h-9 w-9 flex-none items-center justify-center rounded-[11px] border border-white/22 backdrop-blur-sm"
                      style={{
                        backgroundImage: "linear-gradient(160deg, rgba(255,255,255,.22), rgba(255,255,255,.06))",
                        boxShadow: `inset 0 1px 0 rgba(255,255,255,.32), 0 0 22px -5px ${brand.halo}`,
                      }}
                      aria-hidden="true"
                    >
                      {brand.path ? (
                        <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" style={{ fill: "rgba(255,255,255,.92)" }}>
                          <path d={brand.path} />
                        </svg>
                      ) : (
                        <span className="font-serif text-[15px] font-black text-white/90">{brand.mark}</span>
                      )}
                    </span>
                    <span className="relative min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-serif text-[15px] font-bold leading-tight text-white">{groupName}</span>
                        {/* Count lives beside the name: on a narrow phone the
                            right edge is needed for the chevron alone. */}
                        <span className="flex-none rounded-full border border-white/15 bg-white/[0.14] px-1.5 py-[2px] font-mono text-[9px] leading-none text-white/90">
                          {libSearching ? `${group.entries.length}/${group.total}` : group.entries.length} 款
                        </span>
                      </span>
                      <span className="mt-[3px] block font-mono text-[8.5px] font-semibold uppercase tracking-[0.16em] text-white/55">{brand.en}</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className="relative flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full border border-white/15 bg-white/[0.09]"
                      style={{ boxShadow: "inset 0 1px 0 rgba(255,255,255,.20)" }}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className={`h-[13px] w-[13px] text-white/80 drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)] transition-transform duration-200 ${folded ? "-rotate-90" : ""}`}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </span>
                  </button>
                );
              })()}
              {folded ? null : (
                <>
              {ptStatus?.state === "unsupported" && group.entries.length > 0 ? (
                <p className="mb-2 text-[11px] leading-relaxed text-[var(--dim2)]">该平台暂不支持时长同步{ptStatus.note ? `（${ptStatus.note.replace(/^该平台暂不支持时长同步（|）$/g, "")}）` : ""}</p>
              ) : null}
              {sorted.length > 0 ? (
                renderLibEntries(sorted.map((entry) => ({ entry, platform: group.platform })))
              ) : (
                <p className="rounded-[14px] border border-dashed border-[var(--border)] px-4 py-5 text-center text-xs text-[var(--dim2)]">
                  绑定账号并同步后，这里会出现你的游戏
                </p>
              )}
                </>
              )}
            </section>
          );
          })
        )}
        {libraryQuery.isPending ? <p className="py-6 text-center text-sm text-[var(--dim)]">加载中…</p> : null}
      </div>
      <LibraryBackToTop shown={backToTop.shown} onJump={() => scrollPageTo(backToTop.anchorRef.current)} />
      {coverEditorOpen ? (
        <ProfileCoverEditor initial={cover} onCancel={() => setCoverEditorOpen(false)} onSave={applyCover} />
      ) : null}
      {libGame ? (
        <LibraryGameDetail
          entry={libGame.entry}
          groupPlatform={libGame.group}
          authToken={authToken}
          playtimeNote={playtimeStatus.find((s) => s.platform === libGame.group && s.state === "unsupported")?.note ?? null}
          onClose={() => setLibGame(null)}
          onRemoveClaimed={(dealId) => unclaim.mutate(dealId)}
        />
      ) : null}
      <p className="mt-8 pb-3 text-center font-mono text-[10px] tracking-[0.12em] text-[var(--dim2)]">
        FGame v{__FGAME_VERSION__}{__FGAME_BUILD__ ? ` (${__FGAME_BUILD__})` : ""}
      </p>
    </div>
  );
}

// ---------- prime one-click claim flow ----------

type PrimeQueueItem = ApiResponse<typeof api, "listPrimeClaimQueue">["items"][number];

/**
 * One-click Prime claim, as a guided queue. Amazon passwords are typed ONLY
 * on Amazon's own pages — this flow never shows an Amazon credential field.
 * Channel reality (server-tested): Epic games have NO code — with the Epic
 * account linked on Amazon's side, claiming there grants straight into the
 * Epic library, so the queue's 「检测入库」 syncs the bound Epic library and
 * auto-records the claim only when the game verifiably arrived. GOG games
 * come as a code: the user pastes it here and redeemPrimeGogCode calls GOG's
 * official bonus-code API with the bound GOG token, verifying arrival in the
 * synced GOG library before marking anything claimed.
 */
function PrimeClaimFlow({
  session,
  now,
  onClose,
  onGoLogin,
  onShowLibrary,
  onGoBind,
}: {
  session: Session | null;
  now: number;
  onClose: () => void;
  onGoLogin: () => void;
  onShowLibrary: () => void;
  onGoBind: () => void;
}) {
  const queryClient = useQueryClient();
  const authToken = session?.token;
  const queueQuery = useQuery({
    queryKey: ["primeQueue", session?.username ?? ""],
    queryFn: () => api.listPrimeClaimQueue({ authToken }),
    enabled: !!session,
  });
  const [phase, setPhase] = useState<"amazon" | "queue" | "done">("amazon");
  const [snapshot, setSnapshot] = useState<PrimeQueueItem[] | null>(null);
  const [index, setIndex] = useState(0);
  const [claimedCount, setClaimedCount] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [gogCode, setGogCode] = useState("");
  const [redeemResult, setRedeemResult] = useState<{ state: string; fallbackUrl: string | null } | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (snapshot == null && queueQuery.data) {
      setSnapshot(queueQuery.data.items);
    }
  }, [queueQuery.data, snapshot]);

  // Per-item scratch state (GOG code draft, redeem outcome) resets per game.
  useEffect(() => {
    setGogCode("");
    setRedeemResult(null);
  }, [index]);

  const openExternal = (url: string) => {
    try {
      const w = window.open(url, "_blank");
      if (w) popupRef.current = w;
    } catch {
      // popup blocked — the anchor fallback in the panel still works
    }
  };

  const claimMutation = useMutation({
    mutationFn: (item: PrimeQueueItem) => api.claimPrimeGame({ dealId: item.dealId, authToken }),
    onSuccess: (r, item) => {
      setClaimedCount((c) => c + 1);
      setFeedback(r.ok ? `《${item.title}》已按 ${item.channelLabel} 渠道记入游戏库` : r.note);
      setIndex((i) => i + 1);
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
    },
    onError: (e) => setFeedback(`标记失败：${e instanceof Error ? e.message : String(e)}`),
  });

  const autoCheck = useMutation({
    mutationFn: (item: PrimeQueueItem) => api.attemptPrimeAutoClaim({ dealId: item.dealId, authToken }),
    onSuccess: (r) => {
      setFeedback(r.note);
      if (r.ok) {
        setClaimedCount((c) => c + 1);
        setIndex((i) => i + 1);
        queryClient.invalidateQueries({ queryKey: ["deals"] });
        queryClient.invalidateQueries({ queryKey: ["library"] });
        queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
      }
    },
    onError: (e) => setFeedback(`检测失败：${e instanceof Error ? e.message : String(e)}`),
  });

  const redeemMutation = useMutation({
    mutationFn: (item: PrimeQueueItem) => api.redeemPrimeGogCode({ dealId: item.dealId, code: gogCode.trim(), authToken }),
    onSuccess: (r) => {
      setFeedback(r.note);
      setRedeemResult({ state: r.state, fallbackUrl: r.fallbackUrl });
      if (r.ok) {
        setClaimedCount((c) => c + 1);
        setIndex((i) => i + 1);
        queryClient.invalidateQueries({ queryKey: ["deals"] });
        queryClient.invalidateQueries({ queryKey: ["library"] });
        queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
      }
    },
    onError: (e) => setFeedback(`自动兑换失败：${e instanceof Error ? e.message : String(e)}`),
  });

  const items = snapshot ?? [];
  const total = items.length;
  const current = index < total ? items[index] : null;
  const finished = phase === "done" || (snapshot != null && index >= total && phase === "queue");
  const currentCd = current ? countdown(current.endAt, now) : null;
  const epicBound = queueQuery.data?.epicBound ?? false;
  const gogBound = queueQuery.data?.gogBound ?? false;
  const hasEpicItems = items.some((i) => i.channel === "epic");
  const hasGogItems = items.some((i) => i.channel === "gog");

  return (
    <div className="v-scroll-only fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="一键领取 Prime 游戏">
      <div className="mx-auto w-full max-w-3xl px-[22px] pb-[92px]">
        <div className="flex items-center gap-3 pb-2 pt-5">
          <button
            type="button"
            aria-label="关闭一键领取"
            onClick={onClose}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-base text-[var(--text)]"
          >
            ←
          </button>
          <h2 className="font-serif text-xl font-black text-[var(--text)]">一键领取 Prime 游戏</h2>
          <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.18em] text-[var(--dim2)]">PRIME CLAIM</span>
        </div>

        {!session ? (
          <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-5 text-center">
            <p className="font-serif text-[16px] font-bold text-[var(--text)]">先登录站内账号</p>
            <p className="mx-auto mt-2 max-w-[42ch] text-[13px] leading-[1.8] text-[var(--dim)]">领取记录和入库渠道会记在你的账号名下，退出再登录也不会丢。</p>
            <button type="button" aria-label="去登录站内账号" onClick={onGoLogin} className="cta-hard mt-4 bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
              去登录
            </button>
          </section>
        ) : phase === "amazon" && !finished ? (
          <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-5">
            <p className="font-serif text-[16px] font-bold text-[var(--text)]">第一步：在亚马逊官网登录 Prime 账号</p>
            <p className="mt-2 text-[13px] leading-[1.8] text-[var(--dim)]">
              点下面按钮打开亚马逊官方页，在官网里输你的 Prime 账号密码登录——密码只输在亚马逊官网，这里不会出现亚马逊密码输入框。登录好后回来点「开始领取」，队列会按截止日逐款打开官方领取页。
            </p>
            <div className="mt-4 grid gap-2.5">
              <button type="button" aria-label="打开亚马逊官方登录页" onClick={() => openExternal(AMAZON_HOME_URL)} className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-3 text-sm font-bold text-[var(--text)]">
                打开亚马逊官方页登录 →
              </button>
              <button
                type="button"
                aria-label="已在亚马逊登录，开始领取"
                disabled={queueQuery.isPending || snapshot == null}
                onClick={() => setPhase(total > 0 ? "queue" : "done")}
                className="cta-hard bg-grad px-4 py-3 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
              >
                {queueQuery.isPending || snapshot == null ? "读取未领清单中…" : total > 0 ? `已登录，开始领取（${total} 款未领）` : "已登录，查看结果"}
              </button>
            </div>
            <p className="mt-3.5 text-xs leading-[1.7] text-[var(--dim2)]">
              渠道说明：Epic 渠道没有兑换码——先在亚马逊领取页关联 Epic 账号，点领取后游戏自动发放进 Epic 库，回队列点「检测入库」即可核对到账、自动记入游戏库；GOG 渠道会给兑换码，把码粘贴进队列条目点「自动兑换」，就用你绑定的 GOG 授权直接兑换入库（接口拒绝时会原样显示 GOG 的错误）。
            </p>
          </section>
        ) : finished ? (
          <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-5 text-center">
            <p className="font-serif text-[16px] font-bold text-[var(--text)]">{claimedCount > 0 ? `本轮已领 ${claimedCount} 款` : "没有待领的了"}</p>
            <p className="mx-auto mt-2 max-w-[46ch] text-[13px] leading-[1.8] text-[var(--dim)]">
              {claimedCount > 0 ? "领到的游戏已按入库渠道（Epic / GOG / Amazon Games App / Legacy Games）记入「我的」游戏库，并标记为已领。" : "清单里的 Prime 游戏都已领过，或目前没有在领取期内的新游戏。"}
            </p>
            {feedback ? <p className="mx-auto mt-2 max-w-[46ch] text-xs leading-[1.7] text-[var(--dim)]">{feedback}</p> : null}
            <div className="mt-4 flex justify-center gap-2.5">
              <button type="button" aria-label="查看我的游戏库" onClick={onShowLibrary} className="cta-hard bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
                看游戏库
              </button>
              <button type="button" aria-label="关闭一键领取" onClick={onClose} className="border border-[var(--border)] px-5 py-2.5 text-sm font-medium text-[var(--dim)]">
                关闭
              </button>
            </div>
          </section>
        ) : current ? (
          <section className="mt-4">
            {hasEpicItems || hasGogItems ? (
              <div className="mb-3 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-3.5">
                <p className="font-serif text-[13px] font-bold text-[var(--text)]">关联检查 · 先看这里</p>
                {hasEpicItems ? (
                  <p className="mt-1.5 text-xs leading-[1.7] text-[var(--dim)]">
                    Epic 渠道：先在亚马逊领取页关联 Epic 账号，领取后自动进 Epic 库，没有兑换码。
                    {epicBound ? "空间里已绑定 Epic，可用每款的「检测入库」核对到账。" : "空间里还没绑定 Epic——「检测入库」需要先绑定，去「我的 → 平台账号」绑定。"}
                  </p>
                ) : null}
                {hasGogItems ? (
                  <p className="mt-1.5 text-xs leading-[1.7] text-[var(--dim)]">
                    GOG 渠道：在亚马逊领取页拿到兑换码，粘贴进条目点「自动兑换」即入库。
                    {gogBound ? "空间里已绑定 GOG，可直接自动兑换。" : "空间里还没绑定 GOG，未绑定时点「自动兑换」会先引导去绑定。"}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="flex items-baseline justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--dim2)]">
              <span>领取进度 / PROGRESS</span>
              <span className="text-[var(--accent)]">{Math.min(index + 1, total)} / {total}</span>
            </div>
            <div className="mt-2 h-[3px] bg-[var(--border)]">
              <div className="h-full bg-grad transition-all duration-500" style={{ width: `${total > 0 ? (index / total) * 100 : 0}%` }} />
            </div>
            <div className="mt-4 overflow-hidden rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md">
              {current.imageUrl ? (
                <SafeImg src={current.imageUrl} alt="" label={current.title} phFontSize={44} className="h-[168px] w-full bg-[var(--surface2)] object-cover" loading="lazy" decoding="async" />
              ) : null}
              <div className="p-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-1 font-mono text-[9.5px] font-semibold text-[var(--accent-strong)]">入库渠道 · {current.channelLabel}</span>
                  {currentCd ? <span className="border border-[var(--border)] px-1.5 py-1 font-mono text-[9.5px] text-[var(--dim)]">{currentCd.text}截止</span> : null}
                </div>
                <h3 className="mt-2.5 font-serif text-lg font-bold leading-snug text-[var(--text)]">{current.titleZh?.trim() || current.title}</h3>
                {current.channel === "epic" ? (
                  <p className="mt-2 text-xs leading-[1.7] text-[var(--dim)]">先在亚马逊领取页关联 Epic 账号，领取后自动进 Epic 库（没有兑换码）。在亚马逊点完领取，回来点下方「检测入库」：同步你绑定的 Epic 库查到这款，就自动记入游戏库。</p>
                ) : null}
                {current.channel === "gog" ? (
                  <p className="mt-2 text-xs leading-[1.7] text-[var(--dim)]">GOG 渠道领的是兑换码：在亚马逊领取页复制兑换码，粘贴到下面点「自动兑换」，用你绑定的 GOG 授权直接兑换进你的 GOG 账号，到账验证后自动记入游戏库。</p>
                ) : null}
                <div className="mt-3.5 grid gap-2.5">
                  {current.claimUrl ? (
                    <a
                      href={current.claimUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`打开《${current.title}》的官方领取页`}
                      className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-4 py-3 text-center text-sm font-bold text-[var(--text)]"
                    >
                      打开官方领取页 →
                    </a>
                  ) : null}
                  <button
                    type="button"
                    aria-label={current.inLibrary ? `《${current.title}》已在库中，下一款` : `《${current.title}》已领，下一款`}
                    disabled={claimMutation.isPending}
                    onClick={() => claimMutation.mutate(current)}
                    className={
                      current.inLibrary
                        ? "cta-inlib px-4 py-3 text-sm font-bold disabled:opacity-50"
                        : "cta-hard bg-grad px-4 py-3 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
                    }
                  >
                    {claimMutation.isPending
                      ? "记录中…"
                      : current.inLibrary
                        ? index + 1 >= total
                          ? "已在库中，完成"
                          : "已在库中，下一款"
                        : index + 1 >= total
                          ? "已领，完成"
                          : "已领，下一款"}
                  </button>
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      aria-label={`跳过《${current.title}》`}
                      disabled={claimMutation.isPending}
                      onClick={() => {
                        setFeedback(null);
                        setIndex((i) => i + 1);
                      }}
                      className="flex-1 border border-[var(--border)] px-3 py-2.5 text-[13px] font-medium text-[var(--dim)] disabled:opacity-50"
                    >
                      跳过这款
                    </button>
                    {current.channel === "epic" ? (
                      <button
                        type="button"
                        aria-label={`检测《${current.title}》是否已进 Epic 库`}
                        disabled={autoCheck.isPending}
                        onClick={() => autoCheck.mutate(current)}
                        className="flex-1 border border-[var(--border)] px-3 py-2.5 text-[13px] font-medium text-[var(--dim)] disabled:opacity-50"
                      >
                        {autoCheck.isPending ? "检测中…" : "检测入库"}
                      </button>
                    ) : null}
                  </div>
                  {current.channel === "gog" ? (
                    <div className="grid gap-2 border border-dashed border-[var(--border)] p-3">
                      <label htmlFor="prime-gog-code" className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-[var(--dim2)]">
                        GOG 兑换码 / REDEEM CODE
                      </label>
                      <input
                        id="prime-gog-code"
                        value={gogCode}
                        onChange={(e) => setGogCode(e.target.value)}
                        placeholder="粘贴亚马逊领取页给的兑换码"
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        className="w-full border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 font-mono text-sm tracking-wider text-[var(--text)] outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-[var(--dim2)]"
                      />
                      <button
                        type="button"
                        aria-label={`把兑换码自动兑换进 GOG 账号（《${current.title}》）`}
                        disabled={!gogCode.trim() || redeemMutation.isPending}
                        onClick={() => redeemMutation.mutate(current)}
                        className="cta-hard bg-grad px-4 py-2.5 text-sm font-bold text-[var(--accent-ink)] disabled:opacity-50"
                      >
                        {redeemMutation.isPending ? "兑换中…" : "自动兑换"}
                      </button>
                      {redeemResult?.state === "not-bound" ? (
                        <button type="button" aria-label="去我的页面绑定 GOG 账号" onClick={onGoBind} className="rounded-[14px] border border-[var(--glass-edge-strong)] bg-[var(--surface2)] backdrop-blur-md px-3 py-2 text-[13px] font-bold text-[var(--text)]">
                          去绑定 GOG →
                        </button>
                      ) : null}
                      {redeemResult && !redeemMutation.isPending ? (
                        redeemResult.fallbackUrl ? (
                          <a href={redeemResult.fallbackUrl} target="_blank" rel="noreferrer" aria-label="打开预填了这个兑换码的 GOG 官方兑换页" className="text-center text-xs font-medium leading-relaxed text-[var(--dim)] underline underline-offset-4">
                            自动兑换没成？打开 GOG 官方兑换页（已预填这个码）手动完成 →
                          </a>
                        ) : null
                      ) : (
                        <a href={GOG_REDEEM_URL} target="_blank" rel="noreferrer" aria-label="打开 GOG 官方兑换页" className="text-center text-xs font-medium leading-relaxed text-[var(--dim)] underline underline-offset-4">
                          或去 GOG 官方兑换页手动兑换 →
                        </a>
                      )}
                    </div>
                  ) : null}
                </div>
                {feedback ? <p className="mt-3 text-xs leading-[1.7] text-[var(--dim)]">{feedback}</p> : null}
              </div>
            </div>
            <p className="mt-3 text-center text-xs leading-relaxed text-[var(--dim2)]">
              {current.inLibrary
                ? "这款已经在你的游戏库里了，点上面记一下就会跳到下一款。"
                : current.channel === "epic"
                  ? "在亚马逊页点 Claim 后，回来点「检测入库」核对到账。"
                  : current.channel === "gog"
                    ? "在亚马逊页拿到兑换码后，粘贴到上面点「自动兑换」。"
                    : "在亚马逊页点 Claim 完成领取后，回到这里点「已领，下一款」。"}
            </p>
          </section>
        ) : null}
      </div>
    </div>
  );
}


// ---------- bottom tab bar ----------

const TAB_DEFS: { key: MainTab; label: string; icon: ReactNode }[] = [
  {
    key: "today",
    label: "今日",
    icon: (
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="1.5" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
    ),
  },
  {
    key: "apps",
    label: "APP",
    icon: (
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><circle cx="12" cy="9.8" r="2.6" /><path d="M10.5 18.5h3" /></svg>
    ),
  },
  {
    key: "games",
    label: "游戏",
    icon: (
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.6 8h10.8a4.4 4.4 0 0 1 4.3 5.3l-.8 3.8A2.2 2.2 0 0 1 16.7 19c-.9 0-1.7-.6-2-1.4L13.7 15h-3.4l-1 2.6c-.3.8-1.1 1.4-2 1.4a2.2 2.2 0 0 1-4.2-1.9l-.8-3.8A4.4 4.4 0 0 1 6.6 8z" /><path d="M8.2 11.6v2.8M6.8 13h2.8" /><circle cx="16" cy="12.4" r=".9" fill="currentColor" stroke="none" /><circle cx="18" cy="14.6" r=".9" fill="currentColor" stroke="none" /></svg>
    ),
  },
  {
    key: "cloud",
    label: "云服务",
    icon: (
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.8 18.5h10.6a3.8 3.8 0 0 0 .4-7.6A6 6 0 0 0 6.3 10a4.3 4.3 0 0 0 .5 8.5z" /><path d="M12 9.4v5.8M9.8 13.1 12 15.3l2.2-2.2" /></svg>
    ),
  },
  {
    key: "mine",
    label: "我的",
    icon: (
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4.5 21a7.5 7.5 0 0 1 15 0" /></svg>
    ),
  },
];

// ---------- batch claim queue (games page 一键入库) ----------
// The selected free games must REALLY land in the user's bound platform
// accounts — the space cannot claim on the user's behalf (Epic's store
// purchase endpoint sits behind a browser session + Cloudflare check; the
// bound tokens only read libraries). So 一键入库 is a guided queue, the
// same shape as the Prime queue: for each game in selection order, open
// its official claim page (the deal's own official link; a labelled store
// search only when the deal carries no link), the user claims there while
// signed into the platform, taps 「已领，下一款」, and at the end
// verifyBatchClaim re-syncs the bound libraries and reconciles every
// game against the real synced rows. Nothing here writes claimed marks:
// a game shows in the library only when a real sync finds it there.

type ClaimTarget = { key: "epic" | "steam" | "gog" | null; label: string };

function claimTargetOf(deal: Deal): ClaimTarget {
  if (deal.gamePlatform === "prime") {
    switch (deal.primeChannel) {
      case "epic":
        return { key: "epic", label: "Epic" };
      case "gog":
        return { key: "gog", label: "GOG" };
      case "amazon":
        return { key: null, label: "Amazon Games App" };
      case "legacy":
        return { key: null, label: "Legacy Games" };
      default:
        return { key: null, label: "Prime 领取页" };
    }
  }
  if (deal.gamePlatform === "epic") return { key: "epic", label: "Epic" };
  if (deal.gamePlatform === "steam") return { key: "steam", label: "Steam" };
  if (deal.gamePlatform === "gog") return { key: "gog", label: "GOG" };
  return { key: null, label: "来源平台" };
}

function claimLinkOf(deal: Deal): { url: string; label: string; signInUrl?: string } | null {
  if (deal.claimUrl) {
    // claimUrl 本身就是 Epic 官方 0 元结算页（小黑盒「一键领取」用的
    // 链接）。结算页要求同一个浏览器里已登录 Epic，但登录是独立的
    // 第 1 步：signInUrl 打开不带 redirectUrl 的登录页，登录态留在
    // 浏览器，用户回来点主按钮即可直接结算。绝不要把结算页塞进
    // /id/login?redirectUrl= —— 移动端登录后不会回跳，会落到 PC
    // 商店首页的游戏列表（「点进去还是 PC 端游戏」）。
    // GamerPower 手游重复条目由同步镜像了官方 offers，靠「链接本身
    // + 全移动 offers」识别，而不是靠分类。
    const purchaseMain = deal.combinedPurchaseUrl != null && deal.claimUrl === deal.combinedPurchaseUrl;
    const mobileOffers = deal.epicOffers.length > 0 && deal.epicOffers.every((o) => o.platform === "android" || o.platform === "ios");
    if (purchaseMain && (deal.gamePlatform === "epic" || mobileOffers)) {
      const twoEnds = (deal.epicMobile || mobileOffers) && deal.epicOffers.length > 1;
      return {
        url: deal.claimUrl,
        signInUrl: epicSignInUrl(),
        label: twoEnds ? "打开 Epic 结算页（一次领两端）" : "打开 Epic 0 元结算页领取",
      };
    }
    return { url: deal.claimUrl, label: "打开官方领取页" };
  }
  const t = claimTargetOf(deal);
  const name = deal.title.replace(/[《》]/g, "").trim();
  if (t.key === "epic") return { url: `https://store.epicgames.com/browse?q=${encodeURIComponent(name)}`, label: "在 Epic 商店搜索此游戏" };
  if (t.key === "steam") return { url: `https://store.steampowered.com/search/?term=${encodeURIComponent(name)}`, label: "在 Steam 商店搜索此游戏" };
  if (t.key === "gog") return { url: `https://www.gog.com/games?query=${encodeURIComponent(name)}`, label: "在 GOG 商店搜索此游戏" };
  return null;
}

function BatchClaimFlow({
  session,
  items,
  onClose,
  onGoLogin,
  onGoBind,
  onShowLibrary,
}: {
  session: Session | null;
  items: Deal[];
  onClose: () => void;
  onGoLogin: () => void;
  onGoBind: () => void;
  onShowLibrary: () => void;
}) {
  const queryClient = useQueryClient();
  const authToken = session?.token;
  const accountsQuery = useQuery({
    queryKey: ["accounts", session?.username ?? ""],
    queryFn: () => api.getAccounts({ authToken }),
    enabled: !!session,
  });
  const [index, setIndex] = useState(0);
  const [guided, setGuided] = useState<number[]>([]);
  const [phase, setPhase] = useState<"queue" | "verifying" | "results">("queue");
  const [verifyData, setVerifyData] = useState<BatchVerifyData | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const verifyMutation = useMutation({
    mutationFn: (guidedIds: number[]) =>
      api.verifyBatchClaim({
        authToken,
        items: items.map((d) => ({ dealId: d.id, guided: guidedIds.includes(d.id) })),
      }),
    onSuccess: (r) => {
      setVerifyData(r);
      setPhase("results");
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["deals"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (e) => {
      setFeedback(`验库失败：${e instanceof Error ? e.message : String(e)} — 可以再点一次「结束并验库」重试`);
      setPhase("queue");
    },
  });

  const total = items.length;
  const current = index < total ? items[index] : null;
  const boundOf = (key: "epic" | "steam" | "gog") => accountsQuery.data?.platforms.find((p) => p.platform === key);
  const advance = (wasGuided: boolean) => {
    const nextGuided = wasGuided && current ? [...guided, current.id] : guided;
    if (wasGuided) setGuided(nextGuided);
    setFeedback(null);
    if (index + 1 >= total) {
      setPhase("verifying");
      verifyMutation.mutate(nextGuided);
    } else {
      setIndex(index + 1);
    }
  };
  const finishNow = () => {
    setPhase("verifying");
    verifyMutation.mutate(guided);
  };

  const target = current ? claimTargetOf(current) : null;
  const link = current ? claimLinkOf(current) : null;
  // Mobile-ness follows the offers too (same rule as the detail page):
  // a mirrored GamerPower mobile duplicate is not epicMobile-flagged but
  // its claim link is the same combined mobile purchase link, so it gets
  // the same explainer + app-download hop note.
  const currentMobile =
    current != null &&
    (current.epicMobile ||
      (current.combinedPurchaseUrl != null &&
        current.claimUrl === current.combinedPurchaseUrl &&
        current.epicOffers.length > 0 &&
        current.epicOffers.every((o) => o.platform === "android" || o.platform === "ios")));
  const boundStatus = target?.key ? boundOf(target.key) : undefined;
  const results = verifyData?.results ?? [];
  const verified = results.filter((r) => r.status === "verified");
  const notVerified = results.filter((r) => r.status === "not_found" || r.status === "unverifiable");
  const unprocessed = results.filter((r) => r.status === "unprocessed");
  const resultGroup = (title: string, rows: BatchVerifyResult[], emptyText: string) => (
    <section className="mt-4">
      <h3 className="font-serif text-[15px] font-bold text-[var(--text)]">
        {title} <span className="font-mono text-xs font-medium text-[var(--dim2)]">{rows.length} 款</span>
      </h3>
      {rows.length === 0 ? (
        <p className="mt-1.5 text-xs text-[var(--dim2)]">{emptyText}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-[9px]">
          {rows.map((r) => (
            <li key={r.dealId} className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[var(--glass-hi)] backdrop-blur-md">
              <p className="text-[13px] font-bold leading-[1.35] text-[var(--text)]">{r.title}</p>
              <p className="mt-1 text-xs leading-[1.6] text-[var(--dim)]">{r.note}</p>
              {r.linkUrl ? (
                <a
                  href={r.linkUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`查看 Epic 账户交易页核对 ${r.title}`}
                  className="mt-1.5 inline-block text-xs font-bold text-[var(--accent)]"
                >
                  去 Epic 账户交易页核对 →
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="v-scroll-only fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="一键入库：官方领取队列">
      <div className="mx-auto w-full max-w-3xl px-[22px] pb-[92px]">
        <div className="flex items-center gap-3 pb-2 pt-5">
          <button
            type="button"
            aria-label="关闭一键入库队列"
            onClick={onClose}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-base text-[var(--text)]"
          >
            ←
          </button>
          <h2 className="font-serif text-xl font-black text-[var(--text)]">一键入库</h2>
          <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.18em] text-[var(--dim2)]">CLAIM QUEUE</span>
          {phase === "queue" && total > 0 ? (
            <button type="button" aria-label="结束队列并验库" onClick={finishNow} className="ml-auto flex-none text-[13px] font-bold text-[var(--accent)]">
              结束并验库
            </button>
          ) : null}
        </div>

        {!session ? (
          <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] p-5 text-center shadow-[var(--glass-hi)] backdrop-blur-md">
            <p className="font-serif text-[16px] font-bold text-[var(--text)]">先登录站内账号</p>
            <p className="mx-auto mt-2 max-w-[42ch] text-[13px] leading-[1.8] text-[var(--dim)]">验库要同步你在这个账号下绑定的 Epic / Steam / GOG 游戏库，登录后才能对账。</p>
            <button type="button" aria-label="去登录站内账号" onClick={onGoLogin} className="cta-hard mt-4 bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
              去登录
            </button>
          </section>
        ) : phase === "verifying" ? (
          <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] p-5 text-center shadow-[var(--glass-hi)] backdrop-blur-md" aria-live="polite">
            <p className="font-serif text-[16px] font-bold text-[var(--text)]">正在同步官方游戏库验库…</p>
            <p className="mx-auto mt-2 max-w-[46ch] text-[13px] leading-[1.8] text-[var(--dim)]">逐款和你绑定的 Epic / Steam / GOG 账号的真实游戏库对账，库里游戏多时约需半分钟到一分钟，请留在这个页面等结果，不要重复点。</p>
          </section>
        ) : phase === "results" ? (
          <div>
            {verifyData?.needLogin ? (
              <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] p-5 text-center shadow-[var(--glass-hi)] backdrop-blur-md">
                <p className="font-serif text-[16px] font-bold text-[var(--text)]">登录已过期</p>
                <p className="mx-auto mt-2 max-w-[42ch] text-[13px] leading-[1.8] text-[var(--dim)]">重新登录后回到游戏页，再走一次队列验库。</p>
                <button type="button" aria-label="重新去登录" onClick={onGoLogin} className="cta-hard mt-4 bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
                  去登录
                </button>
              </section>
            ) : (
              <>
                <section className="mt-4 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] p-4 shadow-[var(--glass-hi)] backdrop-blur-md">
                  <p className="text-[13px] leading-[1.8] text-[var(--dim)]">
                    验库结果：<b className="text-[var(--free-ink)]">{verified.length} 款已在官方库查到</b>
                    {notVerified.length > 0 ? `，${notVerified.length} 款已引导领取但没验证到` : ""}
                    {unprocessed.length > 0 ? `，${unprocessed.length} 款未处理` : ""}。只有同步对账查到的才算真入库，空间没有替你标记任何一款。
                  </p>
                  {verifyData && verifyData.syncNotes.length > 0 ? (
                    <ul className="mt-2 flex flex-col gap-1">
                      {verifyData.syncNotes.map((s) => (
                        <li key={s.platform} className="font-mono text-[10.5px] leading-relaxed text-[var(--dim2)]">
                          同步 · {PLATFORM_NAMES[s.platform]}：{s.note}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
                {resultGroup("已验证真入库", verified, "这一轮没有在官方库里查到的游戏。")}
                {resultGroup("已引导领取但未验证到", notVerified, "没有这一类。")}
                {resultGroup("未处理", unprocessed, "没有跳过的游戏。")}
                <div className="mt-6 flex gap-2.5">
                  <button type="button" aria-label="查看我的游戏库" onClick={onShowLibrary} className="cta-hard flex-1 bg-grad px-4 py-3 text-sm font-bold text-[var(--accent-ink)]">
                    看游戏库
                  </button>
                  <button type="button" aria-label="完成并关闭队列" onClick={onClose} className="flex-1 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm font-bold text-[var(--text)] backdrop-blur-md">
                    完成
                  </button>
                </div>
              </>
            )}
          </div>
        ) : current && target ? (
          <div>
            <p className="mt-2 text-[13px] leading-[1.8] text-[var(--dim)]">
              逐款打开对应平台的官方页领取 — 领取动作在官方页面完成，空间负责排队；全部处理完会同步你绑定的游戏库逐款验库，查到了才算真入库。
            </p>
            <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-[var(--seg-track)]" role="progressbar" aria-valuenow={index + 1} aria-valuemin={1} aria-valuemax={total} aria-label="领取进度">
              <div className="h-full rounded-full bg-grad transition-all" style={{ width: `${(index / Math.max(total, 1)) * 100}%` }} />
            </div>
            <p className="mt-2 font-mono text-[11px] text-[var(--dim2)]" aria-live="polite">
              第 {index + 1} / {total} 款 · 已领 {guided.length} 款
            </p>

            <article className="mt-3 overflow-hidden rounded-[20px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--shadow)] backdrop-blur-md">
              {current.imageUrl ? (
                <div className="relative aspect-[16/9] w-full overflow-hidden bg-[var(--surface2)]">
                  <SafeImg src={current.imageUrl} alt={dealTitle(current)} label={dealTitle(current)} phFontSize={48} className="absolute inset-0 h-full w-full object-cover" />
                </div>
              ) : null}
              <div className="p-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--dim2)]">
                  领取平台 · {target.label}
                  {current.gamePlatform === "prime" ? "（Prime 会员游戏渠道）" : ""}
                </p>
                <h3 className="mt-1.5 font-serif text-[19px] font-bold leading-[1.4] text-[var(--text)]">{dealTitle(current)}</h3>
                <p className="mt-1 text-xs leading-[1.6] text-[var(--dim)]">
                  {current.status === "upcoming" ? "这款还没到领取时间，先跳过，等开领后再来。" : "在官方页登录你的账号领取，领完回来点「已领，下一款」。"}
                </p>
                {currentMobile ? (
                  <div className="mt-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface2)] p-3">
                    <p className="text-xs leading-[1.7] text-[var(--dim)]">
                      这是手游版（{current.mobilePlatforms.map((p) => (p === "android" ? "安卓" : "iOS")).join(" + ")}），和 PC 版是两个独立商品。下单链接一次带上两端 offer；验库只认库里带手游标记的记录，没查到时会让你以 Epic 账户交易页为准。
                    </p>
                  </div>
                ) : null}
                {current.regionLocked ? (
                  <p className="mt-2 rounded-[12px] border border-[var(--warn)] bg-[var(--warn-bg)] p-3 text-xs leading-[1.7] text-[var(--text)]">
                    本周锁区：国区 Epic 账号领不到这款，需要外区账号领取。
                  </p>
                ) : null}

                {target.key && accountsQuery.data && !boundStatus?.bound ? (
                  <div className="mt-3 rounded-[12px] border border-[var(--warn)] bg-[var(--warn-bg)] p-3">
                    <p className="text-xs leading-[1.7] text-[var(--text)]">
                      还没绑定 {target.label} 账号：在官方页照样能领，但空间没法同步验库确认到账。先绑定，领完就能自动对账。
                    </p>
                    <button type="button" aria-label={`去绑定 ${target.label} 账号`} onClick={onGoBind} className="mt-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-bold text-[var(--text)]">
                      去绑定 {target.label}
                    </button>
                  </div>
                ) : null}
                {target.key === "steam" && boundStatus?.bound && !boundStatus.hasApiKey ? (
                  <p className="mt-3 rounded-[12px] border border-[var(--border)] bg-[var(--surface2)] p-3 text-xs leading-[1.7] text-[var(--dim)]">
                    Steam 已绑定但还没填 API Key：领取不受影响，但最后同步验库需要 Key — 在「我的」的 Steam 卡里补填后，回来重新验库即可。
                  </p>
                ) : null}

                <div className="mt-4 grid gap-2.5">
                  {link ? (
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${link.label}：${dealTitle(current)}`}
                      className="cta-hard flex items-center justify-center gap-3 rounded-[14px] bg-grad px-4 py-[13px] text-center text-[15px] font-bold tracking-[0.04em] text-[var(--accent-ink)]"
                    >
                      {link.label} <span aria-hidden="true" className="font-mono text-base">→</span>
                    </a>
                  ) : (
                    <span className="rounded-[14px] bg-[var(--surface2)] px-4 py-3.5 text-center text-[13px] font-medium leading-[1.6] text-[var(--dim)]">
                      该条目暂无官方领取链接，请在{target.label}按游戏名搜索领取
                    </span>
                  )}
                  {link?.signInUrl ? (
                    <>
                      <a
                        href={link.signInUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="先登录 Epic 账号，登录态留在浏览器"
                        className="flex h-[42px] items-center justify-center rounded-[14px] border border-[var(--border)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--dim)] backdrop-blur-md"
                      >
                        ① 登录 Epic（登录后回来点上方结算页）
                      </a>
                      <p className="text-center text-[11px] leading-[1.65] text-[var(--warn)]">{EPIC_LOGIN_HOP_NOTE}</p>
                    </>
                  ) : null}
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      aria-label={`已领取 ${dealTitle(current)}，下一款`}
                      onClick={() => advance(true)}
                      className="h-11 flex-1 rounded-[14px] border border-transparent bg-[var(--free-bg)] text-sm font-bold text-[var(--free-ink)] backdrop-blur-md"
                    >
                      {index + 1 >= total ? "已领，完成并验库" : "已领，下一款"}
                    </button>
                    <button
                      type="button"
                      aria-label={`跳过 ${dealTitle(current)}`}
                      onClick={() => advance(false)}
                      className="h-11 flex-1 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] text-sm font-medium text-[var(--text)] backdrop-blur-md"
                    >
                      跳过这款
                    </button>
                  </div>
                </div>
              </div>
            </article>
            {feedback ? (
              <p className="mt-3 text-center text-xs leading-[1.7] text-[var(--warn)]" role="alert">
                {feedback}
              </p>
            ) : null}
          </div>
        ) : (
          <EmptyNote title="队列是空的" sub="回到游戏页长按多选几款，再点一键入库。" />
        )}
      </div>
    </div>
  );
}

function TabBar({ tab, setTab }: { tab: MainTab; setTab: (t: MainTab) => void }) {
  return (
    <nav
      aria-label="底部导航"
      className="tabbar fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--chrome-bg)] backdrop-blur-[18px]"
    >
      {/* The bar itself absorbs the bottom safe-area inset as padding, so
          wherever the viewport extends through the home-indicator area the
          bar's glass background covers it with the labels lifted clear; in
          shells whose viewport already ends at the safe-area line the inset
          resolves to 0 and the bar sits flush on the viewport's bottom edge.
          (An earlier version hung a separate strip below the bar; in this
          shell that strip is outside the viewport and never paints.) */}
      <div className="mx-auto flex w-full max-w-3xl px-0.5 pb-[max(6px,env(safe-area-inset-bottom,0px))] pt-2">
        {TAB_DEFS.map((d) => {
          const active = tab === d.key;
          return (
            <button
              key={d.key}
              type="button"
              aria-label={`${d.label}页`}
              aria-current={active ? "page" : undefined}
              aria-pressed={active}
              onClick={() => setTab(d.key)}
              className={`relative flex min-w-0 flex-1 flex-col items-center gap-1 whitespace-nowrap text-[9.5px] leading-none transition-colors ${active ? "font-bold text-[var(--accent)]" : "font-medium text-[var(--dim2)]"}`}
            >
              {active ? <span aria-hidden="true" className="absolute -top-2 h-[2.5px] w-[22px] rounded-full bg-grad shadow-[0_0_10px_var(--accent-glow)]" /> : null}
              <span className={`transition-transform ${active ? "-translate-y-0.5" : ""}`}>{d.icon}</span>
              {d.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

// ---------- pull to refresh ----------

/**
 * The real scroll container is the SDK's fixed `[data-generated-space-root]`
 * layer (React itself is mounted INTO it), not window/body. Full-screen
 * overlays are separate `.v-scroll-only` / `[role=dialog]` containers with
 * their own gestures (detail right-swipe-to-close), so the pull gesture must
 * never start while one of them is open.
 *
 * Touch moves write straight to the DOM instead of calling setState: this
 * page tree is ~6k lines and re-rendering it on every frame would stutter.
 * React state only changes when the indicator LABEL changes.
 */
const PTR_MAX = 96;
const PTR_READY = 62;
type PtrPhase = "idle" | "pull" | "ready" | "refreshing" | "done" | "failed";

function PullRefreshIndicator({
  indicatorRef,
  phase,
  stamp,
  failMsg,
}: {
  indicatorRef: RefObject<HTMLDivElement | null>;
  phase: PtrPhase;
  stamp: string;
  failMsg: string;
}) {
  const label =
    phase === "failed"
      ? failMsg
      : phase === "ready"
      ? "松开立即刷新"
      : phase === "refreshing"
        ? "正在刷新…"
        : phase === "done"
          ? `已更新 · ${stamp}`
          : "下拉刷新";
  return (
    <div
      ref={indicatorRef}
      aria-live="polite"
      aria-label={label}
      data-ptr-indicator
      className={`pointer-events-none fixed left-1/2 z-[70] flex items-center gap-2 rounded-full border border-[var(--glass-edge)] bg-[var(--surface)] px-3.5 py-2 text-[11px] font-bold tracking-[0.04em] shadow-[var(--glass-hi)] backdrop-blur-md ${phase === "failed" ? "text-[var(--warn)]" : "text-[var(--text)]"}`}
      style={{
        top: "calc(env(safe-area-inset-top, 0px) + 8px)",
        transform: "translate(-50%, -46px)",
        opacity: 0,
        willChange: "transform, opacity",
      }}
    >
      {phase === "refreshing" ? (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 animate-spin" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M20 11a8 8 0 1 0-2.3 6.1" />
          <path d="M20 4v7h-7" />
        </svg>
      ) : phase === "failed" ? (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 7v6" />
          <path d="M12 17h.01" />
          <circle cx="12" cy="12" r="9" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4v14" />
          <path d="m6 12 6 6 6-6" />
        </svg>
      )}
      <span>{label}</span>
    </div>
  );
}

function usePullToRefresh(onRefresh: () => Promise<void>) {
  const contentRef = useRef<HTMLElement | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<PtrPhase>("idle");
  const [stamp, setStamp] = useState("");
  const [failMsg, setFailMsg] = useState("刷新失败 · 请检查网络");
  const phaseRef = useRef<PtrPhase>("idle");
  const pullRef = useRef(0);
  const busyRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  // These three only touch refs / DOM, so the mount-only effect below can
  // safely close over the first render's copies.
  const setLabel = (p: PtrPhase) => {
    if (phaseRef.current === p) return;
    phaseRef.current = p;
    setPhase(p);
  };
  const placeIndicator = (pull: number) => {
    const ind = indicatorRef.current;
    if (!ind) return;
    ind.style.transform = `translate(-50%, ${-46 + pull * 0.72}px)`;
  };
  const paint = (pull: number) => {
    const content = contentRef.current;
    const ind = indicatorRef.current;
    if (content) {
      content.style.transition = "none";
      content.style.transform = pull > 0 ? `translateY(${pull}px)` : "none";
    }
    if (ind) {
      ind.style.transition = "none";
      ind.style.opacity = String(Math.min(1, pull / 28));
      placeIndicator(pull);
    }
  };
  const settle = (to: number) => {
    const content = contentRef.current;
    const ind = indicatorRef.current;
    if (content) {
      content.style.transition = "transform 240ms cubic-bezier(.2,.8,.2,1)";
      content.style.transform = to > 0 ? `translateY(${to}px)` : "none";
    }
    if (ind) {
      ind.style.transition = "opacity 240ms ease, transform 240ms cubic-bezier(.2,.8,.2,1)";
      if (to > 0) placeIndicator(to);
      else ind.style.opacity = "0";
    }
    window.setTimeout(() => {
      if (content) content.style.transition = "none";
      if (ind) ind.style.transition = "none";
    }, 250);
  };

  useEffect(() => {
    const scroller =
      document.querySelector<HTMLElement>("[data-generated-space-root]") ?? document.documentElement;
    type Gesture = { active: boolean; started: boolean; x: number; y: number };
    let g: Gesture | null = null;

    const blocked = (target: EventTarget | null): boolean => {
      // Any open overlay owns its own scrolling / swipe-back gesture.
      if (document.querySelector('[role="dialog"], .ptr-ignore')) return true;
      const el = target as HTMLElement | null;
      if (!el?.closest) return false;
      // Text inputs keep their native behaviour. Horizontal strips (chips,
      // screenshot galleries) are intentionally NOT excluded: the masthead
      // sits directly above a chip row, so most real pulls start there.
      // A horizontal drag is handed back to the browser by onMove instead.
      return !!el.closest('input, textarea, select, [contenteditable="true"]');
    };

    const onStart = (e: TouchEvent) => {
      if (busyRef.current || e.touches.length !== 1 || blocked(e.target)) return;
      // Which element actually scrolls depends on the host: inside the
      // WorkBuddy space shell the SDK pins [data-generated-space-root] as a
      // fixed overflow:auto layer, while the standalone iOS WKWebView (and
      // local preview) scrolls window/documentElement. Check BOTH — using
      // only scroller.scrollTop would let a pull fire mid-page because that
      // value stays 0 when it is not the scroller.
      const top = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0,
        scroller === document.documentElement ? 0 : scroller.scrollTop || 0,
      );
      if (top > 1) return;
      const t = e.touches[0];
      if (!t) return;
      g = { active: true, started: false, x: t.clientX, y: t.clientY };
      pullRef.current = 0;
    };

    const onMove = (e: TouchEvent) => {
      if (!g?.active || busyRef.current || e.touches.length !== 1) return;
      const t = e.touches[0];
      if (!t) return;
      const dy = t.clientY - g.y;
      const dx = t.clientX - g.x;
      if (!g.started) {
        if (dy < 8) return; // not a pull yet — let taps and normal scrolls through
        if (dy < Math.abs(dx) * 1.1) {
          g.active = false; // horizontal intent (chip row / swipe-back) wins
          return;
        }
        g.started = true;
      }
      if (dy <= 0) {
        paint(0);
        pullRef.current = 0;
        return;
      }
      // `overscroll-behavior: none` already kills the native rubber band;
      // preventDefault stops any leftover scroll while we own the gesture.
      if (e.cancelable) e.preventDefault();
      const pull = Math.min(PTR_MAX, dy * 0.52);
      pullRef.current = pull;
      paint(pull);
      setLabel(pull >= PTR_READY ? "ready" : "pull");
    };

    const onEnd = () => {
      if (!g?.active) {
        g = null;
        return;
      }
      const { started } = g;
      const pull = pullRef.current;
      g = null;
      if (!started || pull < 8) {
        if (started) {
          pullRef.current = 0;
          settle(0);
          setLabel("idle");
        }
        return;
      }
      if (pull < PTR_READY) {
        pullRef.current = 0;
        settle(0);
        setLabel("idle");
        return;
      }
      busyRef.current = true;
      setLabel("refreshing");
      settle(PTR_READY); // park the indicator while requests are in flight
      const minDelay = new Promise<void>((resolve) => window.setTimeout(resolve, 700));
      void Promise.allSettled([onRefreshRef.current(), minDelay]).then(([res]) => {
        const ok = res.status === "fulfilled";
        if (ok) {
          setStamp(
            new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }),
          );
        } else {
          const why = res.reason instanceof Error ? res.reason.message.trim() : "";
          setFailMsg(why && why.length <= 24 ? why : "刷新失败 · 请检查网络");
        }
        // 失败（或超时兜底）不再假装「已更新」：明确显示刷新失败并自行收起，
        // 绝不让指示器永久停在「正在刷新…」。
        setLabel(ok ? "done" : "failed");
        window.setTimeout(() => {
          busyRef.current = false;
          pullRef.current = 0;
          settle(0);
          setLabel("idle");
        }, ok ? 1000 : 2200);
      });
    };

    const onCancel = () => {
      if (g?.started) {
        pullRef.current = 0;
        settle(0);
        setLabel("idle");
      }
      g = null;
    };

    scroller.addEventListener("touchstart", onStart, { passive: true });
    scroller.addEventListener("touchmove", onMove, { passive: false });
    scroller.addEventListener("touchend", onEnd, { passive: true });
    scroller.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      scroller.removeEventListener("touchstart", onStart);
      scroller.removeEventListener("touchmove", onMove);
      scroller.removeEventListener("touchend", onEnd);
      scroller.removeEventListener("touchcancel", onCancel);
    };
  }, []);

  return { contentRef, indicatorRef, phase, stamp, failMsg };
}

// ---------- app root ----------

/** First-paint skeleton for the deals list. The shell used to render nothing
 *  but a "加载中…" line until the (previously 540 KB) listDeals call landed, so
 *  a cold start looked like a blank/black window; drawing the page's bones
 *  makes the wait read as loading instead of broken. */
function FirstPaintSkeleton() {
  const bar = "animate-pulse rounded-full bg-[var(--surface2)]";
  return (
    <div aria-busy="true" aria-label="正在加载">
      <div className="flex items-end gap-2 pb-1 pt-4">
        <div className={`${bar} h-[26px] w-[104px]`} />
        <div className={`${bar} h-[9px] w-[88px] opacity-70`} />
      </div>
      <div className="mt-3 flex gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className={`${bar} h-8 w-[72px]`} />
        ))}
      </div>
      <div className="mt-4 space-y-2.5">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="flex items-center gap-3 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] p-3.5"
          >
            <div className={`${bar} h-14 w-14 flex-none rounded-[12px]`} />
            <div className="min-w-0 flex-1 space-y-2">
              <div className={`${bar} h-3.5 w-2/3`} />
              <div className={`${bar} h-3 w-1/3 opacity-70`} />
            </div>
            <div className={`${bar} h-7 w-16 flex-none rounded-[10px] opacity-80`} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  // Pull-to-refresh re-fetches whatever this tab currently shows (deals,
  // app prices, library, search results). Full source re-sync stays on the
  // dedicated ↻ button — that one can take a minute and must not hold a
  // spinner under the user's finger.
  //
  // 关键：不能直接 await queryClient.refetchQueries()——它要等所有 active
  // query 都结束（服务端挂起时 20s 超时 + 重试 1 次，指示器会转圈 40s+，
  // 看起来就是「一直刷新不出来」），而且它吞掉单条 query 的失败。这里
  // 自己去 fetch 每个 active query，并给整批加 8s 上限：超时就收起并提示
  // 刷新失败；没跑完的请求继续在后台跑，回来后照常写进缓存。
  const handlePullRefresh = async () => {
    const active = queryClient
      .getQueryCache()
      .getAll()
      // enabled:false 的 query 也在缓存里、也挂着 observer（比如搜索词为空时的
      // appStoreSearch：`enabled: 搜索词长度 >= 2`）。直接 q.fetch() 会无视
      // enabled 硬发请求——空搜索词被服务端 zod 400 拒绝，于是只要在「应用」
      // 页下拉刷新就必然「刷新失败」。所以这里只刷新真正启用的查询。
      .filter((q) => q.getObserversCount() > 0 && (q.options as { enabled?: unknown }).enabled !== false);
    if (!active.length) return;
    // 每一条单独记录状态：页面上的主数据（榜单 / 详情 / 价格）刷新成功，
    // 就算汇率的次要查询失败或超时，也不能把整次下拉报成「刷新失败」。
    // 之前任何一条 rejected 或 8 秒没跑完都整体报错，弱网下一次 iTunes
    // 批次变慢就让用户看到「刷新失败 · 请检查网络」。
    const state = new Map<string, "pending" | "ok" | "err">();
    const jobs = active.map((q) => {
      const key = String(q.queryKey[0] ?? "");
      state.set(key, "pending");
      return q.fetch().then(
        () => { state.set(key, "ok"); },
        () => { state.set(key, "err"); },
      );
    });
    let timer = 0;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = window.setTimeout(() => resolve("timeout"), 12_000);
    });
    const result = await Promise.race([Promise.all(jobs).then(() => "done" as const), timedOut]);
    window.clearTimeout(timer);
    const PRIMARY = new Set([
      "deals", "appPrices", "appStoreSearch", "appStoreRanking",
      "pcPortGames", "arcadeGames", "freeHistory",
    ]);
    const keys = [...state.keys()];
    const primary = keys.filter((k) => PRIMARY.has(k));
    const primaryBad = primary.some((k) => state.get(k) !== "ok");
    const anyErr = keys.some((k) => state.get(k) === "err");
    if (result === "timeout") {
      if (primary.length && !primaryBad) return; // 主数据已刷新；慢的只是次要查询
      throw new Error("刷新超时 · 请检查网络");
    }
    if (anyErr && (primaryBad || !primary.length)) {
      throw new Error("刷新失败 · 请检查网络");
    }
  };
  const ptr = usePullToRefresh(handlePullRefresh);
  const [session, setSession] = useState<Session | null>(() => loadSession());
  // Steam OpenID return: when Steam redirects back to this page's own
  // address, the assertion sits in the query string. Detect it before
  // anything renders so this load becomes the dedicated return view
  // (it submits the assertion once and strips the params).
  const [steamReturn] = useState<SteamReturn | null>(() => {
    try {
      return steamReturnFromSearch(window.location.search);
    } catch {
      return null;
    }
  });
  // UI theme: localStorage restores instantly (the index.html pre-paint
  // script already applied it before first paint); while signed in, the
  // account's server-side choice wins on login/session restore.
  const [theme, setThemeState] = useState<UiTheme>(() => loadTheme());
  const themeSyncedForRef = useRef<string | null>(null);
  const setTheme = (t: UiTheme, opts?: { fromServer?: boolean; token?: string }) => {
    setThemeState(t);
    applyThemeAttr(t);
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // storage unavailable — theme simply won't persist locally
    }
    const token = opts?.token ?? session?.token;
    if (!opts?.fromServer && token) {
      api.setUiTheme({ authToken: token, theme: t }).catch(() => {
        // best-effort mirror; the local choice already applied
      });
    }
  };
  const toggleTheme = () => setTheme(theme === "dark" ? "light" : "dark");
  const syncThemeFromAccount = (token: string, username: string) => {
    if (themeSyncedForRef.current === username) return;
    themeSyncedForRef.current = username;
    api
      .getSessionUser({ authToken: token })
      .then((r) => {
        if (r.theme) setTheme(r.theme, { fromServer: true });
      })
      .catch(() => {
        // keep the local theme
      });
  };
  const [primeFlowOpen, setPrimeFlowOpen] = useState(false);
  // 一键入库领取队列的条目（游戏页多选的结果，或详情页的单款），按选中顺序。
  const [batchItems, setBatchItems] = useState<Deal[] | null>(null);
  const [tab, setTab] = useState<MainTab>("today");
  const [subsOpen, setSubsOpen] = useState(false);
  const fxRates = useCnyRates(true);
  const [innerTab, setInnerTab] = useState<InnerTab>("today");
  const [now, setNow] = useState(() => Date.now());
  const [onlySaved, setOnlySaved] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [hideClaimed, setHideClaimed] = useState<boolean>(() => {
    try { return localStorage.getItem("baipiao-hide-claimed") === "1"; } catch { return false; }
  });
  const [hideHidden, setHideHidden] = useState<boolean>(() => {
    try { const v = localStorage.getItem("baipiao-hide-hidden"); return v == null ? true : v === "1"; } catch { return true; }
  });

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  // Keep the iOS shell's window colour in step with the page base (the
  // strips outside the inset web view are painted natively), and make sure
  // it learns the stored theme on first mount, not just on a later switch.
  useEffect(() => {
    applyThemeAttr(theme);
  }, [theme]);

  useEffect(() => {
    const stored = loadSession();
    if (!stored) return;
    let cancelled = false;
    api
      .getSessionUser({ authToken: stored.token })
      .then((r) => {
        if (cancelled) return;
        if (!r.username) {
          storeSession(null);
          setSession(null);
          clearPersistedQueryCache();
        } else {
          if (r.username !== stored.username) {
            const next = { token: stored.token, username: r.username };
            storeSession(next);
            setSession(next);
          }
          // The account's remembered theme (if any) restores on open.
          if (r.theme) {
            themeSyncedForRef.current = r.username;
            setTheme(r.theme, { fromServer: true });
          }
        }
      })
      .catch(() => {
        // offline or server hiccup: keep the persisted session and let the
        // scoped queries surface any real problem
      });
    return () => {
      cancelled = true;
    };
    // runs once on mount to restore the login state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSessionChange = (next: Session | null) => {
    storeSession(next);
    setSession(next);
    // 身份变了：丢掉持久化的缓存，避免上一个账号的 saved/claimed 标记闪现。
    clearPersistedQueryCache();
    if (next) syncThemeFromAccount(next.token, next.username);
    queryClient.invalidateQueries({ queryKey: ["deals"] });
    queryClient.invalidateQueries({ queryKey: ["accounts"] });
    queryClient.invalidateQueries({ queryKey: ["library"] });
    queryClient.invalidateQueries({ queryKey: ["primeQueue"] });
  };
  useEffect(() => {
    try { localStorage.setItem("baipiao-hide-claimed", hideClaimed ? "1" : "0"); } catch { /* ignore */ }
  }, [hideClaimed]);
  useEffect(() => {
    try { localStorage.setItem("baipiao-hide-hidden", hideHidden ? "1" : "0"); } catch { /* ignore */ }
  }, [hideHidden]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  // The page's real scroll container is the SDK's fixed
  // [data-generated-space-root] layer, not window/body. Some webviews still
  // let it drift sideways (elastic pan) despite the CSS lock, so pin its
  // horizontal offset back to 0 on every scroll frame. Inner horizontal
  // scrollers (chips, screenshot strips) are separate elements and are not
  // touched by this.
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
    if (!scroller) return;
    let raf = 0;
    const clamp = () => {
      if (scroller.scrollLeft !== 0) scroller.scrollLeft = 0;
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(clamp);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    clamp();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  const dealsQuery = useQuery({ queryKey: ["deals"], queryFn: () => api.listDeals({ authToken: session?.token }) });
  const deals = useMemo(() => dealsQuery.data?.deals ?? [], [dealsQuery.data]);
  const detailDeal = useMemo(
    () => (detailId == null ? null : (deals.find((d) => d.id === detailId) ?? null)),
    [deals, detailId],
  );
  const openDetail = (d: Deal) => setDetailId(d.id);

  if (steamReturn) {
    return (
      <div className="min-h-screen max-w-full overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <SteamReturnView ret={steamReturn} authToken={session?.token} />
      </div>
    );
  }

  return (
    <div className="min-h-screen max-w-full overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <SafeAreaBottomScrim />
      <PullRefreshIndicator indicatorRef={ptr.indicatorRef} phase={ptr.phase} stamp={ptr.stamp} failMsg={ptr.failMsg} />
      <main ref={ptr.contentRef} className="mx-auto w-full max-w-3xl px-[22px] pb-[92px]">
        {dealsQuery.isPending ? (
          <FirstPaintSkeleton />
        ) : dealsQuery.error ? (
          <div className="mt-6 rounded-[16px] border border-[var(--glass-edge)] bg-[var(--surface)] shadow-[var(--glass-hi)] backdrop-blur-md p-6 text-center">
            <p className="text-sm font-semibold text-[var(--warn)]">加载失败</p>
            <p className="mt-3 text-left text-xs leading-relaxed text-[var(--dim)]">
              {dealsQuery.error instanceof Error
                ? dealsQuery.error.message
                : String(dealsQuery.error ?? "请检查网络后重试")}
            </p>
            <button type="button" aria-label="重试加载" onClick={() => dealsQuery.refetch()} className="mt-4 bg-grad px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">重试</button>
          </div>
        ) : tab === "today" ? (
          <TodayPage
            deals={deals}
            now={now}
            onOpen={openDetail}
            innerTab={innerTab}
            setInnerTab={setInnerTab}
            onlySaved={onlySaved}
            setOnlySaved={setOnlySaved}
            showAdd={showAdd}
            setShowAdd={setShowAdd}
            hideClaimed={hideClaimed}
            setHideClaimed={setHideClaimed}
            hideHidden={hideHidden}
            setHideHidden={setHideHidden}
            authToken={session?.token}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        ) : tab === "apps" ? (
          <AppsPage deals={deals} now={now} onOpen={openDetail} hideClaimed={hideClaimed} hideHidden={hideHidden} authToken={session?.token} />
        ) : tab === "games" ? (
          <GamesPage
            deals={deals}
            now={now}
            onOpen={openDetail}
            hideClaimed={hideClaimed}
            setHideClaimed={setHideClaimed}
            hideHidden={hideHidden}
            setHideHidden={setHideHidden}
            onlySaved={onlySaved}
            setOnlySaved={setOnlySaved}
            onOpenPrimeClaim={() => setPrimeFlowOpen(true)}
            session={session}
            onNeedLogin={() => setTab("mine")}
            onOpenBatchClaim={(items) => setBatchItems(items)}
          />
        ) : tab === "cloud" ? (
          <CloudPage deals={deals} now={now} onOpen={openDetail} hideClaimed={hideClaimed} hideHidden={hideHidden} onOpenSubscriptions={() => setSubsOpen(true)} />
        ) : (
          <MinePage
            session={session}
            onSessionChange={handleSessionChange}
            onOpenPrimeClaim={() => setPrimeFlowOpen(true)}
            onShowSaved={() => {
              setOnlySaved(true);
              setInnerTab("all");
              setTab("today");
            }}
          />
        )}
      </main>

      <TabBar tab={tab} setTab={setTab} />

      {detailDeal ? (
        <DealDetail
          deal={detailDeal}
          now={now}
          authToken={session?.token}
          onClose={() => setDetailId(null)}
          onQueueClaim={(d) => {
            setDetailId(null);
            if (!session) {
              // 验库记在站内账号名下：未登录先去登录
              setTab("mine");
              return;
            }
            setBatchItems([d]);
          }}
        />
      ) : null}

      {subsOpen ? (
        <SubscriptionPage rates={fxRates} now={now} onClose={() => setSubsOpen(false)} />
      ) : null}

      {batchItems ? (
        <BatchClaimFlow
          session={session}
          items={batchItems}
          onClose={() => setBatchItems(null)}
          onGoLogin={() => {
            setBatchItems(null);
            setTab("mine");
          }}
          onGoBind={() => {
            setBatchItems(null);
            setTab("mine");
          }}
          onShowLibrary={() => {
            setBatchItems(null);
            setTab("mine");
          }}
        />
      ) : null}

      {primeFlowOpen ? (
        <PrimeClaimFlow
          session={session}
          now={now}
          onClose={() => setPrimeFlowOpen(false)}
          onGoLogin={() => {
            setPrimeFlowOpen(false);
            setTab("mine");
          }}
          onShowLibrary={() => {
            setPrimeFlowOpen(false);
            setTab("mine");
          }}
          onGoBind={() => {
            setPrimeFlowOpen(false);
            setTab("mine");
          }}
        />
      ) : null}
    </div>
  );
}
