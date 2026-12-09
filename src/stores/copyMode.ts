/**
 * 「顺序抄写」模式状态管理（store）。
 *
 * 职责：
 * 1. 按篇保存原文、稳定位置（cursor / maxReachedCursor）、半码（halfCode）、
 *    手工纠音/改码（overrides）与累计统计（stats）到 localStorage。
 * 2. 维护每日汉字目标（/6000），避免退格重打重复累计。
 * 3. 按需加载 pinyin-pro，并对连续汉字片段独立转音（不跨标点拼词）。
 * 4. 驱动新手 / 熟练 / 盲打三种引导模式、暂停/恢复/重置与有效练习时长计时。
 */

import { computed, reactive, ref, watch } from 'vue'

import {
  applyCopyBackspace,
  applyCopyKey,
  buildCompletedText,
  buildCopyDocument,
  calcCopyCpm,
  calcCopyKeyAccuracy,
  canAutoCommitCopyCode,
  countCopyHanzi,
  createEmptyCopyStats,
  getCopyHintState,
  isCopyCodeReady,
  normalizeRawText,
  preferredCopyEncoding,
  topCodeErrors,
  type CopyArticleStats,
  type CopyDocument,
  type CopyGuideLevel,
  type CopyOverride,
  type CopyPhase,
  type CopySchemeId,
} from '../core/copy.ts'
import { codeToLetter } from '../core/keys.ts'
import { sound } from '../core/sound.ts'
import { shortLabel, splitSyllables } from '../core/text.ts'
import { settings } from './settings.ts'

export const COPY_DAILY_GOAL = 6000
export const MAX_COPY_ARTICLES = 20

const COPY_SNAPSHOT_KEY = 'shuangpin.copy.snapshot.v2'
const ARTICLES_STORAGE_KEY = 'shuangpin.copy.articles.v1'
const ACTIVE_ID_STORAGE_KEY = 'shuangpin.copy.active.v1'
const DAILY_STORAGE_KEY = 'shuangpin.copy.daily.v1'
const GUIDE_STORAGE_KEY = 'shuangpin.copy.guide.v1'

export interface CopyProgress {
  cursor: number
  maxReachedCursor: number
  halfCode: string[]
  overrides: Record<number, CopyOverride>
  stats: CopyArticleStats
  updatedAt: number
}

export interface CopyArticleRecord extends CopyProgress {
  id: string
  title: string
  rawText: string
  createdAt: number
  wubi86?: CopyProgress
}

export interface DailyProgress {
  date: string
  count: number
}

const DEFAULT_SAMPLE_TEXT = `    小鹤双拼顺序抄写示例：
    请切换至系统英文输入法，按原文顺序逐字输入汉字对应的双拼两键。
    这里的标点、空格、缩进、空行，以及 English 123 数字，都会原样保留在正文和已完成文本中，无需手动敲击。

    遇到多音字（如“行，长”不会跨标点误判，但“银行行长”可按需纠音）时，可按 F2 或点击「纠音/改码」修正当前字的拼音或双拼编码。`

type PinyinFn = (text: string, options: Record<string, unknown>) => unknown
let cachedPinyinFn: PinyinFn | null = null

async function loadPinyin(): Promise<PinyinFn> {
  if (!cachedPinyinFn) {
    const mod = await import('pinyin-pro')
    cachedPinyinFn = mod.pinyin as unknown as PinyinFn
  }
  return cachedPinyinFn
}

export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function createProgress(now = Date.now()): CopyProgress {
  return {
    cursor: 0,
    maxReachedCursor: 0,
    halfCode: [],
    overrides: {},
    stats: createEmptyCopyStats(),
    updatedAt: now,
  }
}

function createArticleRecord(title: string, rawText: string, id?: string): CopyArticleRecord {
  const now = Date.now()
  const normalized = normalizeRawText(rawText)
  return {
    ...createProgress(now),
    id: id ?? `copy-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: title.trim() || shortLabel(normalized, 16) || '未命名文本',
    rawText: normalized,
    createdAt: now,
  }
}

function sanitizeStats(raw: unknown): CopyArticleStats {
  const empty = createEmptyCopyStats()
  if (typeof raw !== 'object' || raw === null) return empty
  const r = raw as Partial<CopyArticleStats>
  return {
    completedHanzi: typeof r.completedHanzi === 'number' && r.completedHanzi >= 0 ? r.completedHanzi : 0,
    correctKeys: typeof r.correctKeys === 'number' && r.correctKeys >= 0 ? r.correctKeys : 0,
    totalKeys: typeof r.totalKeys === 'number' && r.totalKeys >= 0 ? r.totalKeys : 0,
    errors: typeof r.errors === 'number' && r.errors >= 0 ? r.errors : 0,
    combo: typeof r.combo === 'number' && r.combo >= 0 ? r.combo : 0,
    maxCombo: typeof r.maxCombo === 'number' && r.maxCombo >= 0 ? r.maxCombo : 0,
    elapsedMs: typeof r.elapsedMs === 'number' && r.elapsedMs >= 0 ? r.elapsedMs : 0,
    keyErrors: typeof r.keyErrors === 'object' && r.keyErrors !== null ? { ...r.keyErrors } : {},
    charErrors: typeof r.charErrors === 'object' && r.charErrors !== null ? { ...r.charErrors } : {},
    codeErrors: typeof r.codeErrors === 'object' && r.codeErrors !== null ? { ...r.codeErrors } : {},
  }
}

function sanitizeOverrides(raw: unknown): Record<number, CopyOverride> {
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Record<number, CopyOverride> = {}
  for (const [k, v] of Object.entries(raw)) {
    const idx = Number(k)
    if (!Number.isInteger(idx) || idx < 0 || typeof v !== 'object' || v === null) continue
    const ov = v as CopyOverride
    const entry: CopyOverride = {}
    if (typeof ov.syllable === 'string' && ov.syllable.trim()) entry.syllable = ov.syllable.trim()
    if (typeof ov.customCode === 'string' && ov.customCode.trim()) entry.customCode = ov.customCode.trim()
    if (entry.syllable || entry.customCode) out[idx] = entry
  }
  return out
}

export function serializeArticles(list: readonly CopyArticleRecord[]): string {
  return JSON.stringify(list)
}

function sanitizeProgress(record: Partial<CopyProgress>): CopyProgress {
  const cursor = typeof record.cursor === 'number' && record.cursor >= 0 ? Math.floor(record.cursor) : 0
  return {
    cursor,
    maxReachedCursor: typeof record.maxReachedCursor === 'number' && record.maxReachedCursor >= cursor
      ? Math.floor(record.maxReachedCursor) : cursor,
    halfCode: Array.isArray(record.halfCode)
      ? record.halfCode.filter((key) => typeof key === 'string' && /^Key[A-Z]$/.test(key)).slice(0, 4) : [],
    overrides: sanitizeOverrides(record.overrides),
    stats: sanitizeStats(record.stats),
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : Date.now(),
  }
}

export function deserializeArticles(raw: string | null): CopyArticleRecord[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: CopyArticleRecord[] = []
    for (const item of parsed.slice(0, MAX_COPY_ARTICLES)) {
      if (typeof item !== 'object' || item === null) continue
      const r = item as Partial<CopyArticleRecord>
      if (typeof r.id !== 'string' || typeof r.rawText !== 'string') continue
      out.push({
        ...sanitizeProgress(r),
        id: r.id,
        title: typeof r.title === 'string' && r.title.trim() ? r.title : shortLabel(r.rawText, 16),
        rawText: normalizeRawText(r.rawText),
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
        wubi86: r.wubi86 && typeof r.wubi86 === 'object' ? sanitizeProgress(r.wubi86) : undefined,
      })
    }
    return out
  } catch {
    return []
  }
}

export const copyArticles = ref<CopyArticleRecord[]>([])
export const activeCopyArticleId = ref<string | null>(null)
export const copyGuideLevel = ref<CopyGuideLevel>('novice')
export const dailyProgress = ref<DailyProgress>({ date: getLocalDateKey(), count: 0 })

export const copyState = reactive({
  phase: 'idle' as CopyPhase,
  pauseReason: '' as '' | 'manual' | 'tab-hidden' | 'idle',
  loading: false,
  error: '',
  storageWarning: '',
  stalled: false,
  manualRevealed: false,
  currentCharFailed: false,
  flashWrong: null as string | null,
  flashRight: null as string | null,
  idleMs: 0,
})

const currentDoc = ref<CopyDocument>({ rawText: '', items: [], trailing: '' })

let initialized = false
let ticker: ReturnType<typeof setInterval> | undefined
let lastActivityAt = 0
let lastTickAt = 0

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export interface CopySnapshotV2 {
  version: 2
  activeId: string | null
  guideLevel: CopyGuideLevel
  daily: DailyProgress
  articles: CopyArticleRecord[]
}

export function persistCopyState(): boolean {
  const snapshot: CopySnapshotV2 = {
    version: 2,
    activeId: activeCopyArticleId.value,
    guideLevel: copyGuideLevel.value,
    daily: dailyProgress.value,
    articles: copyArticles.value,
  }
  const ok = safeSet(COPY_SNAPSHOT_KEY, JSON.stringify(snapshot))
  if (!ok) {
    copyState.storageWarning = '浏览器本地存储空间不足，文章进度与今日字数未能写入持久化存储'
    return false
  }
  copyState.storageWarning = ''
  return true
}

function loadDailyProgress(): DailyProgress {
  const today = getLocalDateKey()
  try {
    const raw = safeGet(DAILY_STORAGE_KEY)
    if (!raw) return { date: today, count: 0 }
    const parsed = JSON.parse(raw) as Partial<DailyProgress>
    if (parsed.date === today && typeof parsed.count === 'number' && parsed.count >= 0) {
      return { date: today, count: parsed.count }
    }
  } catch {
    /* ignore */
  }
  return { date: today, count: 0 }
}

function incrementDailyGoal(delta: number): void {
  if (delta <= 0) return
  const today = getLocalDateKey()
  if (dailyProgress.value.date !== today) {
    dailyProgress.value = { date: today, count: delta }
  } else {
    dailyProgress.value = { date: today, count: dailyProgress.value.count + delta }
  }
}

export const activeArticle = computed<CopyArticleRecord | undefined>(() =>
  copyArticles.value.find((a) => a.id === activeCopyArticleId.value) ?? copyArticles.value[0],
)

export function copyProgressFor(
  article: CopyArticleRecord | undefined,
  scheme: CopySchemeId = settings.copySchemeId,
): CopyProgress | undefined {
  return scheme === 'wubi86' ? article?.wubi86 : article
}

export const activeCopyProgress = computed(() => copyProgressFor(activeArticle.value))
export const activeDoc = computed(() => currentDoc.value)

export const currentCopyItem = computed(() => {
  if (copyState.loading) return undefined
  const article = activeCopyProgress.value
  if (!article) return undefined
  return currentDoc.value.items[article.cursor]
})

export const previewCopyItems = computed(() => {
  if (copyState.loading) return []
  const article = activeCopyProgress.value
  if (!article) return []
  const hint = copyHintState.value
  if (hint.previewCount <= 0) return []
  return currentDoc.value.items.slice(article.cursor + 1, article.cursor + 1 + hint.previewCount)
})

export const copyHintState = computed(() =>
  getCopyHintState(copyGuideLevel.value, {
    stalled: copyState.stalled,
    currentFailed: copyState.currentCharFailed,
    manualRevealed: copyState.manualRevealed,
  }),
)

export const copyTypedCodes = computed<string[]>(() => activeCopyProgress.value?.halfCode ?? [])
export const currentCopyEncoding = computed(() => preferredCopyEncoding(currentCopyItem.value, copyTypedCodes.value))
export const copyNextCode = computed(() => currentCopyEncoding.value?.codes[copyTypedCodes.value.length] ?? null)
export const copyAwaitingSpace = computed(() =>
  isCopyCodeReady(currentCopyItem.value, copyTypedCodes.value),
)
const readyToAutoCommit = computed(() => canAutoCommitCopyCode(currentCopyItem.value, copyTypedCodes.value))

export const copyCompletedText = computed<string>(() => {
  const article = activeCopyProgress.value
  if (!article) return ''
  return buildCompletedText(currentDoc.value, article.cursor)
})

export const copyLiveCpm = computed(() => {
  const stats = activeCopyProgress.value?.stats
  if (!stats) return 0
  return calcCopyCpm(stats.completedHanzi, stats.elapsedMs)
})

export const copyKeyAccuracy = computed(() => {
  const stats = activeCopyProgress.value?.stats
  if (!stats) return 1
  return calcCopyKeyAccuracy(stats.correctKeys, stats.totalKeys)
})

export const copyTopCodeErrors = computed(() => {
  const stats = activeCopyProgress.value?.stats
  if (!stats) return []
  return topCodeErrors(stats.codeErrors, 5)
})

let docRevision = 0

async function rebuildCurrentDoc(): Promise<void> {
  const revision = ++docRevision
  const article = activeArticle.value
  if (!article) {
    currentDoc.value = { rawText: '', items: [], trailing: '' }
    copyState.loading = false
    return
  }

  const wubi = settings.copySchemeId === 'wubi86'
  const progress = wubi ? (article.wubi86 ??= createProgress()) : article
  copyState.loading = true
  copyState.error = ''
  try {
    let doc: CopyDocument
    if (wubi) {
      const { buildWubi86CopyDocument } = await import('../core/wubi86.ts')
      doc = buildWubi86CopyDocument(article.rawText, progress.overrides)
    } else {
      const fn = await loadPinyin()
      doc = buildCopyDocument(article.rawText, (hanziRun) => {
        const res = fn(hanziRun, { type: 'array', toneType: 'none', v: true })
        if (Array.isArray(res)) return res.map((s) => String(s))
        return splitSyllables(String(res))
      }, progress.overrides)
    }
    if (revision !== docRevision) return
    currentDoc.value = doc
    if (progress.cursor > doc.items.length) {
      progress.cursor = doc.items.length
    }
    if (progress.maxReachedCursor > doc.items.length) {
      progress.maxReachedCursor = doc.items.length
    }
    if (doc.items.length > 0 && progress.cursor >= doc.items.length) {
      copyState.phase = 'completed'
      progress.halfCode = []
    } else if (copyState.phase === 'completed') {
      copyState.phase = 'idle'
    }
  } catch (err) {
    if (revision === docRevision) {
      currentDoc.value = { rawText: '', items: [], trailing: '' }
      copyState.error = `生成编码失败：${err instanceof Error ? err.message : String(err)}`
    }
  } finally {
    if (revision === docRevision) copyState.loading = false
  }
}

function stopTicker(): void {
  if (ticker !== undefined) {
    clearInterval(ticker)
    ticker = undefined
  }
}

function flushElapsedTime(now = Date.now(), scheme = settings.copySchemeId): void {
  const article = copyProgressFor(activeArticle.value, scheme)
  if (!article || copyState.phase !== 'running' || lastTickAt <= 0) return
  const delta = now - lastTickAt
  lastTickAt = now
  if (delta > 0 && delta <= 5000) {
    article.stats.elapsedMs += delta
  }
}

function startTicker(): void {
  stopTicker()
  if (copyState.phase !== 'running') return
  const now = Date.now()
  lastActivityAt = now
  lastTickAt = now
  copyState.idleMs = 0
  copyState.stalled = false

  ticker = setInterval(() => {
    if (copyState.phase !== 'running') {
      stopTicker()
      return
    }
    const currentNow = Date.now()
    flushElapsedTime(currentNow)
    const idleMs = currentNow - lastActivityAt
    copyState.idleMs = idleMs

    if (settings.hintAfterMs > 0 && idleMs >= settings.hintAfterMs) {
      copyState.stalled = true
    }

    if (settings.autoPauseMs > 0 && idleMs >= settings.autoPauseMs) {
      pauseCopy('idle')
    }
  }, 500)
}

function markCopyActivity(): void {
  lastActivityAt = Date.now()
  copyState.idleMs = 0
  copyState.stalled = false
}

function flashCopy(code: string, kind: 'wrong' | 'right'): void {
  if (kind === 'wrong') {
    copyState.flashWrong = code
    setTimeout(() => {
      if (copyState.flashWrong === code) copyState.flashWrong = null
    }, 300)
  } else {
    copyState.flashRight = code
    setTimeout(() => {
      if (copyState.flashRight === code) copyState.flashRight = null
    }, 180)
  }
}

function playCopySound(kind: 'hit' | 'miss' | 'complete'): void {
  if (!settings.copySoundEnabled) return
  if (kind === 'hit') sound.hit()
  else if (kind === 'miss') sound.miss()
  else sound.complete()
}

function loadFromSnapshotV2(): boolean {
  const raw = safeGet(COPY_SNAPSHOT_KEY)
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw) as Partial<CopySnapshotV2>
    if (parsed.version !== 2 || !Array.isArray(parsed.articles)) return false
    const articles = deserializeArticles(JSON.stringify(parsed.articles))
    copyArticles.value =
      articles.length > 0 ? articles : [createArticleRecord('默认示例文本', DEFAULT_SAMPLE_TEXT, 'copy-default')]
    activeCopyArticleId.value =
      typeof parsed.activeId === 'string' && copyArticles.value.some((a) => a.id === parsed.activeId)
        ? parsed.activeId
        : (copyArticles.value[0]?.id ?? null)
    if (parsed.guideLevel === 'novice' || parsed.guideLevel === 'proficient' || parsed.guideLevel === 'blind') {
      copyGuideLevel.value = parsed.guideLevel
    }
    const today = getLocalDateKey()
    if (parsed.daily && parsed.daily.date === today && typeof parsed.daily.count === 'number' && parsed.daily.count >= 0) {
      dailyProgress.value = { date: today, count: parsed.daily.count }
    } else {
      dailyProgress.value = { date: today, count: 0 }
    }
    return true
  } catch {
    return false
  }
}

export async function initCopyMode(options?: { forceReload?: boolean }): Promise<void> {
  if (!initialized || options?.forceReload) {
    initialized = true
    const loadedV2 = loadFromSnapshotV2()
    if (!loadedV2) {
      const saved = deserializeArticles(safeGet(ARTICLES_STORAGE_KEY))
      if (saved.length > 0) {
        copyArticles.value = saved
      } else {
        copyArticles.value = [createArticleRecord('默认示例文本', DEFAULT_SAMPLE_TEXT, 'copy-default')]
      }

      const savedActive = safeGet(ACTIVE_ID_STORAGE_KEY)
      activeCopyArticleId.value =
        savedActive && copyArticles.value.some((a) => a.id === savedActive)
          ? savedActive
          : (copyArticles.value[0]?.id ?? null)

      const savedGuide = safeGet(GUIDE_STORAGE_KEY)
      if (savedGuide === 'novice' || savedGuide === 'proficient' || savedGuide === 'blind') {
        copyGuideLevel.value = savedGuide
      }

      dailyProgress.value = loadDailyProgress()
    }
    persistCopyState()
  }

  await rebuildCurrentDoc()
}

export function startOrResumeCopy(): void {
  const article = activeCopyProgress.value
  if (!article || copyState.loading || currentDoc.value.items.length === 0) return
  if (article.cursor >= currentDoc.value.items.length && currentDoc.value.items.length > 0) {
    copyState.phase = 'completed'
    return
  }
  copyState.phase = 'running'
  copyState.pauseReason = ''
  startTicker()
  if (!settings.copyConfirmWithSpace && readyToAutoCommit.value) pressCopyCode('Space')
}

export function pauseCopy(reason: 'manual' | 'tab-hidden' | 'idle' = 'manual'): void {
  if (copyState.phase !== 'running') return
  flushElapsedTime()
  stopTicker()
  copyState.phase = 'paused'
  copyState.pauseReason = reason
  persistCopyState()
}

export function toggleCopyPause(): void {
  if (copyState.phase === 'running') {
    pauseCopy('manual')
  } else if (copyState.phase === 'idle' || copyState.phase === 'paused') {
    startOrResumeCopy()
  }
}

export function resetCopyArticle(): void {
  const article = activeCopyProgress.value
  if (!article || copyState.loading) return
  stopTicker()
  article.cursor = 0
  article.maxReachedCursor = 0
  article.halfCode = []
  article.stats = createEmptyCopyStats()
  article.updatedAt = Date.now()
  copyState.phase = 'idle'
  copyState.pauseReason = ''
  copyState.stalled = false
  copyState.manualRevealed = false
  copyState.currentCharFailed = false
  copyState.flashWrong = null
  copyState.flashRight = null
  persistCopyState()
}

export async function importCopyArticle(title: string, rawText: string): Promise<CopyArticleRecord | null> {
  copyState.error = ''
  if (copyArticles.value.length >= MAX_COPY_ARTICLES) {
    copyState.error = `已达到 ${MAX_COPY_ARTICLES} 篇文章上限，请先在下方列表手动删除旧文章后再导入`
    return null
  }
  const normalized = normalizeRawText(rawText)
  if (!normalized.trim()) {
    copyState.error = '文本内容为空'
    return null
  }
  const hanziCount = countCopyHanzi(normalized)
  if (hanziCount === 0) {
    copyState.error = '文本中没有可抄写的汉字'
    return null
  }

  const record = createArticleRecord(title, normalized)
  pauseCopy('manual')
  copyArticles.value = [record, ...copyArticles.value]
  activeCopyArticleId.value = record.id
  copyState.phase = 'idle'
  copyState.pauseReason = ''
  copyState.manualRevealed = false
  copyState.currentCharFailed = false
  persistCopyState()
  await rebuildCurrentDoc()
  return record
}

export async function selectCopyArticle(id: string): Promise<void> {
  if (activeCopyArticleId.value === id) return
  if (copyState.phase === 'running') pauseCopy('manual')
  if (!copyArticles.value.some((a) => a.id === id)) return

  activeCopyArticleId.value = id
  copyState.phase = 'idle'
  copyState.pauseReason = ''
  copyState.manualRevealed = false
  copyState.currentCharFailed = false
  persistCopyState()
  await rebuildCurrentDoc()
}

export async function deleteCopyArticle(id: string): Promise<void> {
  if (activeCopyArticleId.value === id) pauseCopy('manual')
  const next = copyArticles.value.filter((a) => a.id !== id)
  if (next.length === 0) {
    next.push(createArticleRecord('默认示例文本', DEFAULT_SAMPLE_TEXT, 'copy-default'))
  }
  copyArticles.value = next
  if (activeCopyArticleId.value === id) {
    activeCopyArticleId.value = next[0].id
    copyState.phase = 'idle'
    copyState.pauseReason = ''
    await rebuildCurrentDoc()
  }
  persistCopyState()
}

/** 更新当前位置的拼音或双拼两键编码并保存 */
export async function updateCurrentCopyOverride(override: CopyOverride | null): Promise<boolean> {
  const article = activeCopyProgress.value
  if (!article || copyState.loading) return false
  const idx = article.cursor
  if (idx < 0 || idx >= currentDoc.value.items.length) return false

  if (!override || (!override.syllable?.trim() && !override.customCode?.trim())) {
    delete article.overrides[idx]
  } else {
    article.overrides[idx] = {
      syllable: override.syllable?.trim() || undefined,
      customCode: override.customCode?.trim().toLowerCase() || undefined,
    }
  }
  article.halfCode = []
  article.updatedAt = Date.now()
  copyState.currentCharFailed = false
  persistCopyState()
  await rebuildCurrentDoc()
  return !(currentDoc.value.items[idx]?.unencodable ?? false)
}

export function pressCopyCode(code: string): void {
  if (copyState.phase !== 'running' || copyState.loading) return
  const article = activeCopyProgress.value
  if (!article) return

  const res = applyCopyKey(
    {
      items: currentDoc.value.items,
      cursor: article.cursor,
      maxReachedCursor: article.maxReachedCursor,
      halfCode: article.halfCode,
      currentCharFailed: copyState.currentCharFailed,
      stats: article.stats,
    },
    code,
    settings.copyConfirmWithSpace,
  )

  if (res.event === 'ignored') return
  markCopyActivity()
  if (res.event === 'blocked-unencodable') return

  article.cursor = res.cursor
  article.maxReachedCursor = res.maxReachedCursor
  article.halfCode = res.halfCode
  article.stats = res.stats
  article.updatedAt = Date.now()
  copyState.currentCharFailed = res.currentCharFailed

  if (res.newlyCompleted > 0) {
    incrementDailyGoal(res.newlyCompleted)
  }

  if (res.event === 'miss') {
    flashCopy(code, 'wrong')
    playCopySound('miss')
    persistCopyState()
    return
  }

  if (code !== 'Space') flashCopy(code, 'right')
  if (res.event === 'complete-char') {
    copyState.manualRevealed = false
    playCopySound('complete')
    if (res.completedArticle) {
      flushElapsedTime()
      stopTicker()
      copyState.phase = 'completed'
    }
  } else {
    playCopySound('hit')
  }
  persistCopyState()
}

export function backspaceCopyKey(): void {
  if (copyState.loading) return
  if (copyState.phase !== 'running' && copyState.phase !== 'completed') return
  const article = activeCopyProgress.value
  if (!article) return

  const wasCompleted = copyState.phase === 'completed'
  markCopyActivity()
  const res = applyCopyBackspace({
    cursor: article.cursor,
    halfCode: article.halfCode,
  })
  if (!res.changed) return

  if (wasCompleted) {
    copyState.phase = 'running'
    startTicker()
  }
  article.cursor = res.cursor
  article.halfCode = res.halfCode
  article.updatedAt = Date.now()
  copyState.currentCharFailed = res.currentCharFailed
  copyState.manualRevealed = false
  persistCopyState()
}

export function toggleCopyReveal(): void {
  if (copyState.phase !== 'running') return
  copyState.manualRevealed = !copyState.manualRevealed
  markCopyActivity()
}

export function setCopyGuideLevel(level: CopyGuideLevel): void {
  copyGuideLevel.value = level
  persistCopyState()
}

watch(copyGuideLevel, () => {
  persistCopyState()
})

watch(() => settings.copyConfirmWithSpace, (enabled) => {
  if (!enabled && readyToAutoCommit.value) pressCopyCode('Space')
})

watch(() => settings.copySchemeId, (_, previous) => {
  if (!initialized) return
  flushElapsedTime(Date.now(), previous)
  stopTicker()
  copyState.phase = 'idle'
  copyState.pauseReason = ''
  copyState.manualRevealed = false
  copyState.currentCharFailed = false
  copyState.stalled = false
  copyState.flashWrong = null
  copyState.flashRight = null
  persistCopyState()
  void rebuildCurrentDoc()
}, { flush: 'sync' })

/** 供辅助展示：把键码数组转为字母数组 */
export function codesToDisplayLetters(codes: readonly string[]): string[] {
  return codes.map(codeToLetter)
}
