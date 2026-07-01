import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { LogExtractor } from '../core/extractor';
import { LogMatcher } from '../core/matcher';
import { loadCppLanguage } from '../core/parserLoader';
import type { LogTemplate, MatchResult } from '../core/types';
import { getConfig } from './config';

interface FileMeta {
  mtimeMs: number;
  size: number;
}

interface PersistedIndex {
  version: number;
  /** Config fingerprint; a change invalidates the whole cache. */
  configKey: string;
  files: Array<[string, FileMeta, LogTemplate[]]>;
}

const INDEX_VERSION = 1;
const INDEX_FILE = 'log-index.json';
/** Yield to the event loop this often so indexing never freezes the UI. */
const YIELD_EVERY = 25;

/**
 * Owns the persistent log-template index for the workspace: full scans,
 * incremental updates via mtime/size comparison and a file watcher, and
 * persistence to workspace storage so warm starts skip unchanged files.
 */
export class IndexController implements vscode.Disposable {
  private readonly templatesByFile = new Map<string, LogTemplate[]>();
  private readonly metaByFile = new Map<string, FileMeta>();
  private matcher: LogMatcher | undefined;
  private indexing: Promise<void> | undefined;
  private readonly status: vscode.StatusBarItem;
  private saveTimer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.status.command = 'loglens.findLogSource';
    this.status.text = '$(search) LogLens';
    this.status.tooltip = 'LogLens: find source for a log line';
    this.status.show();
    this.disposables.push(this.status, this.createWatcher());
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('loglens')) {
          void this.rebuild();
        }
      })
    );
  }

  dispose(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    for (const d of this.disposables) d.dispose();
  }

  /** Index the workspace if it hasn't been indexed yet this session. */
  ensureIndexed(): Promise<void> {
    if (!this.indexing) {
      this.indexing = this.runScan(false);
    }
    return this.indexing;
  }

  /** Drop caches and re-scan everything. */
  rebuild(): Promise<void> {
    this.indexing = this.runScan(true);
    return this.indexing;
  }

  async match(input: string, limit = 20): Promise<MatchResult[]> {
    await this.ensureIndexed();
    if (!this.matcher) {
      this.matcher = new LogMatcher([...this.templatesByFile.values()].flat());
    }
    return this.matcher.match(input, limit, getConfig().minScore);
  }

  get templateCount(): number {
    let n = 0;
    for (const t of this.templatesByFile.values()) n += t.length;
    return n;
  }

  private async runScan(force: boolean): Promise<void> {
    const config = getConfig();
    const configKey = JSON.stringify([config.macros, config.includeGlob, config.excludeGlob]);
    if (force) {
      this.templatesByFile.clear();
      this.metaByFile.clear();
    } else {
      await this.loadPersisted(configKey);
    }

    const language = await loadCppLanguage(path.join(this.context.extensionUri.fsPath, 'dist'));
    const extractor = new LogExtractor(language, config.macros);
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'LogLens: indexing logs' },
        async (progress) => {
          const uris = await vscode.workspace.findFiles(config.includeGlob, config.excludeGlob);
          const seen = new Set<string>();
          let processed = 0;
          for (const uri of uris) {
            if (uri.scheme !== 'file') continue;
            seen.add(uri.fsPath);
            await this.indexFile(uri.fsPath, extractor, config.maxFileSizeKB);
            if (++processed % YIELD_EVERY === 0) {
              progress.report({ message: `${processed}/${uris.length} files` });
              await new Promise((r) => setImmediate(r));
            }
          }
          // Drop files that disappeared since the cache was written.
          for (const file of [...this.templatesByFile.keys()]) {
            if (!seen.has(file)) {
              this.templatesByFile.delete(file);
              this.metaByFile.delete(file);
            }
          }
        }
      );
    } finally {
      extractor.dispose();
    }

    this.matcher = undefined;
    this.updateStatus();
    this.schedulePersist(configKey);
  }

  /** Parse one file unless the cached mtime/size still matches. */
  private async indexFile(
    fsPath: string,
    extractor: LogExtractor,
    maxFileSizeKB: number
  ): Promise<void> {
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(fsPath);
    } catch {
      this.templatesByFile.delete(fsPath);
      this.metaByFile.delete(fsPath);
      return;
    }
    const cached = this.metaByFile.get(fsPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return;
    }
    if (stat.size > maxFileSizeKB * 1024) {
      return;
    }
    try {
      const source = await fs.readFile(fsPath, 'utf8');
      const templates = extractor.extract(source, fsPath);
      if (templates.length > 0) {
        this.templatesByFile.set(fsPath, templates);
      } else {
        this.templatesByFile.delete(fsPath);
      }
      this.metaByFile.set(fsPath, { mtimeMs: stat.mtimeMs, size: stat.size });
    } catch (err) {
      console.error(`[LogLens] failed to index ${fsPath}:`, err);
    }
  }

  private createWatcher(): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(
      '**/*.{c,cc,cpp,cxx,h,hh,hpp,hxx,inl}'
    );
    const onChange = async (uri: vscode.Uri) => {
      // Only react once an initial scan established what belongs in the index;
      // new files are picked up if they pass the same include/exclude filter.
      if (!this.indexing || uri.scheme !== 'file') return;
      await this.indexing.catch(() => undefined);
      const config = getConfig();
      const known = this.metaByFile.has(uri.fsPath);
      if (!known && isExcluded(uri.fsPath)) return;
      const language = await loadCppLanguage(path.join(this.context.extensionUri.fsPath, 'dist'));
      const extractor = new LogExtractor(language, config.macros);
      try {
        await this.indexFile(uri.fsPath, extractor, config.maxFileSizeKB);
      } finally {
        extractor.dispose();
      }
      this.matcher = undefined;
      this.updateStatus();
      this.schedulePersist(
        JSON.stringify([config.macros, config.includeGlob, config.excludeGlob])
      );
    };
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);
    watcher.onDidDelete((uri) => {
      this.templatesByFile.delete(uri.fsPath);
      this.metaByFile.delete(uri.fsPath);
      this.matcher = undefined;
      this.updateStatus();
    });
    return watcher;
  }

  private updateStatus(): void {
    this.status.text = `$(search) LogLens: ${this.templateCount}`;
    this.status.tooltip = `LogLens: ${this.templateCount} log statements indexed — click to match a log line`;
  }

  private get indexUri(): vscode.Uri | undefined {
    const storage = this.context.storageUri;
    return storage && vscode.Uri.joinPath(storage, INDEX_FILE);
  }

  private async loadPersisted(configKey: string): Promise<void> {
    const uri = this.indexUri;
    if (!uri) return;
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const data = JSON.parse(Buffer.from(bytes).toString('utf8')) as PersistedIndex;
      if (data.version !== INDEX_VERSION || data.configKey !== configKey) return;
      for (const [file, meta, templates] of data.files) {
        this.metaByFile.set(file, meta);
        if (templates.length > 0) this.templatesByFile.set(file, templates);
      }
    } catch {
      // No cache yet, or unreadable — a full scan will recreate it.
    }
  }

  private schedulePersist(configKey: string): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.persist(configKey), 2000);
  }

  private async persist(configKey: string): Promise<void> {
    const uri = this.indexUri;
    if (!uri) return;
    const data: PersistedIndex = {
      version: INDEX_VERSION,
      configKey,
      files: [...this.metaByFile.entries()].map(([file, meta]) => [
        file,
        meta,
        this.templatesByFile.get(file) ?? [],
      ]),
    };
    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
      await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(data), 'utf8'));
    } catch (err) {
      console.error('[LogLens] failed to persist index:', err);
    }
  }
}

/** Cheap path-based exclusion for watcher events on files outside the initial scan. */
function isExcluded(fsPath: string): boolean {
  const normalized = fsPath.split(path.sep).join('/');
  return /\/(node_modules|\.git|build|out|dist|cmake-build-[^/]*)\//.test(normalized);
}
