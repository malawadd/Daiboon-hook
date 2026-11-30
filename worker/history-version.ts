// A new projection version can be rebuilt from the immutable journal beside the previous one.
export function historyWorkspace(workspace: string) {
  return process.env.DAIBOON_HISTORY_GENERATION === 'legacy-study'
    ? workspace
    : workspace + ':visual-history-v2';
}
