// 带路页脚本（必须放成外部文件：页面在浏览器里会被 CSP 按 sha256 放行，
// 只有 <script src="..."> 的本地文件才会被内联并加哈希；内联 <script> 会被挡掉）。
//
// 页面外壳的 CSP 是 connect-src 'none'（不能 fetch）。所以整页跳到自己服务的根：
//   window.magpie.service（host 给的绝对地址）或 本机 127.0.0.1:3439。
(async () => {
  let port = 3439;
  let service = "";
  try { await window.magpie?.ready } catch {}
  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && /^https?:\/\//.test(s)) service = s;
  } catch {}
  const base = (service || ("http://127.0.0.1:" + port)).replace(/\/+$/, "");
  const said = () => document.getElementById("said");
  let tries = 0;
  const go = () => {
    try { location.replace(base + "/"); } catch {}
  };
  if (said()) said().textContent = "正在连接 " + base + " …";
  // 插件刚升级/宿主刚重启时，本地服务可能还有几秒空窗；先等 1.2s 再跳，
  // 减少"跳过去正好撞上 127.0.0.1 拒绝连接"的概率（页面 CSP 是 connect-src 'none'，
  // 没法用 fetch 探测，只能整页跳；跳失败后 WebKit 的错误页不会跑我们的脚本，所以要提前等）。
  setTimeout(go, 1200);
  const timer = setInterval(() => {
    tries += 1;
    if (tries > 40) { clearInterval(timer); if (said()) said().textContent = "连不上 " + base + "（插件服务没起来？刷新一下这个页面）"; return; }
    if (said()) said().textContent = "正在等待插件服务启动… (" + tries + "/40) — 若停在这里，刷新页面即可";
    go();
  }, 1500);
})();
