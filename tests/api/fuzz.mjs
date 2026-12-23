import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERNAL } from './checks.mjs';
import { publicApi } from './public-api.mjs';

/** The kinds of failure that are worse than an answer that doesn't fit the description. */
const KINDS = { ServerError: 'crash', CustomFailure: 'leak' };

/** Schemathesis makes up requests from public-api.yaml and compares the answers with it. */
export async function fuzzPublicApi({ base, directory, report, seconds, seed, only }) {
  const names = only?.map(operation => operation.replace(/\[(\w+)\]/g, '{$1}')).filter(name => publicApi.paths[name.split(' ')[1]]?.[name.split(' ')[0].toLowerCase()]);
  if (names?.length === 0) return 0;
  writeFileSync(`${directory}/public-api.json`, JSON.stringify(publicApi));
  // Its output shows the requests and the answers, so it stays on this machine. The JSON report doesn't.
  const output = openSync(`${directory}/schemathesis.txt`, 'w');
  const schemathesis = spawn('schemathesis', [
    '--no-color', '--config-file', fileURLToPath(new URL('./schemathesis.toml', import.meta.url)), 'run', 'public-api.json', '--url', base, '--max-time', seconds, '--seed', seed,
    '--report', 'json', '--report-json-path', 'schemathesis.json', ...(names ?? []).flatMap(name => ['--include-name', name]),
  ], { cwd: directory, stdio: ['ignore', output, output], env: { ...process.env, INTERNAL: INTERNAL.source, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: fileURLToPath(new URL('.', import.meta.url)), SCHEMATHESIS_HOOKS: 'hooks' } });
  await once(schemathesis, 'exit').catch(error => { throw new Error(error.code === 'ENOENT' ? 'Schemathesis is not installed. See docs/security-testing.md.' : error.message); });
  const { complete, errors, failures, operations, test_cases: requests, warnings } = JSON.parse(readFileSync(`${directory}/schemathesis.json`, 'utf8'));
  for (const { type, title, operations: names } of failures) for (const name of names) report(KINDS[type] ?? 'mismatch', name.replace(/\{(\w+)\}/g, '[$1]'), `${title}. See ${directory}/schemathesis.txt`);
  if (!complete || errors.length || !operations.tested || operations.tested < operations.selected) throw new Error(`Schemathesis could not test everything${errors.map(({ title, count }) => `: ${title} (${count}×)`).join('')}. See ${directory}/schemathesis.txt`);
  if (warnings.rate_limited.length) throw new Error(`Most answers were "too many requests", so these routes were not really tested: ${warnings.rate_limited.join(', ')}.`);
  return requests.generated;
}
