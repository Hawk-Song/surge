/* __SURGE_FAILOPEN_GUARD__ */
(() => {
  if (typeof $response === "undefined" || !$response || typeof $response.body !== "string") {
    if (typeof $done === "function") $done({});
    return;
  }
  const __s = typeof $response.status === "number" ? $response.status : (typeof $response.statusCode === "number" ? $response.statusCode : 200);
  if (__s < 200 || __s >= 300) {
    if (typeof $done === "function") $done({});
    return;
  }
  const __b = $response.body;
  let __c = -1;
  for (let __i = 0; __i < __b.length; __i++) {
    const __ch = __b.charCodeAt(__i);
    if (__ch !== 32 && __ch !== 9 && __ch !== 10 && __ch !== 13 && __ch !== 0xfeff) { __c = __ch; break; }
  }
  if (__c !== 123 && __c !== 91) {
    if (typeof $done === "function") $done({});
    return;
  }
  try {
/**
 * @author fmz200
 * @function 微博去广告
 * @since 2025-12-08 20:15:00
 * @date 2026-06-24 10:50:00
 */

const url = $request.url;
const ALLOWED_CHANNEL_IDS = new Set([1001, 1015, 1016, 1040, 1041, 1043, 1053, 1030, 1063, 1061, 1046]);
const ALLOWED_CARD_TYPES = new Set([17, 235, 101]);

let modified = false;
let resp_data = null;

try {
  // Match URL branch first before JSON.parse so unmatched URLs exit without parsing
  if (url.includes("/search/finder?")) {
    resp_data = JSON.parse($response.body);
    if (resp_data.channelInfo?.channels?.[0]?.titleInfo?.style) {
      resp_data.channelInfo.channels[0].titleInfo.style.selectTextColor = "#333333";
      modified = true;
    }
    if (resp_data.channelInfo?.channels?.[0]?.payload) {
      processPayload(resp_data.channelInfo.channels[0].payload);
    }
    if (Array.isArray(resp_data.channelInfo?.channels)) {
      removeChannelsTabs(resp_data.channelInfo.channels);
    }
    if (resp_data.header?.data?.items) {
      removeHeaderAds(resp_data.header.data.items);
    }
    if (resp_data.header?.insert_data) {
      delete resp_data.header.insert_data;
      modified = true;
    }
  } else if (url.includes("/search/container_timeline?") || url.includes("/search/container_discover?")) {
    resp_data = JSON.parse($response.body);
    processPayload(resp_data);
    if (resp_data.header?.data?.items) {
      removeHeaderAds(resp_data.header.data.items);
    }
  } else if (url.includes("/2/page?")) {
    resp_data = JSON.parse($response.body);
    const cg = resp_data.cards?.[0]?.card_group;
    if (Array.isArray(cg)) {
      const next = cg.filter((group) => group.promotion == null);
      if (next.length !== cg.length) {
        resp_data.cards[0].card_group = next;
        modified = true;
      }
    }
  } else if (url.includes("/2/flowpage?")) {
    resp_data = JSON.parse($response.body);
    resp_data.pageHeader = {};
    modified = true;
    if (Array.isArray(resp_data.items)) {
      for (let i = 0; i < resp_data.items.length; i++) {
        const subItem = resp_data.items[i];
        if (subItem.itemId === "hotword" && Array.isArray(subItem.items)) {
          subItem.items = subItem.items.filter((g) => g.data?.promotion == null && !g.data?.itemid?.includes("c_type:51"));
          break;
        } else if (Array.isArray(subItem.items)) {
          subItem.items = subItem.items.filter(
            (g) => g.data?.promotion == null && !g.data?.itemid?.includes("c_type:51") && !g.data?.itemid?.includes("region_data")
          );
        }
      }
    }
  } else if (url.includes("/statuses/container_timeline_topicpage?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.items)) {
      const next = resp_data.items.filter((item) => !item.data || item.data.mblogtypename !== "广告");
      if (next.length !== resp_data.items.length) {
        resp_data.items = next;
        modified = true;
      }
    }
  } else if (url.includes("/statuses/extend?")) {
    resp_data = JSON.parse($response.body);
    const dropKeys = ["head_cards", "top_cards", "extend_info", "trend", "semantic_brand_params", "ad_tag_nature", "title_source", "reward_info"];
    for (let i = 0; i < dropKeys.length; i++) {
      if (resp_data[dropKeys[i]] !== undefined) {
        delete resp_data[dropKeys[i]];
        modified = true;
      }
    }
  } else if (url.includes("/statuses/container_detail?")) {
    resp_data = JSON.parse($response.body);
    const phItems = resp_data.pageHeader?.data?.items;
    if (Array.isArray(phItems)) {
      const next = phItems.filter(
        (item) => item?.category !== 'card' && item?.category !== "group" && item?.category !== "wboxcard" && item?.type !== 'share'
      );
      if (next.length !== phItems.length) {
        resp_data.pageHeader.data.items = next;
        modified = true;
      }
    }
    if (resp_data.detailInfo?.extend?.follow_data) {
      delete resp_data.detailInfo.extend.follow_data;
      modified = true;
    }
  } else if (url.includes("/groups/allgroups/v2")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.pageDatas)) {
      removePageDataAds(resp_data.pageDatas);
      if (resp_data.pageDatas[0]?.categories?.[0]?.pageDatas) {
        delete resp_data.pageDatas[0].categories[0].pageDatas[0];
        modified = true;
      } else if (resp_data.pageDatas[1]?.categories?.[0]?.pageDatas) {
        delete resp_data.pageDatas[1].categories[0].pageDatas[0];
        modified = true;
      }
    }
  } else if (url.includes("/2/searchall?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.items)) {
      for (let i = 0; i < resp_data.items.length; i++) {
        const it = resp_data.items[i];
        if (it.data?.mblogtypename === "广告" || it.data?.ad_state === 1) {
          resp_data.items[i] = {};
          modified = true;
          continue;
        }
        deleteCommonAndSemanticBrandParams(it);
        if (Array.isArray(it.items)) {
          for (let j = 0; j < it.items.length; j++) {
            const sub = it.items[j];
            if (
              sub.data?.card_type === 22 ||
              sub.data?.ad_state === 1 ||
              sub.data?.content_auth_info?.content_auth_title === "广告"
            ) {
              it.items[j] = {};
              modified = true;
            } else {
              deleteCommonAndSemanticBrandParams(sub);
            }
          }
        }
      }
    }
  } else if (url.includes("/statuses/container_timeline_topic?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.items)) {
      let foundFeed = false;
      for (let i = 0; i < resp_data.items.length; i++) {
        const item = resp_data.items[i];
        if (item.data?.is_ad === 1 || item.data?.mblogtypename === "广告") {
          resp_data.items[i] = {};
          modified = true;
          continue;
        }
        const category = item.category;
        const cardType = item.data?.card_type;
        if (cardType === 19 || cardType === 179) continue;
        if (foundFeed && category !== "feed") {
          resp_data.items[i] = {};
          modified = true;
        }
        if (category === "feed" || category === "card") {
          foundFeed = true;
          if (category === "card") {
            resp_data.items[i] = {};
            modified = true;
          }
        }
        if (Array.isArray(item.items)) {
          for (let j = 0; j < item.items.length; j++) {
            if (item.items[j].data?.card_type === 215) {
              item.items[j] = {};
              modified = true;
            }
          }
        }
      }
    }
  } else if (url.includes("/comments/mix_comments?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.datas)) {
      const next = resp_data.datas.filter((item) => item.adType !== "广告");
      if (next.length !== resp_data.datas.length) {
        resp_data.datas = next;
        modified = true;
      }
    }
  } else if (url.includes("/statuses/container_detail_comment?") || url.includes("/statuses/container_detail_mix?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.items)) {
      const next = resp_data.items.filter((item) => item.type !== "trend" && !item.commentAdType);
      if (next.length !== resp_data.items.length) {
        resp_data.items = next;
        modified = true;
      }
    }
  } else if (url.includes("/statuses/container_detail_forward?")) {
    resp_data = JSON.parse($response.body);
    if (Array.isArray(resp_data.items)) {
      const next = resp_data.items.filter((item) => item.type === "forward");
      if (next.length !== resp_data.items.length) {
        resp_data.items = next;
        modified = true;
      }
    }
  }
} catch (_) {}

$done(modified && resp_data ? { body: JSON.stringify(resp_data) } : {});
/***************************方法主体end*********************************/

function compactInPlace(arr, keepFn) {
  let write = 0;
  for (let i = 0; i < arr.length; i++) {
    if (keepFn(arr[i])) {
      if (write !== i) arr[write] = arr[i];
      write++;
    }
  }
  if (write !== arr.length) {
    arr.length = write;
    modified = true;
  }
}

function processPayload(payload) {
  if (!payload) return;
  if (payload.loadedInfo?.searchBarContent) {
    delete payload.loadedInfo.searchBarContent;
    modified = true;
  }
  if (Array.isArray(payload.items)) {
    if (Array.isArray(payload.items[0]?.items)) {
      removeCommonAds(payload.items[0].items);
    }
    removeCommonAds(payload.items);
    removeCategoryFeedAds(payload.items);
  }
  if (payload.loadedInfo?.headerBack) {
    delete payload.loadedInfo.headerBack;
    modified = true;
  }
}

function removeChannelsTabs(channels) {
  compactInPlace(channels, (c) => ALLOWED_CHANNEL_IDS.has(c.id));
}

function removeHeaderAds(headerItems) {
  if (!Array.isArray(headerItems)) return;
  removeCommonAds(headerItems);
  for (let i = 0; i < headerItems.length; i++) {
    if (Array.isArray(headerItems[i].items)) {
      removeCommonAds(headerItems[i].items);
    }
  }
}

function removeCommonAds(items) {
  let firstVerticalFound = false;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.type === "vertical") {
      if (!firstVerticalFound) {
        firstVerticalFound = true;
        continue;
      }
      items[i] = {};
      modified = true;
      continue;
    }
    const card_type = it.data?.card_type;
    if (card_type && !ALLOWED_CARD_TYPES.has(card_type)) {
      items[i] = {};
      modified = true;
      continue;
    }
    if (card_type === 17) {
      removeHotSearchAds(it.data.group);
    } else if (card_type === 235) {
      removeHotSearchAds(it.data.channel_list?.[0]?.group);
    }
    deleteCommonAndSemanticBrandParams(it);
  }
}

function removeHotSearchAds(groups) {
  if (!Array.isArray(groups)) return;
  compactInPlace(groups, (g) => !(g.itemid?.includes("is_ad_pos") || g.itemid?.includes("city_code") || g.promotion));
}

function removeCategoryFeedAds(items) {
  if (!Array.isArray(items)) return;
  compactInPlace(items, (item) => !(item.category === "feed" && item.data && item.data.mblogtypename === "广告"));
}

function removePageDataAds(items) {
  if (!Array.isArray(items)) return;
  compactInPlace(items, (item) => item.pageDataType !== "homeExtend");
}

function deleteCommonAndSemanticBrandParams(item) {
  const d = item.data;
  if (!d) return;
  if (d.extend_info) {
    if (d.extend_info.shopwindow_cards) { delete d.extend_info.shopwindow_cards; modified = true; }
    if (d.extend_info.ad_semantic_brand) { delete d.extend_info.ad_semantic_brand; modified = true; }
  }
  if (d.common_struct) { delete d.common_struct; modified = true; }
  if (d.semantic_brand_params) { delete d.semantic_brand_params; modified = true; }
}
  } catch (_) {
    if (typeof $done === "function") $done({});
  }
})();
