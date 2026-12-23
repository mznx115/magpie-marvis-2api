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
import { readFileSync, readdirSync, statSync } from "node:fs"
import { fixedQimei36, readSavedQimei36, writeSavedQimei36, configDir, freshDevicePair } from "../marvis/fingerprint.mjs"
import { BASE } from "../context.mjs"
import { businessHeaders } from "../marvis/protocol.mjs"
import { nextResetAt } from "../hooks/usage.mjs"
import { join } from "node:path"

const WALLET_URL = `${BASE}/v3/marvis_get_wallet`

function readJsonSafe(path) {
  try { return JSON.parse(readFileSync(path, "utf8")) } catch { return null }
}

async function walletOf(acct) {
  try {
    const body = "{}"
    const res = await fetch(WALLET_URL, {
      method: "POST",
      headers: businessHeaders(acct, { query: body, method: "POST" }),
      body,
      signal: AbortSignal.timeout(12_000),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const w = JSON.parse(text)?.data
    if (!w) throw new Error("返回体没有 data")
    const total = Number(w.total_tokens ?? 0)
    const used = Number(w.used_tokens ?? 0)
    const avail = Number(w.avail_tokens ?? Math.max(0, total - used))
    const frozen = Number(w.frozen_tokens ?? 0)
    return { ok: true, total, used, avail, frozen }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 120) }
  }
}

/**
 * 扫描本机官方 Marvis 客户端数据，找它的 qimei36（Windows: %APPDATA%\Tencent\Marvis）。
 * 与 scripts/get-official-qimei.ps1 同一套办法：beacon db（bc_*.db / -wal）里的
 * "q36":"…"、"A153":"…"，以及 Cookies 里的 qimei36=…。
 * 只读、不写；找不到时返回空数组 + 说明。
 */
function scanOfficialQimei() {
  const roots = []
  const appdata = process.env.APPDATA
  if (appdata) roots.push(join(appdata, "Tencent", "Marvis"))
  if (process.env.MARVIS_CLIENT_DIR) roots.push(process.env.MARVIS_CLIENT_DIR)
  const found = new Map() // qimei -> file
  let scanned = 0
  const walk = (dir, depth) => {
    if (depth > 5) return
    let ents = []
    try { ents = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { walk(p, depth + 1); continue }
      try {
        const st = statSync(p)
        if (st.size > 40 * 1024 * 1024) continue
        scanned += 1
        const text = readFileSync(p).toString("latin1")
        for (const re of [/q36"\s*:\s*"([0-9a-fA-F]{36})"/g, /A153"\s*:\s*"([0-9a-fA-F]{36})"/g, /qimei36=([0-9a-fA-F]{36})/g]) {
          let m
          while ((m = re.exec(text))) {
            const q = m[1].toLowerCase()
            if (!found.has(q)) found.set(q, p)
          }
        }
      } catch { /* 被占用/没权限 → 跳过 */ }
    }
  }
  for (const r of roots) walk(r, 0)
  return {
    found: [...found.entries()].map(([qimei36, file]) => ({ qimei36, file })),
    scanned,
    roots,
    hint: found.size ? "" : "没找到：先安装并登录过官方 Marvis 客户端（Windows），或在装有客户端的机器上跑 scripts/get-official-qimei.ps1",
  }
}


// —— 调 magpie 面板自己的 API（启用/停用账号要用）——
// 面板鉴权：GET /?k=<MAGPIE_WEB_KEY> 会种一个登录 cookie；之后带 cookie 调 /api/*。
//   端口：MARVIS_PANEL_URL（默认 http://127.0.0.1:3424，即 `magpie web --addr` 的地址）
//   key ：环境变量 MAGPIE_WEB_KEY（magpie 启动时打印的链接里的 k=）；没有就报错提示
const PANEL_AGENT = "plugin:marvis"
let panelCookie = null

function panelBase() {
  return String(process.env.MARVIS_PANEL_URL || "http://127.0.0.1:3424").replace(/\/+$/, "")
}

async function panelLogin() {
  if (panelCookie !== null) return panelCookie
  const key = String(process.env.MAGPIE_WEB_KEY || "").trim()
  if (!key) { panelCookie = ""; return "" }
  try {
    const r = await fetch(panelBase() + "/?k=" + encodeURIComponent(key), { redirect: "manual", signal: AbortSignal.timeout(8000) })
    const raw = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : (r.headers.get("set-cookie") ? [r.headers.get("set-cookie")] : [])
    panelCookie = raw.map((c) => c.split(";")[0]).filter(Boolean).join("; ")
  } catch { panelCookie = "" }
  return panelCookie
}

async function panelApi(path, body) {
  const cookie = await panelLogin()
  if (!cookie && body !== undefined) {
    return { ok: false, error: "调 magpie API 需要登录 cookie：设置环境变量 MAGPIE_WEB_KEY（magpie 启动链接里的 k=）后重启 magpie" }
  }
  try {
    const r = await fetch(panelBase() + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
      redirect: "manual",
    })
    const text = await r.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { /* 非 JSON */ }
    if (!r.ok) {
      const err = (data && (data.error || data.message)) || text.slice(0, 160) || `HTTP ${r.status}`
      return { ok: false, error: String(err).slice(0, 200) }
    }
    return { ok: true, data }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) }
  }
}

/** 今日 marvis 请求统计：{calls, ok, risk, other}（读 <config>/usage.jsonl） */
function statsToday(name) {
  const out = { calls: 0, ok: 0, risk: 0, other: 0 }
  try {
    const d0 = new Date()
    const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}-${String(d0.getDate()).padStart(2, "0")}`
    const file = join(configDir(), "usage.jsonl")
    const lines = readFileSync(file, "utf8").split("\n")
    for (const line of lines) {
      if (!line || line.indexOf("marvis") < 0) continue
      let r
      try { r = JSON.parse(line) } catch { continue }
      if (r.provider !== "marvis") continue
      if (r.providerAccount !== name) continue
      if (!String(r.t || "").startsWith(today)) continue  // 注意：t 是本地时区 ISO，跨小时边界差异可忽略
      out.calls += 1
      if (r.status === 200 || r.status === 201) out.ok += 1
      else if (r.status === 429 && /4100404|风控/.test(String(r.err || ""))) out.risk += 1
      else out.other += 1
    }
  } catch { /* 没有 usage.jsonl 就算了 */ }
  return out
}

/** 本地 4100404 冷却剩余毫秒（按 openid） */
function readCooldowns() {
  try {
    const d = JSON.parse(readFileSync(join(configDir(), "marvis-risk-cooldown.json"), "utf8"))
    return d && typeof d === "object" ? d : {}
  } catch {
    return {}
  }
}

/** 账号列表 + 额度（magpie 的 plugin-auth.json / logins.json + 上游钱包） */
async function accountsPayload() {
  const auth = readJsonSafe(join(configDir(), "plugin-auth.json")) || {}
  const logins = readJsonSafe(join(configDir(), "logins.json")) || []
  /** @type {Map<string, boolean>} */
  const onByUser = new Map()
  if (Array.isArray(logins)) {
    for (const e of logins) if (e && e.agent === "plugin:marvis") onByUser.set(String(e.user || ""), e.on === true)
  }
  const cooldowns = readCooldowns()
  const out = []
  for (const [key, v] of Object.entries(auth)) {
    if (!key.startsWith("marvis")) continue
    const meta = (v && v.metadata) || {}
    const openid = String(meta.openid ?? v?.uid ?? "")
    const acct = {
      openid,
      accessToken: String(v?.access ?? v?.key ?? ""),
      guid: String(meta.guid ?? ""),
      loginType: String(meta.loginType ?? "1"),
    }
    const name = String(v?.accountId ?? meta.nickname ?? key)
    const expires = Number(v?.expires) || 0
    const cd = cooldowns[openid] || null
    const cdLeft = cd && Number(cd.until) > Date.now() ? Number(cd.until) - Date.now() : 0
    out.push({
      key,
      name,
      nickname: String(meta.nickname ?? ""),
      loginType: String(meta.loginType ?? ""),
      expiresAt: expires ? new Date(expires).toISOString() : "",
      expiresInMs: expires ? expires - Date.now() : null,
      enabled: onByUser.get(name) === true,
      usage: await walletOf(acct),
      stats: statsToday(name),
      cooldown: { leftMs: cdLeft, step: cd ? Number(cd.step) || 0 : 0, until: cd ? Number(cd.until) : 0 },
    })
  }
  out.sort((a, b) => Number(b.enabled) - Number(a.enabled))
  return { accounts: out, resetAt: nextResetAt(), now: new Date().toISOString() }
}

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

  // —— 出票桥并入（0.4.10）：原来单独的 4617 python 服务现在由本服务代劳 ——
  // POST /uskey  {bus_info, guid, fresh}  → {ok, uskey, len, qimei36, qimei_source}
  // 与旧桥的返回形状一致；这里总是现申请一枚新 qimei + 现签（旧的 per-openid 设备表已不用）。
  if (req.method === "GET" && path === "/health") {
    sendJson(res, 200, { ok: true, backend: "node", service: "marvis-qimei-page" })
    return
  }
  if (req.method === "POST" && path === "/uskey") {
    let body = {}
    try {
      body = JSON.parse((await readBody(req, 64 * 1024)) || "{}")
    } catch {
      sendJson(res, 400, { ok: false, error: "bad json" })
      return
    }
    const busInfo = String(body?.bus_info || "").trim()
    if (!busInfo) {
      sendJson(res, 400, { ok: false, error: "bus_info required" })
      return
    }
    try {
      const { uskey, qimei36 } = await freshDevicePair(busInfo)
      if (!uskey) {
        sendJson(res, 503, { ok: false, error: "uskey unavailable" })
        return
      }
      sendJson(res, 200, { ok: true, uskey, len: uskey.length, qimei36, qimei_source: "fresh", backend: "node" })
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
    }
    return
  }

  // 从本机 Marvis 客户端导入登录态（Windows；需管理员权限读进程内存）
  // 走 magpie 自己的 /api/plugin-signin，method 2 = 「从本机 Marvis 导入」（methods() 里的顺序）
  if (req.method === "POST" && path === "/api/import-desktop") {
    const r = await panelApi("plugin-signin", { Provider: "marvis", Method: 2 })
    if (!r.ok) {
      sendJson(res, 502, { ok: false, error: r.error })
      return
    }
    // magpie 的 signin 是异步的：返回 {id,state:"waiting"}，要轮询 GET api/signin/<id> 直到 done/failed
    let out = r.data
    const id = out && out.id
    if (id && out.state === "waiting") {
      for (let i = 0; i < 20; i++) {
        await new Promise((ok) => setTimeout(ok, 1000))
        const st = await panelApi("signin/" + encodeURIComponent(id))
        if (!st.ok) break
        out = st.data || out
        if (out.state && out.state !== "waiting") break
      }
    }
    sendJson(res, 200, { ok: true, result: out })
    return
  }

  // 启用/停用账号：POST /api/account/toggle {"user":"账号2","on":true|false}
  // 走 magpie 自己的 POST /api/login/on|off（跟面板里点那个圆点一样）。
  if (req.method === "POST" && path === "/api/account/toggle") {
    let body = {}
    try { body = JSON.parse((await readBody(req)) || "{}") } catch { /* */ }
    const user = String(body?.user || "").trim()
    const on = body?.on === true
    if (!user) { sendJson(res, 400, { ok: false, error: "user required" }); return }
    const r = await panelApi("login/" + (on ? "on" : "off"), { agent: PANEL_AGENT, user })
    sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true } : { ok: false, error: r.error })
    return
  }

  if (req.method === "POST" && path === "/api/qimei/from-official") {
    try {
      sendJson(res, 200, scanOfficialQimei())
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
    }
    return
  }

  if (req.method === "GET" && path === "/api/accounts") {
    try {
      sendJson(res, 200, await accountsPayload())
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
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
