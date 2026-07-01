import * as path from 'node:path';
import { Language, Parser } from 'web-tree-sitter';

let loading: Promise<Language> | undefined;

/**
 * Initialize the tree-sitter WASM runtime and load the C++ grammar.
 * `wasmDir` must contain web-tree-sitter.wasm and tree-sitter-cpp.wasm
 * (the build copies both next to the bundle). Idempotent.
 */
export function loadCppLanguage(wasmDir: string): Promise<Language> {
  if (!loading) {
    loading = (async () => {
      await Parser.init({
        locateFile: (file: string) => path.join(wasmDir, file),
      });
      return Language.load(path.join(wasmDir, 'tree-sitter-cpp.wasm'));
    })();
  }
  return loading;
}
