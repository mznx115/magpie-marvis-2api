// 按账号（openid）单独设 QIMEI36：byOpenid > 全局默认
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.MAGPIE_CONFIG = mkdtempSync(join(tmpdir(), "marvis-q-"))

const {
  fixedQimei36,
  writeSavedQimei36,
  writeAccountQimei36,
  readAccountQimei36,
  pairOf,
} = await import("../src/marvis/fingerprint.mjs")

const OID1 = "7805f122836451322469441d29a55271"
const OID2 = "5a428647c87d7adc9df0dc7e192cf0c1"
const QA = "a".repeat(36)
const QG = "c".repeat(36)
const bus = (oid, nonce) => `marvisAgentTag=main&marvisConversationID=conv_${"1".repeat(32)}&marvisResponseID=resp_${"2".repeat(32)}&marvisScene=agent_chat&model=deepseek-v4.1-flash-external&nonce=${nonce}&originOpenID=${oid}`

test("全局 + 按账号：账号级优先，其余跟随全局", async () => {
  writeSavedQimei36(QG)
  writeAccountQimei36(OID1, QA)
  assert.equal(readAccountQimei36(OID1), QA)
  assert.equal(fixedQimei36(OID1), QA)
  assert.equal(fixedQimei36(OID2), QG)
  assert.equal(fixedQimei36(), QG)
})

test("pairOf 用 bus_info 里的 originOpenID 选账号 qimei", async () => {
  const a = await pairOf(bus(OID1, "11111111-1111-1111-1111-111111111111"))
  assert.equal(a.qimei36, QA)
  const b = await pairOf(bus(OID2, "22222222-2222-2222-2222-222222222222"))
  assert.equal(b.qimei36, QG)
})

test("账号没设 → 跟随全局；账号设了 → 优先全局", () => {
  assert.equal(fixedQimei36(OID1), QA, "账号级优先")
  assert.equal(fixedQimei36(OID2), QG, "账号没设 → 全局")
  assert.equal(fixedQimei36(), QG)
})

test("清空账号级 → 跟随全局；写回全局不破坏 byOpenid", () => {
  writeAccountQimei36(OID1, "")
  assert.equal(readAccountQimei36(OID1), "")
  assert.equal(fixedQimei36(OID1), QG)
  writeAccountQimei36(OID1, QA)
  writeSavedQimei36("d".repeat(36))
  assert.equal(readAccountQimei36(OID1), QA, "改全局不应丢掉账号级")
})
