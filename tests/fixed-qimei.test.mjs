// 固定设备 MARVIS_QIMEI36：设了就用它（uskey 仍每次现签）；没设不下结论
import test from "node:test"
import assert from "node:assert/strict"
import { pairOf, fixedQimei36 } from "../src/marvis/fingerprint.mjs"

const BUS1 = "marvisAgentTag=main&marvisConversationID=conv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&marvisResponseID=resp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&marvisScene=agent_chat&model=deepseek-v4.1-flash-external&nonce=11111111-1111-1111-1111-111111111111&originOpenID=7805F122836451322469441D29A55271"
const BUS2 = BUS1.replace("11111111-1111", "22222222-2222")
const Q = "0123456789abcdef0123456789abcdef0123"

test("MARVIS_QIMEI36 设了 → pairOf 返回该 qimei，uskey 504 且两次不同", async () => {
  process.env.MARVIS_QIMEI36 = Q
  try {
    assert.equal(fixedQimei36(), Q)
    const a = await pairOf(BUS1)
    const b = await pairOf(BUS2)
    assert.equal(a.qimei36, Q)
    assert.equal(b.qimei36, Q)
    assert.equal(a.uskey.length, 504)
    assert.equal(b.uskey.length, 504)
    assert.notEqual(a.uskey, b.uskey, "每次请求现签 uskey（bus_info 不同）")
  } finally {
    delete process.env.MARVIS_QIMEI36
  }
})

test("非法 MARVIS_QIMEI36 视为未设", () => {
  process.env.MARVIS_QIMEI36 = "zzzz"
  try {
    assert.equal(fixedQimei36(), "")
  } finally {
    delete process.env.MARVIS_QIMEI36
  }
})

test("没设 MARVIS_QIMEI36 → 测试环境下 pairOf 不出固定设备（返回空）", async () => {
  delete process.env.MARVIS_QIMEI36
  delete process.env.MARVIS_USKEY_URL
  const r = await pairOf(BUS1)
  assert.equal(r.qimei36, "")
  assert.equal(r.uskey, "")
})

test("opts.fresh=true（插件开关 qimei_fresh）→ 即使设了 MARVIS_QIMEI36 也不走固定设备", async () => {
  process.env.MARVIS_QIMEI36 = Q
  delete process.env.MARVIS_USKEY_URL
  try {
    const r = await pairOf(BUS1, "", { fresh: true })
    assert.notEqual(r.qimei36, Q, "开了 fresh 就不能再用固定 qimei")
    assert.equal(r.qimei36, "", "测试环境里 fresh 路径（桥/本地生成）被关掉 → 空")
  } finally {
    delete process.env.MARVIS_QIMEI36
  }
})
