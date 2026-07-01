/** A log macro/function LogLens knows how to extract format strings from. */
export interface MacroSpec {
  /** Identifier as it appears at the call site, e.g. "DU_LOG" or "LOG_INFO". */
  name: string;
  /** How dynamic values are embedded in the format string. */
  style: 'printf' | 'fmt' | 'raw';
  /**
   * 0-based index of the format-string argument, or 'auto' to use the first
   * string-literal argument (handles wrappers with leading module/severity args).
   */
  formatArg: number | 'auto';
}

/** One indexed log statement in the codebase. */
export interface LogTemplate {
  /** Absolute path of the source file. */
  file: string;
  /** 0-based line of the call expression. */
  line: number;
  /** 0-based column of the call expression. */
  col: number;
  /** Macro/function name at the call site. */
  macro: string;
  /** The format string as written (escapes resolved, literals concatenated). */
  format: string;
  /**
   * Literal fragments of the format string, in order, with placeholders and
   * newlines removed. These are what runtime log lines are matched against.
   */
  fragments: string[];
  /** Number of value arguments following the format string. */
  argCount: number;
}

export interface MatchResult {
  template: LogTemplate;
  /** 0-1; combines how much of the template matched and how much of the input it explains. */
  score: number;
  /** How many of the template's fragments were found (in order) in the input. */
  matchedFragments: number;
}

export const DEFAULT_MACROS: MacroSpec[] = [
  'LOG_TRACE',
  'LOG_DEBUG',
  'LOG_INFO',
  'LOG_WARN',
  'LOG_WARNING',
  'LOG_ERROR',
  'LOG_ERR',
  'LOG_FATAL',
  'LOG_CRIT',
  'printf',
].map((name) => ({ name, style: 'printf', formatArg: 'auto' }));
