// BiliBili ADBlock — Lightweight Pure-JSC HTTP Request Handler (Hawk-Song/surge)
// Handles feed/index banner_hash signing, xlive highest-quality (qn=30000), and
// opt-in commercial/third-party privacy request blocking in ~6 KB pure JSC
// without loading the 220 KB Protobuf/pako bundle (adblock.request.js).
"use strict";

(() => {
  if (typeof $request === "undefined" || !$request || typeof $request.url !== "string" || !$request.url) {
    if (typeof $done === "function") $done({});
    return;
  }

  let url;
  try {
    url = new URL($request.url);
  } catch {
    $done({});
    return;
  }

  const host = url.hostname;
  const pathname = url.pathname;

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

  function parseBool(v, fallback) {
    if (v === undefined || v === null) return fallback;
    if (v === true || v === 1 || v === "true" || v === "1") return true;
    if (v === false || v === 0 || v === "false" || v === "0") return false;
    return fallback;
  }

  function loadSettingsAndCaches() {
    const rawArg = {};
    try {
      if (typeof $argument === "string" && $argument) {
        const trimmed = $argument.trim();
        if (trimmed.startsWith("{")) {
          Object.assign(rawArg, JSON.parse(trimmed));
        } else {
          for (const part of trimmed.split("&")) {
            const eq = part.indexOf("=");
            if (eq < 0) continue;
            const k = part.slice(0, eq).trim();
            const v = part.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
            rawArg[k] = v;
          }
        }
      } else if ($argument && typeof $argument === "object") {
        Object.assign(rawArg, $argument);
      }
    } catch {}

    const storage = String(lookup(rawArg, "Storage") || "Argument");
    let storeSettings = null;
    let storeCaches = null;
    if (typeof $persistentStore !== "undefined" && typeof $persistentStore.read === "function") {
      try {
        const raw = $persistentStore.read("Biliverse");
        if (raw) {
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          const mod = parsed && parsed.ADBlock;
          if (mod && typeof mod === "object") {
            if (mod.Settings) {
              storeSettings = typeof mod.Settings === "string" ? JSON.parse(mod.Settings) : mod.Settings;
            }
            if (mod.Caches) {
              storeCaches = typeof mod.Caches === "string" ? JSON.parse(mod.Caches) : mod.Caches;
            }
          }
        }
      } catch {}
    }

    const get = (key, fallback) => {
      if (storage === "database") return fallback;
      if (storage === "PersistentStore") {
        const sv = lookup(storeSettings, key);
        if (sv !== undefined) return parseBool(sv, fallback);
        return parseBool(lookup(rawArg, key), fallback);
      }
      const av = lookup(rawArg, key);
      if (av !== undefined) return parseBool(av, fallback);
      return parseBool(lookup(storeSettings, key), fallback);
    };

    return {
      FeedActivity: get("Feed.Activity", false),
      XliveHighestQuality: get("Xlive.HighestQuality", true),
      BlockBiliCommercial: get("Privacy.BlockBiliCommercial", false),
      BlockThirdParty: get("Privacy.BlockThirdParty", false),
      Strict: get("Privacy.Strict", false),
      caches: storeCaches && typeof storeCaches === "object" ? storeCaches : {},
    };
  }

  // RFC 1321 pure-JS MD5 (ASCII/UTF-8, lowercase hex, zero fromCharCode)
  function md5Hex(str) {
    const encoded = encodeURIComponent(str);
    const bytes = [];
    for (let i = 0; i < encoded.length; i++) {
      if (encoded.charCodeAt(i) === 37 && i + 2 < encoded.length) {
        bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(encoded.charCodeAt(i));
      }
    }
    const len = bytes.length;
    const nWords = (((len + 8) >> 6) + 1) << 4;
    const x = new Int32Array(nWords);
    for (let i = 0; i < len; i++) {
      x[i >> 2] |= bytes[i] << ((i & 3) << 3);
    }
    x[len >> 2] |= 0x80 << ((len & 3) << 3);
    const bitLen = len * 8;
    x[nWords - 2] = bitLen & 0xffffffff;
    x[nWords - 1] = Math.floor(bitLen / 0x100000000);

    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = [
      -680876936, -389564586, 606105819, -1044525330, -176418897, 1200080426, -1473231341, -45705983,
      1770035416, -1958414417, -42063, -1990404162, 1804603682, -40341101, -1502002290, 1236535329,
      -165796510, -1069501632, 643717713, -373897302, -701558691, 38016083, -660478335, -405537848,
      568446438, -1019803690, -187363961, 1163531501, -1444681467, -51403784, 1735328473, -1926607734,
      -378558, -2022574463, 1839030562, -35309556, -1530992060, 1272893353, -155497632, -1094730640,
      681279174, -358537222, -722521979, 76029189, -640364487, -421815835, 530742520, -995338651,
      -198630844, 1126891415, -1416354905, -57434055, 1700485571, -1894986606, -1051523, -2054922799,
      1873313359, -30611744, -1560198380, 1309151649, -145523070, -1120210379, 718787259, -343485551,
    ];

    let a0 = 0x67452301 | 0;
    let b0 = 0xefcdab89 | 0;
    let c0 = 0x98badcfe | 0;
    let d0 = 0x10325476 | 0;

    for (let i = 0; i < nWords; i += 16) {
      let a = a0;
      let b = b0;
      let c = c0;
      let d = d0;
      for (let j = 0; j < 64; j++) {
        let f;
        let g;
        if (j < 16) {
          f = (b & c) | (~b & d);
          g = j;
        } else if (j < 32) {
          f = (d & b) | (~d & c);
          g = (5 * j + 1) & 15;
        } else if (j < 48) {
          f = b ^ c ^ d;
          g = (3 * j + 5) & 15;
        } else {
          f = c ^ (b | ~d);
          g = (7 * j) & 15;
        }
        const sum = (a + f + K[j] + x[i + g]) | 0;
        a = d;
        d = c;
        c = b;
        b = (b + ((sum << S[j]) | (sum >>> (32 - S[j])))) | 0;
      }
      a0 = (a0 + a) | 0;
      b0 = (b0 + b) | 0;
      c0 = (c0 + c) | 0;
      d0 = (d0 + d) | 0;
    }

    const HEX = "0123456789abcdef";
    let out = "";
    const words = [a0, b0, c0, d0];
    for (let w = 0; w < 4; w++) {
      const v = words[w];
      for (let b = 0; b < 4; b++) {
        const byte = (v >>> (b * 8)) & 0xff;
        out += HEX[(byte >>> 4) & 0xf] + HEX[byte & 0xf];
      }
    }
    return out;
  }

  const cfg = loadSettingsAndCaches();

  // 1. Live room highest quality (qn=30000)
  if (
    (host === "api.live.bilibili.com" || host === "api.live.biliapi.net") &&
    pathname === "/xlive/app-room/v2/index/getRoomPlayInfo"
  ) {
    if (!cfg.XliveHighestQuality) {
      $done({});
      return;
    }
    const raw = $request.url;
    const hashIndex = raw.indexOf("#");
    const head = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    const tail = hashIndex >= 0 ? raw.slice(hashIndex) : "";
    const queryIndex = head.indexOf("?");
    if (queryIndex < 0) {
      $done({});
      return;
    }
    let changed = false;
    const params = head.slice(queryIndex + 1).split("&").map((param) => {
      const eq = param.indexOf("=");
      const key = eq >= 0 ? param.slice(0, eq) : param;
      if (key !== "qn") return param;
      if (eq >= 0 && param.slice(eq + 1) === "30000") return param;
      changed = true;
      return "qn=30000";
    });
    if (changed) {
      $done({ url: head.slice(0, queryIndex + 1) + params.join("&") + tail });
    } else {
      $done({});
    }
    return;
  }

  // 2. Feed index banner_hash rewrite (when Feed.Activity=true)
  if (
    (host === "app.bilibili.com" || host === "app.biliapi.net" || host === "app.biliapi.com") &&
    pathname === "/x/v2/feed/index"
  ) {
    if (!cfg.FeedActivity) {
      $done({});
      return;
    }
    if (url.searchParams.has("banner_hash") && url.searchParams.get("login_event") !== "0") {
      url.searchParams.delete("sign");
      url.searchParams.set("open_event", "");
      url.searchParams.set("pull", "0");
      if (cfg.caches.banner_hash) {
        url.searchParams.set("banner_hash", String(cfg.caches.banner_hash));
      }
      const sign = md5Hex(url.search.substring(1) + "c2ed53a74eeefe3cf99fbd01d8c9c375");
      url.searchParams.set("sign", sign);
      $done({ url: url.toString() });
      return;
    }
    $done({});
    return;
  }

  // 3. Opt-in BiliBili commercial / third-party attribution local responses
  if (host === "cm.bilibili.com" && (cfg.BlockBiliCommercial || cfg.Strict)) {
    if (pathname === "/cm/api/conversion/mobile/v2") {
      $done({
        response: {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: '{"code":0,"message":"success"}',
        },
      });
      return;
    }
    if (pathname === "/cm/api/fees/wise") {
      $done({
        response: {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: '{"code":0}',
        },
      });
      return;
    }
  }

  if (host === "adtrack.qianwen.com" && (cfg.BlockThirdParty || cfg.Strict)) {
    if (/^\/v3\/ad\/(?:show\/)?bilibili$/.test(pathname)) {
      $done({
        response: {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
          body: "",
        },
      });
      return;
    }
  }

  if (host === "tkio-redirect.solar-engine.com" && (cfg.BlockThirdParty || cfg.Strict)) {
    if (pathname.startsWith("/receive/turl/")) {
      $done({
        response: {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: '{"status":0}',
        },
      });
      return;
    }
  }

  $done({});
})();
