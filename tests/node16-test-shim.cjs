// Node 16 的测试运行器（node:test）还没有 test.skip：补一个等价实现。
// Node 18+ 已有 test.skip，这里什么都不做。
"use strict"

// Node 16 的测试运行器没有设置 NODE_TEST_CONTEXT（Node 22 会自动设置）。
// 只在 Node 16 上补：关掉本地 qimei 出网 / 风控冷却读写真实配置 / 403 短路缓存。
// Node 18+ 不能伪造它：Node 22 上预加载会干扰测试运行器本身。
if (Number(process.versions.node.split(".")[0]) < 18) {
  process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "node16"
}
process.env.MARVIS_LOCAL_QIMEI = process.env.MARVIS_LOCAL_QIMEI || "0"

const test = require("node:test")

if (typeof test.skip !== "function") {
  test.skip = function skip(name, fn, options) {
    if (typeof fn === "function") return test(name, { skip: true, ...(options || {}) }, fn)
    return test(name, { skip: true, ...(fn || {}) })
  }
}
