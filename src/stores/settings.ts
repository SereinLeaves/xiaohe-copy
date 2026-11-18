import { reactive, watch } from 'vue'

const STORAGE_KEY = 'shuangpin.settings.v1'
const defaults = {
  copyConfirmWithSpace: false,
  showKeyMap: true,
  nightMode: false,
  soundEnabled: true,
  hintAfterMs: 3000,
  autoPauseMs: 60000,
  fontSize: 'normal' as 'small' | 'normal' | 'large',
}

function load(): typeof defaults {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') }
  } catch {
    return { ...defaults }
  }
}

export const settings = reactive(load())

watch(settings, () => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // 保持当前会话的设置可用。
  }
})
