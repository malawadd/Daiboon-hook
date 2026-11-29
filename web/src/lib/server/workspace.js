import { json } from '@sveltejs/kit';
import { commandMarketLookup, createWorkspaceClient } from '../../../../worker/client.ts';
import { desktop } from './host.js';
export function deskClient(actor = 'owner') {
  const { workspace, convex, staging } = desktop();
  const client = actor === 'owner' ? workspace : createWorkspaceClient({
    url: convex.url, key: convex.deskKey, actor, allowHttps: staging === true,
  });
  if (!client) throw Error('The Convex workspace is unavailable.');
  return client;
}
export async function runCommissionCommand(path, body, actor = 'owner') {
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return json({ error: 'Invalid JSON input' }, { status: 400 });
  }
  if (actor === 'trader') {
    if (path !== 'trader-order' || !data || Array.isArray(data) || typeof data !== 'object' ||
        Object.keys(data).length !== 2 || !Object.hasOwn(data, 'quote_id') || !Object.hasOwn(data, 'minimum_out'))
      return json({ error: 'Submit a saved quote and a positive minimum output' }, { status: 400 });
    if (typeof data.quote_id !== 'string' || !/^[0-9a-f]{32}$/.test(data.quote_id))
      return json({ error: 'Invalid quote ID' }, { status: 400 });
    data.token = 'trader-quote-' + data.quote_id;
  } else if (path === 'trader-order' && data && data.token === undefined && typeof data.quote_id === 'string') {
    data.token = 'quote-' + data.quote_id;
  }
  if (!data || typeof data !== 'object' || typeof data.token !== 'string' || !data.token)
    return json({ error: 'Supply a stable request token.' }, { status: 400 });
  const { token, ...fields } = data;
  const client = deskClient(actor);
  const cmd =
    path === 'commissions'
      ? { operation: path, token, parameters: fields }
      : path === 'commission-action'
        ? (() => {
            const { id, revision, ...parameters } = fields;
            return { operation: path, token, marketId: id, expectedRevision: revision, parameters };
          })()
        : { operation: path, token, parameters: fields };
  try {
    const lookup = commandMarketLookup(path, fields);
    if (lookup) {
      const response = await desktop().runtime.request('issuer', lookup.path);
      // A missing target still enters the queue so its original refusal can be replayed.
      if (response.ok) {
        const marketId = (await response.json())[lookup.field];
        if (typeof marketId !== 'string' || !/^[0-9a-f]{32}$/.test(marketId)) throw Error('The saved target did not identify its market.');
        cmd.marketId = marketId;
      } else if (response.status !== 404) throw Error('The saved command target could not be loaded.');
    }
    const entry = await client.enqueue(cmd);
    const completed = await client.waitForCommand(entry.id, { timeoutMs: 180000 });
    if (completed?.state === 'succeeded') return json(completed.result);
    if (completed?.state === 'failed')
      return json(
        { error: completed.detail || 'The command was refused.' },
        { status: completed.httpStatus || 409 },
      );
    return json(
      { error: 'Command outcome is pending. Retry with the original command token.', commandId: entry.id },
      { status: 503 },
    );
  } catch (err) {
    return json({ error: err.message || 'Command could not be recorded.' }, { status: 409 });
  }
}
