// Mutationstester: Stryker ändrar koden i src/ på tusentals små sätt (byter < mot <=, tar bort
// en kontroll, byter true mot false …) och kör testerna för varje ändring. Ett test som inte
// märker ändringen visar en lucka. Körs varje natt och vid behov (npm run test:mutation).
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: { configFile: 'vitest.config.ts' },
  mutate: ['src/**/*.ts', '!src/adapters/cloudflare/env.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  thresholds: { high: 95, low: 90, break: 90 },
  timeoutMS: 20000,
  concurrency: 4,
};
