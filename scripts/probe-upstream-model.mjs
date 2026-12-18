// 用插件自己的 llmHeaders 生成请求头，再交给 curl 发请求（curl 的 TLS 指纹与真实客户端一致）
import { readFileSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import { llmHeaders } from "../src/marvis/protocol.mjs"
import { BASE_V1 } from "../src/context.mjs"

const SLOTS = process.argv.slice(2)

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
console.error("account:", key)

for (const slot of SLOTS) {
  const body = JSON.stringify({ model: slot, stream: false, max_tokens: 8, messages: [{ role: "user", content: "hi" }] })
  let headers
  try {
    const rid = "resp_" + crypto.randomUUID()
    headers = await llmHeaders(acct, { model: slot, scene: "agent_chat", agentTag: "main", conversationId: crypto.randomUUID(), responseId: rid })
  } catch (e) {
    console.log(JSON.stringify({ slot, error: "headers: " + e.message }))
    continue
  }
  const args = ["-s", "-m", "90", "-X", "POST", `${BASE_V1}/chat/completions`, "-H", "Content-Type: application/json"]
  for (const [k, val] of Object.entries(headers)) args.push("-H", `${k}: ${val}`)
  args.push("--data-binary", body)
  try {
    const out = execFileSync("curl", args, { encoding: "utf8", maxBuffer: 1 << 22 })
    let model = null, err = null
    try {
      const j = JSON.parse(out)
      model = j.model ?? null
      if (j.error) err = JSON.stringify(j.error).slice(0, 100)
    } catch {
      err = out.slice(0, 120)
    }
    console.log(JSON.stringify({ slot, served: model, err, raw: out.slice(0, 200) }))
  } catch (e) {
    console.log(JSON.stringify({ slot, error: "curl: " + String(e.message).slice(0, 80) }))
  }
  await new Promise((r) => setTimeout(r, 1500))
}
