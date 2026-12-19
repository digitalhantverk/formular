// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      '**/.wrangler/',
      'node_modules/',
      'coverage/',
      'reports/',
      'test-results/',
      'playwright-report/',
      '.stryker-tmp/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // Beroenderegeln (docs/arkitektur.md): domänen beror inte på något annat lager, och
  // användningsfallet bara på domänen. Adaptrarna får bero på allt innanför sig. Reglerna är
  // tillåtelselistor: allt som inte uttryckligen är tillåtet stoppas, även paket, dynamiska
  // importer och omvärlden (fetch, console, crypto).
  ...[
    {
      files: ['src/domain/**/*.ts'],
      allowed: '\\./',
      message: 'Domänen får bara importera från domänen (./).',
    },
    {
      files: ['src/application/**/*.ts'],
      allowed: '(?:\\./|\\.\\./domain/)',
      message: 'Användningsfallet får bara importera från domänen och sina portar.',
    },
  ].map(({ files, allowed, message }) => ({
    files,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            // Allt som inte börjar med en tillåten väg …
            { regex: `^(?!${allowed})`, message },
            // … och vägar som tar sig ut igen med .. efter början (./../adapters).
            { regex: '^\\.\\.?/(?:.*/)?\\.\\.(?:/|$)', message },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: 'Inga dynamiska importer i de inre lagren.' },
        {
          selector: 'TSImportType',
          message: 'Inga typer via import() i de inre lagren; använd en vanlig import.',
        },
      ],
      // Tiden och slumpen kommer också genom portarna (Clock), så att testerna styr dem.
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Använd Clock (application/ports.ts).' },
        { object: 'Math', property: 'random', message: 'Slump hör hemma i adaptrarna.' },
      ],
      'no-restricted-globals': [
        'error',
        // globalThis och self skulle annars nå allt det andra (globalThis.fetch).
        ...[
          'fetch',
          'console',
          'crypto',
          'caches',
          'navigator',
          'globalThis',
          'self',
          'setTimeout',
          'setInterval',
        ].map((name) => ({
          name,
          message: 'Omvärlden nås bara genom portarna (application/ports.ts).',
        })),
      ],
    },
  })),
];
