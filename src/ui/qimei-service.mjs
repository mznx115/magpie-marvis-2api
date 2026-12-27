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
//   GET  /api/qimei     { saved, effective }
//   POST /api/qimei     {"qimei36":"<36 hex | 空串>"} → 保存 / 清空

import http from "node:http"
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { fixedQimei36, readSavedQimei36, writeSavedQimei36, readAccountQimei36, writeAccountQimei36, configDir, freshDevicePair } from "../marvis/fingerprint.mjs"
import { BASE, DISPLAY_BY_SLOT, expectedServedModel, sameModelFamily, canonicalModelId } from "../context.mjs"
import { businessHeaders, llmHeaders } from "../marvis/protocol.mjs"
import { mintUskey } from "../marvis/local-uskey.mjs"
import { nextResetAt } from "../hooks/usage.mjs"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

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
/** 从 Windows 卸载注册表项里找 Marvis 的安装目录（不装 C 盘也能找到） */
function registryMarvisDirs() {
  if (process.platform !== "win32") return []
  const keys = [
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ]
  const dirs = new Set()
  for (const key of keys) {
    let out = ""
    try {
      out = execFileSync("reg", ["query", key, "/s", "/f", "Marvis"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 16 * 1024 * 1024,
      })
    } catch { continue }
    for (const m of out.matchAll(/([A-Za-z]:\\[^"\r\n]+?\.exe)/g)) {
      const exe = m[1]
      const dir = exe.slice(0, exe.lastIndexOf("\\"))
      // Uninstall.exe 常在 <安装目录>\Application\；把它和上一级都当作候选根
      let d = dir
      for (let i = 0; i < 3 && d; i++) {
        // 只收路径里带 Marvis 的目录，别把 C:\Program Files 之类也拿去递归扫
        if (d.toLowerCase().includes("marvis")) dirs.add(d)
        const up = d.slice(0, Math.max(0, d.lastIndexOf("\\")))
        if (!up || up.length <= 3) break
        d = up
      }
    }
  }
  return [...dirs]
}

/** 常见驱动器的默认安装目录（D:\Program Files\Tencent\Marvis 之类） */
function defaultDriveMarvisDirs() {
  if (process.platform !== "win32") return []
  const out = []
  for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
    for (const rel of ["Program Files\\Tencent\\Marvis", "Program Files (x86)\\Tencent\\Marvis", "Tencent\\Marvis", "Apps\\Tencent\\Marvis"]) {
      const p = letter + ":\\" + rel
      try { if (existsSync(p)) out.push(p) } catch { /* */ }
    }
  }
  return out
}

function scanOfficialQimei() {
  // 数据目录（%APPDATA%\Tencent\Marvis）通常不随安装盘变化；但自定义安装/自定义数据目录也要能扫到：
  // 依次加 APPDATA / LOCALAPPDATA / 注册表安装目录 / 各盘常见安装目录 / MARVIS_CLIENT_DIR
  const cand = []
  if (process.env.APPDATA) cand.push(join(process.env.APPDATA, "Tencent", "Marvis"))
  if (process.env.LOCALAPPDATA) cand.push(join(process.env.LOCALAPPDATA, "Tencent", "Marvis"))
  if (process.env.MARVIS_CLIENT_DIR) cand.push(process.env.MARVIS_CLIENT_DIR)
  cand.push(...registryMarvisDirs(), ...defaultDriveMarvisDirs())
  const roots = []
  const seen = new Set()
  for (const r of cand) {
    const k = String(r).toLowerCase()
    if (!r || seen.has(k)) continue
    seen.add(k)
    try { if (existsSync(r)) roots.push(r) } catch { /* */ }
  }
  const found = new Map() // qimei -> file
  let scanned = 0
  // 只读可能带 qimei 的文件（db / wal / ldb / log / json / Cookies），跳过安装目录里的大树；
  // 否则扫 Program Files 下几百 MB 会把 bun 事件循环卡住（页面服务跟着失联）
  const SKIP_DIRS = new Set(["models", "sandbox", "node_modules", "win32-native", "agent-bridge", "tool", "offlinepack", "gpucache", "code cache", "cache", "caches"])
  const WANT_FILE = /\.db|\.ldb|\.log$|\.txt$|\.jsonl$|\.sqlite|^cookies$/i
  const walk = (dir, depth) => {
    if (depth > 5 || scanned > 5000) return
    let ents = []
    try { ents = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name.toLowerCase())) walk(p, depth + 1)
        continue
      }
      if (!WANT_FILE.test(e.name)) continue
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
let panelCookie = ""

function panelBase() {
  return String(process.env.MARVIS_PANEL_URL || "http://127.0.0.1:3424").replace(/\/+$/, "")
}

async function panelLogin(force = false) {
  if (panelCookie && !force) return panelCookie
  const key = String(process.env.MAGPIE_WEB_KEY || "").trim()
  if (!key) return ""
  try {
    const r = await fetch(panelBase() + "/?k=" + encodeURIComponent(key), { redirect: "manual", signal: AbortSignal.timeout(8000) })
    const raw = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : (r.headers.get("set-cookie") ? [r.headers.get("set-cookie")] : [])
    const cookie = raw.map((c) => c.split(";")[0]).filter(Boolean).join("; ")
    // 只在成功拿到 cookie 时缓存；临时网络失败下次还能重试，不把失败永久缓存
    if (cookie) panelCookie = cookie
    return cookie
  } catch {
    return ""
  }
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
// 今日统计：增量读 usage.jsonl（只读新追加的字节）——页面 5 秒轮询也不会每次重读整份文件
let usageState = { file: "", offset: 0, day: "", partial: "", byName: new Map() }

function usageTodayMap() {
  const d0 = new Date()
  const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}-${String(d0.getDate()).padStart(2, "0")}`
  const file = join(configDir(), "usage.jsonl")
  if (usageState.day !== today || usageState.file !== file) {
    usageState = { file, offset: 0, day: today, partial: "", byName: new Map() }
  }
  try {
    const st = statSync(file)
    if (st.size < usageState.offset) { usageState.offset = 0; usageState.partial = ""; usageState.byName = new Map() }
    if (st.size > usageState.offset) {
      const len = st.size - usageState.offset
      const fd = openSync(file, "r")
      let buf
      try {
        buf = Buffer.alloc(len)
        readSync(fd, buf, 0, len, usageState.offset)
      } finally { closeSync(fd) }
      usageState.offset = st.size
      const lines = (usageState.partial + buf.toString("utf8")).split("\n")
      usageState.partial = lines.pop() || ""
      for (const line of lines) {
        if (!line || line.indexOf("marvis") < 0) continue
        let r
        try { r = JSON.parse(line) } catch { continue }
        if (r.provider !== "marvis") continue
        if (!String(r.t || "").startsWith(today)) continue
        const nm = String(r.providerAccount ?? "")
        let o = usageState.byName.get(nm)
        if (!o) { o = { calls: 0, ok: 0, risk: 0, other: 0, tokens: 0 }; usageState.byName.set(nm, o) }
        o.calls += 1
        if (r.status === 200 || r.status === 201) o.ok += 1
        else if (r.status === 429 && /4100404|风控/.test(String(r.err || ""))) o.risk += 1
        else o.other += 1
        // Marvis 计费口径：只算未命中缓存的 token（cache_read 命中的不计），且**按一半计**
        // —— 实测钱包 used 增量 = round((in + out) / 2)：41+16 → 29；48+300 → 174 ✅
        if (r.status === 200 || r.status === 201) o.tokens += Math.round((Number(r.in || 0) + Number(r.out || 0)) / 2)
      }
    }
  } catch { /* 没有 usage.jsonl 就算了 */ }
  return usageState.byName
}

function statsToday(name) {
  const o = usageTodayMap().get(String(name))
  return o ? { ...o } : { calls: 0, ok: 0, risk: 0, other: 0, tokens: 0 }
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

// 钱包缓存：页面实时刷新的数据来自本地 usage.jsonl；上游钱包只每 60 秒打一次做校正
const walletCache = new Map() // openid -> { at, value }
const WALLET_TTL_MS = 60_000
async function walletOfCached(acct) {
  const key = acct.openid || acct.accessToken
  const c = walletCache.get(key)
  if (c && Date.now() - c.at < WALLET_TTL_MS) return { ...c.value, at: c.at }
  const value = await walletOf(acct)
  walletCache.set(key, { at: Date.now(), value })
  return { ...value, at: Date.now() }
}


// ── 后端模型（实测）────────────────────────────────────────────────
// 每 6 小时（或页面点刷新时）用一枚最小请求问上游「这个槽位实际落在哪个模型」，
// 结果缓存进 marvis-served.json 并在页面显示。原来靠 systemd timer 改源码 + 重启 magpie，
// 现在不需要：同家族尾缀差异（official/external/h20）本来就不是换模型。
const SERVED_TTL_MS = 6 * 60 * 60 * 1000
let servedCache = null
let servedProbing = null

const servedFile = () => join(configDir(), "marvis-served.json")

/**
 * 账号来源：独立网关（EXE / server.mjs）用 accounts.json；magpie 插件用 plugin-auth.json。
 * 独立网关启动时把实际账号文件路径放进 MARVIS_STANDALONE_ACCOUNTS。
 */
function gatewayAccounts() {
  const standaloneFile = String(process.env.MARVIS_STANDALONE_ACCOUNTS || "")
  if (standaloneFile) return { standalone: true, file: standaloneFile, auth: readJsonSafe(standaloneFile) || {} }
  return { standalone: false, file: "", auth: readJsonSafe(join(configDir(), "plugin-auth.json")) || {} }
}

function writeAccountsAtomic(file, accounts) {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(accounts, null, 2) + "\n", { mode: 0o600 })
  renameSync(tmp, file)
}

function readServedCache() {
  if (servedCache) return servedCache
  const d = readJsonSafe(servedFile())
  if (d && typeof d === "object" && d.map) servedCache = d
  return servedCache
}

function defaultSlots() {
  return Object.keys(DISPLAY_BY_SLOT).filter((slot) => /deepseek/i.test(DISPLAY_BY_SLOT[slot] || slot))
}

/** 全部槽位（"显示全部/彻底探测"时用），最多 40 个 */
function allSlots() {
  return Object.keys(DISPLAY_BY_SLOT).slice(0, 40)
}

async function probeOneSlot(acct, slot) {
  const model = expectedServedModel(slot)
  const hex = Math.random().toString(16).slice(2, 18)
  const meta = { scene: "agent_chat", agentTag: "main", conversationId: "conv_" + hex, responseId: "resp_" + hex, model }
  const headers = await llmHeaders(acct, meta)
  const ext = JSON.parse(headers["Ual-Access-MarvisExt"])
  const bus = `marvisAgentTag=main&marvisConversationID=${meta.conversationId}&marvisResponseID=${meta.responseId}&marvisScene=agent_chat&model=${model}&nonce=${ext.nonce}&originOpenID=${acct.openid}`
  const fixed = fixedQimei36(acct.openid)
  if (fixed) {
    ext.qimei36 = fixed
    ext.uskey = mintUskey(fixed, bus)
  } else {
    const fresh = await freshDevicePair(bus)
    ext.qimei36 = fresh.qimei36
    ext.uskey = fresh.uskey
  }
  headers["Ual-Access-MarvisExt"] = JSON.stringify(ext)
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages: [{ role: "user", content: "只回复:ok" }], max_tokens: 8, stream: false }),
    signal: AbortSignal.timeout(45_000),
  })
  const text = await r.text()
  let body = {}
  try { body = JSON.parse(text) } catch { /* 非 JSON */ }
  const served = String(r.headers.get("marvis-actual-model") || body?.model || "").trim()
  return { status: r.status, served }
}

/** 可选的探测账号列表（页面下拉用） */
function probeAccountChoices() {
  const { auth, standalone } = gatewayAccounts()
  return Object.entries(auth)
    .filter(([k, ent]) => k.startsWith("marvis") && ent && typeof ent === "object" && !(standalone && ent.disabled === true))
    .map(([key, ent]) => {
      const m = ent?.metadata || {}
      return { key, name: String(ent?.accountId || m.nickname || key), openid: String(m.openid || ent?.uid || "") }
    })
}

async function probeServed(opts = {}) {
  const list = (opts.slots && opts.slots.length ? opts.slots : defaultSlots()).slice(0, 40)
  const { auth, standalone } = gatewayAccounts()
  const entries = Object.entries(auth).filter(([k, v]) => k.startsWith("marvis") && v && typeof v === "object" && !(standalone && v.disabled === true))
  if (!entries.length) throw new Error("没有可用的 marvis 账号")
  // 选号：opts.account 可以是 key（marvis / marvis#xxx）或 openid；都不给就用第一个
  let picked = entries[0]
  if (opts.account) {
    const want = String(opts.account).toLowerCase()
    const hit = entries.find(([k, e]) => {
      const m = e?.metadata || {}
      return (
        k.toLowerCase() === want ||
        String(e?.accountId || "").toLowerCase() === want ||
        String(e?.uid || "").toLowerCase() === want ||
        String(m.openid || "").toLowerCase() === want
      )
    })
    if (!hit) throw new Error(`没找到账号：${opts.account}`)
    picked = hit
  }
  const [key, ent] = picked
  const meta0 = ent.metadata || {}
  const acct = {
    openid: String(meta0.openid || ent.uid || ""),
    accessToken: String(ent.access || ent.key || ""),
    guid: String(meta0.guid || ""),
    loginType: String(meta0.loginType || "1"),
  }
  const map = {}
  for (const slot of list) {
    try {
      const r = await probeOneSlot(acct, slot)
      const expected = expectedServedModel(slot)
      const served = r.served || ""
      // exact = 上游原样回同一个名字；family = 同家族不同节点（official/external/h20…）；diff = 真换了模型
      const kind = !served ? "none" : served === expected ? "exact" : sameModelFamily(served, expected) ? "family" : "diff"
      map[slot] = { served, status: r.status, expected, kind, same: kind === "exact" || kind === "family" }
    } catch (e) {
      map[slot] = { served: "", status: 0, error: String(e?.message ?? e).slice(0, 120), same: false }
    }
  }
  const out = { at: new Date().toISOString(), account: String(ent.accountId || meta0.nickname || key), accountKey: key, map }
  servedCache = out
  try { writeFileSync(servedFile(), JSON.stringify(out, null, 2)) } catch {}
  return out
}

function servedPayload(refresh, all, account) {
  let cache = readServedCache()
  const stale = !cache || !cache.at || Date.now() - Date.parse(cache.at) > SERVED_TTL_MS
  // 换了账号：旧结果不再算数（探测结果是「那个号」的视角），当作没探过
  if (cache && account) {
    const same = cache.accountKey ? cache.accountKey === account : cache.account === account
    if (!same) cache = null // 旧格式没记 key，也按「不是同一个号」处理
  }
  // 手动「立即探测」= 探**全部**槽位（用户期望点一次就全有）；
  // 后台 6 小时的自动探测才只探 DeepSeek 家族（省请求）。
  const slots = refresh ? allSlots() : defaultSlots()
  if ((refresh || stale) && !servedProbing) {
    servedProbing = probeServed({ slots, account })
      .catch(() => {})
      .finally(() => { servedProbing = null })
  }
  const rows = Object.keys(DISPLAY_BY_SLOT).map((slot) => {
    const rec = cache && cache.map ? cache.map[slot] : null
    return {
      slot,
      display: DISPLAY_BY_SLOT[slot] || slot,
      expected: expectedServedModel(slot),
      served: rec?.served || "",
      kind: rec?.kind || null,
      same: rec && typeof rec.same === "boolean" ? rec.same : null,
      probed: !!rec,
    }
  })
  return {
    at: cache?.at || null,
    account: cache?.account || null,
    accounts: probeAccountChoices(),
    probing: !!servedProbing,
    stale,
    rows,
  }
}

/** 账号列表 + 额度（magpie 的 plugin-auth.json / logins.json + 上游钱包） */
async function accountsPayload() {
  const { auth, standalone } = gatewayAccounts()
  const logins = standalone ? [] : readJsonSafe(join(configDir(), "logins.json")) || []
  /** @type {Map<string, boolean>} */
  const onByUser = new Map()
  // 账号顺序跟 magpie 供应商页一致：logins.json 里的 order（1,2,3…，用户在供应商页拖动/上移下移会改它）
  /** @type {Map<string, number>} */
  const orderByUser = new Map()
  // 「主要账号」(在供应商页点「设为主要」→ logins.json 里 first=true) 永远排第一个
  const primaryUsers = new Set()
  if (Array.isArray(logins)) {
    for (const e of logins) {
      if (e && e.agent === "plugin:marvis") {
        const u = String(e.user || "")
        onByUser.set(u, e.on === true)
        if (e.first === true) primaryUsers.add(u)
        const o = Number(e.order)
        if (Number.isFinite(o)) orderByUser.set(u, o)
      }
    }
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
    const usage = await walletOfCached(acct)
    const stats = statsToday(name)
    // 独立网关没有 magpie 的 usage.jsonl；额度条用钱包已用值作为今日已用，避免显示成 0
    if (standalone) stats.tokens = usage?.ok ? Number(usage.used || 0) : 0
    out.push({
      key,
      user: standalone ? key : name,
      name,
      openid,
      qimei36: fixedQimei36(openid),
      qimei36Own: readAccountQimei36(openid),
      nickname: String(meta.nickname ?? ""),
      loginType: String(meta.loginType ?? ""),
      expiresAt: expires ? new Date(expires).toISOString() : "",
      expiresInMs: expires ? expires - Date.now() : null,
      enabled: standalone ? v?.disabled !== true : onByUser.get(name) === true,
      usage,
      stats,
      cooldown: { leftMs: cdLeft, step: cd ? Number(cd.step) || 0 : 0, until: cd ? Number(cd.until) : 0 },
    })
  }
  // 按 magpie 供应商页里的账号顺序排（logins.json 的 order）；没有 order 的排最后
  out.sort((a, b) => {
    const pa = primaryUsers.has(a.name) ? 0 : 1
    const pb = primaryUsers.has(b.name) ? 0 : 1
    if (pa !== pb) return pa - pb
    const oa = orderByUser.has(a.name) ? orderByUser.get(a.name) : Number.MAX_SAFE_INTEGER
    const ob = orderByUser.has(b.name) ? orderByUser.get(b.name) : Number.MAX_SAFE_INTEGER
    if (oa !== ob) return oa - ob
    return Number(b.enabled) - Number(a.enabled)
  })
  return { accounts: out, resetAt: nextResetAt(), now: new Date().toISOString() }
}

// SEA / esbuild CJS 打包后没有 import.meta.url：回退到可执行文件同目录的 page/ui.html
function pageUrl() {
  try {
    const url = import.meta.url
    if (typeof url === "string") return new URL("../../page/ui.html", url)
  } catch {
    /* esbuild 打成 CJS 时没有 import.meta.url */
  }
  return pathToFileURL(join(dirname(process.execPath), "page", "ui.html"))
}

function pageHtml() {
  // esbuild 构建 EXE 时内嵌页面；源码运行 / magpie 插件走磁盘文件
  if (typeof __QIMEI_UI_HTML__ === "string") return __QIMEI_UI_HTML__
  try {
    return readFileSync(pageUrl(), "utf8")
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
      effective: fixedQimei36(),
      platform: process.platform,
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
      // 带 openid = 设某个账号单独的 qimei36（空串 = 删掉该账号设置、跟随全局）；不带 = 全局默认
      if (body && typeof body.openid === "string" && body.openid.trim()) {
        const openid = body.openid.trim()
        const q = writeAccountQimei36(openid, body?.qimei36 ?? "")
        sendJson(res, 200, { ok: true, openid, accountQimei36: q, saved: readSavedQimei36(), effective: fixedQimei36(openid) })
        return
      }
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
    const { standalone, file, auth } = gatewayAccounts()
    if (standalone) {
      const key = Object.prototype.hasOwnProperty.call(auth, user)
        ? user
        : Object.keys(auth).find((k) => {
            const v = auth[k]
            return v && typeof v === "object" && (String(v.accountId ?? "") === user || String(v.metadata?.nickname ?? "") === user)
          })
      if (!key || !auth[key] || typeof auth[key] !== "object") {
        sendJson(res, 404, { ok: false, error: "账号不存在" })
        return
      }
      if (on) delete auth[key].disabled
      else auth[key].disabled = true
      try {
        writeAccountsAtomic(file, auth)
        sendJson(res, 200, { ok: true })
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String(e?.message ?? e).slice(0, 200) })
      }
      return
    }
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

  // GET /api/served[?refresh=1] —— 前端显示名 → 后端实际模型名（缓存 6 小时）
  if (req.method === "GET" && path === "/api/served") {
    try {
      const refresh = /[?&]refresh=1/.test(url)
      const all = /[?&]all=1/.test(url)
      const mAcc = /[?&]account=([^&]*)/.exec(url)
      const account = mAcc ? decodeURIComponent(mAcc[1]) : ""
      sendJson(res, 200, servedPayload(refresh, all, account))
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
  // 每 6 小时后台自动探一次（服务起来了就一直在跑）；定时器 unref，不影响进程退出
  try {
    const t = setInterval(() => {
      servedProbing = probeServed({ slots: defaultSlots() })
        .catch(() => {})
        .finally(() => { servedProbing = null })
    }, SERVED_TTL_MS)
    if (typeof t.unref === "function") t.unref()
  } catch { /* 起不来就在页面刷新时惰性探测 */ }
  return srv
}
