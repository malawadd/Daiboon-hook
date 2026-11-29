import { json } from '@sveltejs/kit';
import { deskClient } from '#lib/server/workspace.js';

export async function POST({ locals, request }) {
  if (locals.surface !== 'issuer') return json({ error: 'Unknown endpoint.' }, { status: 404 });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return json({ error: 'Send application/json.' }, { status: 415 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Send valid commissioning terms.' }, { status: 400 });
  }

  const { id, revision, token, terms } = body ?? {};
  if (
    typeof id !== 'string' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof token !== 'string' ||
    !terms ||
    typeof terms !== 'object' ||
    Array.isArray(terms)
  ) {
    return json(
      { error: 'Supply the saved draft, its current revision, and the normalized terms.' },
      { status: 400 },
    );
  }

  let accepted;
  try {
    const client = deskClient();
    accepted = await client.submitDraft({ id, revision, token, terms });
    const result = await client.waitForCommand(accepted.id, { timeoutMs: 20_000 });
    if (result?.state === 'succeeded') return json(result.result);
    if (result?.state === 'failed') {
      const fresh = (await client.read()).drafts.find((draft) => draft.id === id);
      return json(
        {
          error: result.detail || 'The commission could not be created.',
          commandId: accepted.id,
          draftRevision: fresh?.commandId === accepted.id && fresh.status === 'draft' ? fresh.revision : null,
        },
        { status: result.httpStatus || 409 },
      );
    }
    return json(
      { error: 'The commission is pending in the command queue.', commandId: accepted.id, pending: true },
      { status: 503 },
    );
  } catch (cause) {
    if (accepted)
      return json(
        { error: 'The commission is pending in the command queue.', commandId: accepted.id, pending: true },
        { status: 503 },
      );
    return json(
      { error: cause.data?.message || cause.message || 'The draft could not be submitted.' },
      { status: 409 },
    );
  }
}
