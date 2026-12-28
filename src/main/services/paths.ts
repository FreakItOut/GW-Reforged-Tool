import { join } from 'node:path';
import type { PathsInfo } from '@shared/contracts';

/** All persisted locations derived from the injected userData directory. */
export function getPaths(userDataPath: string): PathsInfo {
  return {
    userData: userDataPath,
    config: join(userDataPath, 'config.json'),
    logs: join(userDataPath, 'logs'),
    backups: join(userDataPath, 'backups'),
    mods: join(userDataPath, 'mods'),
    tools: join(userDataPath, 'tools'),
    tradeHistory: join(userDataPath, 'trade-history.jsonl'),
  };
}
