import { error } from '@sveltejs/kit';
import { ConvexClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { desktop } from '#lib/server/host.js';

export function GET({ locals, request }) {
  if (locals.surface !== 'issuer') error(403);
  const { convex } = desktop();
  const client = new ConvexClient(convex.url, {
    webSocketConstructor: WebSocket,
    unsavedChangesWarning: false,
  });
  let stop,
    heartbeat,
    ended = false;
  const encoder = new TextEncoder();
  function close() {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    stop?.();
    void client.close();
    request.signal.removeEventListener('abort', close);
  }
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (s) => {
          if (!ended) {
            try {
              controller.enqueue(encoder.encode(s));
            } catch {
              close();
            }
          }
        };
        send('retry: 2500\n\n');
        stop = client.onUpdate(
          makeFunctionReference('workspace:read'),
          { key: convex.deskKey, workspace: 'desk', actor: 'owner' },
          (snapshot) => {
            const detail = {
              commands: snapshot.commands.map(({ id, state, updatedAt }) => ({ id, state, updatedAt })),
              markets: snapshot.markets.map(({ id, indexedRevision, revision }) => ({
                id,
                indexedRevision,
                revision,
              })),
              drafts: snapshot.drafts.map(({ id, revision }) => ({ id, revision })),
            };
            send('data: ' + JSON.stringify(detail) + '\n\n');
          },
          () => {
            controller.error(Error('Workspace subscription ended.'));
            close();
          },
        );
        heartbeat = setInterval(() => send(': keepalive\n\n'), 15000);
        request.signal.addEventListener('abort', close, { once: true });
      },
      cancel: close,
    }),
    {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-accel-buffering': 'no',
      },
    },
  );
}
