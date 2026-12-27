import { lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { contains, localPath, samePath } from '../workspace/paths';

/** No external directory is trusted via a symlink, including the profile or package root itself. */
function directFile(file: string) {
  if (!isAbsolute(file) || !localPath(file) || normalize(file) !== file || !lstatSync(file).isFile()) return false;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (!lstatSync(dir).isDirectory()) return false;
    if (dirname(dir) === dir) return true;
  }
}

export function userAdvisor(storage: string, file: string) {
  return /^WATCHDOG\.ya?ml$/.test(basename(file)) && samePath(dirname(file), join(storage, 'profile', '.omp', 'agent')) && directFile(file);
}

/** Only the host's editor RPC may select these files. Never use this for arbitrary WebUI paths. */
export function hostDocument(storage: string, skills: string, file: string) {
  if (!isAbsolute(file)) return;
  const dir = dirname(file);
  if (samePath(dirname(dir), skills) && /^[a-z0-9-]{2,64}$/.test(basename(dir)) && basename(file) === 'SKILL.md' && directFile(file)) return 'skill';
  if (userAdvisor(storage, file)) return 'profile';
  if ((contains(join(storage, 'profile', '.pomp'), file) ||
      samePath(dir, join(storage, 'data', 'exports')) && /^advisor-[a-z0-9]+(?:-[a-z0-9]+)*-\d{8}-\d{6}\.md$/.test(basename(file))) && directFile(file)) return 'profile';
}
