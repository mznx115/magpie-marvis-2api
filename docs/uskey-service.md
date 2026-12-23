# 出票（uskey + qimei36）—— 插件内置，不需要单独部署

> **0.4.10 起出票全部在插件内完成**（纯 JS：`generateQimei` 申请 qimei36 + `mintUskey` 现签 uskey）。
> 平时**不用部署任何服务**、不用设 `MARVIS_USKEY_URL`。
>
> 这份文档说明：出票协议长什么样、页面服务（3439）上顺手提供的 `/uskey` 兼容端点、
> 以及 `examples/uskey-service/` 那份 Python 参考实现（只作对照/自建时用）。

---

## 一、一次请求要带什么

模型网关 `POST /v1/chat/completions` 的请求头 `Ual-Access-MarvisExt` 里：

| 字段 | 是什么 | 怎么来（0.5.0） |
|---|---|---|
| `uskey` | 设备票据（**504 字符**），绑死这次请求的 `bus_info`（agentTag / conv / resp / scene / model / nonce / originOpenID） | 每次请求**本地现签**（`mintUskey`，< 1ms，不联网） |
| `qimei36` | 设备指纹（36 位 hex，服务器签发） | 面板「Marvis」页面填了（账号单独 / 全局默认）→ 直接用；**没填 → 每次请求现申请一枚**（约 50–200ms） |
| `guid` / `nonce` / `reqScene` 等 | 登录态与场景字段 | 登录时/每次请求生成，见 `src/marvis/protocol.mjs` |

两条规则（踩过的坑）：

1. **uskey 必须按「本次请求」现签**，复用/随机字节一律 `403 4100404`；同一枚 uskey 用两次以上也会被拒。
2. **qimei36 与 uskey 必须同源**（同一台设备）；2026-12-23 起同一枚新申请的 qimei **复用 1~3 次**就会被 `4100404`，
   所以不填固定值时每个请求都现申请一枚；官方客户端那枚（`%APPDATA%\Tencent\Marvis` 里读出来的）可以长期复用。

---

## 二、3439 页面服务的 `/uskey` 兼容端点（0.4.10 起）

面板「Marvis」页面背后的本地服务（`src/ui/qimei-service.mjs`，127.0.0.1:3439）带了两个端点，
形状和旧的 4617 出票桥一样，内部走同一套 JS 现申请：

```http
GET  /health   →  {"ok":true,"backend":"node","service":"marvis-qimei-page"}

POST /uskey    {"bus_info":"marvisAgentTag=main&…&originOpenID=<openid>","guid":"<guid>"}
               →  {"ok":true,"uskey":"…","len":504,"qimei36":"…","qimei_source":"fresh","backend":"node"}
```

想用别的程序来要票时可以直接打它。**插件自己平时不走它**；
只有显式设了环境变量 `MARVIS_USKEY_URL` 时，才会在「本地生成失败」时把它当兜底。

---

## 三、Python 参考实现（`examples/uskey-service/`，可选）

只给想用 Python 自建出票服务、或对照算法的人。插件不需要它。

```bash
cd examples/uskey-service
pip install httpx cryptography      # 或 apk add py3-httpx py3-cryptography
python3 uskey_service.py            # 监听 127.0.0.1:4617
```

然后让 magpie 指向它（**仅当你要用它兜底时**）：

```bash
systemctl edit magpie
# [Service]
# Environment=MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey
systemctl daemon-reload && systemctl restart magpie
```

端点：

```http
GET  /health    → {"ok":true,"backend":"python",…}
GET  /devices   → 已存在的账号设备表（仅非 fresh 模式会用）
POST /uskey     {"bus_info":"…","guid":"…","fresh":true}
                → {"ok":true,"uskey":"…","len":504,"qimei36":"…","qimei_source":"fresh:<mac>"}
POST /devices/forget  {"openid":"…"}          保留设备记录（非 fresh 模式）
```

- `fresh: true`（插件 0.4.4 起每次都会带）：随机 MAC → 向 `snowflake.qq.com` 申请新 qimei36 → 现签 504 uskey；
  **不落盘、不复用**，这就是现在的默认路径。
- 不带 `fresh` 时才会走旧行为（按 `originOpenID` 存一份 `qimei-devices.json`，同账号固定设备）—— 仅留作对照。
- 环境变量：`USKEY_PORT`（默认 4617）。qimei36 的固定值请在**插件页面**里填（不再用环境变量）。

> 0.4.5 起 uskey 只有 **504 字符**一版（`mint_uskey(short=False)`）；0.3.23 实验过的 524 字符（v2）已被上游拒
> （我们自己签的 v2 一律 4100404），代码已删。

---

## 四、常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `4100404` 且 QIMEI36 留空 | 每请求新申请的 qimei 用太多 / 该出口被风控 | 面板填一枚官方 QIMEI36（全局或按账号）；看冷却剩余；降低 maxRPM |
| `4100404` 且填了固定 QIMEI36 | 这枚设备的信任度掉了 / 出口问题 | 换一枚（重新用脚本从官方客户端取，或换机器）；冷却到期再试 |
| `qimei36 unavailable` | 连不上 `snowflake.qq.com` | 检查网络/代理 |
| 插件报「无法连接出票服务」 | 配了 `MARVIS_USKEY_URL` 但服务没起 | 看 `/health`，或删掉这个环境变量走内置 JS |
| `ModuleNotFoundError: httpx`（仅参考实现） | 依赖没装 | `pip install httpx cryptography` |

**不做伪造兜底**：连不上 `snowflake.qq.com` 的环境也连不上大模型，应明确失败，而不是给假指纹。

---

## 五、算法来源

`uskey_local.py` / `src/marvis/local-uskey.mjs` 与 `qimei_pkg/` 移植自
[MiraiHub](https://github.com/xiaofan6ya/MiraiHub)（MIT），版权声明见仓库根目录 `THIRD-PARTY.md`。
