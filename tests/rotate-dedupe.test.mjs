// 手动换设备 rotateQimeiNow —— 单飞 / 缓存写入 / 清冷却 / 失败返回
//
// 0.4.2 起不再自动换设备：只有用户在卡片上点「更换 QIMEI36」才换。
// （0.4.1 修过的并发竞态锁在这里继续覆盖：同一个 openid 并发调用共用一次生成）
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "marvis-rot-"))
process.env.MAGPIE_CONFIG = dir
process.env.MARVIS_ROTATE_TEST = "1" // 放开 NODE_TEST_CONTEXT 闸
process.env.MARVIS_COOLDOWN_TEST = "1"

const { rotateQimeiNow, noteRiskCooldown, riskCooldownLeft } =
  await import("../src/marvis/fingerprint.mjs")

const OPENID = "a".repeat(32)
const NEW_Q = "0123456789abcdef0123456789abcdef0123"

test("并发 4 次只生成 1 台设备（单飞）", async () => {
  let genCalls = 0
  const gen = async () => {
    genCalls++
    await new Promise((r) => setTimeout(r, 15))
    return { qimei36: NEW_Q }
  }
  const rs = await Promise.all([1, 2, 3, 4].map(() => rotateQimeiNow(OPENID, { generate: gen })))
  assert.equal(genCalls, 1, "并发的 4 次只能生成 1 台设备")
  for (const r of rs) assert.equal(r.rotated, true)
  // 写进 qimei 缓存
  const cache = JSON.parse(readFileSync(join(dir, "marvis-qimei-cache.json"), "utf8"))
  assert.equal(cache[OPENID].qimei36, NEW_Q)
})

test("换设备后清掉该账号的本地风控冷却", async () => {
  const id = "b".repeat(32)
  const cd = noteRiskCooldown(id)
  assert.ok(cd.ms > 0)
  const r = await rotateQimeiNow(id, { generate: async () => ({ qimei36: NEW_Q }) })
  assert.equal(r.rotated, true)
  assert.equal(riskCooldownLeft(id), 0, "换完设备冷却应清零")
})

test("生成失败 → rotated:false + error，不动缓存", async () => {
  const id = "c".repeat(32)
  const r = await rotateQimeiNow(id, { generate: async () => { throw new Error("boom") } })
  assert.equal(r.rotated, false)
  assert.match(r.error, /boom/)
  const cache = JSON.parse(readFileSync(join(dir, "marvis-qimei-cache.json"), "utf8"))
  assert.equal(cache[id], undefined)
})

test("qimei36 格式不对 → 拒绝写入", async () => {
  const id = "d".repeat(32)
  const r = await rotateQimeiNow(id, { generate: async () => ({ qimei36: "short" }) })
  assert.equal(r.rotated, false)
  assert.match(r.error, /不合格/)
})

test("不同 openid 互不阻塞", async () => {
  let genCalls = 0
  const gen = async () => { genCalls++; return { qimei36: NEW_Q } }
  await Promise.all([
    rotateQimeiNow("e".repeat(32), { generate: gen }),
    rotateQimeiNow("f".repeat(32), { generate: gen }),
  ])
  assert.equal(genCalls, 2)
})

test("缺少 openid → 直接失败", async () => {
  const r = await rotateQimeiNow("")
  assert.equal(r.rotated, false)
  assert.match(r.error, /openid/)
})
