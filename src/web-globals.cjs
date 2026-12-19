// Node.js < 18 没有全局 fetch / Response / Headers / Request / TransformStream。
// 独立网关（server.mjs）和测试在 Node 16 上运行时由这里补齐；Node 18+ 是空操作。
// Node 16 需要 `npm install`（依赖 undici@5）；Node 18+ 不会加载 undici。
"use strict"

const needFetch =
  typeof globalThis.fetch !== "function" ||
  typeof globalThis.Response !== "function" ||
  typeof globalThis.Headers !== "function" ||
  typeof globalThis.Request !== "function"

const needStreams =
  typeof globalThis.ReadableStream !== "function" ||
  typeof globalThis.WritableStream !== "function" ||
  typeof globalThis.TransformStream !== "function"

if (needFetch) {
  let undici
  try {
    undici = require("undici")
  } catch (err) {
    throw new Error(
      "Node.js < 18 需要依赖 undici，请先运行 `npm install`：" +
        (err && err.message ? err.message : String(err)),
    )
  }
  for (const name of ["fetch", "Response", "Headers", "Request", "FormData", "Blob"]) {
    if (typeof globalThis[name] !== "function" && typeof undici[name] === "function") {
      globalThis[name] = undici[name]
    }
  }
}

if (needStreams) {
  const web = require("node:stream/web")
  for (const name of [
    "ReadableStream",
    "WritableStream",
    "TransformStream",
    "ByteLengthQueuingStrategy",
    "CountQueuingStrategy",
  ]) {
    if (typeof globalThis[name] !== "function" && typeof web[name] === "function") {
      globalThis[name] = web[name]
    }
  }
}
