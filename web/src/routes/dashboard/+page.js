// Load only the interface selected by the server. Universal load also runs for
// direct HTML requests, so both interfaces keep their server-rendered content.
export async function load({ data }) {
  if (data.variant === 'atlas') {
    const { default: AtlasWorkspace } = await import('../../lib/dashboard/AtlasWorkspace.svelte');
    return { ...data, AtlasWorkspace };
  }
  const { default: ActivityDashboard } = await import('../../lib/dashboard/Dashboard.svelte');
  return { ...data, ActivityDashboard };
}
