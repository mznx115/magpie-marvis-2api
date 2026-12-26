#!/usr/bin/env python3
"""下载量与仓库流量的每日快照（参考 yy158358/marvis-proxy 的做法）。

跑在 GitHub Actions 里（.github/workflows/stats.yml），也可以本地手动跑：

    GITHUB_REPOSITORY=try2223/magpie-marvis-2api GITHUB_TOKEN=ghp_xxx python3 tools/stats_snapshot.py

输出三个地方：
    stats/history.json   每日一条记录（同一天重复跑会覆盖当天那条）
    stats/summary.json   当前合计（给 shields 动态徽章用）
    stats/chart.png      --chart-out 指定时生成的折线图（README 直接引用）
    stats/README.md      给人看的表格（最近 30 天 + 当前各版本）
    README.md            更新 <!-- stats-chart:start --> ... <!-- stats-chart:end --> 之间的折线图

只用标准库，不引第三方依赖。
流量接口（views / clones）需要 push 权限的 PAT：Actions 自带的 GITHUB_TOKEN
访问 /traffic/* 会被拒（403），这时脚本只跳过流量、不影响下载量统计。
想带上流量：在仓库 Secrets 里加一个 TRAFFIC_TOKEN（classic PAT，勾 repo）。
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API = "https://api.github.com"
REPO = os.environ.get("GITHUB_REPOSITORY") or "try2223/magpie-marvis-2api"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATS = os.path.join(ROOT, "stats")
HISTORY = os.path.join(STATS, "history.json")
SUMMARY = os.path.join(STATS, "summary.json")
PAGE = os.path.join(STATS, "README.md")
README = os.path.join(ROOT, "README.md")
CHART_START = "<!-- stats-chart:start -->"
CHART_END = "<!-- stats-chart:end -->"
CHART_DAYS = 30
CHART_BASE = "https://quickchart.io/chart"
KEEP_DAYS = 400
SHOW_DAYS = 30


def token():
    return os.environ.get("TRAFFIC_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""


def fetch(url, auth=None):
    req = urllib.request.Request(url)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "magpie-marvis-2api-stats")
    if auth:
        req.add_header("Authorization", "Bearer " + auth)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp), resp.headers.get("Link", "")


def get_all(path, auth=None):
    """按 Link 头翻页，返回全部记录（带 token，否则 60 次/小时就被限流）。"""
    auth = auth or token()
    url, out = API + path, []
    for _ in range(20):
        data, link = fetch(url, auth)
        out.extend(data if isinstance(data, list) else [data])
        nxt = [p for p in link.split(",") if 'rel="next"' in p]
        if not nxt:
            break
        url = nxt[0].split(";")[0].strip().strip("<>")
    return out


def safe(path, auth=None):
    try:
        return fetch(API + path, auth)[0]
    except urllib.error.HTTPError as exc:
        print("跳过 %s：HTTP %s" % (path, exc.code), file=sys.stderr)
    except Exception as exc:
        print("跳过 %s：%s" % (path, exc), file=sys.stderr)
    return None


def classify(name):
    """附件分类：安装包 / 脚本 / 校验。"""
    n = (name or "").lower()
    if "sha256" in n or n.endswith(".sha256") or n.endswith(".sig"):
        return "checksums"
    if n.endswith(".zip") or n.endswith(".tgz") or n.endswith(".tar.gz"):
        return "packages"
    if n.endswith(".ps1") or n.endswith(".py") or n.endswith(".mjs") or n.endswith(".js") or n.endswith(".sh"):
        return "scripts"
    return "others"


def collect():
    releases = get_all("/repos/%s/releases?per_page=100" % REPO)
    versions = {}
    for rel in releases:
        tag = rel.get("tag_name") or "?"
        item = {"total": 0, "packages": 0, "scripts": 0, "checksums": 0, "others": 0, "assets": {}}
        for asset in rel.get("assets") or []:
            name = asset.get("name") or "?"
            n = asset.get("download_count") or 0
            item["assets"][name] = n
            item["total"] += n
            item[classify(name)] += n
        versions[tag] = item

    repo = safe("/repos/%s" % REPO) or {}
    traffic = {}
    for key, path in (("views", "/traffic/views"), ("clones", "/traffic/clones")):
        data = safe("/repos/%s%s" % (REPO, path), token())
        if data:
            traffic[key] = data.get("count") or 0
            traffic[key + "_unique"] = data.get("uniques") or 0

    return {
        "versions": versions,
        "total": sum(v["total"] for v in versions.values()),
        "packages": sum(v["packages"] for v in versions.values()),
        "scripts": sum(v["scripts"] for v in versions.values()),
        "checksums": sum(v["checksums"] for v in versions.values()),
        "others": sum(v["others"] for v in versions.values()),
        "assets": sum(len(v["assets"]) for v in versions.values()),
        "stars": repo.get("stargazers_count"),
        "forks": repo.get("forks_count"),
        "open_issues": repo.get("open_issues_count"),
        "traffic": traffic,
    }


def load_history():
    try:
        with open(HISTORY, encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict) and isinstance(data.get("days"), list):
            return data
        if isinstance(data, list):
            return {"updated": None, "days": data}
    except (OSError, ValueError):
        pass
    return {"updated": None, "days": []}


def today():
    return os.environ.get("STATS_DATE") or datetime.now(timezone.utc).strftime("%Y-%m-%d")


def save_history(hist, snap, day):
    row = {"date": day}
    for key in ("total", "packages", "scripts", "checksums", "others", "assets", "stars", "forks", "open_issues"):
        if snap.get(key) is not None:
            row[key] = snap[key]
    row.update({k: v for k, v in snap["traffic"].items()})
    days = [d for d in hist["days"] if d.get("date") != day]
    days.append(row)
    days.sort(key=lambda d: d.get("date") or "")
    hist["days"] = days[-KEEP_DAYS:]
    hist["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    hist["latest"] = {k: snap[k] for k in ("total", "packages", "scripts", "checksums", "others", "assets",
                                           "stars", "forks", "open_issues") if snap.get(k) is not None}
    hist["latest"]["versions"] = snap["versions"]
    return hist


def delta(rows, idx, key):
    if idx <= 0:
        return None
    cur, prev = rows[idx].get(key), rows[idx - 1].get(key)
    if cur is None or prev is None:
        return None
    return cur - prev


def fmt(value):
    return "—" if value is None else "{:,}".format(value)


def render(hist, snap):
    rows = hist["days"][-SHOW_DAYS:]
    lines = [
        "# 下载量统计",
        "",
        "每天由 [`.github/workflows/stats.yml`](../.github/workflows/stats.yml) 抓一次，"
        "数据来自 GitHub REST API（release 附件的 `download_count`），原始记录见 "
        "[`history.json`](history.json)。",
        "",
        "**统计口径**：只算 release 附件。源码自动生成的 zip/tar.gz（GitHub 不提供计数）"
        "和 clone 都不在内；校验文件、脚本单独列出，不当成一次安装。",
        "",
        "## 当前合计",
        "",
        "| 项目 | 数量 |",
        "| --- | ---: |",
        "| 总下载 | **%s** |" % fmt(snap["total"]),
        "| 安装包（zip/tgz）| %s |" % fmt(snap["packages"]),
        "| 脚本（ps1 等）| %s |" % fmt(snap["scripts"]),
        "| 校验文件 | %s |" % fmt(snap["checksums"]),
        "| 附件数 | %s |" % fmt(snap["assets"]),
    ]
    if snap.get("stars") is not None:
        lines.append("| Star / Fork | %s / %s |" % (fmt(snap["stars"]), fmt(snap["forks"])))
    lines += ["", "## 各版本（按总下载排序）", "", "| 版本 | 合计 | 安装包 | 脚本 | 校验 |", "| --- | ---: | ---: | ---: | ---: |"]
    for tag, item in sorted(snap["versions"].items(), key=lambda kv: -(kv[1]["total"]))[:30]:
        lines.append("| %s | %s | %s | %s | %s |" % (tag, fmt(item["total"]), fmt(item["packages"]),
                                                     fmt(item["scripts"]), fmt(item["checksums"])))
    if snap["traffic"]:
        lines += ["", "## 最近 14 天流量", "", "| 项目 | 次数 | 独立访客 |", "| --- | ---: | ---: |"]
        if "views" in snap["traffic"]:
            lines.append("| 浏览 | %s | %s |" % (fmt(snap["traffic"]["views"]),
                                                 fmt(snap["traffic"].get("views_unique"))))
        if "clones" in snap["traffic"]:
            lines.append("| 克隆 | %s | %s |" % (fmt(snap["traffic"]["clones"]),
                                                 fmt(snap["traffic"].get("clones_unique"))))
    lines += ["", "## 每日增量（最近 %d 天）" % SHOW_DAYS, "",
              "「新增」是相对上一条快照的差值；两次快照之间如果有人删了 release，"
              "差值会是负数，属正常。", "",
              "| 日期 | 总下载 | 新增 | Star | 浏览 | 克隆 |",
              "| --- | ---: | ---: | ---: | ---: | ---: |"]
    for idx in range(len(rows) - 1, -1, -1):
        r = rows[idx]
        d_total = delta(rows, idx, "total")
        lines.append("| %s | %s | %s | %s | %s | %s |" % (
            r.get("date"), fmt(r.get("total")),
            "—" if d_total is None else ("+%d" % d_total if d_total >= 0 else str(d_total)),
            fmt(r.get("stars")), fmt(r.get("views")), fmt(r.get("clones"))))
    lines += ["", "> 更新时间：%s（UTC）" % (hist.get("updated") or ""), ""]
    return "\n".join(lines)


def chart_url(hist):
    """每日累计下载的折线图地址（QuickChart 按 URL 里的数据画，仓库不放图片）。"""
    rows = hist["days"][-CHART_DAYS:]
    labels = [str(r.get("date") or "")[5:] for r in rows]
    data = [int(r.get("total") or 0) for r in rows]
    cfg = {
        "type": "line",
        "data": {
            "labels": labels,
            "datasets": [{
                "label": "累计下载",
                "data": data,
                "borderColor": "#1f6feb",
                "backgroundColor": "rgba(31,111,235,0.12)",
                "fill": True,
                "tension": 0.3,
                "borderWidth": 2,
                "pointRadius": 2,
            }],
        },
        "options": {
            "legend": {"display": False},
            "plugins": {"datalabels": {"display": False}},
            "scales": {"yAxes": [{"ticks": {"beginAtZero": False}}]},
        },
    }
    query = urllib.parse.urlencode({
        "c": json.dumps(cfg, ensure_ascii=False, separators=(",", ":")),
        "w": "760", "h": "280", "bkg": "white", "f": "png",
    })
    return CHART_BASE + "?" + query


def render_chart(hist):
    return "![每日累计下载](%s)" % chart_url(hist)


def update_readme(hist):
    try:
        with open(README, encoding="utf-8") as fh:
            text = fh.read()
    except OSError as exc:
        print("跳过 README：%s" % exc, file=sys.stderr)
        return
    start, end = text.find(CHART_START), text.find(CHART_END)
    if start < 0 or end < start:
        print("跳过 README：没找到 %s / %s 标记" % (CHART_START, CHART_END), file=sys.stderr)
        return
    block = CHART_START + "\n" + render_chart(hist) + "\n" + CHART_END
    new = text[:start] + block + text[end + len(CHART_END):]
    if new != text:
        with open(README, "w", encoding="utf-8") as fh:
            fh.write(new)



def render_chart_png(hist, path, snap=None):
    """画下载量图，供 README 引用（放在 stats 分支，主分支不用改）。

    历史不足 3 天时（只有今天一条）不画"一条线/一整块柱子"，改画**各版本累计下载 Top 10**，
    信息量更大也不难看；攒够 3 天后自动切回每日累计折线。
    """
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except Exception as exc:  # 没装 matplotlib 就跳过
        print("跳过 chart.png：%s" % exc, file=sys.stderr)
        return False

    days = [d for d in hist.get("days", []) if d.get("date")]
    versions = (snap or {}).get("versions") or {}
    fig, ax = plt.subplots(figsize=(9, 3.4), dpi=140)

    if len(days) >= 3:
        xs = [d["date"] for d in days]
        ys = [d.get("total") or 0 for d in days]
        ax.plot(range(len(xs)), ys, marker="o", linewidth=2, color="#2563eb")
        ax.fill_between(range(len(xs)), ys, min(ys) * 0.98 if min(ys) else 0, alpha=0.12, color="#2563eb")
        ax.set_xticks(range(len(xs)))
        ax.set_xticklabels([x[5:] for x in xs], rotation=45, ha="right", fontsize=8)
        for i, y in enumerate(ys):
            ax.annotate("{:,}".format(y), (i, y), textcoords="offset points", xytext=(0, 6),
                        ha="center", fontsize=7, color="#334155")
        ax.set_title("Marvis plugin — cumulative release downloads", fontsize=10)
        ax.set_ylabel("downloads", fontsize=8)
    else:
        # 取「最近发布」的 12 个版本（releases 接口本身按新→旧返回，dict 保持插入顺序），
        # 而不是按下载量取 top —— 否则刚发的版本永远是 0，图上就看不到最新版了。
        def vkey(tag):
            import re as _re
            nums = [int(x) for x in _re.findall(r"\d+", str(tag))][:4]
            while len(nums) < 4:
                nums.append(0)
            return tuple(nums)

        recent = sorted(versions.items(), key=lambda kv: vkey(kv[0]), reverse=True)[:12]
        if not recent:
            plt.close(fig)
            return False
        labels = [t for t, _ in recent][::-1]
        values = [(v.get("total") or 0) for _, v in recent][::-1]
        bars = ax.barh(range(len(labels)), values, color="#2563eb", height=0.62)
        ax.set_yticks(range(len(labels)))
        ax.set_yticklabels(["v" + l.lstrip("v") for l in labels], fontsize=8)
        for b, v in zip(bars, values):
            ax.annotate("{:,}".format(v), (b.get_width(), b.get_y() + b.get_height() / 2),
                        textcoords="offset points", xytext=(4, 0), va="center", fontsize=7, color="#334155")
        ax.set_title("Marvis plugin — downloads, latest 12 releases", fontsize=10)
        ax.set_xlabel("downloads", fontsize=8)
        total = (snap or {}).get("total")
        if total:
            ax.annotate("total {:,}".format(total), xy=(1, 1), xycoords="axes fraction",
                        xytext=(0, 6), textcoords="offset points", ha="right", va="bottom",
                        fontsize=7, color="#64748b")

    ax.grid(axis="x" if len(days) < 3 else "y", alpha=0.25, linewidth=0.6)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    fig.tight_layout()
    fig.savefig(path, format="png")
    plt.close(fig)
    return True

def main():
    try:
        snap = collect()
    except Exception as exc:  # 例如 API 限流：不写数据，但仍用已有 history 重画图表
        print("抓快照失败（%s），改用已有 history 重画图表" % exc, file=sys.stderr)
        hist = load_history()
        chart_out = None
        for i, a in enumerate(sys.argv):
            if a == "--chart-out" and i + 1 < len(sys.argv):
                chart_out = sys.argv[i + 1]
        if chart_out:
            render_chart_png(hist, chart_out, (hist.get("latest") and {"versions": hist["latest"].get("versions") or {}, "total": hist["latest"].get("total")}))
        return
    hist = save_history(load_history(), snap, today())
    os.makedirs(STATS, exist_ok=True)
    with open(HISTORY, "w", encoding="utf-8") as fh:
        json.dump(hist, fh, ensure_ascii=False, indent=2, sort_keys=True)
        fh.write("\n")
    with open(PAGE, "w", encoding="utf-8") as fh:
        fh.write(render(hist, snap))
    with open(SUMMARY, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "total": snap["total"],
                "packages": snap["packages"],
                "scripts": snap["scripts"],
                "checksums": snap["checksums"],
                "assets": snap["assets"],
                "stars": snap.get("stars"),
                "forks": snap.get("forks"),
                "open_issues": snap.get("open_issues"),
                "updated": hist["updated"],
            },
            fh,
            ensure_ascii=False,
            indent=2,
            sort_keys=True,
        )
        fh.write("\n")
    chart_out = None
    for i, a in enumerate(sys.argv):
        if a == "--chart-out" and i + 1 < len(sys.argv):
            chart_out = sys.argv[i + 1]
    if chart_out:
        render_chart_png(hist, chart_out, snap)
    if "--no-readme" not in sys.argv:
        update_readme(hist)
    print("总下载 %d（安装包 %d + 脚本 %d + 校验 %d + 其他 %d），%d 个版本，已写入 stats/"
          % (snap["total"], snap["packages"], snap["scripts"], snap["checksums"], snap["others"],
             len(snap["versions"])))
    if not snap["traffic"]:
        print("提示：没拿到流量数据（Actions 默认 token 无 /traffic 权限），本次只记下载量。",
              file=sys.stderr)


if __name__ == "__main__":
    main()
