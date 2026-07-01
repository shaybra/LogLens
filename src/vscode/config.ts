import * as vscode from 'vscode';
import { DEFAULT_MACROS, type MacroSpec } from '../core/types';

export interface LogLensConfig {
  macros: MacroSpec[];
  includeGlob: string;
  excludeGlob: string;
  maxFileSizeKB: number;
  indexOnStartup: boolean;
  minScore: number;
}

export function getConfig(): LogLensConfig {
  const cfg = vscode.workspace.getConfiguration('loglens');
  const rawMacros = cfg.get<Array<Partial<MacroSpec>>>('logMacros') ?? [];
  const macros: MacroSpec[] = rawMacros
    .filter((m): m is Partial<MacroSpec> & { name: string } => typeof m?.name === 'string')
    .map((m) => ({
      name: m.name,
      style: m.style === 'fmt' || m.style === 'raw' ? m.style : 'printf',
      formatArg: typeof m.formatArg === 'number' && m.formatArg >= 0 ? m.formatArg : 'auto',
    }));
  return {
    macros: macros.length > 0 ? macros : DEFAULT_MACROS,
    includeGlob: cfg.get<string>('includeGlob') ?? '**/*.{c,cc,cpp,cxx,h,hh,hpp,hxx,inl}',
    excludeGlob: cfg.get<string>('excludeGlob') ?? '**/{node_modules,.git,build,out,dist,cmake-build-*}/**',
    maxFileSizeKB: cfg.get<number>('maxFileSizeKB') ?? 2048,
    indexOnStartup: cfg.get<boolean>('indexOnStartup') ?? true,
    minScore: cfg.get<number>('minScore') ?? 0.35,
  };
}
