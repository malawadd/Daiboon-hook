// Each pack concatenates complete originals. The index records each digest,
// byte offset and length so that the original can be verified independently.
export const packMemberLimit=96;
// Most dossier and citation packets fit in a single member as well.
export const packMemberBytes=768*1024;
export const packBytes=2*1024*1024;
