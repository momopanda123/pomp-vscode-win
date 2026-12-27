import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectBundledNpmPackages, generateExtensionNotices } from '../build/generate-notices.mjs';

const extensionDir = dirname(fileURLToPath(import.meta.url));
const common = {
  bundle: true, platform: 'node', target: 'node20', format: 'cjs',
  external: ['vscode', 'mocha', '@vscode/test-electron'], sourcemap: true,
  logLevel: 'info', legalComments: 'inline'
};
if (!process.argv.includes('--tests')) {
  const result = await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', metafile: true });
  const bundled = collectBundledNpmPackages(result.metafile, extensionDir);
  const summary = generateExtensionNotices(extensionDir, bundled, join(extensionDir, 'THIRD-PARTY-NOTICES.txt'));
  console.log(`Generated extension notices: ${summary.count} bundled packages`);
}
await build({
  ...common, entryPoints: ['test/run.ts', 'test/suite/index.ts', 'test/unit/*.test.ts'],
  outbase: 'test', outdir: 'dist/test'
});
