# 出票桥（可选，不是必需的）

> **0.2.85 起插件内建了纯 JS 出票实现，装完直接用，不需要部署任何服务。**
> 这份文档讲的是**可选**的自建出票桥：当你有多台机器共用一个账号池、
> 需要统一分配设备身份时才需要它。

出票桥做的事：接收 `bus_info`，按 `originOpenID` 分配一台虚拟设备，
返回 `{uskey, qimei36}`。它的价值是**跨进程持久化** —— 设备表存在磁盘上，
多台 magpie 实例读同一份，不会各算各的。

单机部署不需要它。插件自己会派生设备（按 openid 的 sha256，确定性），
重启、换机都不换设备。

---

## 一、你需要什么

```bash
# Python 3.8+，两个依赖：
pip install httpx cryptography
```

就这两个。没有其他第三方包，不需要 qemu，不需要 Windows。

> Alpine / 某些发行版用系统包更省事：
> `apk add py3-httpx py3-cryptography` 或 `apt install python3-httpx python3-cryptography`

---

## 二、三步跑起来

```bash
# 1. 进目录
cd examples/uskey-service

# 2. 起服务（默认 127.0.0.1:4617）
python3 uskey_service.py

# 3. 在 magpie 的 unit 里加一行，然后重启 magpie
Environment=MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey
```

**不需要配 qimei36，不需要任何环境变量。**

---

## 三、qimei36 是怎么来的（重点）

首次请求时，服务按 `bus_info` 里的 `originOpenID` 逐个分配设备：

```
① 环境变量 MARVIS_QIMEI36          全局强制（运维用，一般不设）
② config.json 的 marvis_qimei36   真机值，如果你有的话
③ qimei-devices.json 里该 openid    历史记录，第二次起走这里
④ 都没有 → 生成随机单播 MAC → 向 snowflake.qq.com 申请 → 落盘
```

第 ④ 步的产物长这样：

```json
{
  "5A428647C87D7ADC9DF0DC7E192CF0C1": {
    "created": "2026-12-14T05:08:40+08:00",
    "mac": "86:c6:c7:03:dc:20",
    "qimei36": "70379798762996ef1ef2cfba30001a41ac0e",
    "source": "generated"
  }
}
```

**每个账号一台独立虚拟设备**，不是所有账号共用一个。生成一次后永久复用。

### 想固定用某个设备（真机值单绑）

手里有从真实 Marvis 客户端抠出来的 qimei36 时，**只能给一个账号用**：

```json
// config.json（与 uskey_service.py 同目录）
{"marvis_qimei36": "ae4d11adae8bf584ed1aed8730001911ac06"}
```

规则：

| 情况 | 行为 |
|---|---|
| 第一个来请求的账号 | 绑定真机值，永久记住（`_real_owner`） |
| 其他账号 | 一律随机 MAC → 向官方申请独立 qimei36 |
| 绑定的账号被删 | 真机值**闲置**，不转给别的账号 |
| 绑定的账号加回来 | 自动重新启用真机值 |
| 想换绑 | 删 `qimei-devices.json` 里的 `_real_owner` 字段，重启 |

**为什么不共用**：上游按「设备指纹 + 登录态 + 出口 IP」关联，
同一 qimei36 挂 N 个号会被看成"一台设备批量操作"，号越多风险越高。

**没有真机值怎么办**：什么都不用配，全部账号走随机设备即可 ——
这才是主路径，真机值只是少数人手里才有的特例。

删号时调一次接口：

```bash
# 默认：保留设备记录，该账号加回来时恢复原设备（推荐）
curl -X POST localhost:4617/devices/forget -d '{"openid":"<账号openid>"}'

# 彻底删除记录，重加时重新随机（只有当你想重置这个号的设备时才用）
curl -X POST localhost:4617/devices/forget -d '{"openid":"<账号openid>","purge":true}'
```

**设备按 openid 永久绑定**：删号不会丢设备，重加即恢复同一台。
真机值的 owner 也一样 —— 删了闲置，加回来自动复用。

真机值从装了 Marvis 客户端的机器取，见 README 的「取 qimei36」一节。

---

## 四、文件都在同目录

```
uskey_service.py       HTTP 服务（约 250 行）
uskey_local.py         uskey 算法（MiraiHub，MIT）
qimei_pkg/             qimei36 申请（MiraiHub，MIT，6 个模块）
qimei_default.json     申请用的固定参数
qimei-devices.json     运行时生成，存各账号设备（别提交到仓库）
```

**全部相对路径，整个目录拷到哪里都能跑。**

---

## 五、可调的环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `USKEY_PORT` | `4617` | 监听端口 |
| `MARVIS_QIMEI36` | 空 | 全局强制设备指纹 |
| `MARVIS_CONFIG` | `./config.json` | 读真机值的配置文件路径 |
| `MARVIS_STATE` | `./qimei-devices.json` | 设备表落盘位置 |

---

## 六、验证

```bash
# 1. 健康检查
curl http://127.0.0.1:4617/health
# {"ok":true,"backend":"python","mode":"per-device","devices":0,"state_ok":true}

# 2. 看已分配的设备
curl http://127.0.0.1:4617/devices

# 3. 出一张票
curl -X POST http://127.0.0.1:4617/uskey \
  -H 'Content-Type: application/json' \
  -d '{"bus_info":"marvisAgentTag=main&...&originOpenID=<你的openid>","guid":"<你的guid>"}'
# {"ok":true,"uskey":"CsDVDCER…","len":504,"qimei36":"…","qimei_source":"device:86:c6:…"}
```

`uskey` 有 **504 字符**（0.4.5 起只此一版；524 的 v2 已删）、`qimei_source` 不是 `none`，就说明通了。
0.4.4 起每次请求请带 `"fresh": true` 让桥现生成一台新设备（不落盘）。

---

## 七、出错怎么办

| 现象 | 原因 | 处理 |
|---|---|---|
| `qimei36 unavailable` | 连不上 snowflake.qq.com | 检查网络 / 配代理 |
| `合成组件不可用: No module named` | 少了 `qimei_pkg/` 目录 | 整个目录一起拷，别只拷 py 文件 |
| `ModuleNotFoundError: httpx` | 依赖没装 | `pip install httpx cryptography` |
| 插件报「无法连接出票服务」 | 端口不对 / 服务没起 | 看 `/health`，确认 `MARVIS_USKEY_URL` |

**不做伪造兜底**：连不上 `snowflake.qq.com` 的环境，也连不上大模型，那时应该让它明确失败，而不是给一个假指纹把错误藏起来。

---

## 八、算法来源

`uskey_local.py` 和 `qimei_pkg/` 移植自 [MiraiHub](https://github.com/xiaofan6ya/MiraiHub)（MIT），
版权声明见仓库根目录 `THIRD-PARTY.md`。
