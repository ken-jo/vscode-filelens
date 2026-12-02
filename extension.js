const vscode = require('vscode');
const calculator = require('filesize-calculator');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);
const MAX_COMPRESSION_BYTES = 16 * 1024 * 1024;
const COPY_HOVER_COMMAND = 'fileLens.copyHoverInfo';
const OPEN_SETTINGS_COMMAND = 'fileLens.openSettings';

let statusBarItem, config, currentInfo, requestId = 0;

function dateText(value) {
  if (!value || !Number.isFinite(value)) return 'Unavailable';
  return new Date(value).toLocaleString(undefined, { hour12: !config.use24HourFormat });
}

function rows(info) {
  const result = [
    ['File name', info.name],
    ['Size', info.prettySize],
    ['Created', dateText(info.ctime)],
    ['Modified', dateText(info.mtime)],
    ['Path', info.uri.fsPath || info.uri.toString()]
  ];
  if (config.showRawInBytes) result.splice(2, 0, ['Size in bytes', String(info.size)]);
  if (info.mimeType) result.splice(2, 0, ['Type', info.mimeType]);
  if (info.gzipSize) result.splice(2, 0, ['Gzipped', info.gzipSize]);
  if (info.brotliSize) result.splice(2, 0, ['Brotli', info.brotliSize]);
  return result;
}

function getFullInfoText(info) {
  return rows(info).map(([label, value]) => `${label}: ${value}`).join('\n');
}

async function addCompression(info, useGzip, useBrotli) {
  if ((!useGzip && !useBrotli) || info.size > MAX_COMPRESSION_BYTES) return;
  try {
    const bytes = await vscode.workspace.fs.readFile(info.uri);
    if (useGzip) info.gzipSize = calculator.addPrettySize({ size: (await gzip(bytes)).length }, config).prettySize;
    if (useBrotli) info.brotliSize = calculator.addPrettySize({ size: (await brotli(bytes)).length }, config).prettySize;
  } catch (_) { /* File metadata remains available if reading or compression fails. */ }
}

function updateTooltip(info) {
  const tooltip = new vscode.MarkdownString();
  tooltip.supportHtml = true;
  tooltip.isTrusted = { enabledCommands: [COPY_HOVER_COMMAND, OPEN_SETTINGS_COMMAND] };
  // The native hover supports VS Code codicons in allowlisted span classes.
  const iconLink = (href, title, icon) =>
    `<a href="${href}" title="${title}"><span class="codicon codicon-${icon}"></span></a>`;
  const copyLink = (title, field) => {
    const args = encodeURIComponent(JSON.stringify([info.uri.toString(), field]));
    return iconLink(`command:${COPY_HOVER_COMMAND}?${args}`, title, 'copy');
  };
  const settingsLink = iconLink(`command:${OPEN_SETTINGS_COMMAND}`, 'File Lens settings', 'gear');
  tooltip.appendMarkdown('<table width="100%"><tbody>');
  tooltip.appendMarkdown(`<tr><td><strong>File Lens</strong></td><td width="24" align="right">${copyLink('Copy all', null)}</td><td width="24" align="right">${settingsLink}</td></tr>`);
  tooltip.appendMarkdown('<tr><td colspan="3"><hr></td></tr>');
  for (const [label, value] of rows(info)) {
    // Keep long segments wrappable and treat all file metadata as literal text.
    const display = value.replace(/[\r\n]/g, ' ').replace(/\S{24}(?=\S)/gu, '$&\u200b');
    const escaped = display.replace(/[&<>|\[\]\\*_~`!:@]/g,
      character => `&#${character.charCodeAt(0)};`);
    const canCopy = label === 'File name' || label === 'Path' || config.showAdditionalCopyActions;
    const action = canCopy ? copyLink(`Copy ${label.toLowerCase()}`, label) : '';
    tooltip.appendMarkdown(`<tr><td><strong>${label}</strong><br>${escaped}</td><td colspan="2" align="right">${action}</td></tr>`);
  }
  tooltip.appendMarkdown('</tbody></table>');
  statusBarItem.tooltip = tooltip;
}

function activeUri() {
  const tabs = vscode.window.tabGroups;
  const input = tabs && tabs.activeTabGroup.activeTab && tabs.activeTabGroup.activeTab.input;
  if (input) return input.uri || input.modified;
  const editor = vscode.window.activeTextEditor;
  return editor && editor.document.uri;
}

async function loadInfo(uri) {
  if (!uri || uri.scheme === 'untitled' || uri.scheme === 'output') return undefined;
  const stat = await vscode.workspace.fs.stat(uri);
  if (!(stat.type & vscode.FileType.File)) return undefined;
  const name = path.posix.basename(uri.path);
  const info = calculator.addPrettySize({ uri, name, size: stat.size, ctime: stat.ctime, mtime: stat.mtime, absolutePath: uri.path }, config);
  try { calculator.addMimeTypeInfo(info); } catch (_) { }
  return info;
}

async function updateStatusBarItem() {
  const id = ++requestId;
  const uri = activeUri();
  try {
    const info = await loadInfo(uri);
    if (info) await addCompression(info, config.showGzipInStatusBar, config.showBrotliInStatusBar);
    if (id !== requestId) return;
    currentInfo = info;
    if (!info) { statusBarItem.hide(); return; }
    statusBarItem.text = info.prettySize;
    if (info.gzipSize) statusBarItem.text += ` | Gz: ${info.gzipSize}`;
    if (info.brotliSize) statusBarItem.text += ` | Br: ${info.brotliSize}`;
    if (config.showCreatedInStatusBar && info.ctime > 0) statusBarItem.text += ` | Created: ${new Date(info.ctime).toLocaleDateString()}`;
    updateTooltip(info);
    statusBarItem.show();
  } catch (_) {
    if (id === requestId) { currentInfo = undefined; statusBarItem.hide(); }
  }
}

function updateConfig() {
  const settings = vscode.workspace.getConfiguration('fileLens');
  config = {
    useDecimal: settings.get('useDecimal'),
    use24HourFormat: settings.get('use24HourFormat'),
    showRawInBytes: settings.get('showRawInBytes'),
    showGzip: settings.get('showGzip'),
    showBrotli: settings.get('showBrotli'),
    showGzipInStatusBar: settings.get('showGzipInStatusBar'),
    showBrotliInStatusBar: settings.get('showBrotliInStatusBar'),
    showCreatedInStatusBar: settings.get('showCreatedInStatusBar'),
    showAdditionalCopyActions: settings.get('showAdditionalCopyActions'),
    right: settings.get('displayInfoOnTheRightSideOfStatusBar')
  };
  if (statusBarItem) statusBarItem.dispose();
  statusBarItem = vscode.window.createStatusBarItem(config.right ? vscode.StatusBarAlignment.Right : vscode.StatusBarAlignment.Left, 1);
  statusBarItem.name = 'File Lens';
  statusBarItem.command = 'workbench.action.showHover';
  updateStatusBarItem();
}

async function showDetails(uri) {
  let info;
  try { info = uri ? await loadInfo(uri) : currentInfo; } catch (_) { info = undefined; }
  if (!info) { vscode.window.showInformationMessage('File Lens: No file information available.'); return; }
  info = { ...info };
  await addCompression(info, config.showGzip, config.showBrotli);
  const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const panel = vscode.window.createWebviewPanel('fileLens.details', 'File Lens', vscode.ViewColumn.Active, { enableScripts: false });
  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{color:var(--vscode-foreground);font-family:var(--vscode-font-family);padding:24px}main{max-width:600px;margin:auto;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-editorWidget-border);border-radius:8px;padding:20px}h1{font-size:1.2em;margin:0 0 18px}dl{margin:0}div{border-top:1px solid var(--vscode-panel-border);padding:10px 0}dt{font-weight:600;margin-bottom:4px}dd{margin:0;overflow-wrap:anywhere;user-select:text}</style></head><body><main><h1>File Lens</h1><dl>${rows(info).map(([label,value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></main></body></html>`;
}

async function copyInfo(uri, kind, field) {
  let info;
  try { info = await loadInfo(uri || activeUri()); } catch (_) { info = undefined; }
  if (!info) { vscode.window.showInformationMessage('File Lens: No file information available.'); return; }
  let text, label;
  if (kind === 'name') {
    text = info.name;
    label = 'File name';
  } else if (kind === 'path') {
    text = info.uri.fsPath || info.uri.toString();
    label = 'File path';
  } else if (kind === 'field') {
    if (field === 'Gzipped' || field === 'Brotli') {
      await addCompression(info, field === 'Gzipped', field === 'Brotli');
    }
    const row = rows(info).find(([key]) => key === field);
    if (!row) {
      vscode.window.showInformationMessage('File Lens: File information is no longer available.');
      return;
    }
    [label, text] = row;
  } else {
    await addCompression(info, config.showGzip, config.showBrotli);
    text = getFullInfoText(info);
    label = 'Full file information';
  }
  try {
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage(`File Lens: ${label} copied to clipboard.`);
  } catch (_) {
    vscode.window.showInformationMessage('File Lens: Could not write to the clipboard.');
  }
}

function copyFileName(uri) { return copyInfo(uri, 'name'); }
function copyFilePath(uri) { return copyInfo(uri, 'path'); }
function copyFullInfo(uri) { return copyInfo(uri, 'full'); }

function copyHoverInfo(uriText, field) {
  if (typeof uriText !== 'string' || (field !== null && typeof field !== 'string')) return;
  let uri;
  try { uri = vscode.Uri.parse(uriText, true); } catch (_) { return; }
  return copyInfo(uri, field === null ? 'full' : 'field', field);
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('fileLens.showDetails', showDetails),
    vscode.commands.registerCommand('fileLens.copyFileName', copyFileName),
    vscode.commands.registerCommand('fileLens.copyFilePath', copyFilePath),
    vscode.commands.registerCommand('fileLens.copyFullInfo', copyFullInfo),
    vscode.commands.registerCommand(COPY_HOVER_COMMAND, copyHoverInfo),
    vscode.commands.registerCommand(OPEN_SETTINGS_COMMAND, () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:ken-jo.file-lens')),
    vscode.workspace.onDidSaveTextDocument(updateStatusBarItem),
    vscode.workspace.onDidChangeConfiguration(updateConfig),
    vscode.window.onDidChangeActiveTextEditor(updateStatusBarItem),
    vscode.window.tabGroups.onDidChangeTabs(updateStatusBarItem),
    vscode.window.tabGroups.onDidChangeTabGroups(updateStatusBarItem)
  );
  updateConfig();
}
function deactivate() { ++requestId; if (statusBarItem) statusBarItem.dispose(); }
module.exports = { activate, deactivate };
