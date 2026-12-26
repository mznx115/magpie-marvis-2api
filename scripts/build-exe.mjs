#!/usr/bin/env node
// 把独立网关打包成单个可执行文件：Node 22 官方 SEA（Single Executable Application）+ esbuild
//
//   npm run build:exe
//   → dist/marvis-gateway.exe（Windows）/ dist/marvis-gateway（Linux / macOS）
//
// 流程：
//   1. esbuild 把 server.mjs 和它依赖的 src/ 打成单个 CJS（SEA 入口按 CJS 执行），
//      同时把 web/admin.html 和 src/marvis/qimei-default.json 内嵌进 bundle
//   2. `node --experimental-sea-config` 生成 SEA blob
//   3. 复制当前 node 可执行文件，用 postject 注入 blob
//
// 注意：SEA 只能产出当前运行平台的产物（复制的是当前 node 可执行文件）；要 Windows EXE 就在 Windows 上构建。

import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DIST = join(ROOT, "dist")
const BUILD = join(DIST, ".build")

const NODE_SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"
const EXE_NAME = process.platform === "win32" ? "marvis-gateway.exe" : "marvis-gateway"

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number)
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 19)) {
  console.error(`需要 Node.js ≥ 22.19 才能构建（当前 ${process.version}）。`)
  process.exit(1)
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
const adminHtml = readFileSync(join(ROOT, "web", "admin.html"), "utf8")
const qimeiUiHtml = readFileSync(join(ROOT, "page", "ui.html"), "utf8")
const qimeiDefault = JSON.parse(readFileSync(join(ROOT, "src", "marvis", "qimei-default.json"), "utf8"))

rmSync(BUILD, { recursive: true, force: true })
mkdirSync(BUILD, { recursive: true })

// ── 1. esbuild：单文件 CJS bundle ────────────────────────────────────
const { build } = await import("esbuild")
const bundlePath = join(BUILD, "server.cjs")
await build({
  entryPoints: [join(ROOT, "server.mjs")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  charset: "utf8",
  define: {
    __ADMIN_HTML__: JSON.stringify(adminHtml),
    __QIMEI_UI_HTML__: JSON.stringify(qimeiUiHtml),
    __QIMEI_DEFAULT__: JSON.stringify(qimeiDefault),
    __MARVIS_BUNDLE__: "true",
  },
  logOverride: {
    "empty-import-meta": "silent",
  },
  logLevel: "info",
})

// 验证资源确实内嵌进 bundle 了（否则打出来的 EXE 打开管理页 / 生成 qimei 会失败）
const bundleText = readFileSync(bundlePath, "utf8")
for (const [name, marker] of [
  ["web/admin.html", "Marvis 网关管理"],
  ["page/ui.html", "腾讯 Marvis 的账号、额度与设备 QIMEI36。"],
  ["qimei-default.json", "snowflake.qq.com/ola/v2"],
]) {
  if (!bundleText.includes(marker)) {
    throw new Error(`打包失败：${name} 没有内嵌进 bundle（找不到标记 ${JSON.stringify(marker)}）`)
  }
}
console.log(`esbuild 完成：${relative(ROOT, bundlePath)}（${(statSync(bundlePath).size / 1024 / 1024).toFixed(2)} MB）`)

// ── 2. SEA blob ─────────────────────────────────────────────────────
const blobPath = join(BUILD, "sea-prep.blob")
const configPath = join(BUILD, "sea-config.json")
writeFileSync(
  configPath,
  JSON.stringify(
    {
      main: relative(ROOT, bundlePath).replaceAll("\\", "/"),
      output: relative(ROOT, blobPath).replaceAll("\\", "/"),
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ) + "\n",
)

const sea = spawnSync(
  process.execPath,
  ["--experimental-sea-config", relative(ROOT, configPath).replaceAll("\\", "/")],
  { cwd: ROOT, stdio: "inherit" },
)
if (sea.error) throw sea.error
if (sea.status !== 0) {
  throw new Error(`node --experimental-sea-config 失败（退出码 ${sea.status}）`)
}

// ── 3. 复制 node 可执行文件 + postject 注入 ──────────────────────────
const outExe = join(DIST, EXE_NAME)
copyFileSync(process.execPath, outExe)

const { inject } = require("postject")
await inject(outExe, "NODE_SEA_BLOB", readFileSync(blobPath), {
  sentinelFuse: NODE_SEA_FUSE,
  overwrite: true,
})

rmSync(BUILD, { recursive: true, force: true })

const sizeMb = (statSync(outExe).size / 1024 / 1024).toFixed(1)
console.log(`\n构建完成：${outExe}（${sizeMb} MB，v${pkg.version}）`)
console.log(`运行：${EXE_NAME}`)
console.log("账号文件 accounts.json 与 marvis-qimei-cache.json 默认落在 EXE 同目录（可用 MARVIS_ACCOUNTS / MARVIS_HOME 覆盖）。")
console.log("首次运行未签名 EXE 可能触发 SmartScreen；正式分发请用 signtool 签名。")
