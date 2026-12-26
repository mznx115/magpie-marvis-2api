#!/usr/bin/env node
// 独立 Marvis 网关 —— OpenAI 兼容 /v1 + 简单 Web 管理页（登录 / 账号 / 额度）
//
//   node server.mjs                     # http://127.0.0.1:8787
//   PORT=9000 HOST=0.0.0.0 node server.mjs
//
// 账号文件：同目录 accounts.json（magpie plugin-auth 格式，多账号 marvis1 / marvis2 / …）
// 复用插件的全部核心实现（协议 / 指纹 / 登录 / 续期 / 请求改写 / 额度），
// 这里只补 magpie 原本负责的部分：HTTP 服务、账号池、选号与换号、管理页。

import { createServer } from "node:http"
import { readFileSync, writeFileSync, renameSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number)
if (nodeMajor < 16 || (nodeMajor === 16 && nodeMinor < 20)) {
  console.error(`需要 Node.js ≥ 16.20（当前 ${process.version}）。`)
  process.exit(1)
}

// Node 16 没有全局 fetch / Response / Headers / TransformStream，补上；Node 18+ 是空操作。
// 打包后的 EXE 固定运行在 Node 22 上，且 CJS bundle 没有 import.meta.url，故跳过。
if (typeof __MARVIS_BUNDLE__ === "undefined") {
  createRequire(import.meta.url)("./src/web-globals.cjs")
}

// SEA 打包后 process.execPath 是可执行文件本身；源码运行用模块所在目录
const IS_SEA = Boolean(process.getBuiltinModule?.("node:sea")?.isSea?.())
const CODE_DIR = IS_SEA ? dirname(process.execPath) : dirname(fileURLToPath(import.meta.url))
// MARVIS_HOME 只改数据目录（账号 / 缓存）；web/admin.html 等代码资源始终跟脚本或 EXE 走
const DATA_DIR = process.env.MARVIS_HOME || CODE_DIR
// 设备指纹缓存与账号文件同目录（插件原先把缓存写在 magpie 配置目录）
process.env.MAGPIE_CONFIG = process.env.MAGPIE_CONFIG || DATA_DIR

const HOST = process.env.HOST || "127.0.0.1"
const PORT = Number(process.env.PORT || 8787)
const QIMEI_PAGE_PORT = Number(process.env.MARVIS_PAGE_PORT || 3439)
const MAX_BODY = 64 * 1024 * 1024
const LOGIN_TTL_MS = 30 * 60_000
const QUOTA_TTL_MS = 60_000

let ACCOUNTS_FILE = process.env.MARVIS_ACCOUNTS || join(DATA_DIR, "accounts.json")
// esbuild 构建 EXE 时用 define 内嵌 HTML；源码运行时读磁盘文件
const ADMIN_HTML =
  typeof __ADMIN_HTML__ === "string"
    ? __ADMIN_HTML__
    : readFileSync(join(CODE_DIR, "web", "admin.html"), "utf8")

// 插件延迟加载：1) 先设好 MAGPIE_CONFIG 给指纹缓存；2) 避免顶层 await（esbuild 打 CJS 需要）
let runtimeCache = null
function runtime() {
  if (!runtimeCache) {
    runtimeCache = (async () => {
      const { MarvisAuthPlugin } = await import("./index.mjs")
      const context = await import("./src/context.mjs")
      const { nextResetAt } = await import("./src/hooks/usage.mjs")
      const plugin = await MarvisAuthPlugin({}, {})
      return {
        plugin,
        providerModels: context.providerModels,
        REFRESH_LEAD_MS: context.REFRESH_LEAD_MS,
        nextResetAt,
        MAX_CONCURRENCY: Number(plugin.auth.maxConcurrency) || 2,
      }
    })()
  }
  return runtimeCache
}

// ── 账号文件（读写串行 + 原子替换）──────────────────────────────────

function readAccounts() {
  try {
    const raw = readFileSync(ACCOUNTS_FILE, "utf8")
    if (!raw.trim()) return {}
    const data = JSON.parse(raw)
    return data && typeof data === "object" && !Array.isArray(data) ? data : {}
  } catch (err) {
    if (err?.code === "ENOENT") return {}
    throw new Error(`读取账号文件失败（${ACCOUNTS_FILE}）：${err.message}`)
  }
}

let writeChain = Promise.resolve()
function mutateAccounts(mutator) {
  const task = writeChain.then(() => {
    const accounts = readAccounts()
    const result = mutator(accounts)
    const tmp = `${ACCOUNTS_FILE}.tmp`
    writeFileSync(tmp, JSON.stringify(accounts, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, ACCOUNTS_FILE)
    return result
  })
  writeChain = task.catch(() => {})
  return task
}

function validAccount(acct) {
  return Boolean(acct && typeof acct === "object" && acct.access && acct.metadata?.openid)
}

function nextAccountName(accounts) {
  let n = 1
  while (Object.prototype.hasOwnProperty.call(accounts, `marvis${n}`)) n++
  return `marvis${n}`
}

function toStoredAccount(auth, prev = {}) {
  const metadata = { ...(prev.metadata || {}), ...(auth.metadata || {}) }
  const accountId = auth.accountId || prev.accountId || ""
  const uid = auth.uid || prev.uid || ""
  return {
    ...prev,
    type: "oauth",
    refresh: String(auth.refresh ?? prev.refresh ?? auth.access ?? ""),
    access: String(auth.access ?? prev.access ?? ""),
    expires: Number(auth.expires ?? prev.expires ?? 0),
    ...(accountId ? { accountId } : {}),
    ...(uid ? { uid } : {}),
    metadata,
  }
}

function mergeRefresh(prev, patch) {
  return {
    ...prev,
    ...patch,
    metadata: { ...(prev.metadata || {}), ...(patch.metadata || {}) },
  }
}

/**
 * 选号顺序：额度占用比例低的在前；比例相同按最久未用（LRU）；未知额度的排最后。
 * 纯函数，测试直接调。
 */
function orderAccounts(accounts, { quotaOf = () => null, skip = new Set(), lastUsed = new Map() } = {}) {
  return Object.entries(accounts)
    .filter(([name, acct]) => validAccount(acct) && acct.disabled !== true && !skip.has(name))
    .map(([name, acct]) => {
      const w = quotaOf(name)
      const amount = Number(w?.amount)
      const limit = Number(w?.limit)
      const share = Number.isFinite(amount) && Number.isFinite(limit) && limit > 0 ? amount / limit : null
      return { name, acct, share, usedAt: lastUsed.get(name) ?? 0 }
    })
    .filter((x) => x.share === null || x.share < 1)
    .sort((a, b) => {
      const sa = a.share ?? Number.POSITIVE_INFINITY
      const sb = b.share ?? Number.POSITIVE_INFINITY
      if (sa !== sb) return sa - sb
      if (a.usedAt !== b.usedAt) return a.usedAt - b.usedAt
      return a.name.localeCompare(b.name)
    })
}

// ── 运行时状态（不落盘）─────────────────────────────────────────────

const quotaCache = new Map() // name → { at, usage } | { at, error }
const quotaInflight = new Map()
const refreshInflight = new Map()
const accountErrors = new Map()
const expiredAccounts = new Set()
const exhaustedUntil = new Map()
const lastUsed = new Map()
const slots = new Map()
const pendingLogins = new Map()

function quotaSummary(entry) {
  if (!entry) return null
  if (entry.error) return { error: entry.error, at: entry.at }
  const w = entry.usage?.windows?.[0]
  return {
    at: entry.at,
    plan: entry.usage?.plan ?? "",
    used: w?.used ?? null,
    amount: w?.amount ?? null,
    limit: w?.limit ?? null,
    display: w?.display ?? "",
    resetsAt: w?.resetsAt ?? null,
  }
}

function exhaustedNow(name) {
  const until = exhaustedUntil.get(name)
  if (until && until > Date.now()) return true
  const w = quotaCache.get(name)?.usage?.windows?.[0]
  const amount = Number(w?.amount)
  const limit = Number(w?.limit)
  return Number.isFinite(amount) && Number.isFinite(limit) && limit > 0 && amount >= limit
}

async function ensureFresh(name, acct, { force = false } = {}) {
  if (!acct || !acct.refresh) return acct
  const { REFRESH_LEAD_MS, plugin } = await runtime()
  const expires = Number(acct.expires ?? 0)
  const due = force || (expires > 0 && expires - Date.now() <= REFRESH_LEAD_MS)
  if (!due) return acct
  const running = refreshInflight.get(name)
  if (running) return running
  const task = (async () => {
    const patch = await plugin.auth.refresh(acct)
    const merged = await mutateAccounts((accounts) => {
      const cur = accounts[name]
      if (!cur) return null
      const next = mergeRefresh(cur, patch)
      accounts[name] = next
      return next
    })
    accountErrors.delete(name)
    expiredAccounts.delete(name)
    return merged || mergeRefresh(acct, patch)
  })()
  refreshInflight.set(name, task)
  try {
    return await task
  } catch (err) {
    const message = String(err?.message ?? err)
    accountErrors.set(name, message)
    if (err?.signIn === "expired") expiredAccounts.add(name)
    throw err
  } finally {
    refreshInflight.delete(name)
  }
}

async function ensureQuota(name, acct, { force = false } = {}) {
  const hit = quotaCache.get(name)
  if (!force && hit && Date.now() - hit.at < QUOTA_TTL_MS) return hit
  if (quotaInflight.has(name)) return quotaInflight.get(name)
  const task = (async () => {
    const { plugin } = await runtime()
    let auth = acct
    try {
      auth = await ensureFresh(name, acct)
    } catch {
      /* 续期失败让下面的额度读取去报具体错误 */
    }
    let entry
    try {
      const usage = await plugin.auth.usage(async () => auth)
      entry = usage?.error
        ? { at: Date.now(), error: String(usage.error) }
        : { at: Date.now(), usage }
    } catch (err) {
      entry = { at: Date.now(), error: String(err?.message ?? err) }
    }
    quotaCache.set(name, entry)
    return entry
  })().finally(() => quotaInflight.delete(name))
  quotaInflight.set(name, task)
  return task
}

// ── 每账号并发槽（上游 uskey 配额：每号同时最多 2 个请求）──────────────

function slotOf(name) {
  let slot = slots.get(name)
  if (!slot) {
    slot = { active: 0, queue: [] }
    slots.set(name, slot)
  }
  return slot
}

async function withSlot(name, fn) {
  const { MAX_CONCURRENCY } = await runtime()
  const slot = slotOf(name)
  if (slot.active < MAX_CONCURRENCY) slot.active++
  else await new Promise((resolve) => slot.queue.push(resolve))
  try {
    return await fn()
  } finally {
    const next = slot.queue.shift()
    if (next) next()
    else slot.active--
  }
}

// ── HTTP 工具 ───────────────────────────────────────────────────────

function jsonResponse(res, status, obj) {
  if (res.headersSent) return res.end()
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })
}

async function readJsonBody(req) {
  const buf = await readBody(req, 1024 * 1024)
  if (!buf.length) return {}
  try {
    return JSON.parse(buf.toString("utf8"))
  } catch {
    throw Object.assign(new Error("请求体不是合法 JSON"), { status: 400 })
  }
}

// ── OpenAI 兼容接口 ─────────────────────────────────────────────────

async function modelList() {
  const { providerModels } = await runtime()
  return Object.values(providerModels()).map((m) => ({
    id: m.id,
    object: "model",
    created: 0,
    owned_by: "marvis",
  }))
}

async function failureOf(response) {
  let text = ""
  try {
    text = await response.text()
  } catch {
    /* 读不出错误正文就按状态码判 */
  }
  let code = ""
  try {
    code = String(JSON.parse(text)?.error?.code ?? "")
  } catch {
    /* 不是 JSON */
  }
  return {
    status: response.status,
    text,
    code,
    contentType: response.headers.get("content-type") || "application/json; charset=utf-8",
  }
}

function writeFailure(res, failure) {
  if (res.headersSent) return res.end()
  if (failure.text) {
    res.writeHead(failure.status || 502, { "content-type": failure.contentType })
    return res.end(failure.text)
  }
  return jsonResponse(res, failure.status || 502, {
    error: { message: failure.error || "上游请求失败", type: "upstream_error", code: failure.code || "" },
  })
}

async function pipeUpstream(res, response) {
  const contentType = response.headers.get("content-type") || "application/json; charset=utf-8"
  const headers = { "content-type": contentType }
  if (/event-stream/i.test(contentType)) {
    headers["cache-control"] = "no-cache"
    headers["x-accel-buffering"] = "no"
  }
  res.writeHead(response.status, headers)
  if (!response.body) return res.end()
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.destroyed) break
      if (!res.write(value)) {
        await new Promise((resolve) => {
          res.once("drain", resolve)
          res.once("close", resolve)
        })
      }
    }
  } catch {
    /* 客户端断开或上游中断：结束连接即可 */
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
    if (!res.writableEnded) res.end()
  }
}

function isQuotaExhausted(f) {
  return f.code === "quota_exhausted" || f.status === 402
}

function isRetryable(f) {
  if (f.status >= 500) return true
  return f.code === "risk_blocked" || f.code === "context_overflow"
}

async function handleChat(req, res) {
  const { plugin, nextResetAt } = await runtime()
  let buf
  try {
    buf = await readBody(req)
  } catch (err) {
    return jsonResponse(res, err.status || 400, {
      error: { message: err.message, type: "invalid_request_error", code: "" },
    })
  }
  if (!buf.length) {
    return jsonResponse(res, 400, {
      error: { message: "请求体为空", type: "invalid_request_error", code: "" },
    })
  }
  const bodyText = buf.toString("utf8")

  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })

  // 先刷一遍额度（60 秒缓存，不会每个请求都打钱包），再按额度选号
  const accounts = readAccounts()
  await Promise.allSettled(
    Object.entries(accounts).map(async ([name, acct]) => {
      if (validAccount(acct)) await ensureQuota(name, acct)
    }),
  )

  const skip = new Set([...expiredAccounts])
  for (const name of Object.keys(accounts)) if (exhaustedNow(name)) skip.add(name)
  const candidates = orderAccounts(readAccounts(), {
    quotaOf: (name) => quotaCache.get(name)?.usage?.windows?.[0] ?? null,
    skip,
    lastUsed,
  })
  if (!candidates.length) {
    return jsonResponse(res, 503, {
      error: {
        message: "没有可用账号：请先在管理页登录（GET /）或等待额度重置",
        type: "gateway_error",
        code: "no_accounts",
      },
    })
  }

  let lastFailure = null
  for (const { name } of candidates) {
    if (controller.signal.aborted) return
    let acct = readAccounts()[name]
    if (!acct || validAccount(acct) === false) continue
    if (expiredAccounts.has(name) || exhaustedNow(name)) continue
    try {
      acct = await ensureFresh(name, acct)
    } catch (err) {
      lastFailure = { status: 401, error: `账号 ${name} 续期失败：${err?.message ?? err}`, code: "auth_refresh_failed" }
      continue
    }
    lastUsed.set(name, Date.now())
    let retriedAuth = false

    for (;;) {
      if (controller.signal.aborted) return
      let outcome
      try {
        outcome = await withSlot(name, async () => {
          const loader = await plugin.auth.loader(async () => acct)
          const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: bodyText,
            signal: controller.signal,
          })
          if (response.ok) {
            await pipeUpstream(res, response)
            return { done: true }
          }
          return { failure: await failureOf(response) }
        })
      } catch (err) {
        if (controller.signal.aborted) return
        outcome = {
          failure: { status: 502, error: String(err?.message ?? err), code: "gateway_error" },
        }
      }

      if (outcome.done) {
        accountErrors.delete(name)
        return
      }
      const f = outcome.failure

      // 401：强制续期一次，重试同一个账号
      if (f.status === 401 && !retriedAuth && acct.refresh) {
        retriedAuth = true
        try {
          acct = await ensureFresh(name, acct, { force: true })
          continue
        } catch {
          lastFailure = f
          break
        }
      }
      if (f.status === 401) {
        expiredAccounts.add(name)
        accountErrors.set(name, "登录态过期，请重新登录")
        lastFailure = f
        break
      }
      if (isQuotaExhausted(f)) {
        exhaustedUntil.set(name, Date.parse(nextResetAt()))
        quotaCache.delete(name)
        lastFailure = f
        break
      }
      if (isRetryable(f)) {
        lastFailure = f
        break
      }
      // 模型级 / 请求级错误（400、403 内容过滤、404、invalid_image）：不换号，直接回给客户端
      return writeFailure(res, f)
    }
  }

  if (lastFailure) {
    if (lastFailure.error) {
      return jsonResponse(res, lastFailure.status || 502, {
        error: { message: lastFailure.error, type: "gateway_error", code: lastFailure.code || "" },
      })
    }
    return writeFailure(res, lastFailure)
  }
  return jsonResponse(res, 503, {
    error: { message: "没有可用账号：请先在管理页登录（GET /）", type: "gateway_error", code: "no_accounts" },
  })
}

// ── 管理 API ───────────────────────────────────────────────────────

async function handleAccounts(res, url) {
  const force = url.searchParams.get("refresh") === "1"
  const accounts = readAccounts()
  await Promise.allSettled(
    Object.entries(accounts).map(async ([name, acct]) => {
      if (!validAccount(acct) || acct.disabled === true) return
      await ensureQuota(name, acct, { force })
    }),
  )
  const latest = readAccounts()
  const list = Object.entries(latest).map(([name, acct]) => ({
    name,
    accountId: acct?.accountId ?? "",
    uid: acct?.uid ?? "",
    nickname: acct?.metadata?.nickname ?? "",
    loginType: acct?.metadata?.loginType ?? "",
    expires: Number(acct?.expires ?? 0),
    ready: validAccount(acct),
    expired: expiredAccounts.has(name),
    exhausted: exhaustedNow(name),
    error: accountErrors.get(name) ?? "",
    quota: quotaSummary(quotaCache.get(name)),
  }))
  return jsonResponse(res, 200, { file: ACCOUNTS_FILE, accounts: list })
}

function sweepPendingLogins() {
  const cutoff = Date.now() - LOGIN_TTL_MS
  for (const [id, pending] of pendingLogins) if (pending.at < cutoff) pendingLogins.delete(id)
}

async function loginMethods() {
  const { plugin } = await runtime()
  return plugin.auth.methods.map((m, id) => ({
    id,
    label: m.label,
    kind: m.label.includes("粘贴") ? "paste" : m.label.includes("导入") ? "import" : "browser",
  }))
}

async function handleLoginStart(req, res) {
  const { plugin } = await runtime()
  const body = await readJsonBody(req)
  const method = plugin.auth.methods[Number(body.method)]
  if (!method) {
    return jsonResponse(res, 400, { error: "登录方式不存在" })
  }
  sweepPendingLogins()
  let started
  try {
    started = await method.authorize()
  } catch (err) {
    return jsonResponse(res, 500, { error: `启动登录失败：${err?.message ?? err}` })
  }
  const id = randomUUID()
  pendingLogins.set(id, {
    method: Number(body.method),
    started,
    name: typeof body.name === "string" ? body.name.trim() : "",
    at: Date.now(),
  })
  return jsonResponse(res, 200, {
    id,
    url: started.url || "",
    mode: started.method === "code" ? "paste" : "auto",
    instructions: started.instructions || "",
  })
}

async function handleLoginComplete(req, res) {
  const body = await readJsonBody(req)
  sweepPendingLogins()
  const pendingId = String(body.id ?? "")
  const pending = pendingLogins.get(pendingId)
  if (!pending) {
    return jsonResponse(res, 404, { error: "登录会话不存在或已过期，请重新开始登录" })
  }
  let auth
  try {
    const started = pending.started
    auth = started.method === "code"
      ? await started.callback(String(body.paste ?? ""))
      : await started.callback()
  } catch (err) {
    return jsonResponse(res, 400, { error: String(err?.message ?? err) })
  }
  if (!auth?.access || !auth?.metadata?.openid) {
    return jsonResponse(res, 400, { error: "登录返回结果缺少 access / openid，未保存" })
  }
  pendingLogins.delete(pendingId)

  const openid = auth.metadata.openid
  const savedName = await mutateAccounts((accounts) => {
    const sameOpenid = Object.keys(accounts).find(
      (key) => accounts[key]?.metadata?.openid === openid,
    )
    const name = pending.name || sameOpenid || nextAccountName(accounts)
    accounts[name] = toStoredAccount(auth, accounts[name] ?? {})
    return name
  })
  quotaCache.delete(savedName)
  accountErrors.delete(savedName)
  expiredAccounts.delete(savedName)
  exhaustedUntil.delete(savedName)

  return jsonResponse(res, 200, {
    ok: true,
    name: savedName,
    accountId: auth.accountId ?? "",
    uid: auth.uid ?? "",
  })
}

async function handleDeleteAccount(res, name) {
  if (!name || name.includes("/") || name.includes("\\")) {
    return jsonResponse(res, 400, { error: "账号名不合法" })
  }
  const existed = await mutateAccounts((accounts) => {
    if (!Object.prototype.hasOwnProperty.call(accounts, name)) return false
    delete accounts[name]
    return true
  })
  quotaCache.delete(name)
  quotaInflight.delete(name)
  accountErrors.delete(name)
  expiredAccounts.delete(name)
  exhaustedUntil.delete(name)
  refreshInflight.delete(name)
  lastUsed.delete(name)
  return jsonResponse(res, existed ? 200 : 404, existed ? { ok: true } : { error: "账号不存在" })
}

// ── 启动 ───────────────────────────────────────────────────────────

export async function startServer({
  port = PORT,
  host = HOST,
  accountsFile = ACCOUNTS_FILE,
  quiet = true,
} = {}) {
  ACCOUNTS_FILE = accountsFile
  // 让同进程里的 QIMEI 页面服务读同一份账号（否则 EXE 里它会去找 magpie 的 plugin-auth.json）
  process.env.MARVIS_STANDALONE_ACCOUNTS = ACCOUNTS_FILE
  const { REFRESH_LEAD_MS } = await runtime()
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost")
      const path = url.pathname
      if (req.method === "GET" && (path === "/" || path === "/admin" || path === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        return res.end(ADMIN_HTML)
      }
      if (req.method === "GET" && path === "/v1/models") {
        return jsonResponse(res, 200, { object: "list", data: await modelList() })
      }
      if (req.method === "POST" && path === "/v1/chat/completions") {
        return await handleChat(req, res)
      }
      if (req.method === "GET" && path === "/api/accounts") {
        return await handleAccounts(res, url)
      }
      if (req.method === "GET" && path === "/api/login/methods") {
        return jsonResponse(res, 200, { methods: await loginMethods() })
      }
      if (req.method === "POST" && path === "/api/login/start") {
        return await handleLoginStart(req, res)
      }
      if (req.method === "POST" && path === "/api/login/complete") {
        return await handleLoginComplete(req, res)
      }
      if (req.method === "DELETE" && path.startsWith("/api/accounts/")) {
        return await handleDeleteAccount(res, decodeURIComponent(path.slice("/api/accounts/".length)))
      }
      return jsonResponse(res, 404, {
        error: { message: "未找到接口", type: "gateway_error", code: "not_found" },
      })
    } catch (err) {
      const status = Number(err?.status) >= 400 && Number(err?.status) < 500 ? Number(err.status) : 500
      if (!res.headersSent) {
        jsonResponse(res, status, {
          error: { message: String(err?.message ?? err), type: "gateway_error", code: "internal_error" },
        })
      } else {
        res.end()
      }
    }
  })

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => resolvePromise())
  })

  // Node 16 没有 closeAllConnections：自己记 socket，关闭时一起断掉（否则 keep-alive 要等 5 秒）
  const sockets = new Set()
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  // 后台到期续期（微信 token 只有 2 小时）
  const timer = setInterval(() => {
    try {
      const accounts = readAccounts()
      for (const [name, acct] of Object.entries(accounts)) {
        if (!validAccount(acct) || !acct.refresh || acct.disabled === true) continue
        const expires = Number(acct.expires ?? 0)
        if (expires > 0 && expires - Date.now() <= REFRESH_LEAD_MS) {
          ensureFresh(name, acct).catch(() => {})
        }
      }
    } catch (err) {
      // 账号文件暂时读坏 / 被占用不能让整个网关进程退出；下一轮再试
      console.error(`[marvis] 后台续期检查失败：${err?.message ?? err}`)
    }
  }, 60_000)
  timer.unref?.()

  const address = server.address()
  const boundPort = typeof address === "object" && address ? address.port : port
  if (!quiet) {
    console.log(`Marvis 网关已启动：http://${host}:${boundPort}`)
    console.log(`管理页：http://${host}:${boundPort}/`)
    console.log(`QIMEI 页面：http://127.0.0.1:${QIMEI_PAGE_PORT}/`)
    console.log(`OpenAI Base URL：http://${host}:${boundPort}/v1`)
    console.log(`账号文件：${ACCOUNTS_FILE}`)
  }

  return {
    server,
    port: boundPort,
    close: () =>
      new Promise((resolvePromise) => {
        clearInterval(timer)
        server.close(() => resolvePromise())
        for (const socket of sockets) socket.destroy()
        server.closeAllConnections?.()
      }),
  }
}

export const _internal = {
  nextAccountName,
  toStoredAccount,
  mergeRefresh,
  orderAccounts,
  quotaSummary,
  loginMethods,
}

function isMainModule() {
  if (IS_SEA) return true
  try {
    return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMainModule()) {
  startServer({ quiet: false }).catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
