import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';

export async function GET({ locals }) {
  if (!['issuer', 'supplier'].includes(locals.surface)) error(403, 'Open the issuer or supplier workspace.');
  return new Response(await readFile(join(desktop().root, 'docs', 'banded-service-pilot.md')), { headers: {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': 'attachment; filename="banded-service-pilot.md"',
  } });
}
