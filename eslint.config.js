import js from '@eslint/js'
import configPrettier from 'eslint-config-prettier'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      'releases/',
      '**/coverage/',
      '**/*.gen.*',
      'apps/api-server/prisma/data/',
      'pnpm-lock.yaml',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  configPrettier,
  {
    files: ['**/*.vue'],
    languageOptions: {
      globals: { ...globals.browser, __BUILD_TIMESTAMP__: 'readonly' },
      parserOptions: {
        parser: tseslint.parser,
        sourceType: 'module',
        extraFileExtensions: ['.vue'],
      },
    },
  },
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
    },
  },
  {
    files: ['apps/diagram-web/src/**/*.test.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    // 工程脚本与运维脚本为 CLI 工具，允许使用 console
    files: [
      'scripts/**/*.mjs',
      'eslint.config.js',
      'apps/api-server/scripts/**/*.mts',
      'deploy/**/*.mjs',
    ],
    rules: {
      'no-console': 'off',
    },
  },
)
