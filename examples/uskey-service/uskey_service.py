#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本机出票服务 v4：纯 Python 现算 uskey + 按账号隔离设备身份。

POST /uskey   {"bus_info": "...", "guid": "..."}  -> {"ok":true,"uskey":"...","len":N,"qimei_source":"..."}
GET  /health  -> {"ok":true,"devices":N,"backend":"python","sources":{...}}
GET  /devices -> {"ok":true,"devices":{openid:{mac,qimei36,source,created}}}

qimei36 来源优先级（按请求里的 originOpenID 逐个解析）：
  1. 环境变量 MARVIS_QIMEI36          （全局强制，运维用）
  2. config.json（同目录，或 MARVIS_CONFIG 指定）的 marvis_qimei36
     —— 只绑定一个账号（owner，首个请求方），其他账号一律走随机设备
  3. data/qimei-devices.json 里该 openid 的历史记录
  4. 都没有 → 生成随机单播 MAC → 向服务器签发 → 落盘（每账号独立设备）

算法：MiraiHub（MIT, Copyright (c) 2026 HanHan666666）
      uskey_local.py / qimei_generate.py
"""
import asyncio
import json
import os
import re
import secrets
import sys
import threading
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _HERE)
sys.path.insert(0, os.path.join(_HERE, "qimei_pkg"))

from uskey_local import mint_uskey, mint_uskey_v2  # noqa: E402

# 0.4.3 起默认 504（v1，上游接受）；设 MARVIS_USKEY_V1=0 切 524（v2，对照用）
USKEY_V1 = os.environ.get("MARVIS_USKEY_V1", "1") != "0"

CONFIG_PATH = os.environ.get("MARVIS_CONFIG") or os.path.join(_HERE, "config.json")
STATE_PATH = os.environ.get("MARVIS_STATE") or os.path.join(_HERE, "qimei-devices.json")
PORT = int(os.environ.get("USKEY_PORT", "4617"))
TZ = timezone(timedelta(hours=8))

_LOCK = threading.Lock()
_MEM = {}          # openid -> {mac, qimei36, source, created}
_STATE_OK = True   # 落盘失败时只警告，不影响出票


def _now():
    return datetime.now(TZ).isoformat(timespec="seconds")


def _load_state():
    global _STATE_OK
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}
    except Exception as e:
        print("[uskey] state 读取失败: %s" % e, flush=True)
        _STATE_OK = False
        return {}


def _save_state():
    global _STATE_OK
    try:
        os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_MEM, f, ensure_ascii=False, indent=2, sort_keys=True)
        os.chmod(tmp, 0o600)
        os.replace(tmp, STATE_PATH)
    except Exception as e:
        _STATE_OK = False
        print("[uskey] state 写入失败: %s" % e, flush=True)


def _config_qimei():
    try:
        with open(CONFIG_PATH, encoding="utf-8-sig") as f:
            return (json.load(f).get("marvis_qimei36") or "").strip()
    except Exception:
        return ""


def random_mac():
    """随机本地管理单播 MAC：首字节 0x02 或 0x06/0x0a/0x0e，保证 &1==0。"""
    b = bytearray(secrets.token_bytes(6))
    b[0] = 0x02 | (b[0] & 0xFC)
    if not any(b):
        b[5] = 0x01
    return ":".join("%02x" % x for x in b)


def synth_qimei(mac):
    """向服务器签发 qimei36。确定性：同一 MAC 永远同一结果。"""
    try:
        from qimei_pkg import qimei_generate as qg
        import httpx
    except Exception as e:
        print("[uskey] 合成组件不可用: %s" % e, flush=True)
        return ""

    async def go():
        cfg = qg.load_config(os.path.join(_HERE, "qimei_default.json"))
        async with httpx.AsyncClient(trust_env=False) as c:
            return await qg.generate(mac, cfg, client=c)

    try:
        return asyncio.run(go())
    except Exception as e:
        print("[uskey] 签发失败 (%s): %s" % (mac, str(e)[:120]), flush=True)
        return ""


def openid_from_bus_info(bus_info):
    """bus_info 里的 originOpenID 就是账号的唯一标识。"""
    for part in bus_info.split("&"):
        if part.startswith("originOpenID="):
            v = part.split("=", 1)[1].strip()
            if v:
                return v
    return ""


def qimei_for(openid):
    """按 openid 解析 qimei36，返回 (qimei36, source)。"""
    # ① 环境变量：全局强制
    env = (os.environ.get("MARVIS_QIMEI36") or "").strip()
    if env:
        return env, "env"

    # ② config 里的真机值：固定绑定一个账号（owner），不转手
    #    · 首个来请求的账号成为 owner，永久记住它的 openid
    #    · 其他账号一律走随机设备；owner 被删期间真机值闲置，不转让
    #    · owner 账号加回来即重新启用
    cfg = _config_qimei()
    if cfg and openid:
        with _LOCK:
            owner = _MEM.get("_real_owner", "")
            if not owner:
                owner = openid
                _MEM["_real_owner"] = owner
                print("[uskey] 账号 %s.. 绑定真机 qimei36（owner，固定）"
                      % openid[:8], flush=True)
            if openid == owner:
                rec = _MEM.get(openid)
                if not isinstance(rec, dict) or not rec.get("qimei36"):
                    _MEM[openid] = {"mac": "real-device", "qimei36": cfg,
                                    "source": "real", "created": _now()}
                _save_state()
                return cfg, "real-owner"
        # 非 owner 继续往下走随机路径
    elif cfg:
        return cfg, "config"

    # ③ bus_info 里没有 originOpenID —— 说明调用链本身有问题。
    #    不做"固定 MAC"兜底：那会让所有这类请求共用一个设备，比失败更糟。
    if not openid:
        print("[uskey] bus_info 缺少 originOpenID，无法分配设备", flush=True)
        return "", "none"

    # ④ 账号级：内存/磁盘里有就用
    with _LOCK:
        rec = _MEM.get(openid)
        if rec and rec.get("qimei36"):
            return rec["qimei36"], "device:" + rec.get("mac", "")

        # ⑤ 首次见到这个账号 → 生成随机 MAC 并签发
        mac = random_mac()
        q = synth_qimei(mac)
        if not q:
            return "", "none"
        _MEM[openid] = {"mac": mac, "qimei36": q,
                        "source": "generated", "created": _now()}
        _save_state()
        print("[uskey] 新账号 %s.. → 设备 %s → qimei36 %s…"
              % (openid[:8], mac, q[:12]), flush=True)
        return q, "new:" + mac


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("[uskey] " + (fmt % args) + "\n")
        sys.stderr.flush()

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            with _LOCK:
                n = len([r for r in _MEM.values()
                         if isinstance(r, dict) and r.get("qimei36")])
            mode = "env" if os.environ.get("MARVIS_QIMEI36") else (
                "config" if _config_qimei() else "per-device")
            return self._json(200, {"ok": True, "backend": "python", "mode": mode,
                                    "devices": n, "state_ok": _STATE_OK})
        if path == "/devices":
            with _LOCK:
                mask = {}
                owner = _MEM.get("_real_owner") or ""
                for oid, r in _MEM.items():
                    if oid == "_real_owner" or not isinstance(r, dict):
                        continue
                    mask[oid[:8] + "…"] = {
                        "mac": r.get("mac"),
                        "qimei36": (r.get("qimei36") or "")[:12] + "…",
                        "source": r.get("source"),
                        "created": r.get("created"),
                        "real_owner": (oid == owner)}
            return self._json(200, {"ok": True, "devices": mask,
                                    "real_owner": (owner[:8] + "…") if owner else "",
                                    "state_ok": _STATE_OK})
        if path == "/qimei36":
            # 兼容旧的单值接口：不带参数时返回"全局值"，没有则说明需要用 /uskey
            cfg = _config_qimei() or (os.environ.get("MARVIS_QIMEI36") or "").strip()
            if cfg:
                return self._json(200, {"ok": True, "qimei36": cfg, "source": "global"})
            return self._json(200, {"ok": False, "qimei36": "",
                                    "source": "per-device",
                                    "note": "qimei36 按账号分配，请用 POST /uskey"})
        return self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        path0 = self.path.split("?")[0]

        if path0 == "/devices/forget":
            # 删除账号时调用：清掉它的设备记录。
            # 注意：不清 _real_owner —— owner 被删期间真机值闲置，该号回来即复用，
            # 其他账号永不接管（用户 2026-12-14 定的规则）。
            try:
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"{}")
            except Exception:
                body = {}
            oid = (body.get("openid") or "").strip()
            if not oid:
                return self._json(400, {"ok": False, "error": "openid required"})
            purge = bool(body.get("purge"))
            with _LOCK:
                was_owner = (_MEM.get("_real_owner") == oid)
                if purge:
                    removed = _MEM.pop(oid, None)
                else:
                    removed = None   # 默认保留设备记录
                # 不清 _real_owner：owner 被删期间真机值闲置，该号回来即复用
                _save_state()
            print("[uskey] forget %s..  %s  owner=%s"
                  % (oid[:8],
                     "彻底删除记录" if purge else "保留设备记录（重加即恢复）",
                     "是（真机值闲置，该号回来即复用）" if was_owner else "否"),
                  flush=True)
            return self._json(200, {"ok": True, "purged": purge,
                                    "removed": bool(removed), "kept": not purge,
                                    "was_owner": was_owner})

        if path0 != "/uskey":
            return self._json(404, {"ok": False, "error": "not found"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception as e:
            return self._json(400, {"ok": False, "error": "bad json: %s" % e})

        bus_info = (body.get("bus_info") or "").strip()
        if not bus_info:
            return self._json(400, {"ok": False, "error": "bus_info required"})

        openid = openid_from_bus_info(bus_info)
        if body.get("fresh"):
            # 0.4.4：每次请求现申请一枚新 qimei（不落盘、不复用）
            mac = random_mac()
            qimei, source = synth_qimei(mac), "fresh:" + mac
        else:
            qimei, source = qimei_for(openid)
        if not qimei:
            return self._json(503, {"ok": False, "error": "qimei36 unavailable",
                                    "qimei_source": source})
        try:
            ticket = (mint_uskey(qimei, bus_info, short=False) if USKEY_V1
                      else mint_uskey_v2(qimei, bus_info))
        except Exception as e:
            return self._json(500, {"ok": False, "error": str(e)[:200]})
        if not ticket:
            return self._json(500, {"ok": False, "error": "mint returned empty"})
        return self._json(200, {"ok": True, "uskey": ticket, "len": len(ticket),
                                "qimei36": qimei, "qimei_source": source,
                                "backend": "python"})


def _bootstrap():
    """启动时把磁盘记录读进内存；若配置了真机值则顺带打印。"""
    with _LOCK:
        for oid, rec in _load_state().items():
            if oid == "_real_owner":
                _MEM["_real_owner"] = rec if isinstance(rec, str) else ""
                continue
            if isinstance(rec, dict) and rec.get("qimei36"):
                _MEM[oid] = rec
    cfg = _config_qimei()
    env = (os.environ.get("MARVIS_QIMEI36") or "").strip()
    if env:
        print("[uskey] 全局强制 qimei36（env），忽略账号级分配", flush=True)
    elif cfg:
        _o = _MEM.get("_real_owner") or ""
        print("[uskey] 真机 qimei36 %s… 固定绑定账号 %s（其余走随机）"
              % (cfg[:12], (_o[:8] + "..") if _o else "未绑定，等首个账号"),
              flush=True)
    else:
        print("[uskey] 未配置真机值 → 按 originOpenID 分配独立随机设备，已存 %d 个"
              % len(_MEM), flush=True)


if __name__ == "__main__":
    _bootstrap()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print("[uskey] listening on 127.0.0.1:%d  backend=python" % PORT, flush=True)
    srv.serve_forever()
