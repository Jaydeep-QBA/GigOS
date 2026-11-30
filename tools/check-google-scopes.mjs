#!/usr/bin/env node
// US-00.11: fail the build if any source requests a restricted Google OAuth scope in Phase 1.
// Allow-list: drive.file (Picker), calendar.app.created, calendar.freebusy, plus openid/email/profile.
// Phase 2 Gmail/Drive access must go through Google Workspace MCP and a passed CASA assessment — never these scopes.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SKIP = new Set(['node_modules', '.git', 'dist', '.next', '.expo', 'docs', '.turbo', 'coverage', 'cdk.out']);
const EXT = /\.(ts|tsx|js|jsx|mjs|cjs|json|ya?ml|env|example|md)$/;
// tools/ and tests may mention scopes in order to ban them.
const SELF = /(^|[\\/])(tools[\\/]check-google-scopes|test[\\/].*scope.*)\./;

const RESTRICTED = [
  /gmail\.readonly/i,
  /gmail\.modify/i,
  /gmail\.compose/i,
  /gmail\.send/i,
  /gmail\.metadata/i,
  /mail\.google\.com/i,
  /auth\/drive(?![.\w])/i, // full drive
  /drive\.readonly/i,
  /drive\.metadata(\.readonly)?/i,
  /auth\/calendar(?![.\w])/i, // full calendar (we only use calendar.app.created and calendar.freebusy)
  /calendar\.readonly/i,
  /calendar\.events(?![.\w])/i,
];

const hits = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (EXT.test(name) && !SELF.test(relative(root, p))) {
      const text = readFileSync(p, 'utf8');
      text.split('\n').forEach((line, i) => {
        for (const re of RESTRICTED) if (re.test(line)) hits.push(`${relative(root, p)}:${i + 1}  ${line.trim().slice(0, 140)}`);
      });
    }
  }
}
walk(root);

if (hits.length) {
  console.error('✖ Restricted Google OAuth scope found (Phase 1 forbids these — they trigger a CASA audit and a 100-user cap):\n');
  console.error(hits.join('\n'));
  process.exit(1);
}
console.log('✔ No restricted Google OAuth scopes found.');
