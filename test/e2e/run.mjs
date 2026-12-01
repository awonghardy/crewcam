/* Runs every phase in sequence. `npm test` inside test/e2e. */
import { spawnSync } from 'node:child_process';
const runs = [['phase1.mjs'], ['phase2.mjs'], ['phase2.mjs', 'strict'], ['phase3.mjs'], ['phase4.mjs'], ['phase5.mjs']];
let failed = 0;
for (const args of runs) {
  console.log(`\n▶ ${args.join(' ')}`);
  const r = spawnSync(process.execPath, args, { cwd: new URL('.', import.meta.url).pathname, stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} run(s) failed` : '\nAll phases passed');
process.exit(failed ? 1 : 0);
