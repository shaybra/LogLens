# LogLens

Match runtime log lines back to the exact source statement that produced them — offline, AST-based, built for large C++ codebases.

> **Working name.** Candidate alternatives: **Tracepoint** (evokes jumping from runtime back to source), **LogSleuth**, **Whence** (short, memorable: "where did this line come from?"), **LogAnchor**. "LogLens" itself collides with several existing marketplace extensions, so renaming before publishing is recommended.

## What it does today (v1)

Paste a raw runtime log line — timestamps, PIDs, dynamic values and all — and LogLens finds the log statement that printed it:

```
2026-07-01 12:03:11.482 [mac] INFO Retry 3 for DU-node-7
                                   └──> LOG_INFO("Retry %d for %s", count, name);   du/mac/retry.cpp:412
```

- **`LogLens: Find Source for Log Line`** (`Ctrl+Alt+L` / `Cmd+Alt+L`) — uses the current selection, or prompts (prefilled with the current line). Jumps straight to a confident match; shows a ranked candidate list otherwise. Multi-line log blocks work: fragments are matched in order across the whole pasted text.
- **`LogLens: Rebuild Log Index`** — drops the cache and re-scans.
- Status bar shows the live count of indexed log statements.

### How it works

1. **Index.** Every C/C++ file is parsed with [tree-sitter](https://tree-sitter.github.io/) (WASM, fully offline). Call expressions whose callee matches a configured log macro are dissected: the format string is located (`formatArg: "auto"` finds the first string-literal argument, so wrappers like `DU_LOG(MOD_MAC, LVL_DBG, "fmt", ...)` work without configuration), escapes are resolved, adjacent-literal concatenation (`"a" "b"`, `"%" PRIu64`) is flattened, and the format is split into **literal fragments** — the pieces that appear verbatim in runtime output.
2. **Persist.** The index is cached in VS Code workspace storage keyed by file mtime/size and config fingerprint. Cold scan happens once; later sessions only re-parse changed files. A file watcher keeps the index fresh while you work.
3. **Match.** An inverted word index (rarity-weighted) narrows candidates, then each candidate's fragments are searched in order inside the input line. Score blends template coverage with input coverage; exact-case matches beat case-folded ones. No LLM, no network — everything is local and fast.

### Configuration

```jsonc
"loglens.logMacros": [
  { "name": "DU_LOG",  "style": "printf", "formatArg": "auto" },  // custom wrapper w/ leading args
  { "name": "LOG_INFO" },                                          // printf-style, defaults
  { "name": "warn",    "style": "fmt" }                            // logger.warn("... {} ...")
],
"loglens.includeGlob": "**/*.{c,cc,cpp,cxx,h,hh,hpp,hxx,inl}",
"loglens.excludeGlob": "**/{node_modules,.git,build,out,dist,cmake-build-*}/**",
"loglens.maxFileSizeKB": 2048,
"loglens.indexOnStartup": true,
"loglens.minScore": 0.35
```

`style` is `printf` (`%d`, `%s`, …), `fmt` (`{}` placeholders, fmtlib/spdlog), or `raw` (whole literal is static text). Defaults cover `LOG_TRACE`…`LOG_CRIT` and `printf`.

## Roadmap

| Version | Scope |
|---|---|
| **v1 (this)** | Log-to-source matcher for C++: tree-sitter extraction, persisted incremental index, fragment matcher, jump/ranked-list UI. Fully offline. |
| **v1.1** | Feature 1 — dead-path folding: mark branches whose bodies contain only `return`/`continue`/`break`/log calls/comments; dim or fold them via the decoration API with a toggle command and gutter icon. Same tree-sitter infrastructure, so purely additive. |
| **v1.2** | Match-quality upgrades: use `argCount` and placeholder types (`%d` must align with digits) in scoring; log-file integration (match every line of an open `.log` and decorate with jump links); iostream/`<<`-style extraction. |
| **v2** | Optional LLM disambiguation (BYO key, Anthropic + OpenAI-compatible endpoints) for ambiguous candidate sets; TypeScript/JavaScript grammars; multi-root workspace niceties. |

## Development

```bash
npm install
npm run build       # bundle to dist/ (also copies the two .wasm blobs)
npm run typecheck
npm run smoke       # end-to-end core test in plain Node — no VS Code needed
npm run watch       # rebuild on save; hit F5 in VS Code to launch the Extension Host
npx @vscode/vsce package   # produce the .vsix
```

Layout: `src/core/` is VS Code-free (extractor, matcher, format dissection — everything the smoke test exercises); `src/vscode/` is the glue (index controller, persistence, watcher, commands).

## Performance notes

- tree-sitter parses unpreprocessed C++ at millions of lines/minute; log macros survive as plain `call_expression` nodes because nothing expands them.
- The persisted index means a warm start on an unchanged repo costs one `stat()` per file, no parsing.
- Indexing yields to the event loop every 25 files, so the UI never blocks; trees are `delete()`d after extraction to keep WASM memory flat.
- Known cosmetic limitation: `argCount` can over-count when a `PRIu64`-style token splits the format string mid-argument-list; it is not yet used for scoring.
