import { json, error } from '@sveltejs/kit';
import { deskClient } from '#lib/server/workspace.js';
export async function GET({ locals }) {
  if (locals.surface !== 'issuer') error(403);
  const { commands } = await deskClient().read();
  return json(commands);
}
export async function POST({ request, locals }) {
  if (locals.surface !== 'issuer') error(403);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const { id } = await request.json();
  if (typeof id !== 'string') error(400);
  try {
    return json(await deskClient().resumeCommand(id));
  } catch (e) {
    return json({ error: e.message }, { status: 409 });
  }
}
