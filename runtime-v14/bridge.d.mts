export type V14Role = 'issuer' | 'supplier' | 'trader' | 'base' | 'safe';

export interface V14Options {
  dataDir?: string;
  cacheDir?: string;
  port?: number;
  python?: string;
  anvil?: string;
  startupTimeout?: number;
  journal?: { url: string; journalKey: string; namespace?: string };
  legacyJournal?: boolean;
}

export interface V14Runtime {
  readonly urls: Readonly<Record<'issuer' | 'supplier' | 'trader', string>>;
  readonly rpcUrl: string;
  readonly exited: Promise<void>;
  close(): Promise<void>;
  request(role: V14Role, path: string, options?: RequestInit): Promise<Response>;
}

export function startV14Runtime(options?: V14Options): Promise<V14Runtime>;
export function getV14Runtime(options?: V14Options): Promise<V14Runtime>;
