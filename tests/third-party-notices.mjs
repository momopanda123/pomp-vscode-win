// Automated third-party notice generation checks for WebUI, extension bundle, and self-contained host.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectBundledNpmPackages,
  generateExtensionNotices,
  generateHostNotices,
  generateWebUiNotices,
} from '../build/generate-notices.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pomp-notices-test-'));
  try { return fn(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
}

function writeText(file, text) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

test('generateWebUiNotices includes direct and nested prod deps, omits devDeps, and preserves NOTICE files', () => withTemp(dir => {
  writeJson(join(dir, 'package.json'), {
    name: 'sample-ui',
    dependencies: { alpha: '1.0.0', 'no-file-mit': '2.0.0' },
    devDependencies: { 'dev-only': '9.9.9' },
  });
  writeJson(join(dir, 'node_modules/alpha/package.json'), {
    name: 'alpha', version: '1.0.0', license: 'Apache-2.0', dependencies: { beta: '1.2.3' },
  });
  writeText(join(dir, 'node_modules/alpha/LICENSE'), 'Apache License 2.0 text for alpha');
  writeText(join(dir, 'node_modules/alpha/NOTICE'), 'Alpha Notice Copyright 2026');
  writeJson(join(dir, 'node_modules/alpha/node_modules/beta/package.json'), {
    name: 'beta', version: '1.2.3', license: 'MIT',
  });
  writeText(join(dir, 'node_modules/alpha/node_modules/beta/LICENSE-MIT'), 'MIT text for nested beta');
  writeJson(join(dir, 'node_modules/no-file-mit/package.json'), {
    name: 'no-file-mit', version: '2.0.0', license: 'MIT', author: { name: 'Jane Doe' }, homepage: 'https://example.invalid/no-file-mit',
  });
  writeJson(join(dir, 'node_modules/dev-only/package.json'), {
    name: 'dev-only', version: '9.9.9', license: 'GPL-3.0-only',
  });
  writeText(join(dir, 'node_modules/dev-only/LICENSE'), 'GPL text should not appear');

  const out = join(dir, 'out/THIRD-PARTY-NOTICES.txt');
  const summary = generateWebUiNotices(dir, out);
  const text = readFileSync(out, 'utf8');

  assert.equal(summary.count, 3);
  assert.match(text, /alpha 1\.0\.0/);
  assert.match(text, /Apache License 2\.0 text for alpha/);
  assert.match(text, /Alpha Notice Copyright 2026/);
  assert.match(text, /beta 1\.2\.3/);
  assert.match(text, /MIT text for nested beta/);
  assert.match(text, /no-file-mit 2\.0\.0/);
  assert.match(text, /Jane Doe/);
  assert.match(text, /Permission is hereby granted, free of charge/);
  assert.doesNotMatch(text, /dev-only/);
}));

test('generateWebUiNotices refuses strong copyleft and missing licenses', () => withTemp(dir => {
  writeJson(join(dir, 'package.json'), { name: 'bad-gpl', dependencies: { copyleft: '1.0.0' } });
  writeJson(join(dir, 'node_modules/copyleft/package.json'), { name: 'copyleft', version: '1.0.0', license: 'GPL-3.0-only' });
  writeText(join(dir, 'node_modules/copyleft/LICENSE'), 'GNU GENERAL PUBLIC LICENSE');
  assert.throws(() => generateWebUiNotices(dir, join(dir, 'out.txt')), /copyleft|GPL/i);

  const dir2 = join(dir, 'missing');
  writeJson(join(dir2, 'package.json'), { name: 'bad-missing', dependencies: { mystery: '1.0.0' } });
  writeJson(join(dir2, 'node_modules/mystery/package.json'), { name: 'mystery', version: '1.0.0' });
  assert.throws(() => generateWebUiNotices(dir2, join(dir2, 'out.txt')), /mystery|license/i);
}));

test('collectBundledNpmPackages and generateExtensionNotices handle scoped, nested, MIT, and BlueOak packages', () => withTemp(dir => {
  const metafile = {
    inputs: {
      'src/extension.ts': { bytes: 100 },
      'node_modules/ignore/index.js': { bytes: 50 },
      'node_modules/minimatch/dist/cjs/index.js': { bytes: 50 },
      'node_modules/minimatch/node_modules/@scope/helper/index.js': { bytes: 50 },
    },
  };
  const bundled = collectBundledNpmPackages(metafile, dir);
  assert.deepEqual(
    bundled.map(p => p.dir.replaceAll('\\', '/')).sort(),
    [
      join(dir, 'node_modules/ignore').replaceAll('\\', '/'),
      join(dir, 'node_modules/minimatch').replaceAll('\\', '/'),
      join(dir, 'node_modules/minimatch/node_modules/@scope/helper').replaceAll('\\', '/'),
    ].sort(),
  );

  writeJson(join(dir, 'node_modules/ignore/package.json'), { name: 'ignore', version: '7.0.12', license: 'MIT' });
  writeText(join(dir, 'node_modules/ignore/LICENSE-MIT'), 'Copyright Kael Zhang MIT');
  writeJson(join(dir, 'node_modules/minimatch/package.json'), { name: 'minimatch', version: '10.2.6', license: 'BlueOak-1.0.0' });
  writeText(join(dir, 'node_modules/minimatch/LICENSE.md'), 'Blue Oak Model License 1.0.0');
  writeJson(join(dir, 'node_modules/minimatch/node_modules/@scope/helper/package.json'), { name: '@scope/helper', version: '0.1.0', license: 'ISC' });
  writeText(join(dir, 'node_modules/minimatch/node_modules/@scope/helper/LICENSE'), 'ISC License Helper');

  const out = join(dir, 'THIRD-PARTY-NOTICES.txt');
  const summary = generateExtensionNotices(dir, bundled, out);
  const text = readFileSync(out, 'utf8');

  assert.equal(summary.count, 3);
  assert.match(text, /ignore 7\.0\.12/);
  assert.match(text, /Copyright Kael Zhang MIT/);
  assert.match(text, /minimatch 10\.2\.6/);
  assert.match(text, /Blue Oak Model License 1\.0\.0/);
  assert.match(text, /@scope\/helper 0\.1\.0/);
  assert.match(text, /ISC License Helper/);
}));

test('generateHostNotices reads deps.json runtimepack and NuGet packages with nuspec and fallback notices', () => withTemp(dir => {
  const hostDir = join(dir, 'host');
  const nuget = join(dir, 'nuget');
  const fallbacks = join(dir, 'fallbacks');
  writeJson(join(hostDir, 'Pomp.VSCode.Host.deps.json'), {
    libraries: {
      'Pomp.VSCode.Host/0.7.9': { type: 'project' },
      'runtimepack.Microsoft.NETCore.App.Runtime.win-x64/10.0.16': { type: 'runtimepack' },
      'Newtonsoft.Json/13.0.3': { type: 'package', path: 'newtonsoft.json/13.0.3' },
      'Microsoft.Win32.SystemEvents/10.0.0': { type: 'package', path: 'microsoft.win32.systemevents/10.0.0' },
      'YamlDotNet/18.1.2': { type: 'package', path: 'yamldotnet/18.1.2' },
    },
  });
  writeText(join(nuget, 'microsoft.netcore.app.runtime.win-x64/10.0.16/LICENSE.TXT'), 'MIT Copyright .NET Foundation');
  writeText(join(nuget, 'microsoft.netcore.app.runtime.win-x64/10.0.16/THIRD-PARTY-NOTICES.TXT'), 'DotNet Runtime Third Party Notices');
  writeText(join(nuget, 'newtonsoft.json/13.0.3/LICENSE.md'), 'MIT Copyright James Newton-King');
  writeText(join(nuget, 'microsoft.win32.systemevents/10.0.0/microsoft.win32.systemevents.nuspec'),
    '<package><metadata><id>Microsoft.Win32.SystemEvents</id><version>10.0.0</version><license type="expression">MIT</license><copyright>© Microsoft Corporation.</copyright></metadata></package>');
  writeText(join(nuget, 'microsoft.win32.systemevents/10.0.0/THIRD-PARTY-NOTICES.TXT'), 'SystemEvents Third Party Notices');
  writeText(join(nuget, 'yamldotnet/18.1.2/yamldotnet.nuspec'),
    '<package><metadata><id>YamlDotNet</id><version>18.1.2</version><license type="expression">MIT</license></metadata></package>');
  writeText(join(fallbacks, 'YamlDotNet.LICENSE.txt'), 'MIT Copyright Antoine Aubry');

  const out = join(hostDir, 'THIRD-PARTY-NOTICES.txt');
  const summary = generateHostNotices(hostDir, out, {
    nugetPackages: nuget,
    fallbackLicenses: { yamldotnet: join(fallbacks, 'YamlDotNet.LICENSE.txt') },
  });
  const text = readFileSync(out, 'utf8');

  assert.equal(summary.count, 4);
  assert.match(text, /Microsoft\.NETCore\.App\.Runtime\.win-x64 10\.0\.16/);
  assert.match(text, /MIT Copyright \.NET Foundation/);
  assert.match(text, /DotNet Runtime Third Party Notices/);
  assert.match(text, /Newtonsoft\.Json 13\.0\.3/);
  assert.match(text, /MIT Copyright James Newton-King/);
  assert.match(text, /Microsoft\.Win32\.SystemEvents 10\.0\.0/);
  assert.match(text, /© Microsoft Corporation\./);
  assert.match(text, /SystemEvents Third Party Notices/);
  assert.match(text, /YamlDotNet 18\.1\.2/);
  assert.match(text, /MIT Copyright Antoine Aubry/);

  // Removing a package's license must fail rather than silently skipping it.
  rmSync(join(nuget, 'newtonsoft.json/13.0.3/LICENSE.md'));
  assert.throws(() => generateHostNotices(hostDir, out, {
    nugetPackages: nuget,
    fallbackLicenses: { yamldotnet: join(fallbacks, 'YamlDotNet.LICENSE.txt') },
  }), /Newtonsoft\.Json/i);
}));

test('real repo dependencies generate complete notices when installed', () => withTemp(dir => {
  const webui = join(repoRoot, 'src/Pomp.WebUI');
  if (existsSync(join(webui, 'node_modules'))) {
    const out = join(dir, 'webui-notices.txt');
    const summary = generateWebUiNotices(webui, out);
    const text = readFileSync(out, 'utf8');
    assert.ok(summary.count >= 100, `Expected >= 100 WebUI packages, got ${summary.count}`);
    for (const expected of ['react ', 'react-dom ', 'marked ', 'mermaid ', 'dompurify ', '@xterm/xterm ', '@xterm/addon-fit ', 'khroma ', 'fastdom ']) {
      assert.ok(text.includes(expected), `WebUI notices missing ${expected}`);
    }
  }

  const hostDir = join(repoRoot, 'extension/bundled/host');
  if (existsSync(join(hostDir, 'Pomp.VSCode.Host.deps.json'))) {
    const out = join(dir, 'host-notices.txt');
    const summary = generateHostNotices(hostDir, out, {
      fallbackLicenses: { yamldotnet: join(repoRoot, 'src/Pomp.Core/YamlDotNet.LICENSE.txt') },
    });
    const text = readFileSync(out, 'utf8');
    assert.ok(summary.count >= 5, `Expected >= 5 host packages, got ${summary.count}`);
    for (const expected of ['Microsoft.NETCore.App.Runtime.win-x64', 'Newtonsoft.Json', 'System.Drawing.Common', 'Microsoft.Win32.SystemEvents', 'YamlDotNet']) {
      assert.ok(text.includes(expected), `Host notices missing ${expected}`);
    }
  }
}));
