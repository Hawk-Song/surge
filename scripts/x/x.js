/**
 * X (Twitter) 网页版综合去广告与内容净化脚本（本地维护增强版）
 *
 * 合并自开源社区 2026 最新实践并适配 Surge 6：
 * - nnkk000023/X-loon：全量 GraphQL/REST 指令净化、推广推文/趋势/视频前贴片（VMAP/preroll）清理、会员/Grok 弹窗拦截与游标严格保护
 * - devchristian1337/loon-plugins：真实流量验证的多卡片广告轮播（Carousel）拦截、消息提示净化与零改写直通
 * - fmz200/wool_scripts & zirawell/R-Store：首页/详情页嵌套回复广告清理与独立广告域名覆盖
 * - justyura/surge-modules：通用多字段 promoted 识别、TweetWithVisibilityResults 拆包与仅剩翻页游标的空模块自动移除
 * - Saganaki22/AgebypassX：可选本地敏感媒体遮罩与年龄限制插屏清理（纯 JSON 字段处理，无主动请求）
 *
 * 安全保证：纯本地 JSON 过滤，0 外部网络请求，0 本地存储读写，无动态代码执行，无凭据访问。
 */

(() => {
  "use strict";

  const DEFAULT_CONFIG = {
    removeUpsell: true,
    removeRecommendations: false,
    removeAdCarousels: true,
    unlockSensitiveMedia: false,
    debugLog: false,
  };

  const MAX_WALK_DEPTH = 28;

  const PROMOTED_KEYS = [
    "promotedMetadata",
    "promoted_metadata",
    "promotedContent",
    "promoted_content",
    "tweetPromotedMetadata",
    "promotedTrendMetadata",
    "promoted_trend_metadata",
    "advertiser_results",
  ];

  const VIDEO_AD_KEYS = [
    "vmapUrl",
    "vmap_url",
    "dynamic_ads",
    "preroll",
    "preroll_metadata",
    "ads_info",
  ];

  const RECOMMENDATION_INJECTION_TYPES = {
    WhoToFollow: true,
    WhoToSubscribe: true,
    TopicFollowPrompt: true,
    RankedOrganicProduct: true,
  };

  const PROMOTED_ENTRY_ID_RE =
    /^(?:promoted[-_]?tweet|promoted[-_]|tweet-promoted|promoted-trend|trend-promoted)|(?:^|-)promoted(?:[-_]|$)/i;
  const PROMOTED_TREND_ID_RE = /^(?:promoted[-_]trend|trend[-_]promoted)(?:[-_]|$)/i;
  const UPSELL_ENTRY_ID_RE =
    /^(?:premium-upsell|verified-upsell|blue-upsell|grok-upsell|superfollows|creator-subscriptions|subscribe-upsell)/i;
  const UPSELL_TEXT_RE = /premium|subscribe|verified|grok|blue|upsell|superfollow/i;
  const RECOMMENDATION_ENTRY_ID_RE =
    /^(?:who-to-follow|whotofollow|who-to-subscribe|connect-module|topics-module|topic-follow-prompt|communities-to-join|lists-to-follow|creator-subscriptions)(?:[-_]|$)/i;
  const MESSAGE_PROMPT_ID_RE = /^(?:message[-_]?prompt|messages-)/i;
  const CURSOR_ID_RE = /^(?:cursor[-_])|(?:[-_]cursor[-_])/i;

  function isPlainObject(val) {
    return val !== null && typeof val === "object" && !Array.isArray(val);
  }

  function hasOwn(obj, key) {
    return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function parseBool(val, fallback) {
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val !== 0;
    if (typeof val !== "string") return fallback;
    const s = val.trim().toLowerCase();
    if (!s || (s.startsWith("{{{") && s.endsWith("}}}"))) return fallback;
    if (s === "true" || s === "1" || s === "on" || s === "yes") return true;
    if (s === "false" || s === "0" || s === "off" || s === "no") return false;
    return fallback;
  }

  function parseArgs(rawArg) {
    const cfg = {
      removeUpsell: DEFAULT_CONFIG.removeUpsell,
      removeRecommendations: DEFAULT_CONFIG.removeRecommendations,
      removeAdCarousels: DEFAULT_CONFIG.removeAdCarousels,
      unlockSensitiveMedia: DEFAULT_CONFIG.unlockSensitiveMedia,
      debugLog: DEFAULT_CONFIG.debugLog,
    };

    if (rawArg === null || typeof rawArg === "undefined") return cfg;

    let source = null;
    if (typeof rawArg === "object") {
      source = rawArg;
    } else if (typeof rawArg === "string") {
      const trimmed = rawArg.trim();
      if (!trimmed) return cfg;
      if (trimmed.charAt(0) === "{") {
        try {
          source = JSON.parse(trimmed);
        } catch (_) {
          source = null;
        }
      } else {
        source = {};
        const pairs = trimmed.split("&");
        for (let i = 0; i < pairs.length; i++) {
          const part = pairs[i];
          const eqIdx = part.indexOf("=");
          if (eqIdx <= 0) continue;
          let k = part.slice(0, eqIdx).trim();
          let v = part.slice(eqIdx + 1).trim();
          try {
            k = decodeURIComponent(k);
          } catch (_) {}
          try {
            v = decodeURIComponent(v);
          } catch (_) {}
          source[k] = v.replace(/^"|"$/g, "");
        }
      }
    }

    if (isPlainObject(source)) {
      cfg.removeUpsell = parseBool(
        hasOwn(source, "removeUpsell") ? source.removeUpsell : source.remove_upsell,
        cfg.removeUpsell
      );
      cfg.removeRecommendations = parseBool(
        hasOwn(source, "removeRecommendations")
          ? source.removeRecommendations
          : hasOwn(source, "remove_recommendations")
            ? source.remove_recommendations
            : source.remove_who_to_follow,
        cfg.removeRecommendations
      );
      cfg.removeAdCarousels = parseBool(
        hasOwn(source, "removeAdCarousels")
          ? source.removeAdCarousels
          : source.remove_ad_carousels,
        cfg.removeAdCarousels
      );
      cfg.unlockSensitiveMedia = parseBool(
        hasOwn(source, "unlockSensitiveMedia")
          ? source.unlockSensitiveMedia
          : source.unlock_sensitive_media,
        cfg.unlockSensitiveMedia
      );
      cfg.debugLog = parseBool(
        hasOwn(source, "debugLog")
          ? source.debugLog
          : hasOwn(source, "debug_log")
            ? source.debug_log
            : source.debug,
        cfg.debugLog
      );
    }

    return cfg;
  }

  function getHeaderCaseInsensitive(headers, targetName) {
    if (!isPlainObject(headers)) return "";
    const target = targetName.toLowerCase();
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === target) {
        return String(headers[keys[i]] || "");
      }
    }
    return "";
  }

  function bodyToString(body) {
    if (body === null || typeof body === "undefined") return "";
    if (typeof body === "string") return body;
    if (typeof TextDecoder === "function" && ArrayBuffer.isView(body)) {
      try {
        return new TextDecoder("utf-8").decode(body);
      } catch (_) {
        return "";
      }
    }
    return "";
  }

  function getEntryContainer(entry) {
    if (!isPlainObject(entry)) return null;
    if (isPlainObject(entry.content)) return entry.content;
    if (isPlainObject(entry.item)) return entry.item;
    return null;
  }

  function getItemContent(container) {
    if (!isPlainObject(container)) return null;
    if (isPlainObject(container.itemContent)) return container.itemContent;
    if (isPlainObject(container.content)) return container.content;
    if (isPlainObject(container.item) && isPlainObject(container.item.content)) {
      return container.item.content;
    }
    return null;
  }

  function extractText(val) {
    if (typeof val === "string") return val;
    if (isPlainObject(val) && typeof val.text === "string") return val.text;
    return "";
  }

  function isCursorEntry(entry) {
    if (!isPlainObject(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (CURSOR_ID_RE.test(entryId)) return true;

    const container = getEntryContainer(entry);
    if (!container) return false;
    if (
      container.__typename === "TimelineTimelineCursor" ||
      container.entryType === "TimelineTimelineCursor" ||
      container.itemType === "TimelineTimelineCursor"
    ) {
      return true;
    }
    if (isPlainObject(container.operation) && container.operation.cursor) {
      return true;
    }
    const itemContent = getItemContent(container);
    if (
      itemContent &&
      (itemContent.__typename === "TimelineTimelineCursor" ||
        itemContent.itemType === "TimelineTimelineCursor" ||
        isPlainObject(itemContent.cursor))
    ) {
      return true;
    }
    return false;
  }

  function hasPromotedClientEvent(clientEventInfo) {
    if (!isPlainObject(clientEventInfo)) return false;
    if (
      typeof clientEventInfo.component === "string" &&
      /promoted|ad_slot/i.test(clientEventInfo.component)
    ) {
      return true;
    }
    if (
      isPlainObject(clientEventInfo.details) &&
      isPlainObject(clientEventInfo.details.timelinesDetails) &&
      typeof clientEventInfo.details.timelinesDetails.injectionType === "string" &&
      /promoted|advert/i.test(clientEventInfo.details.timelinesDetails.injectionType)
    ) {
      return true;
    }
    return false;
  }

  function hasPromotedSignal(obj) {
    if (!isPlainObject(obj)) return false;
    for (let i = 0; i < PROMOTED_KEYS.length; i++) {
      const k = PROMOTED_KEYS[i];
      if (hasOwn(obj, k) && obj[k]) return true;
    }
    if (
      obj.ad_id &&
      (obj.impression_id ||
        obj.disclosure_type ||
        obj.ad_metadata ||
        obj.creative_id ||
        obj.is_promoted ||
        /promoted|ad/i.test(String(obj.type || obj.__typename || "")))
    ) {
      return true;
    }
    if (hasPromotedClientEvent(obj.clientEventInfo)) return true;
    return false;
  }

  function isPromotedTrendEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (PROMOTED_TREND_ID_RE.test(entryId)) return true;

    const container = getEntryContainer(entry);
    const itemContent = getItemContent(container);
    const candidates = [container, itemContent];

    if (itemContent && isPlainObject(itemContent.trend)) {
      candidates.push(itemContent.trend);
    }
    if (container && isPlainObject(container.item) && isPlainObject(container.item.content)) {
      candidates.push(container.item.content);
      if (isPlainObject(container.item.content.trend)) {
        candidates.push(container.item.content.trend);
      }
    }

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!isPlainObject(c)) continue;
      if (
        c.__typename === "TimelineTrend" ||
        c.itemType === "TimelineTrend" ||
        isPlainObject(c.trend_metadata) ||
        c.promotedTrendMetadata ||
        c.promoted_trend_metadata
      ) {
        if (hasPromotedSignal(c)) return true;
      }
    }
    return false;
  }

  function isPromotedTweetEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (PROMOTED_ENTRY_ID_RE.test(entryId)) return true;

    if (hasPromotedClientEvent(entry.clientEventInfo)) return true;

    const container = getEntryContainer(entry);
    if (hasPromotedSignal(container)) return true;

    const itemContent = getItemContent(container);
    if (hasPromotedSignal(itemContent)) return true;

    if (itemContent) {
      let tweetResult = isPlainObject(itemContent.tweet_results)
        ? itemContent.tweet_results.result
        : null;
      for (let depth = 0; depth < 3 && isPlainObject(tweetResult); depth++) {
        if (hasPromotedSignal(tweetResult)) return true;
        tweetResult = isPlainObject(tweetResult.tweet) ? tweetResult.tweet : null;
      }
      if (hasPromotedSignal(itemContent.tweet)) return true;
    }

    if (container && isPlainObject(container.item) && isPlainObject(container.item.content)) {
      if (hasPromotedSignal(container.item.content)) return true;
      if (hasPromotedSignal(container.item.content.tweet)) return true;
    }

    return false;
  }

  function isAdCarouselEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    const container = getEntryContainer(entry);
    return !!(container && container.displayType === "Carousel");
  }

  function isUpsellEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (UPSELL_ENTRY_ID_RE.test(entryId)) return true;

    const container = getEntryContainer(entry);
    const itemContent = getItemContent(container);
    const candidates = [entry, container, itemContent];

    let isPrompt = MESSAGE_PROMPT_ID_RE.test(entryId);
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!isPlainObject(c)) continue;
      if (
        c.__typename === "TimelinePrompt" ||
        c.__typename === "TimelineMessagePrompt" ||
        c.itemType === "TimelinePrompt" ||
        c.itemType === "TimelineMessagePrompt"
      ) {
        isPrompt = true;
      }
    }
    if (!isPrompt) return false;

    for (let j = 0; j < candidates.length; j++) {
      const node = candidates[j];
      if (!isPlainObject(node)) continue;
      if (isPlainObject(node.clientEventInfo)) {
        if (
          typeof node.clientEventInfo.component === "string" &&
          UPSELL_TEXT_RE.test(node.clientEventInfo.component)
        ) {
          return true;
        }
        if (
          typeof node.clientEventInfo.element === "string" &&
          UPSELL_TEXT_RE.test(node.clientEventInfo.element)
        ) {
          return true;
        }
      }
      const contentNode = isPlainObject(node.content) ? node.content : node;
      const headerText = extractText(contentNode.headerText || contentNode.header);
      const bodyText = extractText(contentNode.bodyText || contentNode.body);
      if (UPSELL_TEXT_RE.test(headerText) || UPSELL_TEXT_RE.test(bodyText)) {
        return true;
      }
    }

    return false;
  }

  function isRecommendationEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (RECOMMENDATION_ENTRY_ID_RE.test(entryId)) return true;

    const container = getEntryContainer(entry);
    const itemContent = getItemContent(container);
    const nodes = [entry, container, itemContent];

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (
        isPlainObject(n) &&
        isPlainObject(n.clientEventInfo) &&
        isPlainObject(n.clientEventInfo.details) &&
        isPlainObject(n.clientEventInfo.details.timelinesDetails)
      ) {
        const inj = n.clientEventInfo.details.timelinesDetails.injectionType;
        if (typeof inj === "string" && RECOMMENDATION_INJECTION_TYPES[inj]) {
          return true;
        }
      }
    }

    return false;
  }

  function classifyAndCheckRemoval(entry, cfg, stats) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;

    if (isPromotedTrendEntry(entry)) {
      stats.promotedTrends += 1;
      stats.total += 1;
      return true;
    }
    if (isPromotedTweetEntry(entry)) {
      stats.promotedTweets += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeAdCarousels && isAdCarouselEntry(entry)) {
      stats.carousels += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeUpsell && isUpsellEntry(entry)) {
      stats.upsells += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeRecommendations && isRecommendationEntry(entry)) {
      stats.recommendations += 1;
      stats.total += 1;
      return true;
    }
    return false;
  }

  function cleanModuleItems(items, cfg, stats) {
    if (!Array.isArray(items)) return { items, removedCount: 0, nonCursorKept: 0 };
    const kept = [];
    let removedCount = 0;
    let nonCursorKept = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (classifyAndCheckRemoval(item, cfg, stats)) {
        removedCount += 1;
        continue;
      }
      kept.push(item);
      if (!isCursorEntry(item)) {
        nonCursorKept += 1;
      }
    }
    return { items: kept, removedCount, nonCursorKept };
  }

  function processEntry(entry, cfg, stats) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return true;
    if (classifyAndCheckRemoval(entry, cfg, stats)) return false;

    const container = getEntryContainer(entry);
    if (container) {
      if (Array.isArray(container.items) && container.items.length > 0) {
        const res = cleanModuleItems(container.items, cfg, stats);
        container.items = res.items;
        if (res.removedCount > 0 && res.nonCursorKept === 0) {
          stats.emptyModules += 1;
          stats.total += 1;
          return false;
        }
      }
      if (
        isPlainObject(container.timelineModule) &&
        Array.isArray(container.timelineModule.items) &&
        container.timelineModule.items.length > 0
      ) {
        const resV2 = cleanModuleItems(container.timelineModule.items, cfg, stats);
        container.timelineModule.items = resV2.items;
        if (resV2.removedCount > 0 && resV2.nonCursorKept === 0) {
          stats.emptyModules += 1;
          stats.total += 1;
          return false;
        }
      }
    }

    return true;
  }

  function filterEntriesArray(entries, cfg, stats) {
    if (!Array.isArray(entries)) return entries;
    const kept = [];
    for (let i = 0; i < entries.length; i++) {
      if (processEntry(entries[i], cfg, stats)) {
        kept.push(entries[i]);
      }
    }
    return kept;
  }

  function cleanInstructions(instructions, cfg, stats) {
    if (!Array.isArray(instructions)) return instructions;
    const keptInstructions = [];

    for (let i = 0; i < instructions.length; i++) {
      const inst = instructions[i];
      if (!isPlainObject(inst)) {
        keptInstructions.push(inst);
        continue;
      }

      let dropInstruction = false;

      if (Array.isArray(inst.entries)) {
        inst.entries = filterEntriesArray(inst.entries, cfg, stats);
      }

      if (isPlainObject(inst.addEntries) && Array.isArray(inst.addEntries.entries)) {
        inst.addEntries.entries = filterEntriesArray(inst.addEntries.entries, cfg, stats);
      }

      if (Array.isArray(inst.moduleItems)) {
        const modRes = cleanModuleItems(inst.moduleItems, cfg, stats);
        inst.moduleItems = modRes.items;
      }

      if (
        (inst.type === "TimelineReplaceEntry" || inst.type === "TimelinePinEntry") &&
        isPlainObject(inst.entry)
      ) {
        if (!processEntry(inst.entry, cfg, stats)) {
          dropInstruction = true;
        }
      }

      if (isPlainObject(inst.replaceEntry) && isPlainObject(inst.replaceEntry.entry)) {
        if (!processEntry(inst.replaceEntry.entry, cfg, stats)) {
          dropInstruction = true;
        }
      }

      if (!dropInstruction) {
        keptInstructions.push(inst);
      }
    }

    return keptInstructions;
  }

  function cleanVideoConfig(obj, stats) {
    if (!isPlainObject(obj) || !isPlainObject(obj.track)) return;
    const track = obj.track;
    for (let i = 0; i < VIDEO_AD_KEYS.length; i++) {
      const key = VIDEO_AD_KEYS[i];
      if (hasOwn(track, key) && track[key] !== null && typeof track[key] !== "undefined") {
        delete track[key];
        stats.videoAds += 1;
        stats.total += 1;
      }
      if (hasOwn(obj, key) && obj[key] !== null && typeof obj[key] !== "undefined") {
        delete obj[key];
        stats.videoAds += 1;
        stats.total += 1;
      }
    }
  }

  function cleanLegacyTrends(obj, stats) {
    if (!isPlainObject(obj) || !Array.isArray(obj.trends)) return;
    const kept = [];
    for (let i = 0; i < obj.trends.length; i++) {
      const trend = obj.trends[i];
      if (
        isPlainObject(trend) &&
        (trend.promoted_content ||
          trend.promotedMetadata ||
          trend.promoted_metadata ||
          trend.promotedTrendMetadata ||
          trend.promoted_trend_metadata)
      ) {
        stats.promotedTrends += 1;
        stats.total += 1;
        continue;
      }
      kept.push(trend);
    }
    obj.trends = kept;
  }

  function hasUsableMedia(legacy) {
    if (!isPlainObject(legacy)) return false;
    if (
      isPlainObject(legacy.extended_entities) &&
      Array.isArray(legacy.extended_entities.media) &&
      legacy.extended_entities.media.length > 0
    ) {
      return true;
    }
    if (
      isPlainObject(legacy.entities) &&
      Array.isArray(legacy.entities.media) &&
      legacy.entities.media.length > 0
    ) {
      return true;
    }
    return false;
  }

  function cleanSensitiveMediaNode(node, stats) {
    if (!isPlainObject(node)) return;

    if (hasOwn(node, "sensitive_media_warning") && node.sensitive_media_warning) {
      delete node.sensitive_media_warning;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }
    if (hasOwn(node, "blurred_image_interstitial") && node.blurred_image_interstitial) {
      delete node.blurred_image_interstitial;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    const vis = node.media_visibility_results || node.mediaVisibilityResults;
    if (isPlainObject(vis) && hasOwn(vis, "blurred_image_interstitial") && vis.blurred_image_interstitial) {
      delete vis.blurred_image_interstitial;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    if (hasOwn(node, "display_sensitive_media") && node.display_sensitive_media === false) {
      node.display_sensitive_media = true;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    if (
      isPlainObject(node.legacy) &&
      node.legacy.possibly_sensitive === true &&
      hasUsableMedia(node.legacy)
    ) {
      node.legacy.possibly_sensitive = false;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }
  }

  function walkSensitiveMedia(node, stats, visited, depth) {
    if (node === null || typeof node !== "object" || depth > MAX_WALK_DEPTH) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkSensitiveMedia(node[i], stats, visited, depth + 1);
      }
      return;
    }

    cleanSensitiveMediaNode(node, stats);

    const keys = Object.keys(node);
    for (let j = 0; j < keys.length; j++) {
      const child = node[keys[j]];
      if (child !== null && typeof child === "object") {
        walkSensitiveMedia(child, stats, visited, depth + 1);
      }
    }
  }

  function walkAndClean(node, cfg, stats, visited, depth) {
    if (node === null || typeof node !== "object" || depth > MAX_WALK_DEPTH) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkAndClean(node[i], cfg, stats, visited, depth + 1);
      }
      return;
    }

    if (Array.isArray(node.instructions)) {
      node.instructions = cleanInstructions(node.instructions, cfg, stats);
    }

    cleanVideoConfig(node, stats);
    cleanLegacyTrends(node, stats);

    const keys = Object.keys(node);
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (k === "instructions" || k === "trends") continue;
      const child = node[k];
      if (k === "entries" && Array.isArray(child)) {
        node.entries = filterEntriesArray(child, cfg, stats);
        continue;
      }
      if (child !== null && typeof child === "object") {
        walkAndClean(child, cfg, stats, visited, depth + 1);
      }
    }
  }

  function run() {
    if (typeof $response === "undefined" || !$response) {
      $done({});
      return;
    }

    const status =
      typeof $response.status === "number"
        ? $response.status
        : typeof $response.statusCode === "number"
          ? $response.statusCode
          : 200;
    if (status < 200 || status >= 300) {
      $done({});
      return;
    }

    const contentType = getHeaderCaseInsensitive($response.headers, "content-type");
    if (contentType && !/json|javascript/i.test(contentType)) {
      $done({});
      return;
    }

    const rawBody = bodyToString($response.body);
    if (!rawBody) {
      $done({});
      return;
    }

    let data;
    try {
      data = JSON.parse(rawBody);
    } catch (_) {
      $done({});
      return;
    }

    if (!isPlainObject(data)) {
      $done({});
      return;
    }
    if (Array.isArray(data.errors) && data.errors.length > 0 && !data.data) {
      $done({});
      return;
    }

    const cfg = parseArgs(typeof $argument !== "undefined" ? $argument : null);
    const stats = {
      promotedTweets: 0,
      promotedTrends: 0,
      carousels: 0,
      videoAds: 0,
      upsells: 0,
      recommendations: 0,
      emptyModules: 0,
      sensitiveUnlocked: 0,
      total: 0,
    };

    const visited =
      typeof WeakSet !== "undefined"
        ? new WeakSet()
        : { has: () => false, add: () => {} };
    walkAndClean(data, cfg, stats, visited, 0);

    if (cfg.unlockSensitiveMedia) {
      const mediaVisited =
        typeof WeakSet !== "undefined"
          ? new WeakSet()
          : { has: () => false, add: () => {} };
      walkSensitiveMedia(data, stats, mediaVisited, 0);
    }

    if (stats.total === 0) {
      $done({});
      return;
    }

    if (cfg.debugLog && typeof console !== "undefined" && typeof console.log === "function") {
      const reqUrl =
        typeof $request !== "undefined" && $request && $request.url
          ? String($request.url).split("?")[0]
          : "";
      console.log(
        "[X] " +
          reqUrl +
          " -> total=" +
          stats.total +
          " (tweets=" +
          stats.promotedTweets +
          ", trends=" +
          stats.promotedTrends +
          ", carousels=" +
          stats.carousels +
          ", video=" +
          stats.videoAds +
          ", upsell=" +
          stats.upsells +
          ", rec=" +
          stats.recommendations +
          ", emptyMod=" +
          stats.emptyModules +
          ", sensitive=" +
          stats.sensitiveUnlocked +
          ")"
      );
    }

    $done({ body: JSON.stringify(data) });
  }

  try {
    run();
  } catch (_) {
    if (typeof $done === "function") {
      $done({});
    }
  }
})();
