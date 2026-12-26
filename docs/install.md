# 在已有的 magpie 上装这个插件

> 前提：**magpie 已经装好并在跑**（`magpie --version` 能出版本）。
> 下面只讲这个插件本身：装、登录、验证。

---

## 0. 这个插件缺什么、需要你补什么

```
插件本体        装上去就有（额度、模型列表、对外模型、首行改写都在里面）
登录态          你自己 QQ/微信 登录一次（30 天，自动续）
出票            内建，不需要配（0.4.10 起纯 JS 现签）
qimei36         面板「Marvis」页面填（官方那枚）或留空（每请求新申请）
```

搞定后：额度可见、模型可选、对话能通、每日额度 1000 万计费 token。

**出票不需要你做任何事。** 插件里有一份纯 JS 实现，装完直接用。
QIMEI36 默认每请求现申请一枚（约 50–200ms）；在面板「Marvis」页面填一枚官方 QIMEI36 就更快（省掉申请）。

---

## 1. 装插件

```bash
# ① 下载 Release 里的 zip，解开指向目录（不需要 git、不需要 npm 账号）
unzip magpie-marvis-2api-0.5.0.zip -d ~/magpie-marvis-2api-0.5.0
magpie plugin add ~/magpie-marvis-2api-0.5.0

# ② 直接从 GitHub
magpie plugin add github:try2223/magpie-marvis-2api
```

> ⚠ 别用 `.tgz`：`magpie plugin add xxx.tgz` 会报
> `exports no OpenCode plugin function`，它把压缩包当 JS 读了。

```bash
magpie plugin list
# magpie-marvis-2api  on
#   marvis (腾讯 Marvis TENCENT, 17 models)  not signed in
```

---

## 2. 出票（不需要配置）

**插件内建了纯 JS 实现，装完直接用。** 不需要 python、不需要 curl、不需要 dll、
不需要任何环境变量。

- 每次请求：`uskey` 按本次 bus_info 本地现签（< 1ms）
- `qimei36`：面板「Marvis」页面填了（账号单独 / 全局默认）→ 直接用；没填 → **每次请求现申请一枚**（约 50–200ms）

### 设备指纹（qimei36）

2026-12-23 上游新规「qimei36 刚申请就要用上」：同一枚新 qimei **复用 1~3 次**就会被 4100404。
所以**不填就每请求现申请一枚新 qimei**；**长期稳定：面板「Marvis」页面填官方客户端那枚**（可全局，也可给单个账号单独设）。
获取方法与规则见根目录 README「设备指纹（qimei36）怎么来」。

### 出票桥（不需要）

插件内置现签；3439 页面服务也提供兼容端点 `POST /uskey`、`GET /health`。
只有显式配了 `MARVIS_USKEY_URL` 才会在「本地生成失败」时去问它。参考实现/协议见
[uskey-service.md](./uskey-service.md)，`examples/uskey-service/` 只作对照。

---

## 3. 设备指纹（qimei36）

**在面板的「Marvis」页面（侧栏）：**

- **全局 QIMEI36** 输入框：填了 → 没有单独设置的账号每个请求都用这一枚（推荐官方客户端那枚；
  取法：Windows 上用 `scripts\get-official-qimei.ps1`，见 README 的设备指纹一节）
- 留空 → 每个请求申请一枚新 qimei36（默认；备用方案）
- 账号卡片「设置 QIMEI36」→ 二级弹窗，给**该账号单独**一枚（优先于全局）
- 「当前生效」逐账号列出各自用的 qimei（单独 / 跟随全局 / 每请求新申请）
- 「从本机 Marvis 客户端读取」「从本机 Marvis 客户端导入登录态」仅 Windows（Linux/服务器上页面自动隐藏；登录用「粘贴回调地址」）
- 插件选项「每请求新 QIMEI36（备用）」打开 → 强制每请求新申请（忽略所有固定值）

详细说明见 README「设备指纹（qimei36）怎么来」。

## 4. 登录

```bash
magpie plugin login marvis
```

```
1. Marvis 账号（浏览器登录）      ← 本机有桌面，自动开浏览器
2. Marvis 账号（粘贴回调地址）    ← 服务器 / 容器 / 无显示环境
3. 从本机 Marvis 导入（需已安装）  ← 仅 Windows（客户端 1.60.38+ 需管理员权限运行）
```

选 **2** 时它打印一条 `https://…/portal#/login?...`：

```
① 任意浏览器打开（手机也行），手机号 + 滑块 + 验证码登录
② 跳转到 http://127.0.0.1:<port>/auth/callback?code=…&state=…（打不开，正常）
③ 把地址栏整条 URL 粘回 magpie
```

> 登录页只有手机号，没有邮箱/密码入口。

成功后：

```bash
magpie accounts
# ● marvis  账号1  令牌用量 24% (2,434,217 / 10,000,000)  ↻13h
```

---

## 4.5 必做：单账号每分钟请求数 = 20（maxRPM）

上游对同账号请求量突增有风控（约 **20 次/分钟** 就会 `403 4100404`，插件显示成 429）。
**装完插件请马上设：**

```
magpie 面板 → 供应商 → marvis → 编辑 → 高级（Concurrency）→ Requests per minute → 20 → 保存
```

- 这是 magpie 的 `maxRPM`（每账号滚动 60 秒窗口）
- 插件**没法自带默认值**（magpie 插件契约没有 `maxRPM` 字段，见 yetone/magpie#11105）
- 也可以停 magpie 改 `~/.config/magpie/providers.json`：marvis 条目加 `"maxRPM": 20` 再起
- 不要设太大（>30 基本没用），不要设太小（<10 会经常排队），20 左右

`429` 的两种来源、本地冷却与手动换设备（面板「Marvis」页面换一枚；用量卡片按钮已撤）
见 README「⚠ 一定要设：单账号每分钟请求数（maxRPM）」一节。

---

## 5. 验证

```bash
magpie quota                # 额度
magpie plugin list          # 17 models + signed in
```

打一发（端口和 key 换成你自己的）：

```bash
curl -s http://127.0.0.1:3424/v1/chat/completions \
  -H "Authorization: Bearer <magpie key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"marvis/deepseek-v4.1-flash-1017",
       "messages":[{"role":"user","content":"hi"}],"max_tokens":16}'
```

**17 个可用模型槽位**（另 6 个 4130001 无权限槽位 0.4.0 起本地关闭；完整清单 / 显示名 / 实测返回见 README「模型命名」表；节选）：

```
DeepSeek-V4.1flash-1017           1M   主通道（槽位 deepseek-v4.1-flash-external）
Deepseek-V4.1flash-261017         1M   防降级通道（槽位 deepseek-v4-pro-external）
deepseek-v4.1-flash-official      1M   官方通道
deepseek-v4flash-260731           1M   Hy3 preview
Hy4 flash                         1M   槽位内部名叫 hy3-preview-agent-real
hy4                               1M   独立模型 hy4（12-21 新增）
HY-Vision-2.0-instruct            32K  视觉（12-21 起另有 hy4 也能识图）
main / file / computer / browser / app-auto  入口路由
marvis-image                      8K   文生图（A2A vedas.image，不走 /chat；选「图像生成」用）
deepseek-v4-flash-volcengine      1M   纯文本（= hy3-preview-agent 同一模型，另一个入口）
```

旧名 `deepseek-v4-1-flash-261017`（连字符）和 `hy3` 仍可写，插件会自动归一，
不会 400 —— 但它们不是上游合法的 `model` 值，手工拼请求时别直接用。

---

## 6. 接进路由组（可选）

```bash
# 面板 → 路由组 → 把 marvis/<模型> 加进去
magpie web                     # 打开面板
```

多账号：`magpie accounts add marvis` 再登一个。
启用/停用某个账号：面板「Marvis」页面该账号卡片右上角的 **启用 / 停用** 按钮（需 magpie 启动时的 `MAGPIE_WEB_KEY`）。

---

## 7. 日常维护

| 事项 | 说明 |
|---|---|
| 令牌 | QQ 30 天；**微信只有 2 小时**（上游 expires_in=7200）——插件到期前 5 分钟自动续期（`refresh`，成对轮换）。**同一账号只能一处持有**，两处会互相顶掉 |
| 额度 | 每号每天 1000 万**计费** token；缓存读取不计费，输入输出各五折 |
| uskey | 一张票只能用两次，插件每次请求现签 |
| 上游变更 | 协议一变就 403 4100404，提 issue |

---

## 故障对照

| 现象 | 先查 |
|---|---|
| 一发对话 `4100404` | 面板「Marvis」页面看：该账号是否在冷却、今日风控次数；QIMEI36 留空时会每请求新申请，可到页面填官方那枚；再看 maxRPM |
| 时好时坏 | 两台机器是不是填了同一个固定 QIMEI36（或都被风控） |
| `invalid_api_key` | `plugin-auth.json` 里有同名的旧条目，删掉多余的再重启 |
| 401 `登录态过期` | 别给 `/v1/chat/completions` 加 UAL 签名，那是 `/v3/*` 的事 |
| `exports no OpenCode plugin function` | 用 `.tgz` 装了，换 zip 解开的目录 |
| `sign-in gave no key` | 插件 authorize 没返回 `key`；本仓库已修，别自行改 |
| `502 context_overflow` | **正常**：上游拒收这一发，插件已交给宿主换下一个 provider |
| `400 max input token error` | 上游输入上限；插件的 0.2.67 起会翻成 502 并降级。若每个请求都 400，说明对话确实超长 |
