// Points "@/lib/firebase/admin" at the in-memory database a test puts on globalThis.testDb.
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/firebase/admin' || /[/\\]lib[/\\]firebase[/\\]admin(?:\.ts)?$/.test(specifier)) {
      return {url:new URL('./memory-firebase-stub.cjs', import.meta.url).href,format:'commonjs',shortCircuit:true};
    }
    return nextResolve(specifier,context);
  },
});
