import { registerHooks } from 'node:module';
import { resolve as resolveHook } from './front-hooks.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    return resolveHook(specifier, context, nextResolve);
  },
});

