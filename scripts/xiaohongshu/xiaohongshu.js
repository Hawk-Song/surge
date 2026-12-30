/**
 * 小红书 / RedNote 综合去广告、净化、去水印与画质增强脚本（本地维护增强版）
 *
 * 合并自开源社区优秀实践并修复已知缺陷：
 * - fmz200/wool_scripts：搜索/开屏/信息流/评论区去水印与画质增强基础框架
 * - RuCu6 / Repcz：v4 视频流广告过滤、UI 节日侧边栏净化、详情页新增挂件清理、下载按钮置顶解锁
 * - zirawell/R-Store：纯净移除 red_id、全版本路由兼容
 * - xchun5678/surge：修复 9.55+ 评论区实况照片与视频去水印（递归收割原流 + 有界统一缓存，根治 else-if 互斥 Bug）
 * - elliotl1l & master-zen：零日志刷屏、按需序列化（modified 标记）、完整广告字段识别与 fail-open 保护
 * - meichiny/rednote-feed-time：可选首页信息流笔记发布时间显示（本地 ObjectId 解码）
 *
 * 安全保证：纯本地 JSON 转换，0 外部网络请求，无 eval / 动态代码执行，无凭据读取。
 */

(() => {
  "use strict";

  const STORE_LIVE_PHOTO = "xhs_live_photo_map";
  const STORE_VIDEO_FEED = "xhs_video_feed_map";
  const STORE_COMMENT_MEDIA = "xhs_comment_media_map";

  const SPLASH_FUTURE_START = 3818332800; // 2090-12-31 00:00:00 UTC
  const SPLASH_FUTURE_END = 3818419199;   // 2090-12-31 23:59:59 UTC
  const MIN_VALID_NOTE_TS = 1356998400;   // 2013-01-01 00:00:00 UTC

  const AD_MODEL_TYPES = new Set([
    "ad",
    "ads",
    "advertisement",
    "sponsored",
    "ad_card",
    "brand_ad",
  ]);

  const COMMENT_DOWNLOAD_URL_FIELDS = [
    "video_url",
    "download_url",
    "master_url",
    "origin_url",
    "url",
  ];

  function isPlainObject(val) {
    return val !== null && typeof val === "object" && !Array.isArray(val);
  }

  function hasOwn(obj, key) {
    return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isTruthyFlag(val) {
    return val === true || val === 1 || val === "1";
  }

  function parseBool(val, fallback) {
    if (typeof val === "boolean") return val;
    if (typeof val !== "string") return fallback;
    const s = val.trim().toLowerCase();
    if (!s || (s.startsWith("{{{") && s.endsWith("}}}"))) return fallback;
    if (s === "true" || s === "1" || s === "on" || s === "yes") return true;
    if (s === "false" || s === "0" || s === "off" || s === "no") return false;
    return fallback;
  }

  function parseQuality(val, fallback) {
    if (typeof val !== "string") return fallback;
    const s = val.trim().toLowerCase();
    if (s === "2k" || s === "original" || s === "off") return s;
    return fallback;
  }

  function parseArgs(rawArg) {
    const cfg = {
      removeWatermark: true,
      imageQuality: "2k",
      showFeedTime: false,
    };
    if (!rawArg) return cfg;

    if (typeof rawArg === "object") {
      cfg.removeWatermark = parseBool(rawArg.removeWatermark, cfg.removeWatermark);
      cfg.imageQuality = parseQuality(rawArg.imageQuality, cfg.imageQuality);
      cfg.showFeedTime = parseBool(rawArg.showFeedTime, cfg.showFeedTime);
      return cfg;
    }

    if (typeof rawArg !== "string") return cfg;
    const trimmed = rawArg.trim();
    if (!trimmed) return cfg;

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (isPlainObject(parsed)) {
          cfg.removeWatermark = parseBool(parsed.removeWatermark, cfg.removeWatermark);
          cfg.imageQuality = parseQuality(parsed.imageQuality, cfg.imageQuality);
          cfg.showFeedTime = parseBool(parsed.showFeedTime, cfg.showFeedTime);
          return cfg;
        }
      } catch (_) {}
    }

    const pairs = trimmed.split("&");
    for (const pair of pairs) {
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (k === "removeWatermark") {
        cfg.removeWatermark = parseBool(v, cfg.removeWatermark);
      } else if (k === "imageQuality") {
        cfg.imageQuality = parseQuality(v, cfg.imageQuality);
      } else if (k === "showFeedTime") {
        cfg.showFeedTime = parseBool(v, cfg.showFeedTime);
      }
    }
    return cfg;
  }

  function readStore(key) {
    try {
      const raw = $persistentStore.read(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeStore(key, val) {
    try {
      $persistentStore.write(JSON.stringify(val), key);
    } catch (_) {}
  }

  function capMap(map, maxEntries) {
    const keys = Object.keys(map);
    if (keys.length <= maxEntries) return map;
    const out = {};
    for (const k of keys.slice(keys.length - maxEntries)) {
      out[k] = map[k];
    }
    return out;
  }

  function isAdItem(item) {
    if (!isPlainObject(item)) return false;
    if (isTruthyFlag(item.is_ad) || isTruthyFlag(item.isAd) || isTruthyFlag(item.sponsored)) {
      return true;
    }
    if (hasOwn(item, "ads_info") && item.ads_info !== null && item.ads_info !== false) {
      return true;
    }
    if (
      hasOwn(item, "ad") &&
      item.ad !== null &&
      item.ad !== false &&
      item.ad !== 0 &&
      item.ad !== ""
    ) {
      return true;
    }
    const mt = String(item.model_type || item.type || "").toLowerCase();
    return AD_MODEL_TYPES.has(mt);
  }

  function selectBestStream(h265List, h264List) {
    const pick = (list) => {
      if (!Array.isArray(list) || list.length === 0) return null;
      let best = null;
      let bestRes = -1;
      let bestBr = -1;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!isPlainObject(s) || typeof s.master_url !== "string" || s.master_url.length === 0) continue;
        const res = (Number(s.width) || 0) * (Number(s.height) || 0);
        const br = Number(s.avg_bitrate || s.video_bitrate) || 0;
        if (!best || res > bestRes || (res === bestRes && br > bestBr)) {
          best = s;
          bestRes = res;
          bestBr = br;
        }
      }
      return best;
    };
    return pick(h265List) || pick(h264List);
  }

  function unlockMediaSaveConfig(item) {
    if (!isPlainObject(item?.media_save_config)) return false;
    let changed = false;
    const cfg = item.media_save_config;
    if (cfg.disable_save !== false) {
      cfg.disable_save = false;
      changed = true;
    }
    if (cfg.disable_watermark !== true) {
      cfg.disable_watermark = true;
      changed = true;
    }
    if (cfg.disable_weibo_cover !== true) {
      cfg.disable_weibo_cover = true;
      changed = true;
    }
    return changed;
  }

  function unlockFunctionSwitch(item) {
    if (!Array.isArray(item?.function_switch)) return false;
    let changed = false;
    for (let i = 0; i < item.function_switch.length; i++) {
      const sw = item.function_switch[i];
      if (isPlainObject(sw) && sw.enable === false) {
        sw.enable = true;
        if ("reason" in sw) delete sw.reason;
        changed = true;
      }
    }
    return changed;
  }

  function unlockVideoDownloadEntry(item) {
    const entries = item?.share_info?.function_entries;
    if (!Array.isArray(entries) || entries.length === 0) return false;
    const idx = entries.findIndex((e) => e?.type === "video_download");
    if (idx === 0) return false;
    if (idx > 0) {
      const [entry] = entries.splice(idx, 1);
      entries.unshift(entry);
    } else {
      entries.unshift({ type: "video_download" });
    }
    return true;
  }

  function unlockCopyPermission(item) {
    const options = item?.note_text_press_options;
    if (!Array.isArray(options)) return false;
    for (let i = 0; i < options.length; i++) {
      if (options[i]?.key === "copy") return false;
    }
    options.push({ key: "copy", extra: "" });
    return true;
  }

  const IMG_ORIG_RE = /\?imageView2\/2[^&]*&redImage\/frame\/0/g;
  const IMG_2K_RE = /imageView2\/2\/([wh])\/(\d+)\/format/g;
  const HEX24_RE = /^[a-f0-9]{24}$/i;
  const TIME_PREFIX_RE = /^\(\d{2}(?:\d{2})?-\d{2}(?:-\d{2}| \d{2}:\d{2})\) /;
  const CNY_SIDEBAR_RE = /^sidebar_config_cny_/i;
  const SPLASH_DROP_KEYS = ["splash", "loading_img"];
  const CONFIG_DROP_KEYS = ["app_theme", "loading_img", "splash", "store"];
  const UI_SECTION_KEYS = ["sideConfigHomepage", "sideConfigPersonalPage"];
  const WIDGET_KEYS = [
    "cooperate_binds",
    "generic",
    "note_next_step",
    "widget_list",
    "widgets_nbb",
    "widgets_ncb",
    "widgets_ndb",
  ];

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function enhanceImageUrl(str, quality) {
    if (str.indexOf("imageView2") === -1) return str;
    if (quality === "original") {
      return str.replace(IMG_ORIG_RE, "?imageView2/0/format/png&redImage/frame/0");
    }
    return str.replace(
      IMG_2K_RE,
      (match, dim, px) => (Number(px) < 2160 ? `imageView2/2/${dim}/2160/format` : match)
    );
  }

  function enhanceImageUrlsInNode(node, quality) {
    if (!node || typeof node !== "object") return false;
    let changed = false;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const v = node[i];
        if (typeof v === "string") {
          const next = enhanceImageUrl(v, quality);
          if (next !== v) {
            node[i] = next;
            changed = true;
          }
        } else if (v && typeof v === "object") {
          if (enhanceImageUrlsInNode(v, quality)) changed = true;
        }
      }
      return changed;
    }
    for (const key in node) {
      const v = node[key];
      if (typeof v === "string") {
        const next = enhanceImageUrl(v, quality);
        if (next !== v) {
          node[key] = next;
          changed = true;
        }
      } else if (v && typeof v === "object") {
        if (enhanceImageUrlsInNode(v, quality)) changed = true;
      }
    }
    return changed;
  }

  function fixCommentFlags(comment) {
    if (!isPlainObject(comment)) return false;
    let changed = false;
    if (comment.comment_type === 3) {
      comment.comment_type = 2;
      changed = true;
    }
    if (comment.media_source_type === 1) {
      comment.media_source_type = 0;
      changed = true;
    }
    return changed;
  }

  function recordHarvestedIds(node, vi, box, masterUrl, cache) {
    let added = false;
    const id0 = node.video_id;
    const id1 = node.file_id;
    const id2 = node.live_photo_file_id;
    const id3 = vi && vi.video ? vi.video.video_id : undefined;
    const id4 = node.live_photo && node.live_photo.media ? node.live_photo.media.video_id : undefined;
    const id5 = box.video_id;
    const ids = [id0, id1, id2, id3, id4, id5];
    for (let i = 0; i < 6; i++) {
      const id = ids[i];
      if (id !== undefined && id !== null && id !== "") {
        const key = String(id);
        if (cache[key] !== masterUrl) {
          cache[key] = masterUrl;
          added = true;
        }
      }
    }
    return added;
  }

  // 单遍递归：移除 red_id 同时收割评论区实况照片与评论视频最高清无水印流（适配 9.55+）
  // 跳过已处理的 stream 子树，避免对同一 stream 重复执行 3 次 selectBestStream
  function cleanAndHarvestComments(node, cache, state) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item && typeof item === "object") cleanAndHarvestComments(item, cache, state);
      }
      return;
    }

    if (node.red_id !== undefined) {
      delete node.red_id;
      state.modified = true;
    }

    let vi = node.video_info;
    if (typeof vi === "string" && vi.length > 10 && vi.indexOf("stream") !== -1) {
      try {
        vi = JSON.parse(vi);
      } catch (_) {
        vi = null;
      }
    }

    let harvestedStream = false;
    if (vi && typeof vi === "object" && isPlainObject(vi.stream)) {
      const best = selectBestStream(vi.stream.h265, vi.stream.h264);
      if (best && best.master_url && recordHarvestedIds(node, vi, vi, best.master_url, cache)) state.harvested = true;
    }
    if (node.live_photo && node.live_photo.media && isPlainObject(node.live_photo.media.stream)) {
      const box = node.live_photo.media;
      const best = selectBestStream(box.stream.h265, box.stream.h264);
      if (best && best.master_url && recordHarvestedIds(node, vi, box, best.master_url, cache)) state.harvested = true;
    }
    if (node.video_info_v2 && node.video_info_v2.media && isPlainObject(node.video_info_v2.media.stream)) {
      const box = node.video_info_v2.media;
      const best = selectBestStream(box.stream.h265, box.stream.h264);
      if (best && best.master_url && recordHarvestedIds(node, vi, box, best.master_url, cache)) state.harvested = true;
    }
    if (node.media && isPlainObject(node.media.stream)) {
      const box = node.media;
      const best = selectBestStream(box.stream.h265, box.stream.h264);
      if (best && best.master_url && recordHarvestedIds(node, vi, box, best.master_url, cache)) state.harvested = true;
    }
    if (isPlainObject(node.stream) && (node.stream.h265 || node.stream.h264)) {
      const best = selectBestStream(node.stream.h265, node.stream.h264);
      if (best && best.master_url && recordHarvestedIds(node, vi, node, best.master_url, cache)) state.harvested = true;
      harvestedStream = true;
    }

    for (const key in node) {
      if (harvestedStream && key === "stream") continue;
      const val = node[key];
      if (val && typeof val === "object") {
        cleanAndHarvestComments(val, cache, state);
      }
    }
  }

  function swapCommentDownloadUrls(node, cache) {
    if (!node || typeof node !== "object") return false;
    let changed = false;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item && typeof item === "object" && swapCommentDownloadUrls(item, cache)) changed = true;
      }
      return changed;
    }

    let replacement = null;
    if (node.video_id !== undefined && node.video_id !== null && node.video_id !== "") {
      const hit = cache[String(node.video_id)];
      if (typeof hit === "string" && hit.length > 0) replacement = hit;
    }
    if (!replacement && node.file_id !== undefined && node.file_id !== null && node.file_id !== "") {
      const hit = cache[String(node.file_id)];
      if (typeof hit === "string" && hit.length > 0) replacement = hit;
    }

    if (replacement) {
      let replacedAny = false;
      for (let i = 0; i < COMMENT_DOWNLOAD_URL_FIELDS.length; i++) {
        const field = COMMENT_DOWNLOAD_URL_FIELDS[i];
        if (typeof node[field] === "string" && node[field].length > 0 && node[field] !== replacement) {
          node[field] = replacement;
          changed = true;
          replacedAny = true;
        }
      }
      if (!replacedAny && hasOwn(node, "video_url") && node.video_url !== replacement) {
        node.video_url = replacement;
        changed = true;
      }
    }

    for (const key in node) {
      const val = node[key];
      if (val && typeof val === "object") {
        if (swapCommentDownloadUrls(val, cache)) changed = true;
      }
    }
    return changed;
  }

  function formatFeedTimestamp(noteId, nowDate, nowYear, maxValidTs) {
    if (typeof noteId !== "string" || noteId.length !== 24 || !HEX24_RE.test(noteId)) return "";
    const tsSec = parseInt(noteId.slice(0, 8), 16);
    const maxTs = maxValidTs !== undefined ? maxValidTs : Math.floor(nowDate.getTime() / 1000) + 604800;
    if (!Number.isFinite(tsSec) || tsSec < MIN_VALID_NOTE_TS || tsSec > maxTs) return "";
    const d = new Date(tsSec * 1000);
    if (Number.isNaN(d.getTime())) return "";
    const yr = nowYear !== undefined ? nowYear : nowDate.getFullYear();
    if (d.getFullYear() === yr) {
      return `(${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}) `;
    }
    return `(${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}) `;
  }

  function hasTimePrefix(str) {
    return str.charCodeAt(0) === 40 && TIME_PREFIX_RE.test(str);
  }

  function prependFeedTime(item, nowDate, nowYear, maxValidTs) {
    if (item?.model_type !== "note") return false;
    const prefix = formatFeedTimestamp(item.id, nowDate, nowYear, maxValidTs);
    if (!prefix) return false;
    let changed = false;
    if (typeof item.display_title === "string" && item.display_title.length > 0 && !hasTimePrefix(item.display_title)) {
      item.display_title = prefix + item.display_title;
      changed = true;
    }
    if (typeof item.title === "string" && item.title.length > 0 && !hasTimePrefix(item.title)) {
      item.title = prefix + item.title;
      changed = true;
    }
    if (typeof item.name === "string" && item.name.length > 0 && !hasTimePrefix(item.name)) {
      item.name = prefix + item.name;
      changed = true;
    }
    return changed;
  }

  function getStatusCode(resp) {
    const raw = resp?.status ?? resp?.statusCode;
    if (raw === undefined || raw === null) return 200;
    if (typeof raw === "number") return raw;
    const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s|$)/.exec(String(raw));
    return Number(m ? m[1] : raw) || 200;
  }

  function processResponse(url, body, rawArg) {
    if (typeof body !== "string" || body.length === 0) return null;
    const args = parseArgs(rawArg);

    // Match route before JSON.parse so disabled-watermark routes or non-matching URLs skip parsing
    let route = 0;
    if (url.includes("/search/banner_list")) route = 1;
    else if (url.includes("/search/hot_list")) route = 2;
    else if (url.includes("/search/hint")) route = 3;
    else if (url.includes("/search/trending")) route = 4;
    else if (url.includes("/search/notes")) route = 5;
    else if (url.includes("/system_service/splash_config")) route = 6;
    else if (url.includes("/system_service/splash")) route = 7;
    else if (url.includes("/system_service/config")) route = 8;
    else if (url.includes("/system/service/ui/config")) route = 9;
    else if (url.includes("/note/widgets")) route = 10;
    else if (url.includes("/homefeed")) route = 11;
    else if (url.includes("/user/followings/followfeed")) route = 12;
    else if (url.includes("/followfeed")) route = 13;
    else if (url.includes("/recommend/user/follow_recommend")) route = 14;
    else if (url.includes("/note/imagefeed") || url.includes("/note/feed")) route = 15;
    else if (url.includes("/note/live_photo/save")) {
      if (!args.removeWatermark) return null;
      route = 16;
    } else if (url.includes("/note/videofeed")) route = 17;
    else if (url.includes("/note/video/save")) {
      if (!args.removeWatermark) return null;
      route = 18;
    } else if (url.includes("/note/comment/list") || url.includes("/note/comment/sub_comments")) {
      if (!args.removeWatermark) return null;
      route = 19;
    } else if (url.includes("/interaction/comment/video/download")) {
      if (!args.removeWatermark) return null;
      route = 20;
    } else {
      return null;
    }

    let obj;
    try {
      obj = JSON.parse(body);
    } catch (_) {
      return null;
    }
    if (!isPlainObject(obj)) return null;

    let modified = false;

    // 1. 搜索页净化
    if (route === 1) {
      if (isPlainObject(obj.data) && Object.keys(obj.data).length > 0) {
        obj.data = {};
        modified = true;
      }
    } else if (route === 2) {
      if (Array.isArray(obj.data?.items) && obj.data.items.length > 0) {
        obj.data.items = [];
        modified = true;
      }
    } else if (route === 3) {
      if (Array.isArray(obj.data?.hint_words) && obj.data.hint_words.length > 0) {
        obj.data.hint_words = [];
        modified = true;
      }
    } else if (route === 4) {
      if (isPlainObject(obj.data)) {
        if (Array.isArray(obj.data.queries) && obj.data.queries.length > 0) {
          obj.data.queries = [];
          modified = true;
        }
        if (isPlainObject(obj.data.hint_word) && Object.keys(obj.data.hint_word).length > 0) {
          obj.data.hint_word = {};
          modified = true;
        }
      }
    } else if (route === 5) {
      if (Array.isArray(obj.data?.items)) {
        const before = obj.data.items.length;
        obj.data.items = obj.data.items.filter(
          (item) => item?.model_type === "note" && !isAdItem(item) && !isAdItem(item?.note)
        );
        if (obj.data.items.length !== before) modified = true;
      }
    }

    // 2. 开屏广告、系统配置与节日 UI 净化
    else if (route === 6) {
      if (Array.isArray(obj.data?.ads_groups) && obj.data.ads_groups.length > 0) {
        for (const group of obj.data.ads_groups) {
          if (!isPlainObject(group)) continue;
          group.start_time = SPLASH_FUTURE_START;
          group.end_time = SPLASH_FUTURE_END;
          if (Array.isArray(group.ads)) {
            for (const ad of group.ads) {
              if (!isPlainObject(ad)) continue;
              ad.start_time = SPLASH_FUTURE_START;
              ad.end_time = SPLASH_FUTURE_END;
            }
          }
        }
        modified = true;
      }
      if (isPlainObject(obj.data)) {
        for (const k of SPLASH_DROP_KEYS) {
          if (hasOwn(obj.data, k)) {
            delete obj.data[k];
            modified = true;
          }
        }
      }
    } else if (route === 7) {
      if (isPlainObject(obj.data)) {
        if (Array.isArray(obj.data.ads_groups) && obj.data.ads_groups.length > 0) {
          obj.data.ads_groups = [];
          modified = true;
        }
        for (const k of SPLASH_DROP_KEYS) {
          if (hasOwn(obj.data, k)) {
            delete obj.data[k];
            modified = true;
          }
        }
      }
    } else if (route === 8) {
      if (isPlainObject(obj.data)) {
        for (const k of CONFIG_DROP_KEYS) {
          if (hasOwn(obj.data, k)) {
            delete obj.data[k];
            modified = true;
          }
        }
        if (Array.isArray(obj.data.ads_groups) && obj.data.ads_groups.length > 0) {
          obj.data.ads_groups = [];
          modified = true;
        }
      }
    } else if (route === 9) {
      for (const sectionKey of UI_SECTION_KEYS) {
        const comp = obj.data?.[sectionKey]?.componentConfig;
        if (!isPlainObject(comp)) continue;
        for (const k in comp) {
          if (CNY_SIDEBAR_RE.test(k) && isPlainObject(comp[k]) && Object.keys(comp[k]).length > 0) {
            comp[k] = {};
            modified = true;
          }
        }
      }
    }

    // 3. 详情页商业挂件净化
    else if (route === 10) {
      if (isPlainObject(obj.data)) {
        for (const k of WIDGET_KEYS) {
          if (hasOwn(obj.data, k)) {
            delete obj.data[k];
            modified = true;
          }
        }
      }
    }

    // 4. 首页信息流与关注流净化
    else if (route === 11) {
      if (Array.isArray(obj.data)) {
        const list = obj.data;
        const nowDate = args.showFeedTime ? new Date() : null;
        const nowYear = nowDate ? nowDate.getFullYear() : 0;
        const maxValidTs = nowDate ? Math.floor(nowDate.getTime() / 1000) + 604800 : 0;
        let kept = null;
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!isPlainObject(item)) {
            if (kept) kept.push(item);
            continue;
          }
          if (
            item.model_type === "live_v2" ||
            isAdItem(item) ||
            (item.card_icon !== undefined && item.card_icon !== null && item.card_icon !== false && item.card_icon !== "") ||
            (Array.isArray(item.note_attributes) && item.note_attributes.includes("goods")) ||
            item.has_related_goods === true
          ) {
            modified = true;
            if (!kept) kept = list.slice(0, i);
            continue;
          }
          if (item.related_ques !== undefined) {
            delete item.related_ques;
            modified = true;
          }
          if (nowDate && prependFeedTime(item, nowDate, nowYear, maxValidTs)) {
            modified = true;
          }
          if (kept) kept.push(item);
        }
        if (kept) obj.data = kept;
      }
    } else if (route === 12) {
      if (Array.isArray(obj.data?.items)) {
        const before = obj.data.items.length;
        obj.data.items = obj.data.items.filter(
          (item) => item?.recommend_reason === "friend_post" && !isAdItem(item)
        );
        if (obj.data.items.length !== before) modified = true;
      }
    } else if (route === 13) {
      if (Array.isArray(obj.data?.items)) {
        const before = obj.data.items.length;
        obj.data.items = obj.data.items.filter(
          (item) => item?.recommend_reason !== "recommend_user" && !isAdItem(item)
        );
        if (obj.data.items.length !== before) modified = true;
      }
    } else if (route === 14) {
      if (
        obj.data?.title === "你可能感兴趣的人" &&
        Array.isArray(obj.data?.rec_users) &&
        obj.data.rec_users.length > 0
      ) {
        obj.data = {};
        modified = true;
      }
    }

    // 5. 笔记图文详情（去水印、解锁保存/复制、画质增强、实况原流缓存）
    else if (route === 15) {
      const blocks = Array.isArray(obj.data) ? obj.data : isPlainObject(obj.data) ? [obj.data] : [];
      const harvestedLive = [];

      for (const block of blocks) {
        if (!Array.isArray(block?.note_list)) continue;
        for (const note of block.note_list) {
          if (!isPlainObject(note)) continue;

          if (Array.isArray(note.hash_tag)) {
            const before = note.hash_tag.length;
            note.hash_tag = note.hash_tag.filter((tag) => tag?.type !== "interact_vote");
            if (note.hash_tag.length !== before) modified = true;
          }

          if (args.removeWatermark) {
            if (unlockMediaSaveConfig(note)) modified = true;
            if (unlockFunctionSwitch(note)) modified = true;
            if (unlockVideoDownloadEntry(note)) modified = true;
            if (unlockCopyPermission(note)) modified = true;

            if (Array.isArray(note.images_list)) {
              for (const img of note.images_list) {
                if (!img?.live_photo_file_id) continue;
                const media = img?.live_photo?.media;
                const best = selectBestStream(media?.stream?.h265, media?.stream?.h264);
                if (best?.master_url) {
                  harvestedLive.push({
                    file_id: String(img.live_photo_file_id),
                    video_id: media?.video_id ? String(media.video_id) : "",
                    url: best.master_url,
                  });
                }
              }
            }
          }

          if (args.imageQuality !== "off" && Array.isArray(note.images_list)) {
            if (enhanceImageUrlsInNode(note.images_list, args.imageQuality)) {
              modified = true;
            }
          }
        }
      }

      if (args.removeWatermark && harvestedLive.length > 0) {
        const stored = readStore(STORE_LIVE_PHOTO);
        const map = isPlainObject(stored?.map) ? stored.map : {};
        let storeDirty = !stored || !Array.isArray(stored.last) || stored.last.length !== harvestedLive.length;
        for (let i = 0; i < harvestedLive.length; i++) {
          const entry = harvestedLive[i];
          const prevEntry = map[entry.file_id];
          if (!prevEntry || prevEntry.url !== entry.url || prevEntry.video_id !== entry.video_id) {
            map[entry.file_id] = entry;
            storeDirty = true;
          }
          if (entry.video_id) {
            const vidKey = "vid:" + entry.video_id;
            const prevVid = map[vidKey];
            if (!prevVid || prevVid.url !== entry.url) {
              map[vidKey] = entry;
              storeDirty = true;
            }
          }
          if (!storeDirty && stored.last[i]?.file_id !== entry.file_id) {
            storeDirty = true;
          }
        }
        if (storeDirty) {
          writeStore(STORE_LIVE_PHOTO, {
            map: capMap(map, 200),
            last: harvestedLive,
          });
        }
      }
    }

    // 6. 笔记实况照片保存（无水印原流替换）
    else if (route === 16) {
      const stored = readStore(STORE_LIVE_PHOTO);
      const map = isPlainObject(stored?.map) ? stored.map : null;
      const lastList = Array.isArray(stored?.last) ? stored.last : [];

      if (Array.isArray(obj.data?.datas) && obj.data.datas.length > 0) {
        if (map) {
          for (const item of obj.data.datas) {
            if (!isPlainObject(item)) continue;
            let hit = item.file_id ? map[String(item.file_id)] : null;
            if (!hit && item.video_id) {
              hit = map["vid:" + String(item.video_id)] || null;
              if (!hit) {
                const vidStr = String(item.video_id);
                for (const key in map) {
                  if (map[key]?.video_id === vidStr) {
                    hit = map[key];
                    break;
                  }
                }
              }
            }
            if (hit?.url && item.url !== hit.url) {
              item.url = hit.url;
              modified = true;
            }
          }
        }
      } else if (lastList.length > 0) {
        obj = {
          code: 0,
          success: true,
          msg: "success",
          data: { datas: lastList },
        };
        modified = true;
      }
    }

    // 7. 视频流去广告、解锁下载与原流缓存（兼容 v3 / v4 及后续版本）
    else if (route === 17) {
      if (Array.isArray(obj.data)) {
        const list = obj.data;
        let kept = null;
        const harvestedVideos = [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!isPlainObject(item)) {
            if (kept) kept.push(item);
            continue;
          }
          if (isAdItem(item) || (item.model_type && item.model_type !== "note")) {
            modified = true;
            if (!kept) kept = list.slice(0, i);
            continue;
          }
          if (args.removeWatermark) {
            if (unlockMediaSaveConfig(item)) modified = true;
            if (unlockFunctionSwitch(item)) modified = true;
            if (unlockVideoDownloadEntry(item)) modified = true;

            const stream =
              item?.video_info_v2?.media?.stream ||
              item?.video?.media?.stream;
            const best = selectBestStream(stream?.h265, stream?.h264);
            if (item.id && best?.master_url) {
              harvestedVideos.push([String(item.id), best.master_url]);
            }
          }
          if (kept) kept.push(item);
        }
        if (kept) obj.data = kept;

        if (args.removeWatermark && harvestedVideos.length > 0) {
          const prev = readStore(STORE_VIDEO_FEED);
          const map = isPlainObject(prev) ? prev : {};
          let storeDirty = false;
          for (let i = 0; i < harvestedVideos.length; i++) {
            const [id, streamUrl] = harvestedVideos[i];
            if (map[id] !== streamUrl) {
              map[id] = streamUrl;
              storeDirty = true;
            }
          }
          if (storeDirty) writeStore(STORE_VIDEO_FEED, capMap(map, 150));
        }
      }
    }

    // 8. 笔记视频保存（无水印原流替换 + 解除禁止保存）
    else if (route === 18) {
      if (isPlainObject(obj.data)) {
        const videoMap = readStore(STORE_VIDEO_FEED);
        if (isPlainObject(videoMap) && obj.data.note_id) {
          const hit = videoMap[String(obj.data.note_id)];
          if (typeof hit === "string" && hit.length > 0 && obj.data.download_url !== hit) {
            obj.data.download_url = hit;
            modified = true;
          }
        }
        if (obj.data.disable) {
          delete obj.data.disable;
          delete obj.data.msg;
          obj.data.status = 2;
          modified = true;
        }
      }
    }

    // 9. 评论区与子评论（单遍移除水印标识 + 递归收割实况/视频原流 + 解锁表情包保存）
    else if (route === 19) {
      if (obj.data) {
        const fresh = {};
        const state = { modified: false, harvested: false };
        cleanAndHarvestComments(obj.data, fresh, state);
        if (state.modified) modified = true;

        const comments = Array.isArray(obj.data.comments) ? obj.data.comments : [];
        for (let i = 0; i < comments.length; i++) {
          const comment = comments[i];
          if (fixCommentFlags(comment)) modified = true;
          if (Array.isArray(comment?.sub_comments)) {
            for (let j = 0; j < comment.sub_comments.length; j++) {
              if (fixCommentFlags(comment.sub_comments[j])) modified = true;
            }
          }
        }

        if (state.harvested) {
          const prev = readStore(STORE_COMMENT_MEDIA);
          const cache = isPlainObject(prev) ? prev : {};
          let storeDirty = false;
          for (const k in fresh) {
            if (cache[k] !== fresh[k]) {
              cache[k] = fresh[k];
              storeDirty = true;
            }
          }
          if (storeDirty) writeStore(STORE_COMMENT_MEDIA, capMap(cache, 300));
        }
      }
    }

    // 10. 评论区实况照片与视频下载（统一缓存换流，修复 9.55+ 及 else-if 缺陷）
    else if (route === 20) {
      if (obj.data) {
        const cache = readStore(STORE_COMMENT_MEDIA);
        if (isPlainObject(cache) && swapCommentDownloadUrls(obj.data, cache)) {
          modified = true;
        }
      }
    }

    return modified ? JSON.stringify(obj) : null;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { processResponse, parseArgs, selectBestStream, formatFeedTimestamp };
  }

  if (typeof $done === "function") {
    try {
      const status = getStatusCode(typeof $response !== "undefined" ? $response : null);
      if (status >= 200 && status < 300) {
        const reqUrl = typeof $request !== "undefined" && $request?.url ? $request.url : "";
        const respBody = typeof $response !== "undefined" ? $response?.body : "";
        const rawArg = typeof $argument !== "undefined" ? $argument : "";
        const nextBody = processResponse(reqUrl, respBody, rawArg);
        if (nextBody !== null) {
          $done({ body: nextBody });
          return;
        }
      }
    } catch (_) {}
    $done({});
  }
})();
