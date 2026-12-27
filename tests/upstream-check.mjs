import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFiles } from '../build/check-upstream.mjs';

// Git blob IDs for 'hello\n' and 'test\n', independent of checkout line endings.
const hello = 'ce013625030ba8dba906f756967f9e9ca394464a';
const testBlob = '9daeafb9864cf43055ae93beb0afd6c7d144bfa4';
const shared = 'src/Pomp.Core/shared.cs';
const host = 'src/Pomp.Core/host.cs';
const pin = { [host]: `${hello}:${testBlob}` };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pomp-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src/Pomp.Core'), { recursive: true });
  writeFileSync(join(root, shared), 'hello\r\n');
  writeFileSync(join(root, host), 'test\n');
  return root;
}

test('a reviewed port is valid only for that upstream and local revision', t => {
  const root = fixture(t);
  const blobs = new Map([[shared, hello], [host, hello]]);
  assert.deepEqual(compareFiles(root, blobs, pin).errors, []);
  blobs.set(host, '0'.repeat(40));
  assert.deepEqual(compareFiles(root, blobs, pin).errors, [`changed: ${host}`]);
  blobs.set(host, hello);
  writeFileSync(join(root, host), 'wrong port\n');
  assert.deepEqual(compareFiles(root, blobs, pin).errors, [`changed: ${host}`]);
});

test('a release cannot drop a regression, hide a stale exception, or change an icon', t => {
  const root = fixture(t);
  rmSync(join(root, host));
  mkdirSync(join(root, 'extension/media'), { recursive: true });
  writeFileSync(join(root, 'extension/media/PompIcon.png'), 'hello\r\n');
  const blobs = new Map([[shared, hello], ['tests/new-menu.mjs', hello], ['src/Pomp.VisualStudio/Resources/PompIcon.png', hello],
    ['tests/InlineEditor/NativeAnchorChecks.cs', hello]]);
  assert.deepEqual(compareFiles(root, blobs, pin).errors.sort(), [
    'changed: extension/media/PompIcon.png', 'missing: tests/new-menu.mjs', `obsolete: ${host}`,
  ]);
});

test('an unreviewed skill cannot ride along in the recursive package copy', t => {
  const root = fixture(t);
  const extra = 'src/Pomp.OmpExtension/skills/local-test/SKILL.md';
  mkdirSync(join(root, 'src/Pomp.OmpExtension/skills/local-test'), { recursive: true });
  writeFileSync(join(root, extra), 'unexpected');
  const blobs = new Map([[shared, hello], [host, hello]]);
  assert.deepEqual(compareFiles(root, blobs, pin).errors, [`added: ${extra}`]);
});
