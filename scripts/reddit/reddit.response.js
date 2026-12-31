/**
 * Reddit App GraphQL 响应去广告与增强脚本（Surge 本地维护合并版）
 *
 * 合并自 2025-2026 社区规则与抓包分析（xream / QingRex / isinglever / ushineko / adobo / justyura / level3tjg）：
 *   1. 全信息流与搜索去广告：移除 `AdPost`、`isAdPost`、`isCreatedFromAdsUi`、`isPromoted`、
 *      含 `adPayload` 的 SDUI `CellGroup`、以及 `cells` / `crosspostCells` 中的 11 类新版广告卡片
 *      （涵盖首页 HomeV3、版块 SubredditV3、Popular/All/CustomFeed、帖子详情批量查询与搜索热榜推广）
 *   2. 帖子详情与评论区去广告：清空 `commentsPageAds`、`commentTreeAds`、`pdpCommentsAds`（兼容数组与
 *      `{ adPosts: [...] }` 对象结构），并将 `nextCommentsPageAdEligibility` 设为 `NOT_ELIGIBLE_AD_LOAD`
 *   3. 分页游标修复：当信息流末尾元素因广告/过滤被移除时，自动修正 `pageInfo.endCursor`
 *      （优先使用剩余末尾 edge 的 `cursor`，其次校验并重算 Base64 `groupId`），避免无限滚动卡顿或断页
 *   4. 可选解除 NSFW 提示与模糊（默认开启）：处理 `isNsfw` / `isNsfwMediaBlocked` / `isNsfwContentShown`
 *   5. 可选隐藏底部 Games 标签实验与游戏推荐卡片（默认开启）：过滤 `ios_devvit_games_bottom_nav` 与 `dev_platform`
 *   6. 可选隐藏非订阅信息流推荐卡片（默认关闭）：保留 Popular 原生内容，仅在开启时过滤推荐卡片
 *
 * 安全保证：纯本地 JSON 过滤，零外部网络请求、零持久化读写、零弹窗通知；非 JSON 或 /v2p 响应直接原样放行。
 */

(() => {
  "use strict";

  const AD_CELL_TYPENAMES = new Set([
    "AdBrandLiftStudyCell",
    "AdFreeFormCell",
    "AdGalleryCell",
    "AdLlmPostSuggestionsCell",
    "AdMetadataCell",
    "AdPromotedCommunityPostCell",
    "AdSpotlightVideoCell",
    "AdSupplementaryTextCell",
    "AppInstallCallToActionCell",
    "CallToActionCell",
    "MerchandisingUnitCell",
  ]);

  const GAMES_TAB_EXPERIMENT = "ios_devvit_games_bottom_nav";
  const GAMES_REC_TYPE_ID = "dev_platform";
  const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const V2P_PATH_RE = /\/v2p(?:\/|\?|$)/i;

  function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function parseBool(val, fallback) {
    if (val === "true" || val === "1") return true;
    if (val === "false" || val === "0") return false;
    return fallback;
  }

  function parseArgs(raw) {
    const args = {
      unblockNsfw: true,
      hideGames: true,
      hideRecommendations: false,
    };
    if (typeof raw !== "string" || !raw) return args;
    const trimmed = raw.trim().replace(/^["']|["']$/g, "");
    const parts = trimmed.split("&");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      let val = part.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (val.indexOf("%") !== -1) {
        try {
          val = decodeURIComponent(val);
        } catch (_) {}
      }
      const low = val.toLowerCase();
      if (key === "unblockNsfw") args.unblockNsfw = parseBool(low, true);
      else if (key === "hideGames") args.hideGames = parseBool(low, true);
      else if (key === "hideRecommendations") args.hideRecommendations = parseBool(low, false);
    }
    return args;
  }

  function getHeaderCaseInsensitive(headers, targetLower) {
    if (!isPlainObject(headers)) return "";
    for (const k in headers) {
      if (k.toLowerCase() === targetLower) {
        return String(headers[k] || "");
      }
    }
    return "";
  }

  function firstNonWsCharCode(str) {
    const len = str.length;
    for (let i = 0; i < len; i++) {
      const c = str.charCodeAt(i);
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 0xfeff) {
        return c;
      }
    }
    return -1;
  }

  function base64EncodeAscii(str) {
    if (typeof str !== "string" || !str) return null;
    let out = "";
    const len = str.length;
    for (let i = 0; i < len; i += 3) {
      const b0 = str.charCodeAt(i);
      if (b0 > 0xff) return null;
      const has1 = i + 1 < len;
      const has2 = i + 2 < len;
      const b1 = has1 ? str.charCodeAt(i + 1) : 0;
      const b2 = has2 ? str.charCodeAt(i + 2) : 0;
      if (b1 > 0xff || b2 > 0xff) return null;

      out += B64_ALPHABET[(b0 >> 2) & 0x3f];
      out += B64_ALPHABET[((b0 & 0x03) << 4) | ((b1 >> 4) & 0x0f)];
      out += has1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 >> 6) & 0x03)] : "=";
      out += has2 ? B64_ALPHABET[b2 & 0x3f] : "=";
    }
    return out;
  }

  function cellsContainAd(cells) {
    if (!Array.isArray(cells)) return false;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (!cell || typeof cell !== "object") continue;
      if (
        AD_CELL_TYPENAMES.has(cell.__typename) ||
        cell.isAdPost === true ||
        cell.isCreatedFromAdsUi === true
      ) {
        return true;
      }
    }
    return false;
  }

  function isAdNode(node) {
    if (
      node.__typename === "AdPost" ||
      node.isAdPost === true ||
      node.isCreatedFromAdsUi === true ||
      node.isPromoted === true
    ) {
      return true;
    }
    const ap = node.adPayload;
    if (ap !== null && typeof ap === "object" && !Array.isArray(ap)) return true;
    if (node.cells !== undefined && cellsContainAd(node.cells)) return true;
    if (node.crosspostCells !== undefined && cellsContainAd(node.crosspostCells)) return true;
    return false;
  }

  function getRecommendationContext(node) {
    const grc = node.groupRecommendationContext;
    if (grc !== null && typeof grc === "object" && !Array.isArray(grc)) return grc;
    const rc = node.recommendationContext;
    if (rc !== null && typeof rc === "object" && !Array.isArray(rc)) return rc;
    return null;
  }

  function shouldDropNode(node, hideGames, hideRecommendations) {
    if (isAdNode(node)) return true;
    if (hideGames || hideRecommendations) {
      const ctx = getRecommendationContext(node);
      if (ctx) {
        const typeId = typeof ctx.typeIdentifier === "string" ? ctx.typeIdentifier : "";
        if (hideGames && typeId.toLowerCase() === GAMES_REC_TYPE_ID) {
          return true;
        }
        if (hideRecommendations) {
          const typeName = typeof ctx.typeName === "string" ? ctx.typeName : "";
          if (
            !(
              ctx.isContextHidden === true &&
              (typeName === "PopularRecommendationContext" ||
                typeId.indexOf("global_popular") === 0)
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function shouldDropItem(item, hideGames, hideRecommendations) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return false;
    if (shouldDropNode(item, hideGames, hideRecommendations)) return true;
    const inner = item.node;
    if (inner !== null && typeof inner === "object" && !Array.isArray(inner)) {
      return shouldDropNode(inner, hideGames, hideRecommendations);
    }
    return false;
  }

  function repairEndCursor(container, origLast, keptEdges) {
    const pageInfo = container.pageInfo;
    if (!isPlainObject(pageInfo)) return;
    const currentCursor = pageInfo.endCursor;
    if (typeof currentCursor !== "string" || !currentCursor) return;
    if (!keptEdges.length) return;

    // 优先使用剩余末尾 edge 自带的 cursor
    for (let i = keptEdges.length - 1; i >= 0; i--) {
      const edge = keptEdges[i];
      if (edge && typeof edge === "object" && typeof edge.cursor === "string" && edge.cursor) {
        pageInfo.endCursor = edge.cursor;
        return;
      }
    }

    // SDUI 信息流无 edge.cursor，endCursor 为末尾 node.groupId 的 Base64 编码
    const origGroupId =
      origLast &&
      typeof origLast === "object" &&
      origLast.node &&
      typeof origLast.node === "object" &&
      typeof origLast.node.groupId === "string"
        ? origLast.node.groupId
        : "";
    if (!origGroupId) return;

    const origCursorB64 = base64EncodeAscii(origGroupId);
    if (!origCursorB64 || currentCursor !== origCursorB64) return;

    for (let i = keptEdges.length - 1; i >= 0; i--) {
      const edge = keptEdges[i];
      const gid =
        edge &&
        typeof edge === "object" &&
        edge.node &&
        typeof edge.node === "object" &&
        typeof edge.node.groupId === "string"
          ? edge.node.groupId
          : "";
      if (!gid) continue;
      const nextCursorB64 = base64EncodeAscii(gid);
      if (nextCursorB64) {
        pageInfo.endCursor = nextCursorB64;
      }
      return;
    }
  }

  function processPayload(root, args) {
    let modified = false;
    const unblockNsfw = args.unblockNsfw;
    const hideGames = args.hideGames;
    const hideRecommendations = args.hideRecommendations;

    function cleanOneAdContainer(obj, key) {
      const val = obj[key];
      if (Array.isArray(val)) {
        if (val.length > 0) {
          obj[key] = [];
          modified = true;
        }
      } else if (val !== null && typeof val === "object") {
        if (Array.isArray(val.adPosts) && val.adPosts.length > 0) {
          val.adPosts = [];
          modified = true;
        }
        if (Array.isArray(val.edges) && val.edges.length > 0) {
          val.edges = [];
          modified = true;
        }
        if (
          typeof val.nextCommentsPageAdEligibility === "string" &&
          val.nextCommentsPageAdEligibility !== "NOT_ELIGIBLE_AD_LOAD"
        ) {
          val.nextCommentsPageAdEligibility = "NOT_ELIGIBLE_AD_LOAD";
          modified = true;
        }
      }
    }

    function filterArrayInPlace(arr) {
      let writeIdx = 0;
      let dropped = false;
      const len = arr.length;
      for (let i = 0; i < len; i++) {
        const item = arr[i];
        if (shouldDropItem(item, hideGames, hideRecommendations)) {
          dropped = true;
          continue;
        }
        if (dropped) arr[writeIdx] = item;
        writeIdx++;
      }
      if (dropped) {
        arr.length = writeIdx;
        modified = true;
      }
      for (let i = 0; i < writeIdx; i++) {
        const el = arr[i];
        if (el !== null && typeof el === "object") {
          walk(el);
        }
      }
    }

    function walk(val) {
      if (Array.isArray(val)) {
        filterArrayInPlace(val);
        return;
      }

      // 1. 解除 NSFW 确认弹窗与媒体模糊提示
      if (unblockNsfw) {
        if (val.isNsfw === true) {
          val.isNsfw = false;
          modified = true;
        }
        if (val.isNsfwMediaBlocked === true) {
          val.isNsfwMediaBlocked = false;
          modified = true;
        }
        if (val.isNsfwContentShown === false) {
          val.isNsfwContentShown = true;
          modified = true;
        }
      }

      // 2. 清空评论页 / 帖子详情广告容器（直接属性探测，零数组循环与 hasOwn 开销）
      if (val.commentsPageAds !== undefined) cleanOneAdContainer(val, "commentsPageAds");
      if (val.commentTreeAds !== undefined) cleanOneAdContainer(val, "commentTreeAds");
      if (val.pdpCommentsAds !== undefined) cleanOneAdContainer(val, "pdpCommentsAds");

      // 3. 隐藏底部 Games（Devvit 游戏）标签页实验
      if (hideGames && Array.isArray(val.experimentVariants)) {
        const variants = val.experimentVariants;
        let keptVariants = null;
        for (let i = 0; i < variants.length; i++) {
          const v = variants[i];
          if (
            v &&
            typeof v === "object" &&
            (v.experimentName === GAMES_TAB_EXPERIMENT || v.name === GAMES_TAB_EXPERIMENT)
          ) {
            if (!keptVariants) keptVariants = variants.slice(0, i);
            modified = true;
            continue;
          }
          if (keptVariants) keptVariants.push(v);
        }
        if (keptVariants) {
          val.experimentVariants = keptVariants;
        }
      }

      // 4. 可选清空顶层 recommendations 推荐列表
      if (
        hideRecommendations &&
        Array.isArray(val.recommendations) &&
        val.recommendations.length > 0
      ) {
        val.recommendations = [];
        modified = true;
      }

      // 5. 过滤 edges 并在末尾被移除时修复 pageInfo.endCursor
      let handledEdges = false;
      const origEdges = val.edges;
      if (Array.isArray(origEdges) && origEdges.length > 0) {
        handledEdges = true;
        const origLen = origEdges.length;
        const origLast = origEdges[origLen - 1];
        let keptEdges = null;
        for (let i = 0; i < origLen; i++) {
          const edge = origEdges[i];
          if (shouldDropItem(edge, hideGames, hideRecommendations)) {
            if (!keptEdges) keptEdges = origEdges.slice(0, i);
            continue;
          }
          if (keptEdges) keptEdges.push(edge);
        }
        const finalEdges = keptEdges || origEdges;
        if (keptEdges) {
          modified = true;
          val.edges = keptEdges;
          if (keptEdges.length > 0 && keptEdges[keptEdges.length - 1] !== origLast) {
            repairEndCursor(val, origLast, keptEdges);
          }
        }
        for (let i = 0; i < finalEdges.length; i++) {
          const el = finalEdges[i];
          if (el !== null && typeof el === "object") {
            walk(el);
          }
        }
      }

      // 6. 递归遍历其余子字段（for..in 避免每个节点分配 Object.keys 数组）
      for (const k in val) {
        if (handledEdges && k === "edges") continue;
        if (hideGames && k === "experimentVariants") continue;
        if (k === "pageInfo") continue;
        if (!unblockNsfw && (k === "cells" || k === "crosspostCells")) continue;
        const child = val[k];
        if (child !== null && typeof child === "object") {
          walk(child);
        }
      }
    }

    if (root !== null && typeof root === "object") {
      walk(root);
    }
    return modified;
  }

  const RAW_AD_MARKER_RE =
    /AdPost|"isAdPost"\s*:\s*true|"isCreatedFromAdsUi"\s*:\s*true|"isPromoted"\s*:\s*true|"adPayload"\s*:\s*\{|"(?:commentsPageAds|commentTreeAds|pdpCommentsAds)"\s*:\s*(?:\[\s*[^\]]|\{\s*[^}])|AdBrandLiftStudyCell|AdFreeFormCell|AdGalleryCell|AdLlmPostSuggestionsCell|AdMetadataCell|AdPromotedCommunityPostCell|AdSpotlightVideoCell|AdSupplementaryTextCell|AppInstallCallToActionCell|CallToActionCell|MerchandisingUnitCell/;
  const RAW_NSFW_MARKER_RE =
    /"isNsfw"\s*:\s*true|"isNsfwMediaBlocked"\s*:\s*true|"isNsfwContentShown"\s*:\s*false/;
  const RAW_GAMES_MARKER_RE = /ios_devvit_games_bottom_nav|dev_platform/i;
  const RAW_REC_MARKER_RE = /RecommendationContext|recommendationContext|"recommendations"\s*:\s*\[\s*[^\]]/;

  function hasAnyRelevantMarker(body, args) {
    if (RAW_AD_MARKER_RE.test(body)) return true;
    if (args.unblockNsfw && RAW_NSFW_MARKER_RE.test(body)) return true;
    if (args.hideGames && RAW_GAMES_MARKER_RE.test(body)) return true;
    if (args.hideRecommendations && RAW_REC_MARKER_RE.test(body)) return true;
    return false;
  }

  try {
    if (typeof $response === "undefined" || !$response || !$response.body) {
      return $done({});
    }

    const reqUrl =
      typeof $request !== "undefined" && $request && typeof $request.url === "string"
        ? $request.url
        : "";
    if (reqUrl && V2P_PATH_RE.test(reqUrl)) {
      return $done({});
    }

    const contentType = getHeaderCaseInsensitive($response.headers, "content-type").toLowerCase();
    if (contentType && contentType.indexOf("json") === -1) {
      return $done({});
    }

    const body = $response.body;
    if (typeof body !== "string" || !body) {
      return $done({});
    }

    const firstChar = firstNonWsCharCode(body);
    if (firstChar !== 123 && firstChar !== 91) {
      return $done({});
    }

    const args = parseArgs(typeof $argument === "undefined" ? "" : $argument);
    if (!hasAnyRelevantMarker(body, args)) {
      return $done({});
    }

    let doc;
    try {
      doc = JSON.parse(body);
    } catch (_) {
      return $done({});
    }

    const modified = processPayload(doc, args);
    if (!modified) {
      return $done({});
    }

    return $done({ body: JSON.stringify(doc) });
  } catch (err) {
    console.log("[reddit.response] " + (err && err.message ? err.message : err));
    return $done({});
  }
})();
