/**
 * 抖音 (Douyin) 综合去广告、挂件清理、界面净化与无水印增强脚本（本地维护合并版）
 *
 * 合并自 2025–2026 社区实测方案：
 * - alloflights (shadowrocket-rules)：64 位大整数安全 JSON 解析、全量信息流/品牌/GD/TopView/推广直播过滤、
 *   左下角购物/小黄车/同款/小游戏/小程序挂件清理、API 视频/图集/实况无水印与网页分享落地页原画提取
 * - qiuyue0 (loon-plugins) & douyin-lite：Protobuf 二进制推荐流原生线格式过滤（广告/小游戏/拍同款/可选直播）
 * - Kelee (可莉)：侧边栏（常用小程序/常访问的人/常用功能）、首页顶部标签及底栏节日皮肤净化
 * - dmulle12 & ClearMark：关注流/综合搜索结构兼容、最高分辨率/码率流优选与下载权限解锁
 *
 * 安全保证：纯本地数据处理，0 外部网络请求，0 持久化读写，无 eval / 动态代码执行，无内联页面脚本注入。
 */

(() => {
  "use strict";

  const AD_FLAGS = [
    "is_ads",
    "is_ad",
    "isAd",
    "is_gd_ad",
    "is_topview",
    "is_splash_ad",
    "is_douplus_ad",
    "is_commercial",
    "is_ad_item",
  ];

  const AD_NUMS = [
    "ad_aweme_source",
    "ad_link_type",
    "ad_source_type",
    "ad_type",
    "ad_candidate_type",
    "ad_charge_type",
    "ad_id",
  ];

  const AD_OBJS = [
    "raw_ad_data",
    "aweme_raw_ad",
    "raw_ad_data_v2",
    "ad_info",
    "ad_data",
    "ad_tag",
    "ad_label",
    "gd_ad",
    "async_ad_info",
    "link_ad_data",
    "ad_link_info",
    "commercial_video_info",
    "commercial_info",
    "brand_ad_info",
    "feed_ad_info",
    "douplus_ad_info",
    "promoted_ad_info",
    "ad_order_id",
    "splash_info",
    "ad_schedule",
    "ad_style",
  ];

  const AD_LISTS = [
    "ad_candidates",
    "ad_candidate_list",
    "preload_ads",
    "topview_ads",
    "splash_ads",
    "feed_ads",
    "commercial_ads",
    "ad_list",
    "splash_list",
    "real_time_splash_ads",
  ];

  const AD_LABELS = new Set([
    "广告",
    "商业推广",
    "品牌广告",
    "推广",
    "赞助",
    "直播广告",
    "商品推广",
  ]);

  const ANCHOR_STRIP_KEYS = [
    "anchor_info",
    "anchors",
    "anchor_list",
    "anchor_infos",
    "anchor",
    "simple_promotions",
    "promotions",
    "promotion_info",
    "promotion_other_info",
    "product_info",
    "product_infos",
    "product_info_list",
    "products",
    "goods_info",
    "micro_app_info",
    "mini_app_info",
    "entertainment_product_info",
    "game_info",
    "game_tag_info",
    "open_platform_info",
    "shop_info",
    "yellow_cart",
    "coupon_info",
    "ecommerce_info",
    "commerce_info",
    "commerce_data",
    "commerce_config_data",
    "commerce_sticker_info",
    "download_bar_info",
    "ad_link_info",
  ];

  const KEEP_TOP_TABS = new Set([
    "homepage_tablive",
    "homepage_follow",
    "homepage_hot_container",
  ]);

  const SETTINGS_SKIN_DELETE_KEYS = [
    "tab_bar_background_use_server_time",
    "dynamic_plus_icon_config",
    "tabbar_config",
    "homepage_two_session_tab_skin_2025",
    "homepage_tab_skin_enable",
  ];

  const PB_GAME_MARKERS = ["microgame", "minigame", "micro_game", "mini_game"];

  function isPlainObject(val) {
    return val !== null && typeof val === "object" && !Array.isArray(val);
  }

  function hasOwn(obj, key) {
    return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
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

  function parseArgs(rawArg) {
    const cfg = {
      stripAnchors: true,
      removeWatermark: true,
      webWatermarkBar: true,
      cleanUI: true,
      blockGame: true,
      blockSameShot: true,
      blockLive: false,
    };
    if (!rawArg) return cfg;

    const applyMap = (map) => {
      if (!isPlainObject(map)) return;
      cfg.stripAnchors = parseBool(map.stripAnchors, cfg.stripAnchors);
      cfg.removeWatermark = parseBool(map.removeWatermark, cfg.removeWatermark);
      cfg.webWatermarkBar = parseBool(map.webWatermarkBar, cfg.webWatermarkBar);
      cfg.cleanUI = parseBool(map.cleanUI, cfg.cleanUI);
      cfg.blockGame = parseBool(map.blockGame, cfg.blockGame);
      cfg.blockSameShot = parseBool(map.blockSameShot, cfg.blockSameShot);
      cfg.blockLive = parseBool(map.blockLive, cfg.blockLive);
    };

    if (typeof rawArg === "object") {
      applyMap(rawArg);
      return cfg;
    }

    if (typeof rawArg !== "string") return cfg;
    const trimmed = rawArg.trim();
    if (!trimmed) return cfg;

    if (trimmed.startsWith("{")) {
      try {
        applyMap(JSON.parse(trimmed));
        return cfg;
      } catch (_) {}
    }

    const kv = {};
    for (const part of trimmed.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      try {
        kv[decodeURIComponent(k)] = decodeURIComponent(v);
      } catch (_) {
        kv[k] = v;
      }
    }
    applyMap(kv);
    return cfg;
  }

  function isOn(v) {
    return v === true || v === 1 || v === "1" || v === "true";
  }

  const LONG_INT_CANDIDATE_RE = /(?:[:\[,]\s*)-?\d{16,}(?=\s*[,\]\}])/;
  const LONG_NUM_RE = /-?\d{16,}(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  const DEFAULT_BIGINT_RESTORE_RE = /"__DY_INT64_(\d+)__"/g;
  const UTF8_TONGKUAN = new Uint8Array([0xe5, 0x90, 0x8c, 0xe6, 0xac, 0xbe]); // "同款"
  const SAME_SHOT_LABEL_KEY_RE = /^(?:button|btn|cta)(?:text|title|label)$/;
  const SAME_SHOT_INNER_LABEL_RE = /^(?:text|title|label)$/;
  const SAME_SHOT_TEXT_RE = /^(?:拍同款|拍摄同款|一键拍同款|去拍同款)$/;
  const SAME_SHOT_BTN_KEY_RE = /^(?:button|btn|cta)(?:info|list)?$/;
  const UI_CLEANUP_URL_RE =
    /\/(?:aweme\/homepage\/(?:sidebar_data|render)|tfe\/api\/request_combine\/v1|service\/settings\/v3)(?:\/|\?|$)/;
  const UTF8_DECODER = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: false }) : null;
  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

  function isPosNum(v) {
    if (typeof v === "number") return v > 0;
    if (typeof v === "string") {
      const t = v.trim();
      if (!t) return false;
      for (let i = 0; i < t.length; i++) {
        const c = t.charCodeAt(i);
        if (c < 48 || c > 57) return false;
      }
      return Number(t) > 0;
    }
    return false;
  }

  function hasPayload(v) {
    if (v == null || v === false || v === 0) return false;
    if (typeof v === "string") {
      const t = v.trim();
      return t !== "" && t !== "0" && t !== "false" && t !== "null" && t !== "{}" && t !== "[]";
    }
    if (typeof v === "number") return v > 0;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === "object") {
      for (const k in v) {
        if (Object.prototype.hasOwnProperty.call(v, k)) return true;
      }
      return false;
    }
    return true;
  }

  // ============================================================================
  // UTF-8 Bytes <-> String (zero fromCharCode / unescape)
  // ============================================================================
  function bytesToUtf8(buf) {
    if (UTF8_DECODER) {
      return UTF8_DECODER.decode(buf);
    }
    let hex = "";
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      hex += "%" + (b < 16 ? "0" : "") + b.toString(16);
    }
    return decodeURIComponent(hex);
  }

  function utf8ToBytes(str) {
    if (UTF8_ENCODER) {
      return UTF8_ENCODER.encode(str);
    }
    const encoded = encodeURIComponent(str);
    const out = [];
    for (let i = 0; i < encoded.length; i++) {
      if (encoded[i] === "%" && i + 2 < encoded.length) {
        out.push(parseInt(encoded.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        out.push(encoded.charCodeAt(i));
      }
    }
    return new Uint8Array(out);
  }

  function looksLikeJsonBytes(buf) {
    let i = 0;
    // Skip optional UTF-8 BOM
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) i = 3;
    while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) {
      i++;
    }
    return i < buf.length && (buf[i] === 0x7b || buf[i] === 0x5b); // '{' or '['
  }

  // ============================================================================
  // 1. Protobuf Wire-Format Feed Filter (binary-body-mode for /aweme/v2/feed/)
  // ============================================================================
  let pbVarintNextPos = 0;

  function pbReadVarintNum(buf, pos) {
    let value = 0;
    let factor = 1;
    const len = buf.length;
    for (let i = 0; i < 10; i++) {
      if (pos >= len) throw new Error("truncated varint");
      const b = buf[pos++];
      value += (b & 127) * factor;
      if (!(b & 128)) {
        if (!Number.isSafeInteger(value)) throw new Error("large varint");
        pbVarintNextPos = pos;
        return value;
      }
      factor *= 128;
    }
    throw new Error("invalid varint");
  }

  function pbSkipVarint(buf, pos) {
    const len = buf.length;
    for (let i = 0; i < 10; i++) {
      if (pos >= len) throw new Error("truncated varint");
      if (!(buf[pos++] & 128)) return pos;
    }
    throw new Error("invalid varint");
  }

  function containsBytesExact(buf, needle) {
    const nLen = needle.length;
    const first = needle[0];
    let from = 0;
    const limit = buf.length - nLen;
    while (from <= limit) {
      const idx = buf.indexOf(first, from);
      if (idx === -1 || idx > limit) return false;
      let ok = true;
      for (let j = 1; j < nLen; j++) {
        if (buf[idx + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
      from = idx + 1;
    }
    return false;
  }

  function containsAsciiAdHint(buf) {
    const limit = buf.length - 2;
    for (let i = 0; i <= limit; i++) {
      const c0 = buf[i];
      if ((c0 === 97 || c0 === 65) && (buf[i + 1] === 100 || buf[i + 1] === 68)) return true; // "ad"
    }
    return false;
  }

  // Single-pass case-insensitive check for microgame / minigame / micro_game / mini_game
  function containsAnyGameMarker(buf) {
    const len = buf.length;
    if (len < 8) return false;
    const limit = len - 8;
    for (let i = 0; i <= limit; i++) {
      const c0 = buf[i] | 32;
      if (c0 !== 109) continue; // 'm'
      if ((buf[i + 1] | 32) !== 105) continue; // 'i'
      const c2 = buf[i + 2] | 32;
      if (c2 === 110) {
        // mini[_]?game
        if ((buf[i + 3] | 32) !== 105) continue;
        let p = i + 4;
        if (buf[p] === 95) p++;
        if (
          p + 4 <= len &&
          (buf[p] | 32) === 103 &&
          (buf[p + 1] | 32) === 97 &&
          (buf[p + 2] | 32) === 109 &&
          (buf[p + 3] | 32) === 101
        ) {
          return true;
        }
      } else if (c2 === 99 && i + 9 <= len) {
        // micro[_]?game
        if ((buf[i + 3] | 32) !== 114 || (buf[i + 4] | 32) !== 111) continue;
        let p = i + 5;
        if (buf[p] === 95) p++;
        if (
          p + 4 <= len &&
          (buf[p] | 32) === 103 &&
          (buf[p + 1] | 32) === 97 &&
          (buf[p + 2] | 32) === 109 &&
          (buf[p + 3] | 32) === 101
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function hasSameShotAction(value, inButton, depth) {
    if (!value || typeof value !== "object" || depth > 8) return false;
    for (const key in value) {
      const item = value[key];
      const norm = key.replace(/_/g, "").toLowerCase();
      const isLabelKey =
        SAME_SHOT_LABEL_KEY_RE.test(norm) || (inButton && SAME_SHOT_INNER_LABEL_RE.test(norm));
      if (isLabelKey && typeof item === "string" && SAME_SHOT_TEXT_RE.test(item.trim())) {
        return true;
      }
      if (item && typeof item === "object") {
        const nextInButton =
          SAME_SHOT_BTN_KEY_RE.test(norm) || (inButton && Array.isArray(value));
        if (hasSameShotAction(item, nextInButton, depth + 1)) return true;
      }
    }
    return false;
  }

  function parseJsonBytes(buf) {
    try {
      return JSON.parse(bytesToUtf8(buf));
    } catch (_) {
      return null;
    }
  }

  function pbComponentHasSameShot(buf, depth) {
    if (!buf.length || buf.length > 65536) return false;
    // Fast byte pre-check: all target labels contain UTF-8 "同款"
    if (!containsBytesExact(buf, UTF8_TONGKUAN)) return false;
    if (buf[0] === 123 || buf[0] === 91) {
      return hasSameShotAction(parseJsonBytes(buf), false, 0);
    }
    if (!depth) return false;
    try {
      let p = 0;
      const len = buf.length;
      while (p < len) {
        const key = pbReadVarintNum(buf, p);
        p = pbVarintNextPos;
        const number = Math.floor(key / 8);
        const wire = key & 7;
        if (!number) return false;
        if (wire === 0) {
          p = pbSkipVarint(buf, p);
        } else if (wire === 1) {
          p += 8;
        } else if (wire === 5) {
          p += 4;
        } else if (wire === 2) {
          const flen = pbReadVarintNum(buf, p);
          p = pbVarintNextPos;
          const end = p + flen;
          if (end > len) return false;
          if (pbComponentHasSameShot(buf.subarray(p, end), depth - 1)) return true;
          p = end;
        } else {
          return false;
        }
        if (p > len) return false;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function shouldDropProtobufEntry(entry, cfg) {
    let p = 0;
    const len = entry.length;
    let has218 = false;
    let has238 = false;
    let has126 = false;
    let has415 = false;

    while (p < len) {
      const key = pbReadVarintNum(entry, p);
      p = pbVarintNextPos;
      const number = Math.floor(key / 8);
      const wire = key & 7;
      if (!number) throw new Error("invalid field");
      if (wire === 0) {
        p = pbSkipVarint(entry, p);
      } else if (wire === 1) {
        p += 8;
      } else if (wire === 5) {
        p += 4;
      } else if (wire === 2) {
        const flen = pbReadVarintNum(entry, p);
        p = pbVarintNextPos;
        const end = p + flen;
        if (end > len) throw new Error("truncated field");
        if (number === 218) {
          has218 = true;
        } else if (number === 238) {
          has238 = true;
        } else if (number === 126) {
          has126 = true;
        } else if (number === 415) {
          has415 = true;
          if (cfg.blockSameShot) return true;
        } else if (number === 70) {
          const sub = entry.subarray(p, end);
          if (containsAsciiAdHint(sub)) {
            const meta = parseJsonBytes(sub);
            if (
              meta &&
              ((meta.ad_data && isOn(meta.ad_data.is_ads)) ||
                isOn(meta.is_ads) ||
                isOn(meta.is_ad))
            ) {
              return true;
            }
          }
        } else if ((number === 72 || number === 121 || number === 1030) && (cfg.blockGame || cfg.blockSameShot)) {
          const sub = entry.subarray(p, end);
          if (cfg.blockGame && containsAnyGameMarker(sub)) return true;
          if (cfg.blockSameShot && pbComponentHasSameShot(sub, 2)) return true;
        }
        p = end;
      } else {
        throw new Error("unsupported wire type");
      }
      if (p > len) throw new Error("truncated field");
    }

    return (has238 && !has218) || (cfg.blockSameShot && has415) || (cfg.blockLive && has126 && !has218);
  }

  function filterProtobufFeed(buf, cfg) {
    const keepStarts = [];
    const keepEnds = [];
    let removed = 0;
    let size = 0;
    let p = 0;
    const len = buf.length;

    while (p < len) {
      const start = p;
      const key = pbReadVarintNum(buf, p);
      p = pbVarintNextPos;
      const number = Math.floor(key / 8);
      const wire = key & 7;
      if (!number) throw new Error("invalid field");

      let drop = false;
      if (wire === 0) {
        p = pbSkipVarint(buf, p);
      } else if (wire === 1) {
        p += 8;
      } else if (wire === 5) {
        p += 4;
      } else if (wire === 2) {
        const flen = pbReadVarintNum(buf, p);
        p = pbVarintNextPos;
        const end = p + flen;
        if (end > len) throw new Error("truncated field");
        if (number === 5) {
          drop = shouldDropProtobufEntry(buf.subarray(p, end), cfg);
        }
        p = end;
      } else {
        throw new Error("unsupported wire type");
      }
      if (p > len) throw new Error("truncated field");

      if (drop) {
        removed++;
        continue;
      }
      keepStarts.push(start);
      keepEnds.push(p);
      size += p - start;
    }

    if (!removed) return null;

    const output = new Uint8Array(size);
    let offset = 0;
    for (let i = 0; i < keepStarts.length; i++) {
      const slice = buf.subarray(keepStarts[i], keepEnds[i]);
      output.set(slice, offset);
      offset += slice.length;
    }
    return output;
  }

  // ============================================================================
  // 2. BigInt-Safe JSON Parsing & Serialization
  // ============================================================================
  function parseJsonBigIntSafe(raw) {
    // Fast-path: no unquoted 16+ digit integers present -> native JSON.parse directly
    if (!LONG_INT_CANDIDATE_RE.test(raw)) {
      return { data: JSON.parse(raw), prefix: "", exact: [] };
    }
    let prefix = "__DY_INT64_";
    while (raw.indexOf(prefix) !== -1) prefix += "X";
    const exact = [];
    let out = "";
    let lastEmit = 0;
    let scanPos = 0;
    let inStr = false;
    LONG_NUM_RE.lastIndex = 0;
    let m;
    while ((m = LONG_NUM_RE.exec(raw)) !== null) {
      const idx = m.index;
      while (scanPos < idx) {
        const q = raw.indexOf('"', scanPos);
        if (q === -1 || q >= idx) {
          scanPos = idx;
          break;
        }
        let bs = 0;
        let k = q - 1;
        while (k >= 0 && raw.charCodeAt(k) === 92) {
          bs++;
          k--;
        }
        if ((bs & 1) === 0) inStr = !inStr;
        scanPos = q + 1;
      }
      if (inStr) continue;
      const tok = m[0];
      if (tok.indexOf(".") !== -1 || tok.indexOf("e") !== -1 || tok.indexOf("E") !== -1) continue;
      if (Math.abs(Number(tok)) <= 9007199254740991) continue;
      out += raw.slice(lastEmit, idx) + '"' + prefix + (exact.push(tok) - 1) + '__"';
      lastEmit = idx + tok.length;
      scanPos = lastEmit;
    }
    const prepared = exact.length > 0 ? out + raw.slice(lastEmit) : raw;
    const data = JSON.parse(prepared);
    return { data, prefix, exact };
  }

  function stringifyJsonBigIntSafe(data, prefix, exact) {
    let out = JSON.stringify(data);
    if (exact.length > 0 && out.indexOf(prefix) !== -1) {
      const re = prefix === "__DY_INT64_" ? DEFAULT_BIGINT_RESTORE_RE : new RegExp('"' + prefix + '(\\d+)__"', "g");
      out = out.replace(re, (_, idx) => exact[Number(idx)]);
    }
    return out;
  }

  // ============================================================================
  // 3. UI Purification (Sidebar / Top Tabs / Festival Bottom Tab Skin)
  // ============================================================================
  function processUiCleanup(url, body) {
    let changed = false;

    if (/\/aweme\/homepage\/sidebar_data(?:\/|\?|$)/.test(url)) {
      if (isPlainObject(body.data_map)) {
        if (hasOwn(body.data_map, "recently_apps")) {
          delete body.data_map.recently_apps;
          changed = true;
        }
        if (hasOwn(body.data_map, "recently_users")) {
          delete body.data_map.recently_users;
          changed = true;
        }
      }
      return changed;
    }

    if (/\/aweme\/homepage\/render(?:\/|\?|$)/.test(url)) {
      if (isPlainObject(body.data)) {
        if (hasOwn(body.data, "tab_config")) {
          delete body.data.tab_config;
          changed = true;
        }
        if (Array.isArray(body.data.tab_list)) {
          const nextTabs = [];
          for (const tab of body.data.tab_list) {
            if (!isPlainObject(tab)) continue;
            if (isPlainObject(tab.extra) && isPlainObject(tab.extra.side_bar) && Array.isArray(tab.extra.side_bar.modules)) {
              for (const mod of tab.extra.side_bar.modules) {
                if (!isPlainObject(mod) || !Array.isArray(mod.items)) continue;
                for (const item of mod.items) {
                  if (
                    isPlainObject(item) &&
                    isPlainObject(item.data) &&
                    isPlainObject(item.data.first_page_module) &&
                    item.data.first_page_module.module_title === "常用功能"
                  ) {
                    item.data = {};
                    changed = true;
                  }
                }
              }
            }
            if (isPlainObject(tab.extra) && Array.isArray(tab.extra.tab_list)) {
              const filtered = tab.extra.tab_list.filter(
                (t) => isPlainObject(t) && KEEP_TOP_TABS.has(t.tab_id)
              );
              if (filtered.length !== tab.extra.tab_list.length) {
                tab.extra.tab_list = filtered;
                changed = true;
              }
              if (filtered.length > 0) {
                nextTabs.push(tab);
              } else {
                changed = true;
              }
            } else {
              nextTabs.push(tab);
            }
          }
          if (nextTabs.length !== body.data.tab_list.length) {
            body.data.tab_list = nextTabs;
            changed = true;
          }
        }
      }
      return changed;
    }

    if (/\/tfe\/api\/request_combine\/v1(?:\/|\?|$)/.test(url)) {
      const settingsObj =
        body &&
        body.data &&
        body.data["/service/settings/v3/"] &&
        body.data["/service/settings/v3/"].body &&
        body.data["/service/settings/v3/"].body.data &&
        body.data["/service/settings/v3/"].body.data.settings;
      if (isPlainObject(settingsObj)) {
        for (const k of Object.keys(settingsObj)) {
          if (
            k === "homepage_tab_skin_enable" ||
            /^homepage_.*_tab_skin/.test(k)
          ) {
            if (settingsObj[k] !== false) {
              settingsObj[k] = false;
              changed = true;
            }
          }
        }
      }
      return changed;
    }

    if (/\/service\/settings\/v3(?:\/|\?|$)/.test(url)) {
      if (isPlainObject(body.data) && isPlainObject(body.data.key_vids_mp)) {
        for (const k of SETTINGS_SKIN_DELETE_KEYS) {
          if (hasOwn(body.data.key_vids_mp, k)) {
            delete body.data.key_vids_mp[k];
            changed = true;
          }
        }
      }
      if (isPlainObject(body.data) && isPlainObject(body.data.settings)) {
        for (const k of Object.keys(body.data.settings)) {
          if (
            k === "homepage_tab_skin_enable" ||
            /^homepage_.*_tab_skin/.test(k)
          ) {
            if (body.data.settings[k] !== false) {
              body.data.settings[k] = false;
              changed = true;
            }
          }
        }
      }
      return changed;
    }

    return changed;
  }

  // ============================================================================
  // 4. JSON Feed Ad Filter, Commercial Anchor Strip & Watermark-Free Unlock
  // ============================================================================
  function hasAdLabel(arr) {
    if (!Array.isArray(arr)) return false;
    for (const entry of arr) {
      if (!entry) continue;
      const txt =
        typeof entry === "string"
          ? entry
          : entry.text || entry.label_name || entry.title || entry.name || "";
      if (AD_LABELS.has(String(txt).trim())) return true;
    }
    return false;
  }

  function detectAd(obj) {
    if (!isPlainObject(obj)) return false;
    for (let i = 0; i < AD_FLAGS.length; i++) {
      const v = obj[AD_FLAGS[i]];
      if (v && isOn(v)) return true;
    }
    for (let i = 0; i < AD_NUMS.length; i++) {
      const v = obj[AD_NUMS[i]];
      if (v && isPosNum(v)) return true;
    }
    for (let i = 0; i < AD_OBJS.length; i++) {
      const v = obj[AD_OBJS[i]];
      if (v && hasPayload(v)) return true;
    }
    if (obj.aweme_type !== undefined && Number(obj.aweme_type) === 34) return true;
    if (obj.card_type === "ad" || obj.card_type === "commercial") return true;
    if (obj.live_window_show === true || obj.promoted_other_live === true) return true;

    if (isPlainObject(obj.cell_room)) {
      if (
        isOn(obj.cell_room.is_ads) ||
        isOn(obj.cell_room.is_ad) ||
        hasPayload(obj.cell_room.raw_ad_data) ||
        hasPayload(obj.cell_room.ad_info)
      ) {
        return true;
      }
    }
    if (isPlainObject(obj.aladdin_info)) {
      if (
        isOn(obj.aladdin_info.is_ad) ||
        isOn(obj.aladdin_info.is_ads) ||
        hasPayload(obj.aladdin_info.raw_ad_data) ||
        hasPayload(obj.aladdin_info.ad_info)
      ) {
        return true;
      }
    }
    if (Array.isArray(obj.card_entries)) {
      for (let i = 0; i < obj.card_entries.length; i++) {
        const card = obj.card_entries[i];
        if (
          isPlainObject(card) &&
          (isOn(card.is_ad) ||
            isOn(card.is_ads) ||
            hasPayload(card.ad_info) ||
            hasPayload(card.raw_ad_data) ||
            isPosNum(card.ad_id))
        ) {
          return true;
        }
      }
    }
    if (
      (obj.label_top_text && hasAdLabel(obj.label_top_text)) ||
      (obj.commerce_top_labels && hasAdLabel(obj.commerce_top_labels)) ||
      (obj.video_labels && hasAdLabel(obj.video_labels)) ||
      (obj.ad_tag_list && hasAdLabel(obj.ad_tag_list))
    ) {
      return true;
    }
    return false;
  }

  function stripAnchorsFromItem(item) {
    if (!isPlainObject(item)) return false;
    let hit = false;
    for (let i = 0; i < ANCHOR_STRIP_KEYS.length; i++) {
      const key = ANCHOR_STRIP_KEYS[i];
      if (item[key] != null) {
        item[key] = undefined;
        hit = true;
      }
    }
    if (Array.isArray(item.interaction_stickers) && item.interaction_stickers.length > 0) {
      const stickers = item.interaction_stickers;
      const kept = [];
      for (let i = 0; i < stickers.length; i++) {
        const st = stickers[i];
        if (
          isPlainObject(st) &&
          (hasPayload(st.ad_info) ||
            hasPayload(st.raw_ad_data) ||
            hasPayload(st.commerce_info) ||
            hasPayload(st.product_info) ||
            hasPayload(st.shop_info))
        ) {
          hit = true;
          continue;
        }
        kept.push(st);
      }
      if (kept.length !== stickers.length) {
        item.interaction_stickers = kept;
      }
    }
    return hit;
  }

  const PLAYWM_RE = /\/playwm(?=\/|\?|$)/g;
  const WATERMARK_RE = /([?&])watermark=\d+/g;
  const LOGO_NAME_RE = /([?&])logo_name=[^&]+/g;
  const VIDEO_ADDR_KEYS = ["play_addr", "play_addr_h264", "play_addr_265", "play_addr_bytevc1", "download_addr"];

  function cleanMediaUrl(rawUrl) {
    let out = rawUrl;
    if (out.indexOf("playwm") !== -1) out = out.replace(PLAYWM_RE, "/play");
    if (out.indexOf("watermark=") !== -1) out = out.replace(WATERMARK_RE, "$1watermark=0");
    if (out.indexOf("logo_name=") !== -1) out = out.replace(LOGO_NAME_RE, "");
    return out;
  }

  function normalizeAddress(addr) {
    if (!isPlainObject(addr) || !Array.isArray(addr.url_list)) return false;
    let changed = false;
    const urls = addr.url_list;
    for (let i = 0; i < urls.length; i++) {
      const u = urls[i];
      if (typeof u === "string") {
        const next = cleanMediaUrl(u);
        if (next !== u) {
          urls[i] = next;
          changed = true;
        }
      }
    }
    return changed;
  }

  function normalizeVideo(video) {
    if (!isPlainObject(video)) return false;
    let changed = false;

    for (let i = 0; i < VIDEO_ADDR_KEYS.length; i++) {
      if (normalizeAddress(video[VIDEO_ADDR_KEYS[i]])) changed = true;
    }

    let bestCleanAddr = video.play_addr;
    if (Array.isArray(video.bit_rate) && video.bit_rate.length > 0) {
      let bestPx = -1;
      let bestBr = -1;
      const brList = video.bit_rate;
      for (let i = 0; i < brList.length; i++) {
        const br = brList[i];
        if (!isPlainObject(br)) continue;
        const pa = br.play_addr;
        if (normalizeAddress(pa)) changed = true;
        if (isPlainObject(pa) && Array.isArray(pa.url_list) && pa.url_list.length > 0) {
          const px = (Number(pa.width) || 0) * (Number(pa.height) || 0);
          const rate = Number(br.bit_rate) || 0;
          if (px > bestPx || (px === bestPx && rate > bestBr)) {
            bestPx = px;
            bestBr = rate;
            bestCleanAddr = pa;
          }
        }
      }
    }

    if (isPlainObject(bestCleanAddr) && Array.isArray(bestCleanAddr.url_list) && bestCleanAddr.url_list.length > 0) {
      video.download_addr = bestCleanAddr;
      video.download_suffix_logo_addr = bestCleanAddr;
      changed = true;
    }

    if (video.has_watermark !== false) {
      video.has_watermark = false;
      changed = true;
    }
    if (video.has_download_suffix_logo_addr !== false) {
      video.has_download_suffix_logo_addr = false;
      changed = true;
    }
    if (video.misc_download_addrs !== undefined) {
      video.misc_download_addrs = undefined;
      changed = true;
    }
    return changed;
  }

  function normalizeImageList(images) {
    if (!Array.isArray(images)) return false;
    let changed = false;
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      if (!isPlainObject(img)) continue;
      if (normalizeAddress(img.display_image)) changed = true;
      if (normalizeAddress(img.origin_image)) changed = true;
      if (normalizeAddress(img)) changed = true;

      const cleanImg =
        isPlainObject(img.origin_image) &&
        Array.isArray(img.origin_image.url_list) &&
        img.origin_image.url_list.length > 0
          ? img.origin_image
          : isPlainObject(img.display_image) &&
              Array.isArray(img.display_image.url_list) &&
              img.display_image.url_list.length > 0
            ? img.display_image
            : null;
      if (cleanImg) {
        img.owner_watermark_image = cleanImg;
        img.user_watermark_image = cleanImg;
        img.download_image = cleanImg;
        changed = true;
      }
      if (isPlainObject(img.video) && normalizeVideo(img.video)) {
        changed = true;
      }
    }
    return changed;
  }

  function unlockWatermarkForAweme(item) {
    if (!isPlainObject(item)) return false;
    let changed = false;

    if (item.prevent_download !== false) {
      item.prevent_download = false;
      changed = true;
    }
    if (item.download_status !== undefined && item.download_status !== 0) {
      item.download_status = 0;
      changed = true;
    }
    if (isPlainObject(item.status)) {
      if (item.status.reviewed !== 1) {
        item.status.reviewed = 1;
        changed = true;
      }
      if (item.status.self_see !== false) {
        item.status.self_see = false;
        changed = true;
      }
    }
    if (isPlainObject(item.video_control)) {
      if (item.video_control.allow_download !== true) {
        item.video_control.allow_download = true;
        changed = true;
      }
      if (item.video_control.prevent_download_type !== 0) {
        item.video_control.prevent_download_type = 0;
        changed = true;
      }
      if (item.video_control.show_progress_bar !== 1) {
        item.video_control.show_progress_bar = 1;
        changed = true;
      }
      if (item.video_control.draft_progress_bar !== 1) {
        item.video_control.draft_progress_bar = 1;
        changed = true;
      }
    }
    if (isPlainObject(item.aweme_acl)) {
      const directAcl = { code: 0, show_type: 2, transcode: 1, mute: false };
      item.aweme_acl.download_general = directAcl;
      item.aweme_acl.download_mask_panel = directAcl;
      item.aweme_acl.download_share_panel = directAcl;
      changed = true;
    }
    if (isPlainObject(item.video) && normalizeVideo(item.video)) {
      changed = true;
    }
    if (isPlainObject(item.image_post_info)) {
      if (item.image_post_info.without_watermark !== true) {
        item.image_post_info.without_watermark = true;
        changed = true;
      }
      if (normalizeImageList(item.image_post_info.images)) changed = true;
    }
    if (Array.isArray(item.images) && normalizeImageList(item.images)) {
      changed = true;
    }
    return changed;
  }

  function stripTopAdLists(obj) {
    if (!isPlainObject(obj)) return false;
    let changed = false;
    for (let i = 0; i < AD_LISTS.length; i++) {
      const key = AD_LISTS[i];
      if (Array.isArray(obj[key]) && obj[key].length > 0) {
        obj[key] = [];
        changed = true;
      }
    }
    return changed;
  }

  function processFeedArray(list, cfg) {
    if (!Array.isArray(list) || list.length === 0) return false;
    let changed = false;
    const kept = [];

    for (let i = 0; i < list.length; i++) {
      const wrap = list[i];
      if (!isPlainObject(wrap)) {
        kept.push(wrap);
        continue;
      }
      const inner = isPlainObject(wrap.aweme_info)
        ? wrap.aweme_info
        : isPlainObject(wrap.aweme)
          ? wrap.aweme
          : wrap;
      const looksLikeFeed = !!(
        inner.aweme_id ||
        inner.video != null ||
        inner.cell_room != null ||
        inner.image_post_info != null ||
        wrap.aweme_info ||
        wrap.aweme ||
        wrap.card_type != null ||
        wrap.doc_type != null
      );

      if (!looksLikeFeed) {
        if (detectAd(wrap)) {
          changed = true;
          continue;
        }
        kept.push(wrap);
        continue;
      }

      if ((wrap !== inner && detectAd(wrap)) || detectAd(inner)) {
        changed = true;
        continue;
      }

      if (cfg.stripAnchors) {
        if (stripAnchorsFromItem(inner)) changed = true;
        if (wrap !== inner && stripAnchorsFromItem(wrap)) changed = true;
      }
      if (cfg.removeWatermark) {
        if (unlockWatermarkForAweme(inner)) changed = true;
      }

      if (Array.isArray(wrap.aweme_list) && processFeedArray(wrap.aweme_list, cfg)) changed = true;
      if (Array.isArray(wrap.item_list) && processFeedArray(wrap.item_list, cfg)) changed = true;

      kept.push(wrap);
    }

    if (kept.length !== list.length) {
      list.length = 0;
      for (let i = 0; i < kept.length; i++) list.push(kept[i]);
    }
    return changed;
  }

  const API_AD_URL_RE = /\/api\/ad\//;
  const JSON_START_RE = /^\s*[{\[]/;

  function processJsonResponse(url, raw, cfg) {
    if (typeof raw !== "string" || !JSON_START_RE.test(raw)) return null;

    const isUiCleanupUrl = UI_CLEANUP_URL_RE.test(url);
    if (isUiCleanupUrl && !cfg.cleanUI) return null;

    const { data: body, prefix, exact } = parseJsonBigIntSafe(raw);
    if (!isPlainObject(body)) return null;

    let changed = false;

    // UI cleanup endpoints
    if (isUiCleanupUrl) {
      if (processUiCleanup(url, body)) changed = true;
      return changed ? stringifyJsonBigIntSafe(body, prefix, exact) : null;
    }

    // Top-level ad pools
    if (stripTopAdLists(body)) changed = true;
    if (isPlainObject(body.data) && stripTopAdLists(body.data)) changed = true;

    // /api/ad/ fallback cleanup
    if (API_AD_URL_RE.test(url) && isPlainObject(body.data)) {
      if (Array.isArray(body.data.list) && body.data.list.length > 0) {
        body.data.list = [];
        changed = true;
      }
      if (Array.isArray(body.data.splash) && body.data.splash.length > 0) {
        body.data.splash = [];
        changed = true;
      }
    }

    const arrays = [];
    if (Array.isArray(body.aweme_list)) arrays.push(body.aweme_list);
    if (isPlainObject(body.data) && Array.isArray(body.data.aweme_list)) arrays.push(body.data.aweme_list);
    if (Array.isArray(body.data)) arrays.push(body.data);
    if (isPlainObject(body.data) && Array.isArray(body.data.data)) arrays.push(body.data.data);
    if (Array.isArray(body.cards)) arrays.push(body.cards);
    if (isPlainObject(body.data) && Array.isArray(body.data.cards)) arrays.push(body.data.cards);
    if (Array.isArray(body.item_list)) arrays.push(body.item_list);
    if (isPlainObject(body.data) && Array.isArray(body.data.item_list)) arrays.push(body.data.item_list);

    for (let i = 0; i < arrays.length; i++) {
      if (processFeedArray(arrays[i], cfg)) changed = true;
    }

    if (isPlainObject(body.aweme_detail)) {
      if (cfg.stripAnchors && stripAnchorsFromItem(body.aweme_detail)) changed = true;
      if (cfg.removeWatermark && unlockWatermarkForAweme(body.aweme_detail)) changed = true;
    }

    return changed ? stringifyJsonBigIntSafe(body, prefix, exact) : null;
  }

  // ============================================================================
  // 5. Web & Share Page Watermark-Free Media Extractor (Pure HTML/CSS, zero JS)
  // ============================================================================
  const WEB_TAG_REGEXES = [
    /<script[^>]+id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i,
    /<script[^>]+id=["']SIGI_STATE["'][^>]*>([\s\S]*?)<\/script>/i,
    /<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i,
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i,
  ];

  function decodeMaybe(raw) {
    try {
      return decodeURIComponent(raw);
    } catch (_) {
      return raw;
    }
  }

  function readBalancedObject(source, start) {
    let depth = 0;
    let quote = "";
    let escaped = false;
    for (let i = start; i < source.length; i++) {
      const ch = source.charAt(i);
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quote) {
          quote = "";
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    return null;
  }

  function extractAssignedObject(source, marker) {
    let from = 0;
    while (from < source.length) {
      const at = source.indexOf(marker, from);
      if (at < 0) return null;
      const start = source.indexOf("{", at + marker.length);
      if (start < 0) return null;
      const raw = readBalancedObject(source, start);
      if (raw) {
        try {
          return JSON.parse(raw);
        } catch (_) {}
      }
      from = start + 1;
    }
    return null;
  }

  function extractWebPageData(html) {
    for (let i = 0; i < WEB_TAG_REGEXES.length; i++) {
      const m = html.match(WEB_TAG_REGEXES[i]);
      if (m && m[1]) {
        try {
          return JSON.parse(decodeMaybe(m[1].trim()));
        } catch (_) {}
      }
    }
    return (
      extractAssignedObject(html, "window._ROUTER_DATA") ||
      extractAssignedObject(html, "self._ROUTER_DATA")
    );
  }

  const HTTP_URL_RE = /^https?:\/\//i;
  const VIDEO_URI_RE = /^v0[0-9a-z]{10,}$/i;

  function collectWebAddress(addr, output) {
    if (!isPlainObject(addr) || !Array.isArray(addr.url_list)) return;
    for (const u of addr.url_list) {
      if (typeof u !== "string") continue;
      const cleaned = cleanMediaUrl(u);
      if (HTTP_URL_RE.test(cleaned)) output.push(cleaned);
    }
  }

  function collectWebVideoAddr(addr, output) {
    if (!isPlainObject(addr)) return;
    collectWebAddress(addr, output);
    if (typeof addr.uri === "string" && VIDEO_URI_RE.test(addr.uri)) {
      output.push(
        "https://aweme.snssdk.com/aweme/v1/play/?video_id=" +
          encodeURIComponent(addr.uri) +
          "&ratio=1080p&line=0"
      );
    }
  }

  function collectWebMedia(value, images, videos, depth) {
    if (!value || typeof value !== "object" || depth > 14) return;
    if (Array.isArray(value)) {
      for (const item of value) collectWebMedia(item, images, videos, depth + 1);
      return;
    }
    collectWebVideoAddr(value.play_addr, videos);
    collectWebVideoAddr(value.download_addr, videos);
    collectWebVideoAddr(value.video_play_addr, videos);

    if (Array.isArray(value.images)) {
      for (const img of value.images) {
        if (!isPlainObject(img)) continue;
        collectWebAddress(img.origin_image, images);
        collectWebAddress(img.display_image, images);
        collectWebAddress(img, images);
        if (isPlainObject(img.video) && img.video.play_addr) {
          collectWebVideoAddr(img.video.play_addr, videos);
        }
      }
    }
    for (const k of Object.keys(value)) {
      if (
        k === "play_addr" ||
        k === "download_addr" ||
        k === "video_play_addr" ||
        k === "images"
      ) {
        continue;
      }
      const child = value[k];
      if (child && typeof child === "object") {
        collectWebMedia(child, images, videos, depth + 1);
      }
    }
  }

  function uniqueList(list) {
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  }

  function escapeHtml(val) {
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function buildPureHtmlToolbar(images, videos) {
    let html =
      '<div id="dy-clean-bar" style="position:fixed;top:12px;left:12px;right:12px;z-index:2147483647;' +
      "background:rgba(18,18,24,.96);padding:12px 14px;border-radius:14px;" +
      "font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#fff;" +
      'box-shadow:0 10px 32px rgba(0,0,0,.55);max-height:82vh;overflow-y:auto">';
    html +=
      '<details open><summary style="cursor:pointer;list-style:none;display:flex;align-items:center;' +
      'justify-content:space-between;font-weight:700;font-size:14px;color:#25f4ee">' +
      "<span>✨ 无水印原画直存</span>" +
      '<span style="color:#aaa;font-size:12px;font-weight:400">点击收起 / 展开</span></summary>';
    html += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">';
    if (videos.length > 0) {
      html +=
        '<a href="' +
        escapeHtml(videos[0]) +
        '" target="_blank" rel="noreferrer" download="douyin_clean.mp4" ' +
        'style="flex:1;min-width:140px;background:#25f4ee;color:#000;text-decoration:none;' +
        'text-align:center;padding:10px 12px;border-radius:10px;font-weight:700;font-size:14px">' +
        "打开无水印视频源</a>";
    }
    html += "</div>";
    if (images.length > 0) {
      html +=
        '<div style="color:#ccc;font-size:12px;margin-top:10px">共提取原图 ' +
        images.length +
        " 张（长按图片直接存相册）：</div>" +
        '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:8px">';
      for (let i = 0; i < images.length; i++) {
        const safeUrl = escapeHtml(images[i]);
        html +=
          '<a href="' +
          safeUrl +
          '" target="_blank" rel="noreferrer" style="display:block;text-decoration:none">' +
          '<img src="' +
          safeUrl +
          '" style="width:100%;height:120px;object-fit:cover;border-radius:8px;border:1px solid rgba(255,255,255,.15)" />' +
          '<div style="color:#ccc;font-size:11px;text-align:center;margin-top:2px">原图 #' +
          (i + 1) +
          "</div></a>";
      }
      html += "</div>";
    }
    html += "</details></div>";
    return html;
  }

  function processWebHtml(html) {
    if (typeof html !== "string" || !html) return null;
    if (html.indexOf('id="dy-clean-bar"') !== -1) return null;
    const mediaData = extractWebPageData(html);
    if (!mediaData) return null;

    const images = [];
    const videos = [];
    collectWebMedia(mediaData, images, videos, 0);
    const uniqImages = uniqueList(images);
    const uniqVideos = uniqueList(videos);
    if (uniqImages.length === 0 && uniqVideos.length === 0) return null;

    const bar = buildPureHtmlToolbar(uniqImages, uniqVideos);
    let bodyIdx = html.lastIndexOf("</body>");
    if (bodyIdx === -1) {
      const m = /<\/body>/i.exec(html);
      if (m) bodyIdx = m.index;
    }
    if (bodyIdx !== -1) {
      return html.slice(0, bodyIdx) + bar + html.slice(bodyIdx);
    }
    return html + bar;
  }

  // ============================================================================
  // Entrypoint
  // ============================================================================
  function main() {
    if (typeof $response === "undefined" || !$response || !$response.body) {
      return $done({});
    }
    const url = String((typeof $request !== "undefined" && $request && $request.url) || "");
    const cfg = parseArgs(typeof $argument !== "undefined" ? $argument : "");
    const raw = $response.body;

    // 1. Web / Share HTML pages
    if (
      typeof raw === "string" &&
      /^https?:\/\/(?:www\.iesdouyin|m\.douyin|www\.douyin)\.com\//i.test(url)
    ) {
      if (!cfg.webWatermarkBar) return $done({});
      const patched = processWebHtml(raw);
      return patched ? $done({ body: patched }) : $done({});
    }

    // 2. Binary mode (Uint8Array / ArrayBuffer from /aweme/v*/feed/)
    if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      if (bytes.length === 0) return $done({});

      if (looksLikeJsonBytes(bytes)) {
        const text = bytesToUtf8(bytes);
        const modifiedJson = processJsonResponse(url, text, cfg);
        return modifiedJson ? $done({ body: utf8ToBytes(modifiedJson) }) : $done({});
      }

      const filteredPb = filterProtobufFeed(bytes, cfg);
      return filteredPb ? $done({ body: filteredPb }) : $done({});
    }

    // 3. Text JSON responses (aggr* / aweme.snssdk.com)
    if (typeof raw === "string") {
      const modifiedJson = processJsonResponse(url, raw, cfg);
      return modifiedJson ? $done({ body: modifiedJson }) : $done({});
    }

    return $done({});
  }

  try {
    main();
  } catch (_) {
    $done({});
  }
})();
