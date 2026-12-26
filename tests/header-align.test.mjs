// 请求头 / MarvisExt 字段对齐官方 agent_chat 抓包（2026-12-23，0604 mitmproxy 抓的）
// 官方对照见 shared 内部文档 marvis-official-client-CAPTURE-20261223.md。
// 全部离线：node --test 下 pairOf 不走本地 qimei 生成。

import test from "node:test"
import assert from "node:assert/strict"

import { llmHeaders } from "../src/marvis/protocol.mjs"

const ACCT = Object.freeze({ openid: "OID", accessToken: "TOK", guid: "GUID", loginType: "QC" })
const META = Object.freeze({
  scene: "agent_chat",
  agentTag: "main",
  conversationId: "conv_" + "a".repeat(32),
  responseId: "resp_" + "b".repeat(32),
  model: "deepseek-v4.1-flash-official",
})

test("agent_chat 头：login-type 恒为 6、有 Requestid、x-stainless 两个头齐", async () => {
  const h = await llmHeaders(ACCT, META)
  assert.equal(h["Ual-Access-Login-Type"], "6", "聊天请求恒为 6（官方抓包）")
  assert.equal(h["Ual-Access-Requestid"], META.responseId, "Requestid 跟 responseId 同一个值")
  assert.equal(h["X-Stainless-Read-Timeout"], "600.0")
  assert.equal(h["X-Stainless-Retry-Count"], "0")
  assert.equal(h["User-Agent"], "AsyncOpenAI/Python 2.32.0")
  assert.equal(h["Marvis-Scene"], "agent_chat")
  assert.equal(h["Marvis-AgentTag"], "main")
  assert.equal(h["Authorization"], "Bearer placeholder")
  assert.ok(h["Accept-Encoding"].startsWith("gzip, deflate, br"), "至少对齐到 br")
  assert.doesNotMatch(h["Accept-Encoding"], /zstd/i, "Node fetch 不会自动解 zstd，不能宣告")
})

test("agent_chat ext：reqScene 0、clientVersion 1.60.3800.870、带 clientPlatform/Version", async () => {
  const h = await llmHeaders(ACCT, META)
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  assert.equal(ext.reqScene, 0, "agent_chat 的 reqScene 是 0")
  assert.equal(ext.taskType, "user")
  assert.equal(ext.clientVersion, "1.60.3800.870")
  assert.equal(ext.clientPlatform, "Windows")
  assert.equal(ext.clientPlatformVersion, "1.60.3800.108")
  assert.equal(ext.osVersion, "Windows-10-10.0.20348")
  assert.equal(ext.isIoa, false)
  assert.equal(ext.originOpenID, undefined, "ext 里不能有 originOpenID（官方没有）")
})

test("非 agent_chat 场景 reqScene 仍是 1", async () => {
  const h = await llmHeaders(ACCT, { ...META, scene: "preload_summary", agentTag: "auto_discovery" })
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  assert.equal(ext.reqScene, 1)
})
