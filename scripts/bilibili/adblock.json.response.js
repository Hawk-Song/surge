// BiliBili ADBlock — Lightweight Pure-JSC JSON Response Handler (Hawk-Song/surge)
// Extracted from Biliverse ADBlock v0.7.5 + bilibiliEx enhancements so JSON endpoints
// execute in fast JSC (~12 KB) without loading the 1.1 MB Protobuf/pako WKWebView bundle.
"use strict";

(() => {
  if (typeof $response === "undefined" || !$response || typeof $response.body !== "string" || !$response.body) {
    if (typeof $done === "function") $done({});
    return;
  }

  const rawUrl = typeof $request !== "undefined" && $request && typeof $request.url === "string" ? $request.url : "";
  if (!rawUrl) {
    $done({});
    return;
  }

  const headers = $response.headers || {};
  const rawCt = headers["Content-Type"] || headers["content-type"] || "";
  const ct = String(rawCt).split(";")[0].trim().toLowerCase();
  if (ct && ct !== "application/json" && ct !== "text/json") {
    $done({});
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    $done({});
    return;
  }

  const PCDN_HOSTS = [
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirroralib.bilivideo.com",
    "upos-sz-mirroralio1.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-mirrorcosb.bilivideo.com",
    "upos-sz-mirrorcoso1.bilivideo.com",
    "upos-sz-mirrorcosov.bilivideo.com",
    "upos-sz-mirrorhw.bilivideo.com",
    "upos-sz-mirrorhwo1.bilivideo.com",
    "upos-sz-mirror08c.bilivideo.com",
    "upos-sz-mirrorhwov.bilivideo.com",
  ];
  // .pop() picks from the end first: overseas mirrors preferred for US default
  const FALLBACK_MIRRORS = [
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirrorhwov.bilivideo.com",
    "upos-sz-mirrorcosov.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
  ];

  const TRACKING_PARAMS = new Set([
    "bsource", "from_comid", "from_source", "from_spmid", "from_trackid",
    "live_from", "msource", "report_flow_data", "search_from_source", "seid",
    "share_medium", "share_plat", "share_session_id", "share_source", "share_tag",
    "spm_id_from", "spmid", "track_id", "trackid", "unique_k", "vd_source",
  ]);
  const LIVE_TRACKING_PARAMS = new Set(["trackid"]);
  const TRACKING_FIELDS = new Set(["report_flow_data", "track_id", "trackid"]);
  const URL_FIELDS = new Set([
    "appUrlSchema", "app_url_schema", "jumpUri", "jumpUrl",
    "jump_uri", "jump_url", "link", "pcUrl", "pc_url", "uri", "url",
  ]);
  const STORY_AD_GOTOS = new Set([
    "vertical_ad_av", "vertical_ad_picture", "vertical_ad_live", "vertical_pgc",
  ]);
  const CM_AD_GOTOS = new Set(["ad_web_s", "ad_av", "ad_web_gif"]);
  const INLINE_AD_GOTOS = new Set([
    "ad_player", "ad_inline_3d", "ad_inline_eggs", "ad_inline_live",
  ]);
  const CACHE_CM_AD_GOTOS = new Set([
    "ad_web_s", "ad_av", "ad_web_gif", "ad_player", "ad_inline_3d", "ad_inline_eggs", "ad_inline_live",
  ]);
  const PGC_EMPTY_MODULE_IDS = new Set([241, 1283, 1284, 1441]);
  const BLOCKED_LIVE_BIZ = new Set([33, 36, 162, 186]);
  const SPLASH_DROP_KEYS = ["account", "event_list", "preload", "show"];
  const LIVE_ROOM_NULL_KEYS = ["big_card_info", "function_card", "progress_for_widget"];

  const RE_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
  const RE_V_RES = /^\/v\d\/resource\//;
  const RE_IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
  const RE_UPOS_GOOD = /^(?:upos-\w+-(?!302)[^.]+|(?:upos|proxy)-tf-[^.]+)\.(?:bilivideo|akamaized)\.(?:com|net)$/;
  const RE_UPOS_NON_ALI_COS = /^upos-\w+-mirror(?!cos|ali)/;

  function lookup(obj, key) {
    if (!obj || typeof obj !== "object") return undefined;
    if (key in obj) return obj[key];
    let cur = obj;
    for (const seg of key.split(".")) {
      if (!cur || typeof cur !== "object" || !(seg in cur)) return undefined;
      cur = cur[seg];
    }
    return cur;
  }

  function parseArgs() {
    const cfg = {
      Splash: true,
      FeedAD: true,
      FeedVideoOnly: false,
      FeedActivity: false,
      FeedVertical: false,
      FeedBlockUpLiveList: "",
      FeedStory: true,
      FeedStoryCommercial: true,
      SearchHotSearch: true,
      SearchDiscover: true,
      PGCAD: true,
      ViewAD: true,
      XliveAD: true,
      XliveBanner: true,
      XliveRemoveTrackingCallbacks: false,
      XliveRemovePreloadTracking: false,
      CDNOptimize: true,
      CDNHost: 3,
      PrivacyTracking: true,
      PrivacyStrict: false,
      Storage: "Argument",
    };
    const rawMap = {};
    try {
      if (typeof $argument === "string" && $argument) {
        const trimmed = $argument.trim();
        if (trimmed.charCodeAt(0) === 123) {
          Object.assign(rawMap, JSON.parse(trimmed));
        } else {
          for (const part of trimmed.split("&")) {
            const eq = part.indexOf("=");
            if (eq < 0) continue;
            const k = part.slice(0, eq).trim();
            let v = part.slice(eq + 1).trim();
            if (v.length >= 2 && v.charCodeAt(0) === 34 && v.charCodeAt(v.length - 1) === 34) {
              v = v.slice(1, -1);
            }
            rawMap[k] = v;
          }
        }
      } else if (typeof $argument === "object" && $argument) {
        Object.assign(rawMap, $argument);
      }
    } catch {}

    const storageMode = lookup(rawMap, "Storage");
    if (storageMode === "database") return cfg;
    if (storageMode === "PersistentStore" && typeof $persistentStore !== "undefined") {
      try {
        const stored = $persistentStore.read("@Biliverse.ADBlock.Settings");
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && typeof parsed === "object") Object.assign(rawMap, parsed);
        }
      } catch {}
    }

    const parseBool = (key, fallback) => {
      const v = lookup(rawMap, key);
      if (v === undefined) return fallback;
      if (v === true || v === 1 || v === "true" || v === "1") return true;
      if (v === false || v === 0 || v === "false" || v === "0") return false;
      return fallback;
    };

    cfg.Splash = parseBool("Splash", cfg.Splash);
    cfg.FeedAD = parseBool("Feed.AD", cfg.FeedAD);
    cfg.FeedVideoOnly = parseBool("Feed.VideoOnly", cfg.FeedVideoOnly);
    cfg.FeedActivity = parseBool("Feed.Activity", cfg.FeedActivity);
    cfg.FeedVertical = parseBool("Feed.Vertical", cfg.FeedVertical);
    const upList = lookup(rawMap, "Feed.BlockUpLiveList");
    if (upList !== undefined && upList !== null) cfg.FeedBlockUpLiveList = String(upList);
    cfg.FeedStory = parseBool("Feed.Story", cfg.FeedStory);
    cfg.FeedStoryCommercial = parseBool("Feed.StoryCommercial", cfg.FeedStoryCommercial);
    cfg.SearchHotSearch = parseBool("Search.HotSearch", cfg.SearchHotSearch);
    cfg.SearchDiscover = parseBool("Search.Discover", cfg.SearchDiscover);
    cfg.PGCAD = parseBool("PGC.AD", cfg.PGCAD);
    cfg.ViewAD = parseBool("View.AD", cfg.ViewAD);
    cfg.XliveAD = parseBool("Xlive.AD", cfg.XliveAD);
    cfg.XliveBanner = parseBool("Xlive.Banner", cfg.XliveBanner);
    cfg.XliveRemoveTrackingCallbacks = parseBool("Xlive.RemoveTrackingCallbacks", cfg.XliveRemoveTrackingCallbacks);
    cfg.XliveRemovePreloadTracking = parseBool("Xlive.RemovePreloadTracking", cfg.XliveRemovePreloadTracking);
    cfg.CDNOptimize = parseBool("CDN.Optimize", cfg.CDNOptimize);
    const rawHost = lookup(rawMap, "CDN.Host");
    if (rawHost !== undefined) {
      const idx = Number.parseInt(String(rawHost), 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < PCDN_HOSTS.length) cfg.CDNHost = idx;
    }
    cfg.PrivacyTracking = parseBool("Privacy.Tracking", cfg.PrivacyTracking);
    cfg.PrivacyStrict = parseBool("Privacy.Strict", cfg.PrivacyStrict);
    return cfg;
  }

  function isObject(v) {
    return v !== null && typeof v === "object";
  }

  function sanitizeUrl(str, paramSet) {
    if (typeof str !== "string" || str.length === 0 || str.indexOf("?") === -1) return str;
    const protoRelative = str.startsWith("//");
    if (!protoRelative && !RE_SCHEME.test(str)) return str;
    try {
      const u = new URL(str, "https://www.bilibili.com");
      let dirty = false;
      const toDel = [];
      for (const k of u.searchParams.keys()) {
        if (paramSet.has(k.toLowerCase())) toDel.push(k);
      }
      if (toDel.length === 0) return str;
      for (let i = 0; i < toDel.length; i++) u.searchParams.delete(toDel[i]);
      dirty = true;
      if (!dirty) return str;
      const out = u.toString();
      return protoRelative ? out.replace(/^https:/, "") : out;
    } catch {
      return str;
    }
  }

  function cleanTracking(node) {
    if (Array.isArray(node)) {
      let c = 0;
      for (let i = 0; i < node.length; i++) c += cleanTracking(node[i]);
      return c;
    }
    if (!isObject(node)) return 0;
    let c = 0;
    for (const k in node) {
      const v = node[k];
      if (TRACKING_FIELDS.has(k)) {
        if (v !== undefined) {
          node[k] = undefined;
          c++;
        }
        continue;
      }
      if (typeof v === "string") {
        if (URL_FIELDS.has(k)) {
          const next = sanitizeUrl(v, TRACKING_PARAMS);
          if (next !== v) {
            node[k] = next;
            c++;
          }
        }
        continue;
      }
      if (isObject(v)) c += cleanTracking(v);
    }
    return c;
  }

  function isFeedAd(item) {
    if (!isObject(item)) return false;
    const ctVal = typeof item.card_type === "string" ? item.card_type : "";
    const cgVal = typeof item.card_goto === "string" ? item.card_goto : "";
    return (
      ctVal.startsWith("cm_") ||
      cgVal.startsWith("ad_") ||
      item.goto === "ad" ||
      item.is_ad === true ||
      Boolean(item.ad_info)
    );
  }

  function isStoryAd(item) {
    return isObject(item) && STORY_AD_GOTOS.has(item.card_goto);
  }

  function isStoryCommercialMeta(meta) {
    if (!isObject(meta)) return false;
    if (meta.text === "助TA必火") return true;
    if (typeof meta.link !== "string" || !meta.link.includes("cm.bilibili.com")) return false;
    try {
      const u = new URL(meta.link);
      return u.hostname === "cm.bilibili.com" && u.pathname === "/fly-h5";
    } catch {
      return false;
    }
  }

  function cleanStoryItem(item, cleanCommercial, cleanTrack) {
    if (!isObject(item)) return 0;
    let c = 0;
    if (cleanCommercial && Array.isArray(item.share_bottom_button)) {
      const before = item.share_bottom_button.length;
      item.share_bottom_button = item.share_bottom_button.filter(
        (btn) =>
          !isObject(btn) ||
          btn.type !== 20 ||
          !Array.isArray(btn.button_metas) ||
          !btn.button_metas.some(isStoryCommercialMeta)
      );
      if (item.share_bottom_button.length !== before) c++;
    }
    if (cleanTrack) c += cleanTracking(item);
    return c;
  }

  function isLiveCardAd(card) {
    if (!isObject(card)) return false;
    if (card.is_ad === true || card.is_ad === 1 || card.is_ad === "1") return true;
    if (card.show_ad_icon === true || card.show_ad_icon === 1 || card.show_ad_icon === "1") return true;
    const tr = card.ad_transparent_content;
    if (typeof tr === "string") return tr.trim().length > 0;
    if (isObject(tr)) return Object.keys(tr).length > 0;
    return Boolean(tr);
  }

  function cleanLiveCard(card, track, callbacks, preloadTrack) {
    if (!isObject(card)) return 0;
    let c = 0;
    if (track) {
      if (card.trackid !== undefined) { card.trackid = undefined; c++; }
      if (card.track_id !== undefined) { card.track_id = undefined; c++; }
      if (card.report_flow_data !== undefined) { card.report_flow_data = undefined; c++; }
      if (typeof card.link === "string") {
        const next = sanitizeUrl(card.link, LIVE_TRACKING_PARAMS);
        if (next !== card.link) { card.link = next; c++; }
      }
    }
    if (callbacks) {
      if (card.show_callback !== undefined) { card.show_callback = undefined; c++; }
      if (card.click_callback !== undefined) { card.click_callback = undefined; c++; }
    }
    if (preloadTrack && isObject(card.subtitle_style) && typeof card.subtitle_style.link === "string") {
      const next = sanitizeUrl(card.subtitle_style.link, LIVE_TRACKING_PARAMS);
      if (next !== card.subtitle_style.link) { card.subtitle_style.link = next; c++; }
    }
    return c;
  }

  function classifyCdn(u) {
    const host = u.hostname;
    const p = u.pathname;
    if (
      RE_V_RES.test(p) &&
      (RE_IPV4.test(host) ||
        host.endsWith(".mcdn.bilivideo.cn") ||
        host.endsWith(".mcdn.bilivideo.com") ||
        host.endsWith(".mcdn.bilivideo.net"))
    ) {
      return 4;
    }
    if (host.endsWith(".mountaintoys.cn") && p.startsWith("/v1/resource/")) return 5;
    if (p.startsWith("/upgcxcode/")) {
      const os = u.searchParams.get("os") || "";
      if (host === "upos-sz-mirror14b.bilivideo.com" || os === "mcdn" || os === "302ppio" || os === "bcache") return 2;
      if (RE_UPOS_GOOD.test(host)) return host.includes("mirror") ? 1 : 3;
      return 2;
    }
    return 6;
  }

  function rewriteCdn(raw, targetHost) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      return { url: raw, priority: 6, hostname: null };
    }
    const priority = classifyCdn(u);
    const hostname = u.hostname;
    if (priority === 2 || (priority === 1 && RE_UPOS_NON_ALI_COS.test(hostname))) {
      u.protocol = "http";
      u.port = "";
      u.hostname = targetHost;
      return { url: u.href, priority, hostname };
    }
    if (priority === 4) {
      const next = new URL("http://proxy-tf-all-ws.bilivideo.com/");
      next.searchParams.set("url", u.href);
      return { url: next.href, priority, hostname };
    }
    return { url: raw, priority, hostname };
  }

  function optimizeUrlList(urls, targetHost) {
    const items = urls.map((raw, index) => {
      const r = rewriteCdn(raw, targetHost);
      return { url: r.url, priority: r.priority, hostname: r.hostname, raw, index };
    });
    const existingHosts = new Set([targetHost]);
    let mirrorLike = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.priority === 1 || it.priority === 2) {
        if (it.hostname) existingHosts.add(it.hostname);
        if (!mirrorLike) mirrorLike = it.raw;
      }
    }
    let availableHosts = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.priority !== 5) continue;
      if (!availableHosts) availableHosts = FALLBACK_MIRRORS.filter((h) => !existingHosts.has(h));
      const nextHost = availableHosts.pop();
      if (mirrorLike && nextHost) {
        try {
          const next = new URL(mirrorLike);
          next.protocol = "http";
          next.port = "";
          next.hostname = nextHost;
          it.url = next.href;
        } catch {}
      }
    }
    items.sort((a, b) => a.priority - b.priority || a.index - b.index);
    return items.map((it) => it.url);
  }

  function optimizePreloadUri(raw, targetHost) {
    if (typeof raw !== "string" || !raw.startsWith("bilibili:") || raw.indexOf("player_preload=") === -1) return raw;
    let u;
    let preload;
    try {
      u = new URL(raw);
      preload = JSON.parse(u.searchParams.get("player_preload"));
    } catch {
      return raw;
    }
    const dash = preload && preload.dash;
    if (!isObject(dash)) return raw;
    const resources = [];
    if (Array.isArray(dash.video)) resources.push(...dash.video);
    if (Array.isArray(dash.audio)) resources.push(...dash.audio);
    if (dash.dolby && Array.isArray(dash.dolby.audio)) resources.push(...dash.dolby.audio);
    if (isObject(dash.solution)) {
      for (const k in dash.solution) {
        const val = dash.solution[k];
        if (val && Array.isArray(val.video)) resources.push(...val.video);
      }
    }
    let changed = false;
    for (let i = 0; i < resources.length; i++) {
      const res = resources[i];
      if (!res || typeof res.base_url !== "string") continue;
      const orig = [res.base_url];
      if (Array.isArray(res.backup_url)) {
        for (let j = 0; j < res.backup_url.length; j++) {
          if (typeof res.backup_url[j] === "string") orig.push(res.backup_url[j]);
        }
      }
      const sorted = optimizeUrlList(orig, targetHost);
      let same = sorted.length === orig.length;
      if (same) {
        for (let j = 0; j < sorted.length; j++) {
          if (sorted[j] !== orig[j]) { same = false; break; }
        }
      }
      if (same) continue;
      res.base_url = sorted[0];
      res.backup_url = sorted.slice(1);
      changed = true;
    }
    if (!changed) return raw;
    u.searchParams.set("player_preload", JSON.stringify(preload));
    return u.href;
  }

  function readStoreJson(key, fallback) {
    if (typeof $persistentStore === "undefined") return fallback;
    try {
      const raw = $persistentStore.read(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStoreJson(key, val) {
    if (typeof $persistentStore === "undefined") return;
    try {
      $persistentStore.write(JSON.stringify(val), key);
    } catch {}
  }

  function fetchFeedRefill() {
    if (typeof $httpClient === "undefined" || typeof $httpClient.get !== "function") {
      return Promise.resolve([]);
    }
    return new Promise((resolve) => {
      $httpClient.get({ url: $request.url, headers: $request.headers }, (err, _resp, body) => {
        if (err || !body) return resolve([]);
        try {
          const parsed = JSON.parse(body);
          if (!Array.isArray(parsed?.data?.items)) return resolve([]);
          const kept = [];
          for (let i = 0; i < parsed.data.items.length; i++) {
            const it = parsed.data.items[i];
            if (!isObject(it) || isFeedAd(it)) continue;
            const ctVal = it.card_type;
            const cgVal = it.card_goto;
            if (ctVal && cgVal) {
              if (ctVal === "banner_v8" && cgVal === "banner") continue;
              if (ctVal === "cm_v2" && CACHE_CM_AD_GOTOS.has(cgVal)) continue;
              if (ctVal === "small_cover_v10" && cgVal === "game") continue;
              if (ctVal === "cm_double_v9" && cgVal === "ad_inline_av") continue;
              if (ctVal === "large_cover_v9" && cgVal === "inline_av_v2") continue;
              if (it.goto === "vertical_av") continue;
            }
            kept.push(it);
          }
          resolve(kept);
        } catch {
          resolve([]);
        }
      });
    });
  }

  async function main() {
    const cfg = parseArgs();
    const host = parsedUrl.hostname;
    const pathname = parsedUrl.pathname;
    const cdnHost = PCDN_HOSTS[cfg.CDNHost] || PCDN_HOSTS[3];

    let m;
    try {
      m = JSON.parse($response.body);
    } catch {
      $done({});
      return;
    }
    if (!isObject(m)) {
      $done({});
      return;
    }

    let modified = false;

    if (host === "app.bilibili.com" || host === "app.biliapi.net" || host === "app.biliapi.com") {
      if (
        pathname === "/x/v2/splash/show" ||
        pathname === "/x/v2/splash/list" ||
        pathname === "/x/v2/splash/brand/list" ||
        pathname === "/x/v2/splash/event/list2"
      ) {
        if (cfg.Splash && isObject(m.data)) {
          for (let i = 0; i < SPLASH_DROP_KEYS.length; i++) {
            const k = SPLASH_DROP_KEYS[i];
            if (k in m.data) {
              delete m.data[k];
              modified = true;
            }
          }
          if ("max_time" in m.data && m.data.max_time !== 0) {
            m.data.max_time = 0;
            modified = true;
          }
          if ("min_interval" in m.data && m.data.min_interval !== 31536000) {
            m.data.min_interval = 31536000;
            modified = true;
          }
          if ("pull_interval" in m.data && m.data.pull_interval !== 31536000) {
            m.data.pull_interval = 31536000;
            modified = true;
          }
          if (pathname === "/x/v2/splash/brand/list" && Array.isArray(m.data.list) && m.data.list.length > 0) {
            m.data.list = [];
            modified = true;
          }
        }
      } else if (pathname === "/x/v2/feed/index") {
        if (m.code === 0 && isObject(m.data) && Array.isArray(m.data.items) && m.data.items.length > 0) {
          if (cfg.FeedAD) {
            const isPhone = parsedUrl.searchParams.get("device") === "phone";
            const blockUpSet = cfg.FeedBlockUpLiveList
              ? new Set(cfg.FeedBlockUpLiveList.split(",").map((s) => s.trim()).filter(Boolean))
              : null;
            let cachePool = null;
            let cacheDirty = false;
            const popReplacement = async () => {
              if (cachePool === null) {
                const loaded = readStoreJson("@Biliverse.Index.Caches", []);
                cachePool = Array.isArray(loaded) ? loaded : [];
              }
              if (cachePool.length === 0) {
                const refilled = await fetchFeedRefill();
                if (refilled.length > 0) cachePool = refilled;
              }
              if (cachePool.length > 0) {
                cacheDirty = true;
                return cachePool.pop();
              }
              return undefined;
            };

            const nextItems = [];
            let listChanged = false;
            for (let i = 0; i < m.data.items.length; i++) {
              let item = m.data.items[i];
              if (!isObject(item)) {
                nextItems.push(item);
                continue;
              }
              const ctVal = item.card_type;
              const cgVal = item.card_goto;
              const gotoVal = item.goto;
              let drop = false;

              if (ctVal && cgVal) {
                if ((ctVal === "banner_v8" || ctVal === "banner_ipad_v8") && cgVal === "banner") {
                  if (cfg.FeedActivity) {
                    const adCaches = readStoreJson("@Biliverse.ADBlock.Caches", {});
                    adCaches.banner_hash = item.hash;
                    writeStoreJson("@Biliverse.ADBlock.Caches", adCaches);
                    drop = true;
                  } else if (Array.isArray(item.banner_item)) {
                    const before = item.banner_item.length;
                    item.banner_item = item.banner_item.filter((b) => b && b.type !== "ad" && b.type !== "ad_inline");
                    if (item.banner_item.length !== before) modified = true;
                  }
                } else if ((ctVal === "cm_v2" || ctVal === "cm_v1") && CM_AD_GOTOS.has(cgVal)) {
                  if (!isPhone) {
                    drop = true;
                  } else {
                    const rep = await popReplacement();
                    listChanged = true;
                    if (rep !== undefined) item = rep;
                    else drop = true;
                  }
                } else if (gotoVal === "live" && ctVal === "small_cover_v9") {
                  if (blockUpSet && blockUpSet.has(String(item?.args?.up_id))) {
                    const rep = await popReplacement();
                    listChanged = true;
                    if (rep !== undefined) item = rep;
                    else drop = true;
                  }
                } else if (ctVal === "cm_v2" && INLINE_AD_GOTOS.has(cgVal)) {
                  drop = true;
                } else if (ctVal === "small_cover_v10" && cgVal === "game") {
                  if (!isPhone) {
                    drop = true;
                  } else {
                    const rep = await popReplacement();
                    listChanged = true;
                    if (rep !== undefined) item = rep;
                    else drop = true;
                  }
                } else if (ctVal === "cm_double_v9" && cgVal === "ad_inline_av") {
                  drop = true;
                } else if (gotoVal === "vertical_av" && cfg.FeedVertical) {
                  const rep = await popReplacement();
                  listChanged = true;
                  if (rep !== undefined) item = rep;
                  else drop = true;
                }
              }

              if (!drop && isFeedAd(item)) drop = true;
              if (drop) {
                listChanged = true;
              } else {
                nextItems.push(item);
              }
            }
            if (cacheDirty) writeStoreJson("@Biliverse.Index.Caches", cachePool);
            if (listChanged) {
              m.data.items = nextItems;
              modified = true;
            }
          }

          if (cfg.FeedVideoOnly) {
            const before = m.data.items.length;
            m.data.items = m.data.items.filter(
              (item) =>
                isObject(item) &&
                !item.banner_item &&
                !item.ad_info &&
                item.goto !== "ad" &&
                item.is_ad !== true &&
                item.is_ad !== 1 &&
                item.is_ad !== "1" &&
                item.card_goto === "av" &&
                (item.card_type === "small_cover_v2" ||
                  item.card_type === "large_cover_single_v9" ||
                  item.card_type === "large_cover_v1")
            );
            if (m.data.items.length !== before) modified = true;
          }

          const doTrack = cfg.PrivacyTracking || cfg.PrivacyStrict;
          for (let i = 0; i < m.data.items.length; i++) {
            const item = m.data.items[i];
            if (!isObject(item)) continue;
            if (doTrack && cleanTracking(item) > 0) modified = true;
            if (cfg.CDNOptimize && typeof item.uri === "string") {
              const nextUri = optimizePreloadUri(item.uri, cdnHost);
              if (nextUri !== item.uri) {
                item.uri = nextUri;
                modified = true;
              }
            }
          }
        }
      } else if (pathname === "/x/v2/feed/index/story" || pathname === "/x/v2/feed/index/relate/story") {
        if (isObject(m.data) && Array.isArray(m.data.items)) {
          const doTrack = cfg.PrivacyTracking || cfg.PrivacyStrict;
          if (cfg.FeedStory) {
            const before = m.data.items.length;
            m.data.items = m.data.items.filter((item) => isObject(item) && !isFeedAd(item) && !isStoryAd(item));
            if (m.data.items.length !== before) modified = true;
          }
          for (let i = 0; i < m.data.items.length; i++) {
            const item = m.data.items[i];
            if (cleanStoryItem(item, cfg.FeedStoryCommercial, doTrack) > 0) modified = true;
            if (pathname === "/x/v2/feed/index/story" && cfg.CDNOptimize && isObject(item) && typeof item.uri === "string") {
              const nextUri = optimizePreloadUri(item.uri, cdnHost);
              if (nextUri !== item.uri) {
                item.uri = nextUri;
                modified = true;
              }
            }
          }
        }
      } else if (pathname === "/x/v2/search/square") {
        if (Array.isArray(m.data)) {
          const before = m.data.length;
          m.data = m.data.filter((item) => {
            if (!isObject(item)) return true;
            if (cfg.SearchHotSearch && item.type === "trending") return false;
            if (cfg.SearchDiscover && item.type === "recommend") return false;
            return true;
          });
          if (m.data.length !== before) modified = true;
        }
      }
    } else if (host === "api.bilibili.com" || host === "api.biliapi.net") {
      if (pathname === "/x/vip/ads/materials") {
        if (cfg.ViewAD) {
          m = { code: -404, message: "-404", ttl: 1, data: null };
          modified = true;
        }
      } else if (pathname === "/pgc/page/bangumi" || pathname === "/pgc/page/cinema/tab") {
        if (cfg.PGCAD && Array.isArray(m.result?.modules)) {
          for (let i = 0; i < m.result.modules.length; i++) {
            const mod = m.result.modules[i];
            if (!isObject(mod) || typeof mod.style !== "string") continue;
            if (mod.style.startsWith("banner") && Array.isArray(mod.items)) {
              const before = mod.items.length;
              mod.items = mod.items.filter((it) => typeof it?.link === "string" && it.link.includes("play"));
              if (mod.items.length !== before) modified = true;
            } else if (mod.style.startsWith("function") && Array.isArray(mod.items)) {
              const before = mod.items.length;
              mod.items = mod.items.filter((it) => typeof it?.blink === "string" && it.blink.startsWith("bilibili"));
              if (mod.items.length !== before) modified = true;
            } else if ((PGC_EMPTY_MODULE_IDS.has(mod.module_id) || mod.style.startsWith("tip")) && Array.isArray(mod.items) && mod.items.length > 0) {
              mod.items = [];
              modified = true;
            }
          }
        }
      } else if (pathname === "/x/web-interface/wbi/index/top/feed/rcmd") {
        if (cfg.FeedAD && Array.isArray(m.data?.item)) {
          const before = m.data.item.length;
          m.data.item = m.data.item.filter((it) => it?.goto !== "ad");
          if (m.data.item.length !== before) modified = true;
        }
      }
    } else if (host === "api.live.bilibili.com" || host === "api.live.biliapi.net") {
      const doTrack = cfg.PrivacyTracking || cfg.PrivacyStrict;
      const doCb = cfg.XliveRemoveTrackingCallbacks || cfg.PrivacyStrict;
      const doPreload = cfg.XliveRemovePreloadTracking;
      if (pathname === "/xlive/app-interface/v2/index/feed") {
        if (isObject(m.data) && Array.isArray(m.data.card_list)) {
          const before = m.data.card_list.length;
          m.data.card_list = m.data.card_list.filter((card) => {
            if (!isObject(card)) return true;
            if (cfg.XliveBanner && card.card_type === "banner_v2") return false;
            if (cfg.XliveAD && card.card_type === "activity_card_v1") return false;
            const cd = card.card_data;
            const small = cd?.small_card_v1;
            if (cfg.XliveAD && isLiveCardAd(small)) return false;
            if (doTrack || doCb || doPreload) {
              if (cleanLiveCard(small, doTrack, doCb, doPreload) > 0) modified = true;
              if (isObject(cd)) {
                for (const k in cd) {
                  const sub = cd[k];
                  if (sub && Array.isArray(sub.list)) {
                    for (let j = 0; j < sub.list.length; j++) {
                      if (cleanLiveCard(sub.list[j], doTrack, doCb, doPreload) > 0) modified = true;
                    }
                  }
                }
              }
            }
            return true;
          });
          if (m.data.card_list.length !== before) modified = true;
        }
      } else if (pathname === "/xlive/app-interface/v2/room/recList") {
        if (isObject(m.data) && Array.isArray(m.data.list)) {
          if (cfg.XliveAD) {
            const before = m.data.list.length;
            m.data.list = m.data.list.filter((it) => !isLiveCardAd(it));
            if (m.data.list.length !== before) modified = true;
          }
          if (doTrack || doCb || doPreload) {
            for (let i = 0; i < m.data.list.length; i++) {
              if (cleanLiveCard(m.data.list[i], doTrack, doCb, doPreload) > 0) modified = true;
            }
          }
        }
      } else if (pathname === "/xlive/app-room/v1/index/getInfoByRoom") {
        if (cfg.XliveAD && isObject(m.data)) {
          if ("activity_banner_info" in m.data) {
            delete m.data.activity_banner_info;
            modified = true;
          }
          if (m.data.shopping_info && m.data.shopping_info.is_show !== 0) {
            m.data.shopping_info = { is_show: 0 };
            modified = true;
          }
          for (let i = 0; i < LIVE_ROOM_NULL_KEYS.length; i++) {
            const f = LIVE_ROOM_NULL_KEYS[i];
            if (f in m.data && m.data[f] !== null) {
              m.data[f] = null;
              modified = true;
            }
          }
          const tabInfo = m.data.new_tab_info;
          if (isObject(tabInfo)) {
            if (Array.isArray(tabInfo.outer_list) && tabInfo.outer_list.length > 0) {
              const before = tabInfo.outer_list.length;
              tabInfo.outer_list = tabInfo.outer_list.filter((it) => it?.biz_id !== 33);
              if (tabInfo.outer_list.length !== before) modified = true;
            }
            if (Array.isArray(tabInfo.candidate_list)) {
              const before = tabInfo.candidate_list.length;
              tabInfo.candidate_list = tabInfo.candidate_list.filter(
                (it) => !(isObject(it) && BLOCKED_LIVE_BIZ.has(it.biz_id))
              );
              if (tabInfo.candidate_list.length !== before) modified = true;
            }
            if (Array.isArray(tabInfo.v2_outer_list)) {
              for (let i = 0; i < tabInfo.v2_outer_list.length; i++) {
                const entry = tabInfo.v2_outer_list[i];
                if (isObject(entry) && Array.isArray(entry.indices)) {
                  const before = entry.indices.length;
                  entry.indices = entry.indices.filter((id) => !BLOCKED_LIVE_BIZ.has(id));
                  if (entry.indices.length !== before) modified = true;
                }
              }
            }
          }
        }
      }
    }

    $done(modified ? { body: JSON.stringify(m) } : {});
  }

  main().catch(() => {
    $done({});
  });
})();
