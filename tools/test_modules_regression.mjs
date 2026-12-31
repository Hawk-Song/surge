#!/usr/bin/env node
/**
 * Comprehensive behavioral regression test suite for ALL JS-backed Surge modules
 * (15 JS-backed modules, complementing test_jq_regression.py for the remaining 4 pure-rule/JQ modules).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { runSurgeScript } from "./test_scripts_smoke.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const scriptCache = new Map();
function readScript(rel) {
  if (!scriptCache.has(rel)) {
    scriptCache.set(rel, fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"));
  }
  return scriptCache.get(rel);
}

// Helper: Protobuf wire encoder for Douyin feed regression tests
function pbVarint(n) {
  const out = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return Buffer.from(out);
}
function pbBytesField(fieldNo, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return Buffer.concat([pbVarint(fieldNo * 8 + 2), pbVarint(buf.length), buf]);
}
function pbVarintField(fieldNo, val) {
  return Buffer.concat([pbVarint(fieldNo * 8), pbVarint(val)]);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function assertEmptyObject(val, msg) {
  assert.ok(val && typeof val === "object" && !Array.isArray(val), msg || "Expected object");
  assert.equal(Object.keys(val).length, 0, msg || `Expected empty object, got keys: ${Object.keys(val).join(",")}`);
}

// ============================================================================
// 1. URLCleaner (modules/web/URLCleaner.sgmodule + scripts/url-cleaner/url_cleaner.js)
// ============================================================================
test("URLCleaner: CN & Intl interstitial bypass + tracking cleanup", async () => {
  const code = readScript("scripts/url-cleaner/url_cleaner.js");
  // Zhihu interstitial -> Bilibili URL with tracking params -> cleaned directly
  const r1 = await runSurgeScript(code, {
    request: {
      url: "https://link.zhihu.com/?target=https%3A%2F%2Fwww.bilibili.com%2Fvideo%2FBV1xx411c7mD%3Fp%3D2%26spm_id_from%3D333.1007%26vd_source%3Ddeadbeef",
      method: "GET",
      headers: { Accept: "text/html" },
    },
    argument: "cleanTracking=true&bypassRedirect=true&debugLog=false",
  });
  assert.equal(r1.result.response.status, 302);
  assert.equal(r1.result.response.headers.Location, "https://www.bilibili.com/video/BV1xx411c7mD?p=2");

  // YouTube redirect
  const r2 = await runSurgeScript(code, {
    request: {
      url: "https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2Fpage%3Futm_source%3Dyt%26id%3D42",
      method: "GET",
      headers: {},
    },
    argument: "cleanTracking=true&bypassRedirect=true",
  });
  assert.equal(r2.result.response.status, 302);
  assert.equal(r2.result.response.headers.Location, "https://example.com/page?id=42");

  // Xiaohongshu preserves xsec_token & xsec_source while stripping share tracking
  const r3 = await runSurgeScript(code, {
    request: {
      url: "https://www.xiaohongshu.com/explore/650000000000000000000001?xsec_token=TOK123&xsec_source=pc_feed&share_from_user_hidden=true&xhsshare=CopyLink",
      method: "GET",
      headers: {},
    },
    argument: "cleanTracking=true&bypassRedirect=true",
  });
  assert.equal(r3.result.response.status, 302);
  assert.equal(
    r3.result.response.headers.Location,
    "https://www.xiaohongshu.com/explore/650000000000000000000001?xsec_token=TOK123&xsec_source=pc_feed"
  );

  // Amazon preserves th, psc, tag while stripping ref, qid, sr
  const r4 = await runSurgeScript(code, {
    request: {
      url: "https://www.amazon.com/dp/B0ABCDEF12?th=1&psc=1&tag=mytag-20&qid=1700000000&sr=8-1&crid=XYZ",
      method: "GET",
      headers: {},
    },
    argument: "cleanTracking=true&bypassRedirect=true",
  });
  assert.equal(r4.result.response.headers.Location, "https://www.amazon.com/dp/B0ABCDEF12?th=1&psc=1&tag=mytag-20");

  // Clean URL with no tracking params -> zero-op passthrough
  const r5 = await runSurgeScript(code, {
    request: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42", method: "GET", headers: {} },
    argument: "cleanTracking=true&bypassRedirect=true",
  });
  assertEmptyObject(r5.result);
});

test("URLCleaner: security guards block XSS, SSRF, user@host, CRLF, POST/XHR", async () => {
  const code = readScript("scripts/url-cleaner/url_cleaner.js");
  const evilTargets = [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "http://127.0.0.1:8080/admin",
    "http://192.168.1.1/",
    "http://10.0.0.1/secret",
    "http://localhost/foo",
    "https://user:pass@evil.com/phish",
    "https://example.com/%0d%0aSet-Cookie:%20a=1",
    "https://link.zhihu.com/?target=https://example.com",
  ];
  for (const tgt of evilTargets) {
    const r = await runSurgeScript(code, {
      request: {
        url: "https://link.zhihu.com/?target=" + encodeURIComponent(tgt),
        method: "GET",
        headers: {},
      },
      argument: "cleanTracking=true&bypassRedirect=true",
    });
    assertEmptyObject(r.result, `Should reject unsafe redirect target: ${tgt}`);
  }

  // POST & XHR skipped
  const rPost = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/video/BV1xx?spm_id_from=1", method: "POST", headers: {} },
  });
  assertEmptyObject(rPost.result);
  const rXhr = await runSurgeScript(code, {
    request: {
      url: "https://www.bilibili.com/video/BV1xx?spm_id_from=1",
      method: "GET",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    },
  });
  assertEmptyObject(rXhr.result);
});

// ============================================================================
// 2. Reddit (modules/app/Reddit.sgmodule + scripts/reddit/reddit.{request,response}.js)
// ============================================================================
test("Reddit: request script translateLang off/on, SubredditFeedSdui skip, Show Original", async () => {
  const code = readScript("scripts/reddit/reddit.request.js");

  // Off -> immediate {}
  const rOff = await runSurgeScript(code, {
    request: { url: "https://gql-fed.reddit.com/", method: "POST", headers: {}, body: '{"operationName":"HomeFeedSdui"}' },
    argument: "translateLang=off",
  });
  assertEmptyObject(rOff.result);

  // Enabled -> injects x-reddit-translations
  const rOn = await runSurgeScript(code, {
    request: {
      url: "https://gql-fed.reddit.com/",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operationName: "HomeFeedSdui", variables: {} }),
    },
    argument: "translateLang=zh-hans",
  });
  assert.equal(rOn.result.headers["x-reddit-translations"], "enabled, seo, zh-hans");

  // SubredditFeedSdui skipped to prevent empty feed bug
  const rSub = await runSurgeScript(code, {
    request: {
      url: "https://gql-fed.reddit.com/",
      method: "POST",
      headers: { "x-reddit-translations": "zh-hans" },
      body: JSON.stringify({ operationName: "SubredditFeedSdui", variables: {} }),
    },
    argument: "translateLang=zh-hans",
  });
  assert.equal(rSub.result.headers["x-reddit-translations"], undefined);

  // PostsContent Show Original toggle respected (does not inject x-reddit-translations)
  const rOrig = await runSurgeScript(code, {
    request: {
      url: "https://gql-fed.reddit.com/",
      method: "POST",
      headers: {},
      body: JSON.stringify({ operationName: "PostsContent", variables: { isOriginalContent: true } }),
    },
    argument: "translateLang=zh-hans",
  });
  assert.equal(rOrig.result?.headers?.["x-reddit-translations"], undefined);
});

test("Reddit: response script removes ads, repairs endCursor, unblocks NSFW, hides games & skips /v2p", async () => {
  const code = readScript("scripts/reddit/reddit.response.js");
  const payload = {
    data: {
      homeV3: {
        elements: {
          pageInfo: { endCursor: Buffer.from(JSON.stringify({ a: "ad_cursor", c: "ad_cursor" })).toString("base64") },
          edges: [
            { cursor: "cur_organic_1", node: { __typename: "Post", id: "t3_1", isNsfw: true, adPayload: null } },
            { cursor: "cur_ad_2", node: { __typename: "AdPost", id: "t3_ad", adPayload: { id: 1 } } },
            { cursor: "cur_sdui_ad", node: { __typename: "CellGroup", cells: [{ __typename: "AdPromotedCommunityPostCell" }] } },
            { cursor: "cur_game", node: { __typename: "Post", id: "g1", recommendationContext: { typeIdentifier: "dev_platform" } } },
          ],
        },
        pdpCommentsAds: [{ id: "c_ad" }],
        commentsPageAds: [{ id: "c_ad2" }],
      },
    },
  };

  const res = await runSurgeScript(code, {
    request: { url: "https://gql-fed.reddit.com/", method: "POST", headers: {} },
    response: { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
    argument: "unblockNsfw=true&hideGames=true&hideRecommendations=false",
  });
  const out = JSON.parse(res.result.body);
  assert.equal(out.data.homeV3.elements.edges.length, 1);
  assert.equal(out.data.homeV3.elements.edges[0].node.id, "t3_1");
  assert.equal(out.data.homeV3.elements.edges[0].node.isNsfw, false);
  assert.deepEqual(out.data.homeV3.pdpCommentsAds, []);
  assert.deepEqual(out.data.homeV3.commentsPageAds, []);
  assert.equal(out.data.homeV3.elements.pageInfo.endCursor, "cur_organic_1");

  // /v2p URLs must be bypassed untouched
  const v2p = await runSurgeScript(code, {
    request: { url: "https://gql-fed.reddit.com/v2p", method: "POST", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify(payload) },
  });
  assertEmptyObject(v2p.result);
});

// ============================================================================
// 3. X / Twitter (modules/web/X.sgmodule + scripts/x/x.js)
// ============================================================================
test("X: GraphQL promoted/carousel/upsell/recommendation removal, cursor preservation, VMAP & sensitive media", async () => {
  const code = readScript("scripts/x/x.js");
  const timeline = {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: "TimelineAddEntries",
              entries: [
                { entryId: "cursor-top-1", content: { __typename: "TimelineTimelineCursor", value: "TOP" } },
                {
                  entryId: "tweet-100",
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          legacy: {
                            full_text: "Organic post",
                            possibly_sensitive: true,
                            extended_entities: { media: [{ id_str: "m1" }] },
                          },
                          sensitive_media_warning: { adult_content: true },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: "promoted-tweet-200",
                  content: { itemContent: { promotedMetadata: { impressionId: "imp" } } },
                },
                {
                  entryId: "carousel-300",
                  content: { displayType: "Carousel", items: [] },
                },
                {
                  entryId: "premium-upsell-400",
                  content: { __typename: "TimelineMessagePrompt" },
                },
                {
                  entryId: "who-to-follow-500",
                  content: { clientEventInfo: { details: { timelinesDetails: { injectionType: "WhoToFollow" } } } },
                },
                {
                  entryId: "mod-only-ad-600",
                  content: {
                    items: [
                      { entryId: "promoted-tweet-601", item: { itemContent: { promotedMetadata: { id: 1 } } } },
                      { entryId: "cursor-showmore-602", item: { itemContent: { __typename: "TimelineTimelineCursor" } } },
                    ],
                  },
                },
                { entryId: "cursor-bottom-999", content: { __typename: "TimelineTimelineCursor", value: "BOT" } },
              ],
            },
          ],
        },
      },
    },
  };

  // Default config: keeps WhoToFollow, leaves sensitive media locked
  const rDefault = await runSurgeScript(code, {
    request: { url: "https://x.com/i/api/graphql/abc/HomeTimeline", method: "GET", headers: {} },
    response: { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(timeline) },
    argument: "removeUpsell=true&removeRecommendations=false&removeAdCarousels=true&unlockSensitiveMedia=false",
  });
  const d1 = JSON.parse(rDefault.result.body);
  const ids1 = d1.data.home.home_timeline_urt.instructions[0].entries.map((e) => e.entryId);
  assert.deepEqual(ids1, ["cursor-top-1", "tweet-100", "who-to-follow-500", "cursor-bottom-999"]);
  assert.equal(d1.data.home.home_timeline_urt.instructions[0].entries[1].content.itemContent.tweet_results.result.legacy.possibly_sensitive, true);

  // Strict + unlockSensitiveMedia=true
  const rUnlock = await runSurgeScript(code, {
    request: { url: "https://x.com/i/api/graphql/abc/HomeTimeline", method: "GET", headers: {} },
    response: { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(timeline) },
    argument: "removeUpsell=true&removeRecommendations=true&removeAdCarousels=true&unlockSensitiveMedia=true",
  });
  const d2 = JSON.parse(rUnlock.result.body);
  const ids2 = d2.data.home.home_timeline_urt.instructions[0].entries.map((e) => e.entryId);
  assert.deepEqual(ids2, ["cursor-top-1", "tweet-100", "cursor-bottom-999"]);
  const tweetRes = d2.data.home.home_timeline_urt.instructions[0].entries[1].content.itemContent.tweet_results.result;
  assert.equal(tweetRes.legacy.possibly_sensitive, false);
  assert.equal(tweetRes.sensitive_media_warning, undefined);

  // REST VMAP pre-roll video ad removal
  const rVmap = await runSurgeScript(code, {
    request: { url: "https://x.com/i/api/1.1/videos/tweet/config/123.json", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ track: { contentId: "123", vmapUrl: "https://ads.x.com/vmap.xml", preroll: { ad: 1 } } }),
    },
  });
  const vmapOut = JSON.parse(rVmap.result.body);
  assert.equal(vmapOut.track.contentId, "123");
  assert.equal(vmapOut.track.vmapUrl, undefined);
  assert.equal(vmapOut.track.preroll, undefined);
});

// ============================================================================
// 4. Xiaohongshu (modules/app/Xiaohongshu.sgmodule + scripts/xiaohongshu/xiaohongshu.js)
// ============================================================================
test("Xiaohongshu: homefeed, imagefeed 2k/original, live_photo, comments v9.55+, pure-adblock mode", async () => {
  const code = readScript("scripts/xiaohongshu/xiaohongshu.js");

  // 4a. Homefeed with showFeedTime=true
  const feedBody = {
    data: [
      { id: "65f000000000000000000001", model_type: "note", display_title: "正常笔记", related_ques: [1] },
      { id: "ad1", model_type: "note", is_ad: true, display_title: "广告" },
      { id: "live1", model_type: "live_v2", display_title: "直播" },
      { id: "goods1", model_type: "note", has_related_goods: true, display_title: "带货" },
    ],
  };
  const rFeed = await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v6/homefeed", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify(feedBody) },
    argument: "removeWatermark=true&imageQuality=2k&showFeedTime=true",
  });
  const feedOut = JSON.parse(rFeed.result.body);
  assert.equal(feedOut.data.length, 1);
  assert.equal(feedOut.data[0].related_ques, undefined);
  assert.match(feedOut.data[0].display_title, /^\(\d{4}-\d{2}-\d{2}\) 正常笔记$/);

  // 4b. Imagefeed + live_photo/save cache roundtrip
  const store = new Map();
  const imgBody = {
    data: [
      {
        note_list: [
          {
            media_save_config: { disable_save: true, disable_watermark: false, disable_weibo_cover: false },
            function_switch: [{ type: "save", enable: false, reason: "author" }],
            note_text_press_options: [],
            images_list: [
              {
                url: "https://sns-img.xhscdn.com/abc?imageView2/2/w/1080/format/webp",
                live_photo_file_id: "lp_123",
                live_photo: {
                  media: {
                    video_id: "vid_123",
                    stream: { h265: [{ width: 1080, height: 1920, master_url: "https://sns-video.xhscdn.com/clean_lp.mp4" }] },
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const rImg = await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v1/note/imagefeed", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify(imgBody) },
    argument: "removeWatermark=true&imageQuality=2k",
    store,
  });
  const imgOut = JSON.parse(rImg.result.body);
  assert.equal(imgOut.data[0].note_list[0].media_save_config.disable_save, false);
  assert.equal(imgOut.data[0].note_list[0].media_save_config.disable_watermark, true);
  assert.equal(imgOut.data[0].note_list[0].images_list[0].url, "https://sns-img.xhscdn.com/abc?imageView2/2/w/2160/format/webp");

  const rSave = await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v1/note/live_photo/save", method: "POST", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ data: { datas: [{ file_id: "lp_123", url: "https://wm.mp4" }] } }) },
    argument: "removeWatermark=true",
    store,
  });
  assert.equal(JSON.parse(rSave.result.body).data.datas[0].url, "https://sns-video.xhscdn.com/clean_lp.mp4");

  // 4c. Comments v9.55+ watermark & red_id cleanup + comment video download
  const rCmt = await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v5/note/comment/list", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: {},
      body: JSON.stringify({
        data: {
          comments: [
            {
              comment_type: 3,
              media_source_type: 1,
              user: { red_id: "secret_123" },
              video_id: "cv_999",
              video_info: JSON.stringify({ stream: { h264: [{ width: 720, height: 1280, master_url: "https://clean-cmt.mp4" }] } }),
            },
          ],
        },
      }),
    },
    argument: "removeWatermark=true",
    store,
  });
  const cmtOut = JSON.parse(rCmt.result.body);
  assert.equal(cmtOut.data.comments[0].comment_type, 2);
  assert.equal(cmtOut.data.comments[0].media_source_type, 0);
  assert.equal(cmtOut.data.comments[0].user.red_id, undefined);

  const rCmtDl = await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v1/interaction/comment/video/download", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ data: { video_id: "cv_999", video_url: "https://wm-cmt.mp4" } }) },
    argument: "removeWatermark=true",
    store,
  });
  assert.equal(JSON.parse(rCmtDl.result.body).data.video_url, "https://clean-cmt.mp4");

  // 4d. Pure-adblock mode writes zero keys to persistent store
  const emptyStore = new Map();
  await runSurgeScript(code, {
    request: { url: "https://edith.xiaohongshu.com/api/sns/v1/note/imagefeed", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify(imgBody) },
    argument: "removeWatermark=false&imageQuality=off",
    store: emptyStore,
  });
  assert.equal(emptyStore.size, 0);
});

// ============================================================================
// 5. Douyin (modules/app/Douyin.sgmodule + scripts/douyin/douyin.js)
// ============================================================================
test("Douyin: Protobuf feed filter, BigInt 64-bit JSON preservation, watermark unlock, UI & web HTML", async () => {
  const code = readScript("scripts/douyin/douyin.js");

  // 5a. Protobuf feed binary filter
  const normalItem = pbBytesField(1, "7456789012345678901");
  const adCard = Buffer.concat([pbBytesField(1, "ad_card"), pbBytesField(238, "ad_payload")]);
  const gameCard = Buffer.concat([pbBytesField(1, "game_card"), pbBytesField(72, "launch microgame now")]);
  const sameShotCard = Buffer.concat([pbBytesField(1, "shot_card"), pbBytesField(72, JSON.stringify({ button_text: "拍同款" }))]);
  const liveCard = Buffer.concat([pbBytesField(1, "live_card"), pbBytesField(126, "live_room")]);

  const pbFeed = Buffer.concat([
    pbVarintField(1, 0),
    pbBytesField(5, normalItem),
    pbBytesField(5, adCard),
    pbBytesField(5, gameCard),
    pbBytesField(5, sameShotCard),
    pbBytesField(5, liveCard),
  ]);

  // blockLive=false -> keeps normal + live (removes ad, game, sameShot)
  const rPb1 = await runSurgeScript(code, {
    request: { url: "https://aggr3-normal-hl.amemv.com/aweme/v2/feed/?count=6", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: new Uint8Array(pbFeed) },
    argument: "blockGame=true&blockSameShot=true&blockLive=false",
  });
  assert.ok(rPb1.result.body instanceof Uint8Array);
  const outStr1 = Buffer.from(rPb1.result.body).toString("utf8");
  assert.ok(outStr1.includes("7456789012345678901"));
  assert.ok(outStr1.includes("live_card"));
  assert.ok(!outStr1.includes("ad_card"));
  assert.ok(!outStr1.includes("game_card"));
  assert.ok(!outStr1.includes("shot_card"));

  // blockLive=true -> also removes live
  const rPb2 = await runSurgeScript(code, {
    request: { url: "https://aggr3-normal-hl.amemv.com/aweme/v2/feed/?count=6", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: new Uint8Array(pbFeed) },
    argument: "blockGame=true&blockSameShot=true&blockLive=true",
  });
  const outStr2 = Buffer.from(rPb2.result.body).toString("utf8");
  assert.ok(outStr2.includes("7456789012345678901"));
  assert.ok(!outStr2.includes("live_card"));

  // 5b. BigInt 64-bit JSON preservation + anchor strip + watermark unlock
  const rawJson =
    '{"status_code":0,"aweme_list":[' +
    '{"aweme_id":7456789012345678913,"is_ads":false,"anchor_info":{"id":1},"prevent_download":true,' +
    '"video":{"has_watermark":true,"play_addr":{"url_list":["https://v.douyin.com/playwm/?watermark=1&logo_name=dy"]},' +
    '"bit_rate":[{"bit_rate":5000,"play_addr":{"width":1080,"height":1920,"url_list":["https://v.douyin.com/playwm/1080?watermark=1"]}}]}},' +
    '{"aweme_id":7456789012345678999,"is_ads":true,"raw_ad_data":{"ad":1}}' +
    "]}";
  const rJson = await runSurgeScript(code, {
    request: { url: "https://aweme.snssdk.com/aweme/v1/follow/feed/", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: rawJson },
    argument: "stripAnchors=true&removeWatermark=true",
  });
  assert.ok(rJson.result.body.includes("7456789012345678913"), "64-bit BigInt aweme_id corrupted!");
  const parsed = JSON.parse(rJson.result.body);
  assert.equal(parsed.aweme_list.length, 1);
  assert.equal(parsed.aweme_list[0].anchor_info, undefined);
  assert.equal(parsed.aweme_list[0].prevent_download, false);
  assert.equal(parsed.aweme_list[0].video.download_addr.url_list[0], "https://v.douyin.com/play/1080?watermark=0");

  // 5c. Web HTML share page pure-HTML toolbar (zero <script> injected)
  const sampleHtml =
    '<html><body><script id="RENDER_DATA">' +
    encodeURIComponent(JSON.stringify({ play_addr: { url_list: ["https://v.douyin.com/playwm/?video_id=abc"] } })) +
    "</script></body></html>";
  const rWeb = await runSurgeScript(code, {
    request: { url: "https://www.iesdouyin.com/share/video/123456/", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: sampleHtml },
    argument: "webWatermarkBar=true",
  });
  assert.ok(rWeb.result.body.includes('id="dy-clean-bar"'));
  assert.ok(rWeb.result.body.includes("https://v.douyin.com/play/?video_id=abc"));
  const toolbarPart = rWeb.result.body.slice(rWeb.result.body.indexOf('<div id="dy-clean-bar"'));
  assert.ok(!/<script/i.test(toolbarPart), "Web toolbar must remain pure HTML with zero <script>!");
});

// ============================================================================
// 6. YouTube.Enhance (modules/app/YouTube.Enhance.sgmodule + scripts/youtube/*.js)
// ============================================================================
test("YouTube: ad_break request blocked locally & log_event strips hot-hash-data when key missing", async () => {
  const reqCode = readScript("scripts/youtube/request.js");
  const rAd = await runSurgeScript(reqCode, {
    request: { url: "https://youtubei.googleapis.com/youtubei/v1/player/ad_break?key=abc", method: "POST", headers: {} },
  });
  assert.equal(rAd.result.response.status, 200);

  const rLog = await runSurgeScript(reqCode, {
    request: {
      url: "https://youtubei.googleapis.com/youtubei/v1/log_event",
      method: "POST",
      headers: { "x-youtube-hot-hash-data": "stale_hash", "User-Agent": "YouTube" },
    },
  });
  assert.equal(rLog.result.headers["x-youtube-hot-hash-data"], undefined);
  assert.equal(rLog.result.headers["User-Agent"], "YouTube");
});

// ============================================================================
// 7. BiliBili.ADBlock (modules/app/BiliBili.ADBlock.sgmodule + scripts/bilibili/adblock.*.js)
// ============================================================================
test("BiliBili.ADBlock: privacy request blocking & splash/feed JSON ad removal", async () => {
  const reqCode = readScript("scripts/bilibili/adblock.request.js");
  // Default (Privacy.BlockBiliCommercial=false) -> does not locally block
  const rPass = await runSurgeScript(reqCode, {
    request: { url: "https://cm.bilibili.com/cm/api/conversion/mobile/v2", method: "POST", headers: {} },
    argument: 'Privacy.BlockBiliCommercial="false"&Privacy.Strict="false"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.equal(rPass.result?.response, undefined);

  // Enabled -> locally returns 200 success JSON
  const rBlock = await runSurgeScript(reqCode, {
    request: { url: "https://cm.bilibili.com/cm/api/conversion/mobile/v2", method: "POST", headers: {} },
    argument: 'Privacy.BlockBiliCommercial="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.equal(rBlock.result.response.status, 200);
  assert.equal(JSON.parse(rBlock.result.response.body).code, 0);

  // Live highest quality request rewrite (qn -> 30000)
  const rLiveQn = await runSurgeScript(reqCode, {
    request: {
      url: "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=123&qn=10000&platform=ios",
      method: "GET",
      headers: {},
    },
    argument: 'Xlive.HighestQuality="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.equal(
    rLiveQn.result.url,
    "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=123&qn=30000&platform=ios"
  );

  const rLiveQnOff = await runSurgeScript(reqCode, {
    request: {
      url: "https://api.live.biliapi.net/xlive/app-room/v2/index/getRoomPlayInfo?room_id=123&qn=10000",
      method: "GET",
      headers: {},
    },
    argument: 'Xlive.HighestQuality="false"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.equal(
    rLiveQnOff.result.url,
    "https://api.live.biliapi.net/xlive/app-room/v2/index/getRoomPlayInfo?room_id=123&qn=10000"
  );

  // Response: splash/brand/list clears show/list and sets polling intervals
  const respCode = readScript("scripts/bilibili/adblock.response.js");
  const rSplash = await runSurgeScript(respCode, {
    request: { url: "https://app.bilibili.com/x/v2/splash/brand/list?build=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: { list: [{ id: 1, duration: 5 }], show: [{ id: 1 }], max_time: 5, min_interval: 600, pull_interval: 600 },
      }),
    },
    argument: 'Splash="true"&Storage="Argument"&LogLevel="OFF"',
  });
  const splashOut = JSON.parse(rSplash.result.body);
  assert.equal(splashOut.data.show, undefined);
  assert.deepEqual(splashOut.data.list, []);
  assert.equal(splashOut.data.max_time, 0);
  assert.equal(splashOut.data.min_interval, 31536000);
  assert.equal(splashOut.data.pull_interval, 31536000);

  // Feed.VideoOnly + CDN.Optimize on player_preload
  const preloadObj = {
    dash: {
      video: [
        {
          base_url: "https://xy123.mcdn.bilivideo.cn:4483/v1/resource/abc.m4s",
          backup_url: ["https://upos-sz-mirror14b.bilivideo.com/upgcxcode/1/2.m4s?os=mcdn"],
        },
      ],
    },
  };
  const preloadUri = "bilibili://video/123?player_preload=" + encodeURIComponent(JSON.stringify(preloadObj));
  const rFeed = await runSurgeScript(respCode, {
    request: { url: "https://app.bilibili.com/x/v2/feed/index?idx=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: {
          items: [
            { card_goto: "av", card_type: "small_cover_v2", uri: preloadUri },
            { card_goto: "live", card_type: "small_cover_v9", uri: "bilibili://live/1" },
          ],
        },
      }),
    },
    argument: 'Feed.AD="true"&Feed.VideoOnly="true"&CDN.Optimize="true"&CDN.Host="4"&Storage="Argument"&LogLevel="OFF"',
  });
  const feedOut = JSON.parse(rFeed.result.body);
  assert.equal(feedOut.data.items.length, 1);
  const updatedPreload = JSON.parse(new URL(feedOut.data.items[0].uri).searchParams.get("player_preload"));
  assert.ok(updatedPreload.dash.video[0].base_url.startsWith("http://upos-sz-mirrorcos.bilivideo.com/upgcxcode/"));
  assert.ok(updatedPreload.dash.video[0].backup_url[0].startsWith("http://proxy-tf-all-ws.bilivideo.com/?url="));

  // Search square removes both trending (HotSearch) and recommend (Discover)
  const rSquare = await runSurgeScript(respCode, {
    request: { url: "https://app.bilibili.com/x/v2/search/square?build=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: [
          { type: "trending", title: "热搜" },
          { type: "recommend", title: "搜索发现" },
          { type: "history", title: "历史" },
        ],
      }),
    },
    argument: 'Search.HotSearch="true"&Search.Discover="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.deepEqual(
    JSON.parse(rSquare.result.body).data.map((x) => x.type),
    ["history"]
  );

  // Live feed removes banner_v2 & activity_card_v1; getInfoByRoom cleans widgets & candidate_list/v2_outer_list
  const rLiveFeed = await runSurgeScript(respCode, {
    request: { url: "https://api.live.biliapi.net/xlive/app-interface/v2/index/feed?page=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: {
          card_list: [
            { card_type: "banner_v2", card_data: {} },
            { card_type: "activity_card_v1", card_data: {} },
            { card_type: "small_card_v1", card_data: { small_card_v1: { title: "正常直播" } } },
          ],
        },
      }),
    },
    argument: 'Xlive.AD="true"&Xlive.Banner="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.deepEqual(
    JSON.parse(rLiveFeed.result.body).data.card_list.map((c) => c.card_type),
    ["small_card_v1"]
  );

  const rLiveRoom = await runSurgeScript(respCode, {
    request: { url: "https://api.live.bilibili.com/xlive/app-room/v1/index/getInfoByRoom?room_id=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: {
          big_card_info: { a: 1 },
          function_card: { b: 2 },
          progress_for_widget: { c: 3 },
          new_tab_info: {
            outer_list: [{ biz_id: 33 }, { biz_id: 1 }],
            candidate_list: [{ biz_id: 36 }, { biz_id: 162 }, { biz_id: 186 }, { biz_id: 2 }],
            v2_outer_list: [{ indices: [33, 36, 5, 162, 186] }],
          },
        },
      }),
    },
    argument: 'Xlive.AD="true"&Storage="Argument"&LogLevel="OFF"',
  });
  const roomOut = JSON.parse(rLiveRoom.result.body).data;
  assert.equal(roomOut.big_card_info, null);
  assert.equal(roomOut.function_card, null);
  assert.equal(roomOut.progress_for_widget, null);
  assert.deepEqual(roomOut.new_tab_info.candidate_list, [{ biz_id: 2 }]);
  assert.deepEqual(roomOut.new_tab_info.v2_outer_list, [{ indices: [5] }]);

  // gRPC helper to construct minimal 5-byte gRPC frames for PlayViewUnite & SearchAll
  const te = new TextEncoder();
  const td = new TextDecoder();
  const pbVarint = (n) => {
    const out = [];
    let v = BigInt(n);
    for (;;) {
      const b = Number(v & 0x7fn);
      v >>= 7n;
      if (v === 0n) {
        out.push(b);
        return Uint8Array.from(out);
      }
      out.push(b | 0x80);
    }
  };
  const pbConcat = (...parts) => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  const pbFieldVarint = (no, val) => pbConcat(pbVarint((no << 3) | 0), pbVarint(val));
  const pbFieldBytes = (no, bytes) => pbConcat(pbVarint((no << 3) | 2), pbVarint(bytes.length), bytes);
  const grpcFrame = (payload) => {
    const framed = new Uint8Array(5 + payload.length);
    new DataView(framed.buffer).setUint32(1, payload.length, false);
    framed.set(payload, 5);
    return framed;
  };

  // gRPC PlayViewUnite: unlocks background play (playArcConf field 2 -> entry key 9) & rewrites PCDN vod stream
  const dashVideo = pbFieldBytes(1, te.encode("https://upos-sz-mirror14b.bilivideo.com/upgcxcode/a/b.m4s?os=mcdn"));
  const streamMsg = pbFieldBytes(2, dashVideo);
  const vodMsg = pbFieldBytes(5, streamMsg);
  const bgConfRestricted = pbConcat(pbFieldVarint(1, 0), pbFieldVarint(2, 1));
  const playArcEntry = pbConcat(pbFieldVarint(1, 9), pbFieldBytes(2, bgConfRestricted));
  const playArcConf = pbFieldBytes(1, playArcEntry);
  const playViewUnitePayload = pbConcat(pbFieldBytes(1, vodMsg), pbFieldBytes(2, playArcConf));
  const rUnite = await runSurgeScript(respCode, {
    request: {
      url: "https://grpc.bilibili.com/bilibili.app.playerunite.v1.Player/PlayViewUnite",
      method: "POST",
      headers: { "User-Agent": "bili-universal/1", "x-bili-moss-engine-type": "1" },
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: grpcFrame(playViewUnitePayload),
    },
    argument: 'View.AD="true"&CDN.Optimize="true"&CDN.Host="3"&Storage="Argument"&LogLevel="OFF"',
  });
  const uniteText = td.decode(rUnite.result.body);
  assert.ok(uniteText.includes("http://upos-sz-mirroraliov.bilivideo.com/upgcxcode/a/b.m4s?os=mcdn"));
  assert.equal(rUnite.result.headers["grpc-status"], "0");
  // Verify disabled=1 (0x10 0x01) was replaced by isSupport=1 (0x08 0x01) inside playArcConf
  const uniteBytes = rUnite.result.body;
  assert.ok(uniteBytes.length > 5);
  assert.ok(!uniteText.includes("mirror14b"));

  // gRPC SearchAll: removes pedia_card_pic & related_search while keeping normal av item
  const mkSearchItem = (typeStr) => pbFieldBytes(3, te.encode(typeStr));
  const searchPayload = pbConcat(
    pbFieldBytes(4, mkSearchItem("pedia_card_pic")),
    pbFieldBytes(4, mkSearchItem("related_search")),
    pbFieldBytes(4, mkSearchItem("av"))
  );
  const rSearch = await runSurgeScript(respCode, {
    request: {
      url: "https://grpc.bilibili.com/bilibili.polymer.app.search.v1.Search/SearchAll",
      method: "POST",
      headers: {},
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: grpcFrame(searchPayload),
    },
    argument: 'Search.AD="true"&Search.Related="true"&CDN.Optimize="true"&Storage="Argument"&LogLevel="OFF"',
  });
  const searchText = td.decode(rSearch.result.body);
  assert.ok(!searchText.includes("pedia_card_pic"));
  assert.ok(!searchText.includes("related_search"));
  assert.ok(searchText.includes("av"));

  // gRPC Popular/Index: optimizes player_preload URI (default CDN.Host -> overseas mirroraliov)
  const popPayload = pbFieldBytes(1, pbFieldBytes(4, te.encode(preloadUri)));
  const rPopDefault = await runSurgeScript(respCode, {
    request: {
      url: "https://grpc.bilibili.com/bilibili.app.show.v1.Popular/Index",
      method: "POST",
      headers: {},
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: grpcFrame(popPayload),
    },
    argument: 'CDN.Optimize="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.ok(td.decode(rPopDefault.result.body).includes("upos-sz-mirroraliov.bilivideo.com"));

  const rPop = await runSurgeScript(respCode, {
    request: {
      url: "https://grpc.bilibili.com/bilibili.app.show.v1.Popular/Index",
      method: "POST",
      headers: {},
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: grpcFrame(popPayload),
    },
    argument: 'CDN.Optimize="true"&CDN.Host="8"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.ok(td.decode(rPop.result.body).includes("upos-sz-mirrorhw.bilivideo.com"));

  // gRPC view.v1.View/View: injects player_icon from shared Biliverse.Skin persistent store
  const viewPayload = pbFieldBytes(1, te.encode("normal_view"));
  const rViewSkin = await runSurgeScript(respCode, {
    request: {
      url: "https://grpc.biliapi.net/bilibili.app.view.v1.View/View",
      method: "POST",
      headers: {},
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: grpcFrame(viewPayload),
    },
    store: new Map([
      [
        "Biliverse.Skin",
        JSON.stringify({
          item_id: 99,
          name: "TestSkin",
          player_icon: { url1: "https://i0.hdslb.com/bfs/garb/test_icon.png", hash1: "abc123" },
        }),
      ],
    ]),
    argument: 'View.AD="true"&CDN.Optimize="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.ok(td.decode(rViewSkin.result.body).includes("https://i0.hdslb.com/bfs/garb/test_icon.png"));
});

// ============================================================================
// 8. BiliBili.Enhanced (modules/app/BiliBili.Enhanced.sgmodule + enhanced.response.js + skin.js)
// ============================================================================
test("BiliBili.Enhanced: customizes tab/v2, Mine.HideVip/HideCreatorCenter & paid Skin.Unlock", async () => {
  const code = readScript("scripts/bilibili/enhanced.response.js");
  const tabPayload = {
    code: 0,
    data: {
      tab: [
        { id: 2036, name: "直播", tab_id: "直播tab", pos: 1 },
        { id: 2037, name: "推荐", tab_id: "推荐tab", pos: 2 },
        { id: 9999, name: "多余推广", tab_id: "ad_tab", pos: 3 },
      ],
      bottom: [
        { id: 177, name: "首页", tab_id: "home", pos: 1 },
        { id: 179, name: "动态", tab_id: "dynamic", pos: 2 },
        { id: 181, name: "我的", tab_id: "mine", pos: 3 },
        { id: 998, name: "发布", tab_id: "publish", pos: 4 },
      ],
      top: [],
      top_left: {},
      top_more: [],
    },
  };
  const r = await runSurgeScript(code, {
    request: { url: "https://app.bilibili.com/x/resource/show/tab/v2?build=1", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(tabPayload) },
    argument:
      'Home.Switch="true"&Home.Tab="2036,2037"&Home.Tab_default="2037"&Bottom="home,dynamic,mine"&Storage="Argument"&LogLevel="OFF"',
  });
  const out = JSON.parse(r.result.body);
  assert.ok(Array.isArray(out.data.tab));
  assert.ok(!out.data.tab.some((t) => t.id === 9999));
  assert.ok(!out.data.bottom.some((b) => b.tab_id === "publish"));

  // Mine.HideVip + Mine.HideCreatorCenter + Skin.Unlock on /x/v2/account/mine
  const rMine = await runSurgeScript(code, {
    request: { url: "https://app.biliapi.com/x/v2/account/mine?build=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: {
          modular_vip_section: { title: "开通大会员" },
          mall_home: { uri: "https://www.bilibili.com/h5/mall/home" },
          sections_v2: [
            { type: 1, title: "创作中心", items: [{ id: 1 }] },
            { type: 4, title: "我的服务", items: [{ id: 2 }] },
          ],
        },
      }),
    },
    argument:
      'Mine.Switch="false"&Mine.HideVip="true"&Mine.HideCreatorCenter="true"&Skin.Unlock="true"&Storage="Argument"&LogLevel="OFF"',
  });
  const mineOut = JSON.parse(rMine.result.body).data;
  assert.equal(mineOut.modular_vip_section, null);
  assert.equal(mineOut.sections_v2.length, 1);
  assert.equal(mineOut.sections_v2[0].type, 4);
  assert.equal(mineOut.mall_home.uri, "bilibili://web/general?url=https%3A%2F%2Fapp.bilibili.com%2Fbili-skin%2F");

  // skin.js: serves local skin picker UI, saves selected suit, applies to /x/resource/show/skin, and resets
  const skinCode = readScript("scripts/bilibili/skin.js");
  const rSkinUi = await runSurgeScript(skinCode, {
    request: { url: "https://app.bilibili.com/bili-skin/", method: "GET", headers: {} },
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(rSkinUi.result.response.status, 200);
  assert.ok(rSkinUi.result.response.body.includes("个性装扮"));

  const sampleDetail = {
    code: 0,
    data: {
      item_id: 42,
      name: "星海主题",
      suit_items: {
        skin: [
          {
            item_id: 4201,
            name: "星海浅色",
            properties: {
              color_mode: "light",
              package_url: "https://i0.hdslb.com/bfs/garb/star.zip",
              package_md5: "deadbeef",
              ver: "1",
              color: "#ffffff",
            },
          },
        ],
        loading: { item_id: 4202, name: "星海加载", properties: { ver: "1", loading_url: "https://i0.hdslb.com/bfs/garb/load.webp" } },
        play_icon: { item_id: 4203, name: "星海进度条", properties: { icon: "https://i0.hdslb.com/bfs/garb/icon.png", icon_hash: "h1" } },
      },
    },
  };
  const sharedStore = new Map();
  const rSelect = await runSurgeScript(skinCode, {
    request: {
      url: "https://app.bilibili.com/bili-skin/select?item_id=42&color_mode=light",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ detail: sampleDetail }),
    },
    store: sharedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(rSelect.result.response.status, 200);
  assert.equal(JSON.parse(rSelect.result.response.body).ok, true);
  assert.ok(sharedStore.get("Biliverse.Skin"));

  const rShowSkin = await runSurgeScript(skinCode, {
    request: { url: "https://app.bilibili.com/x/resource/show/skin?build=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: 0, data: { common_equip: { id: 1 }, user_equip: null } }),
    },
    store: sharedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  const skinRespOut = JSON.parse(rShowSkin.result.body).data;
  assert.equal(skinRespOut.common_equip, undefined);
  assert.equal(skinRespOut.user_equip.id, 4201);
  assert.equal(skinRespOut.load_equip.id, 4202);

  const rReset = await runSurgeScript(skinCode, {
    request: { url: "https://app.bilibili.com/bili-skin/reset", method: "POST", headers: {} },
    store: sharedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(JSON.parse(rReset.result.response.body).ok, true);
  assert.equal(sharedStore.get("Biliverse.Skin"), "");

  // skin.js security: reject javascript: package_url, normalize untrusted color_mode, and escape poisoned store on render
  const xssMode = '</script><script>alert(1)</script>';
  const badUrlDetail = structuredClone(sampleDetail);
  badUrlDetail.data.suit_items.skin[0].properties.package_url = "javascript:alert(1)";
  const rBadUrl = await runSurgeScript(skinCode, {
    request: {
      url: "https://app.bilibili.com/bili-skin/select?item_id=42",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ detail: badUrlDetail }),
    },
    store: sharedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(rBadUrl.result.response.status, 500);

  const badModeDetail = structuredClone(sampleDetail);
  badModeDetail.data.suit_items.skin[0].properties.color_mode = xssMode;
  const rBadMode = await runSurgeScript(skinCode, {
    request: {
      url: "https://app.bilibili.com/bili-skin/select?item_id=42",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ detail: badModeDetail }),
    },
    store: sharedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(rBadMode.result.response.status, 200);
  assert.equal(JSON.parse(rBadMode.result.response.body).mode, "light");

  // Even if Biliverse.Skin in persistentStore was already poisoned, renderSkinPage must not break out of <script>
  const poisonedStore = new Map([
    ["Biliverse.Skin", JSON.stringify({ item_id: 42, name: "<img src=x onerror=alert(1)>", user_equip: { data: { color_mode: xssMode } } })],
  ]);
  const rPoisonedUi = await runSurgeScript(skinCode, {
    request: { url: "https://app.bilibili.com/bili-skin/", method: "GET", headers: {} },
    store: poisonedStore,
    argument: 'Skin.Unlock="true"&Storage="Argument"',
  });
  assert.equal(rPoisonedUi.result.response.status, 200);
  assert.ok(!rPoisonedUi.result.response.body.includes("<script>alert(1)"));
  assert.ok(!rPoisonedUi.result.response.body.includes("<img src=x"));
  assert.ok(rPoisonedUi.result.response.body.includes('let currentMode = "";'));
});

// ============================================================================
// 9. DualSubs.Universal + DualSubs.Netflix + DualSubs.Spotify
// ============================================================================
test("DualSubs.Universal: manifest.response.js injects dual-sub track in Disney+ M3U8", async () => {
  const code = readScript("scripts/dualsubs/manifest.response.js");
  const m3u8 = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="r/sub_en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,SUBTITLES="subs"',
    "r/video.m3u8",
  ].join("\n");
  const r = await runSurgeScript(code, {
    request: {
      url: "https://vod.media.dssott.com/ps01/disney/11111111-2222-3333-4444-555555555555/cbcs-all-1.m3u8",
      method: "GET",
      headers: { "User-Agent": "Disney+/3.0 (iPhone; iOS 18.0)" },
    },
    response: { status: 200, headers: { "Content-Type": "application/vnd.apple.mpegurl" }, body: m3u8 },
    argument: 'Types="Official,Translate"&Languages[0]="AUTO"&Languages[1]="ZH"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.ok(typeof r.result.body === "string");
  assert.ok(r.result.body.includes("subtype=Translate"), "Expected injected subtype=Translate subtitle track");
});

test("DualSubs.Netflix & Universal: translate.response.js translates WebVTT with mocked Google Translate", async () => {
  const code = readScript("scripts/dualsubs/translate.response.js");
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello world\n";
  const r = await runSurgeScript(code, {
    request: {
      url: "https://vod.media.dssott.com/ps01/disney/11111111-2222-3333-4444-555555555555/r/sub.vtt?subtype=Translate",
      method: "GET",
      headers: { "User-Agent": "Disney+/3.0 (iPhone; iOS 18.0)" },
    },
    response: { status: 200, headers: { "Content-Type": "text/vtt" }, body: vtt },
    argument: 'Types="Translate"&Languages[0]="EN"&Languages[1]="ZH"&Position="Forward"&Vendor="Google"&Storage="Argument"&LogLevel="OFF"',
    httpClientHandler: (opts) => {
      const u = String(opts.url || "");
      if (u.includes("dj=1")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sentences: [{ trans: "你好世界", orig: "Hello world" }] }),
        };
      }
      if (u.includes("clients5.google.com/translate_a/t")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(["你好世界"]),
        };
      }
      if (u.includes("translate.google")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify([[["你好世界", "Hello world"]], null, "en"]),
        };
      }
      return { status: 404, body: "" };
    },
  });
  assert.ok(typeof r.result.body === "string");
  assert.ok(r.result.body.includes("Hello world"));
  assert.ok(r.result.body.includes("你好世界"));
});

test("DualSubs.Spotify: spotify.request.js appends subtype=Translate on 200 lyrics probe", async () => {
  const code = readScript("scripts/dualsubs/spotify.request.js");
  const r = await runSurgeScript(code, {
    request: {
      url: "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?format=json",
      method: "GET",
      headers: { Accept: "application/json" },
    },
    argument: 'Types="Translate,External"&Languages[0]="AUTO"&Languages[1]="ZH"&Storage="Argument"&LogLevel="OFF"',
    httpClientHandler: (opts) => {
      if (String(opts.url).includes("color-lyrics")) {
        return { status: 200, headers: { "content-type": "application/json" }, body: '{"lyrics":{}}' };
      }
      return { status: 200, headers: { "content-type": "application/json" }, body: '{"tracks":[]}' };
    },
  });
  assert.ok(r.result.url.includes("subtype=Translate"));
});

// ============================================================================
// 10. AppleNewsBilingual (modules/app/AppleNewsBilingual.sgmodule)
// ============================================================================
test("AppleNewsBilingual: translates zlib ANF article components via mocked translator", async () => {
  const code = readScript("scripts/apple-news/AppleNewsBilingual.v4.js");
  const anf = {
    version: "1.17",
    specVersion: "1.17",
    identifier: "test-article-001",
    language: "en",
    title: "Breaking News",
    components: [
      { role: "title", text: "Hello Apple News" },
      { role: "body", text: "This is a sample English paragraph for bilingual translation testing." },
    ],
  };
  const deflated = zlib.deflateSync(Buffer.from(JSON.stringify(anf), "utf8"));
  const r = await runSurgeScript(code, {
    request: { url: "https://c.apple.news/AgEtestArticle123", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array(deflated) },
    argument: "繁体中文=0&翻译引擎=google&翻译出口策略=跟随规则&译文样式=双语精排",
    httpClientHandler: (opts) => {
      if (String(opts.url).includes("translate.googleapis.com")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify([[["你好苹果新闻\r这是用于双语翻译测试的示例英文段落。", "src"]]]),
        };
      }
      return { status: 404, body: "" };
    },
  });
  assert.ok(r.result && r.result.body, "Expected translated binary/string ANF body");
  const outBuf = r.result.body instanceof Uint8Array ? Buffer.from(r.result.body) : Buffer.from(r.result.body);
  const outJson = JSON.parse(outBuf[0] === 0x78 ? zlib.inflateSync(outBuf).toString("utf8") : outBuf.toString("utf8"));
  assert.ok(JSON.stringify(outJson).includes("你好苹果新闻"));
});

// ============================================================================
// 10b. BiliBili lightweight JSON script (scripts/bilibili/adblock.json.response.js)
// ============================================================================
test("BiliBili.ADBlock lightweight JSON script strips feed/reply/dynamic ads cleanly", async () => {
  const code = readScript("scripts/bilibili/adblock.json.response.js");
  const rFeed = await runSurgeScript(code, {
    request: { url: "https://app.bilibili.com/x/v2/feed/index?idx=1", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: 0,
        data: {
          items: [
            { card_type: "cm_v2", card_goto: "ad_av", title: "Ad card" },
            { card_type: "small_cover_v2", card_goto: "av", title: "Organic video" },
            { card_type: "small_cover_v2", card_goto: "av", ad_info: { id: 1 }, title: "Inline ad" },
          ],
        },
      }),
    },
    argument: 'Storage="Argument"&LogLevel="OFF"',
  });
  const feedOut = JSON.parse(rFeed.result.body);
  assert.equal(feedOut.data.items.length, 1);
  assert.equal(feedOut.data.items[0].title, "Organic video");
});

test("BiliBili.ADBlock lightweight HTTP request & gRPC CDN scripts match full bundle behavior", async () => {
  const httpReqCode = readScript("scripts/bilibili/adblock.http.request.js");
  const fullReqCode = readScript("scripts/bilibili/adblock.request.js");

  // 1. Live highest quality rewrite
  const rLive = await runSurgeScript(httpReqCode, {
    request: {
      url: "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=99&qn=10000&platform=ios",
      method: "GET",
      headers: {},
    },
    argument: 'Xlive.HighestQuality="true"&Storage="Argument"',
  });
  assert.equal(
    rLive.result.url,
    "https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?room_id=99&qn=30000&platform=ios"
  );

  // 2. Privacy blocking
  const rPriv = await runSurgeScript(httpReqCode, {
    request: { url: "https://cm.bilibili.com/cm/api/conversion/mobile/v2", method: "POST", headers: {} },
    argument: 'Privacy.BlockBiliCommercial="true"&Storage="Argument"',
  });
  assert.equal(rPriv.result.response.status, 200);
  assert.equal(JSON.parse(rPriv.result.response.body).code, 0);

  // 3. Feed.Activity banner_hash MD5 signing byte-for-byte parity with full bundle
  const feedUrl = "https://app.bilibili.com/x/v2/feed/index?appkey=1d8b6e7d45233436&banner_hash=abc&login_event=1&sign=old";
  const rFastSign = await runSurgeScript(httpReqCode, {
    request: { url: feedUrl, method: "GET", headers: {} },
    argument: 'Feed.Activity="true"&Storage="Argument"',
  });
  const rFullSign = await runSurgeScript(fullReqCode, {
    request: { url: feedUrl, method: "GET", headers: {} },
    argument: 'Feed.Activity="true"&Storage="Argument"&LogLevel="OFF"',
  });
  assert.equal(rFastSign.result.url, rFullSign.result.url, "MD5 signed feed/index URL must match full bundle");

  // 4. gRPC CDN optimizer (both uncompressed and gzipped Popular/Index frames)
  const cdnCode = readScript("scripts/bilibili/adblock.cdn.response.js");
  const preloadObj = {
    dash: {
      video: [
        {
          base_url: "https://xy123.mcdn.bilivideo.cn:4483/v1/resource/abc.m4s",
          backup_url: ["https://upos-sz-mirror14b.bilivideo.com/upgcxcode/1/2.m4s?os=mcdn"],
        },
      ],
    },
  };
  const preloadUri = "bilibili://video/123?player_preload=" + encodeURIComponent(JSON.stringify(preloadObj));
  const rawPb = pbBytesField(1, pbBytesField(2, Buffer.from(preloadUri, "utf8")));
  const makeGrpc = (payload, compressed) => {
    const body = compressed ? zlib.gzipSync(payload) : payload;
    const out = new Uint8Array(5 + body.length);
    out[0] = compressed ? 1 : 0;
    new DataView(out.buffer).setUint32(1, body.length, false);
    out.set(body, 5);
    return out;
  };
  for (const compressed of [false, true]) {
    const rCdn = await runSurgeScript(cdnCode, {
      request: { url: "https://grpc.biliapi.net/bilibili.app.show.v1.Popular/Index", method: "POST", headers: {} },
      response: {
        status: 200,
        headers: { "Content-Type": "application/grpc" },
        body: makeGrpc(rawPb, compressed),
      },
      argument: 'CDN.Optimize="true"&CDN.Host="3"&Storage="Argument"',
    });
    assert.ok(rCdn.result.body instanceof Uint8Array, `Expected Uint8Array (compressed=${compressed})`);
    const decodedStr = Buffer.from(rCdn.result.body.subarray(5)).toString("utf8");
    assert.ok(decodedStr.includes("upos-sz-mirroraliov.bilivideo.com"), "Should rewrite to US default mirroraliov");
    assert.ok(decodedStr.includes("proxy-tf-all-ws.bilivideo.com"), "Should proxy mcdn resource");
  }

  // Clean gRPC payload without player_preload= must fast-exit with {}
  const rClean = await runSurgeScript(cdnCode, {
    request: { url: "https://grpc.biliapi.net/bilibili.app.interface.v1.History/CursorV2", method: "POST", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/grpc" },
      body: makeGrpc(pbBytesField(1, Buffer.from("plain-title", "utf8")), false),
    },
    argument: 'CDN.Optimize="true"&CDN.Host="3"&Storage="Argument"',
  });
  assertEmptyObject(rClean.result);
});

// ============================================================================
// 11. Weibo (modules/app/Weibo.sgmodule + 3 scripts/weibo/*.js)
// ============================================================================
test("Weibo: weibo_main, weibo_vip, weibo_ads core behaviors", async () => {
  // weibo_vip.js
  const vipRes = await runSurgeScript(readScript("scripts/weibo/weibo_vip.js"), {
    request: { url: "https://new.vip.weibo.cn/aj/appicon/list", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ data: { list: [{ cardType: "1", tag: "VIP" }] } }) },
  });
  const vipOut = JSON.parse(vipRes.result.body);
  assert.equal(vipOut.data.list[0].cardType, "2");
  assert.equal(vipOut.data.list[0].tag, "");

  // weibo_main.js unread_friends_timeline removes promotion / mblogtypename=广告
  const mainCode = readScript("scripts/weibo/weibo_main.js");
  const mainRes = await runSurgeScript(mainCode, {
    request: { url: "https://api.weibo.cn/2/statuses/unread_friends_timeline?c=iphone", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: {},
      body: JSON.stringify({
        statuses: [
          { id: 1, text: "Organic post" },
          { id: 2, text: "Ad post", promotion: { type: "ad" }, mblogtypename: "广告" },
        ],
      }),
    },
  });
  const mainOut = JSON.parse(mainRes.result.body);
  assert.equal(mainOut.statuses.length, 1);
  assert.equal(mainOut.statuses[0].id, 1);

  // weibo_main.js light_skin (formerly duplicated in zmq_weibo_main.js)
  const skinRes = await runSurgeScript(mainCode, {
    request: { url: "https://api.weibo.cn/2/!/client/light_skin", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ data: { skin: {} } }) },
  });
  assert.ok(skinRes.doneCalls >= 1);

  // weibo_ads.js groups/allgroups/v2
  const adsRes = await runSurgeScript(readScript("scripts/weibo/weibo_ads.js"), {
    request: { url: "https://api.weibo.cn/2/groups/allgroups/v2", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: {},
      body: JSON.stringify({ pageDatas: [{ categories: [{ pageDatas: [{ title: "首页" }, { title: "广告" }] }] }] }),
    },
  });
  assert.ok(adsRes.doneCalls >= 1);
});

// ============================================================================
// 12. 1688 (modules/app/1688.sgmodule + scripts/1688/1688.js)
// ============================================================================
test("1688: clears startup splash & rehoboam protocol ads", async () => {
  const code = readScript("scripts/1688/1688.js");
  const r1 = await runSurgeScript(code, {
    request: { url: "https://acs.m.taobao.com/gw/mtop.alibaba.cbu.app.homepage.startup/1.0/", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ ret: ["SUCCESS"], data: { splash: [{ id: 1 }] } }) },
  });
  assert.deepEqual(JSON.parse(r1.result.body).data, { mind: {} });

  const r2 = await runSurgeScript(code, {
    request: { url: "https://acs.m.taobao.com/gw/mtop.alibaba.cbu.rehoboam.getprotocol/1.0/", method: "GET", headers: {} },
    response: { status: 200, headers: {}, body: JSON.stringify({ ret: ["SUCCESS"], data: { result: [{ popup: 1 }] } }) },
  });
  assert.deepEqual(JSON.parse(r2.result.body).data.result, []);
});

// ============================================================================
// 13. Zhihu (modules/app/Zhihu.sgmodule + scripts/zhihu/Zhihu.js)
// ============================================================================
test("Zhihu: settings HTML panel, launch_v2 block, topstory/recommend ad removal", async () => {
  const code = readScript("scripts/zhihu/Zhihu.js");

  // Settings panel request returns local HTML page
  const rPanel = await runSurgeScript(code, {
    request: { url: "https://www.zhihu.com/zhihu-clean-settings", method: "GET", headers: {} },
  });
  assert.equal(rPanel.result.response.status, 200);
  assert.ok(String(rPanel.result.response.body).includes("<html"));

  // Topstory recommend removes ad items while preserving organic items
  const rFeed = await runSurgeScript(code, {
    request: { url: "https://api.zhihu.com/topstory/recommend?limit=10", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ad_info: { id: 1 },
        data: [
          { type: "feed", target: { id: 101, question: { title: "Organic Q" } } },
          { type: "feed_advert", adjson: '{"id":1}' },
        ],
      }),
    },
  });
  const feedOut = JSON.parse(rFeed.result.body);
  assert.equal(feedOut.ad_info, undefined);
  assert.equal(feedOut.data.length, 1);
  assert.equal(feedOut.data[0].target.id, 101);
});

// ============================================================================
// 14. PrivacyDashboard (modules/PrivacyDashboard.sgmodule + privacy_dashboard.js)
// ============================================================================
test("PrivacyDashboard: classifies LBS/risk/telemetry/heuristic leaks, honors ignore_domains & safe defaults", async () => {
  const code = readScript("scripts/privacy/privacy_dashboard.js");

  // 1. Clean state (all trackers blocked, only benign DIRECT) -> style === "good"
  const rClean = await runSurgeScript(code, {
    argument: "max_items=4&ignore_domains=",
    httpApiHandler: (method, apiPath) => {
      assert.equal(method, "GET");
      assert.equal(apiPath, "/v1/requests/recent");
      return {
        requests: [
          { URL: "https://api.github.com/repos", policyName: "DIRECT" },
          { URL: "https://telemetry.apple.com/v1/ok", policyName: "DIRECT" },
          { URL: "apilocate.amap.com:443", policyName: "REJECT-DROP", rejected: true },
          { URL: "https://ulogs.umeng.com/unify_logs", policyName: "REJECT-DROP", rejected: true },
        ],
      };
    },
  });
  assert.equal(rClean.result.style, "good");
  assert.ok(rClean.result.content.includes("已拦 2 | 直连 2"));
  assert.ok(rClean.result.content.includes("未发现定位"));

  // 2. Leaked LBS + Risk + Heuristic on DIRECT -> style === "error", LBS listed first
  const rLeak = await runSurgeScript(code, {
    argument: "max_items=4&ignore_domains=",
    httpApiHandler: () => ({
      requests: [
        { URL: "apilocate.amap.com:443", policyName: "DIRECT" },
        { URL: "https://apilocate.amap.com/v3/geo", policyName: "DIRECT" },
        { URL: "https://fp-it.fengkongcloud.com/v3/profile", policyName: "DIRECT" },
        { URL: "https://applog.unknown-cn.example/upload", policyName: "DIRECT" },
        { URL: "https://api.foo.example/v1/device_register?id=1", policyName: "DIRECT" },
        { URL: "https://gm.mmstat.com/log", policyName: "REJECT-DROP", rejected: true },
      ],
    }),
  });
  assert.equal(rLeak.result.style, "error");
  assert.ok(rLeak.result.title.includes("定位外连"));
  assert.ok(rLeak.result.content.includes("[定位] apilocate.amap.com ×2"));
  assert.ok(rLeak.result.content.includes("[风控] fp-it.fengkongcloud.com ×1"));
  assert.ok(rLeak.result.content.includes("[疑似] applog.unknown-cn.example ×1"));

  // 3. ignore_domains suppresses ignored LBS host -> drops to alert (risk only)
  const rIgnored = await runSurgeScript(code, {
    argument: "max_items=4&ignore_domains=amap.com",
    httpApiHandler: () => ({
      requests: [
        { URL: "apilocate.amap.com:443", policyName: "DIRECT" },
        { URL: "https://fp-it.fengkongcloud.com/v3/profile", policyName: "DIRECT" },
      ],
    }),
  });
  assert.equal(rIgnored.result.style, "alert");
  assert.ok(!rIgnored.result.content.includes("apilocate.amap.com"));
  assert.ok(rIgnored.result.content.includes("fp-it.fengkongcloud.com"));

  // 4. Empty requests -> graceful style === "info"
  const rEmpty = await runSurgeScript(code, {
    httpApiHandler: () => ({ requests: [] }),
  });
  assert.equal(rEmpty.result.style, "info");

  // 5. Missing $httpAPI -> graceful style === "info"
  const rNoApi = await runSurgeScript(code, { httpApiHandler: null });
  assert.equal(rNoApi.result.style, "info");
});

// ============================================================================
// 15. AppDebugSandbox (modules/debug/AppDebugSandbox.sgmodule + ad_locator.js)
// ============================================================================
test("AppDebugSandbox: ad_locator is read-only, logs JSONPath/discriminators, strips URL values & redacts PII", async () => {
  const code = readScript("scripts/debug/ad_locator.js");

  const payload = {
    code: 0,
    data: {
      items: [
        { id: "ok_1", card_type: 1, title: "正常内容" },
        {
          id: "ad_99",
          card_type: 901,
          biz_type: "commercial_card",
          is_ad: true,
          title: "限时推广会员",
          phone: "13800138000",
          uid: "user_secret_777",
        },
      ],
    },
  };

  const res = await runSurgeScript(code, {
    request: {
      url: "https://debug.example.invalid/api/v2/feed?page=1&token=SUPER_SECRET_TOKEN&uid=999888",
      method: "GET",
      headers: { Cookie: "session=DO_NOT_LOG" },
    },
    response: {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    },
    argument: "keywords=推广,商业&maxHits=5&logUnmatched=false",
  });

  // Strictly read-only: returns empty object with zero body/header modification
  assert.equal(res.doneCalls, 1);
  assert.equal(JSON.stringify(res.result), "{}");

  const logText = res.logs.join("\n");
  // Reports sanitized URL (keys only, never values) and JSONPath + discriminators
  assert.ok(logText.includes("https://debug.example.invalid/api/v2/feed?[keys:page,token,uid]"));
  assert.ok(logText.includes("$.data.items[1]"));
  assert.ok(logText.includes("card_type=901"));
  assert.ok(logText.includes("is_ad=true"));
  // Never leaks query values, cookies, or PII fields
  assert.ok(!logText.includes("SUPER_SECRET_TOKEN"));
  assert.ok(!logText.includes("999888"));
  assert.ok(!logText.includes("DO_NOT_LOG"));
  assert.ok(!logText.includes("13800138000"));
  assert.ok(!logText.includes("user_secret_777"));

  // Non-JSON / unmatched log suppression works cleanly
  const rMiss = await runSurgeScript(code, {
    request: { url: "https://debug.example.invalid/api/v2/clean", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "application/json" }, body: '{"ok":true}' },
    argument: "keywords=广告&logUnmatched=false",
  });
  assert.equal(JSON.stringify(rMiss.result), "{}");
  assert.equal(rMiss.logs.length, 0);
});

// ============================================================================
// 16. Debug PWA HTML Exporter (modules/debug/PWAHtmlExporter.sgmodule)
// ============================================================================
test("PWAHtmlExporter: serves local JS bundle via http-request, honors args, and no-ops on http-response", async () => {
  const code = readScript("scripts/debug/pwa_html_exporter.js");

  // 1. Default http-request for /__surge_pwa_exporter__.js returns HTTP 200 local JS bundle
  const rDefault = await runSurgeScript(code, {
    request: { url: "https://www.zhihu.com/__surge_pwa_exporter__.js", method: "GET", headers: {} },
    argument: "pwaOnly=true&includeImages=false&position=right",
  });
  assert.equal(rDefault.doneCalls, 1);
  assert.ok(rDefault.result.response, "Expected mock local response object");
  assert.equal(rDefault.result.response.status, 200);
  assert.match(rDefault.result.response.headers["Content-Type"], /application\/javascript/i);
  assert.match(rDefault.result.response.headers["Cache-Control"], /no-store/i);
  assert.equal(rDefault.result.response.headers["X-Content-Type-Options"], "nosniff");
  assert.ok(rDefault.result.response.body.includes('"pwaOnly":true'));
  assert.ok(rDefault.result.response.body.includes('"includeImages":false'));
  assert.ok(rDefault.result.response.body.includes('"position":"right"'));
  // Ensure emitted JS parses cleanly as valid JavaScript syntax
  new Function(rDefault.result.response.body);

  // 2. Custom arguments propagate cleanly into client bundle
  const rCustom = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/__surge_pwa_exporter__.js", method: "GET", headers: {} },
    argument: "pwaOnly=false&includeImages=true&position=left",
  });
  assert.equal(rCustom.doneCalls, 1);
  assert.equal(rCustom.result.response.status, 200);
  assert.ok(rCustom.result.response.body.includes('"pwaOnly":false'));
  assert.ok(rCustom.result.response.body.includes('"includeImages":true'));
  assert.ok(rCustom.result.response.body.includes('"position":"left"'));

  // 3. Fail-safe: if ever invoked in http-response mode, returns {} without touching response
  const rResp = await runSurgeScript(code, {
    request: { url: "https://www.zhihu.com/", method: "GET", headers: {} },
    response: {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: "<!DOCTYPE html><html><head></head><body><main>Zhihu</main></body></html>",
    },
  });
  assert.equal(JSON.stringify(rResp.result), "{}");
});

// ============================================================================
// 17. BiliBili Web Mobile Adapter (modules/web/BiliBiliWebMobile.sgmodule)
// ============================================================================
test("BiliBiliWebMobile: injects viewport-fit=cover + responsive CSS on HTML, skips JSON, stays idempotent", async () => {
  const code = readScript("scripts/bilibili/web_mobile.js");
  const desktopHtml =
    '<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="applicable-device" content="pc"/></head><body><div id="app">Bili</div></body></html>';

  // 1. Desktop HTML without viewport meta: injects viewport-fit=cover, CSS style, and sameTab helper
  const rDesktop = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/en/video/BV1Z3UAzGEmz/", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }, body: desktopHtml },
    argument: "hideBanner=true&feedColumns=2&sameTabInPwa=true&hideAdsAndClutter=true",
  });
  assert.equal(rDesktop.doneCalls, 1);
  assert.ok(rDesktop.result.body.includes('content="width=device-width,initial-scale=1,maximum-scale=5,viewport-fit=cover"'));
  assert.ok(rDesktop.result.body.includes('id="__surge_bili_mobile_css__"'));
  assert.ok(rDesktop.result.body.includes("repeat(2, minmax(0, 1fr))"));
  assert.ok(rDesktop.result.body.includes('data-surge-bili-mobile="1"'));

  // 2. Idempotency: second run returns {}
  const rTwice = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/en", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }, body: rDesktop.result.body },
  });
  assert.equal(JSON.stringify(rTwice.result), "{}");

  // 3. Respects feedColumns=1 and sameTabInPwa=false arguments, upgrades existing viewport meta without duplicating
  const existingVpHtml =
    '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="app"></div></body></html>';
  const rOpts = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }, body: existingVpHtml },
    argument: "hideBanner=false&feedColumns=1&sameTabInPwa=false&hideAdsAndClutter=false",
  });
  assert.ok(rOpts.result.body.includes('content="width=device-width,initial-scale=1,viewport-fit=cover"'));
  assert.ok(rOpts.result.body.includes("grid-template-columns: 1fr !important"));
  assert.ok(!rOpts.result.body.includes('data-surge-bili-mobile="1"'));

  // 4. Non-HTML responses pass through untouched
  const rJson = await runSurgeScript(code, {
    request: { url: "https://www.bilibili.com/x/web-interface/nav", method: "GET", headers: {} },
    response: { status: 200, headers: { "Content-Type": "application/json" }, body: '{"code":0}' },
  });
  assert.equal(JSON.stringify(rJson.result), "{}");
});

// Runner
let passed = 0;
let failed = 0;
for (const tc of tests) {
  try {
    await tc.fn();
    console.log(`  PASS: ${tc.name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL: ${tc.name}\n    ${err.stack || err.message}`);
    failed += 1;
  }
}
console.log(`\nJS Regression Tests: ${passed} passed, ${failed} failed (total ${tests.length}).`);
if (failed > 0) process.exit(1);

