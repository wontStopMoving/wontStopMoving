import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { TERMS_VERSION } from '../../src/lib/terms.ts';
import { LINK_TOKEN } from './fixtures.mjs';

/** public-api.yaml, with the two values that come from the code filled in. */
export const publicApi = parse(readFileSync(new URL('./public-api.yaml', import.meta.url), 'utf8').replaceAll('FIXTURE_TOKEN', LINK_TOKEN).replaceAll('TERMS_VERSION', `'${TERMS_VERSION}'`));
