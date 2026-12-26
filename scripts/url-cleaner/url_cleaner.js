/**
 * URL Cleaner & External Link Bypass (Surge 6 local http-request script)
 *
 * Security & privacy invariants:
 * - Zero external network requests ($httpClient / fetch never used).
 * - Zero persistent storage reads/writes.
 * - Operates strictly on GET navigation requests; never touches POST/XHR/API/auth/checkout paths.
 * - Uses local HTTP 302 responses (never $done({ url })) so browser address bar reflects the clean URL.
 * - Strictly validates redirect targets (HTTP/HTTPS only, rejects embedded userinfo, loopback/local hosts,
 *   and self-redirect loops) before bypassing external-link interstitial pages.
 * - Preserves essential functional parameters (e.g., Xiaohongshu xsec_token/xsec_source, Amazon th/psc/tag,
 *   YouTube v/t/list, Bilibili p/t, Reddit context/sort, Medium sk).
 */

const GLOBAL_TRACKING_EXACT = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "utm_cid",
  "utm_reader",
  "utm_name",
  "utm_social",
  "utm_social-type",
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "igsh",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "mkt_tok",
  "vero_id",
  "oly_anon_id",
  "oly_enc_id",
  "rb_clickid",
  "s_cid",
  "twclid",
  "ttclid",
  "li_fat_id",
  "spm",
  "scm",
]);

const GLOBAL_TRACKING_PREFIXES = ["utm_"];

// Curated interstitial redirect endpoints -> ordered list of query parameter names holding the destination URL
const INTERSTITIAL_RULES = [
  { host: "link.zhihu.com", pathPrefix: "/", params: ["target"] },
  { host: "link.juejin.cn", pathPrefix: "/", params: ["target"] },
  { host: "link.csdn.net", pathPrefix: "/", params: ["target"] },
  { host: "www.jianshu.com", pathPrefix: "/go-wild", params: ["url"] },
  { host: "www.douban.com", pathPrefix: "/link2/", params: ["url"] },
  { host: "sspai.com", pathPrefix: "/link", params: ["target"] },
  { host: "www.oschina.net", pathPrefix: "/action/GoToLink", params: ["url"] },
  { host: "www.yuque.com", pathPrefix: "/r/goto", params: ["url"] },
  { host: "gitee.com", pathPrefix: "/link", params: ["target"] },
  { host: "weibo.cn", pathPrefix: "/sinaurl", params: ["u", "toasturl", "url"] },
  { host: "c.pc.qq.com", pathPrefix: "/", params: ["pfurl", "url"] },
  { host: "docs.qq.com", pathPrefix: "/scenario/link.html", params: ["url", "u"] },
  {
    host: "weixin110.qq.com",
    pathPrefix: "/cgi-bin/mmspamsupport-bin/newredirectconfirmcgi",
    params: ["url"],
  },
  { host: "www.youtube.com", pathPrefix: "/redirect", params: ["q"] },
  { host: "out.reddit.com", pathPrefix: "/", params: ["url"] },
  { host: "steamcommunity.com", pathPrefix: "/linkfilter/", params: ["u", "url"] },
  { host: "l.facebook.com", pathPrefix: "/l.php", params: ["u"] },
  { host: "lm.facebook.com", pathPrefix: "/l.php", params: ["u"] },
  { host: "l.instagram.com", pathPrefix: "/", params: ["u"] },
];

// Host-specific high-confidence tracking parameters (strictly preserving functional & cashback/token params)
const HOST_TRACKING_PARAMS = {
  "www.bilibili.com": [
    "spm_id_from",
    "from_source",
    "msource",
    "bsource",
    "seid",
    "vd_source",
    "share_source",
    "share_medium",
    "share_plat",
    "share_session_id",
    "share_tag",
    "share_times",
    "share_from",
    "bbid",
    "ts",
    "unique_k",
    "buvid",
    "up_id",
    "plat_id",
    "is_story_h5",
    "from_spmid",
    "live_from",
    "vt",
    "refer_from",
    "bilifrom",
    "extra_h5_info",
    "sourcefrom",
    "trackid",
  ],
  "m.bilibili.com": [
    "spm_id_from",
    "from_source",
    "msource",
    "bsource",
    "seid",
    "vd_source",
    "share_source",
    "share_medium",
    "share_plat",
    "share_session_id",
    "share_tag",
    "share_times",
    "share_from",
    "bbid",
    "ts",
    "unique_k",
    "buvid",
    "up_id",
    "plat_id",
    "is_story_h5",
    "from_spmid",
    "live_from",
    "vt",
    "refer_from",
    "bilifrom",
    "extra_h5_info",
    "sourcefrom",
    "trackid",
  ],
  "www.youtube.com": [
    "si",
    "pp",
    "feature",
    "attr_tag",
    "embeds_referring_euri",
    "source_ve_path",
  ],
  "m.youtube.com": [
    "si",
    "pp",
    "feature",
    "attr_tag",
    "embeds_referring_euri",
    "source_ve_path",
  ],
  "youtu.be": ["si", "feature"],
  "x.com": ["s", "t", "ref_src", "ref_url", "cxt", "cn"],
  "mobile.x.com": ["s", "t", "ref_src", "ref_url", "cxt", "cn"],
  "twitter.com": ["s", "t", "ref_src", "ref_url", "cxt", "cn"],
  "www.zhihu.com": [
    "utm_psn",
    "utm_oi",
    "utm_division",
    "share_code",
    "hybrid_search_source",
    "hybrid_search_extra",
    "search_source",
    "hb_pro",
    "s_r",
    "writerid",
  ],
  "zhuanlan.zhihu.com": [
    "utm_psn",
    "utm_oi",
    "utm_division",
    "share_code",
    "hybrid_search_source",
    "hybrid_search_extra",
    "search_source",
    "hb_pro",
    "s_r",
    "writerid",
  ],
  // Preserve xsec_token and xsec_source on Xiaohongshu (required to open shared notes!)
  "www.xiaohongshu.com": [
    "xhsshare",
    "appuid",
    "apptime",
    "share_id",
    "share_channel",
    "share_from_user_hidden",
    "author_share",
    "shareredid",
  ],
  // Preserve th, psc, k, node, rh, page and affiliate/cashback params (tag, ascsubtag, linkCode) on Amazon
  "www.amazon.com": [
    "qid",
    "sr",
    "sprefix",
    "crid",
    "dib",
    "dib_tag",
    "pd_rd_w",
    "pd_rd_r",
    "pd_rd_wg",
    "pf_rd_p",
    "pf_rd_r",
    "pf_rd_s",
    "pf_rd_t",
    "pf_rd_i",
    "pf_rd_m",
    "content-id",
    "ref_",
    "hvadid",
    "hvdev",
    "hvlocphy",
    "hvnetw",
    "hvqmt",
    "hvrand",
    "hvtargid",
    "hydadcr",
    "mcid",
  ],
  "www.reddit.com": [
    "share_id",
    "rdt",
    "ref",
    "ref_source",
    "ref_campaign",
    "correlation_id",
    "chainedposts",
  ],
  "old.reddit.com": [
    "share_id",
    "rdt",
    "ref",
    "ref_source",
    "ref_campaign",
    "correlation_id",
    "chainedposts",
  ],
  "www.instagram.com": ["igsh", "igshid"],
  "www.tiktok.com": [
    "is_from_webapp",
    "sender_device",
    "sender_web_id",
    "web_id",
    "_r",
    "_t",
    "checksum",
    "sec_uid",
    "sec_user_id",
    "share_app_id",
    "share_author_id",
    "share_item_id",
    "share_link_id",
    "sharer_language",
    "social_sharing",
    "tt_from",
    "u_code",
    "ug_btm",
    "user_id",
  ],
  "open.spotify.com": ["si", "nd", "dlsi"],
  "medium.com": ["source", "gi"],
  "substack.com": ["r", "triedredirect", "isfreemail"],
};

const SENSITIVE_PATH_RE =
  /\/(?:api|i\/api|graphql|oauth|oauth2|login|signin|signup|logout|auth|sso|account|accounts|checkout|cart|pay|payment|callback|redirect|_next|static|assets|zhihu-clean-settings)(?:\/|$)/i;

const NON_DOCUMENT_EXT_RE =
  /\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|m3u8|mpd|ts|vtt|ttml|json|xml|map|pdf|zip)$/i;

const LOCAL_OR_PRIVATE_HOST_RE =
  /^(?:localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|.*\.local|.*\.internal)$/i;

function parseArgs(rawArg) {
  const cfg = {
    cleanTracking: true,
    bypassRedirect: true,
    debugLog: false,
  };
  if (typeof rawArg !== "string" || !rawArg.trim()) return cfg;
  for (const part of rawArg.split("&")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, "").toLowerCase();
    if (key in cfg) {
      cfg[key] = val === "true" || val === "1";
    }
  }
  return cfg;
}

function getHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) {
      return String(headers[k] ?? "");
    }
  }
  return "";
}

function isSafeRedirectTarget(candidateStr, sourceUrlObj) {
  if (typeof candidateStr !== "string") return null;
  let trimmed = candidateStr.trim();
  if (!trimmed || trimmed.length > 4096) return null;

  // Decode up to 2 times if double-encoded (e.g. https%3A%2F%2F...)
  for (let i = 0; i < 2; i++) {
    if (/^https?%3a%2f%2f/i.test(trimmed)) {
      try {
        trimmed = decodeURIComponent(trimmed);
      } catch {
        return null;
      }
    } else {
      break;
    }
  }

  // Must start with explicit http(s) scheme
  if (!/^https?:\/\//i.test(trimmed)) return null;
  // Reject control characters / CR / LF (header injection guard)
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return null;

  let target;
  try {
    target = new URL(trimmed);
  } catch {
    return null;
  }

  if (!/^https?:$/i.test(target.protocol)) return null;
  // Reject embedded userinfo (user@host spoofing)
  if (target.username || /^https?:\/\/[^/?#]*@/i.test(target.href)) return null;
  if (!target.hostname || LOCAL_OR_PRIVATE_HOST_RE.test(target.hostname)) return null;

  // Prevent self-redirect loops back to the exact same URL or interstitial host+path
  if (target.href === sourceUrlObj.href) return null;
  if (
    target.hostname.toLowerCase() === sourceUrlObj.hostname.toLowerCase() &&
    target.pathname === sourceUrlObj.pathname
  ) {
    return null;
  }

  return target;
}

function tryBypassInterstitial(urlObj) {
  const host = urlObj.hostname.toLowerCase();
  const path = urlObj.pathname;

  for (const rule of INTERSTITIAL_RULES) {
    if (host !== rule.host) continue;
    if (rule.pathPrefix !== "/" && !path.startsWith(rule.pathPrefix)) continue;

    for (const paramName of rule.params) {
      const rawVal = urlObj.searchParams.get(paramName);
      if (!rawVal) continue;
      const target = isSafeRedirectTarget(rawVal, urlObj);
      if (target) return target;
    }
    return null;
  }
  return null;
}

function isNavigationDocumentRequest(headers, urlObj) {
  const path = urlObj.pathname;
  if (SENSITIVE_PATH_RE.test(path) || NON_DOCUMENT_EXT_RE.test(path)) {
    return false;
  }

  const secFetchMode = getHeaderCaseInsensitive(headers, "Sec-Fetch-Mode").toLowerCase();
  if (secFetchMode && secFetchMode !== "navigate") {
    return false;
  }

  const secFetchDest = getHeaderCaseInsensitive(headers, "Sec-Fetch-Dest").toLowerCase();
  if (secFetchDest && secFetchDest !== "document" && secFetchDest !== "empty") {
    return false;
  }

  const xrw = getHeaderCaseInsensitive(headers, "X-Requested-With");
  if (xrw) return false;

  const accept = getHeaderCaseInsensitive(headers, "Accept").toLowerCase();
  if (accept && !accept.includes("text/html") && !accept.includes("*/*")) {
    return false;
  }

  return true;
}

function shouldStripParam(paramLower, hostSpecificSet) {
  if (GLOBAL_TRACKING_EXACT.has(paramLower)) return true;
  for (const prefix of GLOBAL_TRACKING_PREFIXES) {
    if (paramLower.startsWith(prefix)) return true;
  }
  if (hostSpecificSet && hostSpecificSet.has(paramLower)) return true;
  return false;
}

function cleanTrackingParams(urlObj, enforceAllowlistedHost) {
  const host = urlObj.hostname.toLowerCase();
  const hostList = HOST_TRACKING_PARAMS[host];
  if (enforceAllowlistedHost && !hostList) {
    return { changed: false, url: urlObj };
  }

  const keys = [...urlObj.searchParams.keys()];
  if (keys.length === 0) return { changed: false, url: urlObj };

  const hostSet = hostList ? new Set(hostList) : null;
  const cleaned = new URL(urlObj.href);
  let removedCount = 0;

  for (const key of keys) {
    const keyLower = key.toLowerCase();
    if (shouldStripParam(keyLower, hostSet)) {
      cleaned.searchParams.delete(key);
      removedCount++;
    }
  }

  if (removedCount === 0 || cleaned.href === urlObj.href) {
    return { changed: false, url: urlObj };
  }
  return { changed: true, url: cleaned, removedCount };
}

function processRequest(request, rawArg) {
  if (!request || typeof request.url !== "string") return null;

  // Only operate on GET requests
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET") return null;

  // Quick exit if URL has no query string
  if (!request.url.includes("?")) return null;

  const cfg = parseArgs(rawArg);
  if (!cfg.cleanTracking && !cfg.bypassRedirect) return null;

  let urlObj;
  try {
    urlObj = new URL(request.url);
  } catch {
    return null;
  }

  if (!/^https?:$/i.test(urlObj.protocol)) return null;

  // 1. Interstitial redirect bypass (takes priority; if enabled, also cleans the target URL)
  if (cfg.bypassRedirect) {
    const bypassed = tryBypassInterstitial(urlObj);
    if (bypassed) {
      let finalTarget = bypassed;
      if (cfg.cleanTracking && !SENSITIVE_PATH_RE.test(bypassed.pathname)) {
        const cleanedTarget = cleanTrackingParams(bypassed, false);
        if (cleanedTarget.changed) finalTarget = cleanedTarget.url;
      }
      if (cfg.debugLog) {
        console.log(`[URLCleaner] Bypass ${urlObj.hostname} -> ${finalTarget.href}`);
      }
      return finalTarget.href;
    }
  }

  // 2. Tracking parameter cleaning on curated non-sensitive content hosts (navigation requests only)
  if (cfg.cleanTracking && isNavigationDocumentRequest(request.headers, urlObj)) {
    const cleaned = cleanTrackingParams(urlObj, true);
    if (cleaned.changed) {
      if (cfg.debugLog) {
        console.log(
          `[URLCleaner] Cleaned ${cleaned.removedCount} param(s) on ${urlObj.hostname}: ${cleaned.url.href}`
        );
      }
      return cleaned.url.href;
    }
  }

  return null;
}

if (typeof $request !== "undefined" && typeof $done === "function") {
  try {
    const location = processRequest($request, typeof $argument === "string" ? $argument : "");
    if (location) {
      $done({
        response: {
          status: 302,
          headers: {
            Location: location,
            "Cache-Control": "no-store",
          },
        },
      });
    } else {
      $done({});
    }
  } catch {
    $done({});
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { processRequest, cleanTrackingParams, tryBypassInterstitial, isSafeRedirectTarget };
}
