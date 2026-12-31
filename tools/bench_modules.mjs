#!/usr/bin/env node
/**
 * Performance & ReDoS benchmark suite covering ALL 19 Surge modules, all regexes,
 * JQ Body Rewrites, and hot-path JavaScript execution.
 *
 * Usage:
 *   node tools/bench_modules.mjs [--json <out.json>] [--check]
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function discoverSgmodules() {
  const out = [];
  for (const name of fs.readdirSync(REPO_ROOT)) {
    if (name.endsWith(".sgmodule")) out.push(path.join(REPO_ROOT, name));
  }
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith(".sgmodule")) out.push(full);
    }
  };
  walk(path.join(REPO_ROOT, "modules"));
  return out.sort();
}

function stripInlineReq(line) {
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && (i === 0 || line[i - 1] !== "\\")) inQ = !inQ;
    else if (!inQ && i > 0 && /\s/.test(line[i - 1]) && line.slice(i, i + 2) === "#!") {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function parseScriptPattern(rhs) {
  const clean = stripInlineReq(rhs);
  let inQ = false;
  let buf = "";
  const items = [];
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"' && (i === 0 || clean[i - 1] !== "\\")) {
      inQ = !inQ;
      buf += ch;
    } else if (ch === "," && !inQ) {
      items.push(buf.trim());
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf) items.push(buf.trim());
  for (const item of items) {
    const eq = item.indexOf("=");
    if (eq > 0 && item.slice(0, eq).trim().toLowerCase() === "pattern") {
      return item.slice(eq + 1).trim().replace(/^"|"$/g, "");
    }
  }
  return null;
}

function extractModuleRegexes(filePath) {
  const rel = path.relative(REPO_ROOT, filePath).replaceAll(path.sep, "/");
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  let section = null;
  const regexes = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.startsWith("#") || s.startsWith("//") || s.startsWith(";")) continue;
    const sm = s.match(/^\[([^\]]+)\]$/);
    if (sm) {
      section = sm[1].trim();
      continue;
    }
    if (section === "Rule" && s.toUpperCase().startsWith("URL-REGEX,")) {
      const rest = s.slice(10).trim();
      const m = rest.match(/^"([^"]+)"\s*,/);
      regexes.push({ rel, section, line: i + 1, pattern: m ? m[1] : rest.split(",")[0].trim() });
    } else if (section === "URL Rewrite" || section === "Map Local") {
      regexes.push({ rel, section, line: i + 1, pattern: s.split(/\s+/)[0] });
    } else if (section === "Header Rewrite" || section === "Body Rewrite") {
      const toks = s.split(/\s+/);
      if (toks.length >= 2) regexes.push({ rel, section, line: i + 1, pattern: toks[1] });
    } else if (section === "Script" && s.includes("=")) {
      const pat = parseScriptPattern(s.slice(s.indexOf("=") + 1));
      if (pat) regexes.push({ rel, section, line: i + 1, pattern: pat });
    }
  }
  return regexes;
}

// Adversarial URLs crafted specifically to probe backtracking on streaming/media/API regexes
const ADVERSARIAL_URLS = [
  "https://vod-us-east-1.airspace-cdn.airspace-edge.cbsivideo.com/" + "a/b/c/".repeat(40) + "manifest_1080p_segment_0001.m4s?a=1&b=2&c=3".repeat(4),
  "https://a.b.c.d.content.britbox.co.uk/" + "ep.ism/".repeat(20) + "a-textstream-b-textstream-c-textstream_001.m4s?foo=bar&baz=1".repeat(4),
  "https://cf.prod.media.max.com/" + "seg/".repeat(45) + "hlsMedia_1080p_chunk_999.ts?token=" + "x".repeat(120),
  "https://cdn.mubicdn.net/stream/" + "a/b/".repeat(30) + "drm_playlist.123.ism/default/drm_playlist.123-textstream_en_001.m4s?x=" + "y".repeat(100),
  "https://ipv4-c001-lax001.oca.nflxvideo.net/?o=1&v=123&e=1799999999&t=" + "a".repeat(250),
  "https://rr1---sn-abc123.googlevideo.com/initplayback?" + "foo=bar&".repeat(40) + "owc=yes&pai=0&pvi=0",
  "https://rr1---sn-abc123.googlevideo.com/initplayback?" + "owc=1&".repeat(30) + "pai=0&pvi=1",
  "https://issuecdn.baidupcs.com/issue/netdisk/" + "sub/dir/".repeat(40) + "normal_asset_icon.png?v=123",
  "https://staticsns.cdn.bcebos.com/amis/" + "folder/".repeat(45) + "not_a_banner_image.jpg?t=1",
  "https://link.zhihu.com/" + "path/".repeat(40) + "no_query_here_at_all_" + "x".repeat(100),
  "https://www.amazon.com/" + "slug/".repeat(40) + "not_dp_product_page_no_query_" + "x".repeat(80),
  "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?" + "a=1&".repeat(45) + "format=proto",
  "https://amdc.m.taobao.com/amdc/mobileDispatch?" + "k=v&".repeat(50) + "appkey=99999999",
  "https://vod.media.dssott.com/" + "a/".repeat(35) + "ps01/disney/11111111-2222-3333-4444-555555555555/r/" + "subtitles_".repeat(15) + "seg.m4s?x=1",
  "https://cdn.cssott.com/" + "a/".repeat(35) + "mpeg_cbcs/" + "b/".repeat(25) + "track.subtitles.1.split.2.m4s?x=1",
  "https://cdn.starz.com/" + "a/".repeat(35) + "captions/" + "b/".repeat(25) + "seg_001.ts?foo=bar",
  "https://cdn.cdn.peacocktv.com/pub/global/" + "a/".repeat(25) + "cmaf/" + "b/".repeat(25) + "video_subtitles_chunk.m4s?k=v",
  "https://us-vod.fubo.tv/" + "a/".repeat(30) + "manifests/subtitles/" + "b/".repeat(25) + "seg.ts?x=1",
  "https://epixhls.akamaized.net/movies/" + "a/".repeat(30) + "captions_1/" + "b/".repeat(25) + "fileSequence99.ts?x=1",
];

const HOT_URLS = [
  "https://www.google.com/search?q=surge+ios",
  "https://api.github.com/repos/Hawk-Song/surge",
  "https://edith.xiaohongshu.com/api/sns/v6/homefeed?cursor=123",
  "https://aggr3-normal-hl.amemv.com/aweme/v2/feed/?count=6",
  "https://gql-fed.reddit.com/",
  "https://x.com/i/api/graphql/abc/HomeTimeline",
  "https://app.bilibili.com/x/v2/feed/index?idx=1",
  "https://rr1---sn-abc.googlevideo.com/videoplayback?id=123",
  "https://pan.baidu.com/rest/2.0/xpan/file?method=list",
  "https://api.weibo.cn/2/statuses/friends_timeline?c=iphone",
];

function median(arr) {
  arr.sort((a, b) => a - b);
  return arr[arr.length >> 1];
}

function extractExtraRegexFiles() {
  const extra = [];
  const mainConf = path.join(REPO_ROOT, "Surge-AdBlock-US.conf");
  if (fs.existsSync(mainConf)) {
    const lines = fs.readFileSync(mainConf, "utf8").split(/\r?\n/);
    let section = null;
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i].trim();
      if (!s || s.startsWith("#") || s.startsWith("//") || s.startsWith(";")) continue;
      const sm = s.match(/^\[([^\]]+)\]$/);
      if (sm) {
        section = sm[1].trim();
        continue;
      }
      if (section === "Rule" && s.toUpperCase().startsWith("URL-REGEX,")) {
        const rest = s.slice(10).trim();
        const m = rest.match(/^"([^"]+)"\s*,/);
        extra.push({ rel: "Surge-AdBlock-US.conf", section, line: i + 1, pattern: m ? m[1] : rest.split(",")[0].trim() });
      }
    }
  }
  const sukkaUrlRe = path.join(REPO_ROOT, "rules/sukka/non_ip/reject-url-regex.conf");
  if (fs.existsSync(sukkaUrlRe)) {
    const lines = fs.readFileSync(sukkaUrlRe, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i].trim();
      if (!s || s.startsWith("#") || !s.toUpperCase().startsWith("URL-REGEX,")) continue;
      const pat = s.slice(10).trim();
      if (pat) extra.push({ rel: "rules/sukka/non_ip/reject-url-regex.conf", section: "Rule", line: i + 1, pattern: pat });
    }
  }
  return extra;
}

function benchRegexes() {
  const modules = discoverSgmodules();
  const perModule = [];
  let totalRegexes = 0;
  let globalWorstMs = 0;
  let globalWorstInfo = null;
  const slowRegexes = [];

  const evalCompiledList = (rel, compiled) => {
    totalRegexes += compiled.length;

    // 1. Hot-path sweep: warmup + 200 passes * 10 URLs = 2,000 URL evaluations against all regexes
    for (let u = 0; u < HOT_URLS.length; u++) {
      const url = HOT_URLS[u];
      for (let r = 0; r < compiled.length; r++) compiled[r].re.test(url);
    }
    const t0 = performance.now();
    for (let rep = 0; rep < 200; rep++) {
      for (let u = 0; u < HOT_URLS.length; u++) {
        const url = HOT_URLS[u];
        for (let r = 0; r < compiled.length; r++) {
          compiled[r].re.test(url);
        }
      }
    }
    const hotMs = performance.now() - t0;

    // 2. Adversarial backtracking probe (warmup + median of 5 runs to eliminate cold-JIT jitter)
    let modWorstMs = 0;
    let modWorstLine = null;
    const samples = new Array(5);
    for (const item of compiled) {
      for (const adv of ADVERSARIAL_URLS) {
        // Warmup regex engine on this pattern/input pair
        item.re.test(adv);
        item.re.test(adv);
        for (let k = 0; k < 5; k++) {
          const a0 = performance.now();
          item.re.test(adv);
          samples[k] = performance.now() - a0;
        }
        const dt = median(samples);
        if (dt > modWorstMs) {
          modWorstMs = dt;
          modWorstLine = item.line;
        }
        if (dt > globalWorstMs) {
          globalWorstMs = dt;
          globalWorstInfo = { module: rel, line: item.line, ms: dt, pattern: item.pattern.slice(0, 110) };
        }
        if (dt >= 0.5) {
          slowRegexes.push({ module: rel, line: item.line, ms: Number(dt.toFixed(3)), pattern: item.pattern.slice(0, 100) });
        }
      }
    }

    perModule.push({
      module: rel,
      regexCount: compiled.length,
      hot2000UrlsMs: Number(hotMs.toFixed(3)),
      worstAdvMs: Number(modWorstMs.toFixed(4)),
      worstAdvLine: modWorstLine,
    });
  };

  for (const modPath of modules) {
    const rel = path.relative(REPO_ROOT, modPath).replaceAll(path.sep, "/");
    const items = extractModuleRegexes(modPath);
    const compiled = items.map((it) => ({ ...it, re: new RegExp(it.pattern) }));
    evalCompiledList(rel, compiled);
  }

  // Also check URL-REGEX rules in Surge-AdBlock-US.conf and sukka/non_ip/reject-url-regex.conf
  const extraByFile = new Map();
  for (const item of extractExtraRegexFiles()) {
    try {
      const re = new RegExp(item.pattern);
      if (!extraByFile.has(item.rel)) extraByFile.set(item.rel, []);
      extraByFile.get(item.rel).push({ ...item, re });
    } catch {
      // Skip PCRE-only patterns (e.g. inline (?i) in upstream Sukka ruleset)
    }
  }
  for (const [rel, compiled] of extraByFile.entries()) {
    evalCompiledList(rel, compiled);
  }

  return { totalModules: modules.length, totalRegexes, globalWorstMs: Number(globalWorstMs.toFixed(4)), globalWorstInfo, slowRegexes, perModule };
}

function createRunContext({ request, response, argument = "", store = new Map(), httpApiHandler = null }) {
  const state = { out: null };
  const sandbox = {
    $request: request,
    $argument: argument,
    $persistentStore: {
      read: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      write: (v, k) => {
        store.set(String(k), String(v));
        return true;
      },
    },
    $httpClient: { get: (_, cb) => cb && cb("offline"), post: (_, cb) => cb && cb("offline") },
    ...(httpApiHandler ? { $httpAPI: (m, p, b, cb) => cb && cb(httpApiHandler(m, p, b)) } : {}),
    $notification: { post: () => {} },
    $environment: { "surge-version": "6.0.0", system: "iOS" },
    $script: { name: "bench", startTime: new Date(), type: response !== undefined ? "http-response" : "http-request" },
    $done: (v) => {
      state.out = v;
    },
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    DataView,
    BigInt,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  if (response !== undefined) sandbox.$response = response;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  return { ctx, state };
}

function measureScript(rel, iterations, makeCase) {
  const code = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
  const c0 = performance.now();
  const compiled = new vm.Script(code, { filename: rel });
  const compileMs = performance.now() - c0;

  // Warmup
  for (let i = 0; i < Math.min(8, iterations); i++) {
    const { ctx } = createRunContext(makeCase(i));
    compiled.runInContext(ctx);
  }

  const times = [];
  for (let i = 0; i < iterations; i++) {
    const { ctx } = createRunContext(makeCase(i));
    const t0 = performance.now();
    compiled.runInContext(ctx);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
  const p50Ms = times[Math.floor(times.length * 0.5)];
  const p95Ms = times[Math.floor(times.length * 0.95)];
  return {
    script: rel,
    bytes: Buffer.byteLength(code, "utf8"),
    iterations,
    compileMs: Number(compileMs.toFixed(3)),
    avgMs: Number(avgMs.toFixed(3)),
    p50Ms: Number(p50Ms.toFixed(3)),
    p95Ms: Number(p95Ms.toFixed(3)),
  };
}

// Synthetic realistic large payloads
function buildRedditPayload(n, withAds) {
  const edges = [];
  for (let i = 0; i < n; i++) {
    const isAd = withAds && i % 5 === 0;
    edges.push({
      cursor: `cursor_${i}`,
      node: {
        __typename: isAd ? (i % 10 === 0 ? "AdPost" : "DynamicAdCell") : "Post",
        id: `t3_${i}`,
        title: `Post title number ${i} with some realistic English content for testing`,
        isNsfw: i % 7 === 0,
        authorInfo: { name: `user_${i}`, icon: "https://styles.redditmedia.com/icon.png" },
        subreddit: { name: `sub_${i % 12}` },
        adPayload: isAd ? { id: `ad_${i}` } : null,
      },
    });
  }
  return JSON.stringify({
    data: {
      homeV3: {
        elements: { pageInfo: { endCursor: `cursor_${n - 1}` }, edges },
        pdpCommentsAds: withAds ? [{ id: "ad1" }] : [],
      },
    },
  });
}

function buildXPayload(n, withAds) {
  const entries = [{ entryId: "cursor-top-1", content: { __typename: "TimelineTimelineCursor", value: "TOP" } }];
  for (let i = 0; i < n; i++) {
    if (withAds && i % 6 === 0) {
      entries.push({
        entryId: `promoted-tweet-${i}`,
        content: { itemContent: { promotedMetadata: { impressionId: `imp_${i}` } } },
      });
    } else {
      entries.push({
        entryId: `tweet-${i}`,
        content: {
          itemContent: {
            tweet_results: {
              result: {
                rest_id: String(1800000000000000000n + BigInt(i)),
                legacy: {
                  full_text: `Organic tweet #${i} discussing software performance and testing benchmarks.`,
                  possibly_sensitive: i % 15 === 0,
                  extended_entities: { media: [{ id_str: `m_${i}`, media_url_https: "https://pbs.twimg.com/media/abc.jpg" }] },
                },
              },
            },
          },
        },
      });
    }
  }
  entries.push({ entryId: "cursor-bottom-999", content: { __typename: "TimelineTimelineCursor", value: "BOT" } });
  return JSON.stringify({ data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries }] } } } });
}

function buildXhsHomefeed(n) {
  const data = [];
  for (let i = 0; i < n; i++) {
    data.push({
      id: (0x66000000 + i).toString(16).padStart(8, "0") + "0000000000000001",
      model_type: i % 10 === 0 ? "live_v2" : "note",
      is_ad: i % 8 === 0,
      display_title: `小红书真实笔记标题 #${i} 分享旅行与摄影攻略`,
      has_related_goods: i % 12 === 0,
      user: { nickname: `author_${i}`, userid: `u_${i}` },
    });
  }
  return JSON.stringify({ code: 0, success: true, data });
}

function buildXhsImagefeed(n) {
  const images = [];
  for (let i = 0; i < n; i++) {
    images.push({
      width: 1080,
      height: 1440,
      url: `https://sns-img.xhscdn.com/note_${i}?imageView2/2/w/1080/format/webp`,
      url_size_large: `https://sns-img.xhscdn.com/note_${i}?imageView2/2/w/1440/format/webp`,
      trace_id: `trace_${i}`,
      fileid: `file_${i}`,
    });
  }
  return JSON.stringify({
    code: 0,
    data: [{ note_list: [{ media_save_config: { disable_save: true, disable_watermark: false }, images_list: images }] }],
  });
}

function buildDouyinJsonFeed(n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push(
      `{"aweme_id":745678901234567${String(1000 + i)},"is_ads":${i % 6 === 0},"desc":"抖音视频测试 ${i}","anchor_info":{"id":${i}},` +
        `"prevent_download":true,"video":{"has_watermark":true,"play_addr":{"url_list":["https://v.douyin.com/playwm/${i}?watermark=1&logo_name=dy"]},` +
        `"bit_rate":[{"bit_rate":2000,"play_addr":{"width":720,"height":1280,"url_list":["https://v.douyin.com/playwm/720_${i}"]}},` +
        `{"bit_rate":5000,"play_addr":{"width":1080,"height":1920,"url_list":["https://v.douyin.com/playwm/1080_${i}"]}}]}}`
    );
  }
  return `{"status_code":0,"aweme_list":[${items.join(",")}]}`;
}

function buildDouyinPbFeed(n) {
  const varint = (x) => {
    const out = [];
    let v = x;
    do {
      let b = v & 0x7f;
      v = Math.floor(v / 128);
      if (v > 0) b |= 0x80;
      out.push(b);
    } while (v > 0);
    return Buffer.from(out);
  };
  const bytesField = (f, buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    return Buffer.concat([varint(f * 8 + 2), varint(b.length), b]);
  };
  const chunks = [];
  const pad = Buffer.alloc(400, 0x61);
  for (let i = 0; i < n; i++) {
    const parts = [bytesField(1, `aweme_${i}`), bytesField(10, pad)];
    if (i % 5 === 0) parts.push(bytesField(238, "ad"));
    else if (i % 7 === 0) parts.push(bytesField(72, "launch microgame promo"));
    chunks.push(bytesField(5, Buffer.concat(parts)));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function benchScripts() {
  const results = [];

  // 1. URLCleaner (mixed batch: bypass, tracking, clean passthrough)
  const ucUrls = [
    "https://link.zhihu.com/?target=https%3A%2F%2Fwww.bilibili.com%2Fvideo%2FBV1xx%3Fp%3D1%26spm_id_from%3D333.1",
    "https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2F%3Futm_source%3Dyt",
    "https://www.bilibili.com/video/BV1xx411c7mD?p=1&spm_id_from=333.1007&vd_source=abc&share_source=copy",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42",
    "https://www.amazon.com/dp/B0ABCDEF12?th=1&psc=1&qid=1700&sr=8-1",
    "https://www.xiaohongshu.com/explore/650000000000000000000001?xsec_token=T&xsec_source=pc&xhsshare=Copy",
  ];
  results.push({
    case: "url_cleaner (mixed 6 URLs)",
    ...measureScript("scripts/url-cleaner/url_cleaner.js", 240, (i) => ({
      request: { url: ucUrls[i % ucUrls.length], method: "GET", headers: {} },
      argument: "cleanTracking=true&bypassRedirect=true&debugLog=false",
    })),
  });

  // 2. Reddit request & response
  results.push({
    case: "reddit.request (translateLang=off)",
    ...measureScript("scripts/reddit/reddit.request.js", 120, () => ({
      request: { url: "https://gql-fed.reddit.com/", method: "POST", headers: {}, body: '{"operationName":"HomeFeedSdui"}' },
      argument: "translateLang=off",
    })),
  });

  const redditAdsBody = buildRedditPayload(150, true);
  const redditCleanBody = buildRedditPayload(150, false);
  results.push({
    case: `reddit.response (150 posts w/ ads, ${Math.round(redditAdsBody.length / 1024)}KB)`,
    ...measureScript("scripts/reddit/reddit.response.js", 50, () => ({
      request: { url: "https://gql-fed.reddit.com/", method: "POST", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: redditAdsBody },
      argument: "unblockNsfw=true&hideGames=true&hideRecommendations=false",
    })),
  });
  results.push({
    case: `reddit.response (150 posts clean, ${Math.round(redditCleanBody.length / 1024)}KB)`,
    ...measureScript("scripts/reddit/reddit.response.js", 50, () => ({
      request: { url: "https://gql-fed.reddit.com/", method: "POST", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: redditCleanBody },
      argument: "unblockNsfw=false&hideGames=true&hideRecommendations=false",
    })),
  });

  // 3. X.js
  const xAdsBody = buildXPayload(120, true);
  const xCleanBody = buildXPayload(120, false);
  results.push({
    case: `x.js (120 tweets w/ ads, ${Math.round(xAdsBody.length / 1024)}KB)`,
    ...measureScript("scripts/x/x.js", 50, () => ({
      request: { url: "https://x.com/i/api/graphql/abc/HomeTimeline", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: xAdsBody },
      argument: "removeUpsell=true&removeRecommendations=false&removeAdCarousels=true&unlockSensitiveMedia=true",
    })),
  });
  results.push({
    case: `x.js (120 tweets clean, ${Math.round(xCleanBody.length / 1024)}KB)`,
    ...measureScript("scripts/x/x.js", 50, () => ({
      request: { url: "https://x.com/i/api/graphql/abc/HomeTimeline", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: xCleanBody },
      argument: "removeUpsell=true&removeRecommendations=false&removeAdCarousels=true&unlockSensitiveMedia=false",
    })),
  });

  // 4. Xiaohongshu
  const xhsFeed = buildXhsHomefeed(100);
  const xhsImg = buildXhsImagefeed(30);
  results.push({
    case: `xiaohongshu (100-item homefeed, ${Math.round(xhsFeed.length / 1024)}KB)`,
    ...measureScript("scripts/xiaohongshu/xiaohongshu.js", 60, () => ({
      request: { url: "https://edith.xiaohongshu.com/api/sns/v6/homefeed", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: xhsFeed },
      argument: "removeWatermark=true&imageQuality=2k&showFeedTime=true",
    })),
  });
  results.push({
    case: `xiaohongshu (30-img imagefeed 2k, ${Math.round(xhsImg.length / 1024)}KB)`,
    ...measureScript("scripts/xiaohongshu/xiaohongshu.js", 60, () => ({
      request: { url: "https://edith.xiaohongshu.com/api/sns/v1/note/imagefeed", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: xhsImg },
      argument: "removeWatermark=true&imageQuality=2k",
    })),
  });

  // 5. Douyin (Protobuf binary + BigInt JSON)
  const dyPb = buildDouyinPbFeed(50);
  const dyJson = buildDouyinJsonFeed(30);
  results.push({
    case: `douyin (50-item Protobuf feed, ${Math.round(dyPb.length / 1024)}KB)`,
    ...measureScript("scripts/douyin/douyin.js", 60, () => ({
      request: { url: "https://aggr3-normal-hl.amemv.com/aweme/v2/feed/", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: dyPb },
      argument: "blockGame=true&blockSameShot=true&blockLive=false",
    })),
  });
  results.push({
    case: `douyin (30-item BigInt JSON feed, ${Math.round(dyJson.length / 1024)}KB)`,
    ...measureScript("scripts/douyin/douyin.js", 40, () => ({
      request: { url: "https://aweme.snssdk.com/aweme/v1/follow/feed/", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: dyJson },
      argument: "stripAnchors=true&removeWatermark=true",
    })),
  });

  // 6. BiliBili lightweight JSON vs full bundle & WebMobile
  const biliFeed = JSON.stringify({
    code: 0,
    data: {
      items: Array.from({ length: 40 }, (_, i) => ({
        card_type: i % 5 === 0 ? "cm_v2" : "small_cover_v2",
        card_goto: i % 5 === 0 ? "ad_av" : "av",
        title: `B站视频 ${i}`,
      })),
    },
  });
  results.push({
    case: "bilibili/adblock.json.response.js (40 feed items)",
    ...measureScript("scripts/bilibili/adblock.json.response.js", 60, () => ({
      request: { url: "https://app.bilibili.com/x/v2/feed/index?idx=1", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: biliFeed },
      argument: 'Storage="Argument"&LogLevel="OFF"',
    })),
  });

  const biliHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1280"></head><body>${"<div>item</div>".repeat(300)}</body></html>`;
  results.push({
    case: "bilibili/web_mobile.js (HTML inject)",
    ...measureScript("scripts/bilibili/web_mobile.js", 80, () => ({
      request: { url: "https://www.bilibili.com/en", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: biliHtml },
      argument: "hideBanner=true&feedColumns=2&sameTabInPwa=true&hideAdsAndClutter=true",
    })),
  });

  // BiliBili lightweight split scripts vs full gRPC bundle (__LMT lazy MessageType deferral)
  results.push({
    case: "bilibili/adblock.http.request.js (xlive qn rewrite)",
    ...measureScript("scripts/bilibili/adblock.http.request.js", 120, () => ({
      request: {
        url: "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=1&qn=10000",
        method: "GET",
        headers: {},
      },
      argument: 'Xlive.HighestQuality="true"&Storage="Argument"',
    })),
  });
  const grpcEmptyFrame = new Uint8Array([0, 0, 0, 0, 0]);
  results.push({
    case: "bilibili/adblock.cdn.response.js (Popular/History wire skip)",
    ...measureScript("scripts/bilibili/adblock.cdn.response.js", 120, () => ({
      request: { url: "https://grpc.biliapi.net/bilibili.app.show.v1.Popular/Index", method: "POST", headers: { "content-type": "application/grpc" } },
      response: { status: 200, headers: { "content-type": "application/grpc" }, body: grpcEmptyFrame },
      argument: 'CDN.Optimize="true"&CDN.Host="3"&Storage="Argument"',
    })),
  });
  results.push({
    case: "bilibili/adblock.response.js (gRPC View, __LMT lazy eval)",
    ...measureScript("scripts/bilibili/adblock.response.js", 30, () => ({
      request: { url: "https://grpc.biliapi.net/bilibili.app.view.v1.View/View", method: "POST", headers: { "content-type": "application/grpc" } },
      response: { status: 200, headers: { "content-type": "application/grpc" }, body: grpcEmptyFrame },
      argument: 'View.AD="true"&Storage="Argument"&LogLevel="WARN"',
    })),
  });

  // 7. Apple News fast-skip (non-ANF image/JSON) & YouTube UMP lazy-AES passthrough
  results.push({
    case: "apple-news/AppleNewsBilingual.v4.js (non-ANF image skip)",
    ...measureScript("scripts/apple-news/AppleNewsBilingual.v4.js", 60, () => ({
      request: { url: "https://c.apple.news/AgEtest123", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) },
    })),
  });
  results.push({
    case: "youtube/ump.js (lazy-AES empty skip)",
    ...measureScript("scripts/youtube/ump.js", 40, () => ({
      request: { url: "https://rr1---sn-test.googlevideo.com/initplayback?cpn=abc&rn=1", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: new Uint8Array(0) },
    })),
  });

  // 8. Synced / third-party & debug benchmarks
  results.push({
    case: "youtube/request.js (ad_break)",
    ...measureScript("scripts/youtube/request.js", 60, () => ({
      request: { url: "https://youtubei.googleapis.com/youtubei/v1/player/ad_break", method: "POST", headers: {} },
    })),
  });

  const wbBody = JSON.stringify({
    statuses: Array.from({ length: 60 }, (_, i) => ({ id: i, text: `weibo ${i}`, mblogtype: i % 5 === 0 ? 1 : 0 })),
  });
  results.push({
    case: "weibo/weibo_main.js (60 statuses)",
    ...measureScript("scripts/weibo/weibo_main.js", 40, () => ({
      request: { url: "https://api.weibo.cn/2/statuses/unread_friends_timeline?c=iphone", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: wbBody },
    })),
  });

  const zhBody = JSON.stringify({
    ad_info: { id: 1 },
    data: Array.from({ length: 60 }, (_, i) => (i % 5 === 0 ? { type: "feed_advert" } : { type: "feed", target: { id: i } })),
  });
  results.push({
    case: "zhihu/Zhihu.js (60 topstory items)",
    ...measureScript("scripts/zhihu/Zhihu.js", 40, () => ({
      request: { url: "https://api.zhihu.com/topstory/recommend?limit=60", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: zhBody },
    })),
  });

  const s1688Body = JSON.stringify({ ret: ["SUCCESS"], data: { splash: [{ id: 1 }] } });
  results.push({
    case: "1688/1688.js (startup)",
    ...measureScript("scripts/1688/1688.js", 40, () => ({
      request: { url: "https://acs.m.taobao.com/gw/mtop.alibaba.cbu.app.homepage.startup/1.0/", method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: s1688Body },
    })),
  });

  results.push({
    case: `debug/ad_locator.js (clean ${Math.round(redditCleanBody.length / 1024)}KB skip)`,
    ...measureScript("scripts/debug/ad_locator.js", 60, () => ({
      request: { url: "https://debug.example.invalid/v1/feed", method: "GET", headers: {} },
      response: { status: 200, headers: { "content-type": "application/json" }, body: redditCleanBody },
      argument: "keywords=广告,推广,赞助&maxHits=10&logUnmatched=false",
    })),
  });

  const recent200 = {
    requests: Array.from({ length: 200 }, (_, i) => {
      if (i % 10 === 0) return { URL: "apilocate.amap.com:443", policyName: "DIRECT" };
      if (i % 7 === 0) return { URL: "https://fp.fengkongcloud.com/v3/profile", policyName: "DIRECT" };
      if (i % 3 === 0) return { URL: "https://ulogs.umeng.com/unify_logs", policyName: "REJECT-DROP", rejected: true };
      return { URL: `https://api.example${i % 8}.com/v1/feed?page=${i}`, policyName: "DIRECT" };
    }),
  };
  results.push({
    case: "privacy/privacy_dashboard.js (200 recent reqs)",
    ...measureScript("scripts/privacy/privacy_dashboard.js", 60, () => ({
      argument: "max_items=4&ignore_domains=",
      httpApiHandler: () => recent200,
    })),
  });

  return results;
}

function benchJq() {
  const cases = [
    {
      name: "BaiduNetdisk cardinfos (200 cards)",
      module: "modules/app/BaiduNetdisk.sgmodule",
      idx: 1,
      payload: JSON.stringify({
        errno: 0,
        data: { cards: Array.from({ length: 200 }, (_, i) => ({ id: i, source: i % 3 === 0 ? "ad" : "product" })) },
      }),
    },
    {
      name: "BiliBili.ADBlock season",
      module: "modules/app/BiliBili.ADBlock.sgmodule",
      idx: 0,
      payload: JSON.stringify({ code: 0, data: { title: "Season", payment: { vip: 1 }, episodes: Array.from({ length: 50 }, (_, i) => ({ id: i })) } }),
    },
    {
      name: "Weibo cardlist (200 items)",
      module: "modules/app/Weibo.sgmodule",
      idx: 0,
      payload: JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, category: i % 4 === 0 ? "group" : "feed" })) }),
    },
  ];

  const results = [];
  for (const c of cases) {
    const text = fs.readFileSync(path.join(REPO_ROOT, c.module), "utf8");
    const exprs = [];
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (s.startsWith("http-response-jq ")) {
        const m = s.slice("http-response-jq ".length).trim().match(/^\S+\s+(.+)$/);
        if (m) exprs.push(m[1].trim().replace(/^['"]|['"]$/g, ""));
      }
    }
    const expr = exprs[c.idx];
    const t0 = performance.now();
    const reps = 10;
    for (let i = 0; i < reps; i++) {
      execFileSync("jq", ["-c", expr], { input: c.payload, encoding: "utf8" });
    }
    const avgMs = (performance.now() - t0) / reps;
    results.push({ name: c.name, module: c.module, avgMs: Number(avgMs.toFixed(3)) });
  }
  return results;
}

function main() {
  const args = process.argv.slice(2);
  let jsonOut = null;
  let checkMode = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json" && args[i + 1]) jsonOut = args[++i];
    else if (args[i] === "--check") checkMode = true;
  }

  const regex = benchRegexes();
  const scripts = benchScripts();
  const jq = benchJq();
  const report = { timestamp: new Date().toISOString(), regex, scripts, jq };

  console.log(`=== 1. Regex Evaluation & ReDoS Audit (All ${regex.totalModules} Modules + Config/Ruleset URL-REGEX) ===`);
  console.log(`Modules: ${regex.totalModules} | Total regexes: ${regex.totalRegexes} | Global worst adversarial match (median/5): ${regex.globalWorstMs} ms`);
  if (regex.globalWorstInfo) {
    console.log(`  Worst: ${regex.globalWorstInfo.module}:L${regex.globalWorstInfo.line} (${regex.globalWorstInfo.ms.toFixed(4)} ms) :: ${regex.globalWorstInfo.pattern}`);
  }
  console.log(`  Slow regex hits (>= 0.5 ms): ${regex.slowRegexes.length}`);
  for (const s of regex.slowRegexes.slice(0, 15)) {
    console.log(`    - ${s.module}:L${s.line}: ${s.ms} ms :: ${s.pattern}`);
  }
  console.log("\n  Top 6 files by 2,000-URL hot sweep time:");
  for (const m of [...regex.perModule].sort((a, b) => b.hot2000UrlsMs - a.hot2000UrlsMs).slice(0, 6)) {
    console.log(`    - ${m.module} (${m.regexCount} regexes): hot=${m.hot2000UrlsMs} ms, worstAdv=${m.worstAdvMs} ms`);
  }

  console.log("\n=== 2. Script Execution Benchmarks ===");
  for (const s of scripts) {
    console.log(`  - ${s.case}: avg=${s.avgMs} ms | p50=${s.p50Ms} ms | p95=${s.p95Ms} ms | compile=${s.compileMs} ms`);
  }

  console.log("\n=== 3. JQ Body Rewrite Benchmarks (process + jq eval) ===");
  for (const j of jq) {
    console.log(`  - ${j.name}: avg=${j.avgMs} ms`);
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`\nSaved benchmark report to ${jsonOut}`);
  }

  if (checkMode) {
    const budgetFailures = [];
    if (regex.globalWorstMs > 2.0) {
      budgetFailures.push(`Global worst adversarial regex latency ${regex.globalWorstMs}ms exceeds 2.0ms budget`);
    }
    for (const s of scripts) {
      const budget = s.case.includes("url_cleaner") || s.case.includes("reddit.request") ? 3.0 : 25.0;
      if (s.p95Ms > budget) {
        budgetFailures.push(`Script ${s.case} p95=${s.p95Ms}ms exceeds ${budget}ms budget`);
      }
    }
    if (budgetFailures.length > 0) {
      console.error("\nPerformance budget check FAILED:");
      for (const f of budgetFailures) console.error("  -", f);
      process.exit(1);
    }
    console.log("\nPerformance budget check: PASS");
  }
}

main();
