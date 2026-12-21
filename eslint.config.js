// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import globals from 'globals';

// R7: physical direction utilities break RTL. Use logical ones (ms-/me-/ps-/pe-/start-/end-).
const PHYSICAL_CLASS = String.raw`(^|\s|:)-?(ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|text-left|text-right|float-left|float-right|scroll-ml|scroll-mr|scroll-pl|scroll-pr)(-|\s|$)`;
// R7: colours come from tokens only.
const HEX_COLOR = String.raw`#[0-9a-fA-F]{3,8}\b`;

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.turbo/**',
      'apps/server/drizzle/**',
      'doc/**',
      'tools/test-voice/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { react },
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: '19' } },
    rules: {
      // R8: every visible string goes through i18n.
      'react/jsx-no-literals': [
        'error',
        { noStrings: true, ignoreProps: true, noAttributeStrings: false },
      ],
      // S2: no raw HTML injection.
      'react/no-danger': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: `JSXAttribute[name.name='className'] Literal[value=/${PHYSICAL_CLASS}/]`,
          message: 'Use logical CSS utilities (ms-/me-/ps-/pe-/start-/end-), not left/right (R7).',
        },
        {
          selector: `JSXAttribute[name.name='className'] TemplateElement[value.raw=/${PHYSICAL_CLASS}/]`,
          message: 'Use logical CSS utilities (ms-/me-/ps-/pe-/start-/end-), not left/right (R7).',
        },
        {
          selector: `Literal[value=/${HEX_COLOR}/]`,
          message: 'No hex colours in components: use design tokens (R7).',
        },
      ],
    },
  },
  {
    // Tests may use literal strings freely.
    files: ['**/*.test.{ts,tsx}', '**/test/**'],
    rules: { 'react/jsx-no-literals': 'off', 'no-restricted-syntax': 'off' },
  },
);
