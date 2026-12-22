import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { ROUTES } from './routes.mjs';

const operations = paths => Object.entries(paths).flatMap(([path, methods]) => Object.keys(methods).map(method => `${method} ${path}`)).sort();

test('every route in the code is in the list of who may call it', () => {
  const inCode = readdirSync('src/app', { recursive: true }).filter(file => /(^|\/)route\.[jt]sx?$/.test(file)).map(file => {
    const methods = readFileSync(`src/app/${file}`, 'utf8').matchAll(/^export (?:async function|function|const) (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/gm);
    return [`/${file.replace(/\/?route\.[jt]sx?$/, '')}`, Object.fromEntries([...methods].map(match => [match[1], true]))];
  });
  assert.deepEqual(operations(Object.fromEntries(inCode)), operations(ROUTES));
});

test('every public route is described for the fuzz tests', () => {
  const { paths } = parse(readFileSync('tests/api/public-api.yaml', 'utf8'));
  const described = Object.entries(paths).map(([path, item]) => [path.replaceAll('{', '[').replaceAll('}', ']'), Object.fromEntries(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter(method => item[method.toLowerCase()]).map(method => [method, true]))]);
  const open = Object.entries(ROUTES).map(([path, methods]) => [path, Object.fromEntries(Object.entries(methods).filter(([, who]) => who === 'public'))]);
  assert.deepEqual(operations(Object.fromEntries(described)), operations(Object.fromEntries(open)));
});
