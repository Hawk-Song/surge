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
  const PROMOTED_COMP_RE = /promoted|ad_slot/i;
  const PROMOTED_INJ_RE = /promoted|advert/i;
  const PROMOTED_TYPE_RE = /promoted|ad/i;
  const JSON_CT_RE = /json|javascript/i;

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
    if (!s || (s.charCodeAt(0) === 123 && s.startsWith("{{{") && s.endsWith("}}}"))) return fallback;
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
      if (trimmed.charCodeAt(0) === 123) {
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
          if (k.indexOf("%") !== -1) {
            try {
              k = decodeURIComponent(k);
            } catch (_) {}
          }
          if (v.indexOf("%") !== -1) {
            try {
              v = decodeURIComponent(v);
            } catch (_) {}
          }
          if (v.length >= 2 && v.charCodeAt(0) === 34 && v.charCodeAt(v.length - 1) === 34) {
            v = v.slice(1, -1);
          }
          source[k] = v;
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
    for (const k in headers) {
      if (k.toLowerCase() === target) {
        return String(headers[k] || "");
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
    const c = entry.content;
    if (c !== null && typeof c === "object" && !Array.isArray(c)) return c;
    const it = entry.item;
    if (it !== null && typeof it === "object" && !Array.isArray(it)) return it;
    return null;
  }

  function getItemContent(container) {
    if (!container) return null;
    const ic = container.itemContent;
    if (ic !== null && typeof ic === "object" && !Array.isArray(ic)) return ic;
    const cc = container.content;
    if (cc !== null && typeof cc === "object" && !Array.isArray(cc)) return cc;
    const it = container.item;
    if (it !== null && typeof it === "object" && !Array.isArray(it)) {
      const itc = it.content;
      if (itc !== null && typeof itc === "object" && !Array.isArray(itc)) return itc;
    }
    return null;
  }

  function extractText(val) {
    if (typeof val === "string") return val;
    if (val !== null && typeof val === "object" && typeof val.text === "string") return val.text;
    return "";
  }

  function isCursorParts(entryId, container, itemContent) {
    if (entryId && CURSOR_ID_RE.test(entryId)) return true;
    if (!container) return false;
    if (
      container.__typename === "TimelineTimelineCursor" ||
      container.entryType === "TimelineTimelineCursor" ||
      container.itemType === "TimelineTimelineCursor"
    ) {
      return true;
    }
    if (container.operation && typeof container.operation === "object" && container.operation.cursor) {
      return true;
    }
    if (
      itemContent &&
      (itemContent.__typename === "TimelineTimelineCursor" ||
        itemContent.itemType === "TimelineTimelineCursor" ||
        (itemContent.cursor !== null && typeof itemContent.cursor === "object"))
    ) {
      return true;
    }
    return false;
  }

  function isCursorEntry(entry) {
    if (!isPlainObject(entry)) return false;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    const container = getEntryContainer(entry);
    const itemContent = getItemContent(container);
    return isCursorParts(entryId, container, itemContent);
  }

  function hasPromotedClientEvent(clientEventInfo) {
    if (!clientEventInfo || typeof clientEventInfo !== "object") return false;
    const comp = clientEventInfo.component;
    if (typeof comp === "string" && PROMOTED_COMP_RE.test(comp)) {
      return true;
    }
    const details = clientEventInfo.details;
    if (details && typeof details === "object") {
      const td = details.timelinesDetails;
      if (td && typeof td === "object") {
        const inj = td.injectionType;
        if (typeof inj === "string" && PROMOTED_INJ_RE.test(inj)) {
          return true;
        }
      }
    }
    return false;
  }

  function hasPromotedSignal(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    if (
      obj.promotedMetadata ||
      obj.promoted_metadata ||
      obj.promotedContent ||
      obj.promoted_content ||
      obj.tweetPromotedMetadata ||
      obj.promotedTrendMetadata ||
      obj.promoted_trend_metadata ||
      obj.advertiser_results
    ) {
      return true;
    }
    if (
      obj.ad_id &&
      (obj.impression_id ||
        obj.disclosure_type ||
        obj.ad_metadata ||
        obj.creative_id ||
        obj.is_promoted ||
        PROMOTED_TYPE_RE.test(String(obj.type || obj.__typename || "")))
    ) {
      return true;
    }
    if (obj.clientEventInfo && hasPromotedClientEvent(obj.clientEventInfo)) return true;
    return false;
  }

  function isTrendPromotedNode(c) {
    if (!c || typeof c !== "object" || Array.isArray(c)) return false;
    if (
      c.__typename === "TimelineTrend" ||
      c.itemType === "TimelineTrend" ||
      (c.trend_metadata !== null && typeof c.trend_metadata === "object") ||
      c.promotedTrendMetadata ||
      c.promoted_trend_metadata
    ) {
      return hasPromotedSignal(c);
    }
    return false;
  }

  function isPromotedTrendParts(entryId, container, itemContent) {
    if (entryId && PROMOTED_TREND_ID_RE.test(entryId)) return true;
    if (isTrendPromotedNode(container)) return true;
    if (isTrendPromotedNode(itemContent)) return true;
    if (itemContent && itemContent.trend && isTrendPromotedNode(itemContent.trend)) return true;
    if (container && container.item && container.item.content) {
      const ic2 = container.item.content;
      if (isTrendPromotedNode(ic2)) return true;
      if (ic2.trend && isTrendPromotedNode(ic2.trend)) return true;
    }
    return false;
  }

  function isPromotedTweetParts(entry, entryId, container, itemContent) {
    if (entryId && PROMOTED_ENTRY_ID_RE.test(entryId)) return true;
    if (entry.clientEventInfo && hasPromotedClientEvent(entry.clientEventInfo)) return true;
    if (container && hasPromotedSignal(container)) return true;
    if (itemContent) {
      if (hasPromotedSignal(itemContent)) return true;
      const tr = itemContent.tweet_results;
      let tweetResult = tr && typeof tr === "object" ? tr.result : null;
      for (let depth = 0; depth < 3 && tweetResult && typeof tweetResult === "object"; depth++) {
        if (hasPromotedSignal(tweetResult)) return true;
        tweetResult = tweetResult.tweet && typeof tweetResult.tweet === "object" ? tweetResult.tweet : null;
      }
      if (itemContent.tweet && hasPromotedSignal(itemContent.tweet)) return true;
    }
    if (container && container.item && container.item.content) {
      const ic2 = container.item.content;
      if (hasPromotedSignal(ic2)) return true;
      if (ic2.tweet && hasPromotedSignal(ic2.tweet)) return true;
    }
    return false;
  }

  function isPromptNode(c) {
    if (!c || typeof c !== "object") return false;
    const tn = c.__typename;
    const it = c.itemType;
    return (
      tn === "TimelinePrompt" ||
      tn === "TimelineMessagePrompt" ||
      it === "TimelinePrompt" ||
      it === "TimelineMessagePrompt"
    );
  }

  function matchesUpsellNode(node) {
    if (!node || typeof node !== "object") return false;
    const cei = node.clientEventInfo;
    if (cei && typeof cei === "object") {
      if (typeof cei.component === "string" && UPSELL_TEXT_RE.test(cei.component)) return true;
      if (typeof cei.element === "string" && UPSELL_TEXT_RE.test(cei.element)) return true;
    }
    const contentNode = node.content && typeof node.content === "object" && !Array.isArray(node.content) ? node.content : node;
    const headerText = extractText(contentNode.headerText || contentNode.header);
    if (headerText && UPSELL_TEXT_RE.test(headerText)) return true;
    const bodyText = extractText(contentNode.bodyText || contentNode.body);
    if (bodyText && UPSELL_TEXT_RE.test(bodyText)) return true;
    return false;
  }

  function isUpsellParts(entry, entryId, container, itemContent) {
    if (entryId && UPSELL_ENTRY_ID_RE.test(entryId)) return true;
    const isPrompt =
      (entryId && MESSAGE_PROMPT_ID_RE.test(entryId)) ||
      isPromptNode(entry) ||
      isPromptNode(container) ||
      isPromptNode(itemContent);
    if (!isPrompt) return false;
    return (
      matchesUpsellNode(entry) ||
      matchesUpsellNode(container) ||
      matchesUpsellNode(itemContent)
    );
  }

  function hasRecInjection(n) {
    if (!n || typeof n !== "object") return false;
    const cei = n.clientEventInfo;
    if (!cei || typeof cei !== "object") return false;
    const details = cei.details;
    if (!details || typeof details !== "object") return false;
    const td = details.timelinesDetails;
    if (!td || typeof td !== "object") return false;
    const inj = td.injectionType;
    return typeof inj === "string" && RECOMMENDATION_INJECTION_TYPES[inj] === true;
  }

  function isRecommendationParts(entry, entryId, container, itemContent) {
    if (entryId && RECOMMENDATION_ENTRY_ID_RE.test(entryId)) return true;
    return hasRecInjection(entry) || hasRecInjection(container) || hasRecInjection(itemContent);
  }

  function classifyAndCheckRemoval(entry, entryId, container, itemContent, cfg, stats) {
    if (isPromotedTrendParts(entryId, container, itemContent)) {
      stats.promotedTrends += 1;
      stats.total += 1;
      return true;
    }
    if (isPromotedTweetParts(entry, entryId, container, itemContent)) {
      stats.promotedTweets += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeAdCarousels && container && container.displayType === "Carousel") {
      stats.carousels += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeUpsell && isUpsellParts(entry, entryId, container, itemContent)) {
      stats.upsells += 1;
      stats.total += 1;
      return true;
    }
    if (cfg.removeRecommendations && isRecommendationParts(entry, entryId, container, itemContent)) {
      stats.recommendations += 1;
      stats.total += 1;
      return true;
    }
    return false;
  }

  function cleanModuleItems(items, cfg, stats, shouldWalkSensitive) {
    if (!Array.isArray(items)) return { items, removedCount: 0, nonCursorKept: 0 };
    let kept = null;
    let removedCount = 0;
    let nonCursorKept = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!isPlainObject(item)) {
        if (kept) kept.push(item);
        nonCursorKept += 1;
        continue;
      }
      const entryId = typeof item.entryId === "string" ? item.entryId : "";
      const container = getEntryContainer(item);
      const itemContent = getItemContent(container);
      const cursor = isCursorParts(entryId, container, itemContent);
      if (!cursor && classifyAndCheckRemoval(item, entryId, container, itemContent, cfg, stats)) {
        if (!kept) kept = items.slice(0, i);
        removedCount += 1;
        continue;
      }
      if (kept) kept.push(item);
      if (!cursor) {
        nonCursorKept += 1;
        if (shouldWalkSensitive) {
          walkSensitiveMedia(item, stats, 0);
        }
      }
    }
    return { items: kept || items, removedCount, nonCursorKept };
  }

  function processEntry(entry, cfg, stats) {
    if (!isPlainObject(entry)) return true;
    const entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    const container = getEntryContainer(entry);
    const itemContent = getItemContent(container);
    if (isCursorParts(entryId, container, itemContent)) return true;
    if (classifyAndCheckRemoval(entry, entryId, container, itemContent, cfg, stats)) return false;

    if (container) {
      if (Array.isArray(container.items) && container.items.length > 0) {
        const res = cleanModuleItems(container.items, cfg, stats, false);
        container.items = res.items;
        if (res.removedCount > 0 && res.nonCursorKept === 0) {
          stats.emptyModules += 1;
          stats.total += 1;
          return false;
        }
      }
      if (
        container.timelineModule &&
        typeof container.timelineModule === "object" &&
        Array.isArray(container.timelineModule.items) &&
        container.timelineModule.items.length > 0
      ) {
        const resV2 = cleanModuleItems(container.timelineModule.items, cfg, stats, false);
        container.timelineModule.items = resV2.items;
        if (resV2.removedCount > 0 && resV2.nonCursorKept === 0) {
          stats.emptyModules += 1;
          stats.total += 1;
          return false;
        }
      }
    }

    if (cfg.unlockSensitiveMedia) {
      walkSensitiveMedia(entry, stats, 0);
    }

    return true;
  }

  function filterEntriesArray(entries, cfg, stats) {
    if (!Array.isArray(entries)) return entries;
    let kept = null;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!processEntry(entry, cfg, stats)) {
        if (!kept) kept = entries.slice(0, i);
      } else if (kept) {
        kept.push(entry);
      }
    }
    return kept || entries;
  }

  function cleanInstructions(instructions, cfg, stats) {
    if (!Array.isArray(instructions)) return instructions;
    let keptInstructions = null;

    for (let i = 0; i < instructions.length; i++) {
      const inst = instructions[i];
      if (!isPlainObject(inst)) {
        if (keptInstructions) keptInstructions.push(inst);
        continue;
      }

      let dropInstruction = false;

      if (Array.isArray(inst.entries)) {
        inst.entries = filterEntriesArray(inst.entries, cfg, stats);
      }

      if (inst.addEntries && typeof inst.addEntries === "object" && Array.isArray(inst.addEntries.entries)) {
        inst.addEntries.entries = filterEntriesArray(inst.addEntries.entries, cfg, stats);
      }

      if (Array.isArray(inst.moduleItems)) {
        const modRes = cleanModuleItems(inst.moduleItems, cfg, stats, cfg.unlockSensitiveMedia);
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

      if (inst.replaceEntry && typeof inst.replaceEntry === "object" && isPlainObject(inst.replaceEntry.entry)) {
        if (!processEntry(inst.replaceEntry.entry, cfg, stats)) {
          dropInstruction = true;
        }
      }

      if (dropInstruction) {
        if (!keptInstructions) keptInstructions = instructions.slice(0, i);
      } else if (keptInstructions) {
        keptInstructions.push(inst);
      }
    }

    return keptInstructions || instructions;
  }

  function cleanVideoConfig(obj, stats) {
    const track = obj.track;
    if (!track || typeof track !== "object" || Array.isArray(track)) return;
    for (let i = 0; i < VIDEO_AD_KEYS.length; i++) {
      const key = VIDEO_AD_KEYS[i];
      if (track[key] !== null && typeof track[key] !== "undefined") {
        delete track[key];
        stats.videoAds += 1;
        stats.total += 1;
      }
      if (obj[key] !== null && typeof obj[key] !== "undefined") {
        delete obj[key];
        stats.videoAds += 1;
        stats.total += 1;
      }
    }
  }

  function cleanLegacyTrends(obj, stats) {
    const trends = obj.trends;
    if (!Array.isArray(trends)) return;
    let kept = null;
    for (let i = 0; i < trends.length; i++) {
      const trend = trends[i];
      if (
        trend &&
        typeof trend === "object" &&
        (trend.promoted_content ||
          trend.promotedMetadata ||
          trend.promoted_metadata ||
          trend.promotedTrendMetadata ||
          trend.promoted_trend_metadata)
      ) {
        stats.promotedTrends += 1;
        stats.total += 1;
        if (!kept) kept = trends.slice(0, i);
        continue;
      }
      if (kept) kept.push(trend);
    }
    if (kept) obj.trends = kept;
  }

  function hasUsableMedia(legacy) {
    if (!legacy || typeof legacy !== "object") return false;
    const ext = legacy.extended_entities;
    if (ext && typeof ext === "object" && Array.isArray(ext.media) && ext.media.length > 0) {
      return true;
    }
    const ent = legacy.entities;
    if (ent && typeof ent === "object" && Array.isArray(ent.media) && ent.media.length > 0) {
      return true;
    }
    return false;
  }

  function cleanSensitiveMediaNode(node, stats) {
    if (node.sensitive_media_warning) {
      delete node.sensitive_media_warning;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }
    if (node.blurred_image_interstitial) {
      delete node.blurred_image_interstitial;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    const vis = node.media_visibility_results || node.mediaVisibilityResults;
    if (vis && typeof vis === "object" && vis.blurred_image_interstitial) {
      delete vis.blurred_image_interstitial;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    if (node.display_sensitive_media === false) {
      node.display_sensitive_media = true;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }

    const leg = node.legacy;
    if (leg && typeof leg === "object" && leg.possibly_sensitive === true && hasUsableMedia(leg)) {
      leg.possibly_sensitive = false;
      stats.sensitiveUnlocked += 1;
      stats.total += 1;
    }
  }

  function walkSensitiveMedia(node, stats, depth) {
    if (node === null || typeof node !== "object" || depth > MAX_WALK_DEPTH) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const child = node[i];
        if (child !== null && typeof child === "object") {
          walkSensitiveMedia(child, stats, depth + 1);
        }
      }
      return;
    }

    cleanSensitiveMediaNode(node, stats);

    for (const k in node) {
      const child = node[k];
      if (child !== null && typeof child === "object") {
        walkSensitiveMedia(child, stats, depth + 1);
      }
    }
  }

  const PRUNABLE_LEAF_KEYS = {
    user_results: true,
    entities: true,
    extended_entities: true,
    views: true,
    clientEventInfo: true,
    edit_control: true,
    legacy: true,
    core: true,
  };

  function walkAndClean(node, cfg, stats, depth) {
    if (node === null || typeof node !== "object" || depth > MAX_WALK_DEPTH) return;

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item !== null && typeof item === "object") {
          walkAndClean(item, cfg, stats, depth + 1);
        }
      }
      return;
    }

    if (Array.isArray(node.instructions)) {
      node.instructions = cleanInstructions(node.instructions, cfg, stats);
    }

    if (node.track) cleanVideoConfig(node, stats);
    if (node.trends) cleanLegacyTrends(node, stats);
    if (cfg.unlockSensitiveMedia) cleanSensitiveMediaNode(node, stats);

    const pruneLeaves = !cfg.unlockSensitiveMedia;
    for (const k in node) {
      if (k === "instructions" || k === "trends") continue;
      if (pruneLeaves && PRUNABLE_LEAF_KEYS[k]) continue;
      const child = node[k];
      if (child === null || typeof child !== "object") continue;
      if (k === "entries" && Array.isArray(child)) {
        node.entries = filterEntriesArray(child, cfg, stats);
        continue;
      }
      walkAndClean(child, cfg, stats, depth + 1);
    }
  }

  const RAW_BASE_MARKER_RE =
    /promoted|advert|ad_id|ad_slot|vmapUrl|vmap_url|dynamic_ads|preroll|ads_info/i;
  const RAW_UPSELL_MARKER_RE =
    /upsell|TimelinePrompt|TimelineMessagePrompt|superfollows|creator-subscriptions|message[-_]?prompt|messages-/i;
  const RAW_REC_MARKER_RE =
    /WhoToFollow|WhoToSubscribe|TopicFollowPrompt|RankedOrganicProduct|who-to-follow|whotofollow|who-to-subscribe|connect-module|topics-module|topic-follow-prompt|communities-to-join|lists-to-follow|creator-subscriptions/i;
  const RAW_SENSITIVE_MARKER_RE =
    /sensitive_media_warning|blurred_image_interstitial|display_sensitive_media|possibly_sensitive/;

  function hasAnyRelevantRawMarker(rawBody, cfg) {
    if (RAW_BASE_MARKER_RE.test(rawBody)) return true;
    if (cfg.removeAdCarousels && rawBody.indexOf("Carousel") !== -1) return true;
    if (cfg.removeUpsell && RAW_UPSELL_MARKER_RE.test(rawBody)) return true;
    if (cfg.removeRecommendations && RAW_REC_MARKER_RE.test(rawBody)) return true;
    if (cfg.unlockSensitiveMedia && RAW_SENSITIVE_MARKER_RE.test(rawBody)) return true;
    return false;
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
    if (contentType && !JSON_CT_RE.test(contentType)) {
      $done({});
      return;
    }

    const rawBody = bodyToString($response.body);
    if (!rawBody) {
      $done({});
      return;
    }

    let firstChar = -1;
    for (let i = 0; i < rawBody.length; i++) {
      const c = rawBody.charCodeAt(i);
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 0xfeff) {
        firstChar = c;
        break;
      }
    }
    if (firstChar !== 123 && firstChar !== 91) {
      $done({});
      return;
    }

    const cfg = parseArgs(typeof $argument !== "undefined" ? $argument : null);
    if (!hasAnyRelevantRawMarker(rawBody, cfg)) {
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

    walkAndClean(data, cfg, stats, 0);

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
