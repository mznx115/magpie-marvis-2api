// Node 16 的测试运行器（node:test）还没有 test.skip：补一个等价实现。
// Node 18+ 已有 test.skip，这里什么都不做。
"use strict"

// Node 16 的测试运行器没有设置 NODE_TEST_CONTEXT（Node 22 会自动设置）。
// 补上它：关掉本地 qimei 出网，并让风控冷却不读/不写真实配置目录。
process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "node16"
process.env.MARVIS_LOCAL_QIMEI = process.env.MARVIS_LOCAL_QIMEI || "0"

const test = require("node:test")

if (typeof test.skip !== "function") {
  test.skip = function skip(name, fn, options) {
    if (typeof fn === "function") return test(name, { skip: true, ...(options || {}) }, fn)
    return test(name, { skip: true, ...(fn || {}) })
  }
}
