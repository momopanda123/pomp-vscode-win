import os from 'node:os';
import path from 'node:path';
import { isVsCodeHost } from './vs-state.ts';

/** Missing VS Code profile paths must not fall through to the desktop user's stores. */
export function userHome(): string | undefined {
  return process.env.POMP_USER_HOME || (isVsCodeHost()
    ? process.env.POMP_DATA_DIR || process.env.PI_CODING_AGENT_DIR
    : os.homedir());
}

export function userPompDirectory(): string | undefined {
  const home = userHome();
  return home && path.join(home, '.pomp');
}

export function agentDirectory(home = userHome()): string | undefined {
  return process.env.PI_CODING_AGENT_DIR || (!isVsCodeHost() && process.env.OMP_AGENT_DIR) ||
    (home && path.join(home, '.omp', 'agent'));
}

export function userTeamsDirectory(): string | undefined {
  if (process.env.POMP_USER_TEAMS_DIR) return process.env.POMP_USER_TEAMS_DIR;
  if (process.env.POMP_DATA_DIR) return path.join(process.env.POMP_DATA_DIR, 'teams');
  if (isVsCodeHost()) return undefined;
  const roaming = process.env.APPDATA || (process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Roaming'));
  return roaming && path.join(roaming, 'Pomp', 'teams');
}
