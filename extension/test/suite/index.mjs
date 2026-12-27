import Mocha from 'mocha';
import { fileURLToPath } from 'node:url';

export async function run() {
  const mocha = new Mocha({ ui: 'bdd', timeout: 60_000, forbidOnly: true });
  const suite = process.env.POMP_TEST_RESTRICTED === '1' ? './restricted.test.mjs'
    : process.env.POMP_TEST_SETUP === '1' ? './setup.test.mjs' : './extension.test.mjs';
  mocha.addFile(fileURLToPath(new URL(suite, import.meta.url)));
  await mocha.loadFilesAsync();
  await new Promise((resolve, reject) => mocha.run(failures => {
    if (failures) reject(new Error(`${failures} POMP Extension Host test(s) failed.`));
    else resolve();
  }));
}
