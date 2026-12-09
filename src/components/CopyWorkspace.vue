<script setup lang="ts">
/**
 * 「顺序抄写」主工作区组件。
 * 复用全局主题（nightMode）与字号（fontSize）设置。
 */
import { computed, nextTick, ref, watch } from 'vue'

import { calcCopyCpm, calcCopyKeyAccuracy, type CopyCharItem } from '../core/copy.ts'
import { codeToLetter } from '../core/keys.ts'
import {
  activeArticle,
  activeCopyProgress,
  activeDoc,
  COPY_DAILY_GOAL,
  copyAwaitingSpace,
  copyCompletedText,
  copyGuideLevel,
  copyHintState,
  copyState,
  copyTopCodeErrors,
  copyTypedCodes,
  currentCopyEncoding,
  currentCopyItem,
  dailyProgress,
  pauseCopy,
  previewCopyItems,
  resetCopyArticle,
  startOrResumeCopy,
  toggleCopyReveal,
  updateCurrentCopyOverride,
} from '../stores/copyMode.ts'
import { settings } from '../stores/settings.ts'
import CopyImportDialog from './CopyImportDialog.vue'
import InputSlots from './InputSlots.vue'

const showImport = ref(false)
const showEditOverride = ref(false)
const showCompletedPreview = ref(false)
const confirmReset = ref(false)
const readerStageRef = ref<HTMLElement | null>(null)
const overrideSyllable = ref('')
const overrideCustomCode = ref('')
const overrideError = ref('')
const copiedFeedback = ref(false)
const isWubi = computed(() => settings.copySchemeId === 'wubi86')
const otherWubiCodes = computed(() => {
  const item = currentCopyItem.value
  if (!isWubi.value || !item?.encoded || !copyHintState.value.showCurrentCode) return []
  return [item.encoded, ...(item.alternatives ?? [])]
    .filter((encoding) => encoding !== currentCopyEncoding.value)
    .map((encoding) => encoding.letters.join('').toUpperCase())
})

const totalHanzi = computed(() => activeDoc.value.items.length)
const cursor = computed(() => activeCopyProgress.value?.cursor ?? 0)
const progressPct = computed(() => {
  if (totalHanzi.value === 0) return '0.0%'
  return `${((cursor.value / totalHanzi.value) * 100).toFixed(1)}%`
})
const dailyPct = computed(() => Math.min(100, Math.round((dailyProgress.value.count / COPY_DAILY_GOAL) * 100)))

const phaseLabel = computed(() => {
  switch (copyState.phase) {
    case 'running':
      return '抄写中'
    case 'paused':
      return '已暂停'
    case 'completed':
      return '已完成'
    default:
      return '未开始'
  }
})

const typedLetters = computed(() => copyTypedCodes.value.map(codeToLetter))

/** 窗口化渲染正文，避免超长小说（6000+ 字）一次性渲染过多 DOM */
const WINDOW_BEFORE = 100
const WINDOW_AFTER = 240

const windowRange = computed(() => {
  const start = Math.max(0, cursor.value - WINDOW_BEFORE)
  const end = Math.min(totalHanzi.value, cursor.value + WINDOW_AFTER)
  return { start, end }
})

const visibleItems = computed<CopyCharItem[]>(() =>
  activeDoc.value.items.slice(windowRange.value.start, windowRange.value.end),
)

const cpmText = computed(() => {
  const stats = activeCopyProgress.value?.stats
  if (!stats) return '0'
  return calcCopyCpm(stats.completedHanzi, stats.elapsedMs).toFixed(0)
})

const accuracyText = computed(() => {
  const stats = activeCopyProgress.value?.stats
  if (!stats) return '100.0%'
  return `${(calcCopyKeyAccuracy(stats.correctKeys, stats.totalKeys) * 100).toFixed(1)}%`
})

function formatMs(ms: number): string {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const sec = total % 60
  return `${m}:${String(sec).padStart(2, '0')}`
}

function openOverrideEditor(): void {
  const item = currentCopyItem.value
  if (!item) return
  if (copyState.phase === 'running') pauseCopy('manual')
  overrideSyllable.value = item.syllable
  overrideCustomCode.value = item.customCode ?? ''
  overrideError.value = ''
  showEditOverride.value = true
}

async function saveOverride(): Promise<void> {
  const syl = overrideSyllable.value.trim()
  const code = overrideCustomCode.value.trim().toLowerCase()
  const allowedCode = isWubi.value ? /^[a-y]{1,4}$/ : /^[a-z]{2}$/
  if (code && !allowedCode.test(code)) {
    overrideError.value = isWubi.value ? '五笔码请输入 1 到 4 个 A–Y 字母' : '直接指定双拼码必须是 2 个英文字母（如 vh）'
    return
  }
  const ok = await updateCurrentCopyOverride({ syllable: isWubi.value ? undefined : syl, customCode: code || undefined })
  if (!ok) {
    overrideError.value = isWubi.value ? '码表未收录此字，请手动填写五笔码' : '该拼音无法用小鹤双拼编码，请检查拼写或直接填写 2 位双拼码'
    return
  }
  showEditOverride.value = false
}

async function restoreDefaultEncoding(): Promise<void> {
  await updateCurrentCopyOverride(null)
  showEditOverride.value = false
}

async function copyFinishedToClipboard(): Promise<void> {
  const text = copyCompletedText.value
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedFeedback.value = true
    setTimeout(() => {
      copiedFeedback.value = false
    }, 1800)
  } catch {
    showCompletedPreview.value = true
  }
}

function scrollCurrentIntoView(): void {
  const box = readerStageRef.value
  if (!box) return
  const currentEl = box.querySelector<HTMLElement>('[data-current-hanzi="true"]')
  if (!currentEl) return
  const boxRect = box.getBoundingClientRect()
  const elRect = currentEl.getBoundingClientRect()
  const pad = 28
  if (elRect.top < boxRect.top + pad || elRect.bottom > boxRect.bottom - pad) {
    box.scrollTop += elRect.top - boxRect.top - box.clientHeight * 0.35
  }
}

function onConfirmReset(): void {
  confirmReset.value = false
  resetCopyArticle()
}

watch([cursor, () => copyState.loading, () => settings.fontSize], () => {
  void nextTick(() => scrollCurrentIntoView())
})

watch(currentCopyItem, (item) => {
  if (item?.unencodable && !showEditOverride.value) {
    overrideSyllable.value = item.syllable
    overrideCustomCode.value = ''
  }
})

watch([isWubi, () => activeArticle.value?.id], () => {
  showEditOverride.value = false
  confirmReset.value = false
})

defineExpose({ openOverrideEditor, openImport: () => (showImport.value = true) })
</script>

<template>
  <div class="copy-wrap" :class="[`size-${settings.fontSize}`]">
    <!-- 顶部状态与今日目标 -->
    <div class="copy-header">
      <div class="header-left">
        <span class="phase-badge" :class="copyState.phase">{{ phaseLabel }}</span>
        <strong class="doc-title">{{ activeArticle?.title ?? '未选择文章' }}</strong>
        <span class="doc-progress">{{ cursor }} / {{ totalHanzi }} 字（{{ progressPct }}）</span>
      </div>

      <div class="daily-box">
        <span class="daily-text">今日目标：{{ dailyProgress.count }} / {{ COPY_DAILY_GOAL }} 字</span>
        <div class="daily-bar">
          <i :style="{ width: `${dailyPct}%` }" />
        </div>
      </div>

      <div class="header-actions">
        <button class="btn" type="button" @click="showImport = true">导入 / 切换文章</button>
        <button
          v-if="copyState.phase !== 'completed'"
          class="btn"
          type="button"
          @click="copyState.phase === 'running' ? pauseCopy('manual') : startOrResumeCopy()"
        >
          {{ copyState.phase === 'running' ? '暂停 (Esc)' : '开始 / 继续 (空格)' }}
        </button>
        <button class="btn" type="button" @click="confirmReset = true">重置进度</button>
        <button class="btn primary" type="button" :disabled="!copyCompletedText" @click="copyFinishedToClipboard">
          {{ copiedFeedback ? '已复制 ✓' : '复制已完成文本' }}
        </button>
        <button class="btn" type="button" @click="showCompletedPreview = !showCompletedPreview">
          {{ showCompletedPreview ? '收起已抄文本' : '查看已抄文本' }}
        </button>
      </div>
    </div>

    <div v-if="confirmReset" class="confirm-bar">
      <span>确认重置《{{ activeArticle?.title ?? '当前文章' }}》的抄写进度（{{ cursor }} / {{ totalHanzi }} 字）与统计吗？手工纠音会保留。</span>
      <div class="confirm-actions">
        <button class="btn small danger" type="button" @click="onConfirmReset">确认重置</button>
        <button class="btn small" type="button" @click="confirmReset = false">取消</button>
      </div>
    </div>

    <div v-if="copyState.storageWarning" class="warn-banner">{{ copyState.storageWarning }}</div>

    <!-- 主体：原文顺序阅读与逐字高亮区 -->
    <div ref="readerStageRef" class="reader-stage">
      <div v-if="copyState.loading" class="loading-tip">正在生成编码…</div>

      <div v-else class="reader-box">
        <div v-if="windowRange.start > 0" class="ellipsis-tip">…… 前文已抄写 {{ windowRange.start }} 字 ……</div>

        <div class="text-flow">
          <template v-for="item in visibleItems" :key="item.index">
            <span class="prefix">{{ item.prefix }}</span>
            <span
              class="hanzi"
              :data-current-hanzi="item.index === cursor ? 'true' : undefined"
              :class="{
                done: item.index < cursor,
                current: item.index === cursor,
                failed: item.index === cursor && copyState.currentCharFailed,
                unencodable: item.unencodable,
                overridden: item.overridden,
              }"
              :title="item.unencodable ? '无法编码，点击或按 F2 修正' : item.syllable"
              @click="item.index === cursor && openOverrideEditor()"
            >{{ item.char }}</span>
          </template>
          <span v-if="windowRange.end >= totalHanzi" class="prefix">{{ activeDoc.trailing }}</span>
        </div>

        <div v-if="windowRange.end < totalHanzi" class="ellipsis-tip">
          …… 后文还有 {{ totalHanzi - windowRange.end }} 字 ……
        </div>
      </div>

      <!-- 未开始 / 已暂停遮罩（保留顶栏与顶部按钮可操作） -->
      <div v-if="copyState.phase === 'idle' || copyState.phase === 'paused'" class="guard" @click="startOrResumeCopy()">
        <div class="guard-card">
          <h3>{{ copyState.phase === 'idle' ? '准备顺序抄写' : '抄写已暂停' }}</h3>
          <p v-if="copyState.pauseReason === 'tab-hidden'">已切离标签页，计时已暂停。</p>
          <p v-else-if="copyState.pauseReason === 'idle'">长时间未输入，已自动暂停，进度与半码已保存。</p>
          <p v-else>请确认使用英文输入法，按空格或点击下方按钮继续。</p>
          <button class="btn primary" type="button" @click.stop="startOrResumeCopy()">
            {{ copyState.phase === 'idle' ? '开始抄写（空格）' : '继续抄写（空格）' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 当前字操作与引导区 -->
    <div v-if="currentCopyItem" class="current-panel">
      <div class="current-main">
        <span class="cur-char" :class="{ unencodable: currentCopyItem.unencodable }">{{ currentCopyItem.char }}</span>
        <div class="cur-meta">
          <div class="cur-syllable">
            {{ isWubi ? '五笔 86' : currentCopyItem.syllable || '未知读音' }}
            <span v-if="currentCopyItem.overridden" class="tag">{{ isWubi ? '已改码' : '已纠音' }}</span>
            <span v-if="currentCopyItem.unencodable" class="tag bad">无法编码</span>
          </div>
          <div v-if="currentCopyEncoding" class="code-row">
            <InputSlots
              compact
              :letters="currentCopyEncoding.letters"
              :typed="typedLetters"
              :revealed="copyHintState.showCurrentCode"
              :highlight-next="copyHintState.highlightNextKey"
            />
            <span v-if="copyAwaitingSpace" class="commit-hint">按<kbd>空格</kbd>上屏</span>
          </div>
          <div v-else class="unencodable-tip">{{ isWubi ? '码表未收录此字，可手动改码' : '请补充拼音或两键编码' }}</div>
          <div v-if="otherWubiCodes.length" class="other-codes">其他可用码 {{ otherWubiCodes.join(' · ') }}</div>
        </div>
      </div>

      <div v-if="previewCopyItems.length > 0" class="preview-next">
        <span class="preview-label">后续预览：</span>
        <span v-for="nextItem in previewCopyItems" :key="nextItem.index" class="preview-chip">
          {{ nextItem.char }}
          <code>{{ nextItem.encoded ? nextItem.encoded.letters.join('') : '??' }}</code>
        </span>
      </div>

      <div class="current-actions">
        <button v-if="copyGuideLevel === 'blind'" class="btn small" type="button" @click="toggleCopyReveal()">
          {{ copyHintState.showCurrentCode ? '隐藏编码 (Tab)' : '查看编码 (Tab)' }}
        </button>
        <button class="btn small" type="button" @click="openOverrideEditor()">{{ isWubi ? '改码 (F2)' : '纠音 / 改码 (F2)' }}</button>
      </div>
    </div>

    <div v-else-if="copyState.phase === 'completed'" class="completed-banner">
      🎉 本篇已全部顺序抄写完成！可点击上方「复制已完成文本」导出完整排版文本。
    </div>

    <!-- 内联纠音 / 改码面板 -->
    <div v-if="showEditOverride && currentCopyItem" class="override-bar">
      <span>修正「{{ currentCopyItem.char }}」：</span>
      <label v-if="!isWubi">
        拼音
        <input v-model="overrideSyllable" type="text" placeholder="如 hang / xing" />
      </label>
      <label>
        {{ isWubi ? '五笔码' : '或直接双拼两键' }}
        <input v-model="overrideCustomCode" type="text" :maxlength="isWubi ? 4 : 2" :placeholder="isWubi ? '如 wqiy' : '如 hl'" />
      </label>
      <button class="btn small primary" type="button" @click="saveOverride">保存修正</button>
      <button class="btn small" type="button" @click="restoreDefaultEncoding">恢复默认</button>
      <button class="btn small" type="button" @click="showEditOverride = false">取消</button>
      <span v-if="overrideError" class="err">{{ overrideError }}</span>
    </div>

    <!-- 已完成文本预览（可选展开） -->
    <div v-if="showCompletedPreview" class="completed-preview">
      <div class="preview-head">已完成文本预览（原样保留标点、空行、缩进、英文与数字）：</div>
      <pre>{{ copyCompletedText || '（暂无已完成汉字）' }}</pre>
    </div>

    <!-- 实时统计与常错编码 -->
    <div class="copy-stats">
      <div class="stat-item"><strong>{{ cpmText }}</strong><span>字/分</span></div>
      <div class="stat-item"><strong>{{ accuracyText }}</strong><span>按键正确率</span></div>
      <div class="stat-item">
        <strong>{{ activeCopyProgress?.stats.combo ?? 0 }}</strong>
        <span>连击（最长 {{ activeCopyProgress?.stats.maxCombo ?? 0 }}）</span>
      </div>
      <div class="stat-item"><strong>{{ formatMs(activeCopyProgress?.stats.elapsedMs ?? 0) }}</strong><span>有效时长</span></div>
      <div class="stat-item"><strong>{{ activeCopyProgress?.stats.errors ?? 0 }}</strong><span>错误击键</span></div>
      <div v-if="copyTopCodeErrors.length > 0" class="error-codes">
        <span class="err-label">常错编码：</span>
        <span v-for="err in copyTopCodeErrors" :key="err.label" class="err-pill">
          {{ err.label }} ×{{ err.count }}
        </span>
      </div>
    </div>

    <CopyImportDialog v-if="showImport" @close="showImport = false" />
  </div>
</template>

<style scoped>
.copy-wrap {
  width: min(1040px, 96vw);
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--text);
}

.copy-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 10px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.phase-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
}

.phase-badge.running {
  color: var(--ok);
  border-color: var(--ok);
}

.phase-badge.paused {
  color: var(--hint-border);
  border-color: var(--hint-border);
}

.phase-badge.completed {
  color: var(--accent);
  border-color: var(--accent);
}

.doc-title {
  font-size: 14px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-progress {
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--text-dim);
}

.daily-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 190px;
}

.daily-text {
  font-size: 12px;
  color: var(--text-dim);
}

.daily-bar {
  height: 6px;
  background: var(--slot);
  border-radius: 999px;
  overflow: hidden;
}

.daily-bar i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}

.header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.warn-banner,
.confirm-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 12px;
  font-size: 12.5px;
  color: var(--danger);
  background: var(--panel);
  border: 1px solid var(--danger);
  border-radius: 6px;
}

.confirm-actions {
  display: flex;
  gap: 6px;
}

.btn.danger {
  color: var(--danger);
  border-color: var(--danger);
}

.reader-stage {
  position: relative;
  min-height: 190px;
  max-height: 290px;
  overflow: auto;
  padding: 14px 18px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
}

.loading-tip,
.ellipsis-tip {
  font-size: 12px;
  color: var(--text-faint);
  margin: 4px 0;
}

.text-flow {
  font-family: var(--han);
  font-size: 21px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
}

.size-small .text-flow {
  font-size: 17px;
}

.size-large .text-flow {
  font-size: 26px;
}

.prefix {
  color: var(--text-dim);
}

.hanzi {
  color: var(--text-faint);
}

.hanzi.done {
  color: var(--ok);
}

.hanzi.current {
  color: var(--text);
  font-weight: 700;
  background: var(--accent-soft);
  border-bottom: 3px solid var(--accent);
  border-radius: 3px;
  padding: 0 2px;
  cursor: pointer;
}

.hanzi.current.failed,
.hanzi.unencodable {
  border-bottom-color: var(--danger);
  color: var(--danger);
}

.hanzi.overridden {
  text-decoration: underline dotted var(--accent);
}

.guard {
  position: absolute;
  inset: 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg) 74%, transparent);
  backdrop-filter: blur(1.5px);
  cursor: pointer;
}

.guard-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 16px 24px;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  text-align: center;
}

.guard-card h3 {
  margin: 0;
  font-size: 16px;
}

.guard-card p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
}

.current-panel {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
}

.current-main {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cur-char {
  font-family: var(--han);
  font-size: 40px;
  line-height: 1;
}

.cur-char.unencodable {
  color: var(--danger);
}

.cur-meta {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cur-syllable {
  font-family: var(--mono);
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.code-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.other-codes {
  color: var(--text);
  font: 12px var(--mono);
}

.commit-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}

.commit-hint kbd {
  color: var(--accent);
  font: inherit;
  font-weight: 600;
}

.tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
}

.tag.bad {
  background: transparent;
  border: 1px solid var(--danger);
  color: var(--danger);
}

.unencodable-tip {
  font-size: 12px;
  color: var(--danger);
}

.preview-next {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-dim);
}

.preview-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  background: var(--panel-soft);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-family: var(--han);
}

.preview-chip code {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--accent);
}

.current-actions {
  display: flex;
  gap: 8px;
}

.override-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 14px;
  font-size: 13px;
  background: var(--panel);
  border: 1px solid var(--accent);
  border-radius: 8px;
}

.override-bar input {
  width: 96px;
  margin-left: 4px;
  padding: 3px 7px;
  font-family: var(--mono);
  font-size: 13px;
  color: var(--text);
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 4px;
}

.err {
  font-size: 12px;
  color: var(--danger);
}

.completed-banner {
  padding: 10px 14px;
  font-size: 13.5px;
  color: var(--ok);
  background: var(--panel);
  border: 1px solid var(--ok);
  border-radius: 8px;
  text-align: center;
}

.completed-preview {
  padding: 10px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}

.preview-head {
  font-size: 12px;
  color: var(--text-dim);
  margin-bottom: 6px;
}

.completed-preview pre {
  margin: 0;
  max-height: 140px;
  overflow: auto;
  font-family: var(--han);
  font-size: 13.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.copy-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 20px;
  padding: 8px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--text-dim);
}

.stat-item {
  display: flex;
  align-items: baseline;
  gap: 5px;
}

.stat-item strong {
  font-family: var(--mono);
  font-size: 15px;
  color: var(--text);
}

.error-codes {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.err-pill {
  font-family: var(--mono);
  font-size: 11.5px;
  padding: 1px 6px;
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 4px;
}

.btn {
  padding: 4px 10px;
  font-size: 12.5px;
  color: var(--text);
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  cursor: pointer;
}

.btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.btn.primary {
  color: var(--accent);
  border-color: var(--accent);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn.small {
  padding: 3px 8px;
  font-size: 12px;
}
</style>
