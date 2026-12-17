/*
 * B站观看定位 - 后台 Service Worker
 *
 * 职责：
 *  1. 记录当前观看的视频（按 UP 主保存最近一条）
 *  2. 通过 B站 WBI 接口计算该视频在 UP 主「投稿列表（按最新发布）」中的确切位置与相邻作品
 *
 * 所有数据只保存在浏览器本地，不上传。
 */

const DB_KEY = "bwm_db_v2";
const PREFS_KEY = "bwm_prefs_v2";
const DEFAULT_PREFS = { autoLocate: true, preferredTab: "dynamic" };

/* ============================================================
 * MD5（WBI 签名需要，Web Crypto 不支持 MD5）
 * ============================================================ */

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = (() => {
  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }
  return k;
})();

function md5(str) {
  const bytes = new TextEncoder().encode(str);
  const len = bytes.length;
  const bitLen = len * 8;
  const padded = new Uint8Array((((len + 8) >> 6) + 1) * 64);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bitLen >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + MD5_K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << MD5_S[i]) | (F >>> (32 - MD5_S[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true);
  odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true);
  odv.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ============================================================
 * WBI 签名
 * ============================================================ */

const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

let wbiKeyCache = null; // { mixinKey, expireAt }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getMixinKey(imgUrl, subUrl) {
  const pick = (u) => String(u || "").split("/").pop().split(".")[0];
  const raw = pick(imgUrl) + pick(subUrl);
  if (raw.length < 64) return "";
  return WBI_MIXIN_TAB.map((i) => raw[i]).join("").slice(0, 32);
}

async function getWbiMixinKey() {
  if (wbiKeyCache && Date.now() < wbiKeyCache.expireAt) return wbiKeyCache.mixinKey;
  const json = await getJson("https://api.bilibili.com/x/web-interface/nav");
  const img = json && json.data && json.data.wbi_img ? json.data.wbi_img : {};
  const mixinKey = getMixinKey(img.img_url, img.sub_url);
  if (!mixinKey) throw new Error("WBI_KEY_MISSING");
  wbiKeyCache = { mixinKey, expireAt: Date.now() + 6 * 3600 * 1000 };
  return mixinKey;
}

function encodeWbiQuery(params, mixinKey, wts) {
  const all = Object.assign({}, params, { wts });
  const query = Object.keys(all)
    .sort()
    .map((k) => {
      const v = String(all[k]).replace(/[!'()*]/g, "");
      return encodeURIComponent(k) + "=" + encodeURIComponent(v);
    })
    .join("&");
  const w_rid = md5(query + mixinKey);
  return query + "&w_rid=" + w_rid;
}

async function getJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error("HTTP_" + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ============================================================
 * 本地存储
 * ============================================================ */

function normalizeDb(db) {
  if (!db || typeof db !== "object") db = {};
  return {
    byMid: db.byMid && typeof db.byMid === "object" ? db.byMid : {},
    last: db.last || null,
    recent: Array.isArray(db.recent) ? db.recent : [],
  };
}

async function getDb() {
  const d = await chrome.storage.local.get(DB_KEY);
  return normalizeDb(d[DB_KEY]);
}

async function saveDb(db) {
  await chrome.storage.local.set({ [DB_KEY]: db });
}

async function getPrefs() {
  const d = await chrome.storage.local.get(PREFS_KEY);
  return Object.assign({}, DEFAULT_PREFS, d[PREFS_KEY] || {});
}

/* ============================================================
 * 视频信息 & 记录观看
 * ============================================================ */

async function fetchVideoInfo(bvid) {
  const json = await getJson(
    "https://api.bilibili.com/x/web-interface/view?bvid=" + encodeURIComponent(bvid)
  );
  if (!json || json.code !== 0 || !json.data) {
    throw new Error("VIEW_" + ((json && json.code) || "ERR"));
  }
  const d = json.data;
  const owner = d.owner || {};
  return {
    bvid,
    title: d.title || "",
    author: owner.name || "",
    mid: String(owner.mid || ""),
    pubdate: Number(d.pubdate) || 0,
    duration: Number(d.duration) || 0,
    pic: d.pic || "",
  };
}

async function recordWatch(bvid, fallbackTitle) {
  if (!bvid) return { ok: false, error: "NO_BVID" };
  const db = await getDb();

  // 同一视频 2 分钟内重复上报则直接复用，避免重复请求
  const recentHit = db.recent.find((r) => r.bvid === bvid && Date.now() - r.ts < 120000);
  if (recentHit && recentHit.mid) {
    recentHit.ts = Date.now();
    db.last = recentHit;
    db.byMid[recentHit.mid] = recentHit;
    db.recent = [recentHit].concat(db.recent.filter((r) => r.bvid !== bvid)).slice(0, 20);
    await saveDb(db);
    return { ok: true, rec: recentHit, cached: true };
  }

  let info = null;
  let error = null;
  try {
    info = await fetchVideoInfo(bvid);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }

  if (!info || !info.mid) {
    return { ok: false, error: error || "NO_OWNER", bvid };
  }

  const rec = {
    bvid,
    title: info.title || fallbackTitle || "",
    author: info.author,
    mid: info.mid,
    pubdate: info.pubdate,
    duration: info.duration,
    ts: Date.now(),
  };

  db.byMid[rec.mid] = rec;
  db.last = rec;
  db.recent = [rec].concat(db.recent.filter((r) => r.bvid !== rec.bvid)).slice(0, 20);
  await saveDb(db);
  return { ok: true, rec };
}

/* ============================================================
 * 投稿列表定位（WBI arc/search，按 pubdate 倒序二分查找）
 * ============================================================ */

async function arcSearchOnce(mid, pn, ps) {
  const mixinKey = await getWbiMixinKey();
  const params = {
    mid: String(mid),
    order: "pubdate",
    ps: String(ps),
    pn: String(pn),
    tid: "0",
    platform: "web",
    web_location: "1550101",
    order_avoided: "true",
    dm_img_list: "[]",
    dm_img_str: "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
    dm_cover_img_str:
      "QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgUlRYIDQwNjAgVGkgKDB4MDAwMDI4MDMpIERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQS",
    dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
  };
  const query = encodeWbiQuery(params, mixinKey, Math.floor(Date.now() / 1000));
  const json = await getJson("https://api.bilibili.com/x/space/wbi/arc/search?" + query);
  if (!json) throw new Error("ARC_EMPTY");
  if (json.code === -412) throw new Error("RISK_CONTROL");
  if (json.code === -352) throw new Error("RISK_352");
  if (json.code !== 0) throw new Error("ARC_" + json.code + (json.message ? "_" + json.message : ""));

  const data = json.data || {};
  const vlist = (((data.list || {}).vlist) || []).map((v) => ({
    bvid: v.bvid,
    title: v.title || "",
    author: v.author || "",
    created: Number(v.created) || 0,
    length: v.length || "",
    play: v.play || 0,
    pic: v.pic || "",
  }));
  const page = data.page || {};
  return {
    pn,
    ps: Number(page.ps) || ps,
    total: Number(page.count) || 0,
    vlist,
  };
}

async function arcSearch(mid, pn, ps = 30) {
  try {
    return await arcSearchOnce(mid, pn, ps);
  } catch (e) {
    const msg = (e && e.message) || "";
    // 偶发 412 稍等后重试一次；连续风控则不再重试
    if (/412|RISK/.test(msg)) {
      await sleep(1500);
      return await arcSearchOnce(mid, pn, ps);
    }
    throw e;
  }
}

/**
 * 在 UP 主的全部投稿（按最新发布排序）中找到 bvid 的页码、序号、名次和相邻作品。
 */
async function locateInSpace(mid, bvid) {
  mid = String(mid || "");
  bvid = String(bvid || "");

  const db = await getDb();
  if (!mid) {
    if (db.last && db.last.bvid === bvid) mid = db.last.mid;
    if (!mid) {
      const hit = db.recent.find((r) => r.bvid === bvid);
      if (hit) mid = hit.mid;
    }
  }
  if (!mid || !bvid) return { ok: false, error: "BAD_ARGS" };

  const rec =
    (db.byMid[mid] && db.byMid[mid].bvid === bvid ? db.byMid[mid] : null) ||
    db.recent.find((r) => r.bvid === bvid) ||
    null;

  let pubdate = rec ? Number(rec.pubdate) || 0 : 0;
  if (!pubdate) {
    try {
      pubdate = (await fetchVideoInfo(bvid)).pubdate;
    } catch (e) {
      /* 可能被删或限流，下面走无 pubdate 的线性扫描 */
    }
  }

  const pageMemo = new Map();
  async function getPage(pn) {
    if (pageMemo.has(pn)) return pageMemo.get(pn);
    const res = await arcSearch(mid, pn, 30);
    pageMemo.set(pn, res);
    await sleep(700); // 控制请求频率，降低风控概率
    return res;
  }

  try {
    const first = await getPage(1);
    const total = first.total;
    const ps = first.ps || 30;
    if (!total) return { ok: false, error: "EMPTY_SPACE" };
    const lastPage = Math.max(1, Math.ceil(total / ps));

    let foundPage = 0;

    if (pubdate > 0) {
      // 二分：第 1 页最新，created 降序
      let lo = 1;
      let hi = lastPage;
      while (lo <= hi) {
        const midPage = (lo + hi) >> 1;
        const pg = await getPage(midPage);
        const vl = pg.vlist;
        if (!vl.length) {
          hi = midPage - 1;
          continue;
        }
        const newest = vl[0].created;
        const oldest = vl[vl.length - 1].created;
        if (pubdate > newest) {
          hi = midPage - 1; // 目标更新，往更小的页码找
        } else if (pubdate < oldest) {
          lo = midPage + 1; // 目标更旧
        } else {
          foundPage = midPage;
          break;
        }
      }
      if (!foundPage) foundPage = Math.min(lastPage, Math.max(1, lo));
    }

    // 在候选页（含相邻 2 页，处理同一秒发布/边界）中精确定位
    const candidates = [];
    const pushCand = (p) => {
      if (p >= 1 && p <= lastPage && !candidates.includes(p)) candidates.push(p);
    };
    if (foundPage) {
      pushCand(foundPage);
      for (const d of [-1, 1, -2, 2]) pushCand(foundPage + d);
    } else {
      for (let p = 1; p <= Math.min(lastPage, 10); p++) pushCand(p);
    }

    let page = 0;
    let index = -1;
    for (const p of candidates) {
      const vl = (await getPage(p)).vlist;
      const i = vl.findIndex((v) => v.bvid === bvid);
      if (i >= 0) {
        page = p;
        index = i;
        break;
      }
    }

    if (!page) return { ok: false, error: "NOT_FOUND" };

    // 取目标页及前后页拼成连续列表，计算相邻作品
    const chain = [];
    for (const p of [page - 1, page, page + 1]) {
      if (p < 1 || p > lastPage) continue;
      const vl = (await getPage(p)).vlist;
      for (const v of vl) chain.push(v);
    }
    const ti = chain.findIndex((v) => v.bvid === bvid);
    const neighbor = (offset) => {
      const i = ti + offset;
      if (i < 0 || i >= chain.length) return null;
      const v = chain[i];
      return { bvid: v.bvid, title: v.title, author: v.author, created: v.created };
    };

    const rank = (page - 1) * ps + index + 1;
    return {
      ok: true,
      mid,
      bvid,
      page,
      indexInPage: index,
      ps,
      total,
      lastPage,
      rank,
      neighbors: {
        prev2: neighbor(-2),
        prev1: neighbor(-1),
        next1: neighbor(1),
        next2: neighbor(2),
      },
    };
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    return { ok: false, error: msg, mid, bvid };
  }
}

/* ============================================================
 * 消息处理
 * ============================================================ */

const handlers = {
  async RECORD_WATCH(msg) {
    return recordWatch(msg.bvid, msg.title);
  },
  async GET_DB() {
    return { ok: true, db: await getDb() };
  },
  async GET_PREFS() {
    return { ok: true, prefs: await getPrefs() };
  },
  async SET_PREFS(msg) {
    const prefs = Object.assign({}, await getPrefs(), msg.prefs || {});
    await chrome.storage.local.set({ [PREFS_KEY]: prefs });
    return { ok: true, prefs };
  },
  async LOCATE(msg) {
    const db = await getDb();
    let mid = msg.mid;
    let bvid = msg.bvid;
    if (!bvid && mid && db.byMid[mid]) bvid = db.byMid[mid].bvid;
    if (!bvid && db.last) bvid = db.last.bvid;
    if (!mid && db.last && db.last.bvid === bvid) mid = db.last.mid;
    return locateInSpace(mid, bvid);
  },
  async CLEAR_ALL() {
    await chrome.storage.local.remove(DB_KEY);
    return { ok: true };
  },
  async OPEN_TAB(msg) {
    if (msg.url) await chrome.tabs.create({ url: msg.url });
    return { ok: true };
  },
};

if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false;
    const handler = handlers[msg.type];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(msg, sender))
      .then((res) => {
        try { sendResponse(res); } catch (e) {}
      })
      .catch((e) => {
        try { sendResponse({ ok: false, error: (e && e.message) || String(e) }); } catch (e2) {}
      });
    return true;
  });

  chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.local.get(PREFS_KEY).then((d) => {
      if (!d[PREFS_KEY]) chrome.storage.local.set({ [PREFS_KEY]: DEFAULT_PREFS });
    });
    // 清理 1.x 旧版本遗留的缓存键
    try {
      chrome.storage.local.remove(["bwm_records_v1", "bwm_meta_v1"]);
    } catch (e) {}
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { md5, getMixinKey, encodeWbiQuery, arcSearch, locateInSpace, fetchVideoInfo };
}
