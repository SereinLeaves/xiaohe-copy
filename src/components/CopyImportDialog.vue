<script setup lang="ts">
/**
 * 顺序抄写：导入 / 切换文章弹窗。
 * 支持粘贴长篇小说/文本（无 3000 字限制，支持 6000+ 汉字）或导入 UTF-8 .txt 文件。
 */
import { computed, ref } from 'vue'

import { countCopyHanzi } from '../core/copy.ts'
import {
  activeCopyArticleId,
  copyArticles,
  copyProgressFor,
  copyState,
  deleteCopyArticle,
  importCopyArticle,
  MAX_COPY_ARTICLES,
  selectCopyArticle,
} from '../stores/copyMode.ts'

const emit = defineEmits<{ close: [] }>()

const titleInput = ref('')
const textInput = ref('')
const fileNameHint = ref('')
const pendingDeleteId = ref<string | null>(null)

const inputHanziCount = computed(() => countCopyHanzi(textInput.value))
const atArticleLimit = computed(() => copyArticles.value.length >= MAX_COPY_ARTICLES)

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  fileNameHint.value = file.name
  if (!titleInput.value.trim()) {
    titleInput.value = file.name.replace(/\.txt$/i, '')
  }
  const content = await file.text()
  textInput.value = content
  input.value = ''
}

async function onImport(): Promise<void> {
  const created = await importCopyArticle(titleInput.value, textInput.value)
  if (created) {
    titleInput.value = ''
    textInput.value = ''
    fileNameHint.value = ''
    emit('close')
  }
}

async function onSelect(id: string): Promise<void> {
  await selectCopyArticle(id)
  emit('close')
}

async function onDelete(id: string): Promise<void> {
  pendingDeleteId.value = null
  await deleteCopyArticle(id)
}

function articleProgressText(cursor: number, rawText: string): string {
  const total = countCopyHanzi(rawText)
  if (total === 0) return '0 / 0 字'
  const pct = ((cursor / total) * 100).toFixed(1)
  return `${cursor} / ${total} 字（${pct}%）`
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <div class="card">
      <header>
        <h2>顺序抄写 · 文章管理与导入</h2>
        <button class="close" type="button" title="关闭（Esc）" @click="emit('close')">✕</button>
      </header>

      <section class="import-box">
        <div class="row">
          <input
            v-model="titleInput"
            type="text"
            class="title-input"
            placeholder="文章标题（可选，默认取首行）"
          />
          <label class="file-btn">
            导入 UTF-8 TXT
            <input type="file" accept=".txt,text/plain" hidden @change="onFileChange" />
          </label>
          <span v-if="fileNameHint" class="file-name">{{ fileNameHint }}</span>
        </div>

        <textarea
          v-model="textInput"
          rows="7"
          placeholder="在此粘贴小说或长文（支持 6000+ 汉字，原样保留换行、空行、缩进、英文、数字与标点）…"
        />

        <div class="import-footer">
          <span class="count-hint">当前识别汉字：{{ inputHanziCount }} 字</span>
          <span v-if="atArticleLimit" class="err">已达 {{ MAX_COPY_ARTICLES }} 篇上限，请先删除旧文章后再导入</span>
          <span v-else-if="copyState.error" class="err">{{ copyState.error }}</span>
          <button
            class="btn primary"
            type="button"
            :disabled="copyState.loading || inputHanziCount === 0 || atArticleLimit"
            @click="onImport"
          >
            {{ copyState.loading ? '正在生成编码…' : '导入并开始抄写' }}
          </button>
        </div>
      </section>

      <section class="list-box">
        <h3>已保存文章（{{ copyArticles.length }} / {{ MAX_COPY_ARTICLES }}，自动保存进度、半码、纠音与统计）</h3>
        <div class="article-list">
          <div
            v-for="item in copyArticles"
            :key="item.id"
            class="article-row"
            :class="{ active: item.id === activeCopyArticleId }"
          >
            <div class="article-info" @click="onSelect(item.id)">
              <div class="article-title">{{ item.title }}</div>
              <div class="article-meta">
                {{ articleProgressText(copyProgressFor(item)?.cursor ?? 0, item.rawText) }}
                <span v-if="copyProgressFor(item)?.halfCode.length">· 含待上屏按键</span>
              </div>
            </div>
            <button class="btn small" type="button" @click="onSelect(item.id)">
              {{ item.id === activeCopyArticleId ? '当前' : '切换' }}
            </button>
            <template v-if="pendingDeleteId === item.id">
              <button class="btn small danger" type="button" @click="onDelete(item.id)">确认删除</button>
              <button class="btn small" type="button" @click="pendingDeleteId = null">取消</button>
            </template>
            <button v-else class="btn small danger" type="button" @click="pendingDeleteId = item.id">删除</button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 35;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(16, 20, 26, 0.48);
  backdrop-filter: blur(2px);
}

.card {
  width: min(720px, 100%);
  max-height: 90vh;
  overflow: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 18px 48px rgba(16, 24, 40, 0.28);
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

h2 {
  margin: 0;
  font-size: 17px;
}

h3 {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--text-dim);
}

.close {
  background: none;
  border: none;
  font-size: 16px;
  color: var(--text-dim);
  cursor: pointer;
}

.import-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.title-input {
  flex: 1;
  min-width: 200px;
  padding: 6px 10px;
  font-size: 13px;
  color: var(--text);
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
}

.file-btn {
  padding: 6px 12px;
  font-size: 13px;
  color: var(--accent);
  background: var(--panel-soft);
  border: 1px solid var(--accent);
  border-radius: 6px;
  cursor: pointer;
}

.file-name {
  font-size: 12px;
  color: var(--text-dim);
}

textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 10px;
  font-family: var(--han);
  font-size: 14px;
  line-height: 1.6;
  color: var(--text);
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  resize: vertical;
}

.import-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.count-hint {
  font-size: 12px;
  color: var(--text-dim);
}

.err {
  font-size: 12px;
  color: var(--danger);
}

.article-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.article-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--panel-soft);
  border: 1px solid var(--border);
  border-radius: 6px;
}

.article-row.active {
  border-color: var(--accent);
}

.article-info {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}

.article-title {
  font-size: 13.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.article-meta {
  font-size: 12px;
  color: var(--text-dim);
}

.btn {
  padding: 5px 12px;
  font-size: 13px;
  color: var(--text);
  background: var(--panel-soft);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  cursor: pointer;
}

.btn.primary {
  color: var(--accent);
  border-color: var(--accent);
}

.btn.primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.small {
  padding: 3px 9px;
  font-size: 12px;
}

.btn.danger:hover {
  color: var(--danger);
  border-color: var(--danger);
}
</style>
