// 设备指纹 —— uskey / qimei36 的来源
//
// 这两个值都是 Marvis 客户端在本地生成的设备标识，随每个请求放进
// `Ual-Access-MarvisExt` 头里。本模块负责给出符合上游格式的值。
//
// 一律用**算法生成的虚拟设备**：按账号（openid）派生一台固定设备，
// 向上游申请它的 qimei36，再按同一台设备现签 uskey。
// 不使用任何真机设备信息（不读客户端 / SDK / 系统标识）。
//
// ⚠ qimei36 与 uskey 必须同源（同一台设备），否则上游判 403。
//   同一 qimei36 挂多个号会被看成"一台设备批量操作"，所以按账号一台。

import { randomBytes } from "node:crypto"
import { fetchPair } from "./uskey-service.mjs"
import { mintUskey } from "./local-uskey.mjs"
import { generateQimei } from "./qimei-client.mjs"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** uskey 的字节长度 */
export const USKEY_BYTES = 376

/**
 * 一个 uskey（兜底用）。
 *
 * 真正的出票（按虚拟设备现签）在 pairOf() 里；只有 pairOf 完全拿不到票时才用这里。
 *
 * @param {string} [businessId] 业务 id，模型网关固定 `marvis_client`
 * @returns {string}
 */
export function uskeyOf(businessId = "marvis_client", busInfo = "", guid = "") {
  return localUskey()
}

/**
 * 本地生成 uskey：与上游格式一致的 base64 串。
 * @returns {string}
 */
export function localUskey() {
  return randomBytes(USKEY_BYTES).toString("base64")
}

/**
 * `localUskey()` 的别名，保留旧名字方便迁移。
 * @returns {string}
 */
export function syntheticUskey() {
  return localUskey()
}

/**
 * 设备 qimei36 —— 只在 pairOf() 拿不到时被调用：返回空串（不发该字段）。
 * 设备值一律来自 pairOf() 的算法生成路径。
 * @returns {string}
 */
export function qimei36() {
  return ""
}


/**
 * 一次取回「uskey + 同源 qimei36」—— **每次调用都现申请一枚新 qimei36**。
 *
 * 2026-12-23 起上游要求「qimei 刚申请就要用上」：同一枚 qimei 复用 1~2 次后
 * 就会 4100404（实测：每请求新 qimei 连打 5 次全 200；同一枚打第 2~3 次就被拦）。
 * 所以不再按账号缓存设备 —— 每次请求：随机 MAC → 新 qimei36 → 按本次 bus_info 现签 uskey。
 *
 * @param {string} busInfo 含 originOpenID 的 bus_info
 * @param {string} guid    设备 guid
 * @returns {{ uskey: string, qimei36: string }}
 */
export async function pairOf(busInfo, guid = "", opts = {}) {
  if (!busInfo) return { uskey: "", qimei36: "" }

  // ⓿ 固定设备（MARVIS_QIMEI36）：用一枚指定的 qimei36（比如从官方客户端提取的），
  //    每次请求仍按本次 bus_info 现签 uskey。
  //    opts.fresh === true（插件开关 qimei_fresh）时跳过固定设备，走下面的每请求新 qimei。
  const fixed = opts.fresh === true ? "" : fixedQimei36()
  if (fixed) {
    try {
      const uskey = mintUskey(fixed, busInfo)
      if (uskey) return { uskey, qimei36: fixed }
    } catch { /* 签不出来就退回 fresh */ }
  }

  // ① 出票桥：fresh:true 让它现生成一台新设备（不落盘、不复用）
  const p = await fetchPair(busInfo, guid, { fresh: true })
  if (p.uskey) return p

  // ② 出票桥不可用（没部署 / 没启动 / 超时）→ 本地生成：随机 MAC → 新 qimei → 现签。
  //    ⚠ 测试环境必须关掉：单元测试会把全局 fetch 换成 mock 来数调用次数。
  if (localQimeiEnabled()) {
    const cfg = qimeiConfig()
    if (cfg) {
      try {
        const { qimei36 } = await generateQimei(randomMac(), cfg)
        const uskey = mintUskey(qimei36, busInfo)
        if (uskey) return { uskey, qimei36 }
      } catch (err) {
        // 只报一次：静默吞掉会让「算法不可用」这种问题完全看不出来
        if (!localQimeiFailLogged) {
          localQimeiFailLogged = true
          try {
            console.error("[qimei] 本地生成失败（后续不再重复）: " +
              (err && err.message ? err.message : String(err)))
          } catch { /* 没有 console 就放弃 */ }
        }
      }
    }
  }
  return { uskey: "", qimei36: "" }
}

/**
 * 固定设备 qimei36：环境变量 `MARVIS_QIMEI36`（36 位 hex）。
 * 设了之后每个请求都用它（uskey 仍每次现签）；没设/格式不对 → 空串（走 fresh 生成）。
 * @returns {string}
 */
export function fixedQimei36() {
  const q = String(process.env.MARVIS_QIMEI36 || "").trim().toLowerCase()
  return /^[0-9a-f]{36}$/.test(q) ? q : ""
}

/** qimei36 按 openid 缓存 —— 同一个账号的设备指纹不会变 */
const qimeiCache = new Map()

/**
 * 磁盘缓存文件。放在 magpie 配置目录下，和它的其它状态放一起。
 * 重启后能直接读回来，省掉「第一次请求现申请 qimei36」的 500~700ms。
 */
function configDir() {
  return process.env.MAGPIE_CONFIG
    || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "magpie") : "")
    || join(process.env.HOME || "/root", ".config", "magpie")
}

function qimeiCacheFile() {
  return join(configDir(), "marvis-qimei-cache.json")
}

/** 启动时读回缓存；文件不存在或坏了就当空，不影响请求 */
function loadQimeiCache() {
  try {
    const data = JSON.parse(readFileSync(qimeiCacheFile(), "utf8"))
    for (const [openid, rec] of Object.entries(data)) {
      const q = rec && typeof rec === "object" ? rec.qimei36 : rec
      if (typeof q === "string" && /^[0-9a-f]{36}$/i.test(q)) qimeiCache.set(openid, q)
    }
  } catch {
    /* 没有缓存文件是正常情况 */
  }
}

/** 写回磁盘；失败静默（只读挂载 / 没权限时不该让请求挂掉） */
function saveQimeiCache() {
  try {
    const data = {}
    for (const [openid, q] of qimeiCache) {
      data[openid] = { qimei36: q, at: new Date().toISOString() }
    }
    const file = qimeiCacheFile()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    /* 写不进去就算了 */
  }
}

loadQimeiCache()

let localQimeiFailLogged = false

/**
 * 本地 qimei 生成是否启用。
 *
 * `MARVIS_LOCAL_QIMEI=0` 显式关闭；在 `node --test` 里默认关闭，
 * 免得本地生成走 mock 掉的 fetch，把测试里「出网几次」的计数打乱。
 */
function localQimeiEnabled() {
  if (process.env.MARVIS_LOCAL_QIMEI === "0") return false
  if (process.env.NODE_TEST_CONTEXT) return false
  return true
}

/** 本地的 qimei 申请配置（与插件一起分发，不含任何凭据） */
let _qimeiConfig
function qimeiConfig() {
  if (_qimeiConfig !== undefined) return _qimeiConfig
  try {
    _qimeiConfig = JSON.parse(readFileSync(new URL("./qimei-default.json", import.meta.url), "utf8"))
  } catch {
    _qimeiConfig = null
  }
  return _qimeiConfig
}

/**
 * 按 openid 派生一个固定的本地管理 MAC（确定性）。
 *
 * 只用于出票桥不可用时：同一个 openid 永远得到同一台虚拟设备，
 * 不会因为重启换指纹。首字节强制成 02（本地管理 + 单播）。
 */
function macForOpenid(openid) {
  const digest = createHash("sha256").update("marvis-local-mac:" + openid).digest()
  const mac = Buffer.from(digest.subarray(0, 6))
  mac[0] = (mac[0] & 0xfe) | 0x02
  return mac.toString("hex")
}

/** 从 bus_info 里取 originOpenID（出票桥也是按这个分配设备的） */
function openidOfBusInfo(busInfo) {
  const m = /(?:^|&)originOpenID=([^&\\s]+)/.exec(String(busInfo || ""))
  return m ? m[1] : ""
}

// ——— 手动换设备（账号卡片上的「更换 QIMEI36」按钮）———
//
// 0.4.2 起**不再自动换设备**：4100404 只记本地冷却（见下），换不换设备由用户在
// magpie 面板该账号的卡片上点「更换 QIMEI36」决定（auth.action → rotateQimeiNow）。
// 2026-12-23 19:41 的教训：三账号在冷却中被打时自动换设备，每个账号同一秒换了 4 台、
// 还是被拦 —— 自动换设备救不了被盯上的出口 IP，只该由人看着决定。
//
// 想手工触发（不经过面板）：node --input-type=module -e 'import {rotateQimeiNow} from "./src/marvis/fingerprint.mjs"; console.log(await rotateQimeiNow("<openid>"))'

function minutesEnv(name, def) {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v * 60_000 : def * 60_000
}

/** 生成一个随机单播 MAC（hex，无分隔符）—— 换设备用 */
function randomMac() {
  const b = randomBytes(6)
  b[0] = 0x02 | (b[0] & 0xfc)
  if (!b.some((x) => x)) b[5] = 1
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("")
}

/**
 * 同一个 openid 的换设备同一时刻只跑一个（单飞）：用户连点、并发调用都共用同一个 Promise。
 * （0.4.1 修的并发竞态：4 个并发调用同时通过检查 → 各生成一台 → 后写覆盖前写）
 */
const rotateInFlight = new Map()

/**
 * 立刻给这个账号换一台虚拟设备（新 MAC → 新 qimei36），并清掉它的本地风控冷却。
 * 新 qimei 写进 qimei 缓存；下一次请求 pairOf 的 ① 就会用它。
 *
 * @param {string} openid
 * @param {{generate?: (mac: string) => Promise<{qimei36: string}>}} [deps] 测试注入用
 * @returns {Promise<{rotated: boolean, qimei36?: string, error?: string}>}
 */
export async function rotateQimeiNow(openid, deps = {}) {
  if (!openid) return { rotated: false, error: "缺少 openid" }
  if (process.env.NODE_TEST_CONTEXT && !process.env.MARVIS_ROTATE_TEST) {
    return { rotated: false, error: "测试环境未放行（MARVIS_ROTATE_TEST=1）" }
  }
  const inflight = rotateInFlight.get(openid)
  if (inflight) return inflight
  const p = (async () => {
    try {
      const cfg = qimeiConfig()
      if (!cfg) return { rotated: false, error: "缺少内置 qimei 配置（qimei-default.json）" }
      const mac = randomMac()
      const gen = deps.generate ?? ((m) => generateQimei(m, cfg))
      const { qimei36: q } = await gen(mac)
      if (typeof q !== "string" || !/^[0-9a-f]{36}$/i.test(q)) {
        return { rotated: false, error: "生成的 qimei36 不合格" }
      }
      qimeiCache.set(openid, q)
      saveQimeiCache()
      try { clearRiskCooldown(openid) } catch { /* 清冷却失败不影响换设备 */ }
      try {
        console.error("[marvis] 手动换设备：给账号 " + openid.slice(0, 8) + " 换了一台虚拟设备（qimei " + q.slice(0, 12) + "…）")
      } catch { /* 没有 console 就算了 */ }
      return { rotated: true, qimei36: q }
    } catch (e) {
      return { rotated: false, error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 160) }
    } finally {
      if (rotateInFlight.get(openid) === p) rotateInFlight.delete(openid)
    }
  })()
  rotateInFlight.set(openid, p)
  return p
}

// ── 设备级本地冷却（4100404 之后本地挡一段时间，不再打上游）──────────────
//
// 照社区 pigman18 的梯子：第一次 4100404 冷却 10 分钟；上一轮冷却结束之后再次 4100404 →
// 翻倍（20 / 40 / 80），封顶 120 分钟；一轮冷却内重复（本来就发不出门）不升级。
// 一次成功应答（2xx）→ 清掉整条记录（回到 10 分钟）；换设备成功（新设备）也清掉。
//
// 为什么要本地挡：上游按设备/出口 IP 风控，越打越狠；冷却期内宁可让宿主换号/等待。
// 可调：MARVIS_COOLDOWN_FIRST_MIN（默认 10）、MARVIS_COOLDOWN_MAX_MIN（默认 120）、
//       MARVIS_COOLDOWN_DISABLE=1 关掉本地冷却（测试用）

const COOLDOWN_FILE = "marvis-risk-cooldown.json"
let _cooldownState = null

function cooldownState() {
  if (_cooldownState) return _cooldownState
  _cooldownState = {}
  try {
    const data = JSON.parse(readFileSync(join(configDir(), COOLDOWN_FILE), "utf8"))
    if (data && typeof data === "object") _cooldownState = data
  } catch {
    /* 没有就是空 */
  }
  return _cooldownState
}

function saveCooldownState() {
  try {
    const file = join(configDir(), COOLDOWN_FILE)
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(_cooldownState ?? {}, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    /* 写不进去也没关系 */
  }
}

/**
 * 冷却梯子：第 step 次（0 起）的毫秒数 —— 10 / 20 / 40 / 80 / 120（封顶）分钟。
 * 纯函数，供单测。
 */
export function cooldownMsForStep(step, opts = {}) {
  const firstMs = opts.firstMs ?? minutesEnv("MARVIS_COOLDOWN_FIRST_MIN", 10)
  const maxMs = opts.maxMs ?? minutesEnv("MARVIS_COOLDOWN_MAX_MIN", 120)
  const n = Math.max(0, Math.min(10, Number(step) || 0))
  return Math.min(firstMs * 2 ** n, maxMs)
}

/** 这个账号现在还在冷却里吗？返回剩余毫秒（0 = 没在冷却） */
export function riskCooldownLeft(openid, now = Date.now()) {
  if (!openid) return 0
  if (process.env.MARVIS_COOLDOWN_DISABLE === "1") return 0
  if (process.env.NODE_TEST_CONTEXT && !process.env.MARVIS_COOLDOWN_TEST) return 0
  const st = _cooldownState || cooldownState()
  const rec = st[openid]
  if (!rec || typeof rec.until !== "number") return 0
  return Math.max(0, rec.until - now)
}

/**
 * 记一次 4100404：开始或升级冷却。返回 { ms, until, step }。
 * 还在本轮冷却里（now < until）→ 不升级，只返回剩余（正常流程里到不了这儿，请求先被挡了）。
 */
export function noteRiskCooldown(openid, now = Date.now()) {
  if (!openid) return { ms: 0, until: 0, step: 0 }
  if (process.env.MARVIS_COOLDOWN_DISABLE === "1") return { ms: 0, until: 0, step: 0 }
  if (process.env.NODE_TEST_CONTEXT && !process.env.MARVIS_COOLDOWN_TEST) return { ms: 0, until: 0, step: 0 }
  const st = cooldownState()
  const prev = st[openid]
  let step = 0
  if (prev && typeof prev.until === "number") {
    if (now < prev.until) {
      return { ms: prev.until - now, until: prev.until, step: Number(prev.step) || 0 }
    }
    step = (Number(prev.step) || 0) + 1
  }
  const ms = cooldownMsForStep(step)
  const until = now + ms
  st[openid] = { until, step, at: now }
  saveCooldownState()
  return { ms, until, step }
}

/** 成功应答（或换了新设备）后清掉这个账号的冷却 */
export function clearRiskCooldown(openid) {
  if (!openid) return
  const st = cooldownState()
  if (!(openid in st)) return
  delete st[openid]
  saveCooldownState()
}
