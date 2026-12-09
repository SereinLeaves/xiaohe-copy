/**
 * 「顺序抄写」核心纯逻辑模块（不依赖 DOM / Vue / pinyin-pro）。
 *
 * 设计要点：
 * 1. 无损原文切分：保留所有换行、空行、缩进、英文、数字和标点；
 *    仅对连续汉字片段调用外部拼音转换，绝不把隔着标点的字串拼成一个词。
 * 2. 不能编码的汉字保留在原位并标记 unencodable，不静默跳字或吞邻接标点，
 *    支持按字下标覆盖拼音或直接指定双拼两键编码。
 * 3. 逐键判定固定保留第一键（错第二键不清空第一键），退格先撤回半码再回退上一字。
 * 4. 区分 cursor 与 maxReachedCursor，避免退格重打重复累计今日目标与已完成字数。
 */

import { codeOfLetter, encode as encodeXiaohe } from './schemes/xiaohe.ts'
import type { Encoded, Scheme } from './schemes/types.ts'

export const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
/** 顺序抄写专用汉字判定：覆盖基本区、扩展 A、兼容区、〇(U+3007) 及补充平面扩展 B-I */
export const COPY_HANZI_RE =
  /[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2ebef}\u{2f800}-\u{2fa1f}\u{30000}-\u{323af}]/u

export function isCopyHanzi(ch: string): boolean {
  return COPY_HANZI_RE.test(ch)
}

export function countCopyHanzi(text: string): number {
  let count = 0
  for (const ch of text) {
    if (COPY_HANZI_RE.test(ch)) count += 1
  }
  return count
}

export type CopyGuideLevel = 'novice' | 'proficient' | 'blind'
export type CopySchemeId = 'xiaohe' | 'wubi86'
export type CopyPhase = 'idle' | 'running' | 'paused' | 'completed'

export interface CopyOverride {
  /** 手工修正的拼音（无调，ü 写作 v） */
  syllable?: string
  /** 手工直接指定的两键编码（如 'vh'） */
  customCode?: string
}

export interface TextSegment {
  kind: 'hanzi' | 'other'
  text: string
}

export interface CopyCharItem {
  /** 汉字在本文中的顺序下标（0-based） */
  index: number
  /** 汉字本身 */
  char: string
  /** 该汉字之前紧邻的非汉字原文（标点、空格、缩进、换行、英文、数字） */
  prefix: string
  /** 最终用于编码的拼音（原始或手工覆盖） */
  syllable: string
  /** 若手工指定了两键编码 */
  customCode?: string
  /** 双拼编码结果；无法编码时为 null */
  encoded: Encoded | null
  /** 当前汉字也可用的其他编码。第一项提示仍取 encoded。 */
  alternatives?: readonly Encoded[]
  /** 少于此长度的有效编码需按空格确认。 */
  minAutoCommitLength?: number
  /** 是否无法用当前双拼方案编码 */
  unencodable: boolean
  /** 是否经过手工纠音/改码 */
  overridden: boolean
}

export interface CopyDocument {
  rawText: string
  items: CopyCharItem[]
  /** 最后一个汉字之后的尾部非汉字原文 */
  trailing: string
}

export interface CopyArticleStats {
  completedHanzi: number
  correctKeys: number
  totalKeys: number
  errors: number
  combo: number
  maxCombo: number
  elapsedMs: number
  keyErrors: Record<string, number>
  charErrors: Record<string, number>
  /** 常错编码：key 为 "编码 (拼音)" 或 "编码" */
  codeErrors: Record<string, number>
}

export interface CopyHintState {
  showCurrentCode: boolean
  highlightNextKey: boolean
  previewCount: number
}

export function createEmptyCopyStats(): CopyArticleStats {
  return {
    completedHanzi: 0,
    correctKeys: 0,
    totalKeys: 0,
    errors: 0,
    combo: 0,
    maxCombo: 0,
    elapsedMs: 0,
    keyErrors: {},
    charErrors: {},
    codeErrors: {},
  }
}

/** 统一换行符为 \n，保留其余所有空白、缩进、空行、英文、数字和标点 */
export function normalizeRawText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n')
}

/**
 * 将原文切分为「连续汉字」与「非汉字」片段。
 * 这样调用 pinyin-pro 时只对每个连续汉字片段取上下文读音，
 * 不会把隔着标点/空格的两个片段拼成一个词。
 */
export function segmentForPinyin(rawText: string): TextSegment[] {
  const text = normalizeRawText(rawText)
  if (!text) return []

  const segments: TextSegment[] = []
  let buf = ''
  let currentKind: 'hanzi' | 'other' | null = null

  for (const ch of text) {
    const kind: 'hanzi' | 'other' = isCopyHanzi(ch) ? 'hanzi' : 'other'
    if (currentKind === null || currentKind === kind) {
      buf += ch
      currentKind = kind
    } else {
      segments.push({ kind: currentKind, text: buf })
      buf = ch
      currentKind = kind
    }
  }
  if (buf && currentKind !== null) {
    segments.push({ kind: currentKind, text: buf })
  }
  return segments
}

/** 由两字母构造 Encoded（用于手工直接指定双拼码） */
export function buildCustomEncoded(customCode: string, syllable: string): Encoded | null {
  const clean = customCode.trim().toLowerCase()
  if (!/^[a-z]{2}$/.test(clean)) return null
  const c0 = codeOfLetter(clean[0])
  const c1 = codeOfLetter(clean[1])
  if (!c0 || !c1) return null
  return {
    syllable: syllable || clean,
    initial: '',
    final: '',
    codes: [c0, c1],
    letters: [clean[0], clean[1]],
    zeroInitial: false,
  }
}

/** 解析单个汉字项的编码（优先使用手工覆盖） */
export function resolveItemEncoding(
  baseSyllable: string,
  override?: CopyOverride,
  encodeFn: Scheme['encode'] = encodeXiaohe,
): { syllable: string; customCode?: string; encoded: Encoded | null; overridden: boolean } {
  if (override?.customCode) {
    const syllable = override.syllable?.trim() || baseSyllable
    const custom = buildCustomEncoded(override.customCode, syllable)
    if (custom) {
      return {
        syllable,
        customCode: override.customCode.trim().toLowerCase(),
        encoded: custom,
        overridden: true,
      }
    }
  }

  if (override?.syllable && override.syllable.trim()) {
    const syllable = override.syllable.trim()
    return {
      syllable,
      encoded: encodeFn(syllable),
      overridden: true,
    }
  }

  return {
    syllable: baseSyllable,
    encoded: encodeFn(baseSyllable),
    overridden: false,
  }
}

/**
 * 构建「顺序抄写」文档结构：
 * - 无损保留原文排版与标点
 * - 对连续汉字片段分别调用 toSyllables，绝不跨标点拼词
 * - 不能编码的汉字原样保留并标记 unencodable
 */
export function buildCopyDocument(
  rawText: string,
  toSyllables: (hanziRun: string) => string[],
  overrides: Record<number, CopyOverride> = {},
  encodeFn: Scheme['encode'] = encodeXiaohe,
): CopyDocument {
  return buildCopyDocumentByRun(rawText, (run, start) => {
    const syllables = toSyllables(run)
    return Array.from(run, (_, offset) =>
      resolveItemEncoding(syllables[offset] ?? '', overrides[start + offset], encodeFn),
    )
  })
}

type CopyItemEncoding = Omit<CopyCharItem, 'index' | 'char' | 'prefix' | 'unencodable'>

export function buildCopyDocumentByRun(
  rawText: string,
  encodeRun: (run: string, start: number) => CopyItemEncoding[],
): CopyDocument {
  const normalized = normalizeRawText(rawText)
  const segments = segmentForPinyin(normalized)
  const items: CopyCharItem[] = []
  let pendingPrefix = ''
  let index = 0

  for (const seg of segments) {
    if (seg.kind === 'other') {
      pendingPrefix += seg.text
      continue
    }

    const chars = Array.from(seg.text)
    const encodings = encodeRun(seg.text, index)
    for (let i = 0; i < chars.length; i += 1) {
      const char = chars[i]
      const resolved = encodings[i]
      items.push({
        index,
        char,
        prefix: pendingPrefix,
        ...resolved,
        unencodable: resolved.encoded === null,
      })
      pendingPrefix = ''
      index += 1
    }
  }

  return {
    rawText: normalized,
    items,
    trailing: pendingPrefix,
  }
}

/**
 * 根据当前已完成位置 cursor 还原「已完成文本」（用于复制与展示）：
 * - 原文标点、空行、缩进、英文、数字完整保留
 * - 刚完成汉字紧邻的同行后续标点/非汉字自动带出（到换行前为止）；
 *   全部完成时附带完整 trailing，与归一化原文完全一致。
 */
export function buildCompletedText(doc: CopyDocument, cursor: number): string {
  const { items, trailing } = doc
  if (items.length === 0 || cursor <= 0) return ''

  const clamped = Math.min(cursor, items.length)
  let result = ''
  for (let i = 0; i < clamped; i += 1) {
    result += items[i].prefix + items[i].char
  }

  if (clamped >= items.length) {
    result += trailing
  } else {
    const nextPrefix = items[clamped].prefix
    const nlIdx = nextPrefix.indexOf('\n')
    result += nlIdx === -1 ? nextPrefix : nextPrefix.slice(0, nlIdx)
  }

  return result
}

/** 根据引导等级计算当前是否显示编码提示、键位高亮与后续预览字数 */
export function getCopyHintState(
  level: CopyGuideLevel,
  options: { stalled: boolean; currentFailed: boolean; manualRevealed: boolean },
): CopyHintState {
  if (level === 'novice') {
    return {
      showCurrentCode: true,
      highlightNextKey: true,
      previewCount: 2,
    }
  }
  if (level === 'proficient') {
    const active = options.stalled || options.currentFailed
    return {
      showCurrentCode: active,
      highlightNextKey: active,
      previewCount: 0,
    }
  }
  return {
    showCurrentCode: options.manualRevealed,
    highlightNextKey: options.manualRevealed,
    previewCount: 0,
  }
}

export interface CopyKeyStepResult {
  cursor: number
  maxReachedCursor: number
  halfCode: string[]
  currentCharFailed: boolean
  newlyCompleted: number
  completedArticle: boolean
  event: 'hit' | 'complete-char' | 'miss' | 'blocked-unencodable' | 'ignored'
  stats: CopyArticleStats
}

function matchingEncodings(item: CopyCharItem | undefined, typed: readonly string[]): Encoded[] {
  if (!item?.encoded) return []
  return [item.encoded, ...(item.alternatives ?? [])].filter((encoded) =>
    encoded.codes.length >= typed.length && typed.every((key, index) => key === encoded.codes[index]),
  )
}

export function preferredCopyEncoding(item: CopyCharItem | undefined, typed: readonly string[]): Encoded | null {
  return matchingEncodings(item, typed)[0] ?? item?.encoded ?? null
}

export function isCopyCodeReady(item: CopyCharItem | undefined, typed: readonly string[]): boolean {
  return matchingEncodings(item, typed).some((encoded) => encoded.codes.length === typed.length)
}

export function canAutoCommitCopyCode(item: CopyCharItem | undefined, typed: readonly string[]): boolean {
  return typed.length >= (item?.minAutoCommitLength ?? 1) && isCopyCodeReady(item, typed)
}

/**
 * 顺序抄写逐键判定（纯函数）：
 * - 键对才推进
 * - 空格上屏开启时，完整编码保留在输入槽中，直到按空格
 * - 错第二键保留第一键（不清空半码）
 * - 仅当 cursor 超过 maxReachedCursor 时才计入新增完成汉字，防止退格重打重复累计
 */
export function applyCopyKey(
  input: {
    items: readonly CopyCharItem[]
    cursor: number
    maxReachedCursor: number
    halfCode: readonly string[]
    currentCharFailed: boolean
    stats: CopyArticleStats
  },
  code: string,
  confirmWithSpace = false,
): CopyKeyStepResult {
  const { items, cursor, maxReachedCursor, halfCode, currentCharFailed, stats } = input
  const item = items[cursor]
  const confirming = code === 'Space'
  const candidates = matchingEncodings(item, halfCode)
  const codeReady = candidates.some((encoded) => encoded.codes.length === halfCode.length)
  const canExtend = candidates.some((encoded) => encoded.codes.length > halfCode.length)
  const acceptsKey = confirming ? codeReady : !codeReady || canExtend
  if (!item || !acceptsKey) {
    return {
      cursor,
      maxReachedCursor,
      halfCode: [...halfCode],
      currentCharFailed,
      newlyCompleted: 0,
      completedArticle: cursor >= items.length && items.length > 0,
      event: 'ignored',
      stats,
    }
  }

  if (!item.encoded || item.encoded.codes.length === 0) {
    return {
      cursor,
      maxReachedCursor,
      halfCode: [...halfCode],
      currentCharFailed,
      newlyCompleted: 0,
      completedArticle: false,
      event: 'blocked-unencodable',
      stats,
    }
  }

  if (confirming || candidates.some((encoded) => encoded.codes[halfCode.length] === code)) {
    const nextHalf = confirming ? [...halfCode] : [...halfCode, code]
    const nextCombo = stats.combo + 1
    const nextStats: CopyArticleStats = confirming ? { ...stats } : {
      ...stats,
      correctKeys: stats.correctKeys + 1,
      totalKeys: stats.totalKeys + 1,
      combo: nextCombo,
      maxCombo: Math.max(stats.maxCombo, nextCombo),
      keyErrors: { ...stats.keyErrors },
      charErrors: { ...stats.charErrors },
      codeErrors: { ...stats.codeErrors },
    }

    if (confirming || (!confirmWithSpace && canAutoCommitCopyCode(item, nextHalf))) {
      const nextCursor = cursor + 1
      const newlyCompleted = nextCursor > maxReachedCursor ? nextCursor - maxReachedCursor : 0
      const nextMax = Math.max(maxReachedCursor, nextCursor)
      nextStats.completedHanzi += newlyCompleted

      return {
        cursor: nextCursor,
        maxReachedCursor: nextMax,
        halfCode: [],
        currentCharFailed: false,
        newlyCompleted,
        completedArticle: nextCursor >= items.length,
        event: 'complete-char',
        stats: nextStats,
      }
    }

    return {
      cursor,
      maxReachedCursor,
      halfCode: nextHalf,
      currentCharFailed,
      newlyCompleted: 0,
      completedArticle: false,
      event: 'hit',
      stats: nextStats,
    }
  }

  // 按错：保留第一键（halfCode 不清空），记录错键、错字、常错编码
  const letters = (candidates[0] ?? item.encoded).letters.join('')
  const codeLabel = item.syllable ? `${letters} (${item.syllable})` : letters
  const nextStats: CopyArticleStats = {
    ...stats,
    totalKeys: stats.totalKeys + 1,
    errors: stats.errors + 1,
    combo: 0,
    keyErrors: {
      ...stats.keyErrors,
      [code]: (stats.keyErrors[code] ?? 0) + 1,
    },
    charErrors: {
      ...stats.charErrors,
      [item.char]: (stats.charErrors[item.char] ?? 0) + 1,
    },
    codeErrors: {
      ...stats.codeErrors,
      [codeLabel]: (stats.codeErrors[codeLabel] ?? 0) + 1,
    },
  }

  return {
    cursor,
    maxReachedCursor,
    halfCode: [...halfCode],
    currentCharFailed: true,
    newlyCompleted: 0,
    completedArticle: false,
    event: 'miss',
    stats: nextStats,
  }
}

/**
 * 顺序抄写退格（纯函数）：
 * - 有半码时先撤回半码
 * - 无半码且 cursor > 0 时回到上一字，保留 maxReachedCursor 不回退
 */
export function applyCopyBackspace(input: {
  cursor: number
  halfCode: readonly string[]
}): { cursor: number; halfCode: string[]; currentCharFailed: boolean; changed: boolean } {
  if (input.halfCode.length > 0) {
    return {
      cursor: input.cursor,
      halfCode: input.halfCode.slice(0, -1),
      currentCharFailed: false,
      changed: true,
    }
  }
  if (input.cursor > 0) {
    return {
      cursor: input.cursor - 1,
      halfCode: [],
      currentCharFailed: false,
      changed: true,
    }
  }
  return {
    cursor: input.cursor,
    halfCode: [],
    currentCharFailed: false,
    changed: false,
  }
}

/** 计算有效字/分钟（CPM） */
export function calcCopyCpm(completedHanzi: number, elapsedMs: number): number {
  if (completedHanzi <= 0 || elapsedMs <= 0) return 0
  return (completedHanzi * 60000) / elapsedMs
}

/** 计算按键正确率（0~1） */
export function calcCopyKeyAccuracy(correctKeys: number, totalKeys: number): number {
  if (totalKeys <= 0) return 1
  return correctKeys / totalKeys
}

/** 取常错编码前 N 名 */
export function topCodeErrors(
  codeErrors: Record<string, number>,
  limit = 5,
): Array<{ label: string; count: number }> {
  return Object.entries(codeErrors)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }))
}
