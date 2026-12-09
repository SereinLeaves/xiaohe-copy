import { buildCopyDocumentByRun, type CopyDocument, type CopyOverride } from './copy.ts'
import { codeOfLetter } from './schemes/xiaohe.ts'
import type { Encoded } from './schemes/types.ts'
import { wubi86Rows } from '../data/wubi86.ts'

const table = new Map<string, readonly string[]>()
for (const row of wubi86Rows.split('\n')) {
  const char = String.fromCodePoint(row.codePointAt(0)!)
  table.set(char, row.slice(char.length).split(' '))
}

export function lookupWubi86(char: string): readonly string[] {
  return table.get(char) ?? []
}

export function encodeWubi86Code(code: string): Encoded | null {
  const normalized = code.trim().toLowerCase()
  if (!/^[a-y]{1,4}$/.test(normalized)) return null
  const letters = Array.from(normalized)
  return {
    syllable: '', initial: '', final: '', zeroInitial: false,
    letters,
    codes: letters.map((letter) => codeOfLetter(letter)!),
  }
}

export function buildWubi86CopyDocument(rawText: string, overrides: Record<number, CopyOverride>): CopyDocument {
  return buildCopyDocumentByRun(rawText, (run, start) => Array.from(run, (char, offset) => {
    const customCode = overrides[start + offset]?.customCode
    const custom = customCode ? encodeWubi86Code(customCode) : null
    const [encoded, ...alternatives] = custom ? [custom] : lookupWubi86(char).map((code) => encodeWubi86Code(code)!)
    return {
      syllable: '',
      customCode: custom ? custom.letters.join('') : undefined,
      encoded: encoded ?? null,
      alternatives,
      overridden: custom !== null,
      minAutoCommitLength: 4,
    }
  }))
}
