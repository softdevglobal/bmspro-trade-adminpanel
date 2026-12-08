// Recording CDR unit tests exercise no Firestore operations. Fail if a test starts one.
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/firebase/admin' || /[/\\]lib[/\\]firebase[/\\]admin(?:\.ts)?$/.test(specifier)) {
      return {url:new URL('./recording-firebase-stub.cjs', import.meta.url).href,format:'commonjs',shortCircuit:true};
    }
    return nextResolve(specifier,context);
  },
});
