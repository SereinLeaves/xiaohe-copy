<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import CopyWorkspace from './components/CopyWorkspace.vue'
import KeyMap from './components/KeyMap.vue'
import ZeroInitialTable from './components/ZeroInitialTable.vue'
import { xiaoheScheme } from './core/schemes/xiaohe.ts'
import type { CopyGuideLevel } from './core/copy.ts'
import { settings } from './stores/settings.ts'
import {
  backspaceCopyKey, copyGuideLevel, copyHintState, copyNextCode, copyState, copyTypedCodes,
  currentCopyItem, initCopyMode, pauseCopy, persistCopyState, pressCopyCode,
  setCopyGuideLevel, startOrResumeCopy, toggleCopyPause, toggleCopyReveal,
} from './stores/copyMode.ts'

const workspace = ref<InstanceType<typeof CopyWorkspace> | null>(null)
const revealedCodes = computed(() => {
  if (!copyHintState.value.showCurrentCode) return []
  return currentCopyItem.value?.encoded?.codes.slice(copyTypedCodes.value.length) ?? []
})

function blurControl(event: Event) {
  if (event.target instanceof HTMLElement) event.target.blur()
}

function changeGuide(event: Event) {
  setCopyGuideLevel((event.target as HTMLSelectElement).value as CopyGuideLevel)
  blurControl(event)
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
  if (event.code === 'Space') {
    event.preventDefault()
    if (event.repeat) return
    if (copyState.phase === 'idle' || copyState.phase === 'paused') startOrResumeCopy()
    else pressCopyCode('Space')
    return
  }
  if (event.repeat) return
  switch (event.code) {
    case 'Enter':
    case 'NumpadEnter':
      if (copyState.phase !== 'idle' && copyState.phase !== 'paused') return
      startOrResumeCopy()
      break
    case 'Escape':
      toggleCopyPause()
      break
    case 'Tab':
      if (copyState.phase !== 'running') return
      toggleCopyReveal()
      break
    case 'Backspace':
      backspaceCopyKey()
      break
    case 'F2':
      workspace.value?.openOverrideEditor()
      break
    default:
      if (!/^Key[A-Z]$/.test(event.code)) return
      pressCopyCode(event.code)
  }
  event.preventDefault()
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') pauseCopy('tab-hidden')
}

onMounted(() => {
  void initCopyMode()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', persistCopyState)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  pauseCopy('manual')
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', persistCopyState)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="app" :class="{ night: settings.nightMode }">
    <header class="topbar">
      <h1>小鹤双拼辅助抄写器</h1>
      <label>
        提示
        <select :value="copyGuideLevel" @change="changeGuide">
          <option value="novice">新手</option>
          <option value="proficient">熟练</option>
          <option value="blind">盲打</option>
        </select>
      </label>
      <label>
        字号
        <select v-model="settings.fontSize" @change="blurControl">
          <option value="small">小</option>
          <option value="normal">适中</option>
          <option value="large">大</option>
        </select>
      </label>
      <label><input v-model="settings.showKeyMap" type="checkbox" @change="blurControl" />键位图</label>
      <label><input v-model="settings.copyConfirmWithSpace" type="checkbox" @change="blurControl" />空格上屏</label>
      <label><input v-model="settings.soundEnabled" type="checkbox" @change="blurControl" />击键音效</label>
      <label><input v-model="settings.nightMode" type="checkbox" @change="blurControl" />夜间模式</label>
    </header>

    <main>
      <CopyWorkspace ref="workspace" />
      <template v-if="settings.showKeyMap">
        <KeyMap
          :scheme="xiaoheScheme" :typed="copyTypedCodes" :next-code="copyNextCode"
          :hint="copyHintState.highlightNextKey" :reveal-codes="revealedCodes"
          :error-code="copyState.flashWrong" :right-code="copyState.flashRight"
          @press="pressCopyCode"
        />
        <ZeroInitialTable :scheme="xiaoheScheme" />
      </template>
    </main>
  </div>
</template>

<style scoped>
.app { min-height: 100vh; background: var(--bg); color: var(--text); }
.topbar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px 18px;
  padding: 12px 16px; background: var(--panel); border-bottom: 1px solid var(--border);
}
h1 { font-size: 16px; margin: 0; }
label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
select {
  padding: 4px 6px; border: 1px solid var(--border-strong); border-radius: 5px;
  color: var(--text); background: var(--panel-soft); font: inherit;
}
input[type="checkbox"] { accent-color: var(--accent); }
main { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 12px 0 20px; }
.keymap { max-width: 100%; overflow-x: auto; }
</style>
