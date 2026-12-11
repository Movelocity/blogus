import { randomInt } from "node:crypto";

const BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
export const BASE36_SLUG_LENGTH = 6;
const BASE36_SLUG_PATTERN = /^[0-9a-z]{6}$/;
const ASCII_SAFE_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/** 生成 6 位小写 base36 随机编码（[0-9a-z]{6}） */
export function generateBase36Slug(length = BASE36_SLUG_LENGTH): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += BASE36_ALPHABET[randomInt(0, BASE36_ALPHABET.length)];
  }
  return out;
}

/** 判断节点 name 是否已经是 6 位 base36 编码 */
export function isBase36Slug(name: string): boolean {
  return BASE36_SLUG_PATTERN.test(name);
}

/** 判断显式传入的 name 是否为纯 ASCII 安全路径段（不含中文与特殊字符） */
export function isAsciiSafeNodeName(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && ASCII_SAFE_NAME_PATTERN.test(name);
}
