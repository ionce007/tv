import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

// ★ 迁移期豁免名单（= 删除清单）：文件被拆空/重写完成时从名单移除；迁移结束后整块删除
const LEGACY_CHART_FILES = [
  'src/components/KLineChart.tsx',
  'src/components/VolumeProfile.tsx',
  'src/components/SMCOverlay.tsx',
  'src/components/SmcPrimitive.ts', // ★ 新增：来源待确认（见第三节），Step 5 与 SMC 一并收编
  'src/components/GEXVolatility.tsx',
  'src/components/ParamDialog.tsx',
  'src/paramRegistry.ts',
]

// ★ Step 1 原样搬迁的 7 个 Primitive：逐文件点名（不用目录通配，防止
//   Step 3/5 新增的 runner hook 被连带放宽）。重写哪个文件就把哪个移出本清单。
const MOVED_PRIMITIVES = [
  'src/chart/legend/IndicatorTitlePrimitive.ts',
  'src/chart/ui/dashboardPrimitive.ts',
  'src/chart/overlays/smc/SmcDrawPrimitive.ts',
  'src/chart/overlays/wyckoff/WyckoffChartPrimitive.ts',
  'src/chart/overlays/profitunity/ProfitunityChartPrimitive.ts',
  'src/chart/overlays/fibstop/FibStopChartPrimitive.ts',
  'src/chart/overlays/liquidity/LiquidityChartPrimitive.ts',
]

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  // chart/ 新架构：全严格 + 行数预算
  {
    files: ['src/chart/**/*.{ts,tsx}'],
    rules: {
      'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['warn', { max: 150, skipBlankLines: true, skipComments: true }],
    },
  },
  // legacy 豁免（rules-of-hooks 与 no-unused-vars/no-useless-assignment 保持生效）
  {
    files: LEGACY_CHART_FILES,
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
  // 搬迁 Primitive 豁免：只放宽风格类规则；
  // no-useless-assignment 故意保持开启——这次抓到 rx/ry 死赋值的正是它
  {
    files: MOVED_PRIMITIVES,
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      'max-lines-per-function': 'off',
    },
  },
])
