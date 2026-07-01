import * as vscode from 'vscode';
import type { MatchResult } from '../core/types';
import type { IndexController } from './indexController';

/** Above this score with a clear lead over #2, jump straight to the source. */
const CONFIDENT_SCORE = 0.75;
const CONFIDENT_LEAD = 0.15;

/**
 * "LogLens: Find Source for Log Line" — takes the selection (or prompts,
 * prefilled with the current line), matches it against the index, and either
 * jumps straight to a confident match or shows a ranked candidate list.
 */
export async function findLogSource(controller: IndexController): Promise<void> {
  const input = await getInput();
  if (!input) return;

  const results = await controller.match(input);
  if (results.length === 0) {
    void vscode.window.showInformationMessage(
      'LogLens: no matching log statement found. Check loglens.logMacros covers your log macros, or rebuild the index.'
    );
    return;
  }

  const [best, second] = results;
  if (best.score >= CONFIDENT_SCORE && (!second || best.score - second.score >= CONFIDENT_LEAD)) {
    await openResult(best);
    return;
  }

  const picked = await vscode.window.showQuickPick(
    results.map((r) => ({
      label: `$(file-code) ${vscode.workspace.asRelativePath(r.template.file)}:${r.template.line + 1}`,
      description: `${Math.round(r.score * 100)}%  ·  ${r.template.macro}`,
      detail: r.template.format.replace(/\s+/g, ' ').trim(),
      result: r,
    })),
    {
      placeHolder: `${results.length} candidate log statements — best match first`,
      matchOnDetail: true,
    }
  );
  if (picked) {
    await openResult(picked.result);
  }
}

async function getInput(): Promise<string | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor && !editor.selection.isEmpty) {
    return editor.document.getText(editor.selection).trim();
  }
  const currentLine = editor?.document.lineAt(editor.selection.active.line).text.trim();
  const value = await vscode.window.showInputBox({
    prompt: 'Paste a runtime log line to locate its source',
    value: currentLine,
    ignoreFocusOut: true,
  });
  return value?.trim() || undefined;
}

async function openResult(result: MatchResult): Promise<void> {
  const { file, line, col } = result.template;
  const position = new vscode.Position(line, col);
  await vscode.window.showTextDocument(vscode.Uri.file(file), {
    selection: new vscode.Range(position, position),
  });
}
