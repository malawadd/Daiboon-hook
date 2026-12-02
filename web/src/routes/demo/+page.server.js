import { error } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
export function load({locals}) {
  if(locals.surface!=='issuer'||!desktop().demo) error(404,'Open the demo from the local issuer desk.');
}
