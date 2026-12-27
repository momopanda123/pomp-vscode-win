import * as vscode from 'vscode';
import * as path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import ignore from 'ignore';
import { Minimatch } from 'minimatch';
import { HostClient } from '../rpc/hostClient';
import { samePath } from '../workspace/paths';

interface Language {
  id: string; extensions?: string[]; filenames?: string[]; filenamePatterns?: string[];
}
interface Source { path: string; languageId: string; open: boolean }
const maxFiles = 5000;
const excluded = /(?:^|\/)(?:\.git|\.hg|\.svn|\.pomp|\.agents|\.vs|\.vscode|\.idea|node_modules|bin|obj|\.venv|__pycache__|\.ssh|\.aws|\.gnupg|\.env(?:\.[^/]*)?)(?:\/|$)/i;
const sensitive = /^(?:\.envrc|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|\.?credentials(?:\..+)?|secrets?(?:\..+)?|.*\.(?:pem|key|pfx|p12|jks|keystore|env))$/i;
const glob = (pattern: string) => new Minimatch(pattern.replaceAll('\\', '/'), {
  dot: true, nocase: true, nonegate: true, nocomment: true, noext: true
});

// Resolve metadata only. Opening every candidate would fire documentsChanged and schedule another index pass.
function resolver(registered: Set<string>, associations: Record<string, string>) {
  const names = new Map<string, string>();
  const suffixes = new Map<string, string>();
  const patterns: [string, string][] = [];
  for (const extension of vscode.extensions.all) {
    const languages: Language[] | undefined = extension.packageJSON.contributes?.languages;
    if (!Array.isArray(languages)) continue;
    for (const language of languages) {
      if (!registered.has(language.id)) continue;
      for (const name of language.filenames ?? []) names.set(name.toLowerCase(), language.id);
      for (const suffix of language.extensions ?? []) suffixes.set(suffix.toLowerCase(), language.id);
      for (const pattern of language.filenamePatterns ?? []) patterns.push([pattern, language.id]);
    }
  }
  function compile(entries: [string, string][]) {
    // VS Code prefers the longest pattern; a later association wins ties.
    const rules = entries.reverse().sort(([a], [b]) => b.length - a.length).map(([pattern, id]) => ({
      matcher: glob(pattern), qualified: /[\\/]/.test(pattern), id
    }));
    return (name: string, relative: string, absolute: string) => rules.find(({ matcher, qualified }) => qualified
      ? matcher.match(relative) || matcher.match(absolute) : matcher.match(name))?.id;
  }
  const configured = compile(Object.entries(associations).filter(([, id]) => registered.has(id)));
  const contributed = compile(patterns);
  return (name: string, relative: string, absolute: string) => {
    const lower = name.toLowerCase();
    const id = configured(name, relative, absolute) ?? names.get(lower) ?? contributed(name, relative, absolute);
    if (id) return id;
    for (let dot = lower.indexOf('.'); dot >= 0; dot = lower.indexOf('.', dot + 1)) {
      const match = suffixes.get(lower.slice(dot));
      if (match) return match;
    }
    return '';
  };
}

export function registerLanguages(host: HostClient) {
  const { workspace } = host;
  host.on('vscode/languages.sources', async ({ path: target }: { path?: string }, token) => {
    const root = workspace.root;
    const uri = vscode.Uri.file(root);
    const generation = workspace.generation;
    const check = () => {
      if (token.isCancellationRequested || generation !== workspace.generation || !workspace.available) throw new vscode.CancellationError();
    };
    check();
    const config = vscode.workspace.getConfiguration('files', uri);
    const excludes = ['files', 'search'].flatMap(section => Object.entries(
      vscode.workspace.getConfiguration(section, uri).get<Record<string, boolean | { when: string }>>('exclude', {})
    ).filter(([, enabled]) => enabled).map(([pattern, enabled]) => ({
      matcher: glob(pattern), when: typeof enabled === 'object' ? enabled.when : undefined
    })));
    const languages = resolver(new Set(await vscode.languages.getLanguages()), config.get('associations', {}));
    check();
    const files: Source[] = [];
    let limited = false;
    const seen = new Set<string>();
    const ignoreFiles = new Map<string, ignore.Ignore | null>();
    let ignoreBytes = 0;
    async function ignored(relative: string) {
      // findFiles does not apply search.exclude or reliably apply .gitignore. Check open and targeted files too.
      let parent = '';
      const rules: { base: number; matcher: ignore.Ignore }[] = [];
      for (const part of relative.split('/')) {
        const child = parent + part;
        for (const { matcher, when } of excludes) {
          if (!matcher.match(child)) continue;
          if (!when) return true;
          const sibling = when.replaceAll('$(basename)', path.parse(part).name);
          if (path.basename(sibling) !== sibling) continue;
          try { workspace.path(path.join(root, parent, sibling)); return true; }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
        }
        const directory = child !== relative;
        if (!ignoreFiles.has(parent)) {
          try {
            const file = workspace.path(path.join(root, parent, '.gitignore'));
            const info = await stat(file);
            check();
            if (!info.isFile() || info.size > 256 * 1024 || (ignoreBytes += info.size) > 1024 * 1024) {
              limited = true;
              ignoreFiles.set(parent, ignore().add('*'));
              return true;
            }
            ignoreFiles.set(parent, ignore().add(await readFile(file, 'utf8')));
            check();
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
            ignoreFiles.set(parent, null);
          }
        }
        const matcher = ignoreFiles.get(parent);
        if (matcher) rules.push({ base: parent.length, matcher });
        // A nested .gitignore can re-include a file, but not descend through an excluded directory.
        const entry = directory ? child + '/' : child;
        for (let i = rules.length - 1; i >= 0; i--) {
          const result = rules[i].matcher.test(entry.slice(rules[i].base));
          if (result.ignored) return true;
          if (result.unignored) break;
        }
        parent = entry;
      }
      return false;
    }
    async function add(resource: vscode.Uri, doc?: vscode.TextDocument) {
      check();
      if (!workspace.owns(resource) || (target && !samePath(resource.fsPath, target))) return;
      const file = resource.fsPath;
      const key = file.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const relative = path.relative(root, file).replaceAll('\\', '/');
      const name = path.basename(file);
      if (excluded.test(relative) || sensitive.test(name)) return;
      if (file.length > 4096 || relative.split('/').length > 24 || files.length === maxFiles) { limited = true; return; }
      // Plain text is also the mode of a language that no installed extension knows.
      const languageId = doc && doc.languageId !== 'plaintext' ? doc.languageId : languages(name, relative, file.replaceAll('\\', '/'));
      if (languageId === 'plaintext' || await ignored(relative)) return;
      if (doc && doc.offsetAt(new vscode.Position(doc.lineCount, 0)) > 500_000) { limited = true; return; }
      // The host also recognizes native lexical scanner types and shebang scripts without an installed language pack.
      files.push({ path: file, languageId, open: !!doc });
    }
    const active = vscode.window.activeTextEditor?.document;
    if (active) await add(active.uri, active);
    for (const doc of vscode.workspace.textDocuments) if (!doc.isClosed && doc !== active) await add(doc.uri, doc);
    if (target) await add(vscode.Uri.file(target));
    else {
      const disk = await vscode.workspace.findFiles(new vscode.RelativePattern(uri, '**/*'),
        '**/{.git,.hg,.svn,.pomp,.agents,.vs,.vscode,.idea,node_modules,bin,obj,.venv,__pycache__}/**', maxFiles + 1, token);
      if (disk.length > maxFiles) limited = true;
      // The search provider can return a different order across calls; keep the index identity stable.
      for (const file of disk.sort((a, b) => a.fsPath < b.fsPath ? -1 : a.fsPath > b.fsPath ? 1 : 0)) await add(file);
    }
    check();
    return { files, limited };
  });
  return vscode.Disposable.from(vscode.extensions.onDidChange(() => host.event('documentsChanged')), vscode.workspace.onDidChangeConfiguration(event => {
    if (['files.associations', 'files.exclude', 'search.exclude'].some(key => event.affectsConfiguration(key))) host.event('documentsChanged');
  }));
}
