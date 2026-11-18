import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue()],
  build: mode === 'offline' ? {
    outDir: 'dist-offline',
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 100_000_000,
    rolldownOptions: {
      onwarn(warning, warn) {
        // 单文件构建会移除预加载辅助代码的 import.meta，内联脚本另有静态校验。
        if (warning.code !== 'EMPTY_IMPORT_META') warn(warning)
      },
      output: {
        format: 'iife',
        codeSplitting: false,
        entryFileNames: 'app.js',
        assetFileNames: 'app.[ext]',
      },
    },
  } : {},
}))
