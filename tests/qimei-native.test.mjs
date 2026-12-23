// tools/qimei36.mjs 的语义锁：只有本机为 Windows 且提供了 native/ 四件套时才跑（其余环境跳过）。
// 走的是真实 Beacon SDK 的 getQimei()，验证返回合法 qimei36。

import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { NATIVE_FILES, getQimei36 } from "../tools/qimei36.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const nativeDir = process.env.MARVIS_NATIVE_DIR
  ? resolve(process.env.MARVIS_NATIVE_DIR)
  : join(ROOT, "native")
const ready =
  process.platform === "win32" && NATIVE_FILES.every((name) => existsSync(join(nativeDir, name)))

test(
  "Beacon SDK 本地取 qimei36（不联网）",
  { skip: !ready && "本机没有 native/ 四件套（非 Windows 或未提供）" },
  () => {
    const { qimei36, source } = getQimei36({ nativeDir })
    assert.match(qimei36, /^[0-9a-f]{36,40}$/i)
    assert.equal(source, "directory")
  },
)

test("缺少 native 文件时报可读错误", () => {
  assert.throws(
    () => getQimei36({ nativeDir: join(ROOT, "definitely-missing-native-dir") }),
    /缺少文件/,
  )
})
