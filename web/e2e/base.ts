// The `test` every spec uses. It is Playwright's own, and with COVERAGE set it also writes down
// which of the app's code ran, for `npm run test:coverage` (see coverage.mjs).
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test as plain } from '@playwright/test';

export { expect };
export type { CDPSession, Page, Route } from '@playwright/test';

const folder = process.env.COVERAGE;

export const test = plain.extend<{ coverage: void }>({
  coverage: [
    async ({ page }, use) => {
      if (!folder) return use();
      await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
      await use();
      if (page.isClosed()) return;
      const scripts = await page.coverage.stopJSCoverage();
      const kept = scripts
        .filter((s) => s.url.includes('/assets/'))
        .map((s) => ({ file: new URL(s.url).pathname.split('/').pop(), functions: s.functions }));
      mkdirSync(folder, { recursive: true });
      writeFileSync(`${folder}/${randomUUID()}.json`, JSON.stringify(kept));
    },
    { auto: true },
  ],
});
