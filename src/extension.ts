import * as vscode from 'vscode';
import { getConfig } from './vscode/config';
import { findLogSource } from './vscode/findLogSource';
import { IndexController } from './vscode/indexController';

export function activate(context: vscode.ExtensionContext): void {
  const controller = new IndexController(context);
  context.subscriptions.push(controller);

  context.subscriptions.push(
    vscode.commands.registerCommand('loglens.findLogSource', () => findLogSource(controller)),
    vscode.commands.registerCommand('loglens.rebuildIndex', async () => {
      await controller.rebuild();
      void vscode.window.showInformationMessage(
        `LogLens: index rebuilt — ${controller.templateCount} log statements.`
      );
    })
  );

  if (getConfig().indexOnStartup && vscode.workspace.workspaceFolders?.length) {
    controller.ensureIndexed().catch((err) => console.error('[LogLens] indexing failed:', err));
  }
}

export function deactivate(): void {}
