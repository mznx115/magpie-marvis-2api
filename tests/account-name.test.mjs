// account-name 手机号打码的边界锁
import test from "node:test"
import assert from "node:assert/strict"

import { maskPhone } from "../src/account-name.mjs"

test("maskPhone：86 开头但去掉区号后不足 11 位 → 空串，不能打成 861****7890", () => {
  assert.equal(maskPhone("86" + "1234567890"), "")
  assert.equal(maskPhone("86" + "123456789"), "861****6789", "本来就是 11 位、以 86 开头的裸号码仍要打码")
  assert.equal(maskPhone("86" + "1".repeat(11)), "111****1111", "86 + 11 位才剥国家码")
})
