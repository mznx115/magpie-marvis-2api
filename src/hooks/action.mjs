// ⑥.5 auth.action —— 账号卡片上的按钮（magpie 的 cardActions，0.4.2 起）
//
// 契约（magpie plugin-host）：
//   usage() 返回 actions: [{ id, label, confirm?, labels?, confirms? }]（每账号卡片各显示一份）
//   用户点了 → 调 auth.action(getAuth, provider, { id, signal }) → { message?, messages?, url? }
//   ⚠ 只有 plugin 有 auth.action 时 host 才保留 actions；id 必须 ^[a-z0-9_-]{1,40}$；
//     最多 4 个；同一账号 id 不能重复。
//
// 0.4.2 起只有这一个按钮：手动给当前账号换一台虚拟设备（新 qimei36），并清本地风控冷却。

import { rotateQimeiNow } from "../marvis/fingerprint.mjs"

/** 按钮定义 —— usage.mjs 与 action 共用同一份 id */
export const CARD_ACTIONS = Object.freeze([
  Object.freeze({
    id: "rotate-qimei",
    label: "更换 QIMEI36",
    labels: { en: "Rotate QIMEI36", zh: "更换 QIMEI36" },
    confirm: "为该账号生成新的虚拟设备（QIMEI36）并清掉本地风控冷却？",
    confirms: {
      en: "Generate a new virtual device (QIMEI36) for this account and clear its local risk cooldown?",
      zh: "为该账号生成新的虚拟设备（QIMEI36）并清掉本地风控冷却？",
    },
  }),
])

export function actionHook() {
  /**
   * @param {() => Promise<any>} getAuth
   * @param {any} _provider
   * @param {{ id?: string, signal?: AbortSignal }} [input]
   */
  return async (getAuth, _provider, { id } = {}) => {
    if (id !== "rotate-qimei") return { message: `未知操作：${String(id)}` }
    try {
      const auth = await getAuth()
      const meta = auth?.metadata ?? {}
      const openid = String(meta.openid ?? auth?.uid ?? "").trim()
      if (!openid) return { message: "未登录：拿不到这个账号的 openid" }
      const r = await rotateQimeiNow(openid)
      if (!r.rotated) return { message: `更换失败：${r.error || "未知错误"}` }
      return {
        message: `已更换虚拟设备：新 QIMEI36 ${String(r.qimei36).slice(0, 12)}…（本地冷却已清，下次请求生效）`,
      }
    } catch (e) {
      return { message: `更换失败：${String(/** @type {any} */ (e)?.message ?? e).slice(0, 160)}` }
    }
  }
}
