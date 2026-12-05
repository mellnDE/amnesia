import type {
  NotificationDTO,
  UserLiveEvent,
  CourseProgressItem,
  ExerciseRunDTO,
  LearnStatsDTO,
  PracticeAnswerDTO,
  PracticeAnswerInput,
  PracticeItemDTO,
  TutorInput,
  CourseSummaryDTO,
  ModuleAdminDTO,
  ModuleAdminPatch,
  ModuleInfo,
  ModuleInstallResult,
  ModuleTrustedKeyDTO,
  OcrStatusDTO,
  CourseTargetDTO,
  CourseTargetInput,
  CourseMapDTO,
  CourseLinkInput,
  CourseAreaColor,
  CourseAreaDTO,
  CourseProgressPut,
  EffectiveAccessDTO,
  GroupConnectionAccessDTO,
  GroupModelAccessDTO,
  GroupPolicyDTO,
  GroupPolicyPatch,
  AiScheduleDTO,
  AiScheduleCreateInput,
  AiSchedulePatch,
  AiScheduleRunDTO,
  AiScheduleToolCatalog,
  AiChatQueueState,
  AiGoalDTO,
  AiGoalPatch,
  AiGoalSet,
  AiQueueAdd,
  AiQueuedMessageDTO,
  AiAppDTO,
  AiAppCreateInput,
  AiAppPatch,
  AiAppCategoryDTO,
  AiAppOrderInput,
  TaskListDTO,
  TaskSort,
  TaskStatusFilter,
  AiContextQuery,
  AiContextUsage,
  AiFeedback,
  AiFeedbackInput,
  LocalGraphDTO,
  VaultGraphDTO,
  MentionLinkResultDTO,
  UnlinkedMentionsDTO,
  SimilarNotesDTO,
  EmbeddingStatusDTO,
  EmbeddingModelOption,
  AiComfyWorkflowDTO,
  NoteAliasDTO,
  NoteOutlineDTO,
  AiGeneratedImage,
  AiImageAsk,
  AiImageEvent,
  AiImageGalleryPage,
  AiImageRequestInput,
  VaultUniverse,
  AiUsageStats,
  AiOwnUsageStats,
  UserConnectionType,
  ClaudeCodeStatus,
  CreateInviteInput,
  InviteDTO,
  InviteInfo,
  UpdateInviteInput,
  GeoPlaceDTO,
  WeatherDTO,
  RecentFileDTO,
  ArchiveLock,
  BaseFileDTO,
  OverviewDTO,
  OverviewSection,
  PropertyType,
  BookmarkItem,
  BookmarkOp,
  VaultGroupDTO,
  VaultIconId,
  VaultLayout,
  VaultSearchResult,
  VaultSort,
  AuthResult,
  GroupDTO,
  LinkedGroupDTO,
  PresenceState,
  ProtectionDTO,
  ShareCodeDTO,
  CreateUserInput,
  ExportQuery,
  FileVersionDTO,
  LinkInfo,
  MemberRole,
  SearchHit,
  ServerInfo,
  ServerSettings,
  ServerSettingsInput,
  SessionDTO,
  TagInfo,
  TreeEntry,
  UpdateUserInput,
  UserDTO,
  UserSummary,
  VaultDTO,
  VaultMemberDTO,
  UserSettings,
  UserSettingsPatch,
  VaultSettings,
  VaultSettingsPatch,
  VaultStatsDTO,
  AiAttachment,
  AiChatDTO,
  AiChatSummary,
  AiChatSearchHit,
  AiVaultChat,
  AiClientConfig,
  AiConnectionDTO,
  AiConnectionInput,
  AiConnectionPatch,
  AiFolderDTO,
  AiFolderSettings,
  AiMemoryDTO,
  AiHelperDTO,
  AiHelperInput,
  AiMemoryCategory,
  AiMemoryCategoryDTO,
  AiMessageDTO,
  AiMessageExtra,
  AiModelDTO,
  AiModelPatch,
  AiParams,
  AiPresetDTO,
  AiPresetInput,
  AiServerSettings,
  AiServerSettingsPatch,
  AiTaskModelStatus,
  AiEffort,
  AiMcpPromptEntry,
  AiMcpResourceInfo,
  AiMcpServerDTO,
  AiMcpServerInput,
  AiMcpTestResult,
  AiMcpToolInfo,
  AiMcpToolPolicy,
  AiChatFiles,
  AiFilePreview,
  AiMcpUserServer,
  AiSkillAdminDTO,
  AiSkillDetail,
  AiSkillDTO,
  AiSkillImportResult,
  AiSkillPatch,
  AiStreamEvent,
  AiNoteContextInput,
  AiTransformEvent,
  AiTransformInput,
  AiToolDecision,
  AiToolGrantDTO,
} from '@vault/shared';
import { createSseParser, t } from '@vault/shared';
import type { AiChatMemoryMode, AiLibraryFolder, AiLiveEvent, TableWidths, VaultTables } from '@vault/shared';
import type { AiFolderKnowledgeAdd, AiFolderKnowledgeDTO, AiKnowledgeVaultPick, AiNotePick, AiNoteRef } from '@vault/shared';
import type { AiDailyReviewDTO, AiDailyReviewState, AiReviewInsertInput, AiReviewSince } from '@vault/shared';
import type { InvalidNameEntry } from '@vault/shared';
import type { AdminScheduleDTO, AdminScheduleRunDTO, AuditEntryDTO, AuditFilter } from '@vault/shared';
import type { AiLibraryChatRef, AiLibraryFile, AiLibraryPage, AiLibraryQuery, AiLibraryUsage } from '@vault/shared';
import type { AiRouteResult, UiDataResult, UiDataSource } from '@vault/shared';
import type { AiAppAskInfo, AiAppAskInput, AiAppAskResult, AiAppAskTarget, AppAskTier } from '@vault/shared';
import type { AiImportJob, AiImportPreview, AiImportStartInput } from '@vault/shared';
import type { AiChatForks } from '@vault/shared';
import type { AiChatSharesInput, AiFolderSharesInput, AiSharedDTO, AiSharesDTO, AiShareTargets } from '@vault/shared';
import type { LinkPreviewDTO, ProfileModuleKey, VaultProfileV1 } from '@vault/shared';

/** An entry of the vault trash (2.18.2, Q-24). */
export interface TrashItemDTO {
  /** Name in ".trash" – the key for restoring. */
  name: string;
  /** Path before the delete. */
  path: string;
  type: 'file' | 'folder';
  deletedAt: string;
  by: string | null;
  /** Files inside (folders), 1 for a file. */
  files: number;
  /** Newest version id of each note in it: the same notes in "deleted files" (history) are this entry. */
  versionIds: number[];
}

/** Query parameters of the audit filters (2.25, E7). */
function auditQuery(f: AuditFilter): Record<string, string | undefined> {
  return { area: f.area, user: f.user, from: f.from, to: f.to, q: f.q };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    // The server answers in German; the client shows the message in the interface language.
    super(t(message));
  }
}

/** Status of an ApiError when no answer came at all (network down, server stopped, CORS): code 'offline'. */
export const OFFLINE_STATUS = 0;

/** True for "the server could not be reached" (no HTTP answer), as opposed to an error the server answered with. */
export const isOffline = (e: unknown): boolean => e instanceof ApiError && e.status === OFFLINE_STATUS;

/**
 * Runs a fetch; a failure without an HTTP answer ("Failed to fetch", "Load failed", "NetworkError …" – raw, English
 * and different per browser) becomes ApiError(0, 'offline', "Server nicht erreichbar") (Q-71 c). Aborts stay aborts.
 */
async function reach(url: string, init: RequestInit): Promise<Response> {
  // Only fetch itself: building the request (JSON.stringify, headers) fails before and keeps its own error.
  try {
    return await fetch(url, init);
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError') throw e;
    throw new ApiError(OFFLINE_STATUS, 'offline', 'Server nicht erreichbar');
  }
}

export interface ApiClientOptions {
  /** Server origin, e.g. "http://192.168.1.10:5141". Empty string = same origin (web client served by the server). */
  baseUrl: string;
  /**
   * Bearer token (native apps). When null, the httpOnly session cookie is used (browser, same origin).
   */
  token?: string | null;
  onUnauthorized?: () => void;
}

export interface VaultPermissions {
  write: boolean;
  settings: boolean;
  share: boolean;
  delete: boolean;
}

/**
 * Normalizes user input like "192.168.1.10", "nas:5141" or "https://notes.example.com".
 * Without an explicit scheme the default port 5141 is assumed.
 */
export function normalizeServerUrl(input: string, defaultPort = 5141): string {
  let s = input.trim().replace(/\/+$/, '');
  if (!s) return '';
  const hadScheme = /^https?:\/\//i.test(s);
  if (!hadScheme) s = `http://${s}`;
  const url = new URL(s);
  if (!url.port && !hadScheme) url.port = String(defaultPort);
  return url.origin;
}

/** Typed client for the Vault Server REST API (v1). */
export class VaultApi {
  baseUrl: string;
  token: string | null;
  private onUnauthorized?: () => void;

  constructor(opts: ApiClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token ?? null;
    this.onUnauthorized = opts.onUnauthorized;
  }

  /** WebSocket URL for realtime sync. */
  get syncUrl(): string {
    const base = this.baseUrl || (typeof location !== 'undefined' ? location.origin : '');
    return base.replace(/^http/, 'ws') + '/sync';
  }

  /** WebSocket URL of the live voice mode (2.18 beta). */
  get liveUrl(): string {
    return this.syncUrl.replace(/\/sync$/, '/live');
  }

  /** Token sent on the realtime connection ("cookie" lets the server fall back to the session cookie). */
  get syncToken(): string {
    return this.token ?? 'cookie';
  }

  url(path: string): string {
    return `${this.baseUrl}/api/v1${path}`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { 'X-Requested-With': 'vault', ...extra };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  async request<T>(method: string, path: string, body?: unknown, opts?: { keepalive?: boolean }): Promise<T> {
    const isBinary = body instanceof Blob || body instanceof ArrayBuffer || body instanceof Uint8Array;
    const init: RequestInit = {
      method,
      headers: this.headers(body === undefined ? {} : { 'Content-Type': isBinary ? 'application/octet-stream' : 'application/json' }),
      body: body === undefined ? undefined : isBinary ? (body as BodyInit) : JSON.stringify(body),
      credentials: this.token ? 'omit' : 'same-origin',
      // Small saves that must survive leaving the page (a reload right after a move, 2.28).
      ...(opts?.keepalive ? { keepalive: true } : {}),
    };
    const res = await reach(this.url(path), init);
    if (!res.ok) {
      let code = 'error';
      let message = res.statusText || `HTTP ${res.status}`;
      try {
        const b = await res.json();
        code = b.error ?? code;
        message = b.message ?? message;
      } catch {
        /* not json */
      }
      if (res.status === 401 && path !== '/auth/login') this.onUnauthorized?.();
      throw new ApiError(res.status, code, message);
    }
    const type = res.headers.get('content-type') ?? '';
    return (type.includes('application/json') ? res.json() : res.text()) as Promise<T>;
  }

  /** Authenticated binary fetch (images, downloads). */
  async blob(path: string): Promise<{ blob: Blob; filename: string | null }> {
    const res = await reach(this.url(path), { headers: this.headers(), credentials: this.token ? 'omit' : 'same-origin' });
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (await res.json()).message ?? message;
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, 'error', message);
    }
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) ?? /filename="([^"]+)"/i.exec(cd);
    return { blob: await res.blob(), filename: m ? decodeURIComponent(m[1]) : null };
  }

  private q(params: Record<string, string | undefined>): string {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  }

  /* ---------------- server & auth ---------------- */
  info = () => this.request<ServerInfo>('GET', '/info');
  setup = (username: string, password: string, displayName?: string) => this.request<AuthResult>('POST', '/setup', { username, password, displayName });
  login = (username: string, password: string, device?: string) => this.request<AuthResult>('POST', '/auth/login', { username, password, device });
  logout = () => this.request<{ ok: true }>('POST', '/auth/logout', {});
  /** Personal interface settings (all devices). */
  userSettings = () => this.request<{ settings: UserSettings }>('GET', '/auth/me/settings').then((r) => r.settings);
  updateUserSettings = (patch: UserSettingsPatch, opts?: { keepalive?: boolean }) => this.saveUserSettings(patch, opts).then((r) => r.settings);
  /** Like updateUserSettings, with the server's view of which theme fields are the user's own choice (R5-R30). */
  saveUserSettings = (patch: UserSettingsPatch, opts?: { keepalive?: boolean }) =>
    this.request<{ settings: UserSettings; ownTheme?: { appTheme: boolean } }>('PATCH', '/auth/me/settings', patch, opts);
  exportProfile = (opts?: { modules?: ProfileModuleKey[]; personal?: boolean; custom?: boolean }) =>
    this.request<{ profile: VaultProfileV1 }>(
      'GET',
      `/auth/me/settings/export${this.q({
        modules: opts?.modules?.join(','),
        personal: opts?.personal ? '1' : undefined,
        custom: opts?.custom ? '1' : undefined,
      })}`,
    ).then((r) => r.profile);
  importProfile = (input: {
    profile: VaultProfileV1;
    mode?: 'merge' | 'replace';
    modules?: ProfileModuleKey[];
    allowCustomWidgets?: boolean;
    allowCssSkins?: boolean;
    defaultSpaceStrategy?: 'overwrite' | 'asNew';
  }) =>
    this.request<{
      settings: UserSettings;
      ownTheme?: { appTheme: boolean };
      skippedRefs: number;
      strippedCustomWidgets: number;
      sanitizedSkins: number;
      warnings: string[];
    }>('POST', '/auth/me/settings/import', input);
  me = () => this.request<{ user: UserDTO }>('GET', '/auth/me').then((r) => r.user);
  /** The signed-in user with what the start needs besides (2.25.1: optional Ask AI settings pages). */
  meWithExtras = () => this.request<{ user: UserDTO; aiSettingsPages?: number }>('GET', '/auth/me');
  updateMe = (patch: { displayName?: string; presence?: PresenceState; allowInvites?: boolean }) => this.request<{ user: UserDTO }>('PATCH', '/auth/me', patch).then((r) => r.user);
  uploadAvatar = (data: Blob | ArrayBuffer) => this.request<{ user: UserDTO }>('PUT', '/auth/me/avatar', data).then((r) => r.user);
  removeAvatar = () => this.request<{ user: UserDTO }>('DELETE', '/auth/me/avatar').then((r) => r.user);
  avatarPath = (userId: string, version: number) => `/users/${userId}/avatar?v=${version}`;
  changePassword = (currentPassword: string, newPassword: string) => this.request('POST', '/auth/password', { currentPassword, newPassword });
  sessions = () => this.request<{ sessions: SessionDTO[] }>('GET', '/auth/sessions').then((r) => r.sessions);
  revokeSession = (id: string) => this.request('DELETE', `/auth/sessions/${id}`);
  userDirectory = () => this.request<{ users: UserSummary[] }>('GET', '/users').then((r) => r.users);

  /* ---------------- admin ---------------- */
  adminUsers = () => this.request<{ users: UserDTO[] }>('GET', '/admin/users').then((r) => r.users);
  createUser = (input: CreateUserInput) => this.request<{ user: UserDTO }>('POST', '/admin/users', input).then((r) => r.user);
  updateUser = (id: string, patch: UpdateUserInput) => this.request<{ user: UserDTO }>('PATCH', `/admin/users/${id}`, patch).then((r) => r.user);
  deleteUser = (id: string, transferTo?: string) => this.request('DELETE', `/admin/users/${id}${transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : ''}`);
  /** Admins: moves every vault of the user to another active account. */
  transferUserVaults = (id: string, to: string) => this.request<{ transferred: number }>('POST', `/admin/users/${id}/transfer-vaults`, { to }).then((r) => r.transferred);
  setUserAvatar = (id: string, data: Blob | ArrayBuffer) => this.request<{ user: UserDTO }>('PUT', `/admin/users/${id}/avatar`, data).then((r) => r.user);
  removeUserAvatar = (id: string) => this.request<{ user: UserDTO }>('DELETE', `/admin/users/${id}/avatar`).then((r) => r.user);
  settings = () => this.request<{ settings: ServerSettings }>('GET', '/admin/settings').then((r) => r.settings);
  updateSettings = (s: ServerSettingsInput) => this.request<{ settings: ServerSettings }>('PUT', '/admin/settings', s).then((r) => r.settings);
  uploadIcon = (data: Blob | ArrayBuffer) => this.request<{ iconVersion: number }>('PUT', '/admin/settings/icon', data).then((r) => r.iconVersion);
  removeIcon = () => this.request<{ iconVersion: number }>('DELETE', '/admin/settings/icon').then((r) => r.iconVersion);
  iconPath = (version: number) => `/branding/icon?v=${version}`;
  invites = () => this.request<{ invites: InviteDTO[] }>('GET', '/admin/invites').then((r) => r.invites);
  createInvite = (input: Partial<CreateInviteInput>) => this.request<{ invite: InviteDTO }>('POST', '/admin/invites', input).then((r) => r.invite);
  geocode = (q: string) => this.request<{ places: GeoPlaceDTO[] }>('GET', `/widgets/geocode?q=${encodeURIComponent(q)}`).then((r) => r.places);
  /** Link card metadata (2.24); `cached`: never a fetch (AI answers), `refresh`: fetch anew. */
  linkPreview = (url: string, o: { refresh?: boolean; cached?: boolean } = {}) =>
    this.request<{ preview: LinkPreviewDTO | null; error?: string }>('GET', `/link-preview?url=${encodeURIComponent(url)}${o.refresh ? '&refresh=1' : ''}${o.cached ? '&cached=1' : ''}`);
  weather = (lat: number, lon: number, unit: 'c' | 'f') => this.request<{ weather: WeatherDTO }>('GET', `/widgets/weather?lat=${lat}&lon=${lon}&unit=${unit}`).then((r) => r.weather);
  recentFiles = (limit: number, mode: 'opened' | 'edited' = 'opened') => this.request<{ files: RecentFileDTO[] }>('GET', `/auth/me/recent?limit=${limit}&mode=${mode}`).then((r) => r.files);
  touchRecent = (vaultId: string, path: string, edited = false) => this.request('POST', `/vaults/${vaultId}/recent`, edited ? { path, edited } : { path });
  updateInvite = (id: string, patch: UpdateInviteInput) => this.request<{ invite: InviteDTO }>('PATCH', `/admin/invites/${id}`, patch).then((r) => r.invite);
  deleteInvite = (id: string) => this.request('DELETE', `/admin/invites/${id}`);
  inviteInfo = (token: string) => this.request<{ invite: InviteInfo }>('GET', `/invites/${encodeURIComponent(token)}`).then((r) => r.invite);
  acceptInvite = (token: string, input: { username: string; password: string; displayName?: string }) => this.request<AuthResult>('POST', `/invites/${encodeURIComponent(token)}/accept`, input);
  allVaults = () => this.request<{ vaults: VaultDTO[] }>('GET', '/admin/vaults').then((r) => r.vaults);
  audit = (limit = 200) => this.request<{ entries: any[] }>('GET', `/admin/audit?limit=${limit}`).then((r) => r.entries);
  /** 2.25 (E7): one page of the audit log with filters; `next` is the cursor for "Ältere laden". */
  auditPage = (f: AuditFilter & { before?: number; limit?: number } = {}) =>
    this.request<{ entries: AuditEntryDTO[]; next: number | null }>('GET', `/admin/audit${this.q({ ...auditQuery(f), limit: String(f.limit ?? 50), before: f.before ? String(f.before) : undefined })}`);
  /** Every entry of the filters as CSV (download). */
  auditCsv = (f: AuditFilter = {}) => this.blob(`/admin/audit.csv${this.q(auditQuery(f))}`);
  auditUsers = () => this.request<{ users: { id: string; username: string; displayName: string }[] }>('GET', '/admin/audit/users').then((r) => r.users);
  auditRetention = () => this.request<{ setting: number; envDays: number | null; maxRows: number; effectiveDays: number }>('GET', '/admin/audit/retention');
  /** 2.25 (E7, P1-11): every user's scheduled tasks (admins). */
  adminSchedules = (filter: 'all' | 'active' | 'paused' | 'problems' = 'all', q = '') =>
    this.request<{ schedules: AdminScheduleDTO[]; counts: Record<'all' | 'active' | 'paused' | 'problems', number>; enabled: boolean }>('GET', `/admin/ai/schedules${this.q({ filter, q: q || undefined })}`);
  adminScheduleRuns = (id: string, limit = 5) => this.request<{ runs: AdminScheduleRunDTO[]; more: boolean }>('GET', `/admin/ai/schedules/${id}/runs?limit=${limit}`);
  adminPauseSchedule = (id: string) => this.request<{ ok: true; changed: boolean }>('POST', `/admin/ai/schedules/${id}/pause`, {});
  adminResumeSchedule = (id: string) => this.request<{ ok: true; changed: boolean; enabled: boolean; note?: string }>('POST', `/admin/ai/schedules/${id}/resume`, {});
  adminStopSchedule = (id: string, pause = false) => this.request<{ ok: true; runId: string; paused: boolean }>('POST', `/admin/ai/schedules/${id}/stop`, { pause });

  /* ---------------- vaults ---------------- */
  vaults = (archive = false) => this.request<{ vaults: VaultDTO[] }>('GET', `/vaults${archive ? '?archive=1' : ''}`).then((r) => r.vaults);
  createVault = (name: string, description?: string) => this.request<{ vault: VaultDTO }>('POST', '/vaults', { name, description }).then((r) => r.vault);
  /** New vault from an archive (zip, 7z, rar, tar …). Name defaults to the root folder / file name. */
  importVault = (file: Blob, opts: { name?: string; description?: string; fileName?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(opts).filter((e): e is [string, string] => !!e[1]));
    return this.request<{ vault: VaultDTO; files: number; notes: number; skipped?: { count: number; entries: { path: string; reason: 'name' | 'reserved' | 'link' | 'case' | 'exists' }[] } }>('POST', `/vaults/import?${q}`, file);
  };
  vault = (id: string) => this.request<{ vault: VaultDTO; permissions: VaultPermissions }>('GET', `/vaults/${id}`);
  updateVault = (id: string, patch: { name?: string; description?: string; readModeDefault?: boolean; icon?: VaultIconId | null; hideFromSearch?: boolean }) => this.request<{ vault: VaultDTO }>('PATCH', `/vaults/${id}`, patch).then((r) => r.vault);
  deleteVault = (id: string) => this.request('DELETE', `/vaults/${id}`);
  transferVault = (id: string, userId: string) => this.request('POST', `/vaults/${id}/transfer`, { userId });
  members = (id: string) => this.request<{ members: VaultMemberDTO[] }>('GET', `/vaults/${id}/members`).then((r) => r.members);
  setMember = (id: string, userId: string, role: MemberRole | 'owner') => this.request<{ members: VaultMemberDTO[] }>('PUT', `/vaults/${id}/members/${userId}`, { role }).then((r) => r.members);
  removeMember = (id: string, userId: string) => this.request<{ members: VaultMemberDTO[] }>('DELETE', `/vaults/${id}/members/${userId}`).then((r) => r.members);
  online = (id: string) => this.request<{ users: { userId: string; displayName: string }[] }>('GET', `/vaults/${id}/online`).then((r) => r.users);

  /* ---------------- overview (groups, order, archive) ---------------- */
  overview = () => this.request<{ overview: OverviewDTO }>('GET', '/overview').then((r) => r.overview);
  updateOverview = (patch: { own?: Partial<OverviewSection>; shared?: Partial<OverviewSection>; groupOrder?: string[] }) =>
    this.request<{ overview: OverviewDTO }>('PUT', '/overview', patch).then((r) => r.overview);
  createVaultGroup = (input: { name: string; layout?: VaultLayout; sort?: VaultSort }) => this.request<{ group: VaultGroupDTO }>('POST', '/vault-groups', input).then((r) => r.group);
  updateVaultGroup = (gid: string, patch: { name?: string; layout?: VaultLayout; sort?: VaultSort; collapsed?: boolean }) =>
    this.request<{ group: VaultGroupDTO }>('PATCH', `/vault-groups/${gid}`, patch).then((r) => r.group);
  deleteVaultGroup = (gid: string) => this.request('DELETE', `/vault-groups/${gid}`);
  setVaultState = (id: string, patch: { groupId?: string | null; position?: number | null; archived?: boolean }) =>
    this.request<{ vault: VaultDTO }>('PUT', `/vaults/${id}/state`, patch).then((r) => r.vault);
  universe = () => this.request<VaultUniverse>('GET', '/vaults/universe');
  /** Conditional vault universe fetch using ETag / If-None-Match (returns data: null on 304 Not Modified). */
  universeIfChanged = async (etag: string | null): Promise<{ data: VaultUniverse | null; etag: string | null }> => {
    const res = await reach(this.url('/vaults/universe'), {
      method: 'GET',
      headers: this.headers(etag ? { 'If-None-Match': etag } : {}),
      credentials: this.token ? 'omit' : 'same-origin',
    });
    if (res.status === 304) return { data: null, etag: res.headers.get('etag') ?? etag };
    if (!res.ok) {
      let code = 'error';
      let message = res.statusText || `HTTP ${res.status}`;
      try {
        const b = await res.json();
        code = b.error ?? code;
        message = b.message ?? message;
      } catch {
        /* ignore */
      }
      if (res.status === 401) this.onUnauthorized?.();
      throw new ApiError(res.status, code, message);
    }
    return { data: (await res.json()) as VaultUniverse, etag: res.headers.get('etag') };
  };
  searchVaults = (q: string, archive = false) => this.request<{ results: VaultSearchResult[] }>('GET', `/vaults/search${this.q({ q, archive: archive ? '1' : undefined })}`).then((r) => r.results);
  /** `truncated`: not every note was checked for an excluded term with punctuation (one text bound per request, Q-200). */
  /** `vaultIds` (2.34, the search of a space): only these vaults; the server only narrows to what the user may read. */
  searchVaultsWithInfo = (q: string, archive = false, vaultIds?: string[]) =>
    this.request<{ results: VaultSearchResult[]; truncated?: boolean }>('GET', `/vaults/search${this.q({ q, archive: archive ? '1' : undefined, vaults: vaultIds ? vaultIds.join(',') : undefined })}`);
  setArchiveLock = (mode: ArchiveLock, currentPassword: string, pin?: string) =>
    this.request<{ user: UserDTO; overview: OverviewDTO }>('PUT', '/auth/me/archive-lock', { mode, currentPassword, pin });
  unlockArchive = (secret: string) => this.request<{ overview: OverviewDTO }>('POST', '/archive/unlock', { secret }).then((r) => r.overview);
  lockArchive = () => this.request<{ overview: OverviewDTO }>('POST', '/archive/lock', {}).then((r) => r.overview);

  /* ---------------- properties & bases ---------------- */
  baseData = (id: string) => this.request<{ files: BaseFileDTO[] }>('GET', `/vaults/${id}/base-data`).then((r) => r.files);
  patchProperties = (id: string, path: string, set: Record<string, unknown>, remove: string[] = [], rewrite = false) => this.request('PATCH', `/vaults/${id}/properties`, { path, set, remove, rewrite });
  propertyTypes = (id: string) => this.request<{ types: Record<string, PropertyType> }>('GET', `/vaults/${id}/property-types`).then((r) => r.types);
  setPropertyTypes = (id: string, types: Record<string, PropertyType>) => this.request<{ types: Record<string, PropertyType> }>('PUT', `/vaults/${id}/property-types`, types).then((r) => r.types);
  /** Obsidian's bookmarks (.obsidian/bookmarks.json, 2.19): the items this user sees; changes as operations. */
  bookmarks = (id: string) => this.request<{ items: BookmarkItem[]; broken: boolean; unreadable?: boolean }>('GET', `/vaults/${id}/bookmarks`);
  /** Course view (2.26): the reader's own progress in a vault, one lesson's change, starting anew. */
  courseProgress = (id: string) => this.request<{ items: CourseProgressItem[] }>('GET', `/vaults/${id}/course/progress`).then((r) => r.items);
  putCourseProgress = (id: string, input: CourseProgressPut) => this.request<{ item: CourseProgressItem }>('PUT', `/vaults/${id}/course/progress`, input, { keepalive: true }).then((r) => r.item);
  resetCourseProgress = (id: string) => this.request<{ ok: true }>('DELETE', `/vaults/${id}/course/progress`);
  // 2.29 (L-1 to L-4): XP and streak, practice, the tutor, code exercises.
  learnStats = (vault?: string) => this.request<LearnStatsDTO>('GET', `/courses/learn${vault ? `?vault=${encodeURIComponent(vault)}` : ''}`);
  practice = () => this.request<{ items: PracticeItemDTO[] }>('GET', '/courses/practice').then((r) => r.items);
  practiceAnswer = (input: PracticeAnswerInput) => this.request<PracticeAnswerDTO>('POST', '/courses/practice/answer', input);
  courseHelp = (vaultId: string, input: TutorInput) => this.request<{ text: string }>('POST', `/vaults/${vaultId}/course/help`, input).then((r) => r.text);
  exerciseRun = (input: { lang: string; code: string }) => this.request<ExerciseRunDTO>('POST', '/courses/exercise/run', input);
  exerciseCheck = (vaultId: string, input: { path: string; block: string; var: string; code: string }) => this.request<ExerciseRunDTO & { passed: boolean; xp: number }>('POST', `/vaults/${vaultId}/course/exercise/check`, input);
  // 2.28 (C): the central course map.
  courseMap = () => this.request<CourseMapDTO>('GET', '/courses/map');
  addCourseLink = (input: CourseLinkInput) => this.request<{ id: string }>('POST', '/courses/links', input);
  deleteCourseLink = (id: string) => this.request<{ ok: true }>('DELETE', `/courses/links/${id}`);
  setCourseArea = (vaultId: string, areaId: string | null) => this.request<{ ok: true }>('PUT', `/courses/${vaultId}/area`, { areaId });
  /** 2.28 (C-10): the area of a planned topic (link end without a course). */
  setTopicArea = (title: string, areaId: string | null) => this.request<{ ok: true }>('PUT', '/courses/topics/area', { title, areaId });
  addCourseArea = (name: string, color?: CourseAreaColor) => this.request<{ area: CourseAreaDTO }>('POST', '/courses/areas', { name, ...(color ? { color } : {}) });
  patchCourseArea = (id: string, patch: { name?: string; color?: CourseAreaColor; position?: number }) => this.request<{ area: CourseAreaDTO }>('PATCH', `/courses/areas/${id}`, patch);
  deleteCourseArea = (id: string) => this.request<{ ok: true }>('DELETE', `/courses/areas/${id}`);
  // 2.30 (C): the fixed track to a target course.
  courseTarget = () => this.request<CourseTargetDTO>('GET', '/courses/target');
  setCourseTarget = (input: CourseTargetInput) => this.request<CourseTargetDTO>('PUT', '/courses/target', input);
  clearCourseTarget = () => this.request<{ ok: true }>('DELETE', '/courses/target');
  skipCourseTargetStep = (key: string, skipped = true) => this.request<CourseTargetDTO>('POST', '/courses/target/skip', { key, skipped });
  /** 2.27: the courses the user can open, with their own progress (learning path). */
  courses = () => this.request<{ courses: CourseSummaryDTO[] }>('GET', '/courses').then((r) => r.courses);
  /** 2.35 M1 / 2.36: the modules the signed-in user may see. */
  modules = () => this.request<{ apiVersion: number; modules: ModuleInfo[] }>('GET', '/modules');
  /** 2.36 B/C: a host call of an installed module (the frame's messages, checked again at the server). */
  moduleHost = (id: string, method: string, args: unknown) => this.request<{ result: unknown }>('POST', `/modules/${encodeURIComponent(id)}/host/${encodeURIComponent(method)}`, args ?? {}).then((r) => r.result);
  adminModules = () =>
    this.request<{
      modules: ModuleAdminDTO[];
      runner?: { configured: boolean; ok: boolean; node?: string; isolation?: string; error?: string };
    }>('GET', '/admin/modules');
  moduleTrustedKeys = () => this.request<{ keys: ModuleTrustedKeyDTO[] }>('GET', '/admin/modules/keys');
  addModuleTrustedKey = (body: { name: string; publicKeyPem: string }) => this.request<{ key: ModuleTrustedKeyDTO }>('POST', '/admin/modules/keys', body);
  removeModuleTrustedKey = (keyId: string) => this.request<{ ok: boolean }>('DELETE', `/admin/modules/keys/${encodeURIComponent(keyId)}`);
  installModule = (zip: Blob | ArrayBuffer) => this.request<ModuleInstallResult>('POST', '/admin/modules', zip);
  patchModule = (id: string, patch: ModuleAdminPatch) => this.request<{ module: ModuleAdminDTO }>('PATCH', `/admin/modules/${encodeURIComponent(id)}`, patch).then((r) => r.module);
  uninstallModule = (id: string) => this.request<{ ok: true }>('DELETE', `/admin/modules/${encodeURIComponent(id)}`);
  bookmarkOp = (id: string, op: BookmarkOp) => this.request<{ items: BookmarkItem[] }>('POST', `/vaults/${id}/bookmarks`, op).then((r) => r.items);
  fileOrder = (id: string) => this.request<{ order: Record<string, string[]> }>('GET', `/vaults/${id}/order`).then((r) => r.order);
  setFileOrder = (id: string, folder: string, names: string[]) => this.request<{ order: Record<string, string[]> }>('PUT', `/vaults/${id}/order`, { folder, names }).then((r) => r.order);
  /** 2.32: column widths of Markdown tables (.vault/tables.json; live through the vault's tree document). */
  tableWidths = (id: string) => this.request<{ tables: VaultTables }>('GET', `/vaults/${id}/tables`).then((r) => r.tables);
  setTableWidths = (id: string, path: string, key: string, widths: TableWidths | null) =>
    this.request<{ widths: TableWidths | null }>('PUT', `/vaults/${id}/tables`, { path, key, widths }).then((r) => r.widths);

  /* ---------------- groups & share codes ---------------- */
  vaultGroups = (id: string) => this.request<{ groups: LinkedGroupDTO[]; codes: ShareCodeDTO[] }>('GET', `/vaults/${id}/groups`);
  createShareCode = (id: string, role: MemberRole, validHours: number) => this.request<{ code: ShareCodeDTO }>('POST', `/vaults/${id}/share-codes`, { role, validHours }).then((r) => r.code);
  revokeShareCode = (id: string, codeId: string) => this.request('DELETE', `/vaults/${id}/share-codes/${codeId}`);
  setVaultGroupRole = (id: string, groupId: string, role: MemberRole) => this.request('PATCH', `/vaults/${id}/groups/${groupId}`, { role });
  unlinkVaultGroup = (id: string, groupId: string) => this.request('DELETE', `/vaults/${id}/groups/${groupId}`);
  adminGroups = () => this.request<{ groups: GroupDTO[] }>('GET', '/admin/groups').then((r) => r.groups);
  createGroup = (name: string, description?: string) => this.request<{ group: GroupDTO }>('POST', '/admin/groups', { name, description }).then((r) => r.group);
  updateGroup = (gid: string, patch: { name?: string; description?: string }) => this.request<{ group: GroupDTO }>('PATCH', `/admin/groups/${gid}`, patch).then((r) => r.group);
  /** The order of the groups (2.25.1): dragged in Administration › Gruppen. */
  reorderGroups = (ids: string[]) => this.request<{ groups: GroupDTO[] }>('PUT', '/admin/groups/order', { ids }).then((r) => r.groups);
  deleteGroup = (gid: string) => this.request('DELETE', `/admin/groups/${gid}`);
  addGroupMember = (gid: string, userId: string) => this.request<{ group: GroupDTO }>('PUT', `/admin/groups/${gid}/members/${userId}`).then((r) => r.group);
  removeGroupMember = (gid: string, userId: string) => this.request<{ group: GroupDTO }>('DELETE', `/admin/groups/${gid}/members/${userId}`).then((r) => r.group);
  redeemShareCode = (gid: string, code: string) => this.request<{ group: GroupDTO }>('POST', `/admin/groups/${gid}/redeem`, { code }).then((r) => r.group);
  addOwnVaultToGroup = (gid: string, vaultId: string, role: MemberRole) => this.request<{ group: GroupDTO }>('PUT', `/admin/groups/${gid}/vaults/${vaultId}`, { role }).then((r) => r.group);
  setGroupVaultRole = (gid: string, vaultId: string, role: MemberRole) => this.request<{ group: GroupDTO }>('PATCH', `/admin/groups/${gid}/vaults/${vaultId}`, { role }).then((r) => r.group);
  removeGroupVault = (gid: string, vaultId: string) => this.request<{ group: GroupDTO }>('DELETE', `/admin/groups/${gid}/vaults/${vaultId}`).then((r) => r.group);
  /** Rights, quota, tools and models of a group (2.25). */
  groupPolicy = (gid: string) => this.request<{ policy: GroupPolicyDTO; models: GroupModelAccessDTO[]; connections: GroupConnectionAccessDTO[] }>('GET', `/admin/groups/${gid}/policy`);
  updateGroupPolicy = (gid: string, patch: GroupPolicyPatch) => this.request<{ policy: GroupPolicyDTO; models: GroupModelAccessDTO[]; connections: GroupConnectionAccessDTO[] }>('PATCH', `/admin/groups/${gid}/policy`, patch);
  /** Where a user's rights come from (2.25, admin) and the groups they are in. */
  userAccess = (id: string) => this.request<{ access: EffectiveAccessDTO; groupIds: string[] }>('GET', `/admin/users/${id}/access`);
  setUserQuota = (id: string, aiQuotaMb: number | null) => this.request<{ access: EffectiveAccessDTO }>('PUT', `/admin/users/${id}/quota`, { aiQuotaMb }).then((r) => r.access);
  /** Own rights with their origin (2.25). */
  myAccess = () => this.request<{ access: EffectiveAccessDTO }>('GET', '/auth/me/access').then((r) => r.access);

  /* ---------------- password protection ---------------- */
  protections = (id: string) => this.request<{ protections: ProtectionDTO[] }>('GET', `/vaults/${id}/protections`).then((r) => r.protections);
  protect = (id: string, path: string, password: string, lockRead: boolean) => this.request<{ protection: ProtectionDTO }>('POST', `/vaults/${id}/protections`, { path, password, lockRead }).then((r) => r.protection);
  unlockProtection = (id: string, pid: string, password: string) => this.request<{ protections: ProtectionDTO[] }>('POST', `/vaults/${id}/protections/${pid}/unlock`, { password }).then((r) => r.protections);
  lockProtections = (id: string, pid?: string) => this.request<{ protections: ProtectionDTO[] }>('POST', `/vaults/${id}/protections/lock`, pid ? { id: pid } : {}).then((r) => r.protections);
  updateProtection = (id: string, pid: string, password: string, patch: { newPassword?: string; lockRead?: boolean }) =>
    this.request<{ protections: ProtectionDTO[] }>('PATCH', `/vaults/${id}/protections/${pid}`, { password, ...patch }).then((r) => r.protections);
  removeProtection = (id: string, pid: string, password: string) => this.request<{ protections: ProtectionDTO[] }>('DELETE', `/vaults/${id}/protections/${pid}`, { password }).then((r) => r.protections);

  /* ---------------- files ---------------- */
  tree = (id: string) => this.request<{ entries: TreeEntry[] }>('GET', `/vaults/${id}/tree`).then((r) => r.entries);
  /** Files and folders left out of the tree because the app does not allow their names (2.19, Q-205): the first 500, `total` all. */
  invalidNames = (id: string) => this.request<{ entries: InvalidNameEntry[]; total: number }>('GET', `/vaults/${id}/invalid-names`);
  createEntry = (id: string, path: string, type: 'file' | 'folder', content?: string) => this.request<{ entry: TreeEntry }>('POST', `/vaults/${id}/files`, { path, type, content }).then((r) => r.entry);
  moveEntry = (id: string, from: string, to: string) => this.request('PATCH', `/vaults/${id}/files`, { from, to });
  /** `trash`: the entry's name in the vault trash (2.18.2, for "Rückgängig"), null when deleted permanently or not restorable for this session. */
  deleteEntry = (id: string, path: string) => this.request<{ ok: true; trash?: string | null; sealedParts?: number }>('DELETE', `/vaults/${id}/files${this.q({ path })}`);
  readText = (id: string, path: string) => this.request<{ content: string }>('GET', `/vaults/${id}/content${this.q({ path })}`).then((r) => r.content);
  writeText = (id: string, path: string, content: string) => this.request('PUT', `/vaults/${id}/content${this.q({ path })}`, { content });
  upload = (id: string, path: string, data: Blob | ArrayBuffer, overwrite = false) => this.request<{ entry: TreeEntry }>('PUT', `/vaults/${id}/raw${this.q({ path, overwrite: overwrite ? 'true' : undefined })}`, data).then((r) => r.entry);
  rawPath = (id: string, path: string) => `/vaults/${id}/raw${this.q({ path })}`;

  /* ---------------- index ---------------- */
  search = (id: string, q: string) => this.request<{ hits: SearchHit[] }>('GET', `/vaults/${id}/search${this.q({ q })}`).then((r) => r.hits);
  /** `truncated`: not every note was checked for an excluded term with punctuation (text bound reached, Q-200). */
  searchWithInfo = (id: string, q: string) => this.request<{ hits: SearchHit[]; truncated?: boolean }>('GET', `/vaults/${id}/search${this.q({ q })}`);
  links = (id: string, path: string) => this.request<{ backlinks: LinkInfo[]; outgoing: (LinkInfo & { resolved: boolean })[] }>('GET', `/vaults/${id}/links${this.q({ path })}`);
  tags = (id: string) => this.request<{ tags: TagInfo[] }>('GET', `/vaults/${id}/tags`).then((r) => r.tags);
  /** The vault as a graph (2.20): notes with tags, attachments, links without a note. */
  graph = (id: string) => this.request<VaultGraphDTO>('GET', `/vaults/${id}/graph`);
  /** The neighbourhood of a note up to `depth` link steps (2.19, local graph). */
  localGraph = (id: string, path: string, o: { depth: number; tags: boolean; ghosts: boolean }) =>
    this.request<LocalGraphDTO>('GET', `/vaults/${id}/graph/local${this.q({ path, depth: String(o.depth), tags: o.tags ? '1' : '0', ghosts: o.ghosts ? '1' : '0' })}`);
  /** Notes mentioning a note without linking to it, a page at a time (2.19). */
  /** Notes similar in meaning (2.19, K4): from stored embeddings, notes linked already left out. */
  similarNotes = (id: string, path: string, limit = 10) => this.request<SimilarNotesDTO>('GET', `/vaults/${id}/similar${this.q({ path, limit: String(limit) })}`);
  /** The embedding index (admin). */
  embeddingStatus = () => this.request<EmbeddingStatusDTO>('GET', '/admin/ai/embeddings');
  rebuildEmbeddings = (vaultId?: string) => this.request<EmbeddingStatusDTO>('POST', '/admin/ai/embeddings/rebuild', vaultId ? { vaultId } : {});
  pauseEmbeddings = (paused: boolean) => this.request<EmbeddingStatusDTO>('POST', '/admin/ai/embeddings/pause', { paused });
  embeddingModels = (connectionId: string) => this.request<{ models: EmbeddingModelOption[] }>('GET', `/admin/ai/embeddings/models${this.q({ connectionId })}`).then((r) => r.models);
  mentions = (id: string, path: string, offset = 0) => this.request<UnlinkedMentionsDTO>('GET', `/vaults/${id}/mentions${this.q({ path, offset: String(offset) })}`);
  /** Links mentions of `path` in the given notes (picked places or all); returns the links written for undo. */
  linkMentions = (id: string, path: string, items: { source: string; places?: { nth: number; text: string }[] }[]) =>
    this.request<MentionLinkResultDTO>('POST', `/vaults/${id}/mentions/link`, { path, items });
  /** Undoes linked mentions (the `changes` of `linkMentions`). */
  unlinkMentions = (id: string, changes: MentionLinkResultDTO['changes']) =>
    this.request<{ reverted: number; failed: { source: string; message: string }[] }>('POST', `/vaults/${id}/mentions/unlink`, { changes });
  /** Tasks of all notes (2.19, task overview); read-locked notes left out. */
  tasks = (id: string, opts: { status?: TaskStatusFilter; sort?: TaskSort; q?: string; limit?: number } = {}) =>
    this.request<TaskListDTO>('GET', `/vaults/${id}/tasks${this.q({ status: opts.status, sort: opts.sort, q: opts.q || undefined, limit: opts.limit ? String(opts.limit) : undefined })}`);
  /** Aliases of the notes (2.19, [[ suggestions). */
  aliases = (id: string) => this.request<{ aliases: NoteAliasDTO[] }>('GET', `/vaults/${id}/aliases`).then((r) => r.aliases);
  /** Headings and blocks of a note (2.19, `[[Note#` suggestions). */
  outline = (id: string, path: string) => this.request<NoteOutlineDTO>('GET', `/vaults/${id}/outline${this.q({ path })}`);
  /** Gives a block (named by line and text) the block id `id`; returns the id it has now (its own if it had one). */
  setBlockId = (id: string, path: string, block: { line: number; text: string }, blockId: string) =>
    this.request<{ id: string }>('POST', `/vaults/${id}/block-id`, { path, line: block.line, text: block.text, id: blockId }).then((r) => r.id);

  /* ---------------- history ---------------- */
  history = (id: string, path: string) => this.request<{ versions: FileVersionDTO[] }>('GET', `/vaults/${id}/history${this.q({ path })}`).then((r) => r.versions);
  version = (id: string, versionId: number) => this.request<{ path: string; content: string }>('GET', `/vaults/${id}/history/${versionId}`);
  restoreVersion = (id: string, versionId: number) => this.request<{ ok: true; path: string }>('POST', `/vaults/${id}/history/${versionId}/restore`, {});
  deletedFiles = (id: string) => this.request<{ files: (FileVersionDTO & { versions: number })[] }>('GET', `/vaults/${id}/history/deleted`).then((r) => r.files);
  /** Vault trash (2.18.2): entries deleted through the app, newest first. */
  trash = (id: string) => this.request<{ items: TrashItemDTO[] }>('GET', `/vaults/${id}/trash`).then((r) => r.items);
  restoreTrash = (id: string, name: string) => this.request<{ ok: true; path: string }>('POST', `/vaults/${id}/trash/restore`, { name });
  deletedFileVersions = (id: string, versionId: number) => this.request<{ versions: FileVersionDTO[] }>('GET', `/vaults/${id}/history/${versionId}/versions`).then((r) => r.versions);

  /* ---------------- export ---------------- */
  exportPath = (id: string, q: Partial<ExportQuery>) => `/vaults/${id}/export${this.q({ scope: q.scope, path: q.path, format: q.format })}`;

  /* ---------------- vault configuration (.vault/) ---------------- */
  vaultSettings = (id: string) => this.request<{ settings: VaultSettings }>('GET', `/vaults/${id}/settings`).then((r) => r.settings);
  updateVaultSettings = (id: string, patch: VaultSettingsPatch) => this.request<{ settings: VaultSettings }>('PUT', `/vaults/${id}/settings`, patch).then((r) => r.settings);
  snippets = (id: string) => this.request<{ snippets: { name: string; css: string; enabled: boolean }[] }>('GET', `/vaults/${id}/snippets`).then((r) => r.snippets);
  setSnippet = (id: string, name: string, css: string) => this.request('PUT', `/vaults/${id}/snippets/${encodeURIComponent(name)}`, { css });
  deleteSnippet = (id: string, name: string) => this.request('DELETE', `/vaults/${id}/snippets/${encodeURIComponent(name)}`);
  vaultStats = (id: string, opts: { countCode?: boolean; countFrontmatter?: boolean } = {}) =>
    this.request<{ stats: VaultStatsDTO }>('GET', `/vaults/${id}/stats${this.q({ code: opts.countCode ? '1' : undefined, frontmatter: opts.countFrontmatter ? '1' : undefined })}`).then((r) => r.stats);

  /* ---------------- Ask AI ---------------- */
  // 2.30 (D): picture text for the search.
  ocrStatus = () => this.request<{ status: OcrStatusDTO }>('GET', '/admin/ocr').then((r) => r.status);
  ocrReset = () => this.request<{ status: OcrStatusDTO }>('POST', '/admin/ocr/reset', {}).then((r) => r.status);
  aiAdmin = () => this.request<{ settings: AiServerSettings; connections: AiConnectionDTO[]; models: AiModelDTO[]; chatgptShareAll?: boolean }>('GET', '/admin/ai');
  aiTaskModelStatus = () => this.request<{ status: AiTaskModelStatus | null }>('GET', '/admin/ai/task-model-status').then((r) => r.status);
  updateAiSettings = (patch: AiServerSettingsPatch) =>
    this.request<{ settings: AiServerSettings }>('PUT', '/admin/ai/settings', patch).then((r) => r.settings);
  createAiConnection = (input: Partial<AiConnectionInput> & Pick<AiConnectionInput, 'name' | 'type' | 'baseUrl'>) =>
    this.request<{ connection: AiConnectionDTO }>('POST', '/admin/ai/connections', input).then((r) => r.connection);
  updateAiConnection = (id: string, patch: AiConnectionPatch) => this.request<{ connection: AiConnectionDTO }>('PATCH', `/admin/ai/connections/${id}`, patch).then((r) => r.connection);
  deleteAiConnection = (id: string) => this.request('DELETE', `/admin/ai/connections/${id}`);
  testAiConnection = (id: string) => this.request<{ ok: true; count: number }>('POST', `/admin/ai/connections/${id}/test`, {});
  syncAiModels = (id: string) => this.request<{ added: number; models: AiModelDTO[] }>('POST', `/admin/ai/connections/${id}/sync`, {});
  updateAiModel = (id: string, patch: AiModelPatch) => this.request<{ model: AiModelDTO }>('PATCH', `/admin/ai/models/${id}`, patch).then((r) => r.model);
  deleteAiModel = (id: string) => this.request('DELETE', `/admin/ai/models/${id}`);
  aiOAuthStart = (id: string) => this.request<{ url: string }>('POST', `/admin/ai/connections/${id}/oauth/start`, {});
  aiOAuthComplete = (id: string, callbackUrl: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/oauth/complete`, { callbackUrl }).then((r) => r.connection);
  aiOAuthLogout = (id: string, opts?: { resetClient?: boolean }) =>
    this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/oauth/logout`, opts ?? {}).then((r) => r.connection);
  aiClaudeStatus = (check = false) => this.request<ClaudeCodeStatus>('GET', `/admin/ai/claude-code${check ? '?check=1' : ''}`);
  aiClaudeInstall = () => this.request<ClaudeCodeStatus>('POST', '/admin/ai/claude-code/install', {});
  aiClaudeUninstall = () => this.request<ClaudeCodeStatus>('DELETE', '/admin/ai/claude-code');
  aiClaudeLoginStart = (id: string) => this.request<{ url: string }>('POST', `/admin/ai/connections/${id}/claude/login/start`, {});
  aiClaudeLoginComplete = (id: string, code: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/claude/login/complete`, { code }).then((r) => r.connection);
  /** Current limits of the plan (claude.ai's usage page through the CLI). */
  aiCliUsage = (id: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/cli/usage`, {}).then((r) => r.connection);
  /** Gemini plan (2.32 G): the Antigravity CLI and the sign-in of a plan through a CLI (Claude Code or Antigravity). */
  aiAgyStatus = (check = false) => this.request<ClaudeCodeStatus>('GET', `/admin/ai/antigravity${check ? '?check=1' : ''}`);
  aiAgyInstall = () => this.request<ClaudeCodeStatus>('POST', '/admin/ai/antigravity/install', {});
  aiAgyUninstall = () => this.request<ClaudeCodeStatus>('DELETE', '/admin/ai/antigravity');
  aiCliLoginStart = (id: string) => this.request<{ url: string }>('POST', `/admin/ai/connections/${id}/cli/login/start`, {});
  aiCliLoginComplete = (id: string, code: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/cli/login/complete`, { code }).then((r) => r.connection);
  aiCliLogout = (id: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/cli/logout`, {}).then((r) => r.connection);
  aiClaudeLogout = (id: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/admin/ai/connections/${id}/claude/logout`, {}).then((r) => r.connection);
  aiStats = (days: number) => this.request<AiUsageStats>('GET', `/admin/ai/stats${this.q({ days: String(days) })}`);
  testAiWebSearch = (opts: { url?: string; engines?: string } = {}) =>
    this.request<{ count: number; results: { title: string; url: string; snippet: string }[]; unresponsive: string[] }>('POST', '/admin/ai/websearch/test', opts);
  aiWebSearchEngines = (url?: string) => this.request<{ engines: { name: string; enabled: boolean }[] }>('POST', '/admin/ai/websearch/engines', url ? { url } : {});

  aiConfig = () => this.request<AiClientConfig>('GET', '/ai/config');
  /* Personal AI connections & quota (`ai.connections`). */
  aiOwnConnections = () =>
    this.request<{ connections: AiConnectionDTO[]; models: AiModelDTO[]; cliStatus: { claudeCode: ClaudeCodeStatus; antigravity: ClaudeCodeStatus } }>('GET', '/ai/own/connections');
  aiOwnCreateConnection = (input: { name: string; type: UserConnectionType; baseUrl?: string; apiKey?: string; enabled?: boolean; headers?: Record<string, string> }) =>
    this.request<{ connection: AiConnectionDTO }>('POST', '/ai/own/connections', input).then((r) => r.connection);
  aiOwnUpdateConnection = (id: string, patch: { name?: string; baseUrl?: string; apiKey?: string; enabled?: boolean; headers?: Record<string, string> }) =>
    this.request<{ connection: AiConnectionDTO }>('PATCH', `/ai/own/connections/${id}`, patch).then((r) => r.connection);
  aiOwnDeleteConnection = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/own/connections/${id}`);
  aiOwnTestConnection = (id: string) => this.request<{ ok: true; count: number }>('POST', `/ai/own/connections/${id}/test`, {});
  aiOwnSyncConnection = (id: string) => this.request<{ added: number; models: AiModelDTO[]; gone?: number }>('POST', `/ai/own/connections/${id}/sync`, {});
  aiOwnAddModel = (connectionId: string, input: { modelId: string; displayName?: string; kind?: 'chat' | 'image' }) =>
    this.request<{ model: AiModelDTO }>('POST', `/ai/own/connections/${connectionId}/models`, input).then((r) => r.model);
  aiOwnOauthStart = (id: string) => this.request<{ url: string }>('POST', `/ai/own/connections/${id}/oauth/start`, {});
  aiOwnOauthComplete = (id: string, callbackUrl: string) =>
    this.request<{ connection: AiConnectionDTO }>('POST', `/ai/own/connections/${id}/oauth/complete`, { callbackUrl }).then((r) => r.connection);
  aiOwnOauthLogout = (id: string, opts?: { resetClient?: boolean }) =>
    this.request<{ connection: AiConnectionDTO }>('POST', `/ai/own/connections/${id}/oauth/logout`, opts ?? {}).then((r) => r.connection);
  aiOwnCliLoginStart = (id: string) => this.request<{ url: string }>('POST', `/ai/own/connections/${id}/cli/login/start`, {});
  aiOwnCliLoginComplete = (id: string, code: string) =>
    this.request<{ connection: AiConnectionDTO }>('POST', `/ai/own/connections/${id}/cli/login/complete`, { code }).then((r) => r.connection);
  aiOwnCliLoginLogout = (id: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/ai/own/connections/${id}/cli/login/logout`, {}).then((r) => r.connection);
  aiOwnCliUsage = (id: string) => this.request<{ connection: AiConnectionDTO }>('POST', `/ai/own/connections/${id}/cli/usage`, {}).then((r) => r.connection);
  aiOwnUpdateModel = (id: string, patch: Omit<AiModelPatch, 'isDefault' | 'access' | 'users' | 'groups' | 'sort'>) =>
    this.request<{ model: AiModelDTO }>('PATCH', `/ai/own/models/${id}`, patch).then((r) => r.model);
  aiOwnDeleteModel = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/own/models/${id}`);
  aiOwnUsage = (days = 7) => this.request<AiOwnUsageStats>('GET', `/ai/own/usage${this.q({ days: String(days) })}`);
  /** `limit` (2.24): how many of the newest chats; `more`: there are older ones. */
  aiChats = (opts: { q?: string; archived?: boolean; limit?: number } = {}) =>
    this.request<{ chats: AiChatSummary[]; folders: AiFolderDTO[]; more?: boolean }>('GET', `/ai/chats${this.q({ q: opts.q || undefined, archived: opts.archived ? '1' : undefined, limit: opts.limit ? String(opts.limit) : undefined })}`);
  /** Chats whose title or messages hold `q` (Spotlight: 8; the sidebar: more, or those of the archive). */
  searchAiChats = (q: string, opts: { limit?: number; archived?: boolean } = {}) =>
    this.request<{ hits: AiChatSearchHit[] }>('GET', `/ai/search${this.q({ q, limit: opts.limit ? String(opts.limit) : undefined, archived: opts.archived ? '1' : undefined })}`).then((r) => r.hits);
  /** Chats about notes of a vault (AI panel, 2.15.0). */
  aiVaultChats = (vaultId: string) => this.request<{ chats: AiVaultChat[] }>('GET', `/ai/vault-chats${this.q({ vaultId })}`).then((r) => r.chats);
  aiChat = (id: string) => this.request<{ chat: AiChatDTO }>('GET', `/ai/chats/${id}`).then((r) => r.chat);
  /** Polling (2.24, K1-06): with the last `stamp` the server answers `{unchanged: true}` while nothing changed. */
  aiChatSince = (id: string, since?: string) => this.request<{ chat?: AiChatDTO; stamp: string; unchanged?: boolean }>('GET', `/ai/chats/${id}${this.q({ since })}`);
  createAiChat = (input: { title?: string; folderId?: string | null; modelId?: string | null; temporary?: boolean } = {}) => this.request<{ chat: AiChatDTO }>('POST', '/ai/chats', input).then((r) => r.chat);
  updateAiChat = (
    id: string,
    patch: Partial<{ title: string; folderId: string | null; pinned: boolean; archived: boolean; modelId: string | null; systemPrompt: string; params: Partial<AiParams>; currentLeafId: string; tags: string[]; presetId: string | null; memory: AiChatMemoryMode }>,
  ) => this.request<{ chat: AiChatDTO }>('PATCH', `/ai/chats/${id}`, patch).then((r) => r.chat);
  /** `files: true` (2.24): the chat's library files that no other chat uses are deleted too. */
  deleteAiChat = (id: string, o: { files?: boolean } = {}) => this.request<{ ok: true; filesDeleted?: number }>('DELETE', `/ai/chats/${id}${o.files ? '?files=delete' : ''}`);
  /** Library files of a chat, and those only it uses (2.24: what "Dateien mit löschen" would take). */
  aiChatFilesCount = (id: string) => this.request<{ files: number; own: number }>('GET', `/ai/chats/${id}/files-count`);
  // 2.19 (K10): chats from a ChatGPT / Claude.ai export – upload with preview, import in the background, its progress.
  aiImportPreview = (name: string, data: Blob | ArrayBuffer) => this.request<{ preview: AiImportPreview }>('POST', `/ai/import/preview${this.q({ name })}`, data).then((r) => r.preview);
  aiImportDiscard = () => this.request('DELETE', '/ai/import/preview');
  aiImportStart = (input: AiImportStartInput) => this.request<{ job: AiImportJob }>('POST', '/ai/import', input).then((r) => r.job);
  aiImportJob = (id: string) => this.request<{ job: AiImportJob }>('GET', `/ai/import/jobs/${id}`).then((r) => r.job);
  cloneAiChat = (id: string) => this.request<{ chat: AiChatDTO }>('POST', `/ai/chats/${id}/clone`, {}).then((r) => r.chat);
  /** Keeps a temporary chat (2.26): it becomes a normal chat in place. */
  keepAiChat = (id: string) => this.request<{ chat: AiChatDTO }>('POST', `/ai/chats/${id}/keep`, {}).then((r) => r.chat);
  /** Fork (2.25, C1): the whole visible chat, or with `messageId` up to that message ("Ab hier forken"). */
  aiForkChat = (id: string, messageId?: string) => this.request<{ chat: AiChatDTO }>('POST', `/ai/chats/${id}/fork`, messageId ? { messageId } : {}).then((r) => r.chat);
  /** Original and forks of a chat for the fork bar (2.25, C1). */
  aiChatForks = (id: string) => this.request<AiChatForks>('GET', `/ai/chats/${id}/forks`);
  /* Sharing (2.25, Paket B): folders (viewer/editor) and chats (read only) with users and groups; no public link. */
  /** Whom the caller may share with: active users but the caller, the caller's groups (all for group managers). */
  aiShareTargets = () => this.request<AiShareTargets>('GET', '/ai/share-targets');
  /** "Mit mir geteilt": folders and chats of others the caller may read (`archived`: the owners' archived chats). */
  aiShared = (opts: { archived?: boolean } = {}) => this.request<AiSharedDTO>('GET', `/ai/shared${opts.archived ? '?archived=1' : ''}`);
  /** Share list of an own folder (owner only; 404 otherwise). */
  aiFolderShares = (id: string) => this.request<AiSharesDTO>('GET', `/ai/folders/${id}/shares`);
  /** Replaces the share list of an own folder (missing entries are revoked; an empty list ends sharing). */
  setAiFolderShares = (id: string, shares: AiFolderSharesInput['shares']) => this.request<AiSharesDTO>('PUT', `/ai/folders/${id}/shares`, { shares });
  /** Share list of an own chat (owner only). */
  aiChatShares = (id: string) => this.request<AiSharesDTO>('GET', `/ai/chats/${id}/shares`);
  /** Replaces the share list of an own chat (read only for everyone on it). */
  setAiChatShares = (id: string, shares: AiChatSharesInput['shares']) => this.request<AiSharesDTO>('PUT', `/ai/chats/${id}/shares`, { shares });
  editAiMessage = (id: string, content: string) => this.request<{ message: AiMessageDTO }>('PATCH', `/ai/messages/${id}`, { content }).then((r) => r.message);
  // 2.32 (F): helper profiles (subagents).
  aiHelpers = () => this.request<{ helpers: AiHelperDTO[] }>('GET', '/ai/helpers').then((r) => r.helpers);
  addAiHelper = (input: AiHelperInput) => this.request<{ helper: AiHelperDTO }>('POST', '/ai/helpers', input).then((r) => r.helper);
  updateAiHelper = (id: string, patch: Partial<AiHelperInput>) => this.request<{ helper: AiHelperDTO }>('PATCH', `/ai/helpers/${id}`, patch).then((r) => r.helper);
  deleteAiHelper = (id: string) => this.request('DELETE', `/ai/helpers/${id}`);
  aiMemories = () => this.request<{ memories: AiMemoryDTO[] }>('GET', '/ai/memories').then((r) => r.memories);
  addAiMemory = (content: string, place: { category?: AiMemoryCategory; topic?: string } = {}) => this.request<{ memory: AiMemoryDTO }>('POST', '/ai/memories', { content, ...place }).then((r) => r.memory);
  updateAiMemory = (id: string, patch: { content?: string; category?: AiMemoryCategory; topic?: string }) => this.request<{ memory: AiMemoryDTO }>('PATCH', `/ai/memories/${id}`, patch).then((r) => r.memory);
  sortAiMemories = () => this.request<{ memories: AiMemoryDTO[]; sorted: number; merged: number }>('POST', '/ai/memories/sort');
  deleteAiMemory = (id: string) => this.request('DELETE', `/ai/memories/${id}`);
  clearAiMemories = () => this.request('DELETE', '/ai/memories');
  // 2.24: own categories of the memory (the list holds the fixed ones too).
  aiMemoryCategories = () => this.request<{ categories: AiMemoryCategoryDTO[] }>('GET', '/ai/memory-categories').then((r) => r.categories);
  addAiMemoryCategory = (input: { name: string; description?: string }) => this.request<{ category: AiMemoryCategoryDTO }>('POST', '/ai/memory-categories', input).then((r) => r.category);
  updateAiMemoryCategory = (id: string, patch: { name?: string; description?: string }) => this.request<{ category: AiMemoryCategoryDTO }>('PATCH', `/ai/memory-categories/${id}`, patch).then((r) => r.category);
  deleteAiMemoryCategory = (id: string) => this.request<{ moved: number }>('DELETE', `/ai/memory-categories/${id}`);
  attachAiUrl = (url: string) => this.request<{ file: AiAttachment }>('POST', '/ai/files/url', { url }).then((r) => r.file);
  aiChatExport = (id: string, labels: { you: string; assistant: string; locale?: string; tz?: string }) => this.request<string>('GET', `/ai/chats/${id}/export${this.q(labels)}`);
  stopAiMessage = (id: string) => this.request<{ ok: boolean }>('POST', `/ai/messages/${id}/stop`, {});
  // 2.19 (KI-C): thumbs on an answer (K12), the choice in a comparison (K11), the context window of the next answer (K7).
  rateAiMessage = (id: string, input: AiFeedbackInput) => this.request<{ feedback: AiFeedback }>('PUT', `/ai/messages/${id}/feedback`, input).then((r) => r.feedback);
  unrateAiMessage = (id: string) => this.request('DELETE', `/ai/messages/${id}/feedback`);
  pickAiArena = (id: string, verdict: 'this' | 'tie' | 'bad') => this.request<{ chat: AiChatDTO }>('POST', `/ai/messages/${id}/arena`, { verdict }).then((r) => r.chat);
  aiContextUsage = (input: AiContextQuery) => this.request<{ usage: AiContextUsage }>('POST', '/ai/context', input).then((r) => r.usage);
  // Skills (2.14): the user's own and the global ones they may use; `admin` = the admin's global skills.
  aiSkills = () => this.request<{ skills: AiSkillDTO[] }>('GET', '/ai/skills').then((r) => r.skills);
  aiSkill = (id: string) => this.request<{ skill: AiSkillDetail }>('GET', `/ai/skills/${id}`).then((r) => r.skill);
  aiSkillFile = (id: string, path: string, admin = false) => this.request<{ path: string; size: number; text: string | null }>('GET', `${admin ? '/admin' : ''}/ai/skills/${id}/file${this.q({ path })}`);
  aiSkillExportPath = (id: string, admin = false) => `${admin ? '/admin' : ''}/ai/skills/${id}/export`;
  importAiSkill = (name: string, data: Blob | ArrayBuffer, opts: { replace?: boolean; admin?: boolean } = {}) =>
    this.request<AiSkillImportResult>('POST', `${opts.admin ? '/admin' : ''}/ai/skills/import${this.q({ name, ...(opts.replace ? { replace: '1' } : {}) })}`, data);
  importAiSkillUrl = (url: string, opts: { replace?: boolean; admin?: boolean } = {}) =>
    this.request<AiSkillImportResult>('POST', `${opts.admin ? '/admin' : ''}/ai/skills/import-url`, { url, ...(opts.replace ? { replace: true } : {}) });
  createAiSkill = (input: { name: string; description: string; body: string }) => this.request<{ skill: AiSkillDetail }>('POST', '/ai/skills', input).then((r) => r.skill);
  updateAiSkill = (id: string, patch: { name?: string; description?: string; body?: string; enabled?: boolean }) =>
    this.request<{ skill: AiSkillDetail }>('PATCH', `/ai/skills/${id}`, patch).then((r) => r.skill);
  deleteAiSkill = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/skills/${id}`);
  aiSandboxStatus = () => this.request<{ sandbox: { configured: boolean; ok: boolean; python?: string; tools?: string[]; error?: string } }>('GET', '/admin/ai/sandbox').then((r) => r.sandbox);
  // MCP servers (2.14). Admin: global servers; users: what they may use, their own servers, sign-ins, prompts, resources.
  /** Live voice mode (2.18 beta): status, a round trip through the speech server, the end-of-turn model. */
  adminAiLive = () => this.request<AiLiveAdminStatus>('GET', '/admin/ai/live');
  /** What the speech server offers: models, voices, languages (beta.3). */
  adminAiLiveDiscover = (part: 'tts' | 'stt') => this.request<AiLiveSpeechOffer>('GET', `/admin/ai/live/discover?part=${part}`);
  /** `tts`: speak a sentence (returned as WAV data URL); `stt`: speak it and recognize it again. */
  adminAiLiveTest = (part: 'tts' | 'stt' = 'stt') => this.request<AiLiveTestResult>('POST', '/admin/ai/live/test', { part });
  adminAiLiveTurnModel = (load: boolean) => this.request<AiLiveAdminStatus>(load ? 'POST' : 'DELETE', '/admin/ai/live/turn-model');
  /** Built-in speech models (2.18.0-beta.2): load starts the download in the background, the status shows the progress. */
  adminAiLiveModel = (id: string, load: boolean) => this.request<AiLiveAdminStatus>(load ? 'POST' : 'DELETE', `/admin/ai/live/models/${encodeURIComponent(id)}`);

  /** A voice of the live mode to listen to (WAV). */
  async aiLivePreview(voice: string): Promise<Blob> {
    const res = await reach(this.url('/ai/live/preview'), {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ voice }),
      credentials: this.token ? 'omit' : 'same-origin',
    });
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (await res.json()).message ?? message;
      } catch {
        /* not json */
      }
      throw new ApiError(res.status, 'error', message);
    }
    return res.blob();
  }
  /** One piece read aloud with the live mode's voice (2.19, K8; WAV). */
  async aiSpeak(text: string, voice?: string, signal?: AbortSignal): Promise<Blob> {
    const res = await reach(this.url('/ai/speak'), {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, ...(voice ? { voice } : {}) }),
      credentials: this.token ? 'omit' : 'same-origin',
      signal,
    });
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (await res.json()).message ?? message;
      } catch {
        /* not json */
      }
      throw new ApiError(res.status, 'error', message);
    }
    return res.blob();
  }
  /** The daily review of the start page (2.19, K6): the stored one and whether notes changed since; `make` asks the model. */
  aiDailyReview = (since: AiReviewSince, timeZone?: string) => this.request<AiDailyReviewState>('GET', `/ai/daily-review${this.q({ since, timeZone })}`);
  makeAiDailyReview = (input: { since: AiReviewSince; timeZone?: string; language?: 'de' | 'en' }) => this.request<{ review: AiDailyReviewDTO }>('POST', '/ai/daily-review', input).then((r) => r.review);
  /** The stored review as a section of a daily note, applied by the server on the live text (`create`: text of a new note). */
  insertAiDailyReview = (input: AiReviewInsertInput) => this.request<{ path: string; created: boolean }>('POST', '/ai/daily-review/insert', input);
  adminAiMcp = () => this.request<{ servers: AiMcpServerDTO[] }>('GET', '/admin/ai/mcp').then((r) => r.servers);
  createAdminAiMcp = (input: Partial<AiMcpServerInput> & Pick<AiMcpServerInput, 'name' | 'transport'>) => this.request<{ server: AiMcpServerDTO }>('POST', '/admin/ai/mcp', input).then((r) => r.server);
  updateAdminAiMcp = (id: string, patch: Partial<AiMcpServerInput>) => this.request<{ server: AiMcpServerDTO }>('PATCH', `/admin/ai/mcp/${id}`, patch).then((r) => r.server);
  deleteAdminAiMcp = (id: string) => this.request<{ ok: true }>('DELETE', `/admin/ai/mcp/${id}`);
  testAdminAiMcp = (id: string) => this.request<{ result: AiMcpTestResult }>('POST', `/admin/ai/mcp/${id}/test`, {}).then((r) => r.result);
  adminAiMcpLog = (id: string) => this.request<{ lines: string[] }>('GET', `/admin/ai/mcp/${id}/log`).then((r) => r.lines);
  importAdminAiMcp = (json: string) => this.request<{ servers: AiMcpServerDTO[] }>('POST', '/admin/ai/mcp/import', { json }).then((r) => r.servers);
  startAdminAiMcpOAuth = (id: string) => this.request<{ url: string }>('POST', `/admin/ai/mcp/${id}/oauth/start`, {});
  signOutAdminAiMcp = (id: string) => this.request<{ ok: true }>('DELETE', `/admin/ai/mcp/${id}/oauth`);
  aiMcp = () => this.request<{ servers: AiMcpUserServer[]; own: AiMcpServerDTO[]; canAdd: boolean }>('GET', '/ai/mcp');
  createAiMcp = (input: Partial<AiMcpServerInput> & Pick<AiMcpServerInput, 'name' | 'transport'>) => this.request<{ server: AiMcpServerDTO }>('POST', '/ai/mcp/own', input).then((r) => r.server);
  updateAiMcp = (id: string, patch: Partial<AiMcpServerInput>) => this.request<{ server: AiMcpServerDTO }>('PATCH', `/ai/mcp/own/${id}`, patch).then((r) => r.server);
  deleteAiMcp = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/mcp/own/${id}`);
  testAiMcp = (id: string) => this.request<{ result: AiMcpTestResult }>('POST', `/ai/mcp/${id}/test`, {}).then((r) => r.result);
  startAiMcpOAuth = (id: string) => this.request<{ url: string }>('POST', `/ai/mcp/${id}/oauth/start`, {});
  signOutAiMcp = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/mcp/${id}/oauth`);
  aiMcpPrompts = () => this.request<{ prompts: AiMcpPromptEntry[] }>('GET', '/ai/mcp/prompts').then((r) => r.prompts);
  aiMcpPrompt = (serverId: string, name: string, args: Record<string, string>) => this.request<{ text: string }>('POST', `/ai/mcp/${serverId}/prompt`, { name, arguments: args }).then((r) => r.text);
  aiMcpResources = () => this.request<{ resources: (AiMcpResourceInfo & { serverId: string; serverName: string })[] }>('GET', '/ai/mcp/resources').then((r) => r.resources);
  attachAiMcpResource = (serverId: string, uri: string) => this.request<{ file: AiAttachment }>('POST', `/ai/mcp/${serverId}/resource`, { uri }).then((r) => r.file);
  adminAiSkills = () => this.request<{ skills: AiSkillAdminDTO[] }>('GET', '/admin/ai/skills').then((r) => r.skills);
  createAdminAiSkill = (input: { name: string; description: string; body: string }) => this.request<{ skill: AiSkillAdminDTO }>('POST', '/admin/ai/skills', input).then((r) => r.skill);
  updateAdminAiSkill = (id: string, patch: AiSkillPatch) => this.request<{ skill: AiSkillAdminDTO }>('PATCH', `/admin/ai/skills/${id}`, patch).then((r) => r.skill);
  deleteAdminAiSkill = (id: string) => this.request<{ ok: true }>('DELETE', `/admin/ai/skills/${id}`);
  decideAiTool = (messageId: string, callId: string, decision: AiToolDecision) => this.request<{ ok: true }>('POST', `/ai/messages/${messageId}/tool-approval`, { callId, decision });
  /** The answer to a question of `ask_user` (2.20). */
  answerAiAsk = (messageId: string, callId: string, body: { skipped?: boolean; values?: Record<string, string | number | boolean | string[] | null> }) =>
    this.request<{ ok: true }>('POST', `/ai/messages/${messageId}/ask-answer`, { callId, ...body });
  /** Keeps the values of an interactive view of an answer (2.20). */
  saveAiUiState = (messageId: string, block: number, state: Record<string, unknown> | null) =>
    this.request<{ uiState: Record<string, Record<string, unknown>> }>('PUT', `/ai/messages/${messageId}/ui-state`, { block, state });
  /** Read-only rows from the vault for a view or mini app (2.20 extra "Daten aus dem Vault"). */
  aiUiData = (sources: Record<string, UiDataSource>, vaultId?: string) =>
    this.request<{ results: Record<string, UiDataResult> }>('POST', '/ai/ui-data', { sources, ...(vaultId ? { vaultId } : {}) }).then((r) => r.results);
  /** A road route through the stops of a view's map (2.20; 502 when the routing server fails, 409 when none is set up). */
  aiRoute = (points: [number, number][], profile?: 'driving' | 'cycling' | 'foot') => this.request<AiRouteResult>('POST', '/ai/route', { points, ...(profile ? { profile } : {}) });
  /** Mini apps ask the AI (2.20, `vault.ai.ask`): model and consent of an app, the consent, a question. */
  aiAppAskInfo = (target: AiAppAskTarget, model?: AppAskTier) => this.request<AiAppAskInfo>('POST', '/ai/app-ask/info', { target, ...(model ? { model } : {}) });
  aiAppAskConsent = (target: AiAppAskTarget, allow: boolean) => this.request<{ consent: boolean }>('POST', '/ai/app-ask/consent', { target, allow });
  aiAppAsk = (body: Omit<AiAppAskInput, 'json'> & { json?: unknown }) => this.request<AiAppAskResult>('POST', '/ai/app-ask', body);
  /** The gallery "Meine Apps" (2.20). */
  aiApps = () => this.request<{ apps: AiAppDTO[] }>('GET', '/ai/apps').then((r) => r.apps);
  aiApp = (id: string) => this.request<{ app: AiAppDTO }>('GET', `/ai/apps/${id}`).then((r) => r.app);
  createAiApp = (input: AiAppCreateInput) => this.request<{ app: AiAppDTO }>('POST', '/ai/apps', input).then((r) => r.app);
  updateAiApp = (id: string, patch: AiAppPatch) => this.request<{ app: AiAppDTO }>('PATCH', `/ai/apps/${id}`, patch).then((r) => r.app);
  deleteAiApp = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/apps/${id}`);
  /** 2.23: own order, categories, duplicate and "Bearbeiten lassen" with versions in "Meine Apps". */
  reorderAiApps = (input: AiAppOrderInput) => this.request<{ apps: AiAppDTO[] }>('PUT', '/ai/apps/order', input).then((r) => r.apps);
  duplicateAiApp = (id: string, title?: string) => this.request<{ app: AiAppDTO }>('POST', `/ai/apps/${id}/duplicate`, title ? { title } : {}).then((r) => r.app);
  editAiApp = (id: string, body: { ask: string; modelId?: string }) => this.request<{ app: AiAppDTO }>('POST', `/ai/apps/${id}/edit`, body).then((r) => r.app);
  setAiAppVersion = (id: string, index: number) => this.request<{ app: AiAppDTO }>('PUT', `/ai/apps/${id}/version`, { index }).then((r) => r.app);
  aiAppCategories = () => this.request<{ categories: AiAppCategoryDTO[] }>('GET', '/ai/apps/categories').then((r) => r.categories);
  createAiAppCategory = (name: string) => this.request<{ category: AiAppCategoryDTO }>('POST', '/ai/apps/categories', { name }).then((r) => r.category);
  updateAiAppCategory = (id: string, patch: { name?: string }) => this.request<{ category: AiAppCategoryDTO }>('PATCH', `/ai/apps/categories/${id}`, patch).then((r) => r.category);
  deleteAiAppCategory = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/apps/categories/${id}`);
  reorderAiAppCategories = (ids: string[]) => this.request<{ categories: AiAppCategoryDTO[] }>('PUT', '/ai/apps/categories/order', { ids }).then((r) => r.categories);
  /** "Bearbeiten lassen" (2.20): a new version of a view of an answer, made by the model. */
  editAiUiBlock = (messageId: string, body: { block: number; ask: string; modelId?: string }) =>
    this.request<{ extra: AiMessageExtra }>('POST', `/ai/messages/${messageId}/ui-edit`, body).then((r) => r.extra);
  /** Shows another version of a view (2.20). */
  setAiUiVersion = (messageId: string, block: number, current: number) =>
    this.request<{ extra: AiMessageExtra }>('PUT', `/ai/messages/${messageId}/ui-version`, { block, current }).then((r) => r.extra);
  aiToolGrants = () => this.request<{ grants: AiToolGrantDTO[] }>('GET', '/ai/tool-grants').then((r) => r.grants);
  revokeAiToolGrant = (source?: string, tool?: string) =>
    this.request<{ ok: true }>('DELETE', `/ai/tool-grants${source && tool ? `?source=${encodeURIComponent(source)}&tool=${encodeURIComponent(tool)}` : ''}`);
  createAiFolder = (name: string) => this.request<{ folder: AiFolderDTO }>('POST', '/ai/folders', { name }).then((r) => r.folder);
  updateAiFolder = (id: string, patch: { name?: string; sort?: number; settings?: AiFolderSettings }) => this.request<{ folder: AiFolderDTO }>('PATCH', `/ai/folders/${id}`, patch).then((r) => r.folder);
  reorderAiFolders = (ids: string[]) => this.request<{ folders: AiFolderDTO[] }>('PUT', '/ai/folders/order', { ids }).then((r) => r.folders);
  deleteAiFolder = (id: string) => this.request('DELETE', `/ai/folders/${id}`);
  /** The fixed knowledge of a chat folder (2.19, K3). */
  aiFolderKnowledge = (id: string) => this.request<AiFolderKnowledgeDTO>('GET', `/ai/folders/${id}/knowledge`);
  addAiFolderKnowledge = (id: string, input: AiFolderKnowledgeAdd) => this.request<AiFolderKnowledgeDTO>('POST', `/ai/folders/${id}/knowledge`, input);
  aiKnowledgeVaults = (id: string) => this.request<{ items: AiKnowledgeVaultPick[] }>('GET', `/ai/folders/${id}/knowledge/vaults`).then((r) => r.items);
  removeAiFolderKnowledge = (id: string, itemId: string) => this.request<AiFolderKnowledgeDTO>('DELETE', `/ai/folders/${id}/knowledge/${itemId}`);
  /** The knowledge of a single chat (2.24, "Wissen für diesen Chat"): vaults, folders and notes. */
  aiChatKnowledge = (chatId: string) => this.request<AiFolderKnowledgeDTO>('GET', `/ai/chats/${chatId}/knowledge`);
  addAiChatKnowledge = (chatId: string, input: AiFolderKnowledgeAdd) => this.request<AiFolderKnowledgeDTO>('POST', `/ai/chats/${chatId}/knowledge`, input);
  removeAiChatKnowledge = (chatId: string, itemId: string) => this.request<AiFolderKnowledgeDTO>('DELETE', `/ai/chats/${chatId}/knowledge/${itemId}`);
  /** The vault picker of a new chat (R2-F07): nothing added yet. */
  aiDraftKnowledgeVaults = () => this.request<{ items: AiKnowledgeVaultPick[] }>('GET', '/ai/knowledge/vaults').then((r) => r.items);
  aiChatKnowledgeVaults = (chatId: string) => this.request<{ items: AiKnowledgeVaultPick[] }>('GET', `/ai/chats/${chatId}/knowledge/vaults`).then((r) => r.items);
  /** Notes and folders for the note menu of the chat input (2.19, K1); `vaultId` first. */
  aiNotePicks = (q: string, vaultId?: string) => this.request<{ items: AiNotePick[] }>('GET', `/ai/note-picks${this.q({ q, vaultId })}`).then((r) => r.items);
  aiPresets = () => this.request<{ presets: AiPresetDTO[] }>('GET', '/ai/presets').then((r) => r.presets);
  reorderAiPresets = (ids: string[]) => this.request<{ presets: AiPresetDTO[] }>('PUT', '/ai/presets/order', { ids }).then((r) => r.presets);
  saveAiPreset = (id: string | null, input: AiPresetInput) =>
    this.request<{ preset: AiPresetDTO }>(id ? 'PATCH' : 'POST', id ? `/ai/presets/${id}` : '/ai/presets', input).then((r) => r.preset);
  deleteAiPreset = (id: string) => this.request('DELETE', `/ai/presets/${id}`);
  uploadAiFile = (name: string, data: Blob | ArrayBuffer, o: { temporary?: boolean } = {}) =>
    this.request<{ file: AiAttachment }>('POST', `/ai/files${this.q({ name, ...(o.temporary ? { temporary: '1' } : {}) })}`, data).then((r) => r.file);
  aiFilePath = (id: string) => `/ai/files/${id}`;
  /** A library file's page in miniature (2.23; WebP, 404 when there is none). */
  aiFileThumbPath = (id: string) => `/ai/files/${id}/thumb`;
  aiChatFiles = (chatId: string) => this.request<{ files: AiChatFiles }>('GET', `/ai/chats/${chatId}/files`).then((r) => r.files);
  deleteAiChatFile = (chatId: string, fileId: string) => this.request<{ ok: true }>('DELETE', `/ai/chats/${chatId}/files/${fileId}`);
  aiWorkspaceFilePath = (chatId: string, path: string) => `/ai/chats/${chatId}/workspace/file?path=${encodeURIComponent(path)}`;
  /** Preview of a chat file / a workspace file (2.23): converted on the server (Office, tables, text). */
  /** The file library "Dateien" (2.23). */
  aiLibrary = (q: AiLibraryQuery = {}) => this.request<AiLibraryPage>('GET', `/ai/library${this.q({ ...q, limit: q.limit === undefined ? undefined : String(q.limit) })}`);
  aiLibraryUsage = () => this.request<{ usage: AiLibraryUsage }>('GET', '/ai/library/usage').then((r) => r.usage);
  /** The chats and folders that lose these files when they are deleted. */
  aiLibraryUses = (ids: string[]) => this.request<{ chats: AiLibraryChatRef[]; chatCount: number; folders: AiLibraryChatRef[] }>('POST', '/ai/library/uses', { ids });
  uploadAiLibraryFile = (name: string, data: Blob | ArrayBuffer) => this.request<{ file: AiLibraryFile }>('POST', `/ai/library/files${this.q({ name })}`, data).then((r) => r.file);
  renameAiLibraryFile = (id: string, name: string) => this.request<{ file: AiLibraryFile }>('PATCH', `/ai/library/${id}`, { name }).then((r) => r.file);
  /** 2.32 (D): folders of "Dateien". */
  aiLibraryFolders = () => this.request<{ folders: AiLibraryFolder[] }>('GET', '/ai/library/folders').then((r) => r.folders);
  createAiLibraryFolder = (name: string, parentId: string | null = null) => this.request<{ folder: AiLibraryFolder }>('POST', '/ai/library/folders', { name, parentId }).then((r) => r.folder);
  updateAiLibraryFolder = (id: string, patch: { name?: string; parentId?: string | null }) => this.request<{ folder: AiLibraryFolder }>('PATCH', `/ai/library/folders/${id}`, patch).then((r) => r.folder);
  deleteAiLibraryFolder = (id: string) => this.request<{ ok: true }>('DELETE', `/ai/library/folders/${id}`);
  moveAiLibraryFiles = (ids: string[], folderId: string | null) => this.request<{ moved: number }>('POST', '/ai/library/move', { ids, folderId }).then((r) => r.moved);
  deleteAiLibraryFiles = (ids: string[]) => this.request<{ deleted: string[] }>('DELETE', '/ai/library', { ids }).then((r) => r.deleted);
  aiLibraryZipPath = (ids: string[]) => `/ai/library/zip?ids=${ids.map(encodeURIComponent).join(',')}`;
  aiFilePreview = (id: string) => this.request<{ preview: AiFilePreview }>('GET', `/ai/files/${id}/preview`).then((r) => r.preview);
  aiWorkspacePreview = (chatId: string, path: string) => this.request<{ preview: AiFilePreview }>('GET', `/ai/chats/${chatId}/workspace/preview?path=${encodeURIComponent(path)}`).then((r) => r.preview);
  deleteAiWorkspaceFile = (chatId: string, path?: string) => this.request<{ ok: true }>('DELETE', `/ai/chats/${chatId}/workspace${path ? `?path=${encodeURIComponent(path)}` : ''}`);
  aiChatToolGrants = (chatId: string) => this.request<{ grants: AiToolGrantDTO[] }>('GET', `/ai/chats/${chatId}/tool-grants`).then((r) => r.grants);
  revokeAiChatToolGrant = (chatId: string, source?: string, tool?: string) =>
    this.request<{ ok: true }>('DELETE', `/ai/chats/${chatId}/tool-grants${source && tool ? `?source=${encodeURIComponent(source)}&tool=${encodeURIComponent(tool)}` : ''}`);
  aiMcpUserTools = (id: string) => this.request<{ tools: AiMcpToolInfo[] }>('GET', `/ai/mcp/${id}/tools`).then((r) => r.tools);
  setAiMcpPrefs = (id: string, policy: Record<string, AiMcpToolPolicy>) => this.request<{ ok: true }>('PUT', `/ai/mcp/${id}/prefs`, { policy });

  /** Sends a message (or regenerates an answer) and yields the streamed events. */
  aiStream<T = AiStreamEvent>(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<T> {
    return this.sse<T>('POST', path, body, signal);
  }

  /**
   * The live channel of Ask AI (2.25, D1): what changed in the user's chats, folders and tasks, as long as `signal`
   * lets it run. Read with `fetch` rather than EventSource so the native apps can send their bearer token.
   */
  aiEvents(signal?: AbortSignal): AsyncGenerator<AiLiveEvent> {
    return this.sse<AiLiveEvent>('GET', '/ai/events', undefined, signal);
  }

  /* ---------------- notifications (2.32, E) ---------------- */

  notifications = (before?: string) => this.request<{ notifications: NotificationDTO[]; unread: number; more: boolean }>('GET', `/notifications${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  readNotifications = (ids: string[] | 'all') => this.request<{ unread: number }>('POST', '/notifications/read', ids === 'all' ? { all: true } : { ids });
  deleteNotification = (id: string) => this.request<{ unread: number }>('DELETE', `/notifications/${encodeURIComponent(id)}`);
  /** The live channel of every signed-in user (2.32): notifications and their read state, as long as `signal` lets it run. */
  userEvents(signal?: AbortSignal, tab?: string): AsyncGenerator<UserLiveEvent> {
    return this.sse<UserLiveEvent>('GET', tab ? `/events?tab=${encodeURIComponent(tab)}` : '/events', undefined, signal);
  }
  /** The chat this tab shows in front (2.32, N-14): its finished answers are not noted, its old notes go. */
  notifyViewing = (tab: string, chatId: string | null) => this.request<{ ok: boolean }>('POST', '/notifications/viewing', { tab, chatId });

  private async *sse<T>(method: 'GET' | 'POST', path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<T> {
    const res = await reach(this.url(path), {
      method,
      headers: this.headers(method === 'POST' ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' } : { Accept: 'text/event-stream' }),
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      credentials: this.token ? 'omit' : 'same-origin',
      signal,
    });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      let code = 'error';
      let message = res.statusText || `HTTP ${res.status}`;
      try {
        const b = await res.json();
        code = b.error ?? code;
        message = b.message ?? message;
      } catch {
        /* not json */
      }
      if (res.status === 401) this.onUnauthorized?.();
      throw new ApiError(res.status, code, message);
    }
    const queue: T[] = [];
    const parser = createSseParser((_event, data) => {
      try {
        queue.push(JSON.parse(data) as T);
      } catch {
        /* ignore malformed events */
      }
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(dec.decode(value, { stream: true }));
        while (queue.length) yield queue.shift()!;
      }
      parser.push(dec.decode());
      parser.end();
      while (queue.length) yield queue.shift()!;
    } finally {
      reader.releaseLock();
    }
  }
  sendAiMessage = (
    chatId: string,
    input: {
      parentId: string | null;
      content: string;
      attachments?: string[];
      modelId?: string;
      webSearch?: boolean;
      think?: boolean | null;
      effort?: AiEffort;
      skills?: string[];
      mcp?: string[];
      tools?: { code?: boolean; vault?: boolean; skills?: boolean; images?: boolean };
      context?: AiNoteContextInput;
      /** Notes and folders as context, "Vault-Wissen" and its vault (2.19, K1/K2). */
      notes?: AiNoteRef[];
      vaultKnowledge?: boolean;
      vaultScope?: string;
      /** A question to an image model (2.17.0). */
      image?: AiImageAsk;
    },
    signal?: AbortSignal,
  ) => this.aiStream(`/ai/chats/${chatId}/messages`, input, signal);
  /** A text action on a selection (2.15.0): streamed, nothing stored. */
  aiTransform = (input: AiTransformInput, signal?: AbortSignal) => this.aiStream<AiTransformEvent>('/ai/transform', input, signal);
  /** `compare` (2.19, K11): the new answer stands next to `messageId` until one is picked. */
  regenerateAiMessage = (messageId: string, modelId?: string, signal?: AbortSignal, compare = false) =>
    this.aiStream(`/ai/messages/${messageId}/regenerate`, { ...(modelId ? { modelId } : {}), ...(compare ? { compare: true } : {}) }, signal);

  /* ---------------- queue, interrupt, goals (2.22) ---------------- */
  aiChatQueue = (chatId: string) => this.request<{ queue: AiChatQueueState }>('GET', `/ai/chats/${chatId}/queue`).then((r) => r.queue);
  /** Queued – or sent at once when nothing runs in the chat (`sent`: the new messages; the answer runs on the server). */
  queueAiMessage = (chatId: string, input: AiQueueInput) =>
    this.request<{ queued: AiQueuedMessageDTO | null; sent: { userMessage: AiMessageDTO | null; answer: AiMessageDTO } | null; queue: AiChatQueueState }>('POST', `/ai/chats/${chatId}/queue`, input);
  updateAiQueued = (chatId: string, itemId: string, content: string) => this.request<{ queue: AiChatQueueState }>('PATCH', `/ai/chats/${chatId}/queue/${itemId}`, { content }).then((r) => r.queue);
  deleteAiQueued = (chatId: string, itemId: string) => this.request<{ queue: AiChatQueueState }>('DELETE', `/ai/chats/${chatId}/queue/${itemId}`).then((r) => r.queue);
  reorderAiQueue = (chatId: string, ids: string[]) => this.request<{ queue: AiChatQueueState }>('PUT', `/ai/chats/${chatId}/queue/order`, { ids }).then((r) => r.queue);
  /** "Fortsetzen" after a stop or an error. */
  resumeAiQueue = (chatId: string) => this.request<{ queue: AiChatQueueState }>('POST', `/ai/chats/${chatId}/queue/resume`, {}).then((r) => r.queue);
  setAiGoal = (chatId: string, input: AiGoalSet) => this.request<{ goal: AiGoalDTO }>('PUT', `/ai/chats/${chatId}/goal`, input).then((r) => r.goal);
  updateAiGoal = (chatId: string, patch: AiGoalPatch) => this.request<{ goal: AiGoalDTO }>('PATCH', `/ai/chats/${chatId}/goal`, patch).then((r) => r.goal);
  deleteAiGoal = (chatId: string) => this.request('DELETE', `/ai/chats/${chatId}/goal`);
  /** 2.24 (V9): tools a goal may allow beforehand (the catalog of scheduled tasks). */
  aiGoalTools = () => this.request<AiScheduleToolCatalog>('GET', '/ai/goal-tools');
  /** Stops the running answer and sends the correction as an answer to its partial text (streamed like a question). */
  interruptAiMessage = (answerId: string, input: AiQueueInput, signal?: AbortSignal) => this.aiStream(`/ai/messages/${answerId}/interrupt`, input, signal);

  /* ---------------- scheduled tasks (2.22) ---------------- */
  aiSchedules = () => this.request<{ schedules: AiScheduleDTO[] }>('GET', '/ai/schedules').then((r) => r.schedules);
  aiSchedule = (id: string) => this.request<{ schedule: AiScheduleDTO }>('GET', `/ai/schedules/${id}`).then((r) => r.schedule);
  createAiSchedule = (input: AiScheduleCreateInput) => this.request<{ schedule: AiScheduleDTO }>('POST', '/ai/schedules', input).then((r) => r.schedule);
  updateAiSchedule = (id: string, patch: AiSchedulePatch) => this.request<{ schedule: AiScheduleDTO }>('PATCH', `/ai/schedules/${id}`, patch).then((r) => r.schedule);
  deleteAiSchedule = (id: string) => this.request('DELETE', `/ai/schedules/${id}`);
  /** "Jetzt ausführen" (429 while the AI is busy for the user, 409 while the task runs). */
  runAiSchedule = (id: string) => this.request<{ run: AiScheduleRunDTO }>('POST', `/ai/schedules/${id}/run`, {}).then((r) => r.run);
  aiScheduleRuns = (id: string, limit?: number) => this.request<{ runs: AiScheduleRunDTO[] }>('GET', `/ai/schedules/${id}/runs${limit ? `?limit=${limit}` : ''}`).then((r) => r.runs);
  /** A run that needed the user was looked at. */
  seenAiScheduleRun = (id: string, runId: string) => this.request('POST', `/ai/schedules/${id}/runs/${runId}/seen`, {});
  /** Allows tools (`source:grantKey`) afterwards, e.g. one a run turned down (`runId`: that run is marked as seen). */
  allowAiScheduleTools = (id: string, keys: string[], runId?: string) => this.request<{ schedule: AiScheduleDTO }>('POST', `/ai/schedules/${id}/allow`, { keys, ...(runId ? { runId } : {}) }).then((r) => r.schedule);
  /** 2.22: tools a task may be allowed (those that ask first), and those that run anyway. */
  aiScheduleTools = (opts: { all?: boolean; skills?: string[] } = {}) => {
    // 2.24: `all` lists every built-in tool and MCP server (tab "Zugriff"), `skills` adds the tools of these skills.
    const q = [opts.all ? 'all=1' : '', opts.skills?.length ? `skills=${opts.skills.map(encodeURIComponent).join(',')}` : ''].filter(Boolean).join('&');
    return this.request<AiScheduleToolCatalog>('GET', `/ai/schedules/tools${q ? `?${q}` : ''}`);
  };
  /** 2.24: stops the run of a task going on ("Lauf stoppen"; it ends as „Gestoppt“). */
  stopAiScheduleRun = (id: string, runId: string) => this.request('POST', `/ai/schedules/${id}/runs/${runId}/stop`, {});
  /** Runs that need the user (badge of the sidebar); `enabled: false` while the admin switched the feature off. */
  aiScheduleAttention = () => this.request<{ count: number; enabled: boolean }>('GET', '/ai/schedules/attention');

  /* ---------------- pictures (2.17.0) ---------------- */
  /** A picture without a chat (editor, mask editor, gallery): progress, intermediate pictures, then the result. */
  aiImage = (input: AiImageRequestInput, signal?: AbortSignal) => this.aiStream<AiImageEvent>('/ai/images', input, signal);
  aiImages = (opts: { cursor?: string; q?: string; model?: string } = {}) => this.request<AiImageGalleryPage>('GET', `/ai/images${this.q(opts)}`);
  aiImageInfo = (id: string) => this.request<{ image: AiGeneratedImage | null }>('GET', `/ai/images/${id}`).then((r) => r.image);
  deleteAiImage = (id: string) => this.request('DELETE', `/ai/images/${id}`);
  /** Saves a picture of the AI into a vault (attachment folder of `notePath`; `embed` appends ![[…]] to it). */
  saveAiImage = (fileId: string, input: { vaultId: string; folder?: string; name?: string; notePath?: string; embed?: boolean }) =>
    this.request<{ path: string; embedded: boolean }>('POST', `/ai/files/${fileId}/save`, input);
  addAiModel = (connectionId: string, input: { modelId: string; displayName?: string; kind?: 'chat' | 'image' }) =>
    this.request<{ model: AiModelDTO }>('POST', `/admin/ai/connections/${connectionId}/models`, input).then((r) => r.model);
  aiWorkflows = (connectionId: string) => this.request<{ workflows: AiComfyWorkflowDTO[] }>('GET', `/admin/ai/connections/${connectionId}/workflows`).then((r) => r.workflows);
  addAiWorkflow = (connectionId: string, name: string, workflow: Record<string, unknown>) =>
    this.request<{ workflow: AiComfyWorkflowDTO; model: AiModelDTO }>('POST', `/admin/ai/connections/${connectionId}/workflows`, { name, workflow });
  deleteAiWorkflow = (connectionId: string, id: string) => this.request('DELETE', `/admin/ai/connections/${connectionId}/workflows/${id}`);
}

/** A question for the queue or an interrupt (2.22): like a message, without the place in the tree. */
export type AiQueueInput = Omit<AiQueueAdd, 'attachments'> & { attachments?: string[] };

export interface AiLiveModelStatus {
  id: string;
  kind: 'stt' | 'tts';
  name: string;
  size: number;
  ready: boolean;
  downloading: boolean;
  received: number;
  error: string | null;
}

export interface AiLiveAdminStatus {
  turnModel: boolean;
  turnDownloading: boolean;
  turnError: string | null;
  sessions: number;
  models: AiLiveModelStatus[];
}

export interface AiLiveSpeechOffer {
  models: string[];
  voices: string[];
  /** Language codes ("de"). */
  languages: string[];
  source: 'server' | 'known' | 'mixed';
  problems: string[];
}

export type AiLiveTestResult =
  | {
      ok: true;
      part: 'tts' | 'stt';
      sentence: string;
      voice: string;
      ttsFirstAudioMs: number | null;
      ttsMs: number;
      seconds: number;
      ttsEngine: 'builtin' | 'server';
      /** Where the speech output ran ("Piper", "http://… · model"). */
      ttsWhere: string;
      /** part tts: the sentence as WAV data URL. */
      audio?: string;
      /** part stt: */
      heard?: string;
      sttMs?: number;
      sttEngine?: 'builtin' | 'server';
      sttWhere?: string;
    }
  | { ok: false; step: 'tts' | 'stt'; error: string; where?: string };
