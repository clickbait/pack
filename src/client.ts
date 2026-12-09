import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_HUB_PORT,
  HUB_HOST,
  formatBoardUrl,
  getHubFilePath,
  resolveDataDir,
} from "./hub.js";
import type {
  CreatePostInput,
  CreatePostResponse,
  CreateSessionInput,
  CreateSessionResponse,
  ErrorResponse,
  GetSessionResponse,
  HealthResponse,
  HubInfo,
  JoinMemberInput,
  JoinMemberResponse,
  ListSessionsResponse,
  ManageChannelInput,
  ManageChannelResponse,
  ReadPostsOptions,
  ReadPostsResponse,
  UpdateMemberInput,
  UpdateMemberResponse,
  UpdateSessionInput,
  UpdateSessionResponse,
} from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_START_TIMEOUT_MS = 5_000;
const HEALTH_CHECK_TIMEOUT_MS = 1_500;
const POLL_INTERVAL_MS = 100;

export class PackHubError extends Error {
  readonly statusCode: number;
  readonly body?: unknown;

  constructor(message: string, statusCode = 500, body?: unknown) {
    super(message);
    this.name = "PackHubError";
    this.statusCode = statusCode;
    this.body = body;
  }
}

export interface EnsureHubOptions {
  port?: number;
  dataDir?: string;
  timeoutMs?: number;
  hubUrl?: string;
  cliPath?: string;
}

export interface PackHubClientOptions {
  baseUrl?: string;
  dataDir?: string;
  port?: number;
  autoStart?: boolean;
  timeoutMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function resolveRequestedPort(port?: number): number {
  if (port !== undefined && Number.isFinite(port)) {
    return port;
  }
  const envPort = process.env.T3_PACK_PORT;
  if (envPort && envPort.trim() !== "") {
    const parsed = Number(envPort);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return DEFAULT_HUB_PORT;
}

export function readHubInfo(dataDir?: string): HubInfo | null {
  const hubFilePath = getHubFilePath(dataDir);
  if (!fs.existsSync(hubFilePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(hubFilePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<HubInfo>;
    if (
      typeof parsed.url === "string" &&
      typeof parsed.port === "number" &&
      typeof parsed.pid === "number"
    ) {
      return {
        pid: parsed.pid,
        port: parsed.port,
        url: normalizeBaseUrl(parsed.url),
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function checkHubHealth(
  baseUrl: string,
  timeoutMs = HEALTH_CHECK_TIMEOUT_MS,
): Promise<HealthResponse | null> {
  const cleanUrl = normalizeBaseUrl(baseUrl);
  try {
    const res = await fetch(`${cleanUrl}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as Partial<HealthResponse>;
    if (data && data.ok === true && typeof data.port === "number") {
      return data as HealthResponse;
    }
    return null;
  } catch {
    return null;
  }
}

function resolveCliLaunch(customCliPath?: string): {
  command: string;
  args: string[];
} {
  if (customCliPath) {
    return {
      command: process.execPath,
      args: [path.resolve(customCliPath), "hub"],
    };
  }

  // Prefer sibling compiled cli.js (when running from dist/)
  const siblingJs = path.resolve(__dirname, "cli.js");
  if (fs.existsSync(siblingJs)) {
    return {
      command: process.execPath,
      args: [siblingJs, "hub"],
    };
  }

  // Check ../dist/cli.js (when running from src/ via tsx or vitest)
  const distCli = path.resolve(__dirname, "..", "dist", "cli.js");
  if (fs.existsSync(distCli)) {
    return {
      command: process.execPath,
      args: [distCli, "hub"],
    };
  }

  // Fallback for dev execution directly from src/ before build
  const siblingTs = path.resolve(__dirname, "cli.ts");
  if (fs.existsSync(siblingTs)) {
    return {
      command: process.execPath,
      args: ["--import", "tsx", siblingTs, "hub"],
    };
  }

  throw new Error(
    "Unable to locate t3-pack CLI entrypoint (dist/cli.js). Run `npm run build` first.",
  );
}

export async function ensureHubRunning(
  opts: EnsureHubOptions = {},
): Promise<HubInfo> {
  if (opts.hubUrl) {
    const cleanUrl = normalizeBaseUrl(opts.hubUrl);
    const health = await checkHubHealth(cleanUrl);
    if (health) {
      return {
        pid: health.pid,
        port: health.port,
        url: cleanUrl,
        startedAt: new Date().toISOString(),
      };
    }
    throw new PackHubError(
      `Configured Pack Hub at ${cleanUrl} is not reachable`,
      503,
    );
  }

  const dataDir = resolveDataDir(opts.dataDir);
  const explicitPort = opts.port;
  const targetPort = resolveRequestedPort(explicitPort);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_START_TIMEOUT_MS;

  // 1. Check existing hub.json
  const existingInfo = readHubInfo(dataDir);
  if (
    existingInfo &&
    (explicitPort === undefined || existingInfo.port === explicitPort)
  ) {
    const health = await checkHubHealth(existingInfo.url);
    if (health) {
      return {
        ...existingInfo,
        pid: health.pid,
        port: health.port,
      };
    }
  }

  // 2. Check target port directly (in case hub is running without hub.json)
  if (targetPort > 0) {
    const directUrl = `http://${HUB_HOST}:${targetPort}`;
    const directHealth = await checkHubHealth(directUrl);
    if (directHealth) {
      return {
        pid: directHealth.pid,
        port: directHealth.port,
        url: directUrl,
        startedAt: new Date().toISOString(),
      };
    }
  }

  // 3. Spawn detached Hub daemon
  const { command, args } = resolveCliLaunch(opts.cliPath);
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      T3_PACK_DATA_DIR: dataDir,
      T3_PACK_PORT: String(targetPort),
    },
  });
  child.unref();

  // 4. Poll /health up to timeoutMs
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const fileInfo = readHubInfo(dataDir);
    if (
      fileInfo &&
      (explicitPort === undefined ||
        explicitPort === 0 ||
        fileInfo.port === explicitPort)
    ) {
      const health = await checkHubHealth(fileInfo.url, 500);
      if (health) {
        return {
          ...fileInfo,
          pid: health.pid,
          port: health.port,
        };
      }
    }

    if (targetPort > 0) {
      const directUrl = `http://${HUB_HOST}:${targetPort}`;
      const health = await checkHubHealth(directUrl, 500);
      if (health) {
        return {
          pid: health.pid,
          port: health.port,
          url: directUrl,
          startedAt: new Date().toISOString(),
        };
      }
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new PackHubError(
    `Timed out after ${timeoutMs}ms waiting for Pack Hub to start on port ${targetPort}`,
    503,
  );
}

export class PackHubClient {
  private resolvedBaseUrl?: string;
  private readonly dataDir?: string;
  private readonly port?: number;
  private readonly autoStart: boolean;
  private readonly timeoutMs: number;

  constructor(baseUrlOrOpts?: string | PackHubClientOptions) {
    if (typeof baseUrlOrOpts === "string") {
      this.resolvedBaseUrl = normalizeBaseUrl(baseUrlOrOpts);
      this.autoStart = false;
      this.timeoutMs = DEFAULT_START_TIMEOUT_MS;
    } else {
      const opts = baseUrlOrOpts ?? {};
      this.resolvedBaseUrl = opts.baseUrl
        ? normalizeBaseUrl(opts.baseUrl)
        : undefined;
      this.dataDir = opts.dataDir;
      this.port = opts.port;
      this.autoStart = opts.autoStart ?? !opts.baseUrl;
      this.timeoutMs = opts.timeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    }
  }

  get baseUrl(): string | undefined {
    return this.resolvedBaseUrl;
  }

  boardUrl(sessionId?: string): string {
    const base =
      this.resolvedBaseUrl ??
      `http://${HUB_HOST}:${resolveRequestedPort(this.port)}`;
    return formatBoardUrl(base, sessionId);
  }

  async getBaseUrl(): Promise<string> {
    if (this.resolvedBaseUrl) {
      return this.resolvedBaseUrl;
    }
    if (this.autoStart) {
      const info = await ensureHubRunning({
        dataDir: this.dataDir,
        port: this.port,
        timeoutMs: this.timeoutMs,
      });
      this.resolvedBaseUrl = info.url;
      return info.url;
    }
    const info = readHubInfo(this.dataDir);
    if (info) {
      this.resolvedBaseUrl = info.url;
      return info.url;
    }
    const fallback = `http://${HUB_HOST}:${resolveRequestedPort(this.port)}`;
    this.resolvedBaseUrl = fallback;
    return fallback;
  }

  async getBoardUrl(sessionId?: string): Promise<string> {
    const base = await this.getBaseUrl();
    return formatBoardUrl(base, sessionId);
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH",
    routePath: string,
    body?: unknown,
    allowRetry = true,
  ): Promise<T> {
    const base = await this.getBaseUrl();
    const url = `${base}${routePath}`;

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if (this.autoStart && allowRetry) {
        this.resolvedBaseUrl = undefined;
        await this.getBaseUrl();
        return this.request<T>(method, routePath, body, false);
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new PackHubError(
        `Failed to connect to Pack Hub at ${base}: ${message}`,
        503,
      );
    }

    const rawText = await res.text();
    let parsed: unknown = undefined;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (!res.ok) {
      const errObj =
        parsed && typeof parsed === "object"
          ? (parsed as Partial<ErrorResponse>)
          : undefined;
      const message =
        errObj?.error ||
        (typeof parsed === "string" && parsed.trim() !== ""
          ? parsed
          : `Pack Hub HTTP ${res.status}`);
      throw new PackHubError(message, res.status, parsed);
    }

    return parsed as T;
  }

  private encodeSessionId(sessionId?: string): string {
    const id = sessionId && sessionId.trim() !== "" ? sessionId.trim() : "active";
    return encodeURIComponent(id);
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("GET", "/health");
  }

  listSessions(): Promise<ListSessionsResponse> {
    return this.request<ListSessionsResponse>("GET", "/api/sessions");
  }

  createSession(input: CreateSessionInput = {}): Promise<CreateSessionResponse> {
    return this.request<CreateSessionResponse>("POST", "/api/sessions", input);
  }

  getSession(sessionId?: string): Promise<GetSessionResponse> {
    return this.request<GetSessionResponse>(
      "GET",
      `/api/sessions/${this.encodeSessionId(sessionId)}`,
    );
  }

  updateSession(
    sessionId: string | undefined,
    patch: UpdateSessionInput,
  ): Promise<UpdateSessionResponse> {
    return this.request<UpdateSessionResponse>(
      "PATCH",
      `/api/sessions/${this.encodeSessionId(sessionId)}`,
      patch,
    );
  }

  joinMember(
    sessionId: string | undefined,
    input: JoinMemberInput,
  ): Promise<JoinMemberResponse> {
    return this.request<JoinMemberResponse>(
      "POST",
      `/api/sessions/${this.encodeSessionId(sessionId)}/members`,
      input,
    );
  }

  updateMember(
    sessionId: string | undefined,
    name: string,
    patch: UpdateMemberInput,
  ): Promise<UpdateMemberResponse> {
    return this.request<UpdateMemberResponse>(
      "PATCH",
      `/api/sessions/${this.encodeSessionId(sessionId)}/members/${encodeURIComponent(name)}`,
      patch,
    );
  }

  readPosts(
    sessionId?: string,
    opts: ReadPostsOptions = {},
  ): Promise<ReadPostsResponse> {
    const params = new URLSearchParams();
    if (opts.since !== undefined) {
      params.set("since", String(opts.since));
    }
    if (opts.limit !== undefined) {
      params.set("limit", String(opts.limit));
    }
    if (opts.channel !== undefined && opts.channel.trim() !== "") {
      params.set("channel", opts.channel);
    }
    if (opts.agent !== undefined && opts.agent.trim() !== "") {
      params.set("agent", opts.agent);
    }
    if (opts.seqs && opts.seqs.length > 0) {
      params.set("seqs", opts.seqs.join(","));
    }
    const qs = params.toString();
    const suffix = qs ? `?${qs}` : "";
    return this.request<ReadPostsResponse>(
      "GET",
      `/api/sessions/${this.encodeSessionId(sessionId)}/posts${suffix}`,
    );
  }

  createPost(
    sessionId: string | undefined,
    input: CreatePostInput,
  ): Promise<CreatePostResponse> {
    return this.request<CreatePostResponse>(
      "POST",
      `/api/sessions/${this.encodeSessionId(sessionId)}/posts`,
      input,
    );
  }

  manageChannel(
    sessionId: string | undefined,
    input: ManageChannelInput,
  ): Promise<ManageChannelResponse> {
    return this.request<ManageChannelResponse>(
      "POST",
      `/api/sessions/${this.encodeSessionId(sessionId)}/channels`,
      input,
    );
  }
}
