import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['node_modules/**', 'dist/**', '.turbo/**'],
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // Plunk Lite: a ZodError of a stored step configuration can be megabytes long (see utils/stepConfig.ts)
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name=/^(parse|parseAsync)$/] > MemberExpression.callee Identifier[name='WorkflowStepConfigSchemas']",
          message: 'Use parseStepConfig: a ZodError of a stored step configuration can be megabytes long',
        },
      ],
    },
  },
);
