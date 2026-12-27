import { registerHooks } from 'node:module';
import { extname } from 'node:path';

const source = new URL('../../src/Pomp.WebUI/src/', import.meta.url);

// Node 24 strips types but, unlike Vite, requires explicit extensions in ESM imports.
export async function importWebUi(file) {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(source.href) && /^\.{1,2}\//.test(specifier) && !extname(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await import(new URL(file, source));
  } finally {
    hook.deregister();
  }
}
