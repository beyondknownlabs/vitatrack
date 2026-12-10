import tseslint from 'typescript-eslint'
export default tseslint.config(
  { ignores: ['dist/**', 'src/core/generated/**'] },
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } }
)
