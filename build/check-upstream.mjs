// Compare a release against an explicit, read-only POMP checkout; never copy over a host adaptation.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const resources = new Map([
  ['src/Pomp.VisualStudio/Resources/PompIcon.png', 'extension/media/PompIcon.png'],
  ['src/Pomp.VisualStudio/Resources/PompCommand.png', 'extension/media/PompCommand.png'],
  ['src/Pomp.WebUI/public/favicon.png', 'src/Pomp.WebUI/public/assets/favicon.png'],
]);
const shared = /^(src\/Pomp\.(Contracts|Core|Tools|WebUI|OmpExtension)\/|tests\/|LICENSE\.txt$)/;
// VS editor hooks, WebView2 IME recovery and native menu tests have no VS Code runtime.
const vsOnly = /^(tests\/((BookmarkOwnership|ChatImeRouting|InlineEditor)\/|caption-scroll\.ps1$|inline-editor\.ps1$)|src\/Pomp\.WebUI\/src\/focusMemory\.ts$)/;

function blobId(file) {
  let bytes = readFileSync(file);
  if (!file.endsWith('.png') && !bytes.includes(0) && bytes.includes('\r\n')) {
    bytes = Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
  }
  // Match Git's blob identity.
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function compareFiles(directory, blobs, reviewed) {
  const errors = [], adaptations = {};
  let identical = 0;
  for (const [source, oid] of blobs) {
    if (!resources.has(source) && (!shared.test(source) || vsOnly.test(source))) continue;
    const path = resources.get(source) ?? source;
    const file = join(directory, path);
    if (!existsSync(file)) { errors.push(`missing: ${path}`); continue; }
    const local = blobId(file);
    if (local === oid) { identical++; continue; }
    // A new version may not waive icons.
    if (!resources.has(source)) {
      adaptations[path] = `${oid}:${local}`;
    }
    if (!adaptations[path] || reviewed[path] !== adaptations[path]) errors.push(`changed: ${path}`);
  }
  // Inspect the source tree, not just Git's index: an ignored skill or team would also be packaged.
  const upstreamPaths = new Set([...blobs.keys()].map(path => resources.get(path) ?? path));
  function scan(folder, projectRoot = false) {
    for (const entry of readdirSync(join(directory, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (projectRoot && /^(bin|obj|node_modules|dist|vendor)$/.test(entry.name)) continue;
      if (entry.isSymbolicLink()) throw new Error(`Linked source: ${path}`);
      if (entry.isDirectory()) { scan(path); continue; }
      if (upstreamPaths.has(path)) continue;
      adaptations[path] = `-:${blobId(join(directory, path))}`;
      if (reviewed[path] !== adaptations[path]) errors.push(`added: ${path}`);
    }
  }
  for (const project of ['Contracts', 'Core', 'Tools', 'OmpExtension', 'WebUI']) {
    const folder = `src/Pomp.${project}`;
    if (existsSync(join(directory, folder))) scan(folder, true);
  }
  for (const path of Object.keys(reviewed)) if (!adaptations[path]) errors.push(`obsolete: ${path}`);
  return { identical, adaptations, errors };
}

const json = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
function menuSnapshot(extension) {
  const { commands, submenus, menus, viewsContainers } = extension.contributes;
  const icons = [extension.icon];
  // VS Code draws an Activity Bar icon as a one-color mask: the glow of the original bitmap becomes a blur, so it has the same sign as lines.
  if ([...viewsContainers.activitybar, ...viewsContainers.secondarySidebar].some(item => item.icon !== 'media/pomp-activity.svg')) throw new Error('Use the POMP Activity Bar icon.');
  const surfaces = ['editor/context', 'explorer/context', 'pomp.editor', 'pomp.explorer'];
  const labels = [json('extension/package.nls.json'), json('extension/package.nls.ko.json')];
  const entries = surfaces.flatMap(surface => menus[surface].map(({ command, submenu, group, when }) => {
    const action = command ? commands.find(item => item.command === command) : submenus.find(item => item.id === submenu);
    const text = command ? action.title : action.label;
    const names = labels.map(table => text.startsWith('%') ? table[text.slice(1, -1)] : text);
    if (names.some(name => !name)) throw new Error(`Untranslated menu: ${text}`);
    if (submenu) icons.push(action.icon);
    return [surface, group, command ?? submenu, when, action.enablement, action.icon, ...names];
  }));
  if (icons[0] !== 'media/PompIcon.png' || icons.slice(1).some(path => path !== 'media/PompCommand.png')) {
    throw new Error('Use the original POMP extension and command icons.');
  }
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

function main(checkout, mode) {
  if (!checkout || (mode && mode !== '--candidate')) throw new Error('Usage: node build/check-upstream.mjs <pomp-checkout> [--candidate]');
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const commit = git('rev-parse', 'HEAD').trim();
  const pin = json('build/upstream.json');
  const status = git('status', '--porcelain', '--untracked-files=all');
  if (status) throw new Error(`Uncommitted upstream changes; check a clean release:\n${status}`);
  if (commit !== pin.commit) {
    console.error(`Upstream: ${pin.commit} -> ${commit}\n${git('diff', '--name-status', pin.commit, commit)}`);
    if (!mode) process.exitCode = 1;
  }
  const version = git('show', `${commit}:Directory.Build.props`).match(/<Version>([^<]+)<\/Version>/)?.[1];
  if (!version || git('rev-parse', `refs/tags/v${version}^{commit}`).trim() !== commit) throw new Error(`Expected release tag v${version} at HEAD`);
  const extension = json('extension/package.json');
  const menu = menuSnapshot(extension);
  const blobs = new Map(git('ls-tree', '--full-tree', '-rz', commit).split('\0').filter(Boolean).map(row => {
    const [meta, file] = row.split('\t', 2);
    return [file, meta.split(' ')[2]];
  }));
  const { identical, adaptations, errors } = compareFiles(root, blobs, pin.adaptations);
  const versions = [extension.version, json('src/Pomp.WebUI/package.json').version,
    readFileSync(join(root, 'Directory.Build.props'), 'utf8').match(/<Version>([^<]+)<\/Version>/)?.[1]];
  for (const dir of ['extension', 'src/Pomp.WebUI']) {
    const lock = json(`${dir}/package-lock.json`);
    versions.push(lock.version, lock.packages[''].version);
  }
  if (versions.some(v => v !== version)) throw new Error(`Expected POMP ${version} across product and lock files; got ${versions.join(', ')}`);
  if (mode) {
    // Produce a review proposal only. Never rewrite the pinned release or accept missing files.
    const blocked = errors.filter(error => error.startsWith('missing:') || (error.startsWith('changed:') && !adaptations[error.slice(9)]));
    if (blocked.length) throw new Error(blocked.join('\n'));
    console.log(JSON.stringify({ version, commit, menu, adaptations }, null, 2));
    return;
  }
  if (version !== pin.version) errors.push(`expected ${pin.version}, got ${version}`);
  if (menu !== pin.menu) errors.push('Editor/Explorer menus or translations changed; compare PompCommands and CodeReferenceMenu.');
  console.log(`POMP ${version} @ ${commit}: ${identical} identical, ${Object.keys(adaptations).length} adapted`);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(...process.argv.slice(2));
