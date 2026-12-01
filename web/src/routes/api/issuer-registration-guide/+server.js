import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';

export async function GET({ locals }) {
  if (locals.surface !== 'issuer') error(403, 'Open the issuer workspace.');
  const guide = await readFile(join(desktop().root, 'docs', 'issuer-market-registration.md'), 'utf8');
  return new Response(guide, { headers: {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': 'attachment; filename="issuer-market-registration.md"',
  } });
}
