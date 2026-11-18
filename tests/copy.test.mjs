/**
 * 「顺序抄写」模式核心逻辑与持久化测试。
 * 测试语料使用自造短例与重复拼成的 6000+ 汉字长样本。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pinyin } from 'pinyin-pro'

import {
  applyCopyBackspace,
  applyCopyKey,
  buildCompletedText,
  buildCopyDocument,
  calcCopyCpm,
  calcCopyKeyAccuracy,
  countCopyHanzi,
  createEmptyCopyStats,
  getCopyHintState,
  segmentForPinyin,
  topCodeErrors,
} from '../src/core/copy.ts'
import { splitSyllables } from '../src/core/text.ts'
import {
  activeArticle,
  backspaceCopyKey,
  copyArticles,
  copyState,
  dailyProgress,
  deserializeArticles,
  importCopyArticle,
  initCopyMode,
  MAX_COPY_ARTICLES,
  pauseCopy,
  pressCopyCode,
  serializeArticles,
  startOrResumeCopy,
} from '../src/stores/copyMode.ts'

function toSyllablesWithPinyinPro(hanziRun) {
  const res = pinyin(hanziRun, { type: 'array', toneType: 'none', v: true })
  if (Array.isArray(res)) return res.map((s) => String(s))
  return splitSyllables(String(res))
}

test('长样本（>= 6000 汉字）：顺序逐字抄写完成且计数与排版还原准确', () => {
  const unit = '    小鹤双拼练习：今天天气真好，我们一起写代码！English 123。\n\n'
  const repeatCount = 320 // 19 汉字 * 320 = 6080 汉字
  const longText = unit.repeat(repeatCount)
  assert.ok(countCopyHanzi(longText) >= 6000, '长样本应至少包含 6000 个汉字')

  const doc = buildCopyDocument(longText, toSyllablesWithPinyinPro)
  assert.equal(doc.items.length, countCopyHanzi(longText))

  let cursor = 0
  let maxReachedCursor = 0
  let halfCode = []
  let currentCharFailed = false
  let stats = createEmptyCopyStats()
  let completedArticle = false

  for (let i = 0; i < doc.items.length; i += 1) {
    const item = doc.items[i]
    assert.ok(item.encoded, `第 ${i} 个字「${item.char}」应可编码`)
    for (const code of item.encoded.codes) {
      const res = applyCopyKey(
        { items: doc.items, cursor, maxReachedCursor, halfCode, currentCharFailed, stats },
        code,
      )
      cursor = res.cursor
      maxReachedCursor = res.maxReachedCursor
      halfCode = res.halfCode
      currentCharFailed = res.currentCharFailed
      stats = res.stats
      completedArticle = res.completedArticle
    }
  }

  assert.equal(completedArticle, true)
  assert.equal(cursor, doc.items.length)
  assert.equal(stats.completedHanzi, doc.items.length)
  assert.equal(stats.totalKeys, doc.items.length * 2)
  assert.equal(stats.correctKeys, doc.items.length * 2)
  assert.equal(stats.errors, 0)
  assert.equal(buildCompletedText(doc, cursor), doc.rawText)
})

test('错第二键保留第一键，且记录常错编码与归零连击', () => {
  const doc = buildCopyDocument('双拼', toSyllablesWithPinyinPro)
  // 双 = shuang -> u + l -> KeyU, KeyL
  let state = {
    items: doc.items,
    cursor: 0,
    maxReachedCursor: 0,
    halfCode: [],
    currentCharFailed: false,
    stats: createEmptyCopyStats(),
  }

  // 第一键按对 KeyU
  let res = applyCopyKey(state, 'KeyU')
  assert.equal(res.event, 'hit')
  assert.deepEqual(res.halfCode, ['KeyU'])

  // 第二键按错 KeyA（期望 KeyL）
  res = applyCopyKey(
    { ...state, halfCode: res.halfCode, stats: res.stats },
    'KeyA',
  )
  assert.equal(res.event, 'miss')
  assert.deepEqual(res.halfCode, ['KeyU'], '错第二键必须保留第一键半码')
  assert.equal(res.cursor, 0)
  assert.equal(res.currentCharFailed, true)
  assert.equal(res.stats.errors, 1)
  assert.equal(res.stats.combo, 0)
  assert.ok(topCodeErrors(res.stats.codeErrors).length === 1)

  // 再按对第二键 KeyL 完成当前字
  res = applyCopyKey(
    { ...state, halfCode: res.halfCode, currentCharFailed: res.currentCharFailed, stats: res.stats },
    'KeyL',
  )
  assert.equal(res.event, 'complete-char')
  assert.equal(res.cursor, 1)
  assert.deepEqual(res.halfCode, [])
  assert.equal(res.stats.completedHanzi, 1)
})

test('可选空格上屏只提交完整编码，空格不计入编码击键', () => {
  const doc = buildCopyDocument('你', toSyllablesWithPinyinPro)
  let state = {
    items: doc.items,
    cursor: 0,
    maxReachedCursor: 0,
    halfCode: [],
    currentCharFailed: false,
    stats: createEmptyCopyStats(),
  }
  const press = (code) => {
    const result = applyCopyKey(state, code, true)
    state = { ...result, items: doc.items }
    return result
  }

  assert.equal(press('Space').event, 'ignored')
  assert.equal(press('KeyN').event, 'hit')
  assert.equal(press('Space').event, 'ignored')
  assert.equal(press('KeyZ').event, 'miss')
  assert.deepEqual(state.halfCode, ['KeyN'])

  assert.equal(press('KeyI').cursor, 0)
  assert.deepEqual(state.halfCode, ['KeyN', 'KeyI'])
  assert.equal(state.stats.completedHanzi, 0)
  assert.equal(press('KeyH').event, 'ignored')
  assert.deepEqual(applyCopyBackspace(state).halfCode, ['KeyN'])

  const submitted = press('Space')
  assert.equal(submitted.event, 'complete-char')
  assert.equal(submitted.cursor, 1)
  assert.equal(submitted.stats.completedHanzi, 1)
  assert.equal(submitted.stats.correctKeys, 2)
  assert.equal(submitted.stats.totalKeys, 3)
  assert.equal(press('Space').event, 'ignored')
})

test('逐键退格：先撤回半码再回到上一字，且重打不重复累计完成字数', () => {
  const doc = buildCopyDocument('你好', toSyllablesWithPinyinPro)
  let cursor = 0
  let maxReachedCursor = 0
  let halfCode = []
  let currentCharFailed = false
  let stats = createEmptyCopyStats()

  // 完成第一个字「你」(n+i -> KeyN, KeyI)
  for (const code of doc.items[0].encoded.codes) {
    const r = applyCopyKey({ items: doc.items, cursor, maxReachedCursor, halfCode, currentCharFailed, stats }, code)
    cursor = r.cursor
    maxReachedCursor = r.maxReachedCursor
    halfCode = r.halfCode
    stats = r.stats
  }
  assert.equal(cursor, 1)
  assert.equal(stats.completedHanzi, 1)

  // 输入第二个字「好」的第一键（半码）
  const rHalf = applyCopyKey({ items: doc.items, cursor, maxReachedCursor, halfCode, currentCharFailed, stats }, doc.items[1].encoded.codes[0])
  halfCode = rHalf.halfCode
  stats = rHalf.stats
  assert.equal(halfCode.length, 1)

  // 第一次退格：撤回半码，停留在第 2 个字
  const bs1 = applyCopyBackspace({ cursor, halfCode })
  assert.equal(bs1.changed, true)
  assert.equal(bs1.cursor, 1)
  assert.deepEqual(bs1.halfCode, [])

  // 第二次退格：无半码，回到上一字「你」
  const bs2 = applyCopyBackspace({ cursor: bs1.cursor, halfCode: bs1.halfCode })
  assert.equal(bs2.changed, true)
  assert.equal(bs2.cursor, 0)
  assert.deepEqual(bs2.halfCode, [])

  // 重新输入「你」，不应重复增加 completedHanzi 或 newlyCompleted
  let totalNew = 0
  cursor = bs2.cursor
  halfCode = bs2.halfCode
  for (const code of doc.items[0].encoded.codes) {
    const r = applyCopyKey({ items: doc.items, cursor, maxReachedCursor, halfCode, currentCharFailed, stats }, code)
    cursor = r.cursor
    maxReachedCursor = r.maxReachedCursor
    halfCode = r.halfCode
    stats = r.stats
    totalNew += r.newlyCompleted
  }
  assert.equal(cursor, 1)
  assert.equal(totalNew, 0, '退格重打已完成的字不能重复计入今日目标')
  assert.equal(stats.completedHanzi, 1)
})

test('换行、空行、缩进、英文、数字、标点原样保留，且隔着标点不拼为一词', () => {
  const raw = '    行，长。\n\n    银行行长 English 42!'
  const segments = segmentForPinyin(raw)
  const hanziSegments = segments.filter((s) => s.kind === 'hanzi').map((s) => s.text)
  assert.deepEqual(hanziSegments, ['行', '长', '银行行长'])

  const doc = buildCopyDocument(raw, toSyllablesWithPinyinPro)
  // 「行，长」分开转音，不拼成「行长」
  assert.equal(doc.items[0].char, '行')
  assert.equal(doc.items[1].char, '长')
  // 完成前 2 字「行」「长」时，同行标点「。」自动带出，但下一段的空行缩进等待下一段首字
  assert.equal(buildCompletedText(doc, 2), '    行，长。')
  // 全部完成时与原文完全一致
  assert.equal(buildCompletedText(doc, doc.items.length), raw)
})

test('不能编码的汉字保留不吞标点，且支持手工纠音或改码后继续推进', () => {
  const raw = '嗯，好！'
  // 模拟 pinyin-pro 对「嗯」返回无法直接编码的音节 'n'
  const doc = buildCopyDocument(raw, () => ['n', 'hao'])
  assert.equal(doc.items.length, 2)
  assert.equal(doc.items[0].char, '嗯')
  assert.equal(doc.items[0].unencodable, true)
  assert.equal(doc.items[1].prefix, '，')

  // 未修正前按任意键不能跳过
  const blocked = applyCopyKey(
    {
      items: doc.items,
      cursor: 0,
      maxReachedCursor: 0,
      halfCode: [],
      currentCharFailed: false,
      stats: createEmptyCopyStats(),
    },
    'KeyE',
  )
  assert.equal(blocked.event, 'blocked-unencodable')
  assert.equal(blocked.cursor, 0)

  // 手工纠音为 en 后再构建，可正常编码并保留邻接标点
  const fixedDoc = buildCopyDocument(raw, () => ['n', 'hao'], { 0: { syllable: 'en' } })
  assert.equal(fixedDoc.items[0].unencodable, false)
  assert.equal(fixedDoc.items[0].overridden, true)
  assert.deepEqual(fixedDoc.items[0].encoded.letters, ['e', 'n'])
  assert.equal(fixedDoc.items[1].prefix, '，')

  // 也支持直接指定两键编码
  const customCodeDoc = buildCopyDocument(raw, () => ['n', 'hao'], { 0: { customCode: 'ee' } })
  assert.equal(customCodeDoc.items[0].unencodable, false)
  assert.deepEqual(customCodeDoc.items[0].encoded.letters, ['e', 'e'])
})

test('跨刷新持久化：保存并恢复稳定位置、半码、手工纠音与累计统计', () => {
  const original = [
    {
      id: 'copy-test-1',
      title: '测试篇目',
      rawText: '    第一行\n\n    第二行',
      cursor: 3,
      maxReachedCursor: 4,
      halfCode: ['KeyH'],
      overrides: { 3: { syllable: 'hang' } },
      stats: {
        completedHanzi: 4,
        correctKeys: 9,
        totalKeys: 10,
        errors: 1,
        combo: 2,
        maxCombo: 4,
        elapsedMs: 12000,
        keyErrors: { KeyA: 1 },
        charErrors: { 行: 1 },
        codeErrors: { 'hl (hang)': 1 },
      },
      createdAt: 1000,
      updatedAt: 2000,
    },
  ]

  const json = serializeArticles(original)
  const restored = deserializeArticles(json)
  assert.equal(restored.length, 1)
  assert.equal(restored[0].cursor, 3)
  assert.equal(restored[0].maxReachedCursor, 4)
  assert.deepEqual(restored[0].halfCode, ['KeyH'])
  assert.deepEqual(restored[0].overrides, { 3: { syllable: 'hang' } })
  assert.equal(restored[0].stats.completedHanzi, 4)
  assert.equal(restored[0].stats.elapsedMs, 12000)
  assert.equal(calcCopyCpm(restored[0].stats.completedHanzi, restored[0].stats.elapsedMs), 20)
  assert.equal(calcCopyKeyAccuracy(restored[0].stats.correctKeys, restored[0].stats.totalKeys), 0.9)
})

test('三种引导等级：新手全提示+预读2字、熟练停顿或出错提示、盲打主动查看', () => {
  assert.deepEqual(getCopyHintState('novice', { stalled: false, currentFailed: false, manualRevealed: false }), {
    showCurrentCode: true,
    highlightNextKey: true,
    previewCount: 2,
  })
  assert.deepEqual(getCopyHintState('proficient', { stalled: false, currentFailed: false, manualRevealed: false }), {
    showCurrentCode: false,
    highlightNextKey: false,
    previewCount: 0,
  })
  assert.deepEqual(getCopyHintState('proficient', { stalled: true, currentFailed: false, manualRevealed: false }), {
    showCurrentCode: true,
    highlightNextKey: true,
    previewCount: 0,
  })
  assert.deepEqual(getCopyHintState('proficient', { stalled: false, currentFailed: true, manualRevealed: false }), {
    showCurrentCode: true,
    highlightNextKey: true,
    previewCount: 0,
  })
  assert.deepEqual(getCopyHintState('blind', { stalled: true, currentFailed: true, manualRevealed: false }), {
    showCurrentCode: false,
    highlightNextKey: false,
    previewCount: 0,
  })
  assert.deepEqual(getCopyHintState('blind', { stalled: false, currentFailed: false, manualRevealed: true }), {
    showCurrentCode: true,
    highlightNextKey: true,
    previewCount: 0,
  })
})

test('扩展区汉字（如 𠮷）与 〇 不静默跳过，可纠音且不导致后续读音错位', () => {
  const raw = '你，𠮷好〇。\n\n  行。'
  assert.equal(countCopyHanzi(raw), 5)

  const doc = buildCopyDocument(raw, toSyllablesWithPinyinPro)
  assert.deepEqual(
    doc.items.map((it) => it.char),
    ['你', '𠮷', '好', '〇', '行'],
  )
  assert.equal(doc.items[1].prefix, '，')
  assert.equal(doc.items[2].prefix, '')
  assert.equal(doc.items[2].syllable, 'hao', '𠮷 之后的好读音不能错位')
  assert.equal(doc.items[4].syllable, 'xing')
  assert.equal(buildCompletedText(doc, doc.items.length), raw)

  // 若 𠮷 无法编码，应占 1 位并可手工纠音；即使 pinyin-pro 可编或不可编，手工纠音覆盖后均正常
  const unencodableDoc = buildCopyDocument('你，𠮷好。', (run) =>
    run === '𠮷好' ? ['𠮷', 'hao'] : toSyllablesWithPinyinPro(run),
  )
  assert.equal(unencodableDoc.items[1].char, '𠮷')
  assert.equal(unencodableDoc.items[1].unencodable, true)
  assert.equal(unencodableDoc.items[2].syllable, 'hao')
})

test('连击按连续正确击键计数，每按对 1 键加 1，错键归零', () => {
  const doc = buildCopyDocument('双拼', toSyllablesWithPinyinPro)
  let state = {
    items: doc.items,
    cursor: 0,
    maxReachedCursor: 0,
    halfCode: [],
    currentCharFailed: false,
    stats: createEmptyCopyStats(),
  }

  // 第 1 个字第 1 键对 -> combo = 1
  let res = applyCopyKey(state, doc.items[0].encoded.codes[0])
  assert.equal(res.stats.combo, 1)
  assert.equal(res.stats.maxCombo, 1)

  // 第 1 个字第 2 键对 -> combo = 2
  res = applyCopyKey(
    { ...state, halfCode: res.halfCode, stats: res.stats },
    doc.items[0].encoded.codes[1],
  )
  assert.equal(res.stats.combo, 2)
  assert.equal(res.stats.maxCombo, 2)

  // 第 2 个字第 1 键对 -> combo = 3
  res = applyCopyKey(
    { items: doc.items, cursor: res.cursor, maxReachedCursor: res.maxReachedCursor, halfCode: res.halfCode, currentCharFailed: false, stats: res.stats },
    doc.items[1].encoded.codes[0],
  )
  assert.equal(res.stats.combo, 3)
  assert.equal(res.stats.maxCombo, 3)

  // 第 2 个字第 2 键错 -> combo 归零，maxCombo 保留 3
  res = applyCopyKey(
    { items: doc.items, cursor: res.cursor, maxReachedCursor: res.maxReachedCursor, halfCode: res.halfCode, currentCharFailed: false, stats: res.stats },
    'KeyZ',
  )
  assert.equal(res.stats.combo, 0)
  assert.equal(res.stats.maxCombo, 3)
})

test('单键快照原子落盘：按 N 后报 QuotaExceededError，按 I 完成并恢复再暂停，重新加载后 cursor 与今日均为 1', async () => {
  const store = new Map()
  let failSnapshotWrite = false

  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (failSnapshotWrite && k === 'shuangpin.copy.snapshot.v2') {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      store.set(k, String(v))
    },
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }

  try {
    await initCopyMode({ forceReload: true })
    const imported = await importCopyArticle('复现', '你好。')
    assert.ok(imported)
    startOrResumeCopy()

    // 1) 按 N 完成半码
    pressCopyCode('KeyN')
    assert.deepEqual(activeArticle.value.halfCode, ['KeyN'])

    // 2) 模拟存储暂时报 QuotaExceededError，按 I 完成「你」
    failSnapshotWrite = true
    pressCopyCode('KeyI')
    assert.equal(activeArticle.value.cursor, 1)
    assert.equal(dailyProgress.value.count, 1, '内存中应保留已完成的今日字数')
    assert.ok(copyState.storageWarning.length > 0, '保存失败必须显示警告')

    // 3) 恢复存储并暂停（触发重试落盘）
    failSnapshotWrite = false
    pauseCopy('manual')
    assert.equal(copyState.storageWarning, '', '整次写成功后警告应清除')

    // 4) 模拟重新加载（清空内存状态，从 localStorage 重读）
    copyArticles.value = []
    dailyProgress.value = { date: '1970-01-01', count: 0 }
    await initCopyMode({ forceReload: true })
    assert.equal(activeArticle.value.cursor, 1, '重新加载后 cursor 应为 1')
    assert.equal(dailyProgress.value.count, 1, '重新加载后今日字数应为 1')

    // 5) 验证完成后可退格重打且不重复累计，以及 20 篇上限不自动淘汰
    startOrResumeCopy()
    pressCopyCode('KeyH')
    pressCopyCode('KeyC')
    assert.equal(copyState.phase, 'completed')
    assert.equal(dailyProgress.value.count, 2)
    backspaceCopyKey()
    assert.equal(copyState.phase, 'running')
    assert.equal(activeArticle.value.cursor, 1)
    pressCopyCode('KeyH')
    pressCopyCode('KeyC')
    assert.equal(copyState.phase, 'completed')
    assert.equal(dailyProgress.value.count, 2, '完成后退格重打不应重复累计今日字数')

    while (copyArticles.value.length < MAX_COPY_ARTICLES) {
      await importCopyArticle(`篇-${copyArticles.value.length}`, '一')
    }
    assert.equal(copyArticles.value.length, MAX_COPY_ARTICLES)
    const oldestId = copyArticles.value[copyArticles.value.length - 1].id
    const rejected = await importCopyArticle('第21篇', '二')
    assert.equal(rejected, null)
    assert.ok(copyState.error.includes('20'))
    assert.equal(copyArticles.value.length, MAX_COPY_ARTICLES)
    assert.ok(copyArticles.value.some((a) => a.id === oldestId), '不应自动淘汰旧稿')
  } finally {
    globalThis.localStorage = originalLocalStorage
  }
})

test('向下兼容：无 v2 快照时能从四个旧 v1 键正常迁移加载', async () => {
  const store = new Map()
  const today = new Date()
  const dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  store.set(
    'shuangpin.copy.articles.v1',
    JSON.stringify([
      {
        id: 'legacy-1',
        title: '旧版文章',
        rawText: '你好',
        cursor: 1,
        maxReachedCursor: 1,
        halfCode: ['KeyH'],
        overrides: {},
        stats: createEmptyCopyStats(),
        createdAt: 100,
        updatedAt: 200,
      },
    ]),
  )
  store.set('shuangpin.copy.active.v1', 'legacy-1')
  store.set('shuangpin.copy.daily.v1', JSON.stringify({ date: dateKey, count: 1 }))
  store.set('shuangpin.copy.guide.v1', 'proficient')

  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }

  try {
    await initCopyMode({ forceReload: true })
    assert.equal(activeArticle.value.id, 'legacy-1')
    assert.equal(activeArticle.value.cursor, 1)
    assert.deepEqual(activeArticle.value.halfCode, ['KeyH'])
    assert.equal(dailyProgress.value.count, 1)
    assert.ok(store.has('shuangpin.copy.snapshot.v2'), '迁移后应落盘 v2 快照')
  } finally {
    globalThis.localStorage = originalLocalStorage
  }
})
