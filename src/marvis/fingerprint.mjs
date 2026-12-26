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
import { fileURLToPath, pathToFileURL } from "node:url"
import { homedir } from "node:os"

// SEA / esbuild CJS 打包后没有 import.meta.url：回退到可执行文件所在目录
const MODULE_URL = (() => {
  try {
    const url = import.meta.url
    if (typeof url === "string") return url
  } catch {
    /* esbuild 打成 CJS 时没有 import.meta.url */
  }
  return pathToFileURL(process.execPath).href
})()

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
 * 本地现申请一枚新 qimei36 + 按本次 bus_info 现签 uskey（不依赖任何外部出票桥）。
 *
 * 流程：随机 MAC → generateQimei（向 qimei 服务申请）→ mintUskey（504 票）。
 * 2026-12-23 起上游要求「qimei 刚申请就要用上」：同一枚 qimei 复用 1~2 次后 4100404，
 * 所以每个请求都现申请一枚新的。
 * ⚠ 测试环境（NODE_TEST_CONTEXT）关掉：单元测试会把全局 fetch 换成 mock 来数调用次数。
 * @param {string} busInfo
 * @returns {Promise<{uskey: string, qimei36: string}>}
 */
export async function freshDevicePair(busInfo) {
  if (!busInfo || !localQimeiEnabled()) return { uskey: "", qimei36: "" }
  const cfg = qimeiConfig()
  if (!cfg) return { uskey: "", qimei36: "" }
  try {
    const { qimei36 } = await generateQimei(randomMac(), cfg)
    const uskey = mintUskey(qimei36, busInfo)
    if (uskey) return { uskey, qimei36 }
  } catch (err) {
    if (!localQimeiFailLogged) {
      localQimeiFailLogged = true
      try {
        console.error("[qimei] 本地生成失败（后续不再重复）: " +
          (err && err.message ? err.message : String(err)))
      } catch { /* 没有 console 就放弃 */ }
    }
  }
  return { uskey: "", qimei36: "" }
}

/**
 * 一次取回「uskey + 同源 qimei36」。
 *
 * 顺序：固定设备（面板页填了：账号单独 / 全局默认）→ 本地现申请一枚新 qimei →
 * （兜底）显式配了 MARVIS_USKEY_URL 的出票桥。
 * `opts.fresh === true`（插件开关 qimei_fresh）= 强制每请求新 qimei，忽略固定设备。
 *
 * @param {string} busInfo 含 originOpenID 的 bus_info
 * @param {string} guid    设备 guid
 * @param {{ fresh?: boolean }} [opts]
 * @returns {{ uskey: string, qimei36: string }}
 */
export async function pairOf(busInfo, guid = "", opts = {}) {
  if (!busInfo) return { uskey: "", qimei36: "" }

  // ⓿ 固定设备（面板「Marvis」页填的：账号单独 / 全局默认）
  const fixed = opts.fresh === true ? "" : fixedQimei36(openidOfBusInfo(busInfo))
  if (fixed) {
    try {
      const uskey = mintUskey(fixed, busInfo)
      if (uskey) return { uskey, qimei36: fixed }
    } catch { /* 签不出来就退回 fresh */ }
  }

  // ① 本地现申请一枚新 qimei + 现签（0.4.10 起不再依赖 4617 出票桥）
  const fresh = await freshDevicePair(busInfo)
  if (fresh.uskey) return fresh

  // ② 兜底：显式配了 MARVIS_USKEY_URL（出票桥 / 3439 服务的 /uskey）才问它
  const p = await fetchPair(busInfo, guid, { fresh: true })
  if (p.uskey) return p
  return { uskey: "", qimei36: "" }
}

const QIMEI_RE = /^[0-9a-f]{36}$/
const normQ = (v) => {
  const q = String(v ?? "").trim().toLowerCase()
  return QIMEI_RE.test(q) ? q : ""
}

/**
 * 读整个 marvis-qimei36.json：{ qimei36: 全局默认, byOpenid: { <openid>: <qimei> } }。
 * 旧文件只有 qimei36 也照读。
 */
function readQimeiFile() {
  try {
    const data = JSON.parse(readFileSync(qimei36FilePath(), "utf8"))
    const byOpenid = {}
    if (data && typeof data.byOpenid === "object" && data.byOpenid) {
      for (const [k, v] of Object.entries(data.byOpenid)) {
        const q = normQ(v)
        if (k && q) byOpenid[String(k).toLowerCase()] = q
      }
    }
    return { qimei36: normQ(data?.qimei36), byOpenid }
  } catch {
    return { qimei36: "", byOpenid: {} }
  }
}

function writeQimeiFile(data) {
  const file = qimei36FilePath()
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const out = { qimei36: data.qimei36 || "", ...(Object.keys(data.byOpenid || {}).length ? { byOpenid: data.byOpenid } : {}), at: new Date().toISOString() }
  writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 })
  renameSync(tmp, file)
}

/**
 * 固定设备 qimei36（按账号优先）：
 *   byOpenid[openid]（账号级单独设的） > 面板保存的全局 qimei36
 * 都没有 → 空串（走每请求新申请）。
 * （0.4.22 起去掉了 MARVIS_QIMEI36 环境变量：全局/按账号/随机三选一就够了）
 * @param {string} [openid]
 * @returns {string}
 */
export function fixedQimei36(openid = "") {
  const id = String(openid || "").trim().toLowerCase()
  const data = readQimeiFile()
  if (id && data.byOpenid[id]) return data.byOpenid[id]
  return data.qimei36
}

/** 面板页「Marvis QIMEI36」保存的那枚：<magpie 配置目录>/marvis-qimei36.json */
export function qimei36FilePath() {
  return join(configDir(), "marvis-qimei36.json")
}

/** 读面板保存的固定 qimei36（全局默认；没有/格式不对 → 空串） */
export function readSavedQimei36() {
  return readQimeiFile().qimei36
}

/** 某个账号单独设的 qimei36（没有 → 空串） */
export function readAccountQimei36(openid) {
  const id = String(openid || "").trim().toLowerCase()
  return id ? readQimeiFile().byOpenid[id] || "" : ""
}

/** 写（或清空）面板保存的全局 qimei36。传空串 = 清掉（回到每请求新 qimei）。 */
export function writeSavedQimei36(value) {
  const q = String(value ?? "").trim().toLowerCase()
  if (q && !QIMEI_RE.test(q)) throw new Error("QIMEI36 必须是 36 位十六进制（0-9a-f）")
  const data = readQimeiFile()
  data.qimei36 = q
  writeQimeiFile(data)
  return q
}

/** 写（或清空）某个账号单独的 qimei36。传空串 = 删掉该账号的设置（跟随全局）。 */
export function writeAccountQimei36(openid, value) {
  const id = String(openid || "").trim().toLowerCase()
  if (!id) throw new Error("缺少 openid")
  const q = String(value ?? "").trim().toLowerCase()
  if (q && !QIMEI_RE.test(q)) throw new Error("QIMEI36 必须是 36 位十六进制（0-9a-f）")
  const data = readQimeiFile()
  if (q) data.byOpenid[id] = q
  else delete data.byOpenid[id]
  writeQimeiFile(data)
  return q
}

/** magpie 配置目录（状态文件都放这里） */
export function configDir() {
  return process.env.MAGPIE_CONFIG
    || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "magpie") : "")
    // ⚠ Windows 上没有 HOME：要用 os.homedir()（C:\Users\<user>），否则会落到 /root 读不到 magpie 的配置
    || join(process.env.HOME || homedir() || "/root", ".config", "magpie")
}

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
  // esbuild 构建 EXE 时用 define 内嵌 JSON；源码运行时走磁盘文件
  if (typeof __QIMEI_DEFAULT__ !== "undefined") return (_qimeiConfig = __QIMEI_DEFAULT__)
  try {
    _qimeiConfig = JSON.parse(
      readFileSync(join(dirname(fileURLToPath(MODULE_URL)), "qimei-default.json"), "utf8"),
    )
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
