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
 * 安全保证：纯本地 JSON 过滤，零外部网络请求、零持久化读写、零弹窗通知；非 JSON 响应直接原样放行。
 */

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

const AD_CONTAINER_KEYS = [
  "commentsPageAds",
  "commentTreeAds",
  "pdpCommentsAds",
];

const NODE_CELL_KEYS = ["cells", "crosspostCells"];
const GAMES_TAB_EXPERIMENT = "ios_devvit_games_bottom_nav";
const GAMES_REC_TYPE_ID = "dev_platform";
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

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
    try {
      val = decodeURIComponent(val);
    } catch (_) {}
    const low = val.toLowerCase();
    if (key === "unblockNsfw") args.unblockNsfw = parseBool(low, true);
    else if (key === "hideGames") args.hideGames = parseBool(low, true);
    else if (key === "hideRecommendations") args.hideRecommendations = parseBool(low, false);
  }
  return args;
}

function getHeaderCaseInsensitive(headers, targetLower) {
  if (!isPlainObject(headers)) return "";
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === targetLower) {
      return String(headers[keys[i]] || "");
    }
  }
  return "";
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

function hasAdCell(node) {
  for (let k = 0; k < NODE_CELL_KEYS.length; k++) {
    const cells = node[NODE_CELL_KEYS[k]];
    if (!Array.isArray(cells)) continue;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (!isPlainObject(cell)) continue;
      if (
        AD_CELL_TYPENAMES.has(cell.__typename) ||
        cell.isAdPost === true ||
        cell.isCreatedFromAdsUi === true
      ) {
        return true;
      }
    }
  }
  return false;
}

function isAdNode(node) {
  if (!isPlainObject(node)) return false;
  if (
    node.__typename === "AdPost" ||
    node.isAdPost === true ||
    node.isCreatedFromAdsUi === true ||
    node.isPromoted === true
  ) {
    return true;
  }
  if (isPlainObject(node.adPayload)) return true;
  return hasAdCell(node);
}

function getRecommendationContext(node) {
  if (!isPlainObject(node)) return null;
  if (isPlainObject(node.groupRecommendationContext)) {
    return node.groupRecommendationContext;
  }
  if (isPlainObject(node.recommendationContext)) {
    return node.recommendationContext;
  }
  return null;
}

function isGameRecommendationNode(node) {
  const ctx = getRecommendationContext(node);
  if (!ctx) return false;
  return (
    typeof ctx.typeIdentifier === "string" &&
    ctx.typeIdentifier.toLowerCase() === GAMES_REC_TYPE_ID
  );
}

function isFeedRecommendationNode(node) {
  const ctx = getRecommendationContext(node);
  if (!ctx) return false;
  const typeName = typeof ctx.typeName === "string" ? ctx.typeName : "";
  const typeId = typeof ctx.typeIdentifier === "string" ? ctx.typeIdentifier : "";
  const isHidden = ctx.isContextHidden === true;
  if (
    isHidden &&
    (typeName === "PopularRecommendationContext" ||
      typeId.indexOf("global_popular") === 0)
  ) {
    return false;
  }
  return true;
}

function shouldDropNode(node, args) {
  if (!isPlainObject(node)) return false;
  if (isAdNode(node)) return true;
  if (args.hideGames && isGameRecommendationNode(node)) return true;
  if (args.hideRecommendations && isFeedRecommendationNode(node)) return true;
  return false;
}

function shouldDropItem(item, args) {
  if (!isPlainObject(item)) return false;
  if (shouldDropNode(item, args)) return true;
  if (isPlainObject(item.node) && shouldDropNode(item.node, args)) return true;
  return false;
}

function repairEndCursor(container, origLast, keptEdges) {
  if (!isPlainObject(container.pageInfo)) return;
  const currentCursor = container.pageInfo.endCursor;
  if (typeof currentCursor !== "string" || !currentCursor) return;
  if (!keptEdges.length) return;

  // 优先使用剩余末尾 edge 自带的 cursor
  for (let i = keptEdges.length - 1; i >= 0; i--) {
    const edge = keptEdges[i];
    if (isPlainObject(edge) && typeof edge.cursor === "string" && edge.cursor) {
      container.pageInfo.endCursor = edge.cursor;
      return;
    }
  }

  // SDUI 信息流无 edge.cursor，endCursor 为末尾 node.groupId 的 Base64 编码
  const origGroupId =
    isPlainObject(origLast) &&
    isPlainObject(origLast.node) &&
    typeof origLast.node.groupId === "string"
      ? origLast.node.groupId
      : "";
  if (!origGroupId) return;

  const origCursorB64 = base64EncodeAscii(origGroupId);
  if (!origCursorB64 || currentCursor !== origCursorB64) return;

  for (let i = keptEdges.length - 1; i >= 0; i--) {
    const edge = keptEdges[i];
    const gid =
      isPlainObject(edge) &&
      isPlainObject(edge.node) &&
      typeof edge.node.groupId === "string"
        ? edge.node.groupId
        : "";
    if (!gid) continue;
    const nextCursorB64 = base64EncodeAscii(gid);
    if (nextCursorB64) {
      container.pageInfo.endCursor = nextCursorB64;
    }
    return;
  }
}

function processPayload(root, args) {
  let modified = false;

  function cleanAdContainers(obj) {
    for (let i = 0; i < AD_CONTAINER_KEYS.length; i++) {
      const key = AD_CONTAINER_KEYS[i];
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (Array.isArray(val)) {
        if (val.length > 0) {
          obj[key] = [];
          modified = true;
        }
      } else if (isPlainObject(val)) {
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
  }

  function filterArrayInPlace(arr) {
    let writeIdx = 0;
    let dropped = false;
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (shouldDropItem(item, args)) {
        dropped = true;
        continue;
      }
      arr[writeIdx++] = item;
    }
    if (dropped) {
      arr.length = writeIdx;
      modified = true;
    }
    for (let i = 0; i < arr.length; i++) {
      walk(arr[i]);
    }
  }

  function walk(val) {
    if (Array.isArray(val)) {
      filterArrayInPlace(val);
      return;
    }
    if (!isPlainObject(val)) return;

    // 1. 解除 NSFW 确认弹窗与媒体模糊提示
    if (args.unblockNsfw) {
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

    // 2. 清空评论页 / 帖子详情广告容器
    cleanAdContainers(val);

    // 3. 隐藏底部 Games（Devvit 游戏）标签页实验
    if (args.hideGames && Array.isArray(val.experimentVariants)) {
      const variants = val.experimentVariants;
      const keptVariants = [];
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        if (
          isPlainObject(v) &&
          (v.experimentName === GAMES_TAB_EXPERIMENT ||
            v.name === GAMES_TAB_EXPERIMENT)
        ) {
          modified = true;
          continue;
        }
        keptVariants.push(v);
      }
      if (keptVariants.length !== variants.length) {
        val.experimentVariants = keptVariants;
      }
    }

    // 4. 可选清空顶层 recommendations 推荐列表
    if (
      args.hideRecommendations &&
      Array.isArray(val.recommendations) &&
      val.recommendations.length > 0
    ) {
      val.recommendations = [];
      modified = true;
    }

    // 5. 过滤 edges 并在末尾被移除时修复 pageInfo.endCursor
    let handledEdges = false;
    if (Array.isArray(val.edges) && val.edges.length > 0) {
      handledEdges = true;
      const origEdges = val.edges;
      const origLast = origEdges[origEdges.length - 1];
      const keptEdges = [];
      for (let i = 0; i < origEdges.length; i++) {
        const edge = origEdges[i];
        if (shouldDropItem(edge, args)) {
          continue;
        }
        keptEdges.push(edge);
      }
      if (keptEdges.length !== origEdges.length) {
        modified = true;
        val.edges = keptEdges;
        if (
          keptEdges.length > 0 &&
          keptEdges[keptEdges.length - 1] !== origLast
        ) {
          repairEndCursor(val, origLast, keptEdges);
        }
      }
      for (let i = 0; i < val.edges.length; i++) {
        walk(val.edges[i]);
      }
    }

    // 6. 递归遍历其余子字段
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (handledEdges && k === "edges") continue;
      if (k === "experimentVariants" && args.hideGames) continue;
      const child = val[k];
      if (child !== null && typeof child === "object") {
        walk(child);
      }
    }
  }

  walk(root);
  return modified;
}

(function main() {
  try {
    if (typeof $response === "undefined" || !$response || !$response.body) {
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

    const trimmed = body.trimStart();
    if (!trimmed || (trimmed.charCodeAt(0) !== 123 && trimmed.charCodeAt(0) !== 91)) {
      return $done({});
    }

    let doc;
    try {
      doc = JSON.parse(body);
    } catch (_) {
      return $done({});
    }

    const args = parseArgs(typeof $argument === "undefined" ? "" : $argument);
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
