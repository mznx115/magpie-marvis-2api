// uskey 504（v1）—— 0.4.5 起唯一版本（0.3.23 的 524 v2 实验版已删：我们签的 524 被上游 4100404）
import test from "node:test"
import assert from "node:assert/strict"
import * as mod from "../src/marvis/local-uskey.mjs"
import { fetchUskey } from "../src/marvis/uskey-service.mjs"

const Q = "0123456789abcdef0123456789abcdef0123"
const BUS =
  "marvisAgentTag=main&marvisConversationID=11111111111111111111111111111111&marvisResponseID=22222222222222222222222222222222&marvisScene=agent_chat&model=deepseek-v4.1-flash-external&nonce=33333333-3333-3333-3333-333333333333&originOpenID=7805F122836451322469441D29A55271"

test("mintUskey 固定出 504 字符（v1）；v2 已移除", () => {
  const fixed = { dev18: Buffer.alloc(18, 3), rnd8: Buffer.alloc(8, 4), blob: Buffer.alloc(15, 5), nowMs: 1794924501000, anchorSec: 1794924501 }
  assert.equal(mod.mintUskey(Q, BUS, fixed).length, 504)
  assert.equal(mod.mintUskey(Q, BUS, fixed), mod.mintUskeyV1(Q, BUS, fixed))
  assert.equal(mod.mintUskeyV2, undefined, "524 的 v2 已撤")
  assert.equal(typeof mod.mintUskey(Q, BUS), "string")
})

test("selftest 出 504", () => {
  assert.equal(mod.selftest().length, 504)
})

test("fetchUskey 兼容导出：配置 MARVIS_USKEY_URL 时不再 ReferenceError，fresh 透传", async () => {
  const prevUrl = process.env.MARVIS_USKEY_URL
  const prevFetch = globalThis.fetch
  process.env.MARVIS_USKEY_URL = "http://127.0.0.1:9/uskey"
  let sent = null
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body)
    return new Response(JSON.stringify({ uskey: "U".repeat(504) }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  try {
    const uskey = await fetchUskey(BUS, "GUID", { fresh: true })
    assert.equal(uskey.length, 504)
    assert.equal(sent.fresh, true)
  } finally {
    globalThis.fetch = prevFetch
    if (prevUrl === undefined) delete process.env.MARVIS_USKEY_URL
    else process.env.MARVIS_USKEY_URL = prevUrl
  }
})
