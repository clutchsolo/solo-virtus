import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist', 'dist-e2e', 'node_modules', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat['recommended-latest'],
  jsxA11y.flatConfigs.strict,
  {
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Low-level repository steps (insert, patch, restore, enqueue…) are for validated domain operations in
    // src/data only; everything else uses the public Repository API or the domain functions (review F5).
    files: ['src/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    ignores: ['src/data/**'],
    rules: {
      'no-restricted-syntax': ['error', { selector: "MemberExpression[property.name='internal']", message: 'repo.internal is restricted to src/data (validated domain operations).' }],
    },
  },
  {
    files: ['scripts/**', 'e2e/**', 'server-tests/**', '*.config.{js,ts}'],
    languageOptions: { globals: { ...globals.node } },
  },
);
