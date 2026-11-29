import { error, json } from '@sveltejs/kit';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { desktop } from '#lib/server/host.js';
export async function GET({ locals, url }) {
  if (locals.surface !== 'issuer') error(403);
  const { convex } = desktop();
  const stream = url.searchParams.get('stream');
  const result = await new ConvexHttpClient(convex.url, { logger: false }).query(
    makeFunctionReference('chainJournal:status'),
    { key: convex.deskKey, ...(stream ? { stream } : {}) },
  );
  return json(result);
}
