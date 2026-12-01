import { json } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';

export async function POST({ locals, request }) {
  if (locals.surface !== 'issuer') return json({ error: 'Open the issuer workspace.' }, { status: 403 });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return json({ error: 'Send application/json.' }, { status: 415 });
  const data = await request.text();
  if (data.length > 12000) return json({ error: 'Order tape is too large.' }, { status: 413 });
  let body;
  try { body = JSON.parse(data); } catch { return json({ error: 'Invalid JSON.' }, { status: 400 }); }
  try { return json(await desktop().budgetPreview(body)); }
  catch (error) {
    const status = error.status || 503;
    return json({ error: status === 503 ? 'The isolated Foundry comparison could not complete. Check the installed contract tools.' : error.message }, { status });
  }
}
