import { Language, Parser, Query, type Node } from 'web-tree-sitter';
import { splitFragments, unescapeSequence, UNKNOWN_CHUNK } from './format';
import type { LogTemplate, MacroSpec } from './types';

/**
 * Matches every call expression whose callee ends in a plain identifier:
 * LOG_INFO(...), obj.log(...), ns::log(...). Log macros parse as ordinary
 * call expressions in tree-sitter-cpp since they are never expanded.
 */
const QUERY_SOURCE = `
(call_expression
  function: [
    (identifier) @fn
    (field_expression field: (field_identifier) @fn)
    (qualified_identifier name: (identifier) @fn)
  ]
  arguments: (argument_list) @args) @call
`;

/** Extracts LogTemplates from C++ source. Not thread-safe; one per indexing job. */
export class LogExtractor {
  private readonly parser: Parser;
  private readonly query: Query;
  private readonly specs = new Map<string, MacroSpec>();

  constructor(language: Language, macros: MacroSpec[]) {
    this.parser = new Parser();
    this.parser.setLanguage(language);
    this.query = new Query(language, QUERY_SOURCE);
    for (const m of macros) {
      this.specs.set(m.name, m);
    }
  }

  dispose(): void {
    this.query.delete();
    this.parser.delete();
  }

  extract(source: string, file: string): LogTemplate[] {
    const tree = this.parser.parse(source);
    if (!tree) {
      return [];
    }
    try {
      const templates: LogTemplate[] = [];
      for (const match of this.query.matches(tree.rootNode)) {
        let fn: Node | undefined, args: Node | undefined, call: Node | undefined;
        for (const cap of match.captures) {
          if (cap.name === 'fn') fn = cap.node;
          else if (cap.name === 'args') args = cap.node;
          else if (cap.name === 'call') call = cap.node;
        }
        if (!fn || !args || !call) continue;
        const spec = this.specs.get(fn.text);
        if (!spec) continue;

        const template = this.buildTemplate(spec, fn.text, args, call, file);
        if (template) {
          templates.push(template);
        }
      }
      return templates;
    } finally {
      tree.delete();
    }
  }

  private buildTemplate(
    spec: MacroSpec,
    macro: string,
    argsNode: Node,
    callNode: Node,
    file: string
  ): LogTemplate | undefined {
    const args = argsNode.namedChildren.filter(
      (n): n is Node => n !== null && n.type !== 'comment'
    );
    const fmtIndex =
      spec.formatArg === 'auto' ? args.findIndex(isStringNode) : spec.formatArg;
    if (fmtIndex < 0 || fmtIndex >= args.length) return undefined;
    const fmtNode = args[fmtIndex];
    if (!isStringNode(fmtNode)) return undefined;

    const format = stringValue(fmtNode);
    const fragments = splitFragments(format, spec.style);
    if (fragments.length === 0) return undefined;

    return {
      file,
      line: callNode.startPosition.row,
      col: callNode.startPosition.column,
      macro,
      format: format.split(UNKNOWN_CHUNK).join(''),
      fragments,
      argCount: args.length - fmtIndex - 1,
    };
  }
}

function isStringNode(node: Node): boolean {
  return (
    node.type === 'string_literal' ||
    node.type === 'raw_string_literal' ||
    node.type === 'concatenated_string'
  );
}

/**
 * Literal value of a string node with escapes resolved. Adjacent-literal
 * concatenation is flattened; non-literal pieces (PRIu64 etc.) become
 * UNKNOWN_CHUNK so fragment splitting treats them as placeholders.
 */
function stringValue(node: Node): string {
  switch (node.type) {
    case 'string_literal': {
      let out = '';
      for (const child of node.children) {
        if (!child) continue;
        if (child.type === 'string_content') out += child.text;
        else if (child.type === 'escape_sequence') out += unescapeSequence(child.text);
      }
      return out;
    }
    case 'raw_string_literal': {
      for (const child of node.children) {
        if (child && child.type === 'raw_string_content') return child.text;
      }
      return '';
    }
    case 'concatenated_string': {
      let out = '';
      for (const child of node.children) {
        if (!child) continue;
        if (child.type === 'string_literal' || child.type === 'raw_string_literal') {
          out += stringValue(child);
        } else if (child.type === 'identifier') {
          // e.g. "value=%" PRIu64 " done" — unknown token splits the literal
          out += UNKNOWN_CHUNK;
        }
      }
      return out;
    }
    default:
      return '';
  }
}
