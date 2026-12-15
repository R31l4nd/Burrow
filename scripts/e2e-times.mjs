// Where e2e's time goes (audit 2026-12-15 A9): from Playwright's JSON report
// (e2e/test-results/results.json), the spec files that took longest, summed
// over their tests and projects, and each project's total. The gate prints it
// and keeps it in .gate/e2e-times.txt, so a speed-up starts from numbers.
import { existsSync, readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'e2e/test-results/results.json';
if (!existsSync(file)) {
  console.log(`no ${file}: no times`);
  process.exit(0);
}
const report = JSON.parse(readFileSync(file, 'utf8'));
const bySpec = new Map();
const byProject = new Map();
const walk = (suite, specFile) => {
  const f = suite.file ?? specFile;
  for (const s of suite.suites ?? []) walk(s, f);
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const ms = (test.results ?? []).reduce((n, r) => n + (r.duration ?? 0), 0);
      bySpec.set(f, (bySpec.get(f) ?? 0) + ms);
      byProject.set(test.projectName, (byProject.get(test.projectName) ?? 0) + ms);
    }
  }
};
for (const s of report.suites ?? []) walk(s, s.file);
const m = (ms) => `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
console.log(`wall clock ${m(report.stats?.duration ?? 0)}; slowest spec files (all their tests and projects):`);
for (const [f, ms] of [...bySpec].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${m(ms).padStart(7)}  ${f}`);
console.log('per project:');
for (const [p, ms] of [...byProject].sort((a, b) => b[1] - a[1])) console.log(`  ${m(ms).padStart(7)}  ${p}`);
