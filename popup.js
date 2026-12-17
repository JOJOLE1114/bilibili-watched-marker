(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let dbCache = null;

  function fmtRel(ts) {
    if (!ts) return "";
    const diff = Date.now() - ts;
    if (diff < 60000) return "刚刚";
    if (diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
    if (diff < 86400000) return Math.floor(diff / 3600000) + " 小时前";
    const d = new Date(ts);
    return d.getMonth() + 1 + "月" + d.getDate() + "日";
  }

  function setMsg(text, isError) {
    const el = $("msg");
    el.textContent = text || "";
    el.className = "msg" + (isError ? " error" : "");
  }

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(res || null));
      } catch (e) {
        resolve(null);
      }
    });
  }

  function openTab(url) {
    try {
      chrome.tabs.create({ url });
    } catch (e) {}
  }

  function uploadUrl(mid) {
    return "https://space.bilibili.com/" + mid + "/upload/video";
  }
  function dynUrl(mid) {
    return "https://space.bilibili.com/" + mid + "/dynamic";
  }

  function render() {
    const db = dbCache || { byMid: {}, last: null, recent: [] };
    const last = db.last;

    if (!last || !last.bvid) {
      $("lastEmpty").hidden = false;
      $("lastInfo").hidden = true;
      $("lastBtns").hidden = true;
    } else {
      $("lastEmpty").hidden = true;
      $("lastInfo").hidden = false;
      $("lastBtns").hidden = false;
      $("lastTitle").textContent = last.title || last.bvid;
      $("lastMeta").textContent =
        (last.author ? last.author + " · " : "") + fmtRel(last.ts);
      $("openUploadBtn").disabled = !last.mid;
      $("openDynBtn").disabled = !last.mid;
      $("openUploadBtn").onclick = () => last.mid && openTab(uploadUrl(last.mid));
      $("openDynBtn").onclick = () => last.mid && openTab(dynUrl(last.mid));
    }

    // 最近观看的 UP 主（按时间倒序，按 mid 去重）
    const listEl = $("recentList");
    listEl.textContent = "";
    const seen = new Set();
    const rows = [];
    for (const r of db.recent || []) {
      if (!r || !r.mid || seen.has(r.mid)) continue;
      seen.add(r.mid);
      rows.push(r);
      if (rows.length >= 5) break;
    }
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "暂无";
      listEl.appendChild(empty);
    }
    for (const r of rows) {
      const item = document.createElement("div");
      item.className = "recent-item";

      const main = document.createElement("div");
      main.className = "recent-main";
      const t = document.createElement("div");
      t.className = "recent-title";
      t.textContent = r.author || "UP主 " + r.mid;
      t.title = r.title || "";
      const s = document.createElement("div");
      s.className = "recent-sub";
      s.textContent = (r.title || "") + " · " + fmtRel(r.ts);
      main.appendChild(t);
      main.appendChild(s);

      const b1 = document.createElement("button");
      b1.className = "mini";
      b1.textContent = "投稿";
      b1.title = "在投稿列表定位这条视频";
      b1.onclick = () => openTab(uploadUrl(r.mid));

      const b2 = document.createElement("button");
      b2.className = "mini";
      b2.textContent = "动态";
      b2.title = "在动态中定位这条视频";
      b2.onclick = () => openTab(dynUrl(r.mid));

      item.appendChild(main);
      item.appendChild(b1);
      item.appendChild(b2);
      listEl.appendChild(item);
    }
  }

  async function loadAll() {
    const [dbRes, prefsRes] = await Promise.all([send({ type: "GET_DB" }), send({ type: "GET_PREFS" })]);
    dbCache = (dbRes && dbRes.db) || { byMid: {}, last: null, recent: [] };
    const prefs = Object.assign({ autoLocate: true, preferredTab: "dynamic" }, (prefsRes && prefsRes.prefs) || {});
    $("autoLocate").checked = !!prefs.autoLocate;
    $("preferredTab").value = prefs.preferredTab === "upload" ? "upload" : "dynamic";
    render();
  }

  $("autoLocate").addEventListener("change", (e) => {
    send({ type: "SET_PREFS", prefs: { autoLocate: e.target.checked } }).then(() => setMsg("已保存"));
  });
  $("preferredTab").addEventListener("change", (e) => {
    send({ type: "SET_PREFS", prefs: { preferredTab: e.target.value } }).then(() => setMsg("已保存"));
  });

  $("clearBtn").addEventListener("click", () => {
    if (!window.confirm("确定清空本地保存的观看定位记录吗？")) return;
    send({ type: "CLEAR_ALL" }).then((res) => {
      if (res && res.ok) {
        dbCache = { byMid: {}, last: null, recent: [] };
        render();
        setMsg("已清空");
      } else {
        setMsg("清空失败", true);
      }
    });
  });

  loadAll();
})();
