#!/usr/bin/env node
// 用本机 Marvis 客户端的 Beacon SDK（beacon_napi.node 四件套）取真实设备 qimei36。
//
//   源码运行： node tools/qimei36.mjs [--native-dir <目录>] [--app-key <key>] [--app-version <ver>]
//   打包后：   dist/marvis-qimei.exe（四个 native 文件已内嵌，首次运行释放到 %TEMP%）
//
// 输出：成功时 stdout 只有一行 qimei36（方便脚本取用），错误信息走 stderr；失败退出码 1。
// 双击/终端交互运行时，输出后会等按回车再退出；被管道/脚本调用时不等待。
//
// 本工具只做本地计算，不联网。qimei36 是设备标识，换一台电脑值不同。

import { createRequire } from "node:module"
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** 四件套：必须同目录，beacon_napi.node 会动态加载旁边的 DLL */
export const NATIVE_FILES = ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]

const DEFAULT_APP_KEY = "0WIN06Y06DKV1IUQ"
const DEFAULT_APP_VERSION = "1.60.3800.870"
const EXTRACT_DIR_NAME = "marvis-qimei-native"
const QIMEI_RX = /^[0-9a-f]{36,40}$/i

const USAGE = `用法：
  marvis-qimei.exe [--native-dir <目录>] [--app-key <key>] [--app-version <ver>]
  node tools/qimei36.mjs [--native-dir <目录>] [--app-key <key>] [--app-version <ver>]

说明：
  --native-dir     放 beacon_napi.node / qimei.dll / beacon_sdk.dll / beacon_wrapper.dll 的目录
                   （默认：仓库根目录 native/；打包后的 EXE 默认用内嵌的四件套）
  --app-key        Beacon appKey（默认 0WIN06Y06DKV1IUQ，或环境变量 MARVIS_QIMEI_APPKEY）
  --app-version    Beacon appVersion（默认 1.60.3800.870，或环境变量 MARVIS_CLIENT_VERSION）
  输出：一行 qimei36
`

function seaApi() {
  try {
    return process.getBuiltinModule?.("node:sea") ?? null
  } catch {
    return null
  }
}

export function isSea() {
  try {
    return Boolean(seaApi()?.isSea?.())
  } catch {
    return false
  }
}

/** 把内嵌在 SEA 里的四个 native 文件释放到 %TEMP%/marvis-qimei-native，返回目录 */
export function extractEmbeddedNative() {
  const sea = seaApi()
  if (!sea?.isSea?.() || typeof sea.getRawAsset !== "function") {
    throw new Error("当前不是 SEA 可执行文件，无法释放内嵌的 native 文件")
  }
  const dir = join(tmpdir(), EXTRACT_DIR_NAME)
  mkdirSync(dir, { recursive: true })
  for (const name of NATIVE_FILES) {
    const bytes = Buffer.from(sea.getRawAsset(name))
    const target = join(dir, name)
    let same = false
    try {
      same = existsSync(target) && statSync(target).size === bytes.length
    } catch {
      /* 读不到就重写 */
    }
    if (same) continue
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, bytes)
    try {
      // 先写临时文件再改名，避免并发启动时加载到写了一半的 DLL
      renameSync(tmp, target)
    } catch {
      try {
        writeFileSync(target, bytes)
      } finally {
        rmSync(tmp, { force: true })
      }
    }
  }
  return dir
}

function defaultSourceNativeDir() {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "native")
  } catch {
    return resolve(process.cwd(), "native")
  }
}

/**
 * 找出这次要加载的 native 目录：
 *   --native-dir / MARVIS_NATIVE_DIR → 源码运行用 <仓库>/native → SEA 打包版用内嵌释放目录
 */
export function resolveNativeDir(cliDir = "") {
  const explicit = String(cliDir || process.env.MARVIS_NATIVE_DIR || "").trim()
  if (explicit) return { dir: resolve(explicit), source: "external" }
  if (isSea()) return { dir: extractEmbeddedNative(), source: "embedded" }
  return { dir: defaultSourceNativeDir(), source: "directory" }
}

/** 加载 Beacon SDK 并调用 getQimei()，返回本机真实 qimei36（不联网） */
export function getQimei36({ nativeDir, appKey = "", appVersion = "" } = {}) {
  let dir = nativeDir
  let source = "directory"
  if (!dir) {
    const resolved = resolveNativeDir()
    dir = resolved.dir
    source = resolved.source
  }
  const missing = NATIVE_FILES.filter((name) => !existsSync(join(dir, name)))
  if (missing.length) {
    throw new Error(
      `native 目录 ${dir} 缺少文件：${missing.join(" / ")}。` +
        "请把 Marvis 客户端的 win32-native 四件套复制到 native/（或设置 MARVIS_NATIVE_DIR / --native-dir）。",
    )
  }
  const req = createRequire(join(dir, "load-addon.cjs"))
  let mod
  try {
    mod = req(join(dir, "beacon_napi.node"))
  } catch (err) {
    throw new Error(`加载 beacon_napi.node 失败：${err?.message ?? err}`)
  }
  const key = String(appKey || process.env.MARVIS_QIMEI_APPKEY || DEFAULT_APP_KEY).trim()
  const version = String(
    appVersion || process.env.MARVIS_CLIENT_VERSION || DEFAULT_APP_VERSION,
  ).trim()
  try {
    mod.init(key, version)
  } catch (err) {
    throw new Error(`Beacon init 失败：${err?.message ?? err}`)
  }
  let raw
  try {
    raw = String(mod.getQimei?.() ?? "").trim()
  } catch (err) {
    throw new Error(`Beacon getQimei() 失败：${err?.message ?? err}`)
  }
  if (!QIMEI_RX.test(raw)) {
    throw new Error(
      `Beacon getQimei() 没有返回合法 qimei36（拿到 ${JSON.stringify(raw.slice(0, 80))}）。`,
    )
  }
  return { qimei36: raw.toLowerCase(), nativeDir: dir, source }
}

function parseArgs(argv) {
  const out = { help: false, nativeDir: "", appKey: "", appVersion: "" }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "-h" || a === "--help") out.help = true
    else if (a === "--native-dir") out.nativeDir = argv[++i] ?? ""
    else if (a === "--app-key") out.appKey = argv[++i] ?? ""
    else if (a === "--app-version") out.appVersion = argv[++i] ?? ""
    else throw new Error(`未知参数：${a}\n\n${USAGE}`)
  }
  return out
}

function pauseIfTty() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve()
  process.stdout.write("\n按回车键退出...")
  return new Promise((resolvePromise) => {
    process.stdin.resume()
    const done = () => {
      process.stdin.pause()
      resolvePromise()
    }
    process.stdin.once("data", done)
    process.stdin.once("end", done)
  })
}

function isCli() {
  if (isSea()) return true
  try {
    return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isCli()) {
  ;(async () => {
    let exitCode = 0
    try {
      const args = parseArgs(process.argv.slice(2))
      if (args.help) {
        process.stdout.write(USAGE)
      } else {
        const result = getQimei36({
          nativeDir: args.nativeDir ? resolve(args.nativeDir) : "",
          appKey: args.appKey,
          appVersion: args.appVersion,
        })
        process.stdout.write(`${result.qimei36}\n`)
      }
    } catch (err) {
      process.stderr.write(`错误：${err?.message ?? err}\n`)
      exitCode = 1
    }
    process.exitCode = exitCode
    await pauseIfTty()
  })()
}
