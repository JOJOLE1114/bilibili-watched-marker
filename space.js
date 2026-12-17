/*
 * B站观看定位 - UP主空间内容脚本（space.bilibili.com）
 *
 * 目标：从视频页点进 UP 主主页后，自动定位并高亮「刚才观看的视频」：
 *  - /upload/video 投稿列表：计算投稿顺序名次、自动翻到所在页并高亮，给出相邻作品
 *  - /dynamic 动态流：自动下滑加载直到找到并高亮
 *  - 其他页面（主页等）：若当前页有此视频直接高亮；否则按设置前往动态/投稿列表定位
 */

(function () {
  "use strict";

  /* ============================================================
   * 基础状态
   * ============================================================ */

  const CARD_SELECTORS = [
    ".upload-video-card",
    ".bili-video-card",
    ".bili-video-card__wrap",
    ".video-list__item",
    ".bili-dyn-card-ugc__wrap",
    ".bili-dyn-item",
    "[class*='dyn-item']",
    "[class*='dyn-list__item']",
    ".bili-dyn-card-video",
    ".video-card",
    ".small-item",
    ".search-card",
    ".feed-card",
  ];

  const state = {
    runId: 0,
    mid: null,
    route: "other",
    rec: null,
    apiInfo: null,
    infoFetched: false,
    highlightedCard: null,
    highlightedIndex: -1,
    cards: [],
    cancelToken: { cancelled: true },
    scanActive: false,
    panelClosed: false,
    lastNavKey: "",
  };

  let prefs = { autoLocate: true, preferredTab: "dynamic" };

  const alive = (runId) => runId === state.runId;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function sendMsg(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function waitFor(fn, timeoutMs, stepMs = 150) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        const v = fn();
        if (v) return v;
      } catch (e) {}
      await sleep(stepMs);
    }
    try {
      return fn() || null;
    } catch (e) {
      return null;
    }
  }

  /* ============================================================
   * 路由解析
   * ============================================================ */

  function parseRoute() {
    const p = location.pathname;
    const m = p.match(/^\/(\d+)/);
    const mid = m ? m[1] : null;
    let route = "other";
    if (/\/upload\/video\/?$/.test(p) || /\/video\/?$/.test(p)) route = "upload";
    else if (/\/dynamic\/?$/.test(p)) route = "dynamic";
    return { mid, route };
  }

  /* ============================================================
   * 面板 UI（Shadow DOM 隔离样式）
   * ============================================================ */

  const UI_CSS = `
    :host { all: initial; }
    .panel {
      position: fixed;
      right: 24px;
      bottom: 28px;
      width: 336px;
      max-width: calc(100vw - 32px);
      background: #ffffff;
      color: #18191c;
      border-radius: 14px;
      border: 1px solid rgba(251, 114, 153, 0.35);
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(251, 114, 153, 0.18);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.55;
      overflow: hidden;
      z-index: 2147483000;
      pointer-events: auto;
    }
    .panel[hidden] { display: none; }
    .head {
      display: flex; align-items: center; gap: 7px;
      padding: 10px 12px 8px;
      background: linear-gradient(135deg, #fb7299, #ff9ab6);
      color: #fff;
    }
    .head .ic {
      width: 20px; height: 20px; border-radius: 50%;
      background: rgba(255,255,255,.25);
      display: flex; align-items: center; justify-content: center;
      font-size: 12px; font-weight: 700;
    }
    .head .htitle { font-weight: 700; font-size: 13.5px; flex: 1; letter-spacing: .3px; }
    .head .close {
      all: unset; cursor: pointer; width: 22px; height: 22px; border-radius: 6px;
      display: flex; align-items: center; justify-content: center;
      font-size: 17px; line-height: 1; color: #fff; opacity: .85;
    }
    .head .close:hover { background: rgba(255,255,255,.22); opacity: 1; }
    .body { padding: 10px 12px 12px; }
    .vtitle {
      font-weight: 600; font-size: 13px; color: #18191c;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; word-break: break-all; margin-bottom: 4px;
    }
    .pos {
      font-size: 12.5px; color: #fb7299; font-weight: 600; margin-bottom: 4px;
      word-break: break-all;
    }
    .pos:empty { display: none; }
    .status {
      font-size: 12px; color: #61666d; margin-bottom: 8px; word-break: break-all;
    }
    .status:empty { display: none; }
    .row { display: flex; gap: 6px; margin-top: 6px; }
    .row[hidden] { display: none; }
    .btn {
      all: unset; flex: 1; text-align: center; cursor: pointer;
      padding: 6px 8px; border-radius: 8px; font-size: 12px; font-weight: 600;
      background: #f4f5f7; color: #18191c; border: 1px solid transparent;
      white-space: nowrap; user-select: none; transition: all .15s;
    }
    .btn:hover { background: #ffe8ef; color: #fb7299; }
    .btn.primary { background: #fb7299; color: #fff; }
    .btn.primary:hover { background: #f25d8e; color: #fff; }
    .btn[disabled] { opacity: .42; cursor: default; pointer-events: none; }
    .row[hidden] { display: none; }
    .scan-btn { flex: 1; }
    .neighbors { margin-top: 9px; padding-top: 8px; border-top: 1px dashed #e3e5e7; }
    .neighbors[hidden] { display: none; }
    .nb-title { font-size: 11.5px; color: #9499a0; margin-bottom: 4px; }
    .nb-item {
      display: flex; gap: 6px; align-items: baseline; padding: 3px 4px;
      border-radius: 6px; text-decoration: none; color: #18191c;
    }
    .nb-item:hover { background: #fff0f4; color: #fb7299; }
    .nb-label { flex: none; font-size: 11px; color: #9499a0; width: 44px; }
    .nb-item:hover .nb-label { color: #fb7299; }
    .nb-name {
      flex: 1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
  `;

  function createUI() {
    const host = document.createElement("div");
    host.id = "bwm-ui-root";
    host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML =
      "<style>" + UI_CSS + "</style>" +
      '<div class="panel" hidden>' +
      '  <div class="head">' +
      '    <span class="ic">✓</span>' +
      '    <span class="htitle">观看定位</span>' +
      '    <button class="close" title="关闭">×</button>' +
      "  </div>" +
      '  <div class="body">' +
      '    <div class="vtitle"></div>' +
      '    <div class="pos"></div>' +
      '    <div class="status"></div>' +
      '    <div class="row" data-row="prevnext" hidden>' +
      '      <button class="btn" data-act="prev">↑ 上一个作品</button>' +
      '      <button class="btn" data-act="next">↓ 下一个作品</button>' +
      "    </div>" +
      '    <div class="row" data-row="nav">' +
      '      <button class="btn scan-btn" data-act="scan" hidden></button>' +
      '      <button class="btn" data-act="upload">投稿列表</button>' +
      '      <button class="btn" data-act="dynamic">动态</button>' +
      "    </div>" +
      '    <div class="neighbors" hidden></div>' +
      "  </div>" +
      "</div>";

    document.documentElement.appendChild(host);

    const $ = (sel) => shadow.querySelector(sel);
    return {
      host,
      shadow,
      panel: $(".panel"),
      vtitle: $(".vtitle"),
      pos: $(".pos"),
      status: $(".status"),
      rowPrevNext: $('[data-row="prevnext"]'),
      prevBtn: $('[data-act="prev"]'),
      nextBtn: $('[data-act="next"]'),
      rowNav: $('[data-row="nav"]'),
      scanBtn: $('[data-act="scan"]'),
      uploadBtn: $('[data-act="upload"]'),
      dynBtn: $('[data-act="dynamic"]'),
      neighbors: $(".neighbors"),
      closeBtn: $(".close"),
    };
  }

  const ui = createUI();

  function showPanel() {
    if (!state.panelClosed) ui.panel.hidden = false;
  }
  function hidePanel() {
    ui.panel.hidden = true;
  }
  function setTitle(t) {
    ui.vtitle.textContent = t || "";
  }
  function setPos(t) {
    ui.pos.textContent = t || "";
  }
  function setStatus(t) {
    ui.status.textContent = t || "";
  }
  function showPrevNext(show) {
    ui.rowPrevNext.hidden = !show;
  }
  function setScanBtn(label) {
    if (!label) {
      ui.scanBtn.hidden = true;
      ui.scanBtn.disabled = false;
      return;
    }
    ui.scanBtn.hidden = false;
    ui.scanBtn.disabled = false;
    ui.scanBtn.textContent = label;
  }
  function hideNeighbors() {
    ui.neighbors.hidden = true;
    ui.neighbors.textContent = "";
  }

  function renderNeighbors(nb) {
    if (!nb) {
      hideNeighbors();
      return;
    }
    const defs = [
      ["prev2", "前 2 个"],
      ["prev1", "上一个"],
      ["next1", "下一个"],
      ["next2", "后 2 个"],
    ];
    const items = defs.filter(([k]) => nb[k]);
    if (!items.length) {
      hideNeighbors();
      return;
    }
    ui.neighbors.textContent = "";
    const title = document.createElement("div");
    title.className = "nb-title";
    title.textContent = "相邻作品（按投稿顺序）";
    ui.neighbors.appendChild(title);
    for (const [k, label] of items) {
      const v = nb[k];
      const a = document.createElement("a");
      a.className = "nb-item";
      a.href = "https://www.bilibili.com/video/" + v.bvid;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      const l = document.createElement("span");
      l.className = "nb-label";
      l.textContent = label;
      const n = document.createElement("span");
      n.className = "nb-name";
      n.textContent = v.title || v.bvid;
      n.title = v.title || "";
      a.appendChild(l);
      a.appendChild(n);
      ui.neighbors.appendChild(a);
    }
    ui.neighbors.hidden = false;
  }

  function resetPanelUI() {
    setTitle("");
    setPos("");
    setStatus("");
    showPrevNext(false);
    hideNeighbors();
    setScanBtn(null);
  }

  /* ============================================================
   * DOM 工具：查找视频卡片
   * ============================================================ */

  function findTargetAnchor(bvid) {
    const links = document.querySelectorAll('a[href*="/video/"]');
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      if (href.indexOf("/video/" + bvid) !== -1) return a;
    }
    return null;
  }

  function resolveCard(anchor) {
    for (const sel of CARD_SELECTORS) {
      let c = null;
      try {
        c = anchor.closest(sel);
      } catch (e) {}
      if (c && c !== anchor && c !== document.body && c !== document.documentElement) {
        // 对动态卡片，优先用外层容器
        return c;
      }
    }
    for (const sel of [".bili-dyn-card-video", ".bili-dyn-card-ugc__wrap"]) {
      try {
        const c = anchor.closest(sel);
        if (c) return c;
      } catch (e) {}
    }
    if (anchor.classList && anchor.classList.contains("bili-dyn-card-video")) return anchor;
    let el = anchor;
    for (let i = 0; i < 4 && el.parentElement; i++) el = el.parentElement;
    return el;
  }

  function findTarget(bvid) {
    const a = findTargetAnchor(bvid);
    if (!a) return null;
    return { anchor: a, card: resolveCard(a) };
  }

  function getCards(route) {
    if (route === "upload") {
      let cards = Array.from(document.querySelectorAll(".video-list .upload-video-card"));
      if (!cards.length) cards = Array.from(document.querySelectorAll(".upload-video-card"));
      if (cards.length) return cards;
    }
    const seen = new Set();
    const out = [];
    document.querySelectorAll('a[href*="/video/"]').forEach((a) => {
      if (a.closest("#bilibili-player, .bpx-player-container, .video-player")) return;
      let card = null;
      try {
        card = resolveCard(a);
      } catch (e) {}
      if (!card || seen.has(card)) return;
      // 过滤明显不可见的占位节点
      seen.add(card);
      out.push(card);
    });
    return out;
  }

  function extractCardTitle(card) {
    try {
      const t = card.querySelector("a.title[title], a[title], .title[title]");
      if (t && t.getAttribute("title")) return t.getAttribute("title");
      const t2 = card.querySelector(".title, .bili-video-card__info--tit, .bili-dyn-card-video__title");
      if (t2 && t2.textContent) return t2.textContent.trim();
    } catch (e) {}
    return "";
  }

  /* ============================================================
   * 高亮
   * ============================================================ */

  function clearHighlightDom() {
    document.querySelectorAll(".bwm-highlight").forEach((el) => el.classList.remove("bwm-highlight"));
    document.querySelectorAll(".bwm-neighbor").forEach((el) => el.classList.remove("bwm-neighbor"));
    document.querySelectorAll(".bwm-tag").forEach((el) => el.remove());
    state.highlightedCard = null;
    state.highlightedIndex = -1;
    state.cards = [];
    showPrevNext(false);
  }

  function updatePrevNext() {
    const i = state.highlightedIndex;
    const n = state.cards.length;
    if (i < 0) {
      showPrevNext(false);
      return;
    }
    showPrevNext(true);
    ui.prevBtn.disabled = i <= 0;
    ui.nextBtn.disabled = i >= n - 1;
  }

  function moveHighlight(delta) {
    const ni = state.highlightedIndex + delta;
    if (ni < 0 || ni >= state.cards.length) return;
    const card = state.cards[ni];
    if (!card || !document.contains(card)) return;
    state.highlightedIndex = ni;
    try {
      card.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    } catch (e) {}
    card.classList.remove("bwm-neighbor");
    void card.offsetWidth;
    card.classList.add("bwm-neighbor");
    setTimeout(() => {
      try {
        card.classList.remove("bwm-neighbor");
      } catch (e) {}
    }, 2200);
    updatePrevNext();
    const t = extractCardTitle(card);
    if (t) setStatus((delta < 0 ? "上一个相邻作品：" : "下一个相邻作品：") + t);
  }

  ui.prevBtn.addEventListener("click", () => moveHighlight(-1));
  ui.nextBtn.addEventListener("click", () => moveHighlight(1));

  ui.closeBtn.addEventListener("click", () => {
    state.panelClosed = true;
    hidePanel();
  });

  ui.uploadBtn.addEventListener("click", () => {
    if (!state.mid) return;
    if (state.route === "upload") {
      // 已经在投稿列表：重新执行一次定位
      state.cancelToken = { cancelled: false };
      state.scanActive = false;
      startLocateFlow();
    } else {
      goTab("upload");
    }
  });
  ui.dynBtn.addEventListener("click", () => {
    if (!state.mid) return;
    if (state.route === "dynamic") {
      state.cancelToken = { cancelled: false };
      state.scanActive = false;
      startLocateFlow();
    } else {
      goTab("dynamic");
    }
  });

  function goTab(tab) {
    if (!state.mid) return;
    const suffix = tab === "dynamic" ? "dynamic" : "upload/video";
    location.href = "https://space.bilibili.com/" + state.mid + "/" + suffix;
  }

  ui.scanBtn.addEventListener("click", () => {
    if (state.scanActive) {
      if (state.cancelToken) state.cancelToken.cancelled = true;
      ui.scanBtn.textContent = "正在停止…";
      ui.scanBtn.disabled = true;
      return;
    }
    if (!state.rec) return;
    const runId = state.runId;
    state.cancelToken = { cancelled: false };
    if (state.route === "upload") startUploadDomScan(runId, state.rec);
    else if (state.route === "dynamic") scanDynamic(runId, state.rec, 10);
    else setStatus("当前页面没有列表可逐页查找，请点「投稿列表」或「动态」。");
  });

  /* ============================================================
   * 定位主流程
   * ============================================================ */

  function presentHit(hit, route, rec, runId, info) {
    if (!alive(runId)) return;
    const card = hit.card;
    let cards = getCards(route);
    if (!cards.includes(card)) cards = cards.concat(card);
    let idx = cards.indexOf(card);
    if (idx < 0) idx = 0;

    clearHighlightDom();

    try {
      if (getComputedStyle(card).position === "static") card.style.position = "relative";
    } catch (e) {}
    card.classList.add("bwm-highlight");
    const tag = document.createElement("span");
    tag.className = "bwm-tag";
    tag.textContent = "▶ 刚才观看";
    card.appendChild(tag);

    state.highlightedCard = card;
    state.cards = cards;
    state.highlightedIndex = idx;

    if (state.panelClosed) {
      try {
        card.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
      } catch (e) {}
      return;
    }

    showPanel();
    setTitle(rec.title);
    setStatus("已定位到刚才观看的视频 ✓");
    setScanBtn(null);

    if (info && info.ok && info.bvid === rec.bvid) {
      state.apiInfo = info;
      state.infoFetched = true;
      setPos(
        "投稿顺序：第 " + info.rank + " 个 / 共 " + info.total + " 个 · 第 " + info.page + "/" + info.lastPage + " 页"
      );
      renderNeighbors(info.neighbors);
    } else if (route === "upload") {
      setPos(
        "当前第 " + getCurrentPage() + " 页 · 本页第 " + (idx + 1) + " 个 / 共 " + cards.length + " 个"
      );
    } else if (route === "dynamic") {
      setPos("动态流第 " + (idx + 1) + " 个视频 · 已加载 " + cards.length + " 个");
    } else {
      setPos("本页第 " + (idx + 1) + " 个视频 · 共 " + cards.length + " 个");
    }
    updatePrevNext();

    try {
      card.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    } catch (e) {}

    // 异步补齐「投稿顺序名次 + 相邻作品」
    if (!state.infoFetched) {
      state.infoFetched = true;
      const mid = state.mid;
      sendMsg({ type: "LOCATE", mid, bvid: rec.bvid }).then((res) => {
        if (!alive(runId) || !res || !res.ok) return;
        state.apiInfo = res;
        setPos(
          "投稿顺序：第 " + res.rank + " 个 / 共 " + res.total + " 个 · 第 " + res.page + "/" + res.lastPage + " 页"
        );
        renderNeighbors(res.neighbors);
      });
    }
  }

  /* ---------- 投稿列表：页码、翻页 ---------- */

  function getCurrentPage() {
    const active = document.querySelector(
      ".vui_pagenation [aria-current='page'], .vui_pagenation .vui_button--active, .vui_pagenation .active"
    );
    if (active) {
      const n = parseInt((active.textContent || "").trim(), 10);
      if (n > 0) return n;
    }
    try {
      const pn = new URLSearchParams(location.search).get("pn");
      const n = parseInt(pn, 10);
      if (n > 0) return n;
    } catch (e) {}
    return 1;
  }

  function getSideBtn(which) {
    const btns = Array.from(document.querySelectorAll(".vui_pagenation .vui_pagenation--btn-side"));
    if (btns.length < 2) return null;
    const btn = which === "next" ? btns[btns.length - 1] : btns[0];
    if (!btn) return null;
    if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return null;
    return btn;
  }

  async function tryJumpInput(targetPage) {
    const input = document.querySelector(".vui_pagenation-go input");
    if (!input) return false;
    try {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      input.focus();
      setter.call(input, String(targetPage));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("input", { bubbles: true }));
    } catch (e) {
      return false;
    }
    try {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })
      );
    } catch (e) {
      return false;
    }
    const ok = await waitFor(() => getCurrentPage() === targetPage, 5000);
    return !!ok;
  }

  async function autoPageTo(targetPage, runId, token) {
    if (getCurrentPage() === targetPage) return true;

    // 1) 优先用分页器的「跳至 __ 页」输入框
    const jumped = await tryJumpInput(targetPage);
    if (alive(runId) && getCurrentPage() === targetPage) return true;

    // 2) 逐页点击上一页 / 下一页
    for (let step = 0; step < 80; step++) {
      if (!alive(runId) || token.cancelled) return getCurrentPage() === targetPage;
      const cur = getCurrentPage();
      if (cur === targetPage) return true;
      const dir = cur < targetPage ? "next" : "prev";
      const btn = getSideBtn(dir);
      if (!btn) return false;
      const before = cur;
      try {
        btn.click();
      } catch (e) {
        return false;
      }
      const changed = await waitFor(() => getCurrentPage() !== before, 4500, 180);
      if (!changed) {
        await sleep(500);
        if (getCurrentPage() === before) return false;
      }
      setStatus("正在翻页… 当前第 " + getCurrentPage() + " 页 → 目标第 " + targetPage + " 页");
      await sleep(260);
    }
    return getCurrentPage() === targetPage;
  }

  function friendlyError(err) {
    const s = String(err || "");
    if (/RISK|412/.test(s)) return "B站接口限流";
    if (/NOT_FOUND/.test(s)) return "未找到该投稿";
    if (/EMPTY_SPACE/.test(s)) return "TA 没有公开投稿";
    if (/HTTP|TIMEOUT|abort/i.test(s)) return "网络异常";
    return s ? s.slice(0, 40) : "未知原因";
  }

  async function locateUpload(runId, rec) {
    setStatus("正在计算它在投稿中的位置…");
    setScanBtn(null);
    const info = await sendMsg({ type: "LOCATE", mid: state.mid, bvid: rec.bvid });
    if (!alive(runId)) return;

    if (info && info.ok) {
      state.apiInfo = info;
      state.infoFetched = true;
      setPos(
        "投稿顺序：第 " + info.rank + " 个 / 共 " + info.total + " 个 · 第 " + info.page + "/" + info.lastPage + " 页"
      );
      renderNeighbors(info.neighbors);

      if (info.page === getCurrentPage()) {
        setStatus("目标在当前页，等待视频卡片出现…");
        return; // DOM 观察器会在出现时高亮
      }

      const token = state.cancelToken;
      state.scanActive = true;
      setScanBtn("停止翻页");
      setStatus("目标在第 " + info.page + "/" + info.lastPage + " 页，正在翻页…");

      const ok = await autoPageTo(info.page, runId, token);

      state.scanActive = false;
      if (!alive(runId)) return;

      if (!ok) {
        setScanBtn("自动逐页查找");
        setStatus("未能自动翻到第 " + info.page + " 页，可手动翻页或点「自动逐页查找」。");
        return;
      }

      setScanBtn(null);
      setStatus("已翻到第 " + info.page + " 页，等待视频卡片出现…");
      const hit = await waitFor(() => findTarget(rec.bvid), 6500, 180);
      if (!alive(runId)) return;
      if (hit) {
        presentHit(hit, "upload", rec, runId, info);
      } else {
        // DOM 观察器会继续等待；同时给用户兜底提示
        setStatus("已到第 " + info.page + " 页，若卡片未高亮请稍候或按 F5 刷新。");
      }
      return;
    }

    // 接口受限：不依赖接口，直接在当前投稿列表逐页向后查找
    state.scanActive = false;
    setPos("");
    hideNeighbors();
    setStatus(
      "位置接口暂时受限（" + friendlyError(info && info.error) + "），改为在当前投稿列表逐页查找…"
    );
    return startUploadDomScan(runId, rec);
  }

  async function startUploadDomScan(runId, rec) {
    const token = state.cancelToken;
    state.scanActive = true;
    setScanBtn("停止查找");
    setStatus("正在逐页查找…");

    for (let i = 0; i < 40; i++) {
      if (!alive(runId) || token.cancelled) break;
      const hit = findTarget(rec.bvid);
      if (hit) {
        state.scanActive = false;
        return presentHit(hit, "upload", rec, runId, state.apiInfo);
      }
      const before = getCurrentPage();
      const next = getSideBtn("next");
      if (!next) {
        state.scanActive = false;
        setScanBtn(null);
        setStatus("已到最后一页，仍未找到这条视频。");
        return;
      }
      try {
        next.click();
      } catch (e) {
        break;
      }
      await waitFor(() => getCurrentPage() !== before, 4000, 180);
      setStatus("逐页查找中… 当前第 " + getCurrentPage() + " 页（点「停止查找」可中断）");
      await sleep(280);
    }

    state.scanActive = false;
    if (!alive(runId)) return;
    if (token.cancelled) {
      setScanBtn("继续逐页查找");
      setStatus("已停止查找。");
      return;
    }
    const hit = findTarget(rec.bvid);
    if (hit) return presentHit(hit, "upload", rec, runId, state.apiInfo);
    setScanBtn("继续逐页查找");
    setStatus("已查找多页仍未找到，可继续查找或手动翻页。");
  }

  /* ---------- 动态流：自动下滑查找 ---------- */

  function scrollDownStep() {
    try {
      const cards = getCards("dynamic");
      if (cards.length) {
        cards[cards.length - 1].scrollIntoView({ block: "end", inline: "nearest" });
      }
      window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
      document.documentElement.scrollTop = document.documentElement.scrollHeight;
      document.body.scrollTop = document.body.scrollHeight;
    } catch (e) {}
  }

  async function scanDynamic(runId, rec, rounds) {
    const token = state.cancelToken;
    state.scanActive = true;
    setScanBtn("停止查找");

    for (let i = 0; i < rounds; i++) {
      if (!alive(runId) || token.cancelled) break;
      const hit = findTarget(rec.bvid);
      if (hit) {
        state.scanActive = false;
        presentHit(hit, "dynamic", rec, runId, state.apiInfo);
        return;
      }
      setStatus("正在动态流中向下查找…（第 " + (i + 1) + "/" + rounds + " 屏，可点「停止查找」）");
      scrollDownStep();
      await sleep(1200);
    }

    state.scanActive = false;
    if (!alive(runId)) return;

    const hit = findTarget(rec.bvid);
    if (hit) {
      presentHit(hit, "dynamic", rec, runId, state.apiInfo);
      return;
    }

    if (token.cancelled) {
      setScanBtn("继续查找");
      setStatus("已停止查找。");
      return;
    }

    setScanBtn("继续查找");
    setStatus("已下滑 " + rounds + " 屏仍未找到，这条视频可能较早。可点「继续查找」，或点「投稿列表」精确定位。");

    // 尝试从投稿接口拿到名次与相邻作品，给用户线索
    if (!state.apiInfo) {
      const info = await sendMsg({ type: "LOCATE", mid: state.mid, bvid: rec.bvid });
      if (alive(runId) && info && info.ok) {
        state.apiInfo = info;
        state.infoFetched = true;
        setPos(
          "该视频在投稿中排第 " + info.rank + " 个 / 共 " + info.total + " 个 · 第 " + info.page + "/" + info.lastPage + " 页"
        );
        renderNeighbors(info.neighbors);
      }
    }
  }

  /* ---------- 主入口 ---------- */

  async function startLocateFlow() {
    const runId = state.runId;
    const route = state.route;
    const rec = state.rec;
    if (!rec) return;

    const aliveRun = () => alive(runId);

    // 等列表渲染；期间一旦目标出现立即高亮
    const end = Date.now() + 6000;
    while (Date.now() < end) {
      if (!aliveRun()) return;
      const hit = findTarget(rec.bvid);
      if (hit) return presentHit(hit, route, rec, runId, state.apiInfo);
      const cards = getCards(route);
      if (cards.length) break;
      await sleep(250);
    }
    if (!aliveRun()) return;

    const hit0 = findTarget(rec.bvid);
    if (hit0) return presentHit(hit0, route, rec, runId, state.apiInfo);

    if (!prefs.autoLocate) {
      setStatus("当前画面没有这条视频。可点下方按钮前往定位。");
      setScanBtn(null);
      if (route === "upload") {
        setScanBtn("自动逐页查找");
      } else if (route === "other") {
        // 允许手动选择标签
      }
      return;
    }

    if (route === "upload") return locateUpload(runId, rec);
    if (route === "dynamic") return scanDynamic(runId, rec, 10);

    // other：主页等。当前页没找到就前往偏好标签页
    const tab = prefs.preferredTab === "dynamic" ? "dynamic" : "upload";
    setStatus("当前页面没有这条视频，正在前往" + (tab === "dynamic" ? "动态" : "投稿列表") + "定位…");
    await sleep(700);
    if (!aliveRun()) return;
    goTab(tab);
  }

  /* ============================================================
   * DOM 观察（覆盖懒加载、手动翻页、动态加载更多）
   * ============================================================ */

  let mutTimer = null;

  function onDomMutated() {
    if (!state.rec || state.panelClosed) return;
    const rec = state.rec;
    const hit = findTarget(rec.bvid);
    if (!hit) return;
    if (
      state.highlightedCard === hit.card &&
      document.contains(hit.card) &&
      hit.card.classList.contains("bwm-highlight")
    ) {
      return;
    }
    presentHit(hit, state.route, rec, state.runId, state.apiInfo);
  }

  const observer = new MutationObserver(() => {
    if (mutTimer) return;
    mutTimer = setTimeout(() => {
      mutTimer = null;
      try {
        onDomMutated();
      } catch (e) {}
    }, 320);
  });

  /* ============================================================
   * 路由监听
   * ============================================================ */

  async function handleNavigation(r) {
    state.runId++;
    const runId = state.runId;

    // 使上一轮的翻页/扫描循环失效
    if (state.cancelToken) state.cancelToken.cancelled = true;
    state.cancelToken = { cancelled: false };
    state.scanActive = false;

    state.mid = r.mid;
    state.route = r.route;
    state.rec = null;
    state.apiInfo = null;
    state.infoFetched = false;
    state.panelClosed = false;
    clearHighlightDom();
    resetPanelUI();

    if (!r.mid) {
      hidePanel();
      return;
    }

    const prefsRes = await sendMsg({ type: "GET_PREFS" });
    if (!alive(runId)) return;
    if (prefsRes && prefsRes.prefs) prefs = Object.assign({ autoLocate: true, preferredTab: "dynamic" }, prefsRes.prefs);

    const dbRes = await sendMsg({ type: "GET_DB" });
    if (!alive(runId)) return;
    const db = (dbRes && dbRes.db) || { byMid: {}, recent: [] };
    const rec = db.byMid ? db.byMid[r.mid] : null;
    if (!rec) {
      hidePanel();
      return;
    }

    state.rec = rec;
    showPanel();
    setTitle(rec.title || rec.bvid);
    setPos("");
    setStatus("准备定位…");
    await startLocateFlow();
  }

  function checkRoute() {
    const r = parseRoute();
    const key = r.mid ? r.mid + ":" + r.route : "";
    if (key === state.lastNavKey) return;
    state.lastNavKey = key;
    handleNavigation(r).catch(() => {});
  }

  // SPA 路由（pushState / replaceState / popstate）
  const origPush = history.pushState;
  history.pushState = function () {
    origPush.apply(this, arguments);
    setTimeout(checkRoute, 60);
  };
  const origReplace = history.replaceState;
  history.replaceState = function () {
    origReplace.apply(this, arguments);
    setTimeout(checkRoute, 60);
  };
  window.addEventListener("popstate", () => setTimeout(checkRoute, 60));

  // 兜底轮询（防止某些路由实现绕过）
  setInterval(checkRoute, 800);

  // 启动
  observer.observe(document.documentElement, { childList: true, subtree: true });
  checkRoute();
})();
