/**
 * 从极点五笔 86 v4.3 的主码表提取单字和 1–4 位编码。
 * 来源：https://github.com/KyleBing/rime-wubi86-jidian/blob/4d08110b8080f6577dad733ada7e5ae5c5e878fd/wubi86_jidian.dict.yaml
 * 许可：licenses/wubi86-jidian.txt
 * 使用：node scripts/gen-wubi86.mjs path/to/wubi86_jidian.dict.yaml
 */
import { readFileSync, writeFileSync } from 'node:fs'

const hanzi = /^[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2ebef}\u{2f800}-\u{2fa1f}\u{30000}-\u{323af}]$/u
const dictionary = new Map()
let entries = false
for (const line of readFileSync(process.argv[2], 'utf8').split(/\r?\n/)) {
  if (!entries) {
    entries = line.trim() === '...'
    continue
  }
  const [char, code] = line.split('\t')
  if (!hanzi.test(char) || !/^[a-y]{1,4}$/.test(code)) continue
  if (!dictionary.has(char)) dictionary.set(char, new Set())
  dictionary.get(char).add(code)
}

if (dictionary.size < 20000) throw new Error('五笔单字数量不足，请确认源文件为完整的极点主码表')
const rows = [...dictionary]
  .sort(([a], [b]) => a.codePointAt(0) - b.codePointAt(0))
  .map(([char, codes]) => char + [...codes].sort((a, b) => b.length - a.length || a.localeCompare(b)).join(' '))
writeFileSync(new URL('../src/data/wubi86.ts', import.meta.url),
  '// 由 scripts/gen-wubi86.mjs 生成。许可见 licenses/wubi86-jidian.txt。\n' +
  'export const wubi86Rows = `' + rows.join('\n') + '`\n')
console.log(`${rows.length} single characters`)
