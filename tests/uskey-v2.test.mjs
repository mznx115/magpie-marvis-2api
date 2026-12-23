import test from "node:test"
import assert from "node:assert/strict"
import { mintUskey, mintUskeyV1, selftest } from "../src/marvis/local-uskey.mjs"

const Q = "0123456789abcdef0123456789abcdef0123"
const BUS =
  "marvisAgentTag=main&marvisConversationID=11111111-1111-1111-1111-111111111111&marvisResponseID=chatcmpl-22222222-2222-2222-2222-222222222222&marvisScene=agent_chat&model=main-auto&nonce=33333333-3333-3333-3333-333333333333&originOpenID=5A428647C87D7ADC9DF0DC7E192CF0C1"

const ALPHA = "CDABEFIJHGKLOPMNQRSTWXUVYZabecdfighlmjpqknouyzvrstwx0312546978+/"
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const toStd = (s) => {
  let out = ""
  for (const ch of s) {
    const i = ALPHA.indexOf(ch)
    out += i >= 0 ? STD[i] : ch
  }
  return out
}

test("0.4.3 起默认出 504 字符（v1）；v2 需 opts.v2；selftest 504", () => {
  assert.equal(mintUskey(Q, BUS).length, 504, "默认 = v1 504")
  const v2 = mintUskey(Q, BUS, { v2: true })
  assert.equal(v2.length, 524)
  assert.ok(v2.startsWith("CsDVDCER"), "自定义 base64 前缀")
  const fixed = { dev18: Buffer.alloc(18, 3), rnd8: Buffer.alloc(8, 4), blob: Buffer.alloc(15, 5), nowMs: 1794924501000, anchorSec: 1794924501 }
  const v1a = mintUskey(Q, BUS, { ...fixed, v1: true })
  assert.equal(v1a.length, 504)
  assert.equal(v1a, mintUskeyV1(Q, BUS, fixed))
  assert.equal(selftest().length, 504)
})

test("v2 结构：头部 030057040111 + dev18，总长 392 字节", () => {
  const u = mintUskey(Q, BUS, { v2: true, dev18: Buffer.alloc(18, 0x11), nowMs: 1798019422000, anchorSec: 1798019422 })
  const raw = Buffer.from(toStd(u), "base64")
  assert.equal(raw.length, 392)
  assert.equal(raw.subarray(0, 6).toString("hex"), "030057040111")
  assert.equal(raw.subarray(6, 24).toString("hex"), "11".repeat(18), "dev18 原样跟在头后面")
})

test("v2 同输入两次 → 同结果（除随机部分外长度稳定）", () => {
  const a = mintUskey(Q, BUS, { v2: true, dev18: Buffer.alloc(18, 1), rnd8: Buffer.alloc(8, 2) })
  const b = mintUskey(Q, BUS, { v2: true, dev18: Buffer.alloc(18, 1), rnd8: Buffer.alloc(8, 2) })
  assert.equal(a.length, 524)
  assert.equal(b.length, 524)
  assert.notEqual(a, b, "现在时间/随机 tail 不同，仍应不同")
})
