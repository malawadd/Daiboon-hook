import { error, json } from '@sveltejs/kit';
import { deskClient } from '#lib/server/workspace.js';
function check(event) {
  if (event.locals.surface !== 'issuer') error(404, 'Unknown endpoint');
}
function draft(row) {
  return {
    id: row.id,
    mode: row.mode,
    step: row.step,
    values: row.fields,
    updatedAt: row.updatedAt,
    revision: row.revision,
    status: row.status,
    commandId: row.commandId,
    marketId: row.marketId,
  };
}
export async function GET(event) {
  check(event);
  const data = await deskClient().read();
  return json({ drafts: data.drafts.map(draft) });
}
export async function POST(event) {
  check(event);
  const { id, mode, step, values, revision, token } = await event.request.json();
  if (
    typeof id !== 'string' ||
    !['guided', 'self-serve'].includes(mode) ||
    !values ||
    typeof values !== 'object' ||
    !Number.isSafeInteger(step)
  )
    error(400, 'Invalid draft.');
  try {
    const row = await deskClient().saveDraft({
      ...(revision ? { id } : {}),
      mode,
      step,
      fields: values,
      revision: revision ?? 0,
      title: values.title || 'Untitled market',
      token: revision ? token || crypto.randomUUID() : id,
    });
    return json(draft(row));
  } catch (cause) {
    return json({ error: cause.message }, { status: 409 });
  }
}
export async function DELETE(event) {
  check(event);
  await deskClient().deleteDraft({ id: event.url.searchParams.get('id') });
  return json({ removed: true });
}
