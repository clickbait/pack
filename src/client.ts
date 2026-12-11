import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HUB_PORT, HUB_BUILD, HUB_HOST, formatBoardUrl, getHubFilePath, resolveDataDir } from "./hub.js";
import type {
  BatchCreateTasksInput, CreatePostInput, CreatePostResult, CreateSessionInput, CreateTaskInput,
  HealthResponse, HubInfo, JoinMemberInput, JoinMemberResult, ListSessionsResponse, ListTasksOptions,
  ManageChannelInput, ManageChannelResult, ManageToolInput, ManageToolResult, Member, PackTool, MemberState, OwnershipConflict, ReadPostsOptions, ReadPostsResult,
  Session, SessionResponse, TaskBoardSummary, TaskDeleteResult, TaskGetResult, TaskListResult, TaskMutationResult,
  UpdateMemberInput, UpdateSessionInput, UpdateTaskInput,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIMEOUT_MS = 5_000;

export class PackHubError extends Error {
  constructor(message: string, readonly statusCode = 500, readonly body?: unknown) {
    super(message);
    this.name = "PackHubError";
  }
}

export interface EnsureHubOptions { port?: number; dataDir?: string; timeoutMs?: number; hubUrl?: string; cliPath?: string; }
export interface PackHubClientOptions { baseUrl?: string; dataDir?: string; port?: number; autoStart?: boolean; timeoutMs?: number; }

const cleanUrl = (url: string): string => url.trim().replace(/\/+$/, "");
const resolvePort = (port?: number): number => {
  if (port !== undefined && Number.isFinite(port)) return port;
  const raw = process.env.PACK_PORT ?? process.env.T3_PACK_PORT;
  const env = Number(raw);
  return raw && Number.isFinite(env) ? env : DEFAULT_HUB_PORT;
};

export function readHubInfo(dataDir?: string): HubInfo | null {
  const file = getHubFilePath(dataDir);
  if (!fs.existsSync(file)) return null;
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<HubInfo>;
    if (typeof p.url === "string" && typeof p.port === "number" && typeof p.pid === "number") {
      return { pid: p.pid, port: p.port, url: cleanUrl(p.url), startedAt: typeof p.startedAt === "string" ? p.startedAt : "" };
    }
  } catch { /* ignore */ }
  return null;
}

export async function checkHubHealth(baseUrl: string, timeoutMs = 1_500): Promise<HealthResponse | null> {
  try {
    const res = await fetch(`${cleanUrl(baseUrl)}/health`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<HealthResponse>;
    return data?.ok === true && typeof data.port === "number" ? (data as HealthResponse) : null;
  } catch { return null; }
}

function resolveCliArgs(customCliPath?: string): string[] {
  if (customCliPath) return [path.resolve(customCliPath), "hub"];
  for (const p of [path.resolve(__dirname, "cli.js"), path.resolve(__dirname, "..", "dist", "cli.js")]) {
    if (fs.existsSync(p)) return [p, "hub"];
  }
  const tsEntry = path.resolve(__dirname, "cli.ts");
  if (fs.existsSync(tsEntry)) return ["--import", "tsx", tsEntry, "hub"];
  throw new Error("Unable to locate pack CLI entrypoint. Run `npm run build` first.");
}

export async function ensureHubRunning(opts: EnsureHubOptions = {}): Promise<HubInfo> {
  if (opts.hubUrl) {
    const url = cleanUrl(opts.hubUrl);
    const health = await checkHubHealth(url);
    if (health) return { pid: health.pid, port: health.port, url, startedAt: new Date().toISOString() };
    throw new PackHubError(`Configured Pack Hub at ${url} is not reachable`, 503);
  }
  const dataDir = resolveDataDir(opts.dataDir);
  const targetPort = resolvePort(opts.port);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const probe = async (ms = 1_500): Promise<(HubInfo & { build?: number }) | null> => {
    const info = readHubInfo(dataDir);
    if (info && (opts.port === undefined || opts.port === 0 || info.port === opts.port)) {
      const h = await checkHubHealth(info.url, ms);
      if (h) return { ...info, pid: h.pid, port: h.port, build: h.build };
    }
    if (targetPort > 0) {
      const url = `http://${HUB_HOST}:${targetPort}`;
      const h = await checkHubHealth(url, ms);
      if (h) return { pid: h.pid, port: h.port, url, startedAt: new Date().toISOString(), build: h.build };
    }
    return null;
  };

  const existing = await probe();
  if (existing) {
    // Kill only a pid this data dir recorded, so a foreign service on the port cannot name a victim.
    const stale = existing.build !== undefined && existing.build < HUB_BUILD && readHubInfo(dataDir)?.pid === existing.pid;
    if (!stale) return existing;
    try { process.kill(existing.pid); } catch { /* already gone */ }
    for (let i = 0; i < 30 && await probe(300); i++) await new Promise((r) => setTimeout(r, 100));
  }

  const child = spawn(process.execPath, resolveCliArgs(opts.cliPath), {
    detached: true, stdio: "ignore", windowsHide: true,
    env: { ...process.env, PACK_DATA_DIR: dataDir, PACK_PORT: String(targetPort) },
  });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const live = await probe(500);
    if (live) return live;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new PackHubError(`Timed out after ${timeoutMs}ms waiting for Pack Hub on port ${targetPort}`, 503);
}

export class PackHubClient {
  private resolvedBaseUrl?: string;
  private readonly dataDir?: string;
  private readonly port?: number;
  private readonly autoStart: boolean;
  private readonly timeoutMs: number;

  constructor(baseUrlOrOpts?: string | PackHubClientOptions) {
    const o = typeof baseUrlOrOpts === "string" ? { baseUrl: baseUrlOrOpts, autoStart: false } : (baseUrlOrOpts ?? {});
    this.resolvedBaseUrl = o.baseUrl ? cleanUrl(o.baseUrl) : undefined;
    this.dataDir = o.dataDir;
    this.port = o.port;
    this.autoStart = o.autoStart ?? !o.baseUrl;
    this.timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get baseUrl(): string | undefined { return this.resolvedBaseUrl; }
  boardUrl(sessionId?: string): string {
    return formatBoardUrl(this.resolvedBaseUrl ?? `http://${HUB_HOST}:${resolvePort(this.port)}`, sessionId);
  }

  async getBaseUrl(): Promise<string> {
    if (this.resolvedBaseUrl) return this.resolvedBaseUrl;
    if (this.autoStart) {
      this.resolvedBaseUrl = (await ensureHubRunning({ dataDir: this.dataDir, port: this.port, timeoutMs: this.timeoutMs })).url;
      return this.resolvedBaseUrl;
    }
    this.resolvedBaseUrl = readHubInfo(this.dataDir)?.url ?? `http://${HUB_HOST}:${resolvePort(this.port)}`;
    return this.resolvedBaseUrl;
  }

  async getBoardUrl(sessionId?: string): Promise<string> { return formatBoardUrl(await this.getBaseUrl(), sessionId); }

  private async request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, retry = true): Promise<T> {
    const base = await this.getBaseUrl();
    let res: Response;
    try {
      res = await fetch(`${base}${route}`, {
        method,
        headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if (this.autoStart && retry) { this.resolvedBaseUrl = undefined; await this.getBaseUrl(); return this.request<T>(method, route, body, false); }
      throw new PackHubError(`Failed to connect to Pack Hub at ${base}: ${err instanceof Error ? err.message : String(err)}`, 503);
    }

    const raw = await res.text();
    let parsed: unknown;
    if (raw) { try { parsed = JSON.parse(raw); } catch { parsed = raw; } }
    if (!res.ok) {
      const errField = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;
      const msg = (typeof errField === "string" && errField) || (typeof parsed === "string" && parsed.trim()) || `Pack Hub HTTP ${res.status}`;
      throw new PackHubError(msg, res.status, parsed);
    }
    return parsed as T;
  }

  private sid = (sessionId?: string): string => encodeURIComponent(sessionId?.trim() || "active");

  health = (): Promise<HealthResponse> => this.request("GET", "/health");
  listSessions = (): Promise<ListSessionsResponse> => this.request("GET", "/api/sessions");
  createSession = (input: CreateSessionInput = {}): Promise<SessionResponse> => this.request("POST", "/api/sessions", input);
  getSession = (sessionId?: string): Promise<SessionResponse> => this.request("GET", `/api/sessions/${this.sid(sessionId)}`);
  updateSession = (sessionId: string | undefined, patch: UpdateSessionInput): Promise<{ session: Session }> =>
    this.request("PATCH", `/api/sessions/${this.sid(sessionId)}`, patch);
  joinMember = (sessionId: string | undefined, input: JoinMemberInput): Promise<JoinMemberResult & { boardUrl: string }> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/members`, input);
  updateMember = (sessionId: string | undefined, name: string, patch: UpdateMemberInput): Promise<{
    member: Member;
    ownershipConflicts?: OwnershipConflict[];
    sessionId?: string;
    head?: number;
    boardUrl?: string;
    states?: Record<string, MemberState>;
    taskSummary?: TaskBoardSummary;
    activeBlockersCount?: number;
  }> =>
    this.request("PATCH", `/api/sessions/${this.sid(sessionId)}/members/${encodeURIComponent(name)}`, patch);
  createPost = (sessionId: string | undefined, input: CreatePostInput): Promise<CreatePostResult> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/posts`, input);
  manageChannel = (sessionId: string | undefined, input: ManageChannelInput): Promise<ManageChannelResult> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/channels`, input);
  listTools = (sessionId?: string): Promise<{ tools: PackTool[] }> =>
    this.request("GET", `/api/sessions/${this.sid(sessionId)}/tools`);
  manageTool = (sessionId: string | undefined, input: ManageToolInput): Promise<ManageToolResult> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/tools`, input);
  getTask = (sessionId: string | undefined, taskId: string): Promise<TaskGetResult> =>
    this.request("GET", `/api/sessions/${this.sid(sessionId)}/tasks/${encodeURIComponent(taskId)}`);
  createTask = (sessionId: string | undefined, input: CreateTaskInput): Promise<TaskMutationResult> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/tasks`, input);
  batchCreateTasks = (sessionId: string | undefined, input: BatchCreateTasksInput): Promise<TaskMutationResult> =>
    this.request("POST", `/api/sessions/${this.sid(sessionId)}/tasks`, input);
  updateTask = (sessionId: string | undefined, taskId: string, patch: UpdateTaskInput): Promise<TaskMutationResult> =>
    this.request("PATCH", `/api/sessions/${this.sid(sessionId)}/tasks/${encodeURIComponent(taskId)}`, patch);
  deleteTask = (sessionId: string | undefined, taskId: string): Promise<TaskDeleteResult> =>
    this.request("DELETE", `/api/sessions/${this.sid(sessionId)}/tasks/${encodeURIComponent(taskId)}`);

  async listTasks(sessionId?: string, opts: ListTasksOptions = {}): Promise<TaskListResult> {
    const params = new URLSearchParams();
    if (opts.status) params.set("status", opts.status);
    if (opts.assignee?.trim()) params.set("assignee", opts.assignee.trim());
    if (opts.reviewer?.trim()) params.set("reviewer", opts.reviewer.trim());
    if (opts.member?.trim()) params.set("member", opts.member.trim());
    if (opts.workstream?.trim()) params.set("workstream", opts.workstream.trim());
    if (opts.readyOnly) params.set("readyOnly", "true");
    const qs = params.toString();
    return this.request<TaskListResult>("GET", `/api/sessions/${this.sid(sessionId)}/tasks${qs ? `?${qs}` : ""}`);
  }

  async readPosts(sessionId?: string, opts: ReadPostsOptions = {}): Promise<ReadPostsResult> {
    if (opts.agent?.trim() && opts.advanceRead !== false) {
      return this.request<ReadPostsResult>("POST", `/api/sessions/${this.sid(sessionId)}/posts/read`, {
        ...(opts.since !== undefined ? { since: opts.since } : {}),
        ...(opts.seqs?.length ? { seqs: opts.seqs } : {}),
        ...(opts.channel?.trim() ? { channel: opts.channel } : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        agent: opts.agent.trim(),
        ...(opts.unreadOnly !== undefined ? { unreadOnly: opts.unreadOnly } : {}),
        ...(opts.mentionsOnly !== undefined ? { mentionsOnly: opts.mentionsOnly } : {}),
        ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
        ...(opts.excludeKinds?.length ? { excludeKinds: opts.excludeKinds } : {}),
        ...(opts.taskId?.trim() ? { taskId: opts.taskId.trim() } : {}),
        ...(opts.digest !== undefined ? { digest: opts.digest } : {}),
        advanceRead: opts.advanceRead,
      });
    }
    const params = new URLSearchParams();
    if (opts.since !== undefined) params.set("since", String(opts.since));
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.channel?.trim()) params.set("channel", opts.channel);
    if (opts.seqs?.length) params.set("seqs", opts.seqs.join(","));
    if (opts.agent?.trim()) params.set("forAgent", opts.agent.trim());
    if (opts.unreadOnly) params.set("unreadOnly", "true");
    if (opts.mentionsOnly) params.set("mentionsOnly", "true");
    if (opts.kind) params.set("kind", opts.kind);
    if (opts.excludeKinds?.length) params.set("excludeKinds", opts.excludeKinds.join(","));
    if (opts.taskId?.trim()) params.set("taskId", opts.taskId.trim());
    if (opts.digest) params.set("digest", "true");
    const qs = params.toString();
    return this.request<ReadPostsResult>("GET", `/api/sessions/${this.sid(sessionId)}/posts${qs ? `?${qs}` : ""}`);
  }
}
