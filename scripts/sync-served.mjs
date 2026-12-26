// 用途：重新探测每个槽位「上游实际返回的 model 名」，并同步 src/context.mjs 的 SERVED_BY_SLOT。
//
// 为什么需要：上游会改返回的 model 字面量（2026-12-17 → 12-18 之间就把
//   deepseek-v4.1-flash-external 的返回值从 deepseek-v4-1-flash-261017 改成槽位名本身、
//   hy3-preview-agent 从 deepseek-v4-flash-ga-260731 改成 deepseek-v4-flash-volcengine）。
//   SERVED_BY_SLOT 一旦过期，面板的 served 检查会把正常请求误判成 moved（被换模型）。
//
// 用法：
//   node scripts/sync-served.mjs            # 只探测 + 打印 diff（不写文件）
//   node scripts/sync-served.mjs --write    # 写回 src/context.mjs（改完要重启 magpie）
//   node scripts/sync-served.mjs --slots a,b --write
//
// 需要的环境（与 scripts/probe-upstream-model.mjs 一样）：
//   HOME=/opt/magpie  MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import { llmHeaders } from "../src/marvis/protocol.mjs"
import { BASE_V1, DISPLAY_BY_SLOT, SERVED_BY_SLOT } from "../src/context.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const CTX = join(ROOT, "src", "context.mjs")
const args = process.argv.slice(2)
const WRITE = args.includes("--write")
let slots = Object.keys(DISPLAY_BY_SLOT)
const si = args.findIndex((a) => a === "--slots" || a.startsWith("--slots="))
if (si >= 0) {
  const raw = args[si].includes("=") ? args[si].split("=")[1] : args[si + 1]
  slots = String(raw || "").split(",").map((s) => s.trim()).filter(Boolean)
}

const CFG_CANDIDATES = [
  process.env.MAGPIE_CONFIG,
  join(process.env.HOME || homedir(), ".config", "magpie"),
  join(homedir(), ".config", "magpie"),
  process.env.APPDATA ? join(process.env.APPDATA, "magpie") : null,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "magpie") : null,
]
const cfgDir = CFG_CANDIDATES.find((d) => d && existsSync(join(d, "plugin-auth.json"))) || CFG_CANDIDATES[0]
const auth = JSON.parse(readFileSync(`${cfgDir}/plugin-auth.json`, "utf8"))
const key = Object.keys(auth).find((k) => k.startsWith("marvis#") && !auth[k].off)
const v = auth[key]
const meta = v.metadata || {}
const acct = { openid: meta.openid, accessToken: v.access, guid: meta.guid, loginType: meta.loginType }
console.error("account:", key, "| slots:", slots.length)

async function probe(slot) {
  const body = JSON.stringify({ model: slot, stream: false, max_tokens: 8, messages: [{ role: "user", content: "hi" }] })
  const rid = "resp_" + crypto.randomUUID()
  const headers = await llmHeaders(acct, { model: slot, scene: "agent_chat", agentTag: "main", conversationId: crypto.randomUUID(), responseId: rid })
  const a = ["-s", "-m", "90", "-X", "POST", `${BASE_V1}/chat/completions`, "-H", "Content-Type: application/json"]
  for (const [k, val] of Object.entries(headers)) a.push("-H", `${k}: ${val}`)
  a.push("--data-binary", body)
  try {
    const out = execFileSync("curl", a, { encoding: "utf8", maxBuffer: 1 << 22 })
    const j = JSON.parse(out)
    return { served: j.model ?? null, err: j.error ? JSON.stringify(j.error).slice(0, 80) : null }
  } catch (e) {
    return { served: null, err: String(e.message).slice(0, 80) }
  }
}

const fresh = {}
for (const slot of slots) {
  const r = await probe(slot)
  if (r.err) console.error(`  ${slot} → ERR ${r.err}`)
  else fresh[slot] = r.served
  await new Promise((res) => setTimeout(res, 1200))
}

// 对比（null 表示上游没回 model 字段 → 保留旧值不覆盖）
// 上游对同一批模型会在 official / external 两个名字之间来回跳（同一后端），
// 这种抖动不该被当成"上游改名"，否则每 6 小时的定时同步都会写文件 + 重启 magpie，
// 页面（3439）跟着断一次 → 用户看到"读取账号失败"。同组内的互换直接忽略。
// 上游其实按后端节点返回不同的尾缀：…-official / …-external / …-h20 / …-volcengine…
// 同一家族的这些名字是同一批模型，不能当成"上游改名"（否则每 6 小时都写文件 + 重启）。
const SUFFIX = /-(official|external|h20|volcengine|1017|261017)$/
const canon = (n) => String(n || "").replace(SUFFIX, "")

const changes = []
const ignored = []
for (const slot of slots) {
  if (!(slot in fresh)) continue
  const nxt = fresh[slot]
  if (nxt == null) continue
  const old = SERVED_BY_SLOT[slot]
  if (old === nxt) continue
  if (canon(old) === canon(nxt)) { ignored.push({ slot, old, nxt }); continue }
  changes.push({ slot, old, nxt })
}
console.log(JSON.stringify({ probed: Object.keys(fresh).length, changes, ignored_aliases: ignored }, null, 1))
if (changes.length === 0) {
  console.log("SERVED_BY_SLOT 已是最新，不用改")
  process.exit(0)
}
if (!WRITE) {
  console.log("（dry-run；加 --write 才会写回 src/context.mjs）")
  process.exit(0)
}

// 重写 src/context.mjs 里的 SERVED_BY_SLOT 块
let s = readFileSync(CTX, "utf8")
const start = s.indexOf("export const SERVED_BY_SLOT = Object.freeze({")
const end = s.indexOf("})", start)
if (start < 0 || end < 0) throw new Error("没找到 SERVED_BY_SLOT 块")
const merged = { ...SERVED_BY_SLOT, ...Object.fromEntries(changes.map((c) => [c.slot, c.nxt])) }
const lines = Object.entries(merged).map(([k, val]) => `  "${k}": ${JSON.stringify(val)},`).join("\n")
const today = new Date().toISOString().slice(0, 10)
const block = `export const SERVED_BY_SLOT = Object.freeze({\n  // ${today} 由 scripts/sync-served.mjs 自动同步（上游改返回的 model 名时重跑）\n${lines}\n`
writeFileSync(CTX, s.slice(0, start) + block + s.slice(end))
console.log("已写入", CTX, "→ 记得重启 magpie 生效")
console.log("SYNC_WRITTEN")
