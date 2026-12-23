// 账号卡片按钮：usage 的 actions（仅 host 支持 cardActions 时）+ auth.action 处理 rotate-qimei
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.MAGPIE_CONFIG = mkdtempSync(join(tmpdir(), "marvis-act-"))
process.env.MARVIS_ROTATE_TEST = "1"
globalThis.fetch = async () => {
  throw new Error("no net in test")
}

const { actionHook, CARD_ACTIONS } = await import("../src/hooks/action.mjs")
const { usageHook } = await import("../src/hooks/usage.mjs")
const { authHooks } = await import("../src/auth.mjs")

test("按钮定义合法：id ^[a-z0-9_-]{1,40}$、label ≤40 字、最多 4 个", () => {
  assert.equal(CARD_ACTIONS.length, 1)
  for (const a of CARD_ACTIONS) {
    assert.match(a.id, /^[a-z0-9_-]{1,40}$/)
    assert.ok(typeof a.label === "string" && a.label.length > 0 && a.label.length <= 40)
    assert.ok(a.confirm.length <= 300)
  }
})

test("usage：host 不支持 cardActions 时不带 actions；支持时带「更换 QIMEI36」", async () => {
  const noAuth = async () => ({})
  const a = await usageHook({})(noAuth)
  assert.equal(a.actions, undefined, "老 host 不认 actions，不发")
  const b = await usageHook({ magpie: { cardActions: true } })(noAuth)
  assert.deepEqual(b.actions.map((x) => x.id), ["rotate-qimei"])
  assert.equal(b.actions[0].label, "更换 QIMEI36")
})

test("auth.action 已挂上（host 只有看到 auth.action 才会显示按钮）", async () => {
  const auth = authHooks({ magpie: { cardActions: true } }, {})
  assert.equal(typeof auth.action, "function")
})

test("action rotate-qimei：没登录 → 提示；生成失败 → 更换失败", async () => {
  const act = actionHook()
  const r1 = await act(async () => ({}), {}, { id: "rotate-qimei" })
  assert.match(r1.message, /未登录/)
  const r2 = await act(async () => ({ metadata: { openid: "a".repeat(32) } }), {}, { id: "rotate-qimei" })
  assert.match(r2.message, /更换失败/)
})

test("action 未知 id → 未知操作", async () => {
  const r = await actionHook()(async () => ({}), {}, { id: "nope" })
  assert.match(r.message, /未知操作/)
})
