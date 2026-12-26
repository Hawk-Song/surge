/**
 * URL Cleaner & External Link Bypass (Surge 6 local http-request script)
 *
 * Security & privacy invariants:
 * - Zero external network requests ($httpClient / fetch never used).
 * - Zero persistent storage reads/writes.
 * - Operates strictly on GET navigation requests; never touches POST/XHR/API/auth/checkout paths.
 * - Uses local HTTP 302 responses (never $done({ url })) so browser address bar reflects the clean URL.
 * - Strictly validates redirect targets (HTTP/HTTPS only, rejects embedded userinfo, loopback/local hosts,
 *   raw or percent-encoded CR/LF header injection, and self-redirect loops) before bypassing interstitials.
 * - Preserves essential functional parameters (e.g., Xiaohongshu xsec_token/xsec_source, Amazon th/psc/tag,
 *   YouTube v/t/list, Bilibili p/t, Reddit context/sort, Medium sk).
 */

(() => {
  "use strict";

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

  // Pre-indexed O(1) map of interstitial redirect endpoints -> rule
  const INTERSTITIAL_BY_HOST = new Map([
    ["link.zhihu.com", { pathPrefix: "/", params: ["target"] }],
    ["link.juejin.cn", { pathPrefix: "/", params: ["target"] }],
    ["link.csdn.net", { pathPrefix: "/", params: ["target"] }],
    ["www.jianshu.com", { pathPrefix: "/go-wild", params: ["url"] }],
    ["www.douban.com", { pathPrefix: "/link2/", params: ["url"] }],
    ["sspai.com", { pathPrefix: "/link", params: ["target"] }],
    ["www.oschina.net", { pathPrefix: "/action/GoToLink", params: ["url"] }],
    ["www.yuque.com", { pathPrefix: "/r/goto", params: ["url"] }],
    ["gitee.com", { pathPrefix: "/link", params: ["target"] }],
    ["weibo.cn", { pathPrefix: "/sinaurl", params: ["u", "toasturl", "url"] }],
    ["c.pc.qq.com", { pathPrefix: "/", params: ["pfurl", "url"] }],
    ["docs.qq.com", { pathPrefix: "/scenario/link.html", params: ["url", "u"] }],
    [
      "weixin110.qq.com",
      { pathPrefix: "/cgi-bin/mmspamsupport-bin/newredirectconfirmcgi", params: ["url"] },
    ],
    ["www.youtube.com", { pathPrefix: "/redirect", params: ["q"] }],
    ["out.reddit.com", { pathPrefix: "/", params: ["url"] }],
    ["steamcommunity.com", { pathPrefix: "/linkfilter/", params: ["u", "url"] }],
    ["l.facebook.com", { pathPrefix: "/l.php", params: ["u"] }],
    ["lm.facebook.com", { pathPrefix: "/l.php", params: ["u"] }],
    ["l.instagram.com", { pathPrefix: "/", params: ["u"] }],
  ]);

  // Shared pre-built Sets per host family (zero Set allocation per request)
  const BILIBILI_SET = new Set([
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
  ]);
  const YOUTUBE_SET = new Set([
    "si",
    "pp",
    "feature",
    "attr_tag",
    "embeds_referring_euri",
    "source_ve_path",
  ]);
  const X_SET = new Set(["s", "t", "ref_src", "ref_url", "cxt", "cn"]);
  const ZHIHU_SET = new Set([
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
  ]);
  const REDDIT_SET = new Set([
    "share_id",
    "rdt",
    "ref",
    "ref_source",
    "ref_campaign",
    "correlation_id",
    "chainedposts",
  ]);

  // Host-specific high-confidence tracking parameters (strictly preserving functional & cashback/token params)
  const HOST_TRACKING_SETS = new Map([
    ["www.bilibili.com", BILIBILI_SET],
    ["m.bilibili.com", BILIBILI_SET],
    ["www.youtube.com", YOUTUBE_SET],
    ["m.youtube.com", YOUTUBE_SET],
    ["youtu.be", new Set(["si", "feature"])],
    ["x.com", X_SET],
    ["mobile.x.com", X_SET],
    ["twitter.com", X_SET],
    ["www.zhihu.com", ZHIHU_SET],
    ["zhuanlan.zhihu.com", ZHIHU_SET],
    // Preserve xsec_token and xsec_source on Xiaohongshu (required to open shared notes!)
    [
      "www.xiaohongshu.com",
      new Set([
        "xhsshare",
        "appuid",
        "apptime",
        "share_id",
        "share_channel",
        "share_from_user_hidden",
        "author_share",
        "shareredid",
      ]),
    ],
    // Preserve th, psc, k, node, rh, page and affiliate/cashback params (tag, ascsubtag, linkCode) on Amazon
    [
      "www.amazon.com",
      new Set([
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
      ]),
    ],
    ["www.reddit.com", REDDIT_SET],
    ["old.reddit.com", REDDIT_SET],
    ["www.instagram.com", new Set(["igsh", "igshid"])],
    [
      "www.tiktok.com",
      new Set([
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
      ]),
    ],
    ["open.spotify.com", new Set(["si", "nd", "dlsi"])],
    ["medium.com", new Set(["source", "gi"])],
    ["substack.com", new Set(["r", "triedredirect", "isfreemail"])],
  ]);

  const SENSITIVE_PATH_RE =
    /\/(?:api|i\/api|graphql|oauth|oauth2|login|signin|signup|logout|auth|sso|account|accounts|checkout|cart|pay|payment|callback|redirect|_next|static|assets|zhihu-clean-settings)(?:\/|$)/i;

  const NON_DOCUMENT_EXT_RE =
    /\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|m3u8|mpd|ts|vtt|ttml|json|xml|map|pdf|zip)$/i;

  const LOCAL_OR_PRIVATE_HOST_RE =
    /^(?:localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|[^/]+\.local|[^/]+\.internal)$/i;

  const CONTROL_OR_ENCODED_CRLF_RE = /[\r\n\x00-\x1f\x7f]|%0[da]|%00/i;
  const DOUBLE_ENCODED_HTTP_RE = /^https?%3a%2f%2f/i;
  const HTTP_SCHEME_RE = /^https?:\/\//i;
  const HTTP_PROTOCOL_RE = /^https?:$/i;
  const USERINFO_RE = /^https?:\/\/[^/?#]*@/i;

  function parseArgs(rawArg) {
    const cfg = {
      cleanTracking: true,
      bypassRedirect: true,
      debugLog: false,
    };
    if (typeof rawArg !== "string" || !rawArg) return cfg;
    const parts = rawArg.split("&");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      if (!(key in cfg)) continue;
      let val = part.slice(eq + 1).trim();
      if (val.length >= 2 && val.charCodeAt(0) === 34 && val.charCodeAt(val.length - 1) === 34) {
        val = val.slice(1, -1);
      }
      const low = val.toLowerCase();
      cfg[key] = low === "true" || low === "1";
    }
    return cfg;
  }

  function isSafeRedirectTarget(candidateStr, sourceUrlObj) {
    if (typeof candidateStr !== "string") return null;
    let trimmed = candidateStr.trim();
    if (!trimmed || trimmed.length > 4096) return null;

    // Decode up to 2 times if double-encoded (e.g. https%3A%2F%2F...)
    for (let i = 0; i < 2; i++) {
      if (DOUBLE_ENCODED_HTTP_RE.test(trimmed)) {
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
    if (!HTTP_SCHEME_RE.test(trimmed)) return null;
    // Reject raw control chars / CR / LF and percent-encoded CRLF/NUL (header injection guard)
    if (CONTROL_OR_ENCODED_CRLF_RE.test(trimmed)) return null;

    let target;
    try {
      target = new URL(trimmed);
    } catch {
      return null;
    }

    if (!HTTP_PROTOCOL_RE.test(target.protocol)) return null;
    // Reject embedded userinfo (user@host spoofing)
    if (target.username || target.password || USERINFO_RE.test(target.href)) return null;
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
    const rule = INTERSTITIAL_BY_HOST.get(urlObj.hostname.toLowerCase());
    if (!rule) return null;
    if (rule.pathPrefix !== "/" && !urlObj.pathname.startsWith(rule.pathPrefix)) return null;

    const params = rule.params;
    for (let i = 0; i < params.length; i++) {
      const rawVal = urlObj.searchParams.get(params[i]);
      if (!rawVal) continue;
      const target = isSafeRedirectTarget(rawVal, urlObj);
      if (target) return target;
    }
    return null;
  }

  function isNavigationDocumentRequest(headers, urlObj) {
    const pathname = urlObj.pathname;
    if (SENSITIVE_PATH_RE.test(pathname) || NON_DOCUMENT_EXT_RE.test(pathname)) {
      return false;
    }

    if (!headers || typeof headers !== "object") return true;

    // Single pass over request headers (zero Object.keys allocation)
    for (const k in headers) {
      const low = k.toLowerCase();
      if (low === "x-requested-with") {
        if (headers[k]) return false;
      } else if (low === "sec-fetch-mode") {
        const v = String(headers[k] ?? "").toLowerCase();
        if (v && v !== "navigate") return false;
      } else if (low === "sec-fetch-dest") {
        const v = String(headers[k] ?? "").toLowerCase();
        if (v && v !== "document" && v !== "empty") return false;
      } else if (low === "accept") {
        const v = String(headers[k] ?? "").toLowerCase();
        if (v && v.indexOf("text/html") === -1 && v.indexOf("*/*") === -1) return false;
      }
    }

    return true;
  }

  function shouldStripParam(paramLower, hostSpecificSet) {
    if (GLOBAL_TRACKING_EXACT.has(paramLower)) return true;
    if (paramLower.startsWith("utm_")) return true;
    if (hostSpecificSet && hostSpecificSet.has(paramLower)) return true;
    return false;
  }

  function cleanTrackingParams(urlObj, enforceAllowlistedHost) {
    if (!urlObj.search) return { changed: false, url: urlObj };
    const hostSet = HOST_TRACKING_SETS.get(urlObj.hostname.toLowerCase()) || null;
    if (enforceAllowlistedHost && !hostSet) {
      return { changed: false, url: urlObj };
    }

    // Fast pre-scan: avoid allocating a cloned URL when no tracking params exist
    let toRemove = null;
    for (const key of urlObj.searchParams.keys()) {
      if (shouldStripParam(key.toLowerCase(), hostSet)) {
        if (!toRemove) toRemove = [];
        toRemove.push(key);
      }
    }
    if (!toRemove) return { changed: false, url: urlObj };

    const cleaned = new URL(urlObj.href);
    for (let i = 0; i < toRemove.length; i++) {
      cleaned.searchParams.delete(toRemove[i]);
    }

    if (cleaned.href === urlObj.href) {
      return { changed: false, url: urlObj };
    }
    return { changed: true, url: cleaned, removedCount: toRemove.length };
  }

  function processRequest(request, rawArg) {
    if (!request || typeof request.url !== "string") return null;

    // Only operate on GET requests
    const method = request.method;
    if (method && String(method).toUpperCase() !== "GET") return null;

    // Quick exit if URL has no query string
    if (request.url.indexOf("?") === -1) return null;

    const cfg = parseArgs(rawArg);
    if (!cfg.cleanTracking && !cfg.bypassRedirect) return null;

    let urlObj;
    try {
      urlObj = new URL(request.url);
    } catch {
      return null;
    }

    if (!HTTP_PROTOCOL_RE.test(urlObj.protocol)) return null;

    // 1. Interstitial redirect bypass (takes priority; if enabled, also cleans the target URL)
    if (cfg.bypassRedirect) {
      const bypassed = tryBypassInterstitial(urlObj);
      if (bypassed) {
        let finalTarget = bypassed;
        if (cfg.cleanTracking && bypassed.search && !SENSITIVE_PATH_RE.test(bypassed.pathname)) {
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
})();
