import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PackStore, PackStoreError } from "./store.js";
import type {
  CreatePostInput,
  CreatePostResponse,
  CreateSessionInput,
  CreateSessionResponse,
  ErrorResponse,
  GetSessionResponse,
  HealthResponse,
  HubEvent,
  HubEventType,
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

export const DEFAULT_HUB_PORT = 43120;
export const HUB_HOST = "127.0.0.1";
export const HUB_VERSION = "0.1.0";
export const HUB_FILE_NAME = "hub.json";

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_KEEPALIVE_MS = 15_000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StartHubOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  writeHubFile?: boolean;
  keepAliveMs?: number;
}

export interface HubServerHandle {
  server: http.Server;
  store: PackStore;
  port: number;
  host: string;
  url: string;
  dataDir: string;
  hubFilePath: string;
  boardUrl: (sessionId?: string) => string;
  close: () => Promise<void>;
}

interface SseClient {
  res: ServerResponse;
  sessionId?: string;
}

export function resolveDataDir(dataDir?: string): string {
  return path.resolve(
    dataDir || process.env.T3_PACK_DATA_DIR || path.join(os.homedir(), ".t3-pack"),
  );
}

export function getHubFilePath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), HUB_FILE_NAME);
}

export function formatBoardUrl(baseUrl: string, sessionId?: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  if (sessionId && sessionId.trim() !== "") {
    return `${cleanBase}/?session=${encodeURIComponent(sessionId)}`;
  }
  return `${cleanBase}/`;
}

function resolveStaticAsset(filename: string): string | null {
  const candidates = [
    path.resolve(__dirname, "ui", filename),
    path.resolve(__dirname, "..", "dist", "ui", filename),
    path.resolve(__dirname, "..", "src", "ui", filename),
    path.resolve(process.cwd(), "dist", "ui", filename),
    path.resolve(process.cwd(), "src", "ui", filename),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function writeHubFileAtomic(hubFilePath: string, info: HubInfo): void {
  const dir = path.dirname(hubFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(info, null, 2) + "\n";
  const tmpPath = `${hubFilePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    fs.renameSync(tmpPath, hubFilePath);
  } catch {
    // Fallback to direct write if rename is blocked on Windows
    fs.writeFileSync(hubFilePath, payload, "utf8");
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function removeHubFileIfOwned(hubFilePath: string, pid: number, port: number): void {
  try {
    if (!fs.existsSync(hubFilePath)) {
      return;
    }
    const raw = fs.readFileSync(hubFilePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<HubInfo>;
    if (parsed.pid === pid && parsed.port === port) {
      fs.unlinkSync(hubFilePath);
    }
  } catch {
    // ignore cleanup error
  }
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  setCorsHeaders(res);
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendError(res: ServerResponse, statusCode: number, message: string): void {
  const payload: ErrorResponse = { error: message, statusCode };
  sendJson(res, statusCode, payload);
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new PackStoreError("Request body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({} as T);
        return;
      }
      try {
        const parsed = JSON.parse(raw) as T;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new PackStoreError("JSON body must be an object", 400));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new PackStoreError("Invalid JSON request body", 400));
      }
    });

    req.on("error", (err) => {
      reject(err);
    });
  });
}

function parseOptionalInt(value: string | null): number | undefined {
  if (value === null || value.trim() === "") {
    return undefined;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new PackStoreError(`Invalid integer query parameter: "${value}"`, 400);
  }
  return num;
}

function parseSeqsParam(params: URLSearchParams): number[] | undefined {
  const rawValues = params.getAll("seqs");
  if (rawValues.length === 0) {
    return undefined;
  }
  const seqs: number[] = [];
  for (const raw of rawValues) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const num = Number(trimmed);
      if (!Number.isFinite(num) || !Number.isInteger(num)) {
        throw new PackStoreError(`Invalid seqs parameter: "${trimmed}"`, 400);
      }
      seqs.push(num);
    }
  }
  return seqs.length > 0 ? seqs : undefined;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new PackStoreError(`Invalid URL path segment: "${segment}"`, 400);
  }
}

export async function startHubServer(
  opts: StartHubOptions = {},
): Promise<HubServerHandle> {
  const host = opts.host ?? HUB_HOST;
  const requestedPort =
    opts.port !== undefined
      ? opts.port
      : Number(process.env.T3_PACK_PORT || DEFAULT_HUB_PORT);
  const dataDir = resolveDataDir(opts.dataDir);
  const hubFilePath = getHubFilePath(dataDir);
  const writeHubFile = opts.writeHubFile !== false;
  const keepAliveMs = opts.keepAliveMs ?? DEFAULT_KEEPALIVE_MS;

  const store = new PackStore(dataDir);
  const sseClients = new Set<SseClient>();

  let actualPort = requestedPort;
  let baseUrl = `http://${host}:${actualPort}`;
  let closed = false;

  const boardUrl = (sessionId?: string): string => formatBoardUrl(baseUrl, sessionId);

  const broadcastEvent = <T>(
    type: HubEventType,
    data: T,
    sessionId?: string,
  ): void => {
    if (sseClients.size === 0) {
      return;
    }
    const event: HubEvent<T> = {
      type,
      ...(sessionId ? { sessionId } : {}),
      timestamp: new Date().toISOString(),
      data,
    };
    const frame = `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of Array.from(sseClients)) {
      if (client.sessionId && sessionId && client.sessionId !== sessionId) {
        continue;
      }
      try {
        client.res.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const keepAliveTimer = setInterval(() => {
    if (sseClients.size === 0) {
      return;
    }
    const ping = `: ping ${Date.now()}\n\n`;
    for (const client of Array.from(sseClients)) {
      try {
        client.res.write(ping);
      } catch {
        sseClients.delete(client);
      }
    }
  }, keepAliveMs);
  keepAliveTimer.unref();

  const handleStaticFile = (
    res: ServerResponse,
    filename: string,
    contentType: string,
  ): void => {
    const filePath = resolveStaticAsset(filename);
    if (!filePath) {
      sendError(res, 404, `UI asset not found: ${filename}`);
      return;
    }
    try {
      const content = fs.readFileSync(filePath);
      setCorsHeaders(res);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": content.length,
        "Cache-Control": "no-cache",
      });
      res.end(content);
    } catch (err) {
      sendError(
        res,
        500,
        err instanceof Error ? err.message : `Failed to read ${filename}`,
      );
    }
  };

  const handleSse = (req: IncomingMessage, res: ServerResponse, url: URL): void => {
    const requestedSessionId =
      url.searchParams.get("sessionId")?.trim() ||
      url.searchParams.get("session")?.trim() ||
      undefined;

    setCorsHeaders(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    // Flush headers immediately
    res.write(": connected\n\n");

    const client: SseClient = { res, sessionId: requestedSessionId };
    sseClients.add(client);

    // Send initial snapshot event
    try {
      const list = store.listSessions();
      let snapshotSession = undefined;
      const targetSessionId = requestedSessionId ?? list.activeSessionId ?? undefined;
      if (targetSessionId) {
        try {
          snapshotSession = store.getSession(targetSessionId);
        } catch {
          snapshotSession = undefined;
        }
      }
      const snapshotEvent: HubEvent = {
        type: "snapshot",
        ...(snapshotSession ? { sessionId: snapshotSession.id } : {}),
        timestamp: new Date().toISOString(),
        data: {
          sessions: list.sessions,
          activeSessionId: list.activeSessionId,
          ...(snapshotSession ? { session: snapshotSession } : {}),
          boardUrl: boardUrl(snapshotSession?.id),
        },
      };
      res.write(`event: snapshot\ndata: ${JSON.stringify(snapshotEvent)}\n\n`);
    } catch {
      // Ignore snapshot read errors; keep stream open
    }

    const cleanup = () => {
      sseClients.delete(client);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "OPTIONS") {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", baseUrl);
    const pathname = url.pathname;

    // Static UI routes
    if (method === "GET") {
      if (pathname === "/" || pathname === "/index.html") {
        handleStaticFile(res, "index.html", "text/html; charset=utf-8");
        return;
      }
      if (pathname === "/styles.css") {
        handleStaticFile(res, "styles.css", "text/css; charset=utf-8");
        return;
      }
      if (pathname === "/app.js") {
        handleStaticFile(res, "app.js", "application/javascript; charset=utf-8");
        return;
      }
      if (pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // Health check
    if (method === "GET" && pathname === "/health") {
      const payload: HealthResponse = {
        ok: true,
        pid: process.pid,
        port: actualPort,
        version: HUB_VERSION,
      };
      sendJson(res, 200, payload);
      return;
    }

    // SSE stream
    if (method === "GET" && pathname === "/api/events") {
      handleSse(req, res, url);
      return;
    }

    // REST API: /api/sessions
    if (pathname === "/api/sessions") {
      if (method === "GET") {
        const result: ListSessionsResponse = store.listSessions();
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST") {
        const body = await readJsonBody<CreateSessionInput>(req);
        const session = store.createSession(body);
        const response: CreateSessionResponse = {
          session,
          boardUrl: boardUrl(session.id),
        };
        const list = store.listSessions();
        broadcastEvent(
          "session_updated",
          {
            session,
            activeSessionId: list.activeSessionId,
            boardUrl: response.boardUrl,
          },
          session.id,
        );
        sendJson(res, 201, response);
        return;
      }
      sendError(res, 405, `Method ${method} not allowed`);
      return;
    }

    // REST API: /api/sessions/:id and sub-resources
    const segments = pathname.split("/").filter(Boolean);
    if (segments[0] === "api" && segments[1] === "sessions" && segments.length >= 3) {
      const rawSessionId = decodeSegment(segments[2]);

      // /api/sessions/:id
      if (segments.length === 3) {
        if (method === "GET") {
          const session = store.getSession(rawSessionId);
          const response: GetSessionResponse = {
            session,
            boardUrl: boardUrl(session.id),
          };
          sendJson(res, 200, response);
          return;
        }
        if (method === "PATCH") {
          const body = await readJsonBody<UpdateSessionInput>(req);
          const session = store.updateSession(rawSessionId, body);
          const response: UpdateSessionResponse = { session };
          const list = store.listSessions();
          broadcastEvent(
            "session_updated",
            {
              session,
              activeSessionId: list.activeSessionId,
              boardUrl: boardUrl(session.id),
            },
            session.id,
          );
          sendJson(res, 200, response);
          return;
        }
        sendError(res, 405, `Method ${method} not allowed`);
        return;
      }

      const subResource = segments[3];

      // /api/sessions/:id/members
      if (subResource === "members" && segments.length === 4) {
        if (method === "POST") {
          const body = await readJsonBody<JoinMemberInput>(req);
          const sessionId = store.resolveSessionId(rawSessionId);
          const beforeChannels = Object.keys(store.getSession(sessionId).channels).length;
          const result = store.joinMember(sessionId, body);
          const response: JoinMemberResponse = {
            ...result,
            boardUrl: boardUrl(sessionId),
          };

          broadcastEvent(
            "member_updated",
            { member: result.member, head: result.head },
            sessionId,
          );
          if (result.briefPost) {
            broadcastEvent(
              "post_created",
              { post: result.briefPost, head: result.head, wakeTargets: [] },
              sessionId,
            );
          }
          const updatedSession = store.getSession(sessionId);
          if (Object.keys(updatedSession.channels).length !== beforeChannels) {
            broadcastEvent(
              "channel_updated",
              { channels: Object.values(updatedSession.channels) },
              sessionId,
            );
          }
          sendJson(res, 201, response);
          return;
        }
        sendError(res, 405, `Method ${method} not allowed`);
        return;
      }

      // /api/sessions/:id/members/:name
      if (subResource === "members" && segments.length === 5) {
        const memberName = decodeSegment(segments[4]);
        if (method === "PATCH") {
          const body = await readJsonBody<UpdateMemberInput>(req);
          const sessionId = store.resolveSessionId(rawSessionId);
          const member = store.updateMember(sessionId, memberName, body);
          const response: UpdateMemberResponse = { member };
          broadcastEvent("member_updated", { member }, sessionId);
          sendJson(res, 200, response);
          return;
        }
        sendError(res, 405, `Method ${method} not allowed`);
        return;
      }

      // /api/sessions/:id/posts
      if (subResource === "posts" && segments.length === 4) {
        if (method === "GET") {
          const sessionId = store.resolveSessionId(rawSessionId);
          const readOpts: ReadPostsOptions = {
            since: parseOptionalInt(url.searchParams.get("since")),
            limit: parseOptionalInt(url.searchParams.get("limit")),
            channel: url.searchParams.get("channel") ?? undefined,
            agent: url.searchParams.get("agent") ?? undefined,
            seqs: parseSeqsParam(url.searchParams),
          };
          const result: ReadPostsResponse = store.readPosts(sessionId, readOpts);
          sendJson(res, 200, result);
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody<CreatePostInput>(req);
          const sessionId = store.resolveSessionId(rawSessionId);
          const beforeChannels = Object.keys(store.getSession(sessionId).channels).length;
          const result: CreatePostResponse = store.createPost(sessionId, body);
          broadcastEvent(
            "post_created",
            {
              post: result.post,
              head: result.head,
              wakeTargets: result.wakeTargets,
            },
            sessionId,
          );
          const updatedSession = store.getSession(sessionId);
          const sender = updatedSession.members[result.post.agent];
          if (sender) {
            broadcastEvent(
              "member_updated",
              { member: sender, head: result.head },
              sessionId,
            );
          }
          if (Object.keys(updatedSession.channels).length !== beforeChannels) {
            broadcastEvent(
              "channel_updated",
              { channels: Object.values(updatedSession.channels) },
              sessionId,
            );
          }
          sendJson(res, 201, result);
          return;
        }
        sendError(res, 405, `Method ${method} not allowed`);
        return;
      }

      // /api/sessions/:id/channels
      if (subResource === "channels" && segments.length === 4) {
        if (method === "GET") {
          const sessionId = store.resolveSessionId(rawSessionId);
          const result: ManageChannelResponse = store.manageChannel(sessionId, {
            op: "list",
          });
          sendJson(res, 200, result);
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody<ManageChannelInput>(req);
          const sessionId = store.resolveSessionId(rawSessionId);
          const result: ManageChannelResponse = store.manageChannel(sessionId, body);
          if (body.op !== "list") {
            broadcastEvent(
              "channel_updated",
              {
                channels: result.channels,
                ...(result.channel ? { channel: result.channel } : {}),
              },
              sessionId,
            );
            if (body.member) {
              const updatedSession = store.getSession(sessionId);
              const matched = Object.values(updatedSession.members).find(
                (m) =>
                  m.name.toLowerCase() ===
                  body.member?.trim().replace(/^@+/, "").toLowerCase(),
              );
              if (matched) {
                broadcastEvent("member_updated", { member: matched }, sessionId);
              }
            }
          }
          sendJson(res, 200, result);
          return;
        }
        sendError(res, 405, `Method ${method} not allowed`);
        return;
      }
    }

    sendError(res, 404, `Not found: ${method} ${pathname}`);
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
        return;
      }
      if (err instanceof PackStoreError) {
        sendError(res, err.statusCode, err.message);
        return;
      }
      sendError(
        res,
        500,
        err instanceof Error ? err.message : "Internal server error",
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const addr = server.address();
  if (addr && typeof addr === "object") {
    actualPort = addr.port;
  }
  baseUrl = `http://${host}:${actualPort}`;

  const startedAt = new Date().toISOString();
  if (writeHubFile) {
    const info: HubInfo = {
      pid: process.pid,
      port: actualPort,
      url: baseUrl,
      startedAt,
    };
    writeHubFileAtomic(hubFilePath, info);
  }

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(keepAliveTimer);

    for (const client of Array.from(sseClients)) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();

    if (writeHubFile) {
      removeHubFileIfOwned(hubFilePath, process.pid, actualPort);
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
  };

  return {
    server,
    store,
    port: actualPort,
    host,
    url: baseUrl,
    dataDir,
    hubFilePath,
    boardUrl,
    close,
  };
}
