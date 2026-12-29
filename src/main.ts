import { App, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile, TFolder, requestUrl } from 'obsidian';
import {
  HttpRequest, HttpResponse, ScioClient, SyncState, Vault,
  errorMessage, hasSavedApiKey, redactSecret, resolveApiKey, serverUrl, syncNotes, targetFolder, updateApiKeySettings,
} from './sync';

interface Settings {
  server: string;
  folder: string;
  syncOnOpen: boolean;
  intervalMinutes: number;
  apiKey: string;
  apiKeyServer: string;
}
interface Data {
  settings: Settings;
  sources: Record<string, SyncState>;
  lastSuccess: string;
  status: string;
  details: string[];
}
const defaults: Settings = { server: '', folder: 'Scio', syncOnOpen: true, intervalMinutes: 5, apiKey: '', apiKeyServer: '' };

async function obsidianTransport(request: HttpRequest): Promise<HttpResponse> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      requestUrl({ ...request, throw: false }),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Scio did not respond within 30 seconds. Check Tailscale and the server address.')), 30_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

class ObsidianVault implements Vault {
  constructor(private app: App) {}
  async read(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file && !(file instanceof TFile)) throw new Error(`A folder occupies ${path}.`);
    return file instanceof TFile ? this.app.vault.read(file) : null;
  }
  exists(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFolder) throw new Error(`A folder occupies the file ${path}.`);
    return file !== null;
  }
  private async parent(path: string) {
    const parts = path.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      const existing = this.app.vault.getAbstractFileByPath(folder);
      if (existing && !(existing instanceof TFolder)) throw new Error(`A file occupies the folder ${folder}.`);
      if (!existing) await this.app.vault.createFolder(folder);
    }
  }
  async write(path: string, content: string, expected: string | null) {
    await this.parent(path);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (expected === null) {
      if (file) throw new Error(`File already exists; kept local copy: ${path}`);
      await this.app.vault.create(path, content);
    } else {
      if (!(file instanceof TFile)) throw new Error(`File moved during sync; try again: ${path}`);
      await this.app.vault.process(file, current => {
        if (current !== expected) throw new Error(`File changed during sync; kept local copy: ${path}`);
        return content;
      });
    }
  }
  async image(path: string, content: ArrayBuffer) {
    await this.parent(path);
    if (!this.exists(path)) await this.app.vault.createBinary(path, content);
  }
  async rename(path: string, target: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`File moved during sync; try again: ${path}`);
    if (this.app.vault.getAbstractFileByPath(target)) throw new Error(`File already exists; kept local copy: ${target}`);
    await this.app.fileManager.renameFile(file, target);
  }
}

class StatusModal extends Modal {
  constructor(app: App, private plugin: ScioNotes) { super(app); }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h2', { text: 'Scio sync status' });
    this.plugin.renderStatus(contentEl);
  }
  onClose() { this.contentEl.empty(); }
}

export default class ScioNotes extends Plugin {
  data!: Data;
  syncing = false;
  private stopped = false;
  private lastAttempt = 0;
  private statusBar!: HTMLElement;

  async onload() {
    const stored = await this.loadData() as Partial<Data> | null;
    this.data = {
      settings: { ...defaults, ...stored?.settings }, sources: stored?.sources ?? {},
      lastSuccess: stored?.lastSuccess ?? '', status: stored?.status ?? 'Not synced yet.', details: stored?.details ?? [],
    };
    this.statusBar = this.addStatusBarItem();
    this.statusBar.setText('Scio: ready');
    this.addRibbonIcon('refresh-cw', 'Sync Scio notes', () => { void this.sync(true); });
    this.addCommand({ id: 'sync-notes', name: 'Sync notes now', callback: () => { void this.sync(true); } });
    this.addCommand({ id: 'sync-status', name: 'Show sync status', callback: () => new StatusModal(this.app, this).open() });
    this.addSettingTab(new ScioSettings(this.app, this));
    // Track note renames made inside Obsidian instead of recreating the old file.
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      let changed = false;
      for (const state of Object.values(this.data.sources)) {
        for (const entry of Object.values(state.entries)) {
          if (entry.path === oldPath || entry.path.startsWith(`${oldPath}/`)) {
            entry.path = file.path + entry.path.slice(oldPath.length);
            changed = true;
          }
          entry.images = entry.images.map(path => {
            if (path !== oldPath && !path.startsWith(`${oldPath}/`)) return path;
            changed = true;
            return file.path + path.slice(oldPath.length);
          });
        }
      }
      if (changed) void this.saveData(this.data).catch(error => new Notice(`Scio could not save the renamed path: ${errorMessage(error)}`));
    }));
    this.registerInterval(window.setInterval(() => {
      const minutes = this.data.settings.intervalMinutes;
      if (minutes > 0 && Date.now() - this.lastAttempt >= minutes * 60_000 && !activeDocument.hidden) void this.sync(false);
    }, 30_000));
    this.registerDomEvent(activeDocument, 'visibilitychange', () => {
      if (!activeDocument.hidden && this.data.settings.syncOnOpen && Date.now() - this.lastAttempt > 30_000) void this.sync(false);
    });
    this.app.workspace.onLayoutReady(() => {
      if (!this.stopped && this.data.settings.syncOnOpen) void this.sync(false);
    });
  }

  onunload() { this.stopped = true; }

  renderStatus(element: HTMLElement) {
    element.createEl('p', { text: this.syncing ? 'Sync in progress…' : this.data.status });
    element.createEl('p', { text: `Last complete sync: ${this.data.lastSuccess ? new Date(this.data.lastSuccess).toLocaleString() : 'Never'}` });
    if (this.data.details.length) {
      const list = element.createEl('ul');
      for (const detail of this.data.details) list.createEl('li', { text: detail });
      element.createEl('p', { text: 'Local edits are kept. To import a fresh copy, first copy your edited note outside the Scio folder, then delete the imported file and sync again. Files deleted in Scio are kept in your vault.' });
    }
  }

  async sync(manual: boolean) {
    if (this.stopped || this.syncing) {
      if (manual) new Notice('A Scio sync is already running.');
      return;
    }
    if (!this.data.settings.server) {
      if (manual) new Notice('Set your Scio address in Settings → Scio Notes first.');
      return;
    }
    this.syncing = true;
    this.lastAttempt = Date.now();
    this.statusBar.setText('Scio: syncing…');
    try {
      const server = serverUrl(this.data.settings.server);
      const folder = targetFolder(this.data.settings.folder);
      const apiKey = resolveApiKey(this.data.settings, server);
      const key = JSON.stringify([server, folder]);
      const state = this.data.sources[key] ??= { entries: {} };
      const result = await syncNotes({
        server, folder, client: new ScioClient(server, obsidianTransport, apiKey), vault: new ObsidianVault(this.app), state,
        save: () => this.saveData(this.data), cancelled: () => this.stopped,
      });
      this.data.status = `${result.updated} updated, ${result.unchanged} unchanged, ${result.conflicts.length} local edits skipped, ${result.errors.length} errors.`;
      this.data.details = [...result.conflicts.map(path => `Local edits kept: ${path}`), ...result.errors];
      if (!result.errors.length && !result.conflicts.length) this.data.lastSuccess = new Date().toISOString();
      await this.saveData(this.data);
      if (!this.stopped && (manual || this.data.details.length)) {
        new Notice(`Scio: ${this.data.status}${this.data.details.length ? ' Open “Scio Notes: Show sync status” for details.' : ''}`, 10_000);
        if (manual && this.data.details.length) new StatusModal(this.app, this).open();
      }
    } catch (error) {
      const message = redactSecret(errorMessage(error), this.data.settings.apiKey);
      this.data.status = 'Sync incomplete. Your existing vault notes are kept.';
      this.data.details = [message];
      if (!this.stopped) new Notice(`Scio: ${message}`, 10_000);
      try { await this.saveData(this.data); }
      catch (saveError) { if (!this.stopped) new Notice(`Scio could not save sync status: ${redactSecret(errorMessage(saveError), this.data.settings.apiKey)}`); }
    } finally {
      this.syncing = false;
      if (!this.stopped) this.statusBar.setText(this.data.details.length ? 'Scio: needs attention' : 'Scio: up to date');
    }
  }
}

class ScioSettings extends PluginSettingTab {
  constructor(app: App, private plugin: ScioNotes) { super(app, plugin); }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName('Connection and sync').setHeading();
    containerEl.createEl('p', { text: 'One-way sync for offline reading. Scio remains the source; nothing is uploaded. Connect Tailscale on this device before syncing.' });
    const settings = { ...this.plugin.data.settings };
    let interval = String(settings.intervalMinutes);
    let apiKeyInput = '';
    const savedKey = hasSavedApiKey(this.plugin.data.settings, settings.server);
    new Setting(containerEl).setName('Scio address').setDesc('Base address including http:// or https://, without /api.').addText(text => {
      text.setPlaceholder('https://scio.example.ts.net').setValue(settings.server).onChange(value => { settings.server = value; });
    });
    const apiKeySetting = new Setting(containerEl)
      .setName('Scio API key')
      .setDesc(savedKey
        ? 'Optional read-only API key from Scio. An API key is saved for this address; leave empty to keep it.'
        : 'Optional read-only API key from Scio. Leave empty if your server does not require authentication.')
      .addText(text => {
        text.inputEl.type = 'password';
        text.inputEl.autocomplete = 'off';
        text.inputEl.spellcheck = false;
        text.setPlaceholder(savedKey ? 'API key saved for this address; leave empty to keep it.' : 'Optional read-only API key')
          .setValue('')
          .onChange(value => { apiKeyInput = value; });
      });
    if (savedKey || (typeof this.plugin.data.settings.apiKey === 'string' && this.plugin.data.settings.apiKey.length > 0)) {
      apiKeySetting.addButton(button => button.setButtonText('Remove key').onClick(async () => {
        if (this.plugin.syncing) { new Notice('Wait for the current sync to finish before changing settings.'); return; }
        try {
          this.plugin.data.settings.apiKey = '';
          this.plugin.data.settings.apiKeyServer = '';
          await this.plugin.saveData(this.plugin.data);
          new Notice('Saved Scio API key removed.');
          this.display();
        } catch (error) { new Notice(redactSecret(errorMessage(error), this.plugin.data.settings.apiKey), 10_000); }
      }));
    }
    new Setting(containerEl).setName('Vault folder').setDesc('New imports are grouped by subject. Existing filenames stay stable when Scio titles change.').addText(text => {
      text.setValue(settings.folder).onChange(value => { settings.folder = value; });
    });
    new Setting(containerEl).setName('Sync on open and resume').addToggle(toggle => {
      toggle.setValue(settings.syncOnOpen).onChange(value => { settings.syncOnOpen = value; });
    });
    new Setting(containerEl).setName('Sync interval in minutes').setDesc('1–60 while Obsidian is active. Set 0 to disable periodic sync.').addText(text => {
      text.inputEl.type = 'number';
      text.inputEl.min = '0';
      text.inputEl.max = '60';
      text.setValue(interval).onChange(value => { interval = value; });
    });
    new Setting(containerEl).addButton(button => button.setButtonText('Save settings and sync').setCta().onClick(async () => {
      if (this.plugin.syncing) { new Notice('Wait for the current sync to finish before changing settings.'); return; }
      try {
        const server = serverUrl(settings.server);
        const folder = targetFolder(settings.folder);
        const minutes = Number(interval);
        if (!interval.trim() || !Number.isInteger(minutes) || minutes < 0 || minutes > 60) throw new Error('Enter a sync interval from 0 to 60 minutes.');
        const auth = updateApiKeySettings(this.plugin.data.settings, server, apiKeyInput);
        this.plugin.data.settings = { ...settings, server, folder, intervalMinutes: minutes, ...auth };
        await this.plugin.saveData(this.plugin.data);
        await this.plugin.sync(true);
        this.display();
      } catch (error) {
        const message = redactSecret(redactSecret(errorMessage(error), apiKeyInput.trim()), this.plugin.data.settings.apiKey);
        new Notice(message, 10_000);
      }
    }));
    new Setting(containerEl).addButton(button => button.setButtonText('Sync now').onClick(async () => {
      await this.plugin.sync(true);
      this.display();
    }));
    this.plugin.renderStatus(containerEl);
  }
}
