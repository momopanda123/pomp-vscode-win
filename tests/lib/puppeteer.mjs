import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(testsDir, '../package.json'));
const puppeteer = req('puppeteer-core');
export default puppeteer;

export function launchEdge(temp) {
  const programFiles = process.env['ProgramFiles(x86)'] || process.env.ProgramFiles;
  const executablePath = process.env.EDGE_PATH || (programFiles && path.join(programFiles, 'Microsoft/Edge/Application/msedge.exe'));
  if (!executablePath) throw new Error('Set EDGE_PATH to the browser executable.');
  return puppeteer.launch({
    executablePath, headless: true, userDataDir: path.join(temp, 'edge'),
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
  });
}

export async function localPage(browser) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    void (url.hostname === '127.0.0.1' || ['data:', 'blob:'].includes(url.protocol) ? request.continue() : request.abort());
  });
  return page;
}
