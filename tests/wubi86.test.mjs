import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyCopyBackspace, applyCopyKey, buildCompletedText, createEmptyCopyStats, isCopyCodeReady, preferredCopyEncoding } from '../src/core/copy.ts'
import { buildWubi86CopyDocument, lookupWubi86 } from '../src/core/wubi86.ts'

function player(text, confirmWithSpace = false, overrides = {}) {
  const doc = buildWubi86CopyDocument(text, overrides)
  let state = {
    items: doc.items, cursor: 0, maxReachedCursor: 0, halfCode: [],
    currentCharFailed: false, stats: createEmptyCopyStats(),
  }
  return {
    doc,
    get state() { return state },
    press(code) {
      const result = applyCopyKey(state, code, confirmWithSpace)
      state = { ...state, ...result }
      return result
    },
    backspace() { state = { ...state, ...applyCopyBackspace(state) } },
  }
}

test('五笔 86 常见单字码与极点、Rime 参考码表一致', () => {
  assert.deepEqual(lookupWubi86('你'), ['wqiy', 'wqi', 'wq'])
  assert.deepEqual(lookupWubi86('好'), ['vbg', 'vb'])
  assert.deepEqual(lookupWubi86('工'), ['aaaa', 'aaa', 'a'])
  assert.ok(lookupWubi86('我').includes('q'))
  assert.ok(lookupWubi86('我').includes('trnt'))
  assert.deepEqual(lookupWubi86('你好'), [], '词组不能作为单字码')
})

test('一码可按空格，也可在有效前缀上继续输入四码', () => {
  const copy = player('工工')
  assert.equal(copy.press('Space').event, 'ignored')
  assert.equal(copy.press('KeyA').cursor, 0)
  assert.equal(isCopyCodeReady(copy.doc.items[0], copy.state.halfCode), true)
  assert.equal(copy.press('Space').cursor, 1)
  for (let n = 0; n < 3; n += 1) assert.equal(copy.press('KeyA').cursor, 1)
  assert.equal(copy.press('KeyA').completedArticle, true)
  assert.equal(copy.state.stats.totalKeys, 5)
  assert.equal(copy.state.stats.completedHanzi, 2)
})

test('替代简码改变下一键提示，错键和退格保留正确位置', () => {
  const copy = player('我好')
  assert.equal(copy.press('KeyQ').event, 'hit')
  assert.equal(preferredCopyEncoding(copy.doc.items[0], copy.state.halfCode).letters.join(''), 'q')
  copy.backspace()
  assert.equal(copy.press('KeyT').event, 'hit')
  assert.equal(copy.press('KeyA').event, 'miss')
  assert.deepEqual(copy.state.halfCode, ['KeyT'])
  for (const key of ['KeyR', 'KeyN', 'KeyT']) copy.press(key)
  assert.equal(copy.state.cursor, 1)
  for (const key of ['KeyV', 'KeyB', 'KeyG']) copy.press(key)
  assert.equal(copy.state.cursor, 1, '三码全码仍需要空格')
  assert.equal(copy.press('Space').completedArticle, true)
})

test('开启空格上屏时四码也等待确认，未收录字可手动补码', () => {
  const copy = player('国𰻞。', true, { 1: { customCode: 'yx' } })
  for (const key of ['KeyL', 'KeyG', 'KeyY', 'KeyI']) copy.press(key)
  assert.equal(copy.state.cursor, 0)
  copy.press('Space')
  copy.press('KeyY')
  copy.press('KeyX')
  copy.press('Space')
  assert.equal(buildCompletedText(copy.doc, copy.state.cursor), '国𰻞。')
  assert.equal(player('𰻞').press('KeyY').event, 'blocked-unencodable')
})

test('六千字五笔顺序抄写完成后保留原格式', () => {
  const text = '　工、我和你。\n\n'.repeat(1500)
  const copy = player(text)
  for (const item of copy.doc.items) {
    assert.ok(item.encoded)
    for (const key of item.encoded.codes) copy.press(key)
    if (item.encoded.codes.length < 4) copy.press('Space')
  }
  assert.equal(copy.state.cursor, 6000)
  assert.equal(copy.state.stats.completedHanzi, 6000)
  assert.equal(buildCompletedText(copy.doc, copy.state.cursor), text)
})
