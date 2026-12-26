// 固定设备（面板/文件里保存的 qimei36）：填了就用它（uskey 仍每次现签）；没填不下结论
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.MAGPIE_CONFIG = mkdtempSync(join(tmpdir(), "marvis-fixed-"))

const { pairOf, fixedQimei36, writeSavedQimei36 } = await import("../src/marvis/fingerprint.mjs")

const BUS1 = "marvisAgentTag=main&marvisConversationID=conv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&marvisResponseID=resp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&marvisScene=agent_chat&model=deepseek-v4.1-flash-external&nonce=11111111-1111-1111-1111-111111111111&originOpenID=7805F122836451322469441D29A55271"
const BUS2 = BUS1.replace("11111111-1111", "22222222-2222")
const Q = "0123456789abcdef0123456789abcdef0123"

test("保存了全局 qimei → pairOf 返回该 qimei，uskey 504 且两次不同", async () => {
  writeSavedQimei36(Q)
  assert.equal(fixedQimei36(), Q)
  const a = await pairOf(BUS1)
  const b = await pairOf(BUS2)
  assert.equal(a.qimei36, Q)
  assert.equal(b.qimei36, Q)
  assert.equal(a.uskey.length, 504)
  assert.equal(b.uskey.length, 504)
  assert.notEqual(a.uskey, b.uskey, "每次请求现签 uskey（bus_info 不同）")
})

test("非法 qimei 格式 → 抛错（不写进文件）", () => {
  assert.throws(() => writeSavedQimei36("zzzz"))
  assert.equal(fixedQimei36(), Q, "之前的合法值还在")
})

test("没填固定 qimei → 测试环境下 pairOf 不出固定设备（返回空）", async () => {
  writeSavedQimei36("")
  delete process.env.MARVIS_USKEY_URL
  assert.equal(fixedQimei36(), "")
  const r = await pairOf(BUS1)
  assert.equal(r.qimei36, "")
  assert.equal(r.uskey, "")
})

test("opts.fresh=true（插件开关 qimei_fresh）→ 强制不用固定设备", async () => {
  writeSavedQimei36(Q)
  delete process.env.MARVIS_USKEY_URL
  const r = await pairOf(BUS1, "", { fresh: true })
  assert.notEqual(r.qimei36, Q)
  assert.equal(r.qimei36, "", "测试环境里 fresh 路径被关掉 → 空")
})
