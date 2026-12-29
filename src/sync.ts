export interface Subject { id: number; title: string }
export interface NoteSummary { id: number; subject_id: number; updated_at: string }
export interface Note extends NoteSummary { title: string; content: string }
export interface Client {
  subjects(): Promise<Subject[]>;
  notes(subjectId: number): Promise<NoteSummary[]>;
  note(id: number): Promise<Note>;
  image(path: string): Promise<ArrayBuffer>;
}
export interface Vault {
  read(path: string): Promise<string | null>;
  exists(path: string): boolean;
  // Must compare the current content again immediately before writing.
  write(path: string, content: string, expected: string | null): Promise<void>;
  rename(path: string, target: string): Promise<void>;
  image(path: string, content: ArrayBuffer): Promise<void>;
}
export interface Entry {
  path: string;
  hash: string;
  updatedAt: string;
  subjectTitle: string;
  images: string[];
  filenameVersion?: 2;
}
export interface SyncState { entries: Record<string, Entry> }
export interface Result { updated: number; unchanged: number; conflicts: string[]; errors: string[] }
export interface ApiKeySettings { apiKey?: string; apiKeyServer?: string }
export interface HttpRequest { url: string; method: 'GET'; headers?: Record<string, string> }
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  readonly json: unknown;
  readonly arrayBuffer: ArrayBuffer;
}
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

export class AuthError extends Error {
  constructor(readonly status: 401 | 403, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export function serverUrl(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Use the Scio base address, such as https://scio.example.ts.net (without /api).');
  }
  return url.origin;
}

export function targetFolder(value: string): string {
  const parts = value.trim().split('/');
  // eslint-disable-next-line no-control-regex -- Reject control characters in user-provided vault paths.
  if (parts.some(part => !part || part.startsWith('.') || /[\\:*?"<>|\u0000-\u001f]/.test(part) || part.trim() !== part)) {
    throw new Error('Choose a vault folder such as Scio or Learning/Scio; hidden and parent folders are not allowed.');
  }
  return parts.join('/');
}

function filename(value: string): string {
  // eslint-disable-next-line no-control-regex -- Strip filesystem control characters and Obsidian link delimiters.
  return value.replace(/[\\/:*?"<>|#[\]^\u0000-\u001f]/g, '-').replace(/\s+/g, ' ')
    .trim().replace(/^\.+|[. ]+$/g, '').slice(0, 80).trim() || 'Untitled';
}

function relativeLink(notePath: string, assetPath: string): string {
  const parent = notePath.split('/').slice(0, -1);
  const target = assetPath.split('/');
  while (parent.length && target.length && parent[0] === target[0]) {
    parent.shift();
    target.shift();
  }
  return [...parent.map(() => '..'), ...target].map(part => encodeURIComponent(part)).join('/');
}

export async function digest(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function redactSecret(message: string, secret?: unknown): string {
  return typeof secret === 'string' && secret ? message.split(secret).join('[redacted]') : message;
}

export function validateApiKey(value: string): string {
  const trimmed = value.replace(/^ +| +$/g, '');
  if (!trimmed) return '';
  if (!PRINTABLE_ASCII.test(trimmed)) {
    throw new Error('Scio API key must use printable ASCII characters without spaces or line breaks.');
  }
  return trimmed;
}

export function hasSavedApiKey(settings: ApiKeySettings, server: string): boolean {
  if (!server.trim()) return false;
  try {
    const normalized = serverUrl(server);
    return typeof settings.apiKey === 'string' && settings.apiKey.length > 0 && settings.apiKeyServer === normalized;
  } catch {
    return false;
  }
}

export function resolveApiKey(settings: ApiKeySettings, server: string): string | undefined {
  const normalized = serverUrl(server);
  if (typeof settings.apiKey !== 'string' || !settings.apiKey) return undefined;
  if (typeof settings.apiKeyServer !== 'string' || settings.apiKeyServer !== normalized) return undefined;
  if (!PRINTABLE_ASCII.test(settings.apiKey)) {
    throw new Error('Saved Scio API key is invalid. Re-enter or remove it in Settings → Scio Notes.');
  }
  return settings.apiKey;
}

export function updateApiKeySettings(
  current: ApiKeySettings,
  nextServer: string,
  enteredApiKey: string,
): { apiKey: string; apiKeyServer: string } {
  const normalized = serverUrl(nextServer);
  const validated = validateApiKey(enteredApiKey);
  if (validated) return { apiKey: validated, apiKeyServer: normalized };
  const existing = resolveApiKey(current, normalized);
  return existing ? { apiKey: existing, apiKeyServer: normalized } : { apiKey: '', apiKeyServer: '' };
}

export function scioRequestUrl(server: string, path: string): string {
  const origin = serverUrl(server);
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('Refused to request a path outside the configured Scio server.');
  }
  const url = new URL(path, origin);
  if (url.origin !== origin) {
    throw new Error('Refused to request a path outside the configured Scio server.');
  }
  return url.toString();
}

export function authHeaders(apiKey?: string): Record<string, string> | undefined {
  if (!apiKey) return undefined;
  if (!PRINTABLE_ASCII.test(apiKey)) {
    throw new Error('Saved Scio API key is invalid. Re-enter or remove it in Settings → Scio Notes.');
  }
  return { Authorization: `Bearer ${apiKey}` };
}

export function httpStatusError(status: number, hasApiKey: boolean): Error {
  if (status === 401) {
    return new AuthError(401, hasApiKey
      ? 'Scio rejected the saved API key (HTTP 401). Update or remove it in Settings → Scio Notes.'
      : 'Scio requires an API key (HTTP 401). Add a read-only API key in Settings → Scio Notes.');
  }
  if (status === 403) {
    return new AuthError(403, hasApiKey
      ? 'Your Scio API key lacks read permission for notes (HTTP 403). Check its permissions in Scio or update it in Settings → Scio Notes.'
      : 'Scio denied read access to notes (HTTP 403). Add a read-only API key in Settings → Scio Notes or check server permissions.');
  }
  return new Error(`Scio returned HTTP ${status}. Check the address and connection.`);
}

export async function scioGet(
  transport: HttpTransport,
  server: string,
  path: string,
  apiKey?: string,
): Promise<HttpResponse> {
  const url = scioRequestUrl(server, path);
  const headers = authHeaders(apiKey);
  const request: HttpRequest = headers ? { url, method: 'GET', headers } : { url, method: 'GET' };
  let response: HttpResponse;
  try {
    response = await transport(request);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new Error(`Unable to read Scio: ${redactSecret(errorMessage(error), apiKey)}`);
  }
  if (response.status !== 200) {
    const statusError = httpStatusError(response.status, Boolean(apiKey));
    if (statusError instanceof AuthError) throw statusError;
    throw new Error(`Unable to read Scio: ${statusError.message}`);
  }
  return response;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function identity(value: unknown): value is Record<string, unknown> & { id: number } {
  return object(value) && Number.isSafeInteger(value.id) && (value.id as number) > 0;
}
function isSubject(value: unknown): value is Subject {
  return identity(value) && typeof value.title === 'string';
}
function isSummary(value: unknown): value is NoteSummary {
  return identity(value) && Number.isSafeInteger(value.subject_id) && typeof value.updated_at === 'string';
}
function isNote(value: unknown): value is Note {
  return isSummary(value) && object(value) && typeof value.title === 'string' && typeof value.content === 'string';
}
function checked<T>(value: unknown, guard: (value: unknown) => value is T): T {
  if (!guard(value)) throw new Error('Unexpected Scio response. Check the server address and Scio version.');
  return value;
}

export class ScioClient implements Client {
  private server: string;
  constructor(server: string, private transport: HttpTransport, private apiKey?: string) {
    this.server = serverUrl(server);
  }
  private get(path: string) {
    return scioGet(this.transport, this.server, path, this.apiKey);
  }
  async subjects() {
    return checked((await this.get('/api/subjects')).json,
      (value): value is Subject[] => Array.isArray(value) && value.every(isSubject));
  }
  async notes(subjectId: number) {
    return checked((await this.get(`/api/subjects/${subjectId}/lectures`)).json,
      (value): value is NoteSummary[] => Array.isArray(value) && value.every(isSummary) && value.every(note => note.subject_id === subjectId));
  }
  async note(id: number) {
    return checked((await this.get(`/api/lectures/${id}`)).json, isNote);
  }
  async image(path: string) {
    const response = await this.get(path);
    const type = Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? '';
    if (!/^image\/(png|jpeg|gif|webp)(;|$)/i.test(type)) throw new Error('Scio returned an invalid image response.');
    return response.arrayBuffer;
  }
}

export async function syncNotes(options: {
  server: string; folder: string; client: Client; vault: Vault; state: SyncState;
  save: () => Promise<void>; cancelled?: () => boolean;
}): Promise<Result> {
  const { client, vault, state, save } = options;
  const server = serverUrl(options.server);
  const root = targetFolder(options.folder);
  const result: Result = { updated: 0, unchanged: 0, conflicts: [], errors: [] };
  const check = () => { if (options.cancelled?.()) throw new Error('Sync stopped.'); };
  const subjects = await client.subjects();
  for (const subject of subjects) {
    check();
    let notes: NoteSummary[];
    try { notes = await client.notes(subject.id); }
    catch (error) {
      if (error instanceof AuthError) throw error;
      result.errors.push(`${subject.title}: ${errorMessage(error)}`);
      continue;
    }
    for (const summary of notes) {
      check();
      try {
        const previous = state.entries[String(summary.id)];
        const current = previous ? await vault.read(previous.path) : null;
        if (previous && current !== null && await digest(current) !== previous.hash) {
          result.conflicts.push(previous.path);
          continue;
        }
        let renamed = false;
        if (previous && previous.filenameVersion !== 2) {
          // Migrate the old generated suffix once; leave custom filenames alone.
          const suffix = ` (${summary.id}).md`;
          const target = previous.path.endsWith(suffix) ? `${previous.path.slice(0, -suffix.length)}.md` : previous.path;
          if (target !== previous.path && !vault.exists(target)) {
            check();
            if (current !== null) await vault.rename(previous.path, target);
            previous.path = target;
            renamed = current !== null;
          }
          previous.filenameVersion = 2;
          await save();
        }
        if (previous && current !== null && previous.updatedAt === summary.updated_at && previous.subjectTitle === subject.title &&
            previous.images.every(path => vault.exists(path))) {
          if (renamed) result.updated++;
          else result.unchanged++;
          continue;
        }
        const note = await client.note(summary.id);
        if (note.id !== summary.id || note.subject_id !== subject.id) throw new Error('Unexpected note identity from Scio.');
        const base = `${root}/${filename(subject.title)} (${subject.id})/${filename(note.title)}`;
        const path = previous?.path ?? (vault.exists(`${base}.md`) ? `${base} (${note.id}).md` : `${base}.md`);
        // Never adopt/overwrite an existing file without a saved baseline, even after a crash.
        if (!previous && vault.exists(path)) {
          result.conflicts.push(path);
          continue;
        }
        // Restrict downloads to Scio's immutable image endpoints, including absolute URLs.
        const imagePattern = /(?:https?:\/\/[^\s<>"'()]+)?\/api\/lectures\/\d+\/images\/[0-9a-f]{32}\.(?:png|jpg|gif|webp)\b/g;
        const replacements = new Map<string, string>();
        const images: string[] = [];
        for (const match of note.content.matchAll(imagePattern)) {
          const original = match[0];
          if (replacements.has(original)) continue;
          const url = new URL(original, server);
          if (url.origin !== server) continue;
          const imagePath = `${root}/attachments/${url.pathname.split('/').slice(3).join('-')}`;
          if (!vault.exists(imagePath)) {
            const data = await client.image(url.pathname);
            check();
            await vault.image(imagePath, data);
          }
          images.push(imagePath);
          replacements.set(original, relativeLink(path, imagePath));
        }
        const body = note.content.replace(imagePattern, original => replacements.get(original) ?? original);
        const content = [
          '---', `scio_source: ${JSON.stringify(server)}`, `scio_lecture_id: ${note.id}`,
          `scio_subject_id: ${subject.id}`, `scio_subject: ${JSON.stringify(subject.title)}`,
          `scio_title: ${JSON.stringify(note.title)}`, `scio_updated_at: ${JSON.stringify(note.updated_at)}`,
          '---', '', `# ${note.title.replace(/[\r\n]/g, ' ')}`, '', body, '',
        ].join('\n');
        const hash = await digest(content);
        check();
        await vault.write(path, content, current);
        state.entries[String(note.id)] = { path, hash, updatedAt: note.updated_at, subjectTitle: subject.title, images, filenameVersion: 2 };
        // Keep successful progress if a later note or image cannot be downloaded.
        await save();
        result.updated++;
      } catch (error) {
        if (error instanceof AuthError) throw error;
        result.errors.push(`Note ${summary.id}: ${errorMessage(error)}`);
      }
    }
  }
  return result;
}
