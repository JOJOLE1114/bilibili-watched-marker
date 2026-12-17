/*
 * B站观看定位 - 视频页内容脚本（www.bilibili.com）
 * 记录当前正在观看的视频（bvid + 标题），供进入 UP 主主页后定位使用。
 */

(function () {
  "use strict";

  let lastRecorded = null;
  let toastTimer = null;

  function currentBvid() {
    const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    return m ? m[1] : null;
  }

  function showToast(text) {
    let el = document.getElementById("bwm-video-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "bwm-video-toast";
      el.style.cssText = [
        "position:fixed",
        "right:24px",
        "bottom:28px",
        "z-index:2147483000",
        "padding:9px 14px",
        "border-radius:10px",
        "background:rgba(24,25,28,.92)",
        "color:#fff",
        "font:600 12.5px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif",
        "box-shadow:0 8px 28px rgba(0,0,0,.3)",
        "opacity:0",
        "transition:opacity .25s ease",
        "pointer-events:none",
        "max-width:320px",
      ].join(";");
      const dot = document.createElement("span");
      dot.style.cssText =
        "display:inline-block;width:8px;height:8px;border-radius:50%;background:#fb7299;margin-right:7px;vertical-align:1px;";
      el.appendChild(dot);
      const span = document.createElement("span");
      span.id = "bwm-video-toast-text";
      el.appendChild(span);
      document.documentElement.appendChild(el);
    }
    document.getElementById("bwm-video-toast-text").textContent = text;
    el.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.opacity = "0";
    }, 3200);
  }

  function record() {
    const bvid = currentBvid();
    if (!bvid || bvid === lastRecorded) return;
    lastRecorded = bvid;

    const title = (document.title || "")
      .replace(/_哔哩哔哩_bilibili\s*$/, "")
      .trim();

    try {
      chrome.runtime.sendMessage({ type: "RECORD_WATCH", bvid, title }, (res) => {
        if (res && res.ok) {
          showToast("已记住这条视频，进入UP主主页会自动定位");
        }
      });
    } catch (e) {
      /* 扩展上下文失效等情况忽略 */
    }
  }

  // 视频页标题可能异步更新，延迟再取一次标题更稳
  function recordSoon() {
    setTimeout(record, 500);
    setTimeout(() => {
      // 标题若在稍后补全，更新本地记录标题（仅在首次记录后短时间内）
      const bvid = currentBvid();
      if (bvid && lastRecorded === bvid) return;
      record();
    }, 1600);
  }

  // SPA 路由监听（从推荐视频直接切换）
  const origPush = history.pushState;
  history.pushState = function () {
    origPush.apply(this, arguments);
    setTimeout(recordSoon, 80);
  };
  const origReplace = history.replaceState;
  history.replaceState = function () {
    origReplace.apply(this, arguments);
    setTimeout(recordSoon, 80);
  };
  window.addEventListener("popstate", recordSoon);
  window.addEventListener("hashchange", recordSoon);
  setInterval(record, 1500);

  recordSoon();
})();
