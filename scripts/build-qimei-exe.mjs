#!/usr/bin/env node
// 把 tools/qimei36.mjs 打包成单文件 EXE（Node 22 SEA + esbuild），内嵌 Beacon SDK 四件套。
//
//   npm run build:qimei-exe
//   → dist/marvis-qimei.exe
//
// 运行 EXE 时会把四个 native 文件释放到 %TEMP%\marvis-qimei-native 再加载，输出本机真实 qimei36。
// 只支持在 Windows 上构建/运行（四件套是 Windows 二进制）。

import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DIST = join(ROOT, "dist")
const BUILD = join(DIST, ".build-qimei")
const OUT_EXE = join(DIST, "marvis-qimei.exe")
const NODE_SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"
const NATIVE_FILES = ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number)
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 19)) {
  console.error(`需要 Node.js ≥ 22.19 才能构建（当前 ${process.version}）。`)
  process.exit(1)
}
if (process.platform !== "win32") {
  console.error("Beacon SDK 四件套是 Windows 二进制，只能在 Windows 上构建/运行这个 EXE。")
  process.exit(1)
}

const nativeDir = process.env.MARVIS_NATIVE_DIR
  ? resolve(process.env.MARVIS_NATIVE_DIR)
  : join(ROOT, "native")
const missing = NATIVE_FILES.filter((name) => !existsSync(join(nativeDir, name)))
if (missing.length) {
  console.error(
    `找不到 Beacon SDK 文件（${nativeDir} 缺少：${missing.join(" / ")}）。\n` +
      "请把 Marvis 客户端 Application\\<版本>\\win32-native 下的四个文件复制到 native/，" +
      "或用 MARVIS_NATIVE_DIR 指定目录。",
  )
  process.exit(1)
}

rmSync(BUILD, { recursive: true, force: true })
mkdirSync(BUILD, { recursive: true })

// ── 1. esbuild：把 CLI 打成单文件 CJS bundle ────────────────────────
const { build } = await import("esbuild")
const bundlePath = join(BUILD, "qimei36.cjs")
await build({
  entryPoints: [join(ROOT, "tools", "qimei36.mjs")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  charset: "utf8",
  logOverride: {
    "empty-import-meta": "silent",
  },
  logLevel: "info",
})

// ── 2. SEA blob（内嵌四个 native 文件作为 assets）────────────────────
const blobPath = join(BUILD, "sea-prep.blob")
const configPath = join(BUILD, "sea-config.json")
const rel = (p) => relative(ROOT, p).replaceAll("\\", "/")
const assets = Object.fromEntries(NATIVE_FILES.map((name) => [name, rel(join(nativeDir, name))]))
writeFileSync(
  configPath,
  JSON.stringify(
    {
      main: rel(bundlePath),
      output: rel(blobPath),
      assets,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ) + "\n",
)

const sea = spawnSync(process.execPath, ["--experimental-sea-config", rel(configPath)], {
  cwd: ROOT,
  stdio: "inherit",
})
if (sea.error) throw sea.error
if (sea.status !== 0) throw new Error(`node --experimental-sea-config 失败（退出码 ${sea.status}）`)

// ── 3. 复制 node.exe + postject 注入 ────────────────────────────────
copyFileSync(process.execPath, OUT_EXE)
const { inject } = require("postject")
await inject(OUT_EXE, "NODE_SEA_BLOB", readFileSync(blobPath), {
  sentinelFuse: NODE_SEA_FUSE,
  overwrite: true,
})

rmSync(BUILD, { recursive: true, force: true })
const sizeMb = (statSync(OUT_EXE).size / 1024 / 1024).toFixed(1)
console.log(`\n构建完成：${OUT_EXE}（${sizeMb} MB）`)
console.log("运行：dist\\marvis-qimei.exe  → 输出一行本机 qimei36")
console.log("首次运行会把内嵌的 Beacon SDK 四件套释放到 %TEMP%\\marvis-qimei-native，之后直接复用。")
