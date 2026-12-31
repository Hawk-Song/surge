#!/usr/bin/env node
/**
 * Runtime smoke test suite for ALL JavaScript scripts in scripts/.
 *
 * Verifies every .js script under scripts/:
 *   1. Parses cleanly with zero syntax errors (vm.Script).
 *   2. Executes inside an isolated mock Surge runtime and calls $done(...) cleanly
 *      (zero uncaught exceptions, fail-open behavior) across edge-case inputs:
 *        - Empty body ("" / Uint8Array(0))
 *        - Non-200 HTTP status (500)
 *        - Malformed non-JSON garbage body
 *        - Minimal empty JSON "{}"
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SCRIPTS_DIR = path.join(REPO_ROOT, "scripts");

function discoverScripts(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverScripts(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out.sort();
}

const SCRIPT_CACHE = new Map();

function getCompiledScript(scriptCode, filename) {
  let byCode = SCRIPT_CACHE.get(filename);
  if (!byCode) {
    byCode = new Map();
    SCRIPT_CACHE.set(filename, byCode);
  }
  let compiled = byCode.get(scriptCode);
  if (!compiled) {
    compiled = new vm.Script(scriptCode, { filename });
    byCode.set(scriptCode, compiled);
  }
  return compiled;
}

export function runSurgeScript(
  scriptCode,
  {
    filename = "script.js",
    request = { url: "https://example.com/", method: "GET", headers: {} },
    response = undefined,
    argument = "",
    store = new Map(),
    httpClientHandler = null,
    httpApiHandler = undefined,
    timeoutMs = 1500,
  } = {}
) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let doneCalls = 0;
    let donePayload = null;
    const logs = [];
    const timers = new Set();
    const immediates = new Set();

    const finish = (err, val) => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const im of immediates) clearImmediate(im);
      immediates.clear();
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const guardTimer = setTimeout(() => {
      finish(new Error(`Timeout (${timeoutMs}ms): $done() was never called in ${filename}`));
    }, timeoutMs);
    timers.add(guardTimer);

    const $done = (val) => {
      doneCalls += 1;
      donePayload = val;
      // Flush microtasks in the current turn before settling (zero artificial 5ms sleep)
      const im = setImmediate(() => {
        finish(null, { doneCalls, result: donePayload, logs, store });
      });
      immediates.add(im);
    };

    const makeHttpMethod = (method) => (opts, cb) => {
      const reqOpts = typeof opts === "string" ? { url: opts } : { ...(opts || {}) };
      reqOpts.method = reqOpts.method || method;
      const invoke = () => {
        if (httpClientHandler) {
          try {
            const resp = httpClientHandler(reqOpts);
            if (resp && typeof resp.then === "function") {
              resp.then(
                (r) => cb && cb(null, { status: r.status ?? 200, statusCode: r.status ?? 200, headers: r.headers || {} }, r.body ?? ""),
                (e) => cb && cb(String(e), null, null)
              );
              return;
            }
            if (resp && resp.error) {
              cb && cb(resp.error, null, null);
            } else {
              const r = resp || { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
              cb && cb(null, { status: r.status ?? 200, statusCode: r.status ?? 200, headers: r.headers || {} }, r.body ?? "");
            }
          } catch (e) {
            cb && cb(String(e), null, null);
          }
        } else {
          // Offline fail-safe stub: never makes real network calls
          cb && cb("offline-mock", null, null);
        }
      };
      queueMicrotask(invoke);
    };

    const $httpClient = {
      get: makeHttpMethod("GET"),
      post: makeHttpMethod("POST"),
      put: makeHttpMethod("PUT"),
      delete: makeHttpMethod("DELETE"),
      head: makeHttpMethod("HEAD"),
      patch: makeHttpMethod("PATCH"),
    };

    const $persistentStore = {
      read: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      write: (v, k) => {
        store.set(String(k), v == null ? "" : String(v));
        return true;
      },
    };

    const $httpAPI =
      httpApiHandler === null
        ? undefined
        : (method, apiPath, body, cb) => {
            queueMicrotask(() => {
              try {
                const res =
                  typeof httpApiHandler === "function"
                    ? httpApiHandler(method, apiPath, body)
                    : { requests: [] };
                cb && cb(res);
              } catch (_) {
                cb && cb(null);
              }
            });
          };

    const sandbox = {
      $request: request,
      $argument: argument,
      $persistentStore,
      $httpClient,
      ...($httpAPI !== undefined ? { $httpAPI } : {}),
      $notification: { post: () => {} },
      $environment: { "surge-version": "6.0.0", "surge-build": "3000", system: "iOS", language: "zh-Hans" },
      $script: { name: filename, startTime: new Date(), type: response !== undefined ? "http-response" : "http-request" },
      $done,
      console: {
        log: (...a) => logs.push(a.join(" ")),
        info: (...a) => logs.push(a.join(" ")),
        warn: (...a) => logs.push(a.join(" ")),
        error: (...a) => logs.push(a.join(" ")),
        debug: (...a) => logs.push(a.join(" ")),
      },
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Int8Array,
      Uint16Array,
      Int16Array,
      Uint32Array,
      Int32Array,
      Float32Array,
      Float64Array,
      DataView,
      ArrayBuffer,
      BigInt,
      atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
      btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
      setTimeout: (fn, ms = 0) => {
        const t = setTimeout(fn, Math.min(ms, 50));
        timers.add(t);
        return t;
      },
      clearTimeout: (t) => {
        timers.delete(t);
        clearTimeout(t);
      },
    };
    if (response !== undefined) {
      sandbox.$response = response;
    }
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;

    try {
      const ctx = vm.createContext(sandbox);
      const compiled = getCompiledScript(scriptCode, filename);
      compiled.runInContext(ctx, { timeout: timeoutMs });
    } catch (err) {
      finish(err);
    }
  });
}

// Representative URL & mode for each script
const SCRIPT_META = {
  "scripts/1688/1688.js": {
    mode: "response",
    url: "https://acs.m.taobao.com/gw/mtop.alibaba.cbu.app.homepage.startup/1.0/",
  },
  "scripts/apple-news/AppleNewsBilingual.v4.js": {
    mode: "response-binary",
    url: "https://c.apple.news/AgEabc123",
  },
  "scripts/bilibili/adblock.cdn.response.js": {
    mode: "response-binary",
    url: "https://grpc.biliapi.net/bilibili.app.show.v1.Popular/Index",
    argument: 'CDN.Optimize="true"&CDN.Host="3"&Storage="Argument"',
  },
  "scripts/bilibili/adblock.http.request.js": {
    mode: "request",
    url: "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=1&qn=10000",
    argument: 'Xlive.HighestQuality="true"&Storage="Argument"',
  },
  "scripts/bilibili/adblock.json.response.js": {
    mode: "response",
    url: "https://app.bilibili.com/x/v2/feed/index?idx=1",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/bilibili/adblock.request.js": {
    mode: "request",
    url: "https://app.bilibili.com/x/v2/feed/index?idx=1",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/bilibili/adblock.response.js": {
    mode: "response",
    url: "https://app.bilibili.com/x/v2/feed/index?idx=1",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/bilibili/enhanced.request.js": {
    mode: "request-binary",
    url: "https://grpc.biliapi.net/bilibili.app.show.v1.Mixture/RegionShortcut",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/bilibili/enhanced.response.js": {
    mode: "response",
    url: "https://app.bilibili.com/x/resource/show/tab/v2?build=1",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/bilibili/skin.js": {
    mode: "response",
    url: "https://app.bilibili.com/x/resource/show/skin?build=1",
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  },
  "scripts/bilibili/web_mobile.js": {
    mode: "response",
    url: "https://www.bilibili.com/en",
    argument: "hideBanner=true&feedColumns=2&sameTabInPwa=true&hideAdsAndClutter=true",
  },
  "scripts/debug/ad_locator.js": {
    mode: "response",
    url: "https://debug.example.invalid/v1/feed?page=1&token=secret",
    argument: "keywords=广告,推广&maxHits=10&logUnmatched=false",
  },
  "scripts/debug/pwa_html_exporter.js": {
    mode: "request",
    url: "https://www.zhihu.com/__surge_pwa_exporter__.js",
    argument: "pwaOnly=true&includeImages=false&position=right",
  },
  "scripts/douyin/douyin.js": {
    mode: "response",
    url: "https://aweme.snssdk.com/aweme/v2/feed/?count=6",
  },
  "scripts/dualsubs/composite.response.js": {
    mode: "response",
    url: "https://vod.media.dssott.com/ps01/disney/00000000-0000-0000-0000-000000000000/r/sub.vtt?subtype=Official",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/dualsubs/external.lyrics.response.js": {
    mode: "response",
    url: "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?format=json&subtype=External",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/dualsubs/manifest.response.js": {
    mode: "response",
    url: "https://vod.media.dssott.com/ps01/disney/00000000-0000-0000-0000-000000000000/cbcs-all-test.m3u8",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/dualsubs/spotify.request.js": {
    mode: "request",
    url: "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?format=json",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/dualsubs/spotify.response.js": {
    mode: "response",
    url: "https://api.spotify.com/v1/tracks?ids=4cOdK2wGLETKBW3PvgPWqT",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/dualsubs/translate.response.js": {
    mode: "response",
    url: "https://ipv4.oca.nflxvideo.net/?o=1&v=2&e=3&t=abc",
    argument: 'Storage="Argument"&LogLevel="OFF"',
  },
  "scripts/reddit/reddit.request.js": {
    mode: "request",
    url: "https://gql-fed.reddit.com/",
    argument: "translateLang=off",
  },
  "scripts/reddit/reddit.response.js": {
    mode: "response",
    url: "https://gql-fed.reddit.com/",
    argument: "unblockNsfw=true&hideGames=true&hideRecommendations=false",
  },
  "scripts/url-cleaner/url_cleaner.js": {
    mode: "request",
    url: "https://www.bilibili.com/video/BV1xx411c7mD?p=1",
    argument: "cleanTracking=true&bypassRedirect=true&debugLog=false",
  },
  "scripts/weibo/weibo_ads.js": {
    mode: "response",
    url: "https://api.weibo.cn/2/search/finder?c=iphone",
  },
  "scripts/weibo/weibo_main.js": {
    mode: "response",
    url: "https://api.weibo.cn/2/statuses/friends_timeline?c=iphone",
  },
  "scripts/weibo/weibo_vip.js": {
    mode: "response",
    url: "https://new.vip.weibo.cn/aj/appicon/list",
  },
  "scripts/x/x.js": {
    mode: "response",
    url: "https://x.com/i/api/graphql/abc123/HomeTimeline",
  },
  "scripts/xiaohongshu/xiaohongshu.js": {
    mode: "response",
    url: "https://edith.xiaohongshu.com/api/sns/v6/homefeed",
  },
  "scripts/youtube/key.js": {
    mode: "response-binary",
    url: "https://youtubei.googleapis.com/youtubei/v1/config",
  },
  "scripts/youtube/request.js": {
    mode: "request",
    url: "https://youtubei.googleapis.com/youtubei/v1/player/ad_break",
  },
  "scripts/youtube/response.js": {
    mode: "response-binary",
    url: "https://youtubei.googleapis.com/youtubei/v1/browse",
  },
  "scripts/youtube/ump.js": {
    mode: "response-binary",
    url: "https://rr1---sn-test.googlevideo.com/initplayback?cpn=abc&rn=1",
  },
  "scripts/privacy/privacy_dashboard.js": {
    mode: "generic",
    argument: "max_items=4&ignore_domains=",
  },
  "scripts/zhihu/Zhihu.js": {
    mode: "response",
    url: "https://api.zhihu.com/topstory/recommend?limit=10",
  },
};

async function main() {
  const files = discoverScripts(SCRIPTS_DIR);
  const failures = [];
  let passed = 0;

  if (files.length < 29) {
    console.error(`FAIL: expected >= 29 scripts, discovered ${files.length}`);
    process.exit(1);
  }

  for (const fullPath of files) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll(path.sep, "/");
    const code = fs.readFileSync(fullPath, "utf8");
    const meta = SCRIPT_META[rel];
    if (!meta) {
      failures.push(`${rel}: missing SCRIPT_META smoke test entry`);
      continue;
    }

    // 1. Parse check
    try {
      new vm.Script(code, { filename: rel });
    } catch (err) {
      failures.push(`${rel} [parse]: ${err.message}`);
      continue;
    }

    // 2. Runtime edge-case matrix
    const cases = [];
    if (meta.mode === "generic") {
      cases.push(
        { name: "empty-recent", httpApiHandler: () => ({ requests: [] }) },
        { name: "null-recent", httpApiHandler: () => null },
        { name: "malformed-recent", httpApiHandler: () => ({ requests: [null, {}, { URL: 123 }] }) },
        { name: "missing-http-api", httpApiHandler: null }
      );
    } else if (meta.mode === "request") {
      cases.push(
        { name: "empty-req", request: { url: meta.url, method: "GET", headers: {}, body: "" } },
        { name: "malformed-req", request: { url: meta.url, method: "POST", headers: { "content-type": "application/json" }, body: "<<<bad>>>" } }
      );
    } else if (meta.mode === "request-binary") {
      cases.push(
        { name: "empty-bin-req", request: { url: meta.url, method: "POST", headers: { "content-type": "application/grpc" }, body: new Uint8Array(0) } },
        { name: "garbage-bin-req", request: { url: meta.url, method: "POST", headers: { "content-type": "application/grpc" }, body: new Uint8Array([0xff, 0x00, 0x01]) } }
      );
    } else if (meta.mode === "response-binary") {
      cases.push(
        { name: "empty-bin", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 200, headers: {}, body: new Uint8Array(0) } },
        { name: "status-500", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 500, headers: {}, body: new Uint8Array([1, 2, 3]) } },
        { name: "garbage-bin", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 200, headers: {}, body: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) } }
      );
    } else {
      cases.push(
        { name: "empty-body", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 200, headers: { "content-type": "application/json" }, body: "" } },
        { name: "status-500", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 500, headers: { "content-type": "application/json" }, body: '{"error":true}' } },
        { name: "malformed-json", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 200, headers: { "content-type": "application/json" }, body: "<<<not json>>>" } },
        { name: "empty-json", request: { url: meta.url, method: "GET", headers: {} }, response: { status: 200, headers: { "content-type": "application/json" }, body: "{}" } }
      );
    }

    for (const tc of cases) {
      try {
        const res = await runSurgeScript(code, {
          filename: rel,
          request: tc.request,
          response: tc.response,
          argument: meta.argument || "",
          httpApiHandler: tc.httpApiHandler,
        });
        if (res.doneCalls < 1) {
          failures.push(`${rel} [${tc.name}]: $done() not called`);
        } else {
          passed += 1;
        }
      } catch (err) {
        failures.push(`${rel} [${tc.name}]: ${err.message}`);
      }
    }
  }

  console.log(`Scripts Smoke Tests: ${files.length} scripts checked, ${passed} edge cases passed, ${failures.length} failed.`);
  if (failures.length > 0) {
    for (const f of failures) console.error("  FAIL:", f);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
