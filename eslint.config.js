import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'apps/desktop-tauri/target/**', 'apps/desktop-tauri/gen/**'] },
  ...tseslint.configs.recommended
);
