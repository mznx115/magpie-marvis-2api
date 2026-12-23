// 「Marvis QIMEI36」页面 + 本地服务（magpie.page）。
//
// 为什么要有它：magpie 的插件选项只有 Off/On 开关（没有文本输入框），要让人填 qimei36
// 只能自带页面：package.json 的 magpie.page + 这里的 127.0.0.1 小 HTTP 服务
// （magpie 会把页面服务代理到 panel 的源下，手机/远程访问也能用）。
//
// 规则（和 fingerprint.fixedQimei36() 一致）：
//   填了 qimei36 → 每次请求都用它（uskey 仍按请求现签）
//   留空         → 每请求申请一枚新 qimei36（0.4.4 起的备用方案）
//
// 路由：
//   GET  /              页面
//   GET  /api/qimei     { saved, env, effective }
//   POST /api/qimei     {"qimei36":"<36 hex | 空串>"} → 保存 / 清空

import http from "node:http"
import { readFileSync } from "node:fs"
import { fixedQimei36, readSavedQimei36, writeSavedQimei36 } from "../marvis/fingerprint.mjs"

const PAGE_URL = new URL("../../page/ui.html", import.meta.url)

function pageHtml() {
  try {
    return readFileSync(PAGE_URL, "utf8")
  } catch {
    return '<!doctype html><meta charset="utf-8"><h3 style="font:16px system-ui;padding:24px">page/ui.html 缺失（插件文件不完整）</h3>'
  }
}

// 页面是在 magpie 的 sandbox iframe 里跑的（opaque origin，请求带 Origin: null）：
// 跨源 fetch 必须回 ACAO: *（magpie 会把服务挂在 panel 自己的地址下）。
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS })
  res.end(body)
}

function readBody(req, limit = 4096) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on("data", (c) => {
      size += c.length
      if (size <= limit) chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", () => resolve(""))
  })
}

function envQimei() {
  const q = String(process.env.MARVIS_QIMEI36 || "").trim().toLowerCase()
  return /^[0-9a-f]{36}$/.test(q) ? q : ""
}

async function handle(req, res) {
  const url = String(req.url || "/")
  const path = url.split("?")[0]

  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS)
    res.end()
    return
  }

  if (req.method === "GET" && (path === "/" || path === "/index.html")) {
    const html = pageHtml()
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...CORS })
    res.end(html)
    return
  }

  if (req.method === "GET" && path === "/api/qimei") {
    sendJson(res, 200, {
      saved: readSavedQimei36(),
      env: envQimei(),
      effective: fixedQimei36(),
    })
    return
  }

  if (req.method === "POST" && path === "/api/qimei") {
    let body = {}
    try {
      body = JSON.parse((await readBody(req)) || "{}")
    } catch {
      sendJson(res, 400, { ok: false, error: "请求不是合法 JSON" })
      return
    }
    try {
      const saved = writeSavedQimei36(body?.qimei36 ?? "")
      sendJson(res, 200, { ok: true, saved, effective: fixedQimei36() })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: "not found" })
}

/**
 * 起页面服务（只起一次）。端口默认 3439，可用环境变量 MARVIS_PAGE_PORT 改。
 * @param {{ port?: number }} [opts]
 */
export function startQimeiService(opts = {}) {
  const g = /** @type {any} */ (globalThis)
  if (g.__marvisQimeiService) return g.__marvisQimeiService
  // 单元测试里不要起监听（否则 node --test 会被常驻 server 挂住不退出）
  if (process.env.NODE_TEST_CONTEXT) return null
  const srv = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      try {
        sendJson(res, 500, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
      } catch { /* 连接已断 */ }
    })
  })
  const port = Number(opts.port || process.env.MARVIS_PAGE_PORT || 3439)
  let tries = 0
  const listen = () => {
    try {
      srv.listen(port, "127.0.0.1")
      srv.unref?.() // 不阻止进程退出
    } catch (e) {
      logErr(e)
    }
  }
  const logErr = (e) => {
    try {
      console.error("[marvis] qimei 页面服务: " + String(e?.message ?? e))
    } catch { /* 没有 console 就算了 */ }
  }
  srv.on("error", (e) => {
    // 插件宿主初始化时会起两次（可能有并发/重启），先到的那次占着端口 —— 等一会儿再试
    if (e?.code === "EADDRINUSE" && tries < 12) {
      tries += 1
      setTimeout(listen, 1500)
      return
    }
    logErr(e)
  })
  listen()
  g.__marvisQimeiService = srv
  return srv
}
