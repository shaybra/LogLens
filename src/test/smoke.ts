/**
 * End-to-end smoke test for the vscode-free core: parse a realistic C++
 * fixture with tree-sitter, extract log templates, and match runtime log
 * lines back to the statements that produced them. Runs in plain Node:
 *   npm run smoke
 */
import { LogExtractor } from '../core/extractor';
import { LogMatcher } from '../core/matcher';
import { loadCppLanguage } from '../core/parserLoader';
import { DEFAULT_MACROS, type MacroSpec } from '../core/types';

const FIXTURE = `
#include <cstdio>
#include <cinttypes>

#define MOD_MAC 3
#define LVL_DBG 1

void retryHandler(int count, const char* name) {
    if (count > MAX_RETRIES) {
        LOG_ERROR("Giving up on %s after %d retries", name, count);
        return;
    }
    LOG_INFO("Retry %d for %s", count, name);
}

void cellSetup(uint16_t cellId, uint64_t offset) {
    DU_LOG(MOD_MAC, LVL_DBG, "Cell %u setup complete, offset=%" PRIu64, cellId, offset);
    LOG_WARN("Cell " "%u" " config fallback in use", cellId);
    logger.warn("fmt style: dropped {} PDUs on cell {}", nDropped, cellId);
    LOG_INFO("multi\\nline: first part %d\\nsecond part %s", a, b);
    LOG_DEBUG("static marker with no args");
}
`;

const MACROS: MacroSpec[] = [
  ...DEFAULT_MACROS,
  { name: 'DU_LOG', style: 'printf', formatArg: 'auto' },
  { name: 'warn', style: 'fmt', formatArg: 'auto' },
];

interface Case {
  input: string;
  expectLine: number; // 0-based line in FIXTURE
  name: string;
}

const CASES: Case[] = [
  {
    name: 'printf with reordered literal context',
    input: '2026-07-01 12:03:11.482 [mac] INFO Retry 3 for DU-node-7',
    expectLine: 12,
  },
  {
    name: 'custom wrapper with leading args + PRIu64 concat',
    input: '12:03:12.001 DBG Cell 42 setup complete, offset=18446744073709551615',
    expectLine: 16,
  },
  {
    name: 'adjacent string literal concatenation',
    input: 'Cell 42 config fallback in use',
    expectLine: 17,
  },
  {
    name: 'fmt-style member call',
    input: 'fmt style: dropped 17 PDUs on cell 42',
    expectLine: 18,
  },
  {
    name: 'multi-line log block',
    input: 'multi\nline: first part 9\nsecond part xyz',
    expectLine: 19,
  },
  {
    name: 'fully static line',
    input: '[core] static marker with no args',
    expectLine: 20,
  },
  {
    name: 'error branch',
    input: 'ERR  Giving up on DU-node-7 after 8 retries',
    expectLine: 9,
  },
];

async function main(): Promise<void> {
  const language = await loadCppLanguage(__dirname);
  const extractor = new LogExtractor(language, MACROS);
  const templates = extractor.extract(FIXTURE, 'fixture.cpp');
  extractor.dispose();

  console.log(`extracted ${templates.length} templates:`);
  for (const t of templates) {
    console.log(
      `  line ${t.line}: ${t.macro}(${JSON.stringify(t.format)}) args=${t.argCount} fragments=${JSON.stringify(t.fragments)}`
    );
  }
  if (templates.length !== 7) {
    throw new Error(`expected 7 templates, got ${templates.length}`);
  }

  const matcher = new LogMatcher(templates);
  let failures = 0;
  for (const c of CASES) {
    const results = matcher.match(c.input, 5);
    const top = results[0];
    const ok = top && top.template.line === c.expectLine;
    console.log(
      `${ok ? 'PASS' : 'FAIL'}: ${c.name}` +
        (top
          ? ` -> line ${top.template.line} (score ${top.score.toFixed(2)})`
          : ' -> no match')
    );
    if (!ok) {
      failures++;
      for (const r of results) {
        console.log(`    candidate line ${r.template.line} score ${r.score.toFixed(2)}`);
      }
    }
  }

  if (failures > 0) {
    throw new Error(`${failures}/${CASES.length} match cases failed`);
  }
  console.log(`\nall ${CASES.length} match cases passed`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
