import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectBundledNpmPackages, generateExtensionNotices } from '../build/generate-notices.mjs';

const extensionDir = dirname(fileURLToPath(import.meta.url));
const common = {
  bundle: true, platform: 'node', target: 'node20', format: 'cjs',
  external: ['vscode'], sourcemap: true,
  logLevel: 'info', legalComments: 'inline'
};
const result = await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', metafile: true });
const bundled = collectBundledNpmPackages(result.metafile, extensionDir);
const summary = generateExtensionNotices(extensionDir, bundled, join(extensionDir, 'THIRD-PARTY-NOTICES.txt'));
console.log(`Generated extension notices: ${summary.count} bundled packages`);
