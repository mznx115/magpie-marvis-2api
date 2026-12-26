// uskey 504（v1）—— 0.4.5 起唯一版本（0.3.23 的 524 v2 实验版已删：我们签的 524 被上游 4100404）
import test from "node:test"
import assert from "node:assert/strict"
import * as mod from "../src/marvis/local-uskey.mjs"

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
