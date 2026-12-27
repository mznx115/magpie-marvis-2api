# 更新记录

## 0.5.7 — 2026-12-26

### 修 issue #34：流式请求被误标「换成了别的模型」（swapped）

症状：客户端（Codex / DSH）跑多轮后，面板显示「请求 DeepSeek-V4.1flash-1017 · 实际
deepseek-v4.1-flash-external」，routing 记录 100% 带 `swapped: true`。

三层原因，逐层修掉：

1. **只改了响应体，没改响应头**
   magpie 对 SSE 不解析 body，直接读 `x-marvis-actual-model` 跟请求名比。以前这个头透传
   上游原名 → 必标 swapped。现在头里放**展示名**，上游原名另放 `x-marvis-upstream-model`；
   真换模型（不同家族，如 `hunyuan-2.0-instruct` → `hy4-flash`）仍原样透传，信号不被抹掉。
2. **同族判定对展示名失效**
   `DeepSeek-V4.1flash-1017` 去尾缀是 `deepseek-v4.1flash`，线上 `deepseek-v4.1-flash-external`
   去尾缀是 `deepseek-v4.1-flash`，差一个连字符就不相等。现在比较前统一抹平 `-` `.` `_`。
3. **403 兜底重试成功后的"静默出口"**（真正的元凶）
   重试成功那条 `return retried` 既不改写、也不写头、也不打日志 —— 所以超长 system 的请求
   （先撞 403 内容过滤、再重试成功）会全部漏过修复，日志里也一条都看不到。
   现在抽出 `finalizeResponse()`，**所有成功出口都必须过它**（主路径 + 403 重试路径）。

### 可观测性（来自 issue 的建议）

- **403 重试成功**现在留一行 `[marvis] 403 重试成功 fallback=retried`（以前完全无痕）
- `[marvis] hdr {...}` **默认只在有意义时打**（上游落点与请求名不同）；要看全量设
  `MARVIS_DEBUG_HDR=1`
- 静默出口补 `[marvis] hdr skip: 拿不到模型名 wire=… upstream=…`

### 「Marvis」页面：后端模型探测

- **可选账号**：卡片右上角下拉列出 `plugin-auth.json` 里的全部 marvis 账号，
  选中即用该号探测（`GET /api/served?refresh=1&account=<key|openid>`）；换号后旧结果作废
- **「立即探测」= 探全部 23 个槽位**（约 15–25 秒）；后台 6 小时自动探测仍只探 DeepSeek 家族
- **「显示全部」纯显示开关**（列出没探到 / 无权限的模型），勾选不再触发探测

### 测试

213 pass / 0 fail（新增：403 重试成功也要写展示名；上游无头时也写展示名；真换模型不被掩盖）

## 0.5.6-alpha.4（= 0.5.6a4）— 2026-12-26（**临时测试包**）

### 「立即探测」= 探全部槽位；「显示全部」只管显示

之前只有勾了「显示全部（含无权限）」才会探全 23 个槽位，不勾就只探 DeepSeek 家族
（那是给后台 6 小时自动探测省请求用的默认值）。结果就是：换号后点「立即探测」，
只有 DeepSeek 那几行有结果，看着像"其他模型都不显示"。

- **手动「立即探测」→ 探全部槽位**（23 次小请求，约 15–25 秒）
- **后台 6 小时自动探测 → 仍只探 DeepSeek**（省请求）
- **「显示全部」现在纯显示开关**，勾/取消都不再触发探测，只切换「是否列出没探到/无权限的模型」
- **换账号后旧结果作废**：探测结果是「那个号」的视角，换号后不再拿上一个号的数据充数

## 0.5.6-alpha.3（= 0.5.6a3）— 2026-12-26（**临时测试包**）

### 「后端模型（实测）」可以选账号探测

之前探测固定用 `plugin-auth.json` 里**第一个** marvis 账号（不看是否启用、不看风控冷却），
结果只代表那一个号的视角。现在页面卡片右上角多了个**账号下拉**：

- 选项来自 `plugin-auth.json` 里的全部 marvis 账号（显示昵称）
- 选中后用该账号去探：`GET /api/served?refresh=1&account=<key|openid>`
- 切号会立刻重新探测；探测结果与缓存里都会记下用的是哪个号
- 默认仍是第一个账号（行为不变）

## 0.5.6-alpha.2（= 0.5.6a2，供 issue #34 测试）— 2026-12-26（**临时测试包**）

### 找到「不发头、不打日志」的两个出口，统一收尾

`[marvis] hdr` 一条都没有 ⇒ 那段代码根本没执行。真正的原因在这里：

1. **403 首行兜底重试成功后直接 `return retried`** —— 既不改写 body 里的 model，
   也不写 `x-marvis-actual-model`，更没有诊断日志。dsh 那批超长 system 的请求最容易走这条路。
2. **`!shownActual` 的静默出口**：`requestJson` 解析不出来（body 不是 JSON 字符串）时
   `wire` 为 null，最后直接 `return out`，同样什么都不写。

改法：把「回显展示名 + 写头 + 打日志」抽成 `finalizeResponse()`，**所有成功出口都必须过它**
（主路径 + 403 重试路径）；静默出口补一行 `[marvis] hdr skip: 拿不到模型名 …`。

回归测试 +1（403 兜底重试成功也要写头）→ 213 pass

## 0.5.6-alpha.1（= 0.5.6a，供 issue #34 测试）— 2026-12-26（**临时测试包，不是正式版**）

### 针对 issue #34 复查的补充修复

- **上游没回 `marvis-actual-model` 时，也写 `x-marvis-actual-model`（展示名）**
  0.5.6 只在「上游给了这个头」时才改写；如果上游没给，宿主会拿线上槽位名当"实际"，
  流式请求依旧被标 `swapped`（复查里 dsh 那 37 条就是这种）。
- 新增诊断日志（每条成功请求一行）：
  `[marvis] hdr {"wire":"…","upstream":"…","shown":"…","sameFamily":true,"streaming":true}`
  —— 用来判断宿主看到的到底是哪个名字；若这行里 `shown` 已是展示名而面板仍标 swapped，
  那问题在宿主侧（magpie 不看这个头），需要转上游仓库。
- 同族改写改用「**家族反查出来的展示名**」：有些槽位的展示名本身就是线上名
  （`deepseek-v4.1-flash-official`），照抄会让宿主以为换了模型
  → `deepseek-v4.1-flash-official` / `-external` 都映射回 `DeepSeek-V4.1flash-1017`
- 回归测试 +1（上游无头时头里仍是展示名）→ 212 pass

## 0.5.6 — 2026-12-26

### 修 issue #34：流式请求也会被标「实际 xxx」——响应头没跟着改写

0.5.4 只改了**响应体**里的 model 回显；而 magpie 对流式响应不解析 SSE，直接读
`x-marvis-actual-model` 跟请求的模型名比，名字不同就标 `swapped`。所以只要客户端带
`stream: true`（Codex、DSH 都是），面板永远显示「实际 deepseek-v4.1-flash-external」。

- `x-marvis-actual-model` 现在放**展示名**（同族时），宿主不会再标 swapped
- 上游原名另放 `x-marvis-upstream-model`，排查时仍能看到真实落点
- **真换了模型**（不属于同一家族，如 `hunyuan-2.0-instruct` → `hy4-flash`）仍然原样透传，信号不被掩盖

### 修 `sameModelFamily()` 对展示名失效

之前按「去尾缀后字符串相等」比较，展示名 `DeepSeek-V4.1flash-1017`（`V4.1flash` 没有连字符）
去尾缀得 `deepseek-v4.1flash`，线上 `deepseek-v4.1-flash-external` 得 `deepseek-v4.1-flash`，
两者不相等 → 同族判定失效，上游换个没见过的尾缀就会被误判成「换了模型」。

- 比较前统一抹平 `-` `.` `_`：`deepseekv41flash` == `deepseekv41flash` ✅
- `hy4` 与 `hy4-flash`、`hunyuan-2.0-instruct-*` 与 `hy4-flash` 仍判为**不同**（不同模型）
- 新增回归测试：同族改写 + 真换模型不被掩盖

## 0.5.5 — 2026-12-26

### 「Marvis」页面版式重做（桌面两列 / 手机单列不横滚）

- 桌面（≥1000px）两列错落排列，不再是一条长列表往下拉：
  · 左：① 账号与余量 → ④ 怎么拿到这枚 QIMEI36 → ⑥ 说明
  · 右：② 登录 / 添加账号 → ③ 全局 QIMEI36 → ⑤ 后端模型（实测）
  · 两列各自独立流动，不会因为对不齐而留出大片空白
- 手机（<1000px）仍是单列，顺序保持 ①→⑥；修掉页面可以左右滑动、左边文字被裁掉的问题
  （`html/body` 限宽 + 网格列 `minmax(0,1fr)` + 长串 `overflow-wrap:anywhere`）

### QIMEI36 卡片：明确提示「不推荐每请求新 QIMEI36」

- 橙色警示框：说明留空 / 打开「每请求新 QIMEI36（备用）」时，每个请求都会申请新设备指纹；
  这种做法**可能会**触发上游风控（4100404），反复触发有被判定为异常行为、进而账号被封禁的风险。
  （未进行实测，请自行判断；自行选择的后果由使用者承担，与本插件作者无关）
- 推荐做法写在旁边：用官方客户端那一枚，或用脚本从本机客户端读出，按账号保存
- 插件选项「每请求新 QIMEI36（备用）」的显示名补上「不建议开启」，默认仍是关闭

### 后端模型卡片

- 卡片挪到「怎么拿到这枚 QIMEI36」之后（不再占靠前的位置）
- 折叠：默认只列**探测到结果**的模型；探不到的（免费号无权限）收进「显示全部（含无权限）」
- 标签口径：DeepSeek 家族 **节点1**（与槽位同名）/ **节点2**（同族、别的节点）；
  其它模型 一致 / 不同模型
- 后端名以 `-official` / `-external` / `-h20` / `-volcengine` 结尾时附中文备注
  （官方通道 / 外部通道 / H20 机器 / 火山引擎节点）；`hy4-flash`、`HY-Vision-2.0-instruct`
  这类名字本身就是模型名的，不加备注

## 0.5.4 — 2026-12-26

### 修 issue #33：同族模型不再被误判成「换成别的模型」

上游对同一个模型会按后端节点返回不同尾缀（`-official` / `-external` / `-h20` / `-volcengine` …），
它们是**同一份模型跑在不同集群**，不是换了模型：

- `context.mjs` 新增 `modelFamily()` / `sameModelFamily()` / `KNOWN_MODEL_FAMILIES`；
  未知新尾缀（如 `-h200`）只要去掉最后一段仍是已知家族，也算同族
- loader 回显时把同族尾缀改写回请求的展示名 → 面板不再标 swapped（就是 issue #33 那条）
- 「实际落点」日志区分「同族」与「真不同」

### 新功能：「Marvis」页面显示后端实际模型名

- 新卡片**后端模型（实测）**：显示名 → 上游实际返回的模型名
  · DeepSeek 家族：**节点1**（同名）/ **节点2**（同族、别的节点）
  · 其它模型：一致 / 不同模型（落到别的模型时标红，如 `hunyuan-2.0-instruct → hy4-flash`）
  · 探不到的标「免费号无权限」，默认收起，勾「显示全部（含无权限）」才出现
  · 后端名以 `-official` / `-external` / `-h20` / `-volcengine` 结尾时附中文备注
    （官方通道 / 外部通道 / H20 机器 / 火山引擎节点），与「节点1 / 节点2」并存；
    认不出的后缀只在「同族不同名」时标「可能是新节点」，`hy4-flash`、`HY-Vision-2.0-instruct`
    这种名字本身就是模型名的不加备注
- **探测由插件自带**：并进 3439 页面服务（`GET /api/served`，`?refresh=1` 立即探、`&all=1` 探全部槽位），
  结果缓存 `marvis-served.json`，服务起来后**每 6 小时自动探一次**
- 也就是说：查「后端实际模型」这件事现在插件自己就能做，**不需要外部定时任务去改源码或重启 magpie**

### 提示：不推荐「每请求新 QIMEI36」

- 「Marvis」页面 QIMEI36 卡片、README 都加了醒目警示：留空 / 打开「每请求新 QIMEI36（备用）」时，
  每个请求都会申请新设备指纹，**更容易触发上游风控（4100404），反复触发有账号被封禁的风险**
- 推荐用官方客户端那一枚（或用脚本从本机读出来），按账号保存
- 明确写了免责：选择该模式产生的后果（含封号）由使用者自行承担，与本插件作者无关

## 未发版 · 文档与工具（2026-12-25）

### 恢复 README 的下载量折线图（不往 main 提交）

- `tools/stats_snapshot.py` 新增 `--chart-out <png>`：用 matplotlib 画「每日累计下载」折线图
- `stats.yml` 安装 matplotlib，把 `chart.png` 一起写进 **`stats` 分支**
- README 用 `<img src="https://raw.githubusercontent.com/.../stats/stats/chart.png">` 直接引用 —— 图每天更新，主分支零提交
- 徽章（总下载 / 安装包 / Star）保留

## 0.5.3 — 2026-12-25

### 修：插件升级后打开页面偶发「127.0.0.1 拒绝连接」

- 原因：升级/宿主重启时插件进程会重启，本地页面服务（3439）有几秒空窗；带路页立刻整页跳转正好撞上，
  浏览器错误页不会执行我们的脚本，只能手动刷新
- `page/boot.js`：首跳延迟 1.2s，重试窗口从 20×1.5s 拉到 40×1.5s（60s），并在页面上提示"若停在这里，刷新页面即可"
- 服务端端口占用重试保持 12×1.5s 不变

## 0.5.2 — 2026-12-25

### 修 issue #32：403「非法请求」的可定位性与重试语义

- 403 content_filtered 的错误文案现在带 **上游原文**（body 前 200 字）和 **兜底状态**：`not_applicable` / `retried` / `retried_still_blocked`
- 兜底改写覆盖 **`developer` 角色**（codex 等客户端用这个角色，之前静默 no-op）；`instructions` / Anthropic `system` 原有覆盖不变
- **同签名 60 秒短路**：同一份请求体被判过 403 后，60 秒内再来直接本地回 403，不再打上游（治理"同一份内容重打 33 次"）
- 新环境变量 `MARVIS_403_RETRYABLE=1`：把这类 403 当临时状态回 **429 + Retry-After: 60**，客户端会退避重试而不是把整轮对话判死（默认关，保持原行为）
- 403 时向上游日志打一行 `[marvis] 403 非法请求 fallback=… body=…`（同签名 60 秒一次），方便对上游原文

### 修 issue #31：下载量快照不再往 main 提交

- `stats.yml` 改为 **只写 `stats` 分支**（`history.json` / `summary.json` / `README.md`），main 不再产生快照提交 → 不再触发插件更新提醒
- README 的下载统计改成 **shields 动态徽章**（读 `stats` 分支的 `summary.json`）+ 指向 stats 分支明细，主文档不再需要每日更新

## 0.5.1 — 2026-12-24

### 修：账号顺序跟随 magpie 的「主要账号」

- `accountsPayload()` 排序：在供应商页点「设为主要」的账号（`logins.json` 的 `first: true`）永远排第一个，
  其余再按 `order`（0.5.0 只按 order 排，把主要账号设成别的号后页面不会把它挪到第一位）— issue #30 相关体验

### 修：「账号 QIMEI36」二级弹窗的关闭歧义（issue #30）

- 弹窗按钮「取消」改名「**关闭**」
- 「保存」「清空（跟随全局）」成功后 0.5 秒自动关闭弹窗（之前设置完只能点「取消」才关，歧义）

## 0.5.0 — 2026-12-24

> **本次发布 = 自 v0.4.17 起的全部变更（0.4.18 → 0.4.26 一次发出）**。
> 对应 issue：**#27**（按账号单独设 QIMEI36）、**#28**（微信令牌有效期提示）。

### 新功能：「Marvis」页面支持 QIMEI36 按账号单独设置（issue #27）

- 存储 `marvis-qimei36.json` 增 `byOpenid: { <openid>: <qimei> }`；旧文件照读
- `fixedQimei36(openid)` 优先级：**账号单独 > 面板全局 > 空（每请求新申请）**；`pairOf()` 从 bus_info 的 `originOpenID` 取账号
- `POST /api/qimei` 带 `openid` = 设该账号单独一枚（空串 = 清除跟随全局）；`GET /api/accounts` 每账号带 `openid` / `qimei36`（生效值）/ `qimei36Own`
- 页面：顶部保留**全局 QIMEI36** 输入框（标注「全局默认」）；每个账号卡片加「QIMEI36：… [设置 QIMEI36]」→
  **二级弹窗**填该账号自己的（含「从本机 Marvis 客户端读取」、清空跟随全局）；「当前生效」栏**逐账号列出**
- 去掉 `MARVIS_QIMEI36` 环境变量（0.4.22）：全局 / 按账号 / 留空随机三选一就够了；`GET /api/qimei` 不再返回 `env`

### 新功能：页面按平台显示（Linux 服务器 vs Windows）

- `GET /api/qimei` 增 `platform`；非 Windows 隐藏「从本机 Marvis 客户端读取」「从本机 Marvis 客户端导入登录态」按钮，
  提示改为「在自己的 Windows 电脑跑下方脚本取 QIMEI36」「登录用供应商页 QQ / 微信 登录（粘贴回调地址）」
- Windows 保持原样；页面文案整体自检一轮（「总可用」口径与卡片一致 = total − 本地 tokens、上面/下面、说明措辞等）

### 新功能：额度 / 请求次数本地实时统计

- `stats.tokens` = 今日**未命中缓存**的计费量 **round((in + out) / 2)**（`cache_read` 命中不计，只计 2xx；实测与钱包 used 增量吻合）
- `usage.jsonl` 改**增量读**（只读新追加字节），同时统计 calls / ok / risk / other
- 钱包 `/v3/marvis_get_wallet` 改为 **60 秒** 打一次只做校正（`usage.at` 为校正时间）
- 页面自动刷新 **1 秒**，且仅当页面在 magpie 里处于可见状态（`magpie.onVisibility` + `document.visibilityState`）才轮询，
  切到其他页面/标签即停；去掉「刷新」按钮（不再闪）；「更新于」只精确到分钟

### 新功能 / 改进：从本机官方 Marvis 客户端读取（Windows）

- **路径自动发现**（0.4.18）：`%APPDATA%` / `%LOCALAPPDATA%\Tencent\Marvis` → 卸载注册表项 Marvis 安装目录 →
  各盘常见目录 → `MARVIS_CLIENT_DIR`；扫描限定文件类型/跳过 `models` `sandbox` `win32-native` 等大目录
- **内存扫描提速**（0.4.19）：C# 扫描改为 ASCII 字节预筛（命中才 UTF8 解码）→ 导入登录态从 ~60s 降到 ~8s，CPU 不再打满
- 取 QIMEI36 脚本 `scripts/get-official-qimei.ps1`：
  · 同样自动发现安装/数据目录；修复引号语法 bug
  · **Release 单独附件**（`get-official-qimei.ps1`）+ zip 里也有 `scripts/`（0.4.20）
  · 页面 / README 改成可直接复制的下载命令（raw.githubusercontent / jsdelivr），magpie 装在服务器上的人在自己 Windows 上跑
- 页面「从本机读取」候选点击即填入并**保存**；账号弹窗也可用

### 修复

- 「Marvis」页面的**账号顺序跟随 magpie 供应商页**（按 `logins.json` 的 `order` 排序，在供应商页调顺序后页面同步；
  原来固定按「启用优先」排）
- 微信登录令牌 2 小时是**上游本身**（`expires_in=7200`，QQ 30 天），到期前 5 分钟自动续期；
  页面不再黄色吓人提示「即将到期」，改为中性「微信令牌剩 X 小时 Y 分 · 到期前自动续期」，过期才标红（issue #28）
- （0.4.24 前的口径错误一并修正到 `(in+out)/2`）

### 文档

- README：新增「面板里的『Marvis』页面」一节；设备指纹流程按 0.4.10→0.5.0 重写（固定/按账号/每请求新申请）；
  快速开始版本号改 0.5.0
- `docs/uskey-service.md` **重写**：出票已内置（纯 JS，无需部署桥）；3439 `/uskey` 兼容端点；`examples/uskey-service/` 仅参考
- `docs/install.md` / `DEPLOY-WITH-AI.md`：版本 0.5.0；页面（启停/额度/按账号 QIMEI/导入登录态）说明；微信令牌说明；故障对照更新

### 测试

- 208 pass / 0 fail（新增 `tests/qimei-per-account.test.mjs`），`scripts/check.mjs` 42 通过

## 0.4.25 — 2026-12-24

### 页面按平台显示 + 文案自检修正

- `GET /api/qimei` 增 `platform: process.platform`；页面据此处理 Windows-only 功能：
  · 非 Windows（magpie 装在 Linux/服务器）：隐藏「从本机 Marvis 客户端读取」「从本机 Marvis 客户端导入登录态」按钮
    （含账号 QIMEI 弹窗里的「从本机读取」）；提示改为「请在自己 Windows 电脑上用下方脚本取」「登录用供应商页的
    QQ / 微信 登录（粘贴回调地址）」，登录步骤 2 的文案也随之切换
  · Windows：保持原样
- 文案自检修正：
  · 「全局默认…」里「下面账号卡片」→「上面账号卡片」（账号卡片在 QIMEI 卡片上方）
  · 汇总「总可用」改用与卡片一致的本地 tokens 口径（`total − stats.tokens`），不再用钱包 avail（两处数字会不一致）
  · 说明 bullets 补：全局是默认值、单账号设置优先；「新申请的 qimei 复用 1~3 次」措辞改准；插件开关位置写全
- README / docs/install.md 补「服务器用户」路径说明
- 测试 208 pass / check 42

## 0.4.24 — 2026-12-24

### 额度 / 请求次数改本地实时统计（不再轮询钱包上游）

- `stats` 增 `tokens`：今日未命中缓存的 token 计费量 = **round((in + out) / 2)**，`cache_read` 命中不计，只计 2xx
  —— 实测钱包 used 增量：41+16 → 29；48+300 → 174，与公式一致（之前按 in+out 算会多一倍）
  增量读 `usage.jsonl`，同时统计 calls/ok/risk/other
- 钱包 `/v3/marvis_get_wallet` 改为 **60 秒** 打一次（之前 9 秒），只用来校正 total/可用
- 页面：
  · 进度条 /「已用 · 可用」用本地实时 tokens（`total` 来自钱包）；去掉「本地实时 / 钱包校正」小字行
  · 去掉「刷新」按钮（自动刷新已覆盖，按钮每秒禁用/启用会闪）；更新于只精确到分钟（HH:MM）
  · 自动刷新 **1 秒**，仅当页面在 magpie 里可见（`magpie.onVisibility` + `document.visibilityState`）才轮询；
    切到别的页面/标签即停止
- 测试 208 pass / check 42

## 0.4.23 — 2026-12-24

### 页面：全局 QIMEI 文案写清 + 自动刷新

- 标题改「全局 QIMEI36（设备指纹）」；提示改为「**全局默认**：填了 → 没有单独设置的账号每个请求都用这一枚；留空 → 每请求新申请；
  单账号单独一枚 → 点账号卡片里的『设置 QIMEI36』」；placeholder 也标「（全局默认）」
- 自动刷新：页面可见时每 **10 秒**拉一次 `/api/accounts`（额度 / 今日成功·风控次数 / 冷却）；切回标签页也会立即刷；
  标题旁显示「更新于 HH:MM:SS」
- 服务端为轮询减负：钱包结果缓存 9 秒（`walletCache`）；`usage.jsonl` 今日统计改**增量读**（只读新追加字节）
- 测试 208 pass / check 42

## 0.4.22 — 2026-12-24

### 去掉 `MARVIS_QIMEI36` 环境变量（用不到了：全局 / 按账号 / 随机三选一）

- `fixedQimei36(openid)` 只认：账号单独设置（byOpenid）> 面板保存的全局 > 空（每请求新申请）
- `GET /api/qimei` 返回只剩 `{ saved, effective }`（去掉 `env`）
- 页面「说明」里的环境变量那条删掉；README / docs/install.md 同步（规则表改为：账号单独 / 全局 / 留空随机 / qimei_fresh 开关）
- 测试：fixed-qimei 改用临时配置文件；per-account 测试去掉 env 用例（208 pass）

## 0.4.21 — 2026-12-24

### QIMEI36 支持按账号单独设置（issue #27）

- 存储 `marvis-qimei36.json` 增 `byOpenid: { <openid>: <qimei> }`；旧文件（只有全局 qimei36）照读
- `fixedQimei36(openid)` 顺序：**账号级** > 环境变量 `MARVIS_QIMEI36` > 全局默认 > 空（每请求新申请）；
  `pairOf()` 从 bus_info 的 `originOpenID` 取 openid
- 服务：`POST /api/qimei` 带 `openid` = 设该账号单独的 qimei（空串 = 清除、跟随全局）；
  `GET /api/accounts` 每账号带 `openid`、`qimei36`（生效值）、`qimei36Own`（是否单独设置）
- 页面：
  · 顶部保留**全局 QIMEI36** 输入框（不变）
  · 每个账号卡片加「QIMEI36：… [设置 QIMEI36]」——点开**二级弹窗**填该账号自己的（含「从本机 Marvis 客户端读取」、清空跟随全局）
  · 「当前生效」栏改成**逐账号列出**：每行显示该账号用的 qimei（单独设置 / 跟随全局 / 每请求新申请）
- 测试：新增 tests/qimei-per-account.test.mjs（4 条）；208 pass

## 0.4.20 — 2026-12-24

### 取 QIMEI36 的脚本：给「magpie 装在服务器上」的人也能拿到

- Release 工作流把 `scripts/get-official-qimei.ps1` 作为**单独附件**上传（`get-official-qimei.ps1`），也在 Release 的 zip 里
- 页面「怎么拿到这枚 QIMEI36？」与 README 改成可直接复制的下载+运行命令（raw.githubusercontent / jsdelivr 镜像），
  并注明脚本不依赖 magpie —— magpie 在服务器上的人在自己的 Windows 电脑上跑就行
- 脚本本身自动发现客户端位置（AppData / 注册表安装目录 / 各盘常见目录）

## 0.4.19 — 2026-12-24

### 导入登录态：内存扫描大幅提速（页面不再看起来卡死/圆圈不转）

- 原 Scan() 对**每个可读内存区**都 `Encoding.UTF8.GetString` 整个区段再 IndexOf → 扫 6 个 Marvis 进程要 ~1 分钟、
  单核机 CPU 打满（浏览器动画/圈圈都卡住）
- 改为先在原始字节里找 ASCII needle（`accesstoken=` / `accessToken`），命中才解码 → 非命中区段零分配零解码，几个数量级提速

## 0.4.18 — 2026-12-24

### 本机读取：路径自动发现（不再写死 C 盘默认安装位置）

- `qimei-service.scanOfficialQimei()` 扫描根目录改为自动发现：
  `%APPDATA%\Tencent\Marvis` / `%LOCALAPPDATA%\Tencent\Marvis` → 卸载注册表项里的 Marvis 安装目录
  （HKLM/HKCU Uninstall，取 InstallLocation/DisplayIcon/UninstallString 的 exe 上级目录，只保留路径含 Marvis 的）
  → 各固定盘常见目录（`X:\Program Files\Tencent\Marvis`、`Program Files (x86)`、`X:\Tencent\Marvis` 等）
  → `MARVIS_CLIENT_DIR`（手工指定）
- `scripts/get-official-qimei.ps1` 同样自动发现；返回里 `roots` 会列出实际扫了哪些目录（排查用）
- 从本机导入登录态（读进程内存）本来就是按**进程名**（tasklist）+ 注册表 svid，不看安装路径，装 D 盘也能用

## 0.4.17 — 2026-12-24

### 页面细节：导入状态自动收尾、候选 QIMEI 点击即保存、Windows-only 备注

- 「从本机 Marvis 客户端读取」找到候选项后，**点一下就填入并保存**（以前只填入、还要再点保存）
- QIMEI36 卡片加备注：该按钮**仅限 Windows**（本机需安装并登录过官方 Marvis 客户端）
- 导入登录态：成功后「导入成功：<账号名>」会自动替换掉「正在读取…」（每 3 秒刷账号列表，发现新账号即停止）；
  耗时提示改成「约 1 分钟（要扫本机 Marvis 进程内存；期间页面可继续用）」；超 2 分钟给提示

## 0.4.16 — 2026-12-24

### 修 Windows 上页面读不到 magpie 配置 + 导入后自动刷新

- `fingerprint.configDir()`：`HOME` 不存在时用 `os.homedir()`（Windows 没有 HOME → 之前落到 `/root/.config/magpie`，
  页面「账号与余量」空、保存的 QIMEI36 也写到错位置）
- 页面上点「从本机 Marvis 客户端导入登录态」返回 waiting 后，每 3 秒自动刷新账号列表（最多 40 次 / 2 分钟）

## 0.4.15 — 2026-12-24

### 修：Windows「从本机 Marvis 客户端导入登录态」时插件服务(3439)失联

- `desktop.mjs` 读进程内存的 PowerShell 由 `execFileSync`（同步）改为**异步 `execFile`**
  —— 之前它会阻塞整个插件宿主（magpie-bun 同进程里挂着 3439 页面服务），扫描 7 个 Marvis 进程时
  页面请求全部卡死 / `context canceled`；改异步后事件循环不被卡住，页面可继续用
- `findPids()` / `desktopAvailable()` 同步改异步（`tasklist` 也用异步 execFile）

## 0.4.14 — 2026-12-23

> **本次发布 = 自 v0.3.22 起的全部变更（0.3.23 → 0.4.14 一次发出）**，并合并了社区 PR #22。逐版本明细见下方 0.3.23~0.4.13 各节。

### 修复（社区 PR #22，@pawamamama）：「从本机 Marvis 导入」适配客户端 1.60.38

- `findPids()`：`tasklist /FO CSV` 改为**逐行解析**（原全局正则会跨行把 `"Console","1"` 的会话号 1 当成 PID，多抓出 9 个假 PID）；
  进程名表补 `MarvisHost.exe` / `sandbox_launcher.exe`
- `parseLoginState()`：`openid=` / `accesstoken=` / `refreshtoken=` 之间**允许夹其它 cookie**（1.60.38 内存里夹着 nickname / head_img_url 等）；
  无 `refreshtoken` 也认；`logintype` 单独匹配（缺省按 QQ）
- `memGuid` 正则里的字面退格字符 `\x08` 改为单词边界 `\b`（原来永远匹配不到 guid）
- 文档补：客户端 1.60.38 起由 LocalSystem 服务 `MarvisSvr` 拉起，需**管理员身份**运行 `magpie plugin login`
- 新增 `tests/desktop-import.test.mjs`（9 条离线测试）

### 风控 4100404：两个根因都修了（0.4.3 / 0.4.4）

- **uskey 524（v2）被上游拒**（0.4.3）：实测「官方 524 票 + 官方设备 = 200；同设备换我们签的 524 票 = 4100404；换回 504 票 = 200」。
  `mintUskey()` 默认改回 504（v1）；`bus_info` 空字段要省略；0.4.5 把 524 的 v2 代码整个删掉（不再保留实验版）
- **qimei36 复用 1~2 次即被拦**（0.4.4）：上游新规「qimei 刚申请就要用上」→ 改为**每请求现申请一枚新 qimei36**
  （随机 MAC → generateQimei → mintUskey），不再按账号缓存设备；实测连续 5 次全 200
- 0.4.1 修：并发 4100404 时同一账号一秒内换多台设备的竞态（per-openid 单飞）
- 0.4.2：**不再自动换设备**（只记本地冷却：10/20/40/80/120 分钟梯子，见 0.3.19/0.3.20/0.3.21/0.3.22 既有行为）
- 0.3.23：兜底首行 `FALLBACK_FIRST_LINE` 改成官方客户端原文（`你是功能强大的 AI 助手，名字叫 Marvis（马维斯）。…`），
  对齐官方抓包的请求头/MarvisExt（0.3.20）、Accept-Encoding（0.3.21/0.3.22）

### 设备指纹：可固定官方 QIMEI36，或每请求新申请（0.4.6 / 0.4.7 / 0.4.8）

- 新环境变量 `MARVIS_QIMEI36=<36位hex>`：填了每个请求都用这枚（uskey 仍每请求现签）；不填照旧每请求新申请
- 新插件选项 `qimei_fresh`（「每请求新 QIMEI36（备用）」，默认关）：开 = 强制每请求新申请（忽略固定值）
- 新脚本 `scripts/get-official-qimei.ps1`：从官方客户端 `%APPDATA%\Tencent\Marvis\db\bc_0WIN06Y06DKV1IUQ_0e.db*` /
  Cookies 读它用的 qimei36（FileShare.ReadWrite，客户端占用时也能读）

### 新增页面「Marvis」（magpie.page，本地服务 127.0.0.1:3439）

- **0.4.8** 页面上线（`page/` + `src/ui/qimei-service.mjs`）：大输入框填 QIMEI36 / 保存 / 清空 / 当前生效状态 + 完整说明；
  同时**撤掉用量卡片上的「更换 QIMEI36」按钮**（`auth.action` 相关代码删掉）
- **0.4.9** 页面改名「Marvis」；新增 **账号与余量**（读 `plugin-auth.json`/`logins.json` + 上游钱包 `/v3/marvis_get_wallet`）
  与「登录 / 添加账号」指引
- **0.4.10** UI 重做：白底渐变光晕 + 磨砂玻璃卡片 + 每账号一张独立卡片 + 标题下汇总（账号数/总额度/总可用）+ 不再显示 openid；
  「打开供应商页」按钮因 magpie 桥只允许外链改为清晰步骤说明
- **0.4.11** 一键从本机官方客户端读 QIMEI36：按钮「从本机 Marvis 客户端读取」→ `POST /api/qimei/from-official`
  （扫描 `%APPDATA%\Tencent\Marvis` 的 beacon db / Cookies → 候选列表点选填入）
- **0.4.12** 账号卡片：**启用/停用**按钮（经 magpie `POST /api/login/on|off`，需 `MAGPIE_WEB_KEY`）、
  **令牌到期倒计时**（<3 天标黄、过期标红）、**今日请求统计**（calls/成功/风控/其它，读 `usage.jsonl`）、
  **4100404 冷却剩余分钟**（读 `marvis-risk-cooldown.json`）
- **0.4.13 / 0.4.14** 一键从本机 Marvis 客户端**导入登录态**（Windows）：`POST /api/import-desktop` →
  magpie `POST /api/plugin-signin`（Method 2）并轮询 `GET api/signin/<id>` 直到 done/failed

### 出票全部内置（0.4.10）

- 插件走**本地 JS 现申请**（`freshDevicePair`：generateQimei + mintUskey），不再需要 4617 Python 出票桥
- 3439 服务顺带提供兼容端点 `POST /uskey` + `GET /health`（形状同旧桥）
- `pairOf()` 顺序：固定设备（面板 / 环境变量）→ 本地现申请 → 出票桥（仅显式设了 `MARVIS_USKEY_URL` 才兜底）

### 模型目录（0.4.0，不兼容变更）

- 关闭 6 个「免费号无权限」（上游 4130001）槽位：`claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` /
  `gpt-5.4` / `glm-5v-turbo-thinking` / `memory-compress` → **对外 17 个模型**（原 23）；残留路由本地 404 不出网
- 测试：204 pass / 0 fail；`scripts/check.mjs` 42 通过

## 0.4.13 — 2026-12-23

### 「Marvis」页面：一键从本机 Marvis 客户端导入登录态（Windows）

- 新 `POST /api/import-desktop`：走 magpie 自己的 `/api/plugin-signin`（`{Provider:"marvis", Method:2}` = 「从本机 Marvis 导入」）
- 登录 / 添加账号卡片加按钮「从本机 Marvis 客户端导入登录态」（仅 Windows；1.60.38+ 需管理员运行 magpie）

## 0.4.12 — 2026-12-23

### 「Marvis」页面：账号启用/停用 + 令牌到期倒计时 + 今日请求统计 + 风控冷却剩余

- 服务 `GET /api/accounts` 增字段：`expiresInMs`、`stats`（今日 calls/ok/risk/other，读 `<config>/usage.jsonl`）、
  `cooldown`（读 `marvis-risk-cooldown.json` 的 until → leftMs/step）；按「启用在前」排序
- 新 `POST /api/account/toggle {user, on}`：经 magpie 面板 API `POST /api/login/on|off`（`MAGPIE_WEB_KEY` 换 cookie；
  地址 `MARVIS_PANEL_URL` 默认 `http://127.0.0.1:3424`）
- 页面：每张账号卡片加「启用 / 停用」小按钮；令牌到期显示「剩 N 天」（<3 天标黄「即将到期」，过期标红）；
  今日请求统计一行；风控冷却显示红色标签「风控冷却 · 剩 N 分钟」

## 0.4.11 — 2026-12-23

### 「Marvis」页面：一键从本机官方客户端读取 QIMEI36

- 3439 服务新 `POST /api/qimei/from-official`：扫描 `%APPDATA%\Tencent\Marvis`（以及 `MARVIS_CLIENT_DIR`）
  —— beacon db（`bc_*.db*` 里的 `"q36"` / `"A153"`）和 Cookies（`qimei36=`）→ 返回候选 qimei36 列表 + 来源文件
  （与 `scripts/get-official-qimei.ps1` 同一套办法；扫描在服务端 fs 直读，被客户端占用的文件 Node 也能共享读）
- 页面 QIMEI36 卡片加按钮「从本机 Marvis 客户端读取」：点一下扫描，候选项列出来、点一枚即填入输入框，再点保存生效
- 找不到时提示：先安装并登录过官方 Marvis 客户端（Windows），或到有客户端的机器上跑脚本

## 0.4.10 — 2026-12-23

### 出票并进 3439 服务 + 页面重做（白底磨砂玻璃 / 每账号卡片 / 汇总 / 去 openid / 修供应商按钮）

- **出票桥并入**：插件 0.4.10 起走**本地 JS 现申请**（`freshDevicePair`: 随机 MAC → generateQimei → mintUskey）
  不再依赖 4617 python 桥；3439 页面服务新增 `POST /uskey`（与旧桥同形状）+ `GET /health`
  `pairOf()` 顺序：固定设备（面板/环境变量）→ 本地现申请 → 出票桥（仅当显式设了 MARVIS_USKEY_URL 才兜底）
- 页面 UI 重做：白底 + 渐变光晕；卡片改磨砂玻璃（backdrop-filter）；去掉外层大卡片，每块独立；
  **每个账号一张独立卡片**（名称 / 启用标签 / 登录类型 / 令牌到期 / 进度条 / 已用·可用·冻结）
  标题栏下加**汇总**：账号数 · 总额度 · 总可用
  不再显示 openid
  「登录 / 添加账号」不再放按钮（magpie 的 `magpie.open()` 只允许**外链** http(s)，同源 `/?view=providers` 会被拒；
  sandbox iframe 里 `window.open`/`location.href` 也跳不了）→ 改成清晰的步骤说明（点左侧「供应商」→ marvis → 账号 → 添加账号）
  顺手修掉 sandbox 里 `location.origin === "null"` 导致链接拼坏的问题
- 测试 195 pass / check 42

## 0.4.9 — 2026-12-23

### 页面改名「Marvis」；账号与余量搬到页面里（QIMEI36 输入仍在此页）

- `magpie.page` 标题「Marvis QIMEI36」→「Marvis」（page/index.html、page/ui.html 标题同改）
- 新 `GET /api/accounts`（qimei-service）：读 magpie `plugin-auth.json` / `logins.json` 的 marvis 账号 +
  上游钱包 `/v3/marvis_get_wallet` → 昵称、启用状态、登录类型、令牌到期、已用/总量/可用/冻结
- 页面新增「账号与余量」卡片（每账号一条：进度条 + 数字 + 刷新按钮）、「登录 / 添加账号」卡片
  （说明 + 打开 magpie 供应商页的按钮 + `magpie plugin login marvis` 命令提示）
- 账号登录仍在 magpie 供应商页进行；额度两边都显示（magpie 的用量卡片照旧）
- 文档：README / docs/install.md 里的页面名字改「Marvis」并说明页内含账号与余量

## 0.4.8 — 2026-12-23

### 新增「Marvis QIMEI36」页面（输入框填固定 QIMEI36）+ 撤掉用量卡片按钮

- 新 `magpie.page`（侧栏 **「Marvis QIMEI36」**，`page/index.html` 带路页 → `page/ui.html`）：
  大输入框（占位提示写清楚）+ 保存/清空 + 当前生效状态 + 完整说明（怎么从官方客户端取）
  · 本地服务 `src/ui/qimei-service.mjs`（127.0.0.1:3439，`GET/POST /api/qimei`），
    存 `<magpie 配置目录>/marvis-qimei36.json`；测试环境（NODE_TEST_CONTEXT）不起监听、`server.unref()`
- 生效规则：输入框填了 → 用这枚；留空 → 每请求申请一枚新 qimei36；
  环境变量 `MARVIS_QIMEI36` 优先于输入框；插件选项「每请求新 QIMEI36（备用）」（`qimei_fresh`）
  默认关，打开 = 强制每请求新申请（忽略固定值）
- **撤掉用量卡片的「更换 QIMEI36」按钮**（`auth.action`）。删 `src/hooks/action.mjs` /
  `usage()` 的 `actions` / `rotateQimeiNow` / `rotateInFlight` / `marvis-qimei-cache.json` 读写；
  4100404 文案改为指向「Marvis QIMEI36」页面
- 测试：删 action-hook / rotate-dedupe 测试；新增 fixed-qimei 文件/环境变量/fresh 用例（195 pass）
- 文档：README「设备指纹（qimei36）」重写为「面板里填一枚，或留空每请求新申请」；docs/install.md 同步

## 0.4.7 — 2026-12-23

### 插件开关 + 取官方 qimei36 的脚本与文档

- 新插件选项 `qimei_fresh`（中文 label「每请求新 QIMEI36（备用）」，默认关）：
  开 = 忽略固定设备，每请求新申请 qimei36（0.4.4 的备用方案）；关 = 用 `MARVIS_QIMEI36`，没设自动回落到 fresh
- `llmHeaders` → `pairOf(busInfo, guid, { fresh })` 透传开关
- 新脚本 `scripts/get-official-qimei.ps1`（纯英文、FileShare.ReadWrite 读被占用的 beacon db）：
  从官方客户端 `%APPDATA%\Tencent\Marvis\db\bc_0WIN06Y06DKV1IUQ_0e.db*` / Cookies 里取 qimei36
- 文档：README 新增「设备指纹（qimei36）怎么来」——固定设备的获取步骤（脚本 / 手动 / 环境变量）、
  两种模式说明、开关表；docs/install.md 同步；「更换 QIMEI36」按钮段改成「= 清本地冷却」

## 0.4.6 — 2026-12-23

### 支持固定设备：`MARVIS_QIMEI36`（官方客户端提取的 qimei 长期可信）

- 新 `fixedQimei36()`：读环境变量 `MARVIS_QIMEI36`（36 位 hex）；设了 `pairOf()` 就直接用它，
  uskey 仍按每次请求的 bus_info 现签（不发新的 qimei）
- 未设 → 仍走 0.4.4 的「每请求 fresh 新 qimei」路径（保留），再兜底本地生成
- 背景：实测官方 qimei（官方客户端签的）可长期多次复用（换账号/HK 出口 10+ 次全 200）；
  我们新申请的 qimei 只能 1~3 次 → 想稳定就填官方那枚
- 文档：README「uskey 的长度」段补 `MARVIS_QIMEI36` 说明
- 测试：tests/fixed-qimei.test.mjs（固定设备优先 / uskey 每次不同 / 未设不返回固定）

## 0.4.5 — 2026-12-23

### 撤掉 524（v2）uskey 实验版 —— 只保留 504（v1）

- 删 `src/marvis/local-uskey.mjs` 的 v2 全部代码（buildWeekJsonV2 / buildTlvV2 / buildStreamV2 / mintUskeyV2）；
  `mintUskey()` 只剩 v1
- 删 Python 侧 `mint_uskey_v2` / `build_tlv_v2` 等（examples/uskey-service/uskey_local.py）；
  `uskey_service.py` 去掉 `MARVIS_USKEY_V1` 开关，固定 `mint_uskey(short=False)`
- 测试：删 tests/uskey-v2.test.mjs，新增 tests/uskey-v1.test.mjs（504 / 无 mintUskeyV2 / selftest）
- 文档：README、docs/uskey-service.md 去掉 v2/524 说法

## 0.4.4 — 2026-12-23

### 每个请求现申请一枚新 qimei36（不再按账号缓存设备）

- 2026-12-23 上游新规：**qimei36「刚申请就要用上」** —— 同一枚 qimei 复用 1~2 次后回 4100404
  （实测：每请求新 qimei 连打 5 次全 200；同一枚打第 2~3 次被拦；官方设备除外）
- `fingerprint.pairOf()` 重写：每次请求 → 出票桥 `fresh:true` 现生成一台新设备（不落盘）
  → 桥不可用时本地随机 MAC 现申请；不再读/写 `marvis-qimei-cache.json` 做请求设备
- `uskey-service.fetchPair(..., {fresh:true})` 传 `fresh` 字段给桥；
  `uskey-bridge.py` / `examples/uskey_service.py` 支持 `fresh`（随机 MAC → synth_qimei → 当次出票，不写 devices 表）
- 出票桥仍默认 504（v1）uskey

## 0.4.3 — 2026-12-23

### 默认 uskey 切回 504（v1）—— 我们签的 524（v2）会被上游 4100404

- 实测（官方抓包对照，2026-12-23 21:xx）：
  · 官方 524 票 + 官方设备 → 200
  · 同一台设备把 uskey 换成我们 mint 的 524 票 → 4100404（换回 504 票 → 200）
  · 原因：v2 TLV 里 dev18 / head4 / tail8 不是随机字节，服务端校验（单独改任一个 → 4100404）；算法尚未还原
- `mintUskey()` 默认回 `mintUskeyV1`（504）；`opts.v2 === true` 才走 `mintUskeyV2`
- `examples/uskey-service/uskey_service.py`：`MARVIS_USKEY_V1` 默认开（`=0` 才切 524）
- `bus_info` 规则修正：**空字段要省略**（官方 8 条 chat 样本里 conv/resp 都为空的那条，bus_info 没有 marvisConversationID/marvisResponseID 两段）—— 文档/注释已写
- 测试：uskey-v2 断言改（默认 504 / opts.v2 出 524）

## 0.4.2 — 2026-12-23

### 不再自动换设备；改成账号卡片上的「更换 QIMEI36」按钮

- `loader`：4100404 只记本地冷却（10/20/40/80/120 梯子不变），**不再调用自动换设备**；成功应答只清冷却
- 删除 `noteRiskBlocked` / `rotationDue` / `clearRiskBlocked` 与 `marvis-risk-rotate.json` 状态读写
  （2026-12-23 19:41 实测：三账号冷却中被并发打时自动换设备，同一秒换 4 台还是被拦 → 该由人决定）
- 新 `rotateQimeiNow(openid)`：随机 MAC → `generateQimei` → 写 `marvis-qimei-cache.json` → 清该账号本地冷却；
  per-openid 单飞（连点/并发只换 1 台）；失败返回 `{rotated:false, error}`
- 新 `auth.action`（`src/hooks/action.mjs`）+ `usage()` 的 `actions`（仅 `ctx.magpie.cardActions === true` 时带）：
  账号卡片上 1 个按钮「更换 QIMEI36」，带二次确认
- 测试：新增 `tests/action-hook.test.mjs`（5 条）；`tests/rotate-dedupe.test.mjs` 重写为 `rotateQimeiNow`
  （6 条：单飞 / 写缓存 / 清冷却 / 失败 / 多账号）；删除 `tests/fingerprint-rotate.test.mjs`

## 0.4.1 — 2026-12-23

### 修：并发 4100404 同一账号一秒内换多台设备

- `noteRiskBlocked` 加 per-openid 单飞（in-flight Map）：并发的多个 4100404 共用同一次换设备，不再各自 `generateQimei`
  （0.4.0 现场：19:41:12 同一秒每个账号打出 4 行「换了一台虚拟设备」，后写覆盖前写，只剩最后 1 台）
- 测试：新增 `tests/rotate-dedupe.test.mjs`（并发 4 次只发起 1 次 generateQimei；串行可再进；不同 openid 互不阻塞）

## 0.4.0 — 2026-12-23

### 关闭 6 个「免费号无权限」槽位（上游 4130001）

- `UNAVAILABLE_MODEL_IDS` 加入 `claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` / `gpt-5.4` / `glm-5v-turbo-thinking` / `memory-compress`
- `staticModels()` / `providerModels()` 不再声明这 6 个（对外 17 个模型）；残留路由请求它们时本地 404 `model_unavailable`，不出网
- 想重新放出：从 `src/context.mjs` 的 `UNAVAILABLE_MODEL_IDS` 删掉对应 id
- 测试：模型数断言 23→17，新增 6 槽位本地 404 用例
- 版本号 0.3.24 → **0.4.0**：对外模型目录 23 → 17 属不兼容变化（之前按 23 个配置的路由组需重新挑选）

## 0.3.23 — 2026-12-23

### 对齐官方客户端：uskey 改出 524 字符 + 兜底首行改官方

- `local-uskey.mjs` 新增 v2（官方 524 字符）：head4(3 随机 + 0x01) + `0x5c` + TLV 363（不带总长字段；JSON 137 字节含 `14` 代理 / `15`；设备名 15 字节；尾部 15 字节）；AES-128-CBC 关闭 autoPadding（stream 368 是 16 的整数倍）
- `mintUskey()` 默认出 v2（524）；老的 504 保留为 `mintUskeyV1`（selftest 仍用它）
- 兜底首行 `FALLBACK_FIRST_LINE` 改为官方客户端 system 首段原话（`你是功能强大的 AI 助手，名字叫 Marvis（马维斯）。…`）；README 示例同步
- 测试：新增 `tests/uskey-v2.test.mjs`（3 条）；依赖兜底句的断言改成新文本

## 0.3.22 — 2026-12-23

**改（Accept-Encoding 按运行时可解能力发 zstd）**

- Node ≥22.15（`zlib.zstdDecompressSync` 存在）→ `Accept-Encoding: gzip, deflate, br, zstd`（和官方一字不差）
- Node 18 等不支持 zstd 的运行时 → `gzip, deflate, br`（实测 Node 18 fetch 收到 zstd 响应不报错但**不解压**，body 是乱码）
- 导出 `ACCEPT_ENCODING` 常量；测试放宽为「至少以 gzip, deflate, br 开头」

## 0.3.21 — 2026-12-23

**改（Accept-Encoding 对齐）**

- `llmHeaders` 显式带 `Accept-Encoding: gzip, deflate, br`（官方是 `gzip, deflate, br, zstd`；Node 18 的 fetch 解不了 zstd，所以没写到 zstd）
- `Connection: keep-alive` 本来就是 fetch 自带（实测一致），没动
- tests/header-align 加一条断言

## 0.3.20 — 2026-12-23

**改（请求头 / MarvisExt 对齐官方 agent_chat 抓包）**

- `Ual-Access-Login-Type` 聊天请求恒为 `6`（之前发账号的 QC/1）—— 图像请求同步
- `Ual-Access-MarvisExt`：`reqScene` 在 agent_chat 场景为 `0`（其它场景 1）；`clientVersion` 默认 `1.60.3800.870`；`osVersion` `Windows-10-10.0.20348`；补 `clientPlatform`、`clientPlatformVersion`
- 头：补 `Ual-Access-Requestid`（= responseId）、`X-Stainless-Read-Timeout: 600.0`、`X-Stainless-Retry-Count: 0`
- 会话 id：`conv_<32hex>` / `resp_<32hex>`（之前是裸 uuid）
- 新增 tests/header-align.test.mjs 锁住以上取值

## 0.3.19 — 2026-12-22

### 4100404 本地冷却（设备级 fail-fast）

- 收到 4100404 后，插件在本地挡一段时间，**冷却期内不再向 Marvis 上游发请求**（直接 429 + `Retry-After`）
- 梯子：第一次 10 分钟 → 20 → 40 → 80 → 封顶 120 分钟；一轮内重复不升级；一次成功应答清零
- 换设备成功时也清零（新设备从第一档重新算）；状态文件 `marvis-risk-cooldown.json`
- 可调：`MARVIS_COOLDOWN_FIRST_MIN` / `MARVIS_COOLDOWN_MAX_MIN` / `MARVIS_COOLDOWN_DISABLE=1`
- 测试 186 → 192（新增 tests/cooldown.test.mjs 6 条）

## 0.3.18 — 2026-12-22

### 新增槽位 `deepseek-v4-flash-volcengine`

- 与 `hy3-preview-agent`（显示名 `deepseek-v4flash-260731`）同一个真实模型，另一个入口
- 实测 200、响应 model 同名；纯文本（给图片会瞎猜颜色 / 挂住），不含 vision 声明
- 模型表 22 → 23 条（尾部追加）

## 0.3.17 — 2026-12-22

### 裸 code 粘贴登录兜底 + 读上游 marvis-actual-model 头

- `src/hooks/methods.mjs`：手动粘贴登录 `authorize()` 时记下最近一次的 state/guid（30 分钟），
  宿主只传裸 `code`（把 state 剥掉，如 agent2api 3.7.4）时用它兜底完成换票
  （参考 gelang520/magpie-marvis-plus 0.3.3 的同类修复）
- `src/hooks/loader.mjs`：成功响应读上游 `marvis-actual-model` 头 —— 透出为响应头
  `x-marvis-actual-model`，落点与请求槽位不一致时日志打 `[marvis] 实际落点：… → …`
- 测试：裸 code 登录（含只能换一次）+ x-marvis-actual-model 透出两例

## 0.3.16 — 2026-12-22

### 文档：429 风控与单账号每分钟请求数（maxRPM）注意事项

- README 新增「⚠ 一定要设：单账号每分钟请求数（maxRPM）」一节（快速开始里也加了第 ⑤ 步）
  - 说明 429 的两种来源（`risk_blocked` 4100404 / `quota_exhausted` 402）
  - 说明 maxRPM 要手动设 20：插件契约没有 maxRPM 字段（yetone/magpie#11105），不能靠插件预设
  - 说明 0.3.13+ 连续 120 分钟 4100404 会自动换设备
- docs/install.md：新增「4.5 必做：单账号每分钟请求数 = 20」；删掉过时的「可选：绑定真机指纹」一节
- DEPLOY-WITH-AI.md：新增「第四步半（必做）」设 maxRPM；示例版本号更新到 0.3.16
- README/docs 里的 zip 文件名示例更新到 0.3.16

## 0.3.15 — 2026-12-22

### 风控自动换设备：阈值再放宽到 120 分钟

- `MARVIS_ROTATE_AFTER_MIN` 默认 60 → **120** 分钟
- README 与单测同步

## 0.3.14 — 2026-12-22

### 风控自动换设备：默认阈值放宽

- `MARVIS_ROTATE_AFTER_MIN` 默认 15 → **60** 分钟（防止短时抖动就换设备）
- `MARVIS_ROTATE_COOLDOWN_MIN` 默认 30 → **60** 分钟
- README 同步；单测按新阈值调整

## 0.3.13 — 2026-12-22

### 风控持续未解封 → 自动换设备

- `src/marvis/fingerprint.mjs`：新增 `noteRiskBlocked()` / `clearRiskBlocked()` / `rotationDue()`
  - 上游 4100404（`risk_blocked`）时记下该账号首次被风控时间；持续 ≥ 15 分钟未解封 → 用新随机 MAC 生成新 qimei36，写回 qimei 缓存，下次请求走新设备
  - 成功应答后清零计时；两次轮换至少隔 30 分钟，每账号 24h 最多 4 次（`MARVIS_ROTATE_AFTER_MIN` / `MARVIS_ROTATE_COOLDOWN_MIN` / `MARVIS_ROTATE_MAX_DAY`）
  - 状态文件 `marvis-risk-rotate.json`（magpie 配置目录）
- `src/hooks/loader.mjs`：风控 429 分支调用 `noteRiskBlocked(creds.openid)`（换成功时在报错文案里提示）；成功响应调用 `clearRiskBlocked(creds.openid)`
- `tests/fingerprint-rotate.test.mjs`：rotationDue 的阈值/冷却/每日上限用例（7 条）
- README：设备指纹一节补充自动换设备说明

## 0.3.12 — 2026-12-22

### 去掉真机设备指纹：设备一律算法生成

- `src/marvis/fingerprint.mjs`：删除 `native/` Beacon SDK 分支（`beacon_napi.node` / `qimei.dll` / `beacon_sdk.dll` / `beacon_wrapper.dll`）、`tryBeacon()`、`usingNativeFingerprint()`、`fingerprintHint()`
- `uskeyOf()` 只返回本地随机兜底；`qimei36()` 只在 pairOf 拿不到票时返回空串
- `src/marvis/protocol.mjs`：`marvisExt` 不再回退到 SDK 的 qimei（只取 `pairOf` 的结果）
- 设备 = 按 openid 派生的虚拟设备（`macForOpenid` → `generateQimei` → `mintUskey`）；不再使用真机 qimei
- 文档：README、docs/install.md 去掉「拷 `native/` 用客户端出票」的说明
- 测试：原 native 目录测试改为断言指纹模块不含 native/beacon 引用

## 0.3.11 — 2026-12-22

### 修正文档与错误提示

- `docs/install.md`：模型数量与清单更新（8 → 22；节选补上 `marvis-image`）
- `README.md`：模型命名表的日期更新；示例命令里的部署路径改成 `<插件目录>` 占位
- `src/hooks/loader.mjs`：内容过滤 403 的报错提示，反馈入口改指向本仓库的 issues 页面
- `tests/loader-model-support.test.mjs`：对应断言同步

## 0.3.10 — 2026-12-21

### 文生图超时 / 尺寸说明修正

- `POLL_DEADLINE_MS` 300s → 900s：magpie 的 `imageTimeout` 默认 5 分钟（可设 1~60 分钟），到点它会 abort（`init.signal`）；
  插件上限比它长，用户把 magpie 超时调大时不会被插件的 300s 先截断
- README「边界」：列出实测耗时（512² 57s / 1024² 57~78s / 1280×720 66s / 1024×1536 94s / 2048² 91s）；
  尺寸说明改正 —— 任意 `宽x高` 都按请求出图（实测 1280×720、1024×1536、2048×2048），`auto` 则由上游定（见过 1536×1024 / 1024×1536）

## 0.3.9 — 2026-12-21

### 文生图模型改回 `marvis-image`（不必靠名字过 ImagesAPI）

- 依据 magpie `draw.go` 的 `DrawersOf` 插件分支：`DrawsID(m.ID) && ImagesAPI(m.ID) || imagesOnly(m.OutputModalities)`
  —— 只要 `capabilities.output` 写明 **只有 image**（`{ text: false, image: true }`），就不需要名字里带 `imagine` 等关键词
- `providerModels()` 对 `imageOutput` 模型输出 `output: { text: false, image: true }`；`staticModels()` 的 `modalities.output` 为 `["image"]`
- 模型改名回 `marvis-image`；`marvis-imagine` 留在 LEGACY_DISPLAY_ALIASES 继续归一（0.3.7/0.3.8 已写好的配置不 400）
- 验证：/api/settings 的 imageGenModels 出现 `marvis/marvis-image`；`/v1/images/generations` 200

## 0.3.8 — 2026-12-21

### 文生图的错误分流对齐宿主换账号口径

- `classifyImageFailure()`（`src/marvis/image.mjs`）：
  - 402 / 3000001「token 不足」→ **429 quota_exhausted**（之前是 502：宿主不会换账号）
  - 401 / 4100403 → **401 sign_in_expired** + `X-Magpie-Sign-In: expired`（之前是 503：宿主会把整个 provider 当成挂了、连坐其它账号）
  - 403 + 4100404 风控 → 429（原有）；403 + 4100406 非法请求 → 403 content_filtered 透传
  - 其它 4xx 原样透传；5xx → 502
- `handleImageRequest` 把 `signIn` 写成 `X-Magpie-Sign-In` 头
- 轮询阶段遇到 401/402/403/429 也会立刻按上面分流（之前会一直等到 300 秒超时）；任务 FAILED 的说明里带额度/风控字样同样归到 429
- `tests/image.test.mjs` 增补 classifyImageFailure 用例

## 0.3.7 — 2026-12-21

### 文生图模型改名 `marvis-imagine`（magpie 的 ImagesAPI 判据不认 `image` 结尾）

- magpie 的「图像生成」目录要同时过 `DrawsID` 与 `ImagesAPI`（`internal/catalog/catalog.go`）：
  `ImagesAPI` 关键词表里有 `imagine` 而没有单独 `image` → `marvis-image` 进不了选择器
- TABLE / IMAGE_SLOT 改为 `marvis-imagine`；`marvis-image` 留在 LEGACY_DISPLAY_ALIASES 继续归一
- 验证：restart 后 `/api/settings` 的 `imageGenModels` 出现 `marvis/marvis-imagine`

## 0.3.6 — 2026-12-21

### 新增文生图模型 `marvis-imagine`（A2A vedas.image，插件供图）

- 新模块 `src/marvis/image.mjs`：`SendStreamingMessage` 提交 → SSE 取 `task.id` → `GetTask` 轮询（2s 后每 4s，上限 300s）
  → 带 Ual 头下载产物 → base64
- loader 拦截 `/v1/images/generations`，回 OpenAI images 形状 `{created, data:[{b64_json}]}`；`images/edits` 返回 400
- 对话请求里选 `marvis-imagine` → 本地 404（提示去「图像生成」里选）
- `TABLE` 加 `marvis-imagine`（id 含 `image`，满足 magpie 的 `DrawsID` / `ImagesAPI` 判据）；
  `capabilities.output.image = true`
- 实测：HK 真实账号 1024×1024 约 67 秒出图（提交→轮询→产物可用）
- README 增「文生图」一节；NOTICE.md 记录思路来源（yy158358/Marvis-proxy-public，MIT）
- 测试：`tests/image.test.mjs`（尺寸解析 / 提示词拼法 / ImageError）

## 0.3.5 — 2026-12-21

### 新增 `hy4` 槽位（独立模型，不是 `hy4-flash`）

- `hy4` 槽位实测上游 200，响应体 `model: "hy4"`；与 `hy3-preview-agent-real`（返回 `hy4-flash`）是两个模型
- `TABLE` 尾部追加（前 20 条位置不动，数字下标别名不错位）；`SERVED_BY_SLOT` 登记
- 能力：识图 / 工具 / reasoning（按社区 Marvis-proxy 的实测）；上下文 1M 取自腾讯云 TokenHub Hy4 说明
- README「模型命名」表补一行；`docs/install.md` 模型节选更新为当前 21 个槽位

## 0.3.4 — 2026-12-18

### Linux / Windows 定时同步说明补全 + 配置目录自动找

- `scripts/sync-served-cron.sh`：不再硬编码 `/opt/magpie-marvis-2api` / `HOME=/opt/magpie` / 日志路径
  （插件目录从脚本位置推；配置目录自动找；`MARVIS_SYNC_LOG` / `MAGPIE_CONFIG` 可覆盖）
- `sync-served.mjs` / `probe-upstream-model.mjs`：配置目录候选搜索（`$HOME`、`homedir`、`%APPDATA%`、`%LOCALAPPDATA%`）
- README：Linux（systemd）与 Windows（任务计划程序）安装步骤逐条写清（含卸载、日志、覆盖变量）

## 0.3.3 — 2026-12-18

### 上游名同步的 Windows 支持 + 路径修正

- `deploy/windows/marvis-sync-served.ps1`：跑 `sync-served.mjs --write`，有改动就重启名字含 magpie 的 Windows 服务
- `deploy/windows/install-task.ps1`：注册每天 06:30 / 18:30 的任务计划程序任务
- `sync-served.mjs` / `probe-upstream-model.mjs`：配置目录改用 `os.homedir()`（Windows 下没有 `$HOME`）
- `sync-served.mjs` 写回后额外打印 `SYNC_WRITTEN`（ASCII 标记，给 .ps1 判断用）

## 0.3.2 — 2026-12-18

### 上游名同步的定时器（systemd，服务器自己盯）

- `scripts/sync-served-cron.sh`：跑 `sync-served.mjs --write`，有改动就 `systemctl restart magpie`，日志写 `/var/log/marvis-sync-served.log`
- `deploy/systemd/marvis-sync-served.{service,timer}`：每 6 小时（00/06/12/18:30）触发一次
- 装法：`cp deploy/systemd/marvis-sync-served.* /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now marvis-sync-served.timer`

## 0.3.1 — 2026-12-18

### 上游返回的 model 名会变 —— 跟着同步

- 2026-12-18 实测：上游把 `deepseek-v4.1-flash-external` 的响应 `model` 从
  `deepseek-v4-1-flash-261017` 改成了槽位名本身；`hy3-preview-agent` 从
  `deepseek-v4-flash-ga-260731` 改成 `deepseek-v4-flash-volcengine`；`app-auto` 落点也变了
- `SERVED_BY_SLOT` 更新到 12-18 实测值；`KNOWN_WIRE_MODELS`（回显替换名单）改为
  从 `SERVED_BY_SLOT` 动态派生 —— 上游再改名只改一处，不再漏
- 新增 `scripts/sync-served.mjs`：重新探测全部槽位并同步 `SERVED_BY_SLOT`
  （`--write` 才写回；无变化时输出 nochange）
- 修复：显示名与上游返回名不再是「已知别名」时，面板会把正常请求误判成 moved（现在不会）

## 0.3.0 — 2026-12-17（2026-12-18 补文档）

### 新增 `deepseek-v4.1-flash-official`

- 槽位 `deepseek-v4.1-flash-official`（`v4.1` 带点、`-official` 后缀，不是日期命名），实测上游 200
- 返回体 `model` 就是槽位名，不带日期 —— 从接口层面无法判断它是 1017 还是 1214
- 与 1017 对拍：`prompt_tokens` 完全一致（4 道题 + 10 类文本）、知识截止同为 2024-06、
  6 道硬题 4/6 对 4/6；唯一差异是长任务偶尔快（plan 5.1s vs 17.2s）
- 模型总数 19 → 20；显示名按槽位名，不标 1214

### 并发设置（README 新增「并发（concurrency）」一节，2026-12-18 实测）

- 插件 `magpie.maxConcurrency: 2` 是**每账号** 2 并发，不是插件总并发（3 账号 = 6）
- **magpie 0.1.6650 起才按账号分配并发**：≤0.1.6543 时无论多少并发都全塞首选账号，
  不排队也不换号；≥0.1.6650 实测 3 并发立刻发、6 并发 → 3 号各 2、12 并发 → 后 6 排队约 4 秒
- 建议单账号 2（默认）、最多 3；更多并发请加账号（不要调高单账号并发）
- 单账号 >3 的风险：6004 频限、4100404 风控（同设备/出口 IP 多号一起拦）

## 0.2.99 — 2026-12-17

### 模型表全量放开（19 条）+ 显示名按实测重命名

- 主通道 `DeepSeek-V4.1flash-1017`（槽位 `deepseek-v4.1-flash-external`），备用通道 `Deepseek-V4.1flash-261017`（`deepseek-v4-pro-external`）
- Hy3 槽位实测真实模型是 Hy4 flash，显示名 `Hy4 flash`；其余按实测模型名原样
- 新增放出：`main-auto` / `file-auto` / `computer-auto` / `browser-auto` / `app-auto`、`hunyuan-2.0-instruct-20251111`、`venus-vision-llm`（2026-12-17 实测 200）
- 不可用模型也照常列出（`claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` / `gpt-5.4` / `glm-5v-turbo-thinking` / `kimi-k2.5` / `memory-compress`），本地拦截名单 `UNAVAILABLE_MODEL_IDS` 清空，错误由上游返回（claude/gpt → 4130001，kimi → 500）
- `main-auto` 不再归一到主通道，作为独立槽位
- 旧显示名（`deepseek-v4.1-flash-1017`、`-antidowngrade`、`hy4-flash`、`gpt-5.4-2026-03-05`）继续归一，升级不打断已有路由
- `expectedServedModel` 改用显式 `SERVED_BY_SLOT` 映射（显示名不再等于上游模型名）
- 测试：171 通过 / 0 失败 / 28 跳过（跳过的是 denylist 旧语义用例）
- 2026-12-17 11:5x 补：19 个槽位直连上游实测真名（`scripts/probe-upstream-model.mjs`），
  README 映射表补全。**新发现 `app-auto` 落到旧快照 `deepseek-v4-flash-202605`**（issue #43 现象）；
  `main-auto` / `venus-vision-llm` 回 `default`；`hunyuan-2.0-instruct-20251111` 响应无 model 字段


## 0.2.98 — 2026-12-16

### 文档：默认视觉模型与安装示例

- README 增加建议：magpie 全局「视觉模型」指向 `marvis/HY-Vision-2.0-instruct`
- 安装示例里的版本号更新到 0.2.98

## 0.2.97 — 2026-12-14

### THIRD-PARTY.md 补上 JS 移植版的署名

0.2.85 把出票算法从 Python 移植成 JS 之后，`THIRD-PARTY.md` 里只列了
`examples/` 下的 Python 文件，**没有列 `src/marvis/` 下的 JS 版本**。

这些 JS 文件是从 MiraiHub 的代码逐函数移植的，属于衍生作品，MIT 要求署名。

补了一张表：

```
src/marvis/local-uskey.mjs     ← uskey_local.py
src/marvis/qimei-wire.mjs      ← qimei_wire.py
src/marvis/qimei-sign.mjs      ← qimei_request.py
src/marvis/qimei-packet.mjs    ← qimei_packet.py
src/marvis/qimei-protocol.mjs  ← qimei_protocol.py
src/marvis/qimei-client.mjs    ← qimei_generate.py
src/marvis/qimei-default.json  ← qimei_default.json
```

每行都标了验证方式（逐字节对拍 / 固定向量 / 端到端同值）。

另外注明签名用到的 ChaCha20 是自实现 —— Node 的 `crypto` 没有原始 ChaCha20，
bun 基于 BoringSSL 也不支持，已用固定向量验证与 Python 输出一致。

## 0.2.96 — 2026-12-14

### 修风控提示里的错误说法

有人反馈对话报 `4100404`，错误消息里写着：

```
偶发一次通常是 uskey 用完了，宿主重试一次就过
```

**这句是错的。** 我们每次请求都现签一个新 uskey（`requestIdentity()` 里
`randomUUID()` 每调用一次就换），根本不存在「用完」。真正的原因是上游按
设备指纹 + 出口 IP 判的风控。

新文案：

```
上游风控拦截（4100404）：Marvis 按设备指纹和出口 IP 判的风控，
不是登录失效、也不是密钥错。偶发一次交给宿主重试即可；如果连续每次
都是这句，说明这台机器或出口 IP 被盯上了 —— 停几分钟别并发打，
或换个网络出口。同一设备上的多个账号会一起被拦，换账号无效。
```

顺带去掉了消息里的 `**` Markdown 标记（在纯文本界面会露出来）。

### 测试

对应断言从 `/换账号没用/` 改成 `/换账号无效/`，并加了一条反向断言
`assert.doesNotMatch(message, /uskey 用完了/)`，防止这句话再被写回来。

## 0.2.95 — 2026-12-14

### 全量文档审计：删模板残留、修过时说明、加文档地图

逐个读了 19 份文档，处理如下。

**删除（跟本项目无关的模板残留）**

```
MAINTENANCE.md        内容是脚手架自己的台账：仓库名 magpie-plugin-scaffold、
                      版本 0.3.6、负责人「待派」、状态停在 2026-10-31
README-TEMPLATE.md    README 模板，我们已有正式 README
scripts/create.mjs    从模板生成新插件的脚本，成品项目用不到，且引用了已删的模板
scripts/check-maintenance.mjs  检查 MAINTENANCE.md 是否更新，目标文件已删
```

同步清了 5 处指向这些文件的交叉引用（AGENTS / SCORING / CHECKLIST / HOOKS / OFFICIAL-SOURCES）。

**改（内容过时）**

`docs/uskey-service.md` —— 开头还是「插件只负责要票，真正的 uskey 由本机一个出票服务算」。
改成「出票桥（可选，不是必需的）」，并说明它的真实价值是跨进程持久化，
单机部署根本不需要它。

`docs/install.md` —— 第 2 节整段重写：

```
之前  ## 2. 配出票（二选一）
      方式 A：Windows 拷 4 个 dll
      方式 B：跑 Python 出票服务
      ## 3. 取 qimei36（只能从真机，取一次）

现在  ## 2. 出票（不需要配置）
      ## 3. 设备指纹（自动派生）
      两个旧方案降级成「可选」
```

`README.md` —— 第 142 行标题从「设备指纹（必须现签，随机值一律 403）」
改成「设备指纹（上游要求每次现签，插件自动完成）」，避免让人以为要自己配。

**加**

`README.md` 开头新增「文档地图」，把 19 份文档分成两栏：

```
给使用者    DEPLOY-WITH-AI / install / CHANGELOG
给开发维护   AGENTS / HOOKS / GUIDE / CHECKLIST / uskey-service / THIRD-PARTY
```

并写明「只是想用的话，读完 DEPLOY-WITH-AI.md 就够了」。

### 保留但不动

`AGENTS.md` / `GUIDE.md` / `HOOKS.md` / `CHECKLIST.md` / `SCORING.md` /
`UPDATING.md` / `OFFICIAL-SOURCES.md` / `CONTRIBUTING.md` / `MULTI-PROVIDER.md` /
`examples/split/README.md` —— 这些是 magpie 插件开发方法论，对二次开发有用，
只是对普通用户没用，所以用文档地图隔开。

### 验证

```
node --test            194 通过 / 0 失败
node scripts/check.mjs  42 通过 / 0 失败
```

## 0.2.94 — 2026-12-14

### 新增 DEPLOY-WITH-AI.md：把 zip 丢给 AI 就能部署

包里的 `AGENTS.md` / `GUIDE.md` 是给**插件开发者**的（怎么从零写一个 magpie 插件），
不是给**部署者**的。`docs/install.md` 虽然讲部署，但开头还写着「出票是唯一需要动手的地方」——
那是 0.2.85 之前的说法。

新增 `DEPLOY-WITH-AI.md`，写给 AI 执行者：

```
第一步  确认 magpie 已装（magpie --version）
第二步  解压 + magpie plugin add
第三步  引导用户登录（必须用户本人操作，写明服务器场景怎么说）
第四步  magpie accounts 验证
第五步  跑一次真实对话
```

外加三节：**出票说明（明确说不要配）**、**排错**、**不要做的事**。

### 同时修正 docs/install.md 的过时开头

```
之前：出票 ← 唯一需要动手的地方
现在：出票  内建，不需要配（0.2.85 起）
```

### 用法

把 zip 和 `DEPLOY-WITH-AI.md` 一起丢给 AI，说「按这个装」即可。

## 0.2.93 — 2026-12-14

### 发布前审计：修 README 的过时说明 + 补出票单元测试

**① README 还在说「必须起 Python 出票服务」**

0.2.85 之后出票已经是纯 JS 内建了，但 README 的安装步骤还写着：

```
# ② 出票：Windows 把客户端 4 个文件放进 native/；
#    Linux 起一个出票服务，再设 MARVIS_USKEY_URL=...
```

照这个装的人会以为必须部署 Python 服务。已改成：

```
# ② 出票：不需要任何配置
#    插件内建纯 JS 实现，装完就能用
```

出票章节整段重写：先讲内建实现，`native/` 和出票桥降级成「可选加速层」。

**② 出票算法没有单元测试**

之前只做过一次性的逐字节对拍脚本（`examples/` 下那几个），**没固化成测试**。
以后改 wire / sign / packet 时没有任何回归保护。

新增 `tests/qimei-vectors.test.mjs`，10 个用例：

```
encodeHeader       字段结构、202 字节
encodeDevicePayload 跳过空值、按 NUL 截断
encodeInnerFrame   03 前缀 + version 大端 + 密文 16 对齐
computeSignature   68 字符，与 Python 输出的固定值比对
                   空材料 / enabled=false 两个分支
chacha20           与 Node 原生实现输出一致、加解密对称
serializeMap       键序、转义 " / \、空 map
```

签名那条用了 Python 侧生成的固定期望值
（`4c43851013c60000000015d65e413b66d8377ecd2906e19ce2f10000000000000000`），
所以这是一条真正的跨语言回归锚点。

### 本地验证

```
node --test   194 通过 / 0 失败 / 4 跳过（新增 10 条）
```

## 0.2.92 — 2026-12-14

### qimei36 缓存落盘，重启后不用重新申请

之前 `qimeiCache` 只在内存里，magpie 每次重启后第一个请求都要重新申请 qimei36
（向上游 snowflake 申请约 500~700ms，或问本机出票桥）。

现在写到 `magpie 配置目录/marvis-qimei-cache.json`：

```
启动时   loadQimeiCache()   读回 openid → qimei36
命中后   saveQimeiCache()   原子写（tmp + rename，mode 0600）
写失败   静默忽略          只读挂载 / 没权限时不该让请求挂掉
```

### 效果

分发给别人时（没有出票桥）：

```
之前   重启后首次 652ms
现在   重启后首次   3ms
```

生产（有出票桥）：

```
重启后 2 次请求：200 / 200
出票桥 POST /uskey 增量：0 次   ← 直接读盘，没再问它
```

### 注意

cache 文件只记 `{openid: {qimei36, at}}`，不含任何凭据。
删掉它不会影响功能，下次请求会重新生成（设备不变，因为 MAC 由 openid 派生）。

## 0.2.91 — 2026-12-14

### 同步更新测试断言（0.2.90 漏了）

`tests/loader-model-support.test.mjs` 里有一条断言写死了 `4100404 → 503`，
0.2.90 改成 429 后它自然失败。改成 429 并在断言消息里写清原因
（5xx 会让宿主冷却整个 provider）。

`node --test`：183 通过 / 0 失败 / 4 跳过。

## 0.2.90 — 2026-12-14

### 修：额度耗尽的账号会连累整个 provider

用户报的现象：账号1 额度用尽后，magpie 隔一段时间还会去试它，返回 503，
**连账号2 一起被临时禁用**。

查日志确认了两件事：

```
① 插件把上游 4100404（风控）翻成了 503
   magpie 对 5xx 的理解是「整个 provider 挂了」→ 做冷却 → 同一 provider 下
   其它还有额度的账号一起被停用

② 0.2.83 回滚时把「额度耗尽」分支弄丢了
   上游回的 402 / 3000001 原样透出，而 402 的语义是「客户端该付费」，
   magpie 把它当终态直接甩给用户，既不换账号也不重试
```

日志证据（12:05 - 12:38）：

```
12:05:19 / 12:05:22 / 12:05:27 / 12:05:35 / 12:06:01  账号1
12:16:29 ×3                                            账号1
12:38:07 ×3                                            账号1
每次失败后回落账号2 —— 说明 magpie 在周期性重试这个废号
```

**修法：两个都改成 429**

```
4100404 风控     503 → 429
402 / 3000001    （补回分支）→ 429
```

429（配额/限流）的语义是「这个账号这次不行」，magpie 会按路由换下一个账号，
**不会做 provider 级冷却**。这样账号1 废了只会影响它自己。

### 验证

```
重启后 3 次请求全 200（1.80 / 1.25 / 1.16s）
usage.jsonl 最近记录全部落在「账号2」
```

## 0.2.89 — 2026-12-14

### 修 0.2.88 把 37 个单测打挂的问题

异步化把出票桥调用从 `execFileSync("curl")` 换成了 `fetch`，这带来一个副作用：
**单元测试会把全局 `fetch` 换成 mock 来数「出网几次」**，而 `fetchPair` 默认会探测
`http://127.0.0.1:4617/uskey` —— 于是每次请求多算一次，37 个测试的断言全崩。

两处修：

```
① fetchPair / fetchUskey  只在显式配置了 MARVIS_USKEY_URL 时才发请求
   （不再默认兜到 localhost；生产在 systemd 里配了这个变量，行为不变）

② 本地 qimei 生成加 localQimeiEnabled()
   MARVIS_LOCAL_QIMEI=0 或 node --test 环境下关闭
   否则它会走被 mock 的 fetch，同样污染计数
```

### 顺带修测试文件名

`tests/test-errors.mjs` 被 `node --test` 当成测试文件跑了（Node 的匹配规则包含
`test-*.mjs`），但它需要 mock 服务在跑，独立执行必然失败。改名为 `errors-check.mjs`。

### 本地验证

```
node --test     184 通过 / 0 失败 / 4 跳过
node scripts/check.mjs   42 通过 / 0 失败
```

## 0.2.88 — 2026-12-14

### 去掉 curl 依赖：整条出票链路改成 fetch

之前 `uskey-service.mjs` 用 `execFileSync("curl", ...)` 发出票请求。这在 Linux 上没事，
但**发布给别人就会踩**：

```
Windows   curl.exe 从 Win10 1803 才有；`--data-binary @-` 从 stdin 读二进制
          在 cmd.exe 下有编码风险
macOS     自带 /usr/bin/curl，大概率没问题，但没必要赌
```

这些函数本来就在 async 调用链上（`loader.mjs` 的 `callUpstream` 是 async），
没有理由同步阻塞事件循环。改动链条：

```
uskey-service.mjs   fetchUskey / fetchPair / fetchQimei / uskeyServiceHealth  → Promise
fingerprint.mjs     pairOf → async（并用 generateQimei 异步版）
protocol.mjs        marvisExt / llmHeaders → async
hooks/loader.mjs    headers = await llmHeaders(...)
scripts/probe-*.mjs headers: await llmHeaders(...)
```

顺带简化：`uskeyOf()` / `qimei36()` 不再自己发请求 —— 网络入口统一收到 `pairOf()`，
它们只做最后兜底（Beacon SDK 或本地随机）。

### 生效后更快了

```
出票桥可用    8ms   （curl 版 20ms）
出票桥不可用  57ms  （curl 版 167ms）
```

fork 一个 curl 进程本身就比一次 fetch 贵。

### 测试进仓库

`tests/` 下新增三个可复用的脚手架：

```
mock-upstream.mjs   9 种上游响应模式（500/429/空/非JSON/缺data/坏b64/坏码/垃圾/慢）
test-errors.mjs     上游 9 种 + 配置 5 种 + 输入 4 种
fuzz.mjs            畸形 bus_info 12 种 / mintUskey 6 种 / 响应 7 种 + 内存检查
```

fuzz 结论：1MB bus_info、NUL 字节、路径穿越、中文、重复参数都不会崩、不会卡超过 5 秒；
200 次签名堆增长 2.7MB（正常 GC）。

## 0.2.87 — 2026-12-14

### 发布前的异常路径补测，修三个真问题

用 mock 上游把能想到的异常全打了一遍，测出三处：

```
① HTTP 500 / 429 被当成 JSON 解析
   curl 默认不因 HTTP 错误码退出，错误页直接喂给 JSON.parse
   → 报 "Unexpected token 'i'"，看不出是 500
   修：加 -w "\n%{http_code}"，非 2xx 明确报 "QIMEI 上游 HTTP 500: ..."

② 缺 device 配置竟然生成成功
   协议不完整却能出票，上游多半回占位值
   修：validateConfig() 检查 app_key / app_version / endpoint /
       rsa_public_key_pem / device 五个必需项，缺一个直接抛

③ MAC 全零没拒绝
   Python 的 normalize_mac 会拒绝（非单播/全零），JS 漏了
   修：同样检查全零和首字节多播位
```

### 异常路径全表（修复后）

| 场景 | 行为 |
|---|---|
| 上游 500 / 429 | `QIMEI 上游 HTTP 500: internal error` |
| 空 body | `QIMEI 响应为空` |
| 非 JSON | `QIMEI 响应不是 JSON: ...` |
| 缺 data 字段 | `响应 data 必须是 Base64 文本` |
| data 非 base64 | `密文不是完整的非空 AES 块` |
| 业务码非 0 | `响应未成功: code=123` |
| 解密失败 | `响应解密或 padding 无效` |
| 超时 | `QIMEI 请求超时` |
| 缺任一配置项 | `qimei 配置缺少 X` |
| MAC 全零 / 多播 / 非法 | `MAC 不能是全零` / `必须是单播` / `格式非法` |

### 多账号验证

5 个不同 openid 各自派生独立 MAC → **5 个不同 qimei36**，
同一账号重复 3 次 → 完全一致。设备独立性与确定性都对。

### 回归

真实上游：`aa6e2ecff91f93c820465ef4300010b1ac0e`，同步版 652ms / 异步版 618ms，一致。

## 0.2.86 — 2026-12-14

### 修 0.2.85 的致命问题：bun 不支持 chacha20

`qimei-sign.mjs` 原本用 `createCipheriv("chacha20", ...)` 算签名。这在 node 下没问题，
**但 magpie 的插件宿主跑在 bun 上**，bun 的 crypto 基于 BoringSSL，没有 chacha20，
调用直接抛 `Unknown cipher`。

后果很隐蔽：

```
异常被 pairOf 的 catch 吞掉 → 走不通本地生成 → 返回空票
→ 上游 503，magpie 重试 4 次 → 用户看到 32 秒后失败
```

**修法**：自己实现原始 ChaCha20（32B key / 16B nonce = counter8 + nonce8），
node 和 bun 行为一致。已用固定向量验证（`e14c5daa5ab150d521c5d84646da47e1`）。

### 同时给静默 catch 加了限流日志

`pairOf` 里本地生成失败原本是静默的，这次的问题就是这么被藏住的。
现在失败会打一条 `[qimei] 本地生成失败`，且只打一次（避免刷屏）。

### 未验证分支补测

0.2.85 的「出票桥不可用 → 本地生成」这条路径在生产从没跑过。这次专门验证：

```
把 MARVIS_USKEY_URL 改到 127.0.0.1:9999（不存在的端口）
重启 magpie，打 3 次请求

结果：200 / 200 / 200（1.64s / 1.32s / 1.17s）
出票桥日志 0 次调用 —— 完全靠本地生成
```

验证完已恢复原配置，出票桥重新接管，设备回到原来的真机值 / 随机值。

## 0.2.85 — 2026-12-14

### qimei36 生成移植为纯 JS（不再依赖 Python 的 qimei_pkg）

新增 5 个模块，全部与 `qimei_pkg` 逐层对拍通过：

| 模块 | 对应 Python | 验证 |
|---|---|---|
| `qimei-wire.mjs` | `qimei_wire.py` | header 202B / device 289B / inner 517B 逐字节一致 |
| `qimei-sign.mjs` | `qimei_request.py` | 三组输入的 68 字符签名完全一致 |
| `qimei-packet.mjs` | `qimei_packet.py` | 固定输入下整个 JSON 包 694 字节一致 |
| `qimei-protocol.mjs` | `qimei_protocol.py` | 构造响应解出同一 qimei36 |
| `qimei-client.mjs` | `qimei_generate.py` | 同一 MAC 向上游申请，返回同一个 qimei36 |

**端到端实测**：同一个 MAC `02:00:00:8a:3f:19`，Python 与 JS 都拿到
`aa6e2ecff91f93c820465ef4300010b1ac0e`。

### 移植过程中踩到的三个坑

```
① createCipheriv(..., {autoPadding:false}) 不生效
   那个选项只属于已废弃的 createCipher；要调 cipher.setAutoPadding(false)
② protobuf varint 用 32 位移位会溢出
   必须用 BigInt，否则大字段的长度读错，解析不到主字段
③ MAC 必须先归一化
   Python 的 normalize_mac 会去掉冒号转小写；直接用 "02:00:00:..." 会让
   device 多 10 字节，上游返回一个 64 字符的占位 data（不是报错，很隐蔽）
```

### 集成：出票桥不可用时自动本地生成

`fingerprint.mjs` 的 `pairOf()` 增加第三条路径：

```
① qimei36 已缓存        → 本地签 uskey（0.3ms）
② 出票桥可用            → 用它的票 + 缓存 qimei36
③ 出票桥不可用          → 本地向上游申请 qimei36，按 openid 派生固定 MAC
```

第 ③ 条让插件在**没有任何 Python 服务**的机器上也能自己出票。
同一个 `originOpenID` 永远派生同一台虚拟设备，重启不换指纹。

实测（沙盒，无出票桥）：

```
第 1 次  483ms（向上游申请）
第 2 次    1ms（缓存命中）
```

### 时钟精度（0.2.84 遗留问题一并修掉）

`Date.now() * 10000` 只能到毫秒，低四位恒为 0，签名里的 `fraction_us`
就成了整千。改用 `hrtime` 补足纳秒，签名才正常。

## 0.2.84 — 2026-12-14

### uskey 改为本地 JS 签名，不再每个请求都问出票桥

原先每个请求都要 `POST http://127.0.0.1:4617/uskey` 现算一张票（约 17-19ms + HTTP 往返）。
现在加了一份纯 JS 的 uskey 实现（`src/marvis/local-uskey.mjs`，算法来自 MiraiHub，MIT），
配合按 `originOpenID` 缓存的 `qimei36`，后续请求全部本地签，**0.35ms**。

流程：

```
第 1 次请求   缓存空 → 问出票桥拿 {uskey, qimei36} → 缓存 qimei36
第 2 次起     有缓存 → 本地 mintUskey(qimei36, bus_info) → 0.35ms
签失败        catch 掉，作废缓存，落回出票桥（不会让请求挂掉）
```

**逐字节对拍**：同一组 `(qimei36, bus_info, dev18, rnd8, blob, head8, nowMs, anchorSec)`
下，JS 输出与 Python `uskey_local.mint_uskey()` 完全一致（504 字符）。

> 对拍时踩过一个坑：JS 的 `head8` 默认取 `rnd8`，Python 默认随机生成。
> 两边都不传 `head8` 时会不一致，传了才一样——算法本身没有差异。

### 实测（生产 HK）

```
改前  每个请求都打 4617，5 次请求 = 5 次出票
改后  5 次请求，出票桥只收到 1 次
      耗时 1.37s → 0.98s（省掉的是出票往返；模型推理占大头）
```

### 还没做

`qimei36` 的生成仍依赖 Python 的 `qimei_pkg`（1700 行，抓包还原的协议）。
它只在**新账号第一次**用到，缓存后就一直复用，所以优先级低。

## 0.2.83 — 2026-12-14

### 回滚 0.2.82 的账号轮换：magpie 本来就会换

0.2.82 在插件里加了一套 `exhaustedUntil` + 换凭据重发的逻辑，前提是我当时的测试结论
「magpie 不会切同一 provider 的第二个 auth」。**那个结论是错的。**

真相：magpie 选 auth 时就会读 `usage` 钩子报的 `used / total`，额度用完的账号直接跳过。
它不需要「先撞 402 再换」—— 一次请求就打在对的账号上。

我早先测出「4 次全 402、不换号」，是因为那时刚启用第二个账号，`quotas.json`
里还没有它的额度记录（数据 15 分钟后才刷新）。把「数据没就绪」当成了「功能不支持」。

**这次回滚**：`src/hooks/loader.mjs` 恢复到 v0.2.81 的内容（逐字节一致），
`src/` 下没有其它改动。README 的额度章节同步改正。

**生产验证（回滚后，主号 0% / 次号 95%）**

```
marvis/deepseek-v4.1-flash-1017 → 200 (1.33s / 1.13s)
magpie 日志 gateway 失败 0 条 —— 一次 402 都没撞
```

> magpie 的「首选」只决定顺序；额度为 0 的账号会被跳过，不管它排第几。

## 0.2.82 — 2026-12-14（已回滚）

### 额度用完自动换号（同 provider 内轮换）

上游额度耗尽回 `HTTP 402 + 业务码 3000001「用户名下token不足」`。
**magpie 不会因此切换账号** —— 实测把响应改成 402 / 403 / 429 / 401 都试过，
一次都不会落到同 provider 的第二个 auth（`marvis#2`）。

所以改成插件自己做：

```
① 撞到 402 / 3000001
② 把当前账号记进 exhaustedUntil（到次日 UTC 16:00）
③ 读 plugin-auth.json 里的其它 marvis 账号，换凭据重发同一请求
④ 后续请求直接跳过已标记耗尽的账号，不再白撞一次
⑤ 全部账号都耗尽才返回 429
```

`callUpstream(payload, credOverride)` 多了第二个参数，只影响内部调用，对外签名不变。

### 实测（生产 HK）

```
主号 5A428647: quota used=100%, 0 可用 / 共 10,000,000
次号 0322F658: quota used=0,   9,999,909 可用 / 共 10,000,000

改前: marvis/deepseek-v4.1-flash-1017 → 402（4 次全 402，从不换号）
改后: 第 1 次 200 (1.6s，含换号开销)
      第 2 次 200 (1.03s)
      第 3 次 200 (1.14s)
```

### 顺带确认的两件事

1. `marvis#a77865f1be` / `marvis#2` 这种写法 magpie **不认**（404 unknown model），
   第二个 auth 无法作为独立成员加进组。
2. 组内 fallback 是有效的：`auto-deepseek-v4-1-flash` 组里 marvis 失败会让下一个
   成员接手（实测 200）。所以「marvis 内部换号」和「组内换 provider」是两套机制，
   现在都有。

## 0.2.81 — 2026-12-14

### 修 0.2.80 的过激行为：删号不该丢设备

0.2.80 的 `/devices/forget` 会把设备记录**物理删除**，导致：

```
C 用随机设备 → 删号 → 再加回来 → 拿到一台全新的随机设备
```

但设备是按 `originOpenID` 绑定的，openid 不变设备就该不变。
现在改为**默认保留**：

```bash
POST /devices/forget {"openid":"…"}                 # 保留记录，重加即恢复
POST /devices/forget {"openid":"…","purge":true}    # 彻底删除，重加重新随机
```

返回新增 `purged` / `kept` 字段。

真机值的 owner 逻辑不变：删了闲置，加回来自动复用，其他账号永不接管。

### 验证

```
1) A            real-owner
2) C 首次       device:02:e5:c6:45:aa:6a
3) forget C     {'purged': False, 'kept': True}
4) C 重加       device:02:e5:c6:45:aa:6a   ← 恢复原设备
5) D 首次       new:fe:7b:45:33:7f:6c
6) purge D      {'purged': True, 'removed': True}
7) D 重加       new:4e:5b:03:e6:f3:ec      ← 确实重置
8) A 仍 owner   real-owner
```

## 0.2.80 — 2026-12-14

### 真机 qimei36 改为单账号固定绑定

之前 `config.json` 里的 `marvis_qimei36` 是**所有账号共用**。多账号共用一台设备
会被上游按「设备指纹 + 登录态 + 出口 IP」看成"一台设备挂多个号"，号越多风险越高。

新规则：

| 情况 | 行为 |
|---|---|
| 首个请求的账号 | 绑定真机值，写进 `_real_owner` 永久记住 |
| 其他账号 | 一律随机 MAC → 向官方申请独立 qimei36 |
| 绑定账号被删 | 真机值闲置，**不转给其他账号** |
| 绑定账号加回来 | 自动重新启用真机值 |
| 想换绑 | 删 state 里的 `_real_owner` 后重启 |

新增 `POST /devices/forget {"openid": "…"}`：删号时清理设备记录，
`was_owner` 字段告诉你删的是不是真机值的持有者。

**默认行为没有变化**：没有真机值时全部账号走随机设备 —— 这才是主路径。

### 修三处 `_real_owner` 类型错误

`_real_owner` 是字符串，混在设备字典里会被当成设备记录：

- `_bootstrap()` 启动时 `rec.get("qimei36")` → `AttributeError`，服务起不来
- `/health` 计数 `[r for r in _MEM.values() if r.get(...)]` 同样崩
- `/devices` 遍历时 `.get()` 崩

三处都改为先判 `isinstance(r, dict)`，且 `/devices` 单独返回 `real_owner` 字段。

### 验证

干净目录 `cp -r examples/uskey-service/* /tmp/fresh/`，7 步全过：

```
A 首次      → real-owner
C 首次      → new:22:c1:a8:cb:9c:b2
forget A    → was_owner=True
C 再次      → 仍是随机设备（不继承）
D 首次      → new:be:3c:a7:85:87:f5
A 回来      → real-owner（自动恢复）
/devices    → real_owner 正确标注
```

生产 HK 主号 `5A428647…` 绑真机值、次号 `0322F658…` 走随机，端到端 200 (1.1s)。

## 0.2.79 — 2026-12-14

### CONTRIBUTING.md 加一条「改名前先 grep 全仓库」

0.2.78 那次文档校正暴露的根因：**代码和文档在两个地方描述同一件事**，
改一处不改另一处，就会写出同一份文档里自相矛盾的内容。

在「四、提交前必须过的四道门」下补了一节，给可执行的检查：

```bash
rg -ln "<旧值>" --glob '*.md' | grep -v CHANGELOG   # 改之前看散落在哪
rg -n "<旧值>" *.md docs/*.md | grep -v CHANGELOG   # 改完确认，空输出才算干净
```

并列出四个高频位置：

| 改了什么 | 要同步的地方 |
|---|---|
| 模型显示名 | README「模型命名」表 +「已知边界」+「它能给你什么」、docs/install.md 清单 |
| 屏蔽某个模型 | 「共 N 个模型」的数字、清单、可选模型表 |
| 版本号 | README 三处 + docs/install.md + package.json |
| 出票实现方式 | README 设备指纹节 + 跨平台条目 + docs/uskey-service.md |

**背景**：0.2.70 屏蔽 Claude/GPT、0.2.71 与 0.2.73 两次改模型名，三次都只改代码，
文档停留在了 0.2.69 的状态，直到 0.2.78 才发现。

纯文档版本，插件代码未改动。

---

## 0.2.78 — 2026-12-14

### 文档全面校正（README 有多处自相矛盾）

**用户发现**：主文档里模型名前后不一致，一处说新名、一处说旧名。

**README.md 修了 9 处**

```
① 版本号 0.2.74 → 0.2.77（快速开始 / 装 / plugin add 三处）
② 「共 8 个模型」→「共 5 个对外模型」
   原来把 Claude Sonnet 4.6 / Opus 4.6 / GPT-5.4 算进去了，
   这三个 0.2.70 起已在免费号上屏蔽（4130001 无权限）
③ 设备指纹节：删掉「Linux 用 qemu 跑 Android 的 libqimei.so」
   实际早已改为纯 Python（AES-128-CBC + TEA），17~19 ms
④ 跨平台那条同步去掉 qemu
⑤ 已知边界：`deepseek-v4-1-flash-261017` / `hy3`
   → `deepseek-v4.1-flash-1017` / `hy4-flash`
   （原来与下方「模型命名」表直接矛盾）
⑥ 出票服务说明去掉「Linux 用 qemu 跑安卓库」
```

**docs/install.md 修了 4 处**

```
· 「8 个模型」→「5 个对外模型」并重写清单
· 版本号 0.2.74 → 0.2.77
· 示例请求体 model 名同步
```

**扫描结果**（确认无遗漏）

```
0.2.74 残留      仅 CHANGELOG（历史记录，应保留）
qemu 残留        仅「不需要 qemu」这类表述
8 个模型 残留    仅 HOOKS.md 里讲 CodeArts 的（无关）
脚手架文档        AGENTS/GUIDE/MULTI-PROVIDER 等 10 份，0 处过时
```

**插件代码未改动**，这是纯文档版本。

---

## 0.2.77 — 2026-12-14

### 修正参考实现的两处硬编码 + 补齐出票服务部署文档

**问题**：别人拉包后按文档部署，会卡在两个地方。

```
① uskey_service.py:103
   cfg = qg.load_config("/opt/marvis/algo/miraihub/qimei_default.json")
   ↑ 这是我本机的路径，别人没有 → 改成同目录相对路径

② uskey_service.py:96
   from pkg import qimei_generate as qg
   ↑ 打包时目录改名成 qimei_pkg，导入没跟着改
   → from qimei_pkg import qimei_generate as qg
```

**文档**：`docs/uskey-service.md` 重写，原来只有「接口契约」，
没有「怎么装、怎么跑、依赖什么」。现在包含：

```
· 两个 pip 依赖（httpx / cryptography），及各发行版的替代包名
· 三步跑起来（不需要配 qimei36）
· qimei36 的四级来源，含每账号独立随机设备
· 文件清单：全部相对路径，整目录可搬
· 四个可调环境变量（USKEY_PORT / MARVIS_QIMEI36 / MARVIS_CONFIG / MARVIS_STATE）
· 出错对照表
· 算法来源与 MIT 声明位置
```

**验证**（干净目录 + 零环境变量，模拟别人拉包）：

```bash
cd examples/uskey-service && python3 uskey_service.py
# [uskey] listening on 127.0.0.1:4617  backend=python

curl -X POST .../uskey -d '{"bus_info":"...originOpenID=5A428647...","guid":"..."}'
# {"ok":true,"uskey":"CsDVDCER…","len":504,"qimei_source":"device:86:c6:..."}

cat qimei-devices.json
# {"5A428647…":{"mac":"86:c6:c7:03:dc:20",
#               "qimei36":"70379798762996ef1ef2cfba30001a41ac0e",
#               "source":"generated"}}
```

零配置自动生成设备、出票成功、落盘复用，全流程走通。

**插件代码未改动**（0.2.75 = 0.2.76 = 0.2.77 的 `src/` 全部相同）。

---

## 0.2.76 — 2026-12-14

### 去掉「无 openid 时用固定 MAC」的兜底

参考实现里原本有一段：`bus_info` 没有 `originOpenID` 时，用固定的
`02:00:00:8a:3f:19` 生成 qimei36。

这是错的 —— 所有走到这条路的请求会共用一个设备指纹，比直接失败更糟。
`bus_info` 缺 openid 说明调用链本身有问题，应该让它明确失败。

改为：

```python
if not openid:
    print("[uskey] bus_info 缺少 originOpenID，无法分配设备", flush=True)
    return "", "none"
```

`synth_qimei()` 网络失败时本来就有明确日志（`[uskey] 签发失败 (mac): 原因`），
不做伪值兜底 —— 连不上 `snowflake.qq.com` 的环境也连不上大模型，
伪造一个格式合法的 qimei36 只会把错误从「明确」变成「模糊」。

**影响**：只涉及参考实现与「无 openid」这条异常路径。
生产走 `config` 模式（真机值），不经过这段。

---

## 0.2.75 — 2026-12-14

### 每账号独立设备指纹 + 纯 Python 出票

**背景**：出票桥原本用一份固定的兜底 MAC 生成 qimei36。分发给多人使用时，
所有人会算出**同一个** qimei36 —— 等于全世界共用一台虚拟设备，上游按设备关联
就会互相踩。

**改动**（插件侧，签名全部不变）：

- `uskey-service.mjs` 新增 `fetchPairSync()`：一次拿回 `{uskey, qimei36}`。
  v4 出票桥按 `bus_info` 里的 `originOpenID` 分配设备，分两次取会拿到不同设备 → 4100404。
- `fingerprint.mjs` 新增 `pairOf()`：优先用出票服务的同源结果，失败回落旧路径。
- `protocol.mjs` 的 `marvisExt()` 改为调用 `pairOf()`，**函数签名不变**，
  所有调用方无需改动。

**出票桥（`examples/uskey-service/`）**：

- 纯 Python 实现 uskey（不再依赖 qemu / libqimei.so / bionic 垫片）
- qimei36 三级来源：真机值 → 环境变量 → 按账号随机生成并持久化
- 新增 `/devices` 查看已分配设备；`/health` 增加 `mode` / `devices` / `state_ok`
- 出票耗时 70~80ms → 17~19ms

**验证**：

- 真机值模式：生产 7 发全 200（含 14.4 万字符大请求，7.2s）
- per-device 模式：同一账号 7 发全 200；不同账号拿到不同 MAC 与 qimei36
- 同一账号二次调用复用已存设备
- 插件自带单测 16 个文件全通过

**第三方代码**：引入 MiraiHub（MIT）的 uskey 与 qimei 算法，见 `THIRD-PARTY.md`。

---

## 0.2.74 — 2026-12-07

### 归一挪到「最终 payload」处（借鉴 zuanyhuan-sudo/magpie-marvis-fix）

原来 `requestIdentity()` 自己解析 `init.body`（**原始**请求体）再归一，主流程后面还会
再解析一次。改成由调用方把**最终要发的 body** 传进来：

- `callUpstream(payload)` → `requestIdentity(payload)`
- 重试时 payload 里的 model 才是真正发出去的，归一结果更准
- 只解析一次，`body` 与 `bus_info` 用同一个值

功能等价，纯代码整洁性与准确性。测试全绿（16 个文件 / 42 项规约）。


## 0.2.73 — 2026-12-07

### 显示名统一成用户熟悉的写法

- `deepseek-v4-1-flash-261017` → **`deepseek-v4.1-flash-1017`**（点号 v4.1、1017）
- `deepseek-v4-1-flash-261017-antidowngrade` → `deepseek-v4.1-flash-1017-antidowngrade`
- `hy3` → **`hy4-flash`**（这个槽位背后跑的就是 hy4-flash）

旧名全部保留在 `LEGACY_DISPLAY_ALIASES`，已有路由组写旧名不会 400。

响应体回显扩到已知模型名（连字符版 261017 / hy4-flash 等），统一改写成对外显示名 ——
面板不会再因为「同义写法」误判成换了模型；真被换成别家模型时那个名字不在名单里，仍会透出。


## 0.2.72 — 2026-12-07

### 修 bus_info.model 与请求体不一致

上游对 `bus_info.model` 和请求体 `model` 做一致性校验，不一致直接 403 `4100404`。

0.2.71 把主槽位改成 `deepseek-v4.1-flash-external` 后，`requestIdentity()` 仍然读
**未归一**的原始 `body.model`，于是出现 `body=v4.1-flash-external / bus=main-auto`
的组合 —— 实测 `marvis/main-auto` 稳定 403。

- `requestIdentity()` 的 model 改成 `canonicalModelId(model)`，与最终发出的请求体一致
- 兜底默认值从硬编码 `"main-auto"` 改为 `DEFAULT_MODEL`
- 加一条回归锁：bus_info 的 model 必须等于请求体 model


## 0.2.71 — 2026-12-07

### 改为原生实例名（不再走入口路由）

2026-12-07 实测出腾讯的三个名字分别是什么，据此把主槽位换成真实实例名：

| 传入 model | 返回体 model |
|---|---|
| `deepseek-v4.1-flash-external` | `deepseek-v4-1-flash-261017` |
| `main-auto` | `default` |
| `deepseek-v4-1-flash-261017` | 400 无效模型id |

- 主槽位 `main-auto` → `deepseek-v4.1-flash-external`，**对外显示名不变**，
  返回体天然是真实模型名，0.2.65 的 `"default"` 改写降级为兜底
- `DEFAULT_MODEL` 跟着改
- 新增归一：`main-auto` → 新槽位，老路由组不作废
- 测试跟着换成新槽位名，并加一条旧入口兼容锁


> 每个版本一节，**一条一行**，说用户能感知的变化。
> 格式与规矩见 [UPDATING.md](./UPDATING.md)。

## 0.2.70 — 2026-12-07

**修（0.2.69 漏了 `gpt-5.4` 的槽位名，选它仍会出网）**

- `isUnavailableModel()` 拿到的是**归一后的槽位名**（`gpt-5.4-2026-03-05` → `gpt-5.4`），
  而 `providerModels()` 过滤用的是显示名 —— 名单里只写显示名会漏，实测选 `gpt-5.4`
  仍然出网、等了 34 秒才回 `503 risk_blocked`
- 名单里槽位名与显示名都列上；现在三个不可用模型一律**本地 404（约 20 ms，不出网）**

## 0.2.69 — 2026-12-07

**改（免费号用不了的三个槽位不再对外声明）**

- `claude-sonnet-4-6` / `claude-opus-4-6` / `gpt-5.4` 在免费号上回 `4130001 无效模型id`，
  列在模型目录里只会让人误选。现在加进不可用名单：**不对外声明**（`/v1/models` 看不到），
  且本地直接 404（不出网、不浪费请求、不让宿主反复探测）
- `staticModels()` 与 `providerModels()` 两个目录都过滤，行为一致
- `TABLE` 与 `MODEL_ALIASES` 不动，数字下标映射保持完整，旧路由配置不受影响
- 有权限的套餐：把这三个从 `src/context.mjs` 的 `UNAVAILABLE_MODEL_IDS` 里删掉即可恢复
- 对外声明从 8 个变成 5 个：`deepseek-v4-1-flash-261017`、`…-antidowngrade`、
  `deepseek-v4-flash-ga-260731`、`hy3`、`HY-Vision-2.0-instruct`

## 0.2.68 — 2026-12-07

**文档（补 400 / 502 的读法）**

- 故障对照表补两条：`502 context_overflow` 是**正常**的降级信号（插件已交给宿主换家）；
  `400 max input token error` 说明上游输入上限被触发，0.2.67 起会翻成 502
- 说明上游输入上限**按后端节点浮动**（同一份 49 万 tokens 请求上一发 200、这一发 400），
  调 `context` 声明治不好

## 0.2.67 — 2026-12-07

**修（上游「输入太长」的 400 不再直接甩给对话）**

- 上游偶尔回 `400 max input token error`（code 3000100）。实测同一份 49 万 tokens 的请求
  **上一发 200、这一发 400**，说明上限按后端节点浮动，不是固定窗口
- 原来把它原样透传给宿主，宿主当成客户端错误**不会换下一家**，对话直接失败
- 现在映射成 `502 context_overflow`，宿主按故障切换到下一个 provider，
  用户看到的是「慢一点但有答案」而不是报错

## 0.2.66 — 2026-12-07

**文档（把模型槽位的实测结论写清楚）**

- `hy3` 槽位背后实际跑 `hy4-flash`；路由记录里的「实际 hy4-flash」是真实情况，不是 bug
- `claude-sonnet-4-6` / `claude-opus-4-6` / `gpt-5.4` 在免费号上回 `4130001 无效模型id`，
  插件翻成 `404 model_unavailable`，magpie 会搁置；有权限的套餐未验证
- 说明响应体 `"model":"default"` 的改写只针对这一种占位符，其他模型名原样透传，
  不掩盖「槽位背后换了模型」的真实信号

## 0.2.65 — 2026-12-07

**修（0.2.64 回显错了名字，仍然是 swapped）**

- 插件对外声明的模型 id 是 `deepseek-v4-1-flash-261017`，**实际发给上游的是槽位
  `main-auto`**（`api.id`），上游回的 `model` 又是 `"default"` —— 三个名字混在一起
- 0.2.64 回显的是线上槽位名，宿主仍然判定为「换了模型」；改为回显**展示名**
  （`DISPLAY_BY_SLOT[槽位]`），与宿主记录的模型一致，swapped 不再出现
- 只替换响应体里的 `"model":"default"`，不改请求、不改用量

## 0.2.64 — 2026-12-07

**修（路由记录里显示「实际 default，很可能换成了别的模型」）**

- Marvis 上游对同一槽位回的 `model` 常常是 `"default"`（它只表示「按默认路由答的」），
  插件原样透传，宿主拿它和请求的模型名一比就标成 swapped —— 实测内容仍来自请求的模型
- 现在按 OpenAI 兼容层惯例**回显请求的模型名**：只替换 `"model":"default"` 这一种字面量，
  其余原样通过；流式按行缓冲，跨 chunk 断开的行先攒着，不会替换到半个 JSON
- 只影响响应体里的展示字段，不改上游请求，也不改用量统计

## 0.2.63 — 2026-12-07

**修（仓库元信息还指向上游）**

- `package.json` 的 `repository` / `bugs` / `homepage` 原来指向 `MYCF711/magpie-marvis`，
  改为本仓库 `try2223/magpie-marvis-2api`（npm 卡片、issue 链接才不会跳错）
- `docs/install.md` 与 README 里的 zip 示例版本号对齐到 0.2.63

## 0.2.62 — 2026-12-07

**文档（README 补齐首次使用者会卡住的地方）**

- 新增「快速开始」四步（装插件 → 配出票 → 登录 → 验证），并注明 **`.tgz` 装不上**
  （`magpie plugin add xxx.tgz` 报 `exports no OpenCode plugin function`）
- 补命令行登录 `magpie plugin login marvis`（原来只写了图形界面路径）
- 新增「多账号」一节：`accounts add`、在岗/待命、以及启用禁用只能改
  `logins.json` 的 `"on"` 再重启
- 「已知边界」补两条：**一个 qimei36 只给一台机器用**；Claude / GPT 槽位可能回落到
  DeepSeek，以响应体的 `model` 为准
- 开头注明本仓库基于 MYCF711/magpie-marvis 0.2.57 修复；NOTICE 补上上游署名

## 0.2.61 — 2026-12-07

**文档（新增「在已有的 magpie 上装这个插件」）**

- 新增 `docs/install.md`：装插件 → 配出票（Windows 放 native/ 或跑出票服务）
  → 取 qimei36 → 登录 → 验证 → 接路由 → 日常维护与故障对照
- README 的安装/边界处加上指向它的链接

## 0.2.60 — 2026-12-07

**改（提供可直接下载的成品包）**

- 包名改为 `magpie-marvis-2api`（npm 上 `magpie-marvis` 已被上游占用），
  `registry-entry.json` 与发布脚本同步
- Release 现在附两个成品包：`magpie-marvis-2api-<版本>.zip`（解开后直接
  `magpie plugin add <目录>`，不需要 git 与 npm）和 `npm pack` 的 `.tgz`
- 未配置 `NPM_TOKEN` 时 npm 步骤只记警告、不再让发版变红；成品包由 zip/tgz 提供
- README 安装说明列出三种方式：npm / `github:` / 本地 zip 目录

## 0.2.59 — 2026-12-07

**修（对话一律 4100404：uskey 是随机字节，上游 11-17 起要求现算）**

- 上游 2026-11-17 16:42 起校验 `Ual-Access-MarvisExt.uskey` 必须按**本次请求的 bus_info** 用 Beacon/Qimei SDK 现算；随机值一律 403 `{"code":4100404}`，发布后 7 小时即失效
- 新增 `MARVIS_USKEY_URL`（默认 `http://127.0.0.1:4617/uskey`）：把 bus_info 交给本机出票服务现签真票，Linux 上也能用（qemu 跑 aarch64 的 libqimei.so），不需要 Windows 的 4 个 DLL
- `marvisExt()` 现在按请求拼 bus_info（agentTag / conversationId / responseId / scene / model / nonce / openid，字段顺序不可改），uskey 与 nonce 每次重算
- 每次请求生成新的 conversation/response id，model 取自请求体；场景从写死的 `preload_summary` / `auto_discovery` 改成真实客户端的 `agent_chat` / `main`
- `qimei36()` 在本机没有 native/ 时改为向出票服务取值：它与 uskey 必须来自同一台设备，原来返回空串会整条字段漏发

## 0.2.57 — 2026-11-17

**改（4100404 风控的提示说清区别，issue #68）**

- 原来的文案只说「通常是一次性 uskey 用完了，重试即可」，但实测会出现**持续**的 4100404：同一设备/出口的
  4 个账号、11 个模型全部 `{"code":4100404,"msg":"客户端通用错误:请求被风控拦截"}`，换账号、换 UA 都一样
- 新的文案把两种情形分开：偶发一次 = 宿主重试即可；连续每次都这样 = 设备/出口被风控，停几分钟、别并发、或换出口（换账号没用）
- 状态码仍是 503 + `risk_blocked`（可重试语义不变，宿主重试逻辑不受影响）

## 0.2.56 — 2026-11-17

**修（发给上游的 UA 可能变成 `magpie/0.1.4342, AsyncOpenAI/Python 2.32.0`）**

- 模型网关要求 UA 是 Marvis agent 自己的 `AsyncOpenAI/Python 2.32.0`（换成浏览器/magpie 的 UA 会被 4100404 风控）
- 合并 magpie 传进来的头时按**原样**赋值，magpie 若用小写 `user-agent` 传自己的 UA，两处同名头会被 Headers 用逗号连成一条
