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
 * @auther @fmz200
 * @function 微博去广告
 * @date 2025-12-16 21:33:23
 * @quote zmqcherish
 */

const version = 'v20240515.1';

const $ = new Env("微博去广告");
const url = $request.url;

const modifyCardsUrls = ['/cardlist', 'video/community_tab', '/searchall'];
const modifyStatusesUrls = ['statuses/friends/timeline', 'statuses/unread_friends_timeline', 'statuses/unread_hot_timeline', 'groups/timeline'];

const otherUrls = [
	['/profile/me', 'removeHome'],
	['/statuses/extend', 'itemExtendHandler'],
	['/video/remind_info', 'removeVideoRemind'],
	['/checkin/show', 'removeCheckin'],
	['/live/media_homelist', 'removeMediaHomelist'],
	['/comments/build_comments', 'removeComments'],
	['/container/get_item', 'containerHandler'],
	['/profile/container_timeline', 'userHandler'],
	['/video/tiny_stream_video_list', 'nextVideoHandler'],
	['/2/statuses/video_mixtimeline', 'nextVideoHandler'],
	['/!/client/light_skin', 'tabSkinHandler'],
	['/littleskin/preview', 'skinPreviewHandler'],
	['/search/finder', 'removeSearchMain'],
	['/search/container_timeline', 'removeSearch'],
	['/search/container_discover', 'removeSearch'],
	['/2/messageflow', 'removeMsgAd'],
	['/2/page?', 'removePage'],
	['/statuses/container_timeline_topic?', 'topicHandler'],
	['/statuses/container_timeline?', 'removeMain'],
	['/statuses/container_timeline_unread', 'removeMain'],
	['/statuses/container_timeline_hot?', 'removeMain'],
	['/statuses/repost_timeline', 'removeRepost'],
];

const JUNK_TREND_NAMES = new Set(['super_topic_recommend_card', 'recommend_video_card']);
const TOPIC_DROP_ANCHORS = new Set([
	'sg_bottom_tab_search_input',
	'multi_feed_entrance',
	'bottom_mix_activity',
	'cats_top_content',
	'chaohua_home_readpost_samecity_title',
	'chaohua_discovery_banner_1',
	'chaohua_home_readpost_samecity_content',
]);
const HOME_DROP_IDS = new Set([
	'mine_attent_title',
	'100505_-_meattent_pic',
	'100505_-_newusertask',
	'100505_-_vipkaitong',
	'100505_-_hongbao2022',
	'100505_-_adphoto',
	'100505_-_hongrenjie2022',
	'100505_-_weibonight2023',
]);
const HOME_MEATTENT_RE = /100505_-_meattent_-_\d+/;
const COMMENT_DROP_USERS = new Set(['超话社区', '微博开新年', '微博热搜', '微博视频']);
const TIMELINE_DROP_KEYS = ['ad', 'advertises', 'trends'];

const method = getModifyMethod(url);
if (!method) {
	$.done({});
	return;
}

const storeMainConfig = $.getdata('mainConfig');
// 主要的选项配置
const mainConfig = storeMainConfig ? JSON.parse(storeMainConfig) : {
	isDebug: false,						// 默认关闭调试日志，避免每条响应同步打印
	// 个人中心配置，其中多数是可以直接在更多功能里直接移除
	removeHomeVip: true,				// 个人中心的vip栏
	removeHomeCreatorTask: true,		// 个人中心创作者中心下方的轮播图

	// 微博详情页配置
	removeRelate: true,			// 相关推荐
	removeGood: true,			// 微博主好物种草
	removeFollow: true,			// 关注博主
	modifyMenus: true,			// 编辑上下文菜单
	removeRelateItem: true,		// 评论区相关内容
	removeRecommendItem: true,	// 评论区推荐内容
	removeRewardItem: false,	// 微博详情页打赏模块

	removeLiveMedia: true,		// 首页顶部直播
	removeNextVideo: false,		// 关闭自动播放下一个视频

	removePinedTrending: true,	// 删除热搜列表置顶条目

	removeInterestFriendInTopic: false,		// 超话：超话里的好友
	removeInterestTopic: false,				// 超话：可能感兴趣的超话 + 好友关注
	removeUnfollowTopic: true,				// 超话：未关注的超话
	removeInterestUser: false,				// 用户页：可能感兴趣的人

	removeLvZhou: false,					// 绿洲模块

	profileSkin1: null,						// 用户页：自定义图标1
	profileSkin2: null,						// 用户页：自定义图标2
	tabIconVersion: 0,						// 配置大于100的数
	tabIconPath: ''							// 配置图标路径
};

let _itemMenusConfig = null;
function getItemMenusConfig() {
	if (_itemMenusConfig) return _itemMenusConfig;
	const storeItemMenusConfig = $.getdata('itemMenusConfig');
	_itemMenusConfig = storeItemMenusConfig ? JSON.parse(storeItemMenusConfig) : {
		creator_task: false,
		mblog_menus_custom: false,
		mblog_menus_video_later: true,
		mblog_menus_comment_manager: true,
		mblog_menus_avatar_widget: false,
		mblog_menus_card_bg: false,
		mblog_menus_long_picture: true,
		mblog_menus_delete: true,
		mblog_menus_edit: true,
		mblog_menus_edit_history: true,
		mblog_menus_edit_video: true,
		mblog_menus_sticking: true,
		mblog_menus_open_reward: true,
		mblog_menus_novelty: false,
		mblog_menus_favorite: true,
		mblog_menus_promote: true,
		mblog_menus_modify_visible: true,
		mblog_menus_copy_url: true,
		mblog_menus_follow: true,
		mblog_menus_video_feedback: true,
		mblog_menus_shield: true,
		mblog_menus_report: true,
		mblog_menus_apeal: true,
		mblog_menus_home: true
	};
	return _itemMenusConfig;
}

let modified = false;
const data = JSON.parse($response.body);
const __SAFE_HANDLERS__ = { removeCards, removeTimeLine, containerHandler, itemExtendHandler, nextVideoHandler, removeCheckin, removeComments, removeHome, removeMain, removeMediaHomelist, removeMsgAd, removePage, removeRepost, removeSearch, removeSearchMain, removeVideoRemind, skinPreviewHandler, tabSkinHandler, topicHandler, userHandler };
const func = __SAFE_HANDLERS__[method];
if (typeof func !== "function") throw new Error("Unknown handler: " + method);
func(data);

$.done(modified ? { body: JSON.stringify(data) } : {});


function getModifyMethod(u) {
	for (let i = 0; i < modifyCardsUrls.length; i++) {
		if (u.indexOf(modifyCardsUrls[i]) > -1) return 'removeCards';
	}
	for (let i = 0; i < modifyStatusesUrls.length; i++) {
		if (u.indexOf(modifyStatusesUrls[i]) > -1) return 'removeTimeLine';
	}
	for (let i = 0; i < otherUrls.length; i++) {
		if (u.indexOf(otherUrls[i][0]) > -1) return otherUrls[i][1];
	}
	return null;
}

function isAd(d) {
	if (!d) return false;
	const tn = d.mblogtypename;
	if (tn && (tn.indexOf('广告') !== -1 || tn.indexOf('热推') !== -1)) return true;
	if (d.promotion && d.promotion.type === 'ad') return true;
	const authTitle = d.content_auth_info && d.content_auth_info.content_auth_title;
	if (authTitle && authTitle.indexOf('广告') !== -1) return true;
	if (d.ads_material_info && d.ads_material_info.is_ads) return true;
	return d.is_ad === 1;
}

// 判断首页流 感兴趣的超话
function checkJunkTopic(item) {
	return item.category === 'group' && JUNK_TREND_NAMES.has(item.trend_name);
}

function removeRepost(d) {
	if (Array.isArray(d.reposts)) {
		const newItems = [];
		for (let i = 0; i < d.reposts.length; i++) {
			if (!isAd(d.reposts[i])) newItems.push(d.reposts[i]);
		}
		if (newItems.length !== d.reposts.length) {
			d.reposts = newItems;
			modified = true;
		}
	}
	if (Array.isArray(d.hot_reposts)) {
		const newItems = [];
		for (let i = 0; i < d.hot_reposts.length; i++) {
			if (!isAd(d.hot_reposts[i])) newItems.push(d.hot_reposts[i]);
		}
		if (newItems.length !== d.hot_reposts.length) {
			d.hot_reposts = newItems;
			modified = true;
		}
	}
	log('removeRepost success');
	return d;
}

function removeMain(d) {
	if (!Array.isArray(d.items)) return d;
	const newItems = [];
	for (let i = 0; i < d.items.length; i++) {
		const item = d.items[i];
		if (checkJunkTopic(item)) {
			modified = true;
			continue;
		}
		const src = item.data ?? item.status;
		if (isAd(src)) {
			modified = true;
			continue;
		}
		if (src && src.pic_infos) {
			for (const key in src.pic_infos) {
				const picture = src.pic_infos[key];
				const origUrl = picture && picture.original && picture.original.url;
				if (typeof origUrl === 'string') {
					const high_url = origUrl.replace("orh1080", "oslarge");
					if (picture.largest) picture.largest.url = high_url;
					if (picture.thumbnail) picture.thumbnail.url = high_url;
					if (picture.large) picture.large.url = high_url;
					if (picture.middleplus) picture.middleplus.url = high_url;
					if (picture.mw2000) picture.mw2000.url = high_url;
					if (picture.bmiddle) picture.bmiddle.url = high_url;
					modified = true;
				}
			}
		}
		if (src && src.extend_info) {
			if (src.extend_info.shopwindow_cards) { delete src.extend_info.shopwindow_cards; modified = true; }
			if (src.extend_info.ad_semantic_brand) { delete src.extend_info.ad_semantic_brand; modified = true; }
		}
		if (src && src.semantic_brand_params) { delete src.semantic_brand_params; modified = true; }
		if (src && src.common_struct) { delete src.common_struct; modified = true; }
		newItems.push(item);
	}
	if (newItems.length !== d.items.length) {
		d.items = newItems;
		modified = true;
	}
	log('removeMain success');
	return d;
}

function topicHandler(d) {
	log('topicHandler start');
	const items = d.items;
	if (!Array.isArray(items)) return d;
	if (!mainConfig.removeUnfollowTopic && !mainConfig.removeUnusedPart) return d;
	log('topicHandler process');
	const newItems = [];
	for (let i = 0; i < items.length; i++) {
		const c = items[i];
		let addFlag = true;
		const category = c.category;
		if (category === 'feed') {
			if (!mainConfig.removeUnfollowTopic) continue;
			const btns = c?.data?.buttons;
			if (btns && btns.length > 0 && btns[0].type === 'follow') addFlag = false;
		} else {
			if (!mainConfig.removeUnusedPart) continue;
			if (category === 'group') {
				const cc = c.header?.title?.content;
				if (cc && cc.indexOf('空降发帖') > -1) {
					addFlag = false;
					continue;
				}
				const subItems = c.items;
				if (!subItems) continue;
				const newSubItems = [];
				for (let j = 0; j < subItems.length; j++) {
					const sub = subItems[j];
					const anchorId = sub?.itemExt?.anchorId;
					if (!anchorId || !TOPIC_DROP_ANCHORS.has(anchorId)) {
						newSubItems.push(sub);
					}
				}
				if (newSubItems.length !== subItems.length) {
					c.items = newSubItems;
					modified = true;
				}
			} else if (category === 'card') {
				const cData = c.data;
				if (cData?.top?.title === '正在活跃') {
					addFlag = false;
				} else if (cData && cData.card_type === 200 && cData.group) {
					addFlag = false;
				} else if (cData?.itemid && cData.itemid.indexOf('infeed_may_interest_in') > -1) {
					addFlag = false;
				}
			}
		}
		if (addFlag) newItems.push(c);
	}
	if (newItems.length !== items.length) {
		d.items = newItems;
		modified = true;
	}
	log('topicHandler success');
	return d;
}

function removeSearchMain(d) {
	const channels = d.channelInfo && d.channelInfo.channels;
	if (!Array.isArray(channels)) return d;
	for (let i = 0; i < channels.length; i++) {
		const payload = channels[i].payload;
		if (payload) removeSearch(payload);
	}
	log('remove_search main success');
	return d;
}

function checkSearchWindow(item) {
	if (!mainConfig.removeSearchWindow) return false;
	if (item.category !== 'card') return false;
	return item.data?.itemid === 'finder_window' || item.data?.itemid === 'more_frame';
}

// 发现页
function removeSearch(d) {
	if (!Array.isArray(d.items)) return d;
	const newItems = [];
	for (let i = 0; i < d.items.length; i++) {
		const item = d.items[i];
		if (item.category === 'feed') {
			if (!isAd(item.data)) newItems.push(item);
		} else if (!checkSearchWindow(item)) {
			newItems.push(item);
		}
	}
	if (newItems.length !== d.items.length) {
		d.items = newItems;
		modified = true;
	}
	log('remove_search success');
	return d;
}

function removeMsgAd(d) {
	if (!Array.isArray(d.messages)) return d;
	const newMsgs = [];
	for (let i = 0; i < d.messages.length; i++) {
		const msg = d.messages[i];
		if (!msg.msg_card?.ad_tag) newMsgs.push(msg);
	}
	if (newMsgs.length !== d.messages.length) {
		d.messages = newMsgs;
		modified = true;
	}
	return d;
}

function removePage(d) {
	removeCards(d);
	if (mainConfig.removePinedTrending && d.cards && d.cards.length > 0 && Array.isArray(d.cards[0].card_group)) {
		const orig = d.cards[0].card_group;
		const filtered = orig.filter((c) => !c.itemid || c.itemid.indexOf("t:51") === -1);
		if (filtered.length !== orig.length) {
			d.cards[0].card_group = filtered;
			modified = true;
		}
	}
	return d;
}

function removeCards(d) {
	if (!Array.isArray(d.cards)) return;
	const newCards = [];
	for (let i = 0; i < d.cards.length; i++) {
		const card = d.cards[i];
		const cardGroup = card.card_group;
		if (Array.isArray(cardGroup) && cardGroup.length > 0) {
			const newGroup = [];
			for (let j = 0; j < cardGroup.length; j++) {
				if (cardGroup[j].card_type !== 118) newGroup.push(cardGroup[j]);
			}
			if (newGroup.length !== cardGroup.length) {
				card.card_group = newGroup;
				modified = true;
			}
			newCards.push(card);
		} else {
			const cardType = card.card_type;
			if (cardType === 9 || cardType === 165) {
				if (!isAd(card.mblog)) newCards.push(card);
			} else {
				newCards.push(card);
			}
		}
	}
	if (newCards.length !== d.cards.length) {
		d.cards = newCards;
		modified = true;
	}
}

function lvZhouHandler(d) {
	if (!mainConfig.removeLvZhou || !d || !Array.isArray(d.common_struct)) return;
	const newStruct = [];
	for (let i = 0; i < d.common_struct.length; i++) {
		if (d.common_struct[i].name !== '绿洲') newStruct.push(d.common_struct[i]);
	}
	if (newStruct.length !== d.common_struct.length) {
		d.common_struct = newStruct;
		modified = true;
	}
}

let _blockIdSet = null;
function isBlock(d) {
	const blockIds = mainConfig.blockIds;
	if (!Array.isArray(blockIds) || blockIds.length === 0) return false;
	if (!_blockIdSet) _blockIdSet = new Set(blockIds);
	return _blockIdSet.has(d.user && d.user.id);
}

function removeTimeLine(d) {
	for (let i = 0; i < TIMELINE_DROP_KEYS.length; i++) {
		const s = TIMELINE_DROP_KEYS[i];
		if (d[s]) {
			delete d[s];
			modified = true;
		}
	}
	if (!Array.isArray(d.statuses)) return;
	const newStatuses = [];
	for (let i = 0; i < d.statuses.length; i++) {
		const s = d.statuses[i];
		if (!isAd(s)) {
			lvZhouHandler(s);
			if (!isBlock(s)) newStatuses.push(s);
		}
	}
	if (newStatuses.length !== d.statuses.length) {
		d.statuses = newStatuses;
		modified = true;
	}
}

function removeHomeVip(d) {
	if (d.header && d.header.vipView) {
		d.header.vipView = null;
		modified = true;
	}
	return d;
}

// 移除tab2的假通知
function removeVideoRemind(d) {
	d.bubble_dismiss_time = 0;
	d.exist_remind = false;
	d.image_dismiss_time = 0;
	d.image = '';
	d.tag_image_english = '';
	d.tag_image_english_dark = '';
	d.tag_image_normal = '';
	d.tag_image_normal_dark = '';
	modified = true;
}

// 微博详情页
function itemExtendHandler(d) {
	if (mainConfig.removeRelate || mainConfig.removeGood) {
		if (d.trend?.titles) {
			const title = d.trend.titles.title;
			if ((mainConfig.removeRelate && title === '相关推荐') || (mainConfig.removeGood && title === '博主好物种草')) {
				delete d.trend;
				modified = true;
			}
		}
	}
	if (mainConfig.removeFollow && d.follow_data) {
		d.follow_data = null;
		modified = true;
	}
	if (mainConfig.removeRewardItem && d.reward_info) {
		d.reward_info = null;
		modified = true;
	}
	if (d.page_alerts) {
		d.page_alerts = null;
		modified = true;
	}
	const picUrl = d.trend?.extra_struct?.extBtnInfo?.btn_picurl;
	if (typeof picUrl === 'string' && picUrl.indexOf('timeline_icon_ad_delete') > -1) {
		delete d.trend;
		modified = true;
	}
	if (mainConfig.modifyMenus && Array.isArray(d.custom_action_list)) {
		const itemMenusConfig = getItemMenusConfig();
		const newActions = [];
		for (let i = 0; i < d.custom_action_list.length; i++) {
			const item = d.custom_action_list[i];
			const _t = item.type;
			const add = itemMenusConfig[_t];
			if (add === undefined) {
				newActions.push(item);
			} else if (_t === 'mblog_menus_copy_url') {
				newActions.unshift(item);
			} else if (add) {
				newActions.push(item);
			}
		}
		d.custom_action_list = newActions;
		modified = true;
	}
}

function updateFollowOrder(item) {
	try {
		for (let i = 0; i < item.items.length; i++) {
			const d = item.items[i];
			if (d.itemId === 'mainnums_friends') {
				const s = d.click.modules[0].scheme;
				const next = s.replace('231093_-_selfrecomm', '231093_-_selffollowed');
				if (next !== s) {
					d.click.modules[0].scheme = next;
					modified = true;
				}
				log('updateFollowOrder success');
				return;
			}
		}
	} catch (_) {
		log('updateFollowOrder fail');
	}
}

function updateProfileSkin(item, k) {
	try {
		const profileSkin = mainConfig[k];
		if (!profileSkin) return;
		let idx = 0;
		for (let j = 0; j < item.items.length; j++) {
			const d = item.items[j];
			if (!d.image) continue;
			try {
				if (d.image.style && d.image.style.darkMode !== 'alpha') {
					d.image.style.darkMode = 'alpha';
				}
				d.image.iconUrl = profileSkin[idx++];
				if (d.dot) d.dot = [];
				modified = true;
			} catch (_) {}
		}
		log('updateProfileSkin success');
	} catch (_) {
		log('updateProfileSkin fail');
	}
}

function removeHome(d) {
	if (!Array.isArray(d.items)) return d;
	const newItems = [];
	for (let i = 0; i < d.items.length; i++) {
		let item = d.items[i];
		const itemId = item.itemId || '';
		if (itemId === 'profileme_mine') {
			if (mainConfig.removeHomeVip) item = removeHomeVip(item);
			updateFollowOrder(item);
			newItems.push(item);
		} else if (itemId === '100505_-_top8') {
			updateProfileSkin(item, 'profileSkin1');
			newItems.push(item);
		} else if (itemId === '100505_-_newcreator') {
			if (item.type === 'grid') {
				updateProfileSkin(item, 'profileSkin2');
				newItems.push(item);
			} else if (!mainConfig.removeHomeCreatorTask) {
				newItems.push(item);
			}
		} else if (HOME_DROP_IDS.has(itemId)) {
			continue;
		} else if (itemId === '100505_-_advideo') {
			if (item?.header?.title?.content === '微博之夜') continue;
		} else if (HOME_MEATTENT_RE.test(itemId)) {
			continue;
		} else {
			newItems.push(item);
		}
	}
	if (newItems.length !== d.items.length) {
		d.items = newItems;
		modified = true;
	}
	return d;
}

// 移除tab1签到
function removeCheckin(d) {
	log('remove tab1签到');
	if (d.show !== 0) {
		d.show = 0;
		modified = true;
	}
}

// 首页直播
function removeMediaHomelist(d) {
	if (mainConfig.removeLiveMedia) {
		log('remove 首页直播');
		d.data = {};
		modified = true;
	}
}

// 评论区相关和推荐内容
function removeComments(d) {
	const items = d.datas;
	if (!Array.isArray(items) || items.length === 0) return;
	const delType = new Set(['广告']);
	if (mainConfig.removeRelateItem) { delType.add('相关内容'); delType.add('相关评论'); }
	if (mainConfig.removeRecommendItem) { delType.add('推荐'); delType.add('热推'); }
	const newItems = [];
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (isAd(item.data)) continue;
		if (item.data?.user && COMMENT_DROP_USERS.has(item.data.user.name)) continue;
		if (item.type === 6 || item.type === 15) continue;
		const adType = item.adType || '';
		if (!delType.has(adType)) newItems.push(item);
	}
	if (newItems.length !== items.length) {
		d.datas = newItems;
		modified = true;
	}
	log('remove 评论区相关和推荐内容');
}

// 处理感兴趣的超话和超话里的好友
function containerHandler(d) {
	if (mainConfig.removeInterestFriendInTopic && d.card_type_name === '超话里的好友') {
		log('remove 超话里的好友');
		d.card_group = [];
		modified = true;
	}
	if (mainConfig.removeInterestTopic && d.itemid) {
		if (d.itemid.indexOf('infeed_may_interest_in') > -1 || d.itemid.indexOf('infeed_friends_recommend') > -1) {
			d.card_group = [];
			modified = true;
		}
	}
}

// 可能感兴趣的人
function userHandler(d) {
	d = removeMain(d);
	if (!mainConfig.removeInterestUser || !Array.isArray(d.items)) return d;
	const newItems = [];
	for (let i = 0; i < d.items.length; i++) {
		const item = d.items[i];
		if (item.category === 'group' && item.items?.[0]?.data?.desc === '可能感兴趣的人') {
			continue;
		}
		newItems.push(item);
	}
	if (newItems.length !== d.items.length) {
		d.items = newItems;
		modified = true;
	}
	log('removeMain sub success');
	return d;
}

function nextVideoHandler(d) {
	if (mainConfig.removeNextVideo) {
		d.statuses = [];
		d.tab_list = [];
		modified = true;
		log('nextVideoHandler');
	}
}

function tabSkinHandler(d) {
	try {
		const iconVersion = mainConfig.tabIconVersion;
		if (d.data) {
			d.data.canUse = 1;
			modified = true;
		}
		if (!iconVersion || !mainConfig.tabIconPath || iconVersion < 100) return;
		const skinList = d.data && d.data.list;
		if (Array.isArray(skinList)) {
			for (let i = 0; i < skinList.length; i++) {
				skinList[i].version = iconVersion;
				skinList[i].downloadlink = mainConfig.tabIconPath;
			}
			modified = true;
		}
		log('tabSkinHandler success');
	} catch (_) {
		log('tabSkinHandler fail');
	}
}

function skinPreviewHandler(d) {
	if (d.data && d.data.skin_info && d.data.skin_info.status !== 1) {
		d.data.skin_info.status = 1;
		modified = true;
	}
}

function log(msg) {
	if (mainConfig.isDebug) {
		console.log(msg);
	}
}

/*********************************** API *************************************/
// Minimal local-only Env shim (replaces unused Chavy Env boilerplate containing require/network/cookie code)
function Env(name) {
  return {
    name,
    getdata(k) {
      if (typeof $persistentStore !== "undefined") return $persistentStore.read(k);
      if (typeof $prefs !== "undefined") return $prefs.valueForKey(k);
      return null;
    },
    setdata(v, k) {
      if (typeof $persistentStore !== "undefined") return $persistentStore.write(String(v), k);
      if (typeof $prefs !== "undefined") return $prefs.setValueForKey(String(v), k);
      return false;
    },
    log(...args) {
      console.log(args.join(" "));
    },
    done(obj = {}) {
      if (typeof $done === "function") $done(obj);
    },
  };
}

/*****************************************************************************/

  } catch (_) {
    if (typeof $done === "function") $done({});
  }
})();
