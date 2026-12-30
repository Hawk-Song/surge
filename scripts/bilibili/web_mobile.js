/**
 * Surge 6 Local Mobile-Responsive Adapter for Bilibili Desktop Web
 *
 * Purpose:
 * - Injects a full-bleed mobile viewport meta tag (with viewport-fit=cover),
 *   responsive CSS (scoped to max-width 960px so wide desktop viewports remain
 *   untouched), and an optional tiny same-tab link helper for standalone PWA
 *   mode into Bilibili Desktop HTML pages (Home, Video Watch, Search, Space,
 *   and Dynamic Feed).
 *
 * Security & privacy invariants:
 * - Zero external network calls (no $httpClient, no fetch, no XHR).
 * - Zero persistent storage reads/writes.
 * - Strictly HTML responses only; non-HTML responses pass through untouched.
 * - Preserves full-screen video playback and Vue hydration (pure CSS layout,
 *   zero DOM reparenting).
 */

function parseArgs(rawArg) {
  const cfg = {
    hideBanner: true,
    feedColumns: 2,
    sameTabInPwa: true,
    hideAdsAndClutter: true,
  };
  if (typeof rawArg !== "string" || !rawArg.trim()) return cfg;
  for (const part of rawArg.split("&")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, "").toLowerCase();
    if (key === "hideBanner") {
      cfg.hideBanner = val !== "false" && val !== "0";
    } else if (key === "feedColumns") {
      const n = Number.parseInt(val, 10);
      if (n === 1 || n === 2) cfg.feedColumns = n;
    } else if (key === "sameTabInPwa") {
      cfg.sameTabInPwa = val !== "false" && val !== "0";
    } else if (key === "hideAdsAndClutter") {
      cfg.hideAdsAndClutter = val !== "false" && val !== "0";
    }
  }
  return cfg;
}

function findHeaderKey(headers, lowerName) {
  if (!headers || typeof headers !== "object") return null;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lowerName) return k;
  }
  return null;
}

function buildMobileCss(cfg) {
  const feedCols = cfg.feedColumns === 1 ? "1fr" : "repeat(2, minmax(0, 1fr))";
  const bannerBlock = cfg.hideBanner
    ? `
  .bili-header .bili-header__banner,
  .bili-header__banner {
    display: none !important;
  }`
    : `
  .bili-header .bili-header__banner,
  .bili-header__banner {
    min-inline-size: 0 !important;
    inline-size: 100% !important;
    block-size: 108px !important;
    min-block-size: 108px !important;
  }
  .bili-header .bili-header__banner .header-banner__inner {
    padding: 0 12px !important;
    max-inline-size: 100% !important;
  }`;

  const clutterBlock = cfg.hideAdsAndClutter
    ? `
  .fixed-sidenav-storage,
  .palette-button-wrap,
  .side-buttons-container,
  .desktop-download-tip,
  .download-client-trigger,
  .bili-header .left-entry .left-entry__item:not(.home-page-entry):not(:first-child),
  .bili-header .left-entry > li:not(:first-child),
  .bili-header .right-entry .right-entry-item--upload,
  .bili-header .right-entry .vip-wrap,
  .bili-header .right-entry .right-entry__loading,
  .bili-header .right-entry > .v-popover-wrap:nth-child(n+3),
  .bili-header .right-entry > li:nth-child(n+3),
  .ad-report,
  #slide_ad,
  .slide-ad-exp,
  .video-card-ad-small,
  .ad-floor-exp,
  .pop-live-small-mode,
  .activity-m-v1,
  .floor-single-card,
  .recommended-swipe,
  .browser-tip,
  .bpx-player-ctrl-wide,
  .bpx-player-ctrl-web {
    display: none !important;
  }`
    : "";

  return `
@media (max-width: 960px) {
  :root {
    --layout-padding: 12px !important;
    --bili-mobile-bar-h: 54px;
  }

  html {
    -webkit-text-size-adjust: 100% !important;
    inline-size: 100% !important;
    max-inline-size: 100% !important;
    scroll-padding-block-start: calc(var(--bili-mobile-bar-h) + env(safe-area-inset-top, 0px) + 8px) !important;
  }

  body {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    margin: 0 !important;
    padding-block-end: env(safe-area-inset-bottom, 0px) !important;
    overflow-wrap: break-word !important;
    background: var(--bg1, #ffffff) !important;
  }

  #app,
  #video-page-app,
  .bili-feed4,
  main.bili-feed4-layout,
  .bili-feed4-layout,
  .feed2,
  .recommended-container_overseas,
  .recommended-container_floor-aside,
  .search-page,
  .search-page-wrapper,
  .search-layout,
  .search-content,
  .i_wrapper {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    margin-inline: 0 !important;
    box-sizing: border-box !important;
  }

  img,
  picture,
  video {
    max-inline-size: 100% !important;
  }

  /* ==================== Top Header Bar ==================== */
  #biliMainHeader {
    min-block-size: calc(var(--bili-mobile-bar-h) + env(safe-area-inset-top, 0px)) !important;
    inline-size: 100% !important;
  }

  .bili-header,
  .bili-header.bili-header--large,
  .bili-header.fixed-header {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    min-block-size: 0 !important;
    position: relative !important;
  }

  ${bannerBlock}

  .bili-header .bili-header__bar,
  .bili-header__bar,
  .bili-header__bar.mini-header,
  .bili-header__menu.bili-header__bar {
    position: sticky !important;
    inset-block-start: 0 !important;
    inset-inline: 0 !important;
    z-index: 1002 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    gap: 8px !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    min-block-size: calc(var(--bili-mobile-bar-h) + env(safe-area-inset-top, 0px)) !important;
    padding-block-start: calc(6px + env(safe-area-inset-top, 0px)) !important;
    padding-block-end: 6px !important;
    padding-inline-start: max(10px, env(safe-area-inset-left, 0px)) !important;
    padding-inline-end: max(10px, env(safe-area-inset-right, 0px)) !important;
    box-sizing: border-box !important;
    background: var(--bg1, rgba(255, 255, 255, 0.96)) !important;
    color: var(--text1, #18191c) !important;
    border-block-end: 1px solid var(--line_regular, rgba(0, 0, 0, 0.08)) !important;
    box-shadow: none !important;
  }

  .bili-header__bar a,
  .bili-header__bar .left-entry__item-trigger,
  .bili-header__bar .left-entry__title,
  .bili-header__bar .mini-header__title,
  .bili-header__bar .trigger-text,
  .bili-header__bar .right-entry-text,
  .bili-header__bar svg {
    color: var(--text1, #18191c) !important;
  }

  .bili-header .left-entry,
  .bili-header__bar .left-entry {
    display: flex !important;
    align-items: center !important;
    flex: 0 0 auto !important;
    min-inline-size: 0 !important;
    inline-size: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    gap: 4px !important;
  }

  .bili-header .left-entry-fake-triggers {
    display: none !important;
  }

  .bili-header .left-entry-main {
    position: static !important;
    inset: auto !important;
    display: flex !important;
    align-items: center !important;
    inline-size: auto !important;
    block-size: auto !important;
    opacity: 1 !important;
    visibility: visible !important;
    pointer-events: auto !important;
  }

  .bili-header .left-entry-main .home-page-entry {
    display: inline-flex !important;
    align-items: center !important;
    inline-size: auto !important;
    block-size: auto !important;
    margin: 0 !important;
    opacity: 1 !important;
    visibility: visible !important;
  }

  .bili-header .left-entry__item-trigger,
  .bili-header .left-entry__title {
    display: inline-flex !important;
    align-items: center !important;
    min-block-size: 40px !important;
    padding: 0 4px !important;
    margin: 0 !important;
    gap: 4px !important;
    white-space: nowrap !important;
  }

  .bili-header .center-search-container,
  .bili-header__bar .center-search-container {
    flex: 1 1 auto !important;
    min-inline-size: 0 !important;
    inline-size: auto !important;
    max-inline-size: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
  }

  .bili-header .center-search-container .center-search__bar,
  .center-search__bar {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
  }

  #nav-searchform {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    block-size: 38px !important;
    padding: 0 6px 0 12px !important;
    border-radius: 999px !important;
    background: var(--graph_bg_regular, #f1f2f3) !important;
    border: 1px solid var(--line_regular, rgba(0, 0, 0, 0.08)) !important;
    box-sizing: border-box !important;
  }

  #nav-searchform .nav-search-input,
  .search-input-el {
    font-size: 16px !important;
    min-inline-size: 0 !important;
    inline-size: 100% !important;
    color: var(--text1, #18191c) !important;
  }

  .bili-header .right-entry,
  .bili-header__bar .right-entry {
    display: flex !important;
    align-items: center !important;
    flex: 0 0 auto !important;
    min-inline-size: 0 !important;
    inline-size: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    gap: 6px !important;
  }

  .bili-header .bili-header__channel,
  .bili-header__channel {
    display: flex !important;
    align-items: center !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    padding: 8px 10px !important;
    overflow-x: auto !important;
    -webkit-overflow-scrolling: touch !important;
    box-sizing: border-box !important;
  }

  .fixed-channel-shim {
    display: none !important;
  }

  /* ==================== Home Feed Grid ==================== */
  main.bili-feed4-layout,
  .bili-feed4-layout {
    padding: 10px 10px 32px !important;
  }

  .recommended-container_overseas,
  .recommended-container_floor-aside {
    padding: 0 0 24px !important;
  }

  .recommended-container_overseas .container,
  .recommended-container_overseas .container.is-version8,
  .recommended-container_floor-aside .container,
  .recommended-container_floor-aside .container.is-version8 {
    display: grid !important;
    grid-template-columns: ${feedCols} !important;
    gap: 12px 10px !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 0 !important;
    margin: 0 !important;
  }

  .feed-card,
  .bili-feed-card,
  .bili-video-card,
  .bili-video-card__wrap {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    margin: 0 !important;
  }

  .bili-video-card .bili-video-card__image--wrap {
    border-radius: 8px !important;
    overflow: hidden !important;
  }

  .bili-video-card .bili-video-card__info {
    margin-block-start: 6px !important;
  }

  .bili-video-card .bili-video-card__info--tit,
  .bili-video-card .bili-video-card__info--tit a {
    font-size: 14px !important;
    line-height: 1.38 !important;
    block-size: auto !important;
    max-block-size: 2.8em !important;
    padding-inline-end: 0 !important;
    word-break: normal !important;
    line-break: auto !important;
    overflow-wrap: break-word !important;
  }

  .bili-video-card .bili-video-card__info--bottom {
    margin-block-start: 4px !important;
    font-size: 12px !important;
  }

  .feed-roll-btn {
    position: fixed !important;
    inset-inline-end: max(12px, env(safe-area-inset-right, 0px)) !important;
    inset-block-end: calc(74px + env(safe-area-inset-bottom, 0px)) !important;
    inset-block-start: auto !important;
    transform: none !important;
    z-index: 999 !important;
  }

  /* ==================== Video Watch Page ==================== */
  #mirror-vdcon,
  .video-container-v1 {
    display: flex !important;
    flex-direction: column !important;
    align-items: stretch !important;
    justify-content: flex-start !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 0 !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  /* Promote left & right children into a single mobile column without DOM reparenting */
  #mirror-vdcon > .left-container,
  #mirror-vdcon > .right-container,
  #mirror-vdcon > .right-container > .right-container-inner {
    display: contents !important;
  }

  /* 1. Full-bleed 16:9 Video Player */
  #playerWrap,
  .player-wrap {
    order: 1 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #000000 !important;
  }

  #bilibili-player:not(:fullscreen):not(:-webkit-full-screen),
  #bilibili-player-placeholder {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    min-block-size: 0 !important;
    position: relative !important;
  }

  #bilibili-player-placeholder-top {
    inline-size: 100% !important;
    block-size: auto !important;
    aspect-ratio: 16 / 9 !important;
    padding-block-start: 0 !important;
  }

  .bpx-player-container:not([data-screen="full"]):not([data-screen="web"]):not(:fullscreen):not(:-webkit-full-screen) {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    box-shadow: none !important;
  }

  .bpx-player-container:not([data-screen="full"]):not([data-screen="web"]):not(:fullscreen):not(:-webkit-full-screen) .bpx-player-primary-area {
    display: flex !important;
    flex-direction: column !important;
    inline-size: 100% !important;
    block-size: auto !important;
  }

  .bpx-player-container:not([data-screen="full"]):not([data-screen="web"]):not(:fullscreen):not(:-webkit-full-screen) .bpx-player-video-area {
    inline-size: 100% !important;
    block-size: auto !important;
    aspect-ratio: 16 / 9 !important;
    min-block-size: 180px !important;
  }

  .bpx-player-container:not([data-screen="full"]):not([data-screen="web"]) .bpx-player-video-wrap,
  .bpx-player-container:not([data-screen="full"]):not([data-screen="web"]) .bpx-player-video-wrap video {
    inline-size: 100% !important;
    block-size: 100% !important;
  }

  .bpx-player-sending-bar {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    block-size: auto !important;
    min-block-size: 40px !important;
    padding: 4px 10px !important;
    flex-wrap: wrap !important;
    gap: 6px !important;
    box-sizing: border-box !important;
  }

  .bpx-player-sending-bar .bpx-player-video-info {
    margin-inline-end: 6px !important;
    font-size: 12px !important;
  }

  .bpx-player-sending-bar .bpx-player-dm-root {
    flex: 1 1 180px !important;
    min-inline-size: 0 !important;
  }

  /* 2. Video Title & Meta */
  #viewbox_report,
  .video-info-container {
    order: 2 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    padding: 12px 12px 6px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  .video-info-container .video-info-title,
  .video-info-container .video-info-title-inner {
    display: block !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    max-block-size: none !important;
    overflow: visible !important;
  }

  .video-info-container .video-info-title-inner .video-title,
  .video-info-container .video-title,
  h1.video-title {
    display: block !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    max-block-size: none !important;
    font-size: 18px !important;
    line-height: 1.4 !important;
    white-space: normal !important;
    overflow: visible !important;
    text-overflow: unset !important;
    word-break: normal !important;
    line-break: auto !important;
    overflow-wrap: break-word !important;
    text-wrap: balance !important;
    text-indent: 0 !important;
  }

  .video-info-container .video-info-meta,
  .video-info-detail-list {
    display: flex !important;
    flex-wrap: wrap !important;
    align-items: center !important;
    gap: 6px 12px !important;
    margin-block-start: 6px !important;
    block-size: auto !important;
    font-size: 12px !important;
  }

  /* 3. UP Creator Panel */
  .up-panel-container {
    order: 3 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    block-size: auto !important;
    padding: 8px 12px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  .up-info-container {
    display: flex !important;
    align-items: center !important;
    gap: 10px !important;
    block-size: auto !important;
    inline-size: 100% !important;
    box-sizing: border-box !important;
  }

  .up-info-container .up-info--right {
    flex: 1 1 auto !important;
    min-inline-size: 0 !important;
    margin-inline-start: 0 !important;
  }

  .up-info-container .up-info__btn-panel,
  .up-info-container .upinfo-btn-panel {
    margin-block-start: 6px !important;
    inline-size: 100% !important;
    max-inline-size: 240px !important;
  }

  /* 4. Action Toolbar (Like / Coin / Favorite / Share) */
  #arc_toolbar_report,
  .video-toolbar-container {
    order: 4 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    flex-wrap: wrap !important;
    gap: 8px !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 8px 12px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
    border-block-end: 1px solid var(--line_regular, rgba(0, 0, 0, 0.08)) !important;
  }

  .video-toolbar-left,
  .video-toolbar-left-main {
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    flex: 1 1 auto !important;
    min-inline-size: 0 !important;
    gap: 6px !important;
  }

  .toolbar-left-item-wrap {
    margin-inline-end: 0 !important;
    flex: 1 1 auto !important;
    display: flex !important;
    justify-content: center !important;
  }

  .video-toolbar-left-item {
    inline-size: auto !important;
    min-block-size: 40px !important;
    padding: 4px 6px !important;
    gap: 4px !important;
  }

  /* 5. Video Description & Tags */
  #v_desc,
  .video-desc-container {
    order: 5 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 10px 12px 4px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
    font-size: 14px !important;
    line-height: 1.55 !important;
  }

  #v_desc .desc-info-text,
  .video-desc-container .desc-info-text {
    word-break: normal !important;
    line-break: auto !important;
    overflow-wrap: break-word !important;
  }

  .video-tag-container {
    order: 6 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 6px 12px 10px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
    border-block-end: 1px solid var(--line_regular, rgba(0, 0, 0, 0.08)) !important;
  }

  /* 6. Multi-Part Episode / Video Pod / Collection */
  .video-pod-above-modules,
  .video-pod,
  .multi-page-v1,
  .base-video-sections-v1 {
    order: 7 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 8px 12px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  /* 7. Danmaku List */
  #danmukuBox {
    order: 8 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 0 12px !important;
    margin: 8px 0 !important;
    box-sizing: border-box !important;
  }

  /* 8. Comments Section */
  #commentapp,
  #comment {
    order: 9 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 10px 12px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  bili-comments {
    display: block !important;
    inline-size: 100% !important;
    max-inline-size: 100% !important;
    min-inline-size: 0 !important;
  }

  /* 9. Recommended Related Videos */
  .rcmd-tab,
  .recommend-list-v1,
  .next-play {
    order: 10 !important;
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding: 10px 12px 24px !important;
    margin: 0 !important;
    box-sizing: border-box !important;
  }

  .recommend-list-v1 .rec-list,
  .video-page-card-small,
  .video-page-operator-card-small,
  .video-page-card-small .card-box,
  .video-page-operator-card-small .card-box {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    box-sizing: border-box !important;
  }

  .video-page-card-small .card-box,
  .video-page-operator-card-small .card-box {
    display: flex !important;
    align-items: flex-start !important;
    gap: 10px !important;
  }

  .video-page-card-small .card-box .pic-box,
  .video-page-operator-card-small .card-box .pic-box {
    flex: 0 0 140px !important;
    inline-size: 140px !important;
    block-size: 80px !important;
  }

  .video-page-card-small .card-box .info,
  .video-page-operator-card-small .card-box .info {
    flex: 1 1 auto !important;
    min-inline-size: 0 !important;
    margin-inline-start: 0 !important;
  }

  .video-page-card-small .card-box .info .title,
  .video-page-operator-card-small .card-box .info .title {
    word-break: normal !important;
    line-break: auto !important;
    overflow-wrap: break-word !important;
  }

  /* ==================== Search Results Page ==================== */
  .search-header {
    padding: 10px 12px !important;
    inline-size: 100% !important;
    box-sizing: border-box !important;
  }

  .search-input-container,
  .search-input-wrap {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
  }

  .search-tabs {
    overflow-x: auto !important;
    -webkit-overflow-scrolling: touch !important;
    padding-inline: 12px !important;
  }

  .search-all-list .video-list,
  .video-list.row {
    display: grid !important;
    grid-template-columns: ${feedCols} !important;
    gap: 12px 10px !important;
    padding: 10px !important;
    margin: 0 !important;
    inline-size: 100% !important;
    box-sizing: border-box !important;
  }

  .video-list-item,
  .video-list-item.col_3,
  .video-list-item.col_4,
  .video-list-item.col_5 {
    inline-size: 100% !important;
    max-inline-size: 100% !important;
    padding: 0 !important;
    margin: 0 !important;
  }

  /* ==================== Space & Dynamic Feed Pages ==================== */
  .bili-dyn-home--member,
  .bili-dyn-home--member main,
  .space-main,
  .wrapper {
    inline-size: 100% !important;
    min-inline-size: 0 !important;
    max-inline-size: 100% !important;
    padding-inline: 10px !important;
    box-sizing: border-box !important;
  }

  .bili-dyn-home--member {
    display: flex !important;
    flex-direction: column !important;
  }

  .bili-dyn-home--member aside {
    display: none !important;
  }

  ${clutterBlock}
}

@media (max-width: 960px) and (pointer: coarse) {
  .bili-header__bar a,
  .video-toolbar-left-item,
  .search-button {
    min-block-size: 44px !important;
  }
}

@media (max-width: 960px) and (prefers-color-scheme: dark) {
  .bili-header .bili-header__bar,
  .bili-header__bar,
  .bili-header__bar.mini-header,
  .bili-header__menu.bili-header__bar {
    background: var(--bg1, rgba(24, 25, 28, 0.96)) !important;
    color: var(--text1, #f1f2f3) !important;
    border-block-end-color: rgba(255, 255, 255, 0.1) !important;
  }
  .bili-header__bar a,
  .bili-header__bar .left-entry__item-trigger,
  .bili-header__bar .left-entry__title,
  .bili-header__bar .mini-header__title,
  .bili-header__bar .trigger-text,
  .bili-header__bar svg {
    color: var(--text1, #f1f2f3) !important;
  }
}
`.trim();
}

/**
 * Lightweight browser-side helper for standalone PWA / narrow-viewport UX:
 * 1. Keeps same-site target="_blank" video card links inside the current PWA tab.
 * 2. Ensures dynamic viewport meta stays intact if SPA scripts try to drop viewport-fit.
 */
function biliMobileClientHelper(config) {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__surgeBiliMobileHelperLoaded) return;
  window.__surgeBiliMobileHelperLoaded = true;

  if (config.sameTabInPwa) {
    const hostParts = location.hostname.split(".");
    const rootDomain = hostParts.length >= 2 ? hostParts.slice(-2).join(".") : location.hostname;
    const standaloneMql =
      typeof window.matchMedia === "function" ? window.matchMedia("(display-mode: standalone)") : null;
    document.addEventListener(
      "click",
      (ev) => {
        if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        const target = ev.target && typeof ev.target.closest === "function" ? ev.target.closest("a[href]") : null;
        if (!target || target.getAttribute("target") !== "_blank") return;
        const isNarrowOrPwa =
          window.innerWidth <= 960 ||
          window.navigator.standalone === true ||
          (standaloneMql !== null && standaloneMql.matches);
        if (!isNarrowOrPwa) return;
        const href = target.getAttribute("href");
        if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
        try {
          const parsed = new URL(href, location.href);
          if (parsed.hostname === rootDomain || parsed.hostname.endsWith("." + rootDomain)) {
            target.removeAttribute("target");
          }
        } catch (_) {
          // Keep original link behavior on malformed URLs
        }
      },
      true
    );
  }
}

const HEAD_CLOSE_RE = /<\/head\s*>/i;
const BODY_CLOSE_RE = /<\/body\s*>/i;
const VIEWPORT_META_RE = /<meta\b[^>]{1,200}\bname=["']?viewport["']?/i;
const VIEWPORT_PATCH_RE =
  /(<meta\b[^>]{1,200}\bname=["']?viewport["']?[^>]{1,120}\bcontent=["'](?![^"']*viewport-fit)[^"']+)(["'])/i;
const VIEWPORT_TAG =
  '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5,viewport-fit=cover"/>';

function injectMobileAdaptation(body, headers, rawArg) {
  if (typeof body !== "string" || !body) return null;

  const ctKey = findHeaderKey(headers, "content-type");
  const ctVal = ctKey && typeof headers[ctKey] === "string" ? headers[ctKey].toLowerCase() : "";
  if (ctVal && !ctVal.includes("text/html") && !ctVal.includes("application/xhtml+xml")) {
    return null;
  }

  let headCloseIdx = body.indexOf("</head>");
  if (headCloseIdx === -1) {
    headCloseIdx = body.search(HEAD_CLOSE_RE);
    if (headCloseIdx === -1) return null;
  }

  let headPart = body.slice(0, headCloseIdx);
  if (headPart.indexOf("__surge_bili_mobile_css__") !== -1) return null;

  const cfg = parseArgs(rawArg);
  const styleTag = `<style id="__surge_bili_mobile_css__">${buildMobileCss(cfg)}</style>`;

  if (VIEWPORT_META_RE.test(headPart)) {
    headPart = headPart.replace(VIEWPORT_PATCH_RE, "$1,viewport-fit=cover$2");
  } else {
    headPart += VIEWPORT_TAG;
  }

  const tailPart = body.slice(headCloseIdx);
  let nextBody = headPart + styleTag + tailPart;

  if (cfg.sameTabInPwa) {
    let closeBodyIdx = nextBody.lastIndexOf("</body>");
    if (closeBodyIdx === -1) {
      const tailStart = Math.max(0, nextBody.length - 512);
      const m = BODY_CLOSE_RE.exec(nextBody.slice(tailStart));
      if (m) {
        closeBodyIdx = tailStart + m.index;
      } else {
        const fullM = BODY_CLOSE_RE.exec(nextBody);
        if (fullM) closeBodyIdx = fullM.index;
      }
    }
    if (closeBodyIdx !== -1) {
      const clientCfg = JSON.stringify({ sameTabInPwa: true }).replace(/</g, "\\u003c");
      const helperTag = `<script data-surge-bili-mobile="1">(${biliMobileClientHelper.toString()})(${clientCfg});</script>`;
      nextBody = nextBody.slice(0, closeBodyIdx) + helperTag + nextBody.slice(closeBodyIdx);
    }
  }

  return { body: nextBody };
}

(() => {
  try {
    if (typeof $response === "undefined" || !$response) {
      $done({});
      return;
    }
    const status = Number($response.status ?? $response.statusCode ?? 200);
    if (status < 200 || status >= 300) {
      $done({});
      return;
    }
    const out = injectMobileAdaptation(
      $response.body,
      $response.headers || {},
      typeof $argument === "string" ? $argument : ""
    );
    $done(out || {});
  } catch (err) {
    console.log(`[BiliBiliWebMobile] skip on error: ${err && err.message ? err.message : err}`);
    $done({});
  }
})();
