// Generate third-party license notices for the staged WebUI, VS Code extension bundle, and self-contained .NET host.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIVIDER = '='.repeat(78);
const STRONG_COPYLEFT = /(?:^|[^a-z])(?:a?gpl|lgpl|sspl|cc-by-nc)(?:[^a-z]|$)/i;
const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[-_.][\w.-]+)?$/i;
const NOTICE_FILE = /^notice(?:\.(?:md|txt))?$/i;

const STANDARD_TEXTS = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  ISC: `Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`,
};

function clean(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}

function normalizeLicenseField(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) return raw.map(normalizeLicenseField).filter(Boolean).join(' OR ');
  if (typeof raw === 'object' && typeof raw.type === 'string') return raw.type.trim();
  return '';
}

function assertPermissiveLicense(label, expression) {
  if (!expression) return;
  const unwrapped = expression.replace(/^\((.*)\)$/, '$1');
  const alternatives = unwrapped.split(/\s+OR\s+/i).map(part => part.trim()).filter(Boolean);
  if (alternatives.length > 0 && alternatives.every(part => STRONG_COPYLEFT.test(part))) {
    throw new Error(`Disallowed copyleft license for ${label}: ${expression}`);
  }
}

function formatAuthor(author) {
  if (!author) return '';
  if (typeof author === 'string') return author.trim();
  if (typeof author === 'object') {
    const parts = [author.name, author.email ? `<${author.email}>` : '', author.url ? `(${author.url})` : ''].filter(Boolean);
    return parts.join(' ').trim();
  }
  return '';
}

function readPackageFiles(pkgDir) {
  const entries = readdirSync(pkgDir, { withFileTypes: true }).filter(e => e.isFile());
  const licenseEntries = entries.filter(e => LICENSE_FILE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
  const noticeEntries = entries.filter(e => NOTICE_FILE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
  return {
    licenses: licenseEntries.map(e => clean(readFileSync(join(pkgDir, e.name), 'utf8'))).filter(Boolean),
    notices: noticeEntries.map(e => clean(readFileSync(join(pkgDir, e.name), 'utf8'))).filter(Boolean),
  };
}

function formatNpmPackageSection(pkgDir) {
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const label = `${manifest.name} ${manifest.version}`;
  const declared = normalizeLicenseField(manifest.license ?? manifest.licenses);
  assertPermissiveLicense(label, declared);

  const { licenses, notices } = readPackageFiles(pkgDir);
  let body = licenses.join('\n\n');
  if (!body) {
    const standard = STANDARD_TEXTS[declared];
    if (!standard) {
      throw new Error(`Missing license file or supported license expression for ${label} (declared: ${declared || 'none'})`);
    }
    const author = formatAuthor(manifest.author);
    const meta = [author ? `Copyright (c) ${author}` : '', manifest.homepage ? `Homepage: ${manifest.homepage}` : ''].filter(Boolean).join('\n');
    body = `${declared} License\n${meta ? `${meta}\n\n` : '\n'}${standard}`;
  }
  if (notices.length) body += `\n\n--- NOTICE ---\n\n${notices.join('\n\n')}`;

  const header = [`${label}${declared ? ` (${declared})` : ''}`, manifest.homepage ? `Homepage: ${manifest.homepage}` : ''].filter(Boolean).join('\n');
  return `${DIVIDER}\n${header}\n${DIVIDER}\n\n${body}`;
}

function resolveNpmPackage(name, fromDir) {
  let current = resolve(fromDir);
  while (true) {
    const candidate = join(current, 'node_modules', name, 'package.json');
    if (existsSync(candidate)) return dirname(candidate);
    const parent = dirname(current);
    if (parent === current) throw new Error(`Cannot resolve npm dependency "${name}" from ${fromDir}`);
    current = parent;
  }
}

function writeNoticesFile(outFile, title, sections) {
  mkdirSync(dirname(outFile), { recursive: true });
  const content = `${title}\n\n${sections.join('\n\n')}\n`;
  writeFileSync(outFile, content, 'utf8');
}

export function generateWebUiNotices(webuiDir, outFile) {
  const rootManifest = JSON.parse(readFileSync(join(webuiDir, 'package.json'), 'utf8'));
  const resolved = new Map();
  const visit = (name, fromDir) => {
    const pkgDir = resolveNpmPackage(name, fromDir);
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (resolved.has(key)) return;
    resolved.set(key, pkgDir);
    for (const dep of Object.keys(manifest.dependencies ?? {})) visit(dep, pkgDir);
  };
  for (const dep of Object.keys(rootManifest.dependencies ?? {})) visit(dep, webuiDir);

  const keys = [...resolved.keys()].sort((a, b) => a.localeCompare(b));
  const sections = keys.map(key => formatNpmPackageSection(resolved.get(key)));
  writeNoticesFile(outFile, `POMP WebUI third-party notices (${keys.length} production packages)\nGenerated automatically from pinned node_modules.`, sections);
  return { count: keys.length, packages: keys };
}

export function collectBundledNpmPackages(metafile, baseDir = process.cwd()) {
  const found = new Map();
  const root = resolve(baseDir);
  for (const input of Object.keys(metafile?.inputs ?? {})) {
    const abs = (isAbsolute(input) ? input : resolve(root, input)).replaceAll('\\', '/');
    const marker = '/node_modules/';
    const lastIdx = abs.lastIndexOf(marker);
    if (lastIdx < 0) continue;
    const after = abs.slice(lastIdx + marker.length);
    const match = after.match(/^(@[^/]+\/[^/]+|[^/]+)(?:\/|$)/);
    if (!match) continue;
    const pkgDir = resolve(abs.slice(0, lastIdx + marker.length) + match[1]);
    if (!found.has(pkgDir)) found.set(pkgDir, { name: match[1], dir: pkgDir });
  }
  return [...found.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

export function generateExtensionNotices(extensionDir, bundledPackages, outFile) {
  const seen = new Map();
  for (const entry of bundledPackages) {
    const pkgDir = typeof entry === 'string' ? resolveNpmPackage(entry, extensionDir) : entry.dir;
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (!seen.has(key)) seen.set(key, pkgDir);
  }
  const keys = [...seen.keys()].sort((a, b) => a.localeCompare(b));
  const sections = keys.map(key => formatNpmPackageSection(seen.get(key)));
  writeNoticesFile(outFile, `POMP for VS Code extension third-party notices (${keys.length} bundled packages)\nGenerated automatically from extension bundle inputs.`, sections);
  return { count: keys.length, packages: keys };
}

function defaultNugetPackagesDir() {
  if (process.env.NUGET_PACKAGES) return process.env.NUGET_PACKAGES;
  try {
    const out = execFileSync('dotnet', ['nuget', 'locals', 'global-packages', '--list'], { encoding: 'utf8' });
    const match = out.match(/global-packages:\s*(.+)/i);
    if (match?.[1]) return match[1].trim();
  } catch { /* fall back to default ~/.nuget/packages */ }
  return join(homedir(), '.nuget', 'packages');
}

function parseNuspecMeta(pkgDir) {
  const nuspec = readdirSync(pkgDir, { withFileTypes: true }).find(e => e.isFile() && e.name.endsWith('.nuspec'));
  if (!nuspec) return {};
  const xml = readFileSync(join(pkgDir, nuspec.name), 'utf8');
  const tag = name => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1]?.trim() ?? '';
  return {
    license: tag('license'),
    copyright: tag('copyright'),
    projectUrl: tag('projectUrl'),
  };
}

function formatDotnetPackageSection(id, version, pkgDir, fallbackFile) {
  const label = `${id} ${version}`;
  const files = existsSync(pkgDir) ? readdirSync(pkgDir, { withFileTypes: true }).filter(e => e.isFile()) : [];
  const licenseEntry = files.find(e => LICENSE_FILE.test(e.name));
  const thirdPartyEntry = files.find(e => /^third[-_]?party[-_]?notices(\.(md|txt))?$/i.test(e.name));
  const meta = existsSync(pkgDir) ? parseNuspecMeta(pkgDir) : {};
  assertPermissiveLicense(label, meta.license);

  let licenseText = '';
  if (licenseEntry) {
    licenseText = clean(readFileSync(join(pkgDir, licenseEntry.name), 'utf8'));
  } else if (fallbackFile && existsSync(fallbackFile)) {
    licenseText = clean(readFileSync(fallbackFile, 'utf8'));
  } else if (meta.license && STANDARD_TEXTS[meta.license]) {
    const headerLines = [meta.copyright, meta.projectUrl ? `Project: ${meta.projectUrl}` : ''].filter(Boolean).join('\n');
    licenseText = `${meta.license} License\n${headerLines ? `${headerLines}\n\n` : '\n'}${STANDARD_TEXTS[meta.license]}`;
  } else {
    throw new Error(`Missing license file or fallback for .NET package ${label} in ${pkgDir}`);
  }

  let body = licenseText;
  if (thirdPartyEntry) {
    const noticeText = clean(readFileSync(join(pkgDir, thirdPartyEntry.name), 'utf8'));
    if (noticeText) body += `\n\n--- THIRD-PARTY NOTICES (${id}) ---\n\n${noticeText}`;
  }
  const header = `${label}${meta.license ? ` (${meta.license})` : ''}`;
  return `${DIVIDER}\n${header}\n${DIVIDER}\n\n${body}`;
}

export function generateHostNotices(hostDir, outFile, options = {}) {
  const depsFile = join(hostDir, 'Pomp.VSCode.Host.deps.json');
  const deps = JSON.parse(readFileSync(depsFile, 'utf8'));
  const nugetDir = options.nugetPackages ?? defaultNugetPackagesDir();
  const fallbacks = Object.fromEntries(
    Object.entries(options.fallbackLicenses ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );

  const items = [];
  for (const [key, info] of Object.entries(deps.libraries ?? {})) {
    if (info.type !== 'package' && info.type !== 'runtimepack') continue;
    const slash = key.indexOf('/');
    const rawId = slash >= 0 ? key.slice(0, slash) : key;
    const version = slash >= 0 ? key.slice(slash + 1) : '';
    const id = info.type === 'runtimepack' ? rawId.replace(/^runtimepack\./, '') : rawId;
    const relPath = info.path || `${id.toLowerCase()}/${version.toLowerCase()}`;
    const pkgDir = join(nugetDir, relPath);
    items.push({ id, version, pkgDir, fallback: fallbacks[id.toLowerCase()] });
  }
  items.sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
  if (items.length === 0) throw new Error(`No third-party libraries found in ${depsFile}`);

  const sections = items.map(item => formatDotnetPackageSection(item.id, item.version, item.pkgDir, item.fallback));
  writeNoticesFile(outFile, `POMP for VS Code Host third-party notices (${items.length} runtime & NuGet packages)\nGenerated automatically from Pomp.VSCode.Host.deps.json.`, sections);
  return { count: items.length, packages: items.map(i => `${i.id}@${i.version}`) };
}

function cli() {
  const [mode, source, outFile, extra] = process.argv.slice(2);
  if (mode === '--webui' && source && outFile) {
    const res = generateWebUiNotices(resolve(source), resolve(outFile));
    console.log(`Generated WebUI notices: ${res.count} packages -> ${outFile}`);
    return;
  }
  if (mode === '--host' && source && outFile) {
    const fallbacks = extra ? { yamldotnet: resolve(extra) } : {};
    const res = generateHostNotices(resolve(source), resolve(outFile), { fallbackLicenses: fallbacks });
    console.log(`Generated host notices: ${res.count} packages -> ${outFile}`);
    return;
  }
  throw new Error('Usage: node build/generate-notices.mjs (--webui <webuiDir> <outFile> | --host <hostDir> <outFile> [yamlDotNetLicense])');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli();
