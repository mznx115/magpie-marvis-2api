// 并发的 4100404 只能换 1 台设备（单飞）—— 0.4.1 修的竞态回归锁
//
// 0.4.0 现场：2026-12-23 19:41:12 同一秒里每个账号打了 4 行「换了一台虚拟设备」。
// 4 个并发 noteRiskBlocked 同时通过 rotationDue 并各自生成设备（后写覆盖前写，只剩 1 台）。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "marvis-rot-"))
process.env.MAGPIE_CONFIG = dir
process.env.MARVIS_ROTATE_TEST = "1" // 放开 NODE_TEST_CONTEXT 闸

const OPENID = "a".repeat(32)
const OLD = Date.now() - 3 * 3600_000 // 3 小时前被风控过 → rotationDue 为 true
writeFileSync(
  join(dir, "marvis-risk-rotate.json"),
  JSON.stringify({
    [OPENID]: { firstBlockedAt: OLD, rotations: [] },
    ["b".repeat(32)]: { firstBlockedAt: OLD, rotations: [] },
    ["c".repeat(32)]: { firstBlockedAt: OLD, rotations: [] },
  }),
)

let fetchCalls = 0
globalThis.fetch = async () => {
  fetchCalls++
  // 模拟出票桥不可达：generateQimei 在 fetch 处失败 → noteRiskBlocked 返回 rotated:false，
  // 但「换设备流程被启动了几次」已经从 fetch 调用次数上反映出来了。
  throw new Error("stub: qimei upstream unreachable")
}

const { noteRiskBlocked } = await import("../src/marvis/fingerprint.mjs")

test("并发 4 次 noteRiskBlocked 只启动 1 次换设备（单飞）", async () => {
  const before = fetchCalls
  const rs = await Promise.all([1, 2, 3, 4].map(() => noteRiskBlocked(OPENID)))
  assert.equal(rs.length, 4)
  assert.equal(fetchCalls - before, 1, "并发的 4 次 4100404 只能发起 1 次 generateQimei")
  for (const r of rs) assert.deepEqual(r, { rotated: false })
})

test("同一账号串行再调（上一轮已结束）：可以再启动一次", async () => {
  const before = fetchCalls
  await noteRiskBlocked(OPENID)
  assert.equal(fetchCalls - before, 1, "in-flight 已清掉，下一次调用能再次进入")
})

test("不同账号互不阻塞", async () => {
  const before = fetchCalls
  await Promise.all([noteRiskBlocked("b".repeat(32)), noteRiskBlocked("c".repeat(32))])
  assert.equal(fetchCalls - before, 2, "不同 openid 各走各的")
})
