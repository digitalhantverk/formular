import { defineConfig } from 'vitest/config';

// tests/unit: varje kontroll som ren kod, angreppen (attacks) och slumptester (fuzz).
// tests/worker: exempel-Workern körd i Cloudflares lokala körmiljö (workerd).
// tests/e2e (Playwright) körs för sig med `npm run test:e2e`.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/worker/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      reporter: ['text', 'html'],
      // Varje rad och funktion i paketet ska köras av något test. Sänk inte gränserna för att
      // få grönt; skriv testet i stället.
      thresholds: { lines: 100, functions: 100, statements: 98, branches: 95 },
    },
  },
});
