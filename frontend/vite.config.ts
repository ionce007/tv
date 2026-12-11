import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // code splitting（静态分组）：vendor 拆侧 chunk缓存稳定 + 消除单 chunk 500 kB 警告
        // 键名背书：构建警告文本 + rolldown 类型面（上方定义/类型窗口 verbatim）+ tsc -b 校验
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /node_modules[\\/](react-dom|react|scheduler)[\\/]/ },
            { name: 'vendor-charts', test: /node_modules[\\/]lightweight-charts[\\/]/ },
          ],
        },
      },
    },
  },
})
