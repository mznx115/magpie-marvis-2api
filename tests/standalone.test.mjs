// 独立网关（server.mjs）的最小语义锁：
//   · 账号文件读写格式（login 保存 → accounts.json 是用户给的 plugin-auth 形状）
//   · 选号顺序（额度低的先、未知最后、跳过断号/过期/耗尽）
//   · HTTP 接口形状（/v1/models、管理 API、粘贴回调登录完整链路，fetch 打桩离线跑）

import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { startServer, _internal } from "../server.mjs"

const { nextAccountName, toStoredAccount, mergeRefresh, orderAccounts } = _internal

test("nextAccountName：按 marvisN 找第一个空位", () => {
  assert.equal(nextAccountName({}), "marvis1")
  assert.equal(nextAccountName({ marvis1: {} }), "marvis2")
  assert.equal(nextAccountName({ marvis1: {}, marvis3: {} }), "marvis2")
})

test("toStoredAccount：落盘格式与用户约定一致（type=oauth，保留 metadata 与额外字段）", () => {
  const auth = {
    type: "success",
    access: "AT",
    refresh: "RT",
    expires: 1790000000000,
    accountId: "QQ·阿明",
    uid: "openid-1",
    metadata: { openid: "openid-1", guid: "g1", loginType: "1", nickname: "阿明" },
  }
  const stored = toStoredAccount(auth, { disabled: true, metadata: { openid: "old", extra: 1 } })
  assert.equal(stored.type, "oauth")
  assert.equal(stored.access, "AT")
  assert.equal(stored.refresh, "RT")
  assert.equal(stored.expires, 1790000000000)
  assert.equal(stored.accountId, "QQ·阿明")
  assert.equal(stored.uid, "openid-1")
  assert.equal(stored.disabled, true)
  assert.deepEqual(stored.metadata, { openid: "openid-1", extra: 1, guid: "g1", loginType: "1", nickname: "阿明" })
  // 没有 refresh 时回退到 access（authOf 的语义）
  assert.equal(toStoredAccount({ access: "A2", metadata: { openid: "x" } }).refresh, "A2")
})

test("mergeRefresh：续期返回值是合并语义，metadata 不丢", () => {
  const prev = { access: "old", refresh: "r1", expires: 1, metadata: { openid: "o", guid: "g" } }
  const next = mergeRefresh(prev, { access: "new", expires: 2, metadata: { nickname: "阿明" } })
  assert.equal(next.access, "new")
  assert.equal(next.refresh, "r1")
  assert.equal(next.expires, 2)
  assert.deepEqual(next.metadata, { openid: "o", guid: "g", nickname: "阿明" })
})

test("orderAccounts：额度占比升序 → LRU → 名字；跳过禁用/不完整/耗尽/未知额度排最后", () => {
  const acct = (openid) => ({ access: "a", metadata: { openid } })
  const accounts = {
    full: acct("full"),
    low: acct("low"),
    high: acct("high"),
    unknown: acct("unknown"),
    disabled: { ...acct("disabled"), disabled: true },
    broken: { access: "", metadata: {} },
    skipped: acct("skipped"),
  }
  const quota = {
    full: { amount: 100, limit: 100 },
    low: { amount: 10, limit: 100 },
    high: { amount: 80, limit: 100 },
    guarded: { amount: 50, limit: 100 },
  }
  const lastUsed = new Map([["low", 10], ["high", 30]])
  const ordered = orderAccounts(accounts, {
    quotaOf: (name) => quota[name] ?? null,
    skip: new Set(["skipped"]),
    lastUsed,
  }).map((x) => x.name)
  assert.deepEqual(ordered, ["low", "high", "unknown"])
})

test("独立网关 HTTP：模型列表 / 管理页 / 登录落盘 / 删除（fetch 打桩）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marvis-gw-test-"))
  const accountsFile = join(dir, "accounts.json")
  const gw = await startServer({ port: 0, host: "127.0.0.1", accountsFile })
  const base = `http://127.0.0.1:${gw.port}`
  const realFetch = globalThis.fetch
  let openid = "OPENID_TEST_1"
  let code = "CODE_TEST_1"

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.includes("/marvis_client_login/marvis_oauth")) {
      const setCookies = [
        `openid=${openid}; Path=/; Domain=.qq.com; HttpOnly`,
        "accesstoken=AT_" + openid + "; Path=/; Domain=.qq.com; HttpOnly",
        "refreshtoken=RT_" + openid + "; Path=/; Domain=.qq.com; HttpOnly",
        "logintype=QC; Path=/; Domain=.qq.com",
        "nickname=%E9%98%BF%E6%98%8E; Path=/; Domain=.qq.com",
        "access_token_expire_time=1793000000; Path=/; Domain=.qq.com",
      ]
      const headers = new Headers()
      for (const c of setCookies) headers.append("set-cookie", c)
      headers.set("location", "https://yybadaccess.3g.qq.com/marvis_client_login/oauth_done")
      return new Response(null, { status: 302, headers })
    }
    if (url.includes("marvis_get_user_info")) {
      return new Response(JSON.stringify({ ret: 0, nick_name: "阿明", head_img_url: "" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return realFetch(input, init)
  }

  try {
    // 管理页
    const page = await fetch(`${base}/`)
    assert.equal(page.status, 200)
    const pageText = await page.text()
    assert.match(pageText, /Marvis 网关管理/)
    assert.match(pageText, /http:\/\/127\.0\.0\.1:3439\//, "管理页要有 QIMEI 页面入口")

    // 模型列表（OpenAI 形状）
    const models = await (await fetch(`${base}/v1/models`)).json()
    assert.equal(models.object, "list")
    assert.ok(models.data.length > 0)
    assert.ok(models.data.some((m) => m.id === "DeepSeek-V4.1flash-1017"))

    // 空账号文件
    const empty = await (await fetch(`${base}/api/accounts`)).json()
    assert.deepEqual(empty.accounts, [])

    // 空请求体的补全 → 400（不发上游）
    const emptyChat = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: "" })
    assert.equal(emptyChat.status, 400)

    // 登录方式：5 条
    const methods = await (await fetch(`${base}/api/login/methods`)).json()
    assert.equal(methods.methods.length, 5)
    const pasteIndex = methods.methods.findIndex((m) => m.label.includes("粘贴") && m.label.includes("QQ"))

    async function loginOnce(name) {
      const started = await (await fetch(`${base}/api/login/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: pasteIndex, name }),
      })).json()
      assert.equal(started.mode, "paste")
      const state = new URL(started.url).searchParams.get("state")
      const callback = `https://yybadaccess.3g.qq.com/marvis_client_login/marvis_oauth?login_type=QC&code=${code}&state=${state}`
      return fetch(`${base}/api/login/complete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: started.id, paste: callback }),
      })
    }

    // 第一次登录 → 自动命名 marvis1
    const r1 = await loginOnce("")
    assert.equal(r1.status, 200, await r1.clone().text())
    const j1 = await r1.json()
    assert.equal(j1.name, "marvis1")
    assert.equal(j1.accountId, "QQ·阿明")

    // 第二个号（不同 openid）→ 自动命名 marvis2
    openid = "OPENID_TEST_2"
    code = "CODE_TEST_2"
    const r2 = await loginOnce("")
    assert.equal(r2.status, 200)
    assert.equal((await r2.json()).name, "marvis2")

    // 落盘格式
    assert.ok(existsSync(accountsFile))
    const saved = JSON.parse(readFileSync(accountsFile, "utf8"))
    assert.deepEqual(Object.keys(saved).sort(), ["marvis1", "marvis2"])
    const one = saved.marvis1
    assert.equal(one.type, "oauth")
    assert.equal(one.access, "AT_OPENID_TEST_1")
    assert.equal(one.refresh, "RT_OPENID_TEST_1")
    assert.equal(one.expires, 1793000000 * 1000)
    assert.equal(one.uid, "OPENID_TEST_1")
    assert.equal(one.metadata.openid, "OPENID_TEST_1")
    assert.equal(one.metadata.loginType, "1")
    assert.match(one.metadata.guid, /^[0-9a-f]{32}$/)

    // 同名 openid 再登录 → 更新原条目而不是新增
    openid = "OPENID_TEST_1"
    code = "CODE_TEST_3"
    const r3 = await loginOnce("")
    assert.equal(r3.status, 200)
    assert.equal((await r3.json()).name, "marvis1")
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(accountsFile, "utf8"))).sort(), ["marvis1", "marvis2"])

    // 不存在的登录会话
    const badLogin = await fetch(`${base}/api/login/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "nope", paste: "x" }),
    })
    assert.equal(badLogin.status, 404)

    // 删除账号
    const del = await fetch(`${base}/api/accounts/marvis2`, { method: "DELETE" })
    assert.equal(del.status, 200)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(accountsFile, "utf8"))), ["marvis1"])
    const del404 = await fetch(`${base}/api/accounts/marvis2`, { method: "DELETE" })
    assert.equal(del404.status, 404)
  } finally {
    globalThis.fetch = realFetch
    await gw.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("MARVIS_HOME 只改数据目录：源码运行仍能从脚本目录读管理页", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marvis-home-test-"))
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", MARVIS_HOME: dir, MARVIS_ACCOUNTS: "" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  try {
    const base = await new Promise((resolve, reject) => {
      let out = ""
      let err = ""
      const timer = setTimeout(() => reject(new Error(`服务启动超时：${err}`)), 10000)
      child.stdout.on("data", (chunk) => {
        out += chunk
        const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/)
        if (m) {
          clearTimeout(timer)
          resolve(`http://127.0.0.1:${m[1]}`)
        }
      })
      child.stderr.on("data", (chunk) => {
        err += chunk
      })
      child.once("error", (e) => {
        clearTimeout(timer)
        reject(e)
      })
      child.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`服务提前退出（${code}）：${err}`))
      })
    })
    const page = await fetch(`${base}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Marvis 网关管理/)
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise((resolve) => child.once("exit", resolve))
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
