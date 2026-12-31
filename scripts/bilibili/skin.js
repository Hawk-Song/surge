// Self-hosted Surge-only script in Hawk-Song/surge.
// Feature: Paid garment (skin / loading / player progress icon) selector & local applicator for BiliBili iOS/iPadOS App.
// Reference: nekosayax/bilibiliEx (AGPL-3.0), adapted for Hawk-Song/surge security standards.
// Network: Only calls official https://api.bilibili.com/x/garb/* endpoints when the user browses/selects skins.
// Storage: Persists selected skin metadata in Surge $persistentStore under key "Biliverse.Skin".
// Zero third-party hosts, zero telemetry, zero external icon/UI dependencies.

const SKIN_STORAGE_KEY = "Biliverse.Skin";
const GARB_API_BASE = "https://api.bilibili.com";
const ALLOWED_APP_HOSTS = new Set(["app.bilibili.com", "app.biliapi.net", "app.biliapi.com"]);
const ALLOWED_SKIN_PATH_PREFIX = "/bili-skin/";

function parseUnlockEnabled() {
	try {
		if (typeof $argument === "string" && $argument) {
			const trimmed = $argument.trim();
			if (trimmed.startsWith("{")) {
				const parsed = JSON.parse(trimmed);
				if (parsed.Storage === "database") return true;
				if ("Skin.Unlock" in parsed) {
					const v = parsed["Skin.Unlock"];
					return v === true || v === 1 || v === "true" || v === "1";
				}
			} else {
				const map = {};
				for (const part of trimmed.split("&")) {
					const eq = part.indexOf("=");
					if (eq < 0) continue;
					const k = part.slice(0, eq).trim();
					const v = part.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
					map[k] = v;
				}
				if (map.Storage === "database") return true;
				if ("Skin.Unlock" in map) {
					return map["Skin.Unlock"] === "true" || map["Skin.Unlock"] === "1";
				}
			}
		} else if ($argument && typeof $argument === "object") {
			if ($argument.Storage === "database") return true;
			const v = "Skin.Unlock" in $argument ? $argument["Skin.Unlock"] : $argument.Skin && $argument.Skin.Unlock;
			if (v !== undefined) {
				return v === true || v === 1 || v === "true" || v === "1";
			}
		}
	} catch {}
	return true;
}

function readSavedSkin() {
	try {
		if (typeof $persistentStore === "undefined") return null;
		const stored = $persistentStore.read(SKIN_STORAGE_KEY);
		if (!stored) return null;
		const skin = JSON.parse(stored);
		return skin && typeof skin === "object" && typeof skin.name === "string" ? skin : null;
	} catch {
		return null;
	}
}

function writeSavedSkin(value) {
	try {
		if (typeof $persistentStore === "undefined") return false;
		const serialized = value === null ? "" : JSON.stringify(value);
		return $persistentStore.write(serialized, SKIN_STORAGE_KEY) !== false;
	} catch {
		return false;
	}
}

function replyLocal(status, contentType, body) {
	$done({
		response: {
			status,
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "no-store",
			},
			body,
		},
	});
}

function escapeHtml(text) {
	return String(text)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function escapeInlineJson(value) {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

function normalizeColorMode(value, fallback) {
	return value === "light" || value === "dark" ? value : fallback;
}

function sanitizeHttpUrl(value) {
	if (typeof value !== "string" || !value) return "";
	try {
		const parsed = new URL(value);
		return /^https?:$/i.test(parsed.protocol) ? value : "";
	} catch {
		return "";
	}
}

function garbGet(path, done) {
	if (typeof $httpClient === "undefined" || typeof $httpClient.get !== "function") {
		done(null);
		return;
	}
	$httpClient.get(
		{
			url: GARB_API_BASE + path,
			headers: { "User-Agent": "Mozilla/5.0" },
			timeout: 15,
		},
		(error, response, data) => {
			if (error || !response || response.status !== 200) {
				done(null);
				return;
			}
			let parsed = null;
			try {
				parsed = JSON.parse(data);
			} catch {}
			done(parsed);
		},
	);
}

function extractSkinItems(list) {
	return (Array.isArray(list) ? list : [])
		.filter(item => item && item.part_id === 6 && item.item_id && item.name)
		.map(item => ({
			item_id: item.item_id,
			name: item.name,
			cover: (item.properties && item.properties.image_cover) || "",
		}));
}

function extractSkinModes(detail) {
	const items = detail && detail.data && detail.data.suit_items;
	if (!items || !items.skin) return null;
	const skins = Array.isArray(items.skin) ? items.skin : [items.skin];
	const modes = [
		...new Set(
			skins
				.map(item => item && item.properties && item.properties.color_mode)
				.filter(mode => mode === "light" || mode === "dark"),
		),
	];
	return modes.length === 2 ? modes : [];
}

function trimSuitDetail(detail) {
	const items = detail && detail.data && detail.data.suit_items;
	if (!items || !items.skin) return null;
	const pick = value => (Array.isArray(value) ? value[0] : value);
	const pickProps = (item, keys) => {
		if (!item || !item.properties) return item;
		const properties = {};
		for (const key of keys) {
			if (key in item.properties) properties[key] = item.properties[key];
		}
		return { item_id: item.item_id, name: item.name, properties };
	};
	const skins = Array.isArray(items.skin) ? items.skin : [items.skin];
	return {
		code: detail.code,
		data: {
			item_id: detail.data.item_id,
			name: detail.data.name,
			suit_items: {
				skin: skins.map(item =>
					pickProps(item, [
						"color_mode",
						"image_preview",
						"ver",
						"package_url",
						"package_md5",
						"color",
						"color_second_page",
						"tail_color",
						"tail_color_selected",
						"head_myself_mp4_play",
						"tail_icon_mode",
					]),
				),
				loading: pickProps(pick(items.loading), ["ver", "loading_url"]),
				play_icon: pickProps(pick(items.play_icon), [
					"icon",
					"icon_hash",
					"drag_icon",
					"drag_icon_hash",
					"drag_left_png",
					"middle_png",
					"drag_right_png",
				]),
			},
		},
	};
}

function assembleSkin(detail, mode) {
	const items = detail && detail.data && detail.data.suit_items;
	if (!items || !items.skin) return null;
	const pick = value => (Array.isArray(value) ? value[0] : value);
	const skins = Array.isArray(items.skin) ? items.skin : [items.skin];
	const skin = mode ? skins.find(item => item && item.properties && item.properties.color_mode === mode) : skins[0];
	if (!skin || !skin.properties) return null;
	const p = skin.properties;
	const packageUrl = sanitizeHttpUrl(p.package_url);
	if (!packageUrl) return null;
	const userEquip = {
		id: Number(skin.item_id) || 0,
		name: String(skin.name || "").slice(0, 120),
		preview: sanitizeHttpUrl(p.image_preview),
		ver: Number(p.ver) || 0,
		package_url: packageUrl,
		package_md5: typeof p.package_md5 === "string" ? p.package_md5 : "",
		data: {
			color_mode: normalizeColorMode(p.color_mode, "light"),
			color: typeof p.color === "string" ? p.color : "",
			color_second_page: typeof p.color_second_page === "string" ? p.color_second_page : "",
			side_bg_color: "",
			tail_color: typeof p.tail_color === "string" ? p.tail_color : "",
			tail_color_selected: typeof p.tail_color_selected === "string" ? p.tail_color_selected : "",
			tail_icon_ani: false,
			tail_icon_ani_mode: "once",
			head_myself_mp4_play: typeof p.head_myself_mp4_play === "string" ? p.head_myself_mp4_play : "",
			pub_btn_shade_color_top: "",
			pub_btn_shade_color_bottom: "",
			pub_btn_plus_color: "",
			tail_icon_mode: typeof p.tail_icon_mode === "string" ? p.tail_icon_mode : "img",
		},
	};
	const loading = pick(items.loading);
	const loadingUrl = loading && loading.properties ? sanitizeHttpUrl(loading.properties.loading_url) : "";
	const loadEquip = loadingUrl
		? {
				id: Number(loading.item_id) || 0,
				name: String(loading.name || "").slice(0, 120),
				ver: loading.properties.ver,
				loading_url: loadingUrl,
			}
		: null;
	const play = pick(items.play_icon);
	const playProps = play && play.properties ? play.properties : {};
	const playerIcon = {
		url1: sanitizeHttpUrl(playProps.icon),
		hash1: typeof playProps.icon_hash === "string" ? playProps.icon_hash : "",
		url2: sanitizeHttpUrl(playProps.drag_icon),
		hash2: typeof playProps.drag_icon_hash === "string" ? playProps.drag_icon_hash : "",
		drag_left_png: sanitizeHttpUrl(playProps.drag_left_png),
		middle_png: sanitizeHttpUrl(playProps.middle_png),
		drag_right_png: sanitizeHttpUrl(playProps.drag_right_png),
	};
	return {
		item_id: Number(detail.data.item_id) || 0,
		name: String(detail.data.name || skin.name || "").slice(0, 120),
		user_equip: userEquip,
		load_equip: loadEquip,
		player_icon: Object.values(playerIcon).some(Boolean) ? playerIcon : null,
	};
}

function handleSkinResponse(url) {
	if (!ALLOWED_APP_HOSTS.has(url.hostname) || url.pathname !== "/x/resource/show/skin") {
		$done({});
		return;
	}
	if (!parseUnlockEnabled()) {
		$done({});
		return;
	}
	const skin = readSavedSkin();
	if (!skin || !skin.user_equip) {
		$done({});
		return;
	}
	if (typeof $response.body !== "string" || !$response.body) {
		$done({});
		return;
	}
	let body;
	try {
		body = JSON.parse($response.body);
	} catch {
		$done({});
		return;
	}
	if (!body || body.code !== 0 || !body.data || typeof body.data !== "object") {
		$done({});
		return;
	}
	delete body.data.common_equip;
	body.data.user_equip = skin.user_equip;
	if (skin.load_equip) body.data.load_equip = skin.load_equip;
	$done({ body: JSON.stringify(body) });
}

function handleSkinRequest(url) {
	if (!ALLOWED_APP_HOSTS.has(url.hostname) || !url.pathname.startsWith(ALLOWED_SKIN_PATH_PREFIX)) {
		$done({});
		return;
	}
	if (!parseUnlockEnabled()) {
		replyLocal(404, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
		return;
	}
	const pathname = url.pathname;
	if (pathname === "/bili-skin/") {
		replyLocal(200, "text/html; charset=utf-8", renderSkinPage());
		return;
	}
	if (pathname === "/bili-skin/list") {
		const anchor = url.searchParams.get("anchor_id") || "";
		const group = url.searchParams.get("group_id_v2") || "0";
		const sort = url.searchParams.get("sort_type") || "0";
		if (!/^[0-8]$/.test(group) || !/^[0-2]$/.test(sort)) {
			replyLocal(400, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
			return;
		}
		garbGet(
			`/x/garb/vas/goods/list?anchor_id=${encodeURIComponent(anchor)}&ps=20&biz_type=1&group_id_v2=${group}&sort_type=${sort}`,
			body => {
				if (!body || body.code !== 0 || !body.data || !Array.isArray(body.data.list)) {
					replyLocal(500, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
					return;
				}
				const { list, anchor_id, has_more } = body.data;
				const items = list
					.filter(item => item && item.item_id && item.name)
					.map(({ item_id, name, cover }) => ({ item_id, name, cover: cover || "" }));
				replyLocal(
					200,
					"application/json; charset=utf-8",
					JSON.stringify({
						ok: true,
						items,
						anchor_id: anchor_id == null ? "" : String(anchor_id),
						has_more: has_more === true || Number(has_more) === 1,
					}),
				);
			},
		);
		return;
	}
	if (pathname === "/bili-skin/search") {
		const pn = Math.max(1, Number.parseInt(url.searchParams.get("pn") || "1", 10) || 1);
		const keyWord = url.searchParams.get("key_word") || "";
		garbGet(`/x/garb/v2/mall/home/search?key_word=${encodeURIComponent(keyWord)}&ps=20&pn=${pn}`, body => {
			if (!body || body.code !== 0 || !body.data) {
				replyLocal(500, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
				return;
			}
			replyLocal(200, "application/json; charset=utf-8", JSON.stringify({ ok: true, items: extractSkinItems(body.data.list) }));
		});
		return;
	}
	if (pathname === "/bili-skin/detail") {
		const itemId = Number.parseInt(url.searchParams.get("item_id") || "0", 10);
		if (!Number.isInteger(itemId) || itemId <= 0) {
			replyLocal(400, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
			return;
		}
		garbGet(`/x/garb/v2/mall/suit/detail?item_id=${itemId}`, body => {
			const modes = body && body.code === 0 ? extractSkinModes(body) : null;
			if (!modes) {
				replyLocal(500, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
				return;
			}
			replyLocal(
				200,
				"application/json; charset=utf-8",
				JSON.stringify({ ok: true, modes, detail: trimSuitDetail(body) }),
			);
		});
		return;
	}
	if (pathname === "/bili-skin/select") {
		const itemId = Number.parseInt(url.searchParams.get("item_id") || "0", 10);
		const rawMode = url.searchParams.get("color_mode") || "";
		const mode = rawMode === "light" || rawMode === "dark" ? rawMode : "";
		let cached = null;
		try {
			const parsed = JSON.parse($request.body || "{}");
			if (parsed && parsed.detail && parsed.detail.data && parsed.detail.data.suit_items) cached = parsed.detail;
		} catch {}
		const finish = detail => {
			const skin = detail ? assembleSkin(detail, mode) : null;
			if (!skin) {
				replyLocal(500, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
				return;
			}
			const ok = writeSavedSkin(skin);
			replyLocal(
				ok ? 200 : 500,
				"application/json; charset=utf-8",
				JSON.stringify({ ok, name: skin.name, mode: skin.user_equip.data.color_mode }),
			);
		};
		if (cached) {
			finish(cached);
		} else if (Number.isInteger(itemId) && itemId > 0) {
			garbGet(`/x/garb/v2/mall/suit/detail?item_id=${itemId}`, body => finish(body && body.code === 0 ? body : null));
		} else {
			replyLocal(400, "application/json; charset=utf-8", JSON.stringify({ ok: false }));
		}
		return;
	}
	if (pathname === "/bili-skin/reset") {
		const ok = writeSavedSkin(null);
		replyLocal(ok ? 200 : 500, "application/json; charset=utf-8", JSON.stringify({ ok }));
		return;
	}
	$done({});
}

function renderSkinPage() {
	const skin = readSavedSkin();
	const filters = labels =>
		labels
			.map((label, index) => `        <button type="button" value="${index}" aria-pressed="${index === 0}">${label}</button>`)
			.join("\n");
	const rawId = skin ? Number(skin.item_id) : 0;
	const currentId = Number.isFinite(rawId) && rawId > 0 ? rawId : 0;
	const currentMode = normalizeColorMode(skin && skin.user_equip && skin.user_equip.data ? skin.user_equip.data.color_mode : "", "");
	return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>个性装扮</title>
  <style>
    :root {
      color-scheme: light;
      --accent: #fb7299;
      --accent-soft: #ffe3ec;
      --bg: #f5f6f8;
      --card: #fff;
      --text: #1c232b;
      --muted: #586472;
      --line: #e6e9ed;
      --blue: #d94b78;
      --gutter: 16px;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        color-scheme: dark;
        --bg: #101215;
        --card: #1c2025;
        --text: #eef1f5;
        --muted: #acb6c1;
        --line: #32383f;
        --blue: #ff8fb1;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    * { -webkit-tap-highlight-color: transparent; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font: 15px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      -webkit-text-size-adjust: 100%;
    }
    button, input { padding: 0; border: 0; font: inherit; color: inherit; background: none; }
    button { flex: none; white-space: nowrap; cursor: pointer; touch-action: manipulation; }
    button:disabled { opacity: .45; cursor: default; }
    button:enabled:active { opacity: .7; }
    .clip { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .page, .bar-inner {
      max-width: 672px;
      margin: auto;
      padding-left: calc(var(--gutter) + env(safe-area-inset-left));
      padding-right: calc(var(--gutter) + env(safe-area-inset-right));
    }
    .page { padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
    .page.choosing { padding-bottom: calc(152px + env(safe-area-inset-bottom)); }
    header {
      margin: 0 calc(-1 * var(--gutter));
      padding: calc(12px + env(safe-area-inset-top)) var(--gutter) 0;
      background: var(--card);
    }
    .title, .current { display: flex; align-items: center; gap: 10px; min-height: 44px; }
    h1 { margin: 0; font-size: 22px; font-weight: 600; }
    #search { display: grid; place-items: center; width: 44px; height: 44px; margin: 0 -10px 0 auto; }
    #search[aria-expanded="true"] { color: var(--blue); }
    #searchForm { padding: 8px 0 4px; }
    #keyword {
      display: block;
      width: 100%;
      height: 40px;
      padding: 0 12px;
      border-radius: 9px;
      background: var(--bg);
      font-size: 16px;
      -webkit-appearance: none;
    }
    #keyword:focus { outline: none; }
    #keyword::placeholder { color: var(--muted); font-size: 14px; }
    .current { font-size: 14px; color: var(--muted); }
    .current > span:first-child { flex: none; white-space: nowrap; }
    #current { color: var(--text); }
    #reset { min-height: 44px; margin-left: auto; color: var(--blue); }
    .categories {
      display: flex;
      gap: 8px;
      margin: 0 calc(-1 * var(--gutter));
      padding: 8px var(--gutter) 12px;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .categories::-webkit-scrollbar { display: none; }
    .categories button {
      height: 34px;
      padding: 0 var(--gutter);
      border-radius: 8px;
      background: var(--bg);
      font-size: 14px;
    }
    .categories [aria-pressed="true"], .primary { background: var(--accent); color: #fff; font-weight: 600; }
    .sort { display: flex; border-top: 1px solid var(--line); color: var(--muted); font-size: 14px; }
    .sort button { position: relative; flex: 1; height: 44px; }
    .sort [aria-pressed="true"] { color: var(--blue); font-weight: 600; }
    .sort [aria-pressed="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0 0;
      margin: auto;
      width: 22px;
      height: 3px;
      border-radius: 2px;
      background: var(--accent);
    }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; padding-top: 12px; }
    .item {
      position: relative;
      isolation: isolate;
      min-width: 0;
      border-radius: 12px;
      overflow: hidden;
      background: var(--card);
      text-align: left;
    }
    .cover {
      display: grid;
      position: relative;
      place-items: center;
      aspect-ratio: 3 / 4;
      background: var(--line);
      color: var(--muted);
      font-size: 13px;
    }
    .cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .caption { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 10px; font-weight: 500; }
    .item[aria-current="true"]::before {
      content: "使用中";
      position: absolute;
      z-index: 1;
      top: 8px;
      left: 8px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--card);
      color: var(--text);
      font-size: 12px;
    }
    .item[aria-pressed="true"]::after { content: ""; position: absolute; inset: 0; border: 2px solid var(--accent); border-radius: inherit; }
    .item[aria-pressed="true"] .caption { background: var(--accent); color: #fff; font-weight: 600; }
    .tail { padding: 22px 0; color: var(--muted); text-align: center; font-size: 14px; }
    #retry { padding: 8px; color: var(--blue); font-weight: 600; }
    .bar {
      position: fixed;
      z-index: 2;
      bottom: 0;
      left: 0;
      right: 0;
      padding: 10px 0 calc(4px + env(safe-area-inset-bottom) * 0.55);
      border-top: 1px solid var(--line);
      background: var(--card);
    }
    .bar-inner { display: flex; flex-direction: column; gap: 8px; }
    .bar-row { display: flex; align-items: center; gap: 12px; width: 100%; }
    .bar button { height: 46px; padding: 0 14px; border-radius: 9px; font-weight: 600; }
    #modes {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-top: 7px;
      border-top: 1px solid var(--line);
      color: var(--muted);
      font-size: 13px;
    }
    .mode-options {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 2px;
      width: 152px;
      padding: 2px;
      border-radius: 9px;
      background: var(--bg);
    }
    #modes button { height: 36px; padding: 0; border-radius: 7px; font-size: 14px; font-weight: 500; }
    #modes [aria-pressed="true"] {
      background: var(--card);
      color: var(--blue);
      box-shadow: inset 0 0 0 1px var(--accent);
      font-weight: 600;
    }
    #preview { flex: none; width: 34px; border-radius: 6px; overflow: hidden; }
    #preview:empty { display: none; }
    .choice { flex: 1; min-width: 0; }
    .choice small { display: block; color: var(--muted); font-size: 13px; }
    #cancel { background: var(--bg); }
    #toast {
      position: fixed;
      z-index: 3;
      top: 40%;
      left: 50%;
      transform: translateX(-50%);
      padding: 10px 18px;
      border-radius: 9px;
      background: #252c34;
      color: #fff;
      font-size: 14px;
      white-space: nowrap;
      pointer-events: none;
    }
    #toast:empty { display: none; }
  </style>
</head>
<body>
  <main class="page">
    <header>
      <div class="title">
        <h1>个性装扮</h1>
        <button type="button" id="search" aria-label="搜索皮肤" aria-expanded="false" aria-controls="searchForm">
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg>
        </button>
      </div>
      <form id="searchForm" role="search" hidden>
        <input id="keyword" type="search" placeholder="搜索皮肤名称" aria-label="皮肤名称" enterkeyhint="search" autocomplete="off">
      </form>
      <div class="current">
        <span>当前皮肤</span>
        <span class="clip" id="current">${skin ? escapeHtml(skin.name) : "默认皮肤"}</span>
        <button type="button" id="reset">恢复默认</button>
      </div>
      <div class="categories" id="categories" role="group" aria-label="分类">
${filters(["全部", "游戏", "虚拟", "原创", "动画", "影视综", "自有IP", "赛事", "娱乐"])}
      </div>
      <div class="sort" id="sort" role="group" aria-label="排序">
${filters(["综合排序", "销量", "最新"])}
      </div>
    </header>
    <div class="grid" id="grid" aria-label="皮肤套装"></div>
    <div class="tail" id="tail">
      <span role="status" id="status"></span>
      <button type="button" id="retry" hidden>重试</button>
    </div>
  </main>
  <footer class="bar" id="dock" hidden>
    <div class="bar-inner">
      <div class="bar-row">
        <div class="cover" id="preview"></div>
        <div class="choice" aria-live="polite"><small>已选择</small><div class="clip" id="chosen"></div></div>
        <button type="button" id="cancel">取消</button>
        <button type="button" class="primary" id="save">确认换肤</button>
      </div>
      <div id="modes" role="group" aria-labelledby="mode-label" hidden>
        <span id="mode-label">主题版本</span>
        <div class="mode-options">
          <button type="button" data-mode="light" aria-pressed="false">浅色</button>
          <button type="button" data-mode="dark" aria-pressed="false">深色</button>
        </div>
      </div>
    </div>
  </footer>
  <div id="toast" role="status"></div>
  <script>
    const byId = id => document.getElementById(id);
    const grid = byId("grid");
    const search = byId("search");
    const form = byId("searchForm");
    const keyword = byId("keyword");
    const categories = byId("categories");
    const sort = byId("sort");
    const reset = byId("reset");
    const save = byId("save");
    const cancel = byId("cancel");
    const retry = byId("retry");
    const statusText = byId("status");
    let currentId = ${currentId};
    let currentMode = ${escapeInlineJson(currentMode)};
    let pending = null;
    let pendingMode = "";
    let saving = false;
    let chooseSeq = 0;
    const modeCache = new Map();
    const detailCache = new Map();
    let query;
    let toastTimer;

    function toast(message) {
      clearTimeout(toastTimer);
      byId("toast").textContent = message;
      toastTimer = setTimeout(() => byId("toast").textContent = "", 1800);
    }
    function cover(container, url) {
      const fallback = container.id === "preview" ? "" : "暂无封面";
      container.textContent = "";
      if (!url) { container.textContent = fallback; return; }
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.onerror = () => image.replaceWith(fallback);
      image.src = url;
      container.appendChild(image);
    }
    const itemMap = new Map();
    function mark(button) {
      const id = Number(button.dataset.id);
      button.setAttribute("aria-current", id === currentId);
      button.setAttribute("aria-pressed", id === (pending ? pending.item_id : currentId));
    }
    function showModes(modes) {
      const box = byId("modes");
      box.hidden = !modes.length;
      box.querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", button.dataset.mode === pendingMode));
    }
    function cachePut(cache, key, value) {
      cache.delete(key);
      cache.set(key, value);
      while (cache.size > 20) cache.delete(cache.keys().next().value);
    }
    async function probe(item, seq) {
      if (modeCache.has(item.item_id)) { applyModes(item, modeCache.get(item.item_id)); return; }
      save.disabled = true;
      let modes = [], ok = false;
      try {
        const res = await fetch("/bili-skin/detail?item_id=" + item.item_id);
        const result = await res.json();
        if (result.ok && Array.isArray(result.modes)) { modes = result.modes; ok = true; }
        if (ok && result.detail) cachePut(detailCache, item.item_id, result.detail);
      } catch {}
      if (ok) cachePut(modeCache, item.item_id, modes);
      if (seq === chooseSeq) applyModes(item, modes);
    }
    function applyModes(item, modes) {
      if (!modes.length && item.item_id === currentId) { choose(null); return; }
      pendingMode = modes.length ? (item.item_id === currentId && modes.includes(currentMode) ? currentMode : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : "";
      showModes(modes);
      save.disabled = false;
    }
    function choose(item) {
      if (saving) return;
      chooseSeq++;
      pending = item && (!pending || item.item_id !== pending.item_id) ? item : null;
      pendingMode = "";
      showModes([]);
      save.disabled = false;
      byId("dock").hidden = !pending;
      document.querySelector("main").classList.toggle("choosing", !!pending);
      if (pending) {
        byId("chosen").textContent = pending.name;
        cover(byId("preview"), pending.cover);
        save.textContent = pending.item_id ? "确认换肤" : "确认恢复";
        if (pending.item_id) probe(pending, chooseSeq);
      }
      grid.querySelectorAll('[aria-pressed="true"], [aria-current="true"], [data-id="' + (pending ? pending.item_id : currentId) + '"]').forEach(mark);
    }
    byId("modes").querySelectorAll("button").forEach(button => {
      button.onclick = () => { if (!saving) { pendingMode = button.dataset.mode; showModes(["light", "dark"]); } };
    });
    grid.onclick = event => {
      const btn = event.target && event.target.closest ? event.target.closest("button.item") : null;
      if (!btn || !grid.contains(btn)) return;
      const item = itemMap.get(Number(btn.dataset.id));
      if (item) choose(item);
    };
    reset.disabled = !currentId;
    reset.onclick = () => choose({ item_id: 0, name: "默认皮肤" });
    cancel.onclick = () => choose(null);
    save.onclick = async () => {
      if (!pending || saving || save.disabled) return;
      saving = true;
      const item = pending, mode = pendingMode;
      const action = item.item_id ? "select?item_id=" + item.item_id + (mode ? "&color_mode=" + mode : "") : "reset";
      save.disabled = cancel.disabled = reset.disabled = true;
      save.textContent = "保存中…";
      let saved = false;
      try {
        const res = await fetch("/bili-skin/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(detailCache.has(item.item_id) ? { detail: detailCache.get(item.item_id) } : {}) });
        const result = await res.json();
        if (!result.ok) throw new Error();
        saved = true;
        currentId = item.item_id;
        currentMode = result.mode || mode;
        byId("current").textContent = result.name || item.name;
        toast(currentId ? "皮肤已保存，重启 App 生效" : "已恢复默认，重启 App 生效");
      } catch {
        toast("保存失败，请重试");
      } finally {
        saving = false;
        save.disabled = cancel.disabled = false;
        reset.disabled = !currentId;
        save.textContent = item.item_id ? "确认换肤" : "确认恢复";
        if (saved) choose(null);
      }
    };
    function buildCard(item) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "item";
      button.dataset.id = item.item_id;
      button.innerHTML = '<span class="cover"></span><span class="caption"><span class="clip"></span></span>';
      cover(button.firstElementChild, item.cover);
      button.querySelector(".clip").textContent = item.name;
      mark(button);
      return button;
    }
    const tailEl = byId("tail");
    let tailVisible = false;
    async function load() {
      const state = query;
      if (state.loading || state.done) return;
      state.loading = true;
      retry.hidden = true;
      statusText.textContent = "加载中…";
      const url = state.keyword
        ? "/bili-skin/search?pn=" + state.page + "&key_word=" + encodeURIComponent(state.keyword)
        : "/bili-skin/list?group_id_v2=" + state.group + "&sort_type=" + state.sort + "&anchor_id=" + encodeURIComponent(state.anchor);
      try {
        const res = await fetch(url);
        const result = await res.json();
        if (state !== query) return;
        if (!result.ok || !Array.isArray(result.items)) throw new Error();
        const before = state.ids.size;
        const frag = document.createDocumentFragment();
        for (const item of result.items) {
          item.item_id = Number(item.item_id);
          if (!item.item_id || state.ids.has(item.item_id)) continue;
          state.ids.add(item.item_id);
          itemMap.set(item.item_id, item);
          frag.appendChild(buildCard(item));
        }
        if (frag.childNodes.length) grid.appendChild(frag);
        if (state.keyword) { state.page++; state.done = state.ids.size === before; }
        else { state.anchors.add(state.anchor); state.anchor = result.anchor_id; state.done = !result.has_more || !state.anchor || state.anchors.has(state.anchor); }
        statusText.textContent = state.done ? (state.ids.size ? "已经到底了" : state.keyword ? "没有找到相关套装" : "暂无套装") : "";
        if (tailVisible && !state.done) requestAnimationFrame(load);
      } catch {
        if (state !== query) return;
        statusText.textContent = "加载失败";
        retry.hidden = false;
      } finally {
        state.loading = false;
      }
    }
    function checkBottom() {
      if (!query.loading && !query.done && retry.hidden && tailEl.getBoundingClientRect().top < window.innerHeight + 200) load();
    }
    function restart(value, group, order) {
      query = { keyword: value, group, sort: order, page: 1, anchor: "", anchors: new Set(), ids: new Set(), loading: false, done: false };
      itemMap.clear();
      grid.textContent = "";
      for (const button of categories.children) button.setAttribute("aria-pressed", !value && button.value === group);
      for (const button of sort.children) button.setAttribute("aria-pressed", !value && button.value === order);
      window.scrollTo(0, 0);
      load();
    }
    function closeSearch() { form.hidden = true; search.setAttribute("aria-expanded", "false"); keyword.value = ""; }
    search.onclick = () => {
      if (form.hidden) { form.hidden = false; search.setAttribute("aria-expanded", "true"); keyword.focus(); }
      else { closeSearch(); if (query.keyword) restart("", query.group, query.sort); }
    };
    form.onsubmit = event => { event.preventDefault(); keyword.blur(); restart(keyword.value.trim(), query.group, query.sort); };
    keyword.oninput = () => { if (!keyword.value && query.keyword) restart("", query.group, query.sort); };
    for (const row of [categories, sort]) {
      for (const button of row.children) {
        button.onclick = () => {
          closeSearch();
          if (button.getAttribute("aria-pressed") === "true") return;
          if (row === categories) restart("", button.value, query.sort);
          else restart("", query.group, button.value);
        };
      }
    }
    retry.onclick = load;
    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver(entries => {
        tailVisible = entries.some(e => e.isIntersecting);
        if (tailVisible && !query.loading && !query.done && retry.hidden) load();
      }, { rootMargin: "200px" });
      io.observe(tailEl);
    } else {
      window.addEventListener("scroll", checkBottom, { passive: true });
      window.addEventListener("resize", checkBottom);
    }
    restart("", "0", "0");
  </script>
</body>
</html>`;
}

(function main() {
	try {
		if (typeof $request === "undefined" || !$request || typeof $request.url !== "string" || !$request.url) {
			$done({});
			return;
		}
		const url = new URL($request.url);
		if (typeof $response !== "undefined" && $response) {
			handleSkinResponse(url);
		} else {
			handleSkinRequest(url);
		}
	} catch {
		$done({});
	}
})();
