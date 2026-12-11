import { revisionsSchema, checkpointSchema, evidenceSchema, usageSchema, report } from "./coordination.js";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PackStore, PackStoreError, findOwnershipConflicts, getActiveBlockers, getTaskBoardSummary } from "./store.js";
import type { HubEvent, HubEventType, HubInfo, MemberState, PostKind, TaskStatus } from "./types.js";

export const DEFAULT_HUB_PORT = 43120;
export const HUB_HOST = "127.0.0.1";
export const HUB_VERSION = "0.2.0";
// Build stamp, reported only by the standalone `pack hub` process. A client restarts such a hub when it runs
// older code than the client. A hub embedded in another process reports none and is never killed.
export const HUB_BUILD = fs.statSync(fileURLToPath(import.meta.url)).mtimeMs;
export const HUB_FILE_NAME = "hub.json";

const MAX_BODY_BYTES = 256 * 1024;
// VibeSec trade-off: Pack Board is a read-only local viewer embedded by T3 Code's Preview Panel,
// so X-Frame-Options is omitted and frame-ancestors allows loopback/app/t3code origins only; remote web origins remain blocked.
const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* app: t3code:",
};
const STATIC_ASSETS: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "application/javascript; charset=utf-8"],
  "/wolves.js": ["wolves.js", "application/javascript; charset=utf-8"],
  "/graph.js": ["graph.js", "application/javascript; charset=utf-8"],
  "/kanban.js": ["kanban.js", "application/javascript; charset=utf-8"],
};
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TasksSchema = z.union([z.array(z.string()), z.record(z.string(), z.array(z.string()))]);
const PlanThreadSchema = z.object({
  id: z.string().optional(), name: z.string().optional(), title: z.string().optional(),
  goal: z.string(), members: z.array(z.string()).optional(), tasks: z.array(z.string()).optional(), status: z.string().optional(),
}).strict();
const SessionPlanSchema = z.object({
  goalTitle: z.string().optional(), goalLine: z.string().optional(),
  tasks: TasksSchema.optional(), threads: z.array(PlanThreadSchema).optional(), updatedAt: z.string().optional(),
}).strict();
const CreateSessionSchema = z.object({
  id: z.string().optional(), title: z.string().optional(), goalTitle: z.string().optional(), goalLine: z.string().optional(),
  tasks: TasksSchema.optional(), threads: z.array(PlanThreadSchema).optional(), plan: SessionPlanSchema.optional(), setActive: z.boolean().optional(),
}).strict();
const UpdateSessionSchema = CreateSessionSchema.omit({ id: true }).extend({
  checkpoint: checkpointSchema.optional(), revisions: revisionsSchema.optional(),
  status: z.enum(["active", "closed"]).optional(),
}).strict();
const JoinMemberSchema = z.object({
  name: z.string().min(1), role: z.string().optional(), provider: z.string().optional(), model: z.string().optional(),
  threadId: z.string().optional(), threadLink: z.string().optional(), workspace: z.string().optional(), brief: z.string().optional(),
  postBrief: z.boolean().optional(),
  owns: z.array(z.string().min(1)).optional(),
  reportsTo: z.string().optional(), spawnedBy: z.string().optional(),
  state: z.enum(["working", "waiting", "done", "dismissed"]).optional(), channels: z.array(z.string()).optional(), postedBy: z.string().optional(),
}).strict();
const UpdateMemberSchema = JoinMemberSchema.omit({ name: true, postedBy: true, postBrief: true }).extend({
  lastReadSeq: z.number().int().min(0).optional(),
}).strict();
const TaskStatusSchema = z.enum(["todo", "in_progress", "in_review", "blocked", "done"]);
const MemberOrMembersSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const CreateTaskSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: TaskStatusSchema.optional(),
  assignees: z.array(z.string().min(1)).optional(),
  reviewers: z.array(z.string().min(1)).optional(),
  owns: z.array(z.string().min(1)).optional(),
  blockedBy: z.array(z.string().min(1)).optional(),
  workstream: z.string().optional(),
  priority: z.enum(["normal", "high", "urgent"]).optional(),
  createdBy: z.string().min(1).optional(),
}).strict();
const BatchCreateTasksSchema = z.object({
  items: z.array(CreateTaskSchema).min(1),
  createdBy: z.string().min(1).optional(),
}).strict();
const CreateOrBatchTasksSchema = z.union([BatchCreateTasksSchema, CreateTaskSchema]);
const UpdateTaskSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  status: TaskStatusSchema.optional(),
  assignees: z.array(z.string().min(1)).optional(),
  addAssignees: z.array(z.string().min(1)).optional(),
  removeAssignees: z.array(z.string().min(1)).optional(),
  reviewers: z.array(z.string().min(1)).optional(),
  owns: z.array(z.string().min(1)).optional(),
  blockedBy: z.array(z.string().min(1)).optional(),
  workstream: z.string().optional(),
  priority: z.enum(["normal", "high", "urgent"]).optional(),
  claimBy: MemberOrMembersSchema.optional(),
  unclaimBy: MemberOrMembersSchema.optional(),
  moveToInProgress: z.boolean().optional(),
}).strict();
const PostKindSchema = z.enum(["brief", "message", "done", "blocker", "stall", "user", "decision", "proposal", "review"]);
const CreatePostSchema = z.object({
  evidence: evidenceSchema.optional(), usage: usageSchema.optional(),
  agent: z.string().min(1), text: z.string().min(1), channel: z.string().optional(),
  kind: PostKindSchema.optional(),
  screenshot: z.object({ path: z.string(), caption: z.string() }).strict().optional(),
  replyTo: z.number().int().positive().optional(),
  files: z.array(z.string().min(1)).optional(),
  checks: z.array(z.string().min(1)).optional(),
  contracts: z.array(z.string().min(1)).optional(),
  priority: z.enum(["normal", "high", "urgent"]).optional(),
  nextState: z.enum(["working", "waiting", "done", "dismissed"]).optional(),
  taskId: z.string().min(1).optional(),
  taskStatus: TaskStatusSchema.optional(),
}).strict();
const ReadPostsSchema = z.object({
  since: z.number().int().min(0).optional(),
  seqs: z.array(z.number().int().positive()).optional(),
  channel: z.string().optional(),
  limit: z.number().int().positive().optional(),
  agent: z.string().min(1).optional(),
  unreadOnly: z.boolean().optional(),
  mentionsOnly: z.boolean().optional(),
  kind: PostKindSchema.optional(),
  excludeKinds: z.array(PostKindSchema).optional(),
  taskId: z.string().min(1).optional(),
  digest: z.boolean().optional(),
  advanceRead: z.boolean().optional(),
}).strict();
const ManageToolSchema = z.object({
  op: z.enum(["register", "remove"]), name: z.string().min(1),
  path: z.string().optional(), usage: z.string().optional(), agent: z.string().optional(),
}).strict();
const ManageChannelSchema = z.object({
  op: z.enum(["create", "list", "subscribe", "unsubscribe", "archive"]),
  channel: z.string().optional(), topic: z.string().optional(), member: z.string().optional(), creator: z.string().optional(),
}).strict();

export interface StartHubOptions { port?: number; host?: string; dataDir?: string; writeHubFile?: boolean; keepAliveMs?: number; standalone?: boolean; }
export interface HubServerHandle {
  server: http.Server; store: PackStore; port: number; host: string; url: string;
  dataDir: string; hubFilePath: string; boardUrl: (sessionId?: string) => string; close: () => Promise<void>;
}

export const resolveDataDir = (dataDir?: string): string =>
  path.resolve(dataDir || process.env.PACK_DATA_DIR || process.env.T3_PACK_DATA_DIR || path.join(os.homedir(), ".pack"));
export const getHubFilePath = (dataDir?: string): string => path.join(resolveDataDir(dataDir), HUB_FILE_NAME);
export const formatBoardUrl = (baseUrl: string, sessionId?: string): string => {
  const base = baseUrl.replace(/\/+$/, "");
  return sessionId?.trim() ? `${base}/?session=${encodeURIComponent(sessionId.trim())}` : `${base}/`;
};

function resolveAsset(filename: string): string | null {
  for (const dir of [
    path.resolve(__dirname, "ui"), path.resolve(__dirname, "..", "dist", "ui"),
    path.resolve(__dirname, "..", "src", "ui"), path.resolve(process.cwd(), "dist", "ui"), path.resolve(process.cwd(), "src", "ui"),
  ]) {
    const target = path.join(dir, filename);
    if (fs.existsSync(target)) return target;
  }
  return null;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readBody<T extends z.ZodTypeAny>(req: IncomingMessage, schema: T): Promise<z.infer<T>> {
  const mediaType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") throw new PackStoreError("Content-Type must be application/json", 415);
  const declaredLen = Number(req.headers["content-length"]);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    req.resume();
    throw new PackStoreError("Request body too large", 413);
  }
  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        settled = true;
        req.pause();
        reject(new PackStoreError("Request body too large", 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks).toString("utf8").trim()); } });
    req.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
  });
  let parsed: unknown = {};
  if (raw) { try { parsed = JSON.parse(raw); } catch { throw new PackStoreError("Invalid JSON request body", 400); } }
  return schema.parse(parsed);
}

const parseIntParam = (val: string | null): number | undefined => {
  if (!val?.trim()) return undefined;
  const n = Number(val);
  if (!Number.isInteger(n)) throw new PackStoreError(`Invalid integer parameter: "${val}"`, 400);
  return n;
};

const parseBoolParam = (val: string | null, name: string): boolean | undefined => {
  if (!val?.trim()) return undefined;
  const lower = val.trim().toLowerCase();
  if (lower === "true" || lower === "1") return true;
  if (lower === "false" || lower === "0") return false;
  throw new PackStoreError(`Invalid boolean parameter for ${name}: "${val}"`, 400);
};

const parseSeqs = (params: URLSearchParams): number[] | undefined => {
  const parts = params.getAll("seqs").flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  return parts.map((p) => {
    const n = Number(p);
    if (!Number.isInteger(n)) throw new PackStoreError(`Invalid seqs parameter: "${p}"`, 400);
    return n;
  });
};

const parseExcludeKinds = (params: URLSearchParams): PostKind[] | undefined => {
  const parts = params.getAll("excludeKinds").flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
  return parts.length ? (parts as PostKind[]) : undefined;
};

const decodeSeg = (s: string): string => {
  try { return decodeURIComponent(s); } catch { throw new PackStoreError("Invalid URL path segment", 400); }
};

export async function startHubServer(opts: StartHubOptions = {}): Promise<HubServerHandle> {
  const host = opts.host ?? HUB_HOST;
  const requestedPort = opts.port ?? Number(process.env.PACK_PORT || process.env.T3_PACK_PORT || DEFAULT_HUB_PORT);
  const dataDir = resolveDataDir(opts.dataDir);
  const hubFilePath = getHubFilePath(dataDir);
  const writeFile = opts.writeHubFile !== false;
  const store = new PackStore(dataDir);
  const sseClients = new Set<{ res: ServerResponse; sessionId?: string }>();

  let actualPort = requestedPort;
  let baseUrl = `http://${host}:${actualPort}`;
  let closed = false;
  const boardUrl = (sessionId?: string): string => formatBoardUrl(baseUrl, sessionId);

  const broadcast = <T>(type: HubEventType, data: T, sessionId?: string): void => {
    if (!sseClients.size) return;
    const event: HubEvent<T> = { type, ...(sessionId ? { sessionId } : {}), timestamp: new Date().toISOString(), data };
    const frame = `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const c of [...sseClients]) {
      if (c.sessionId && sessionId && c.sessionId !== sessionId) continue;
      try { c.res.write(frame); } catch { sseClients.delete(c); }
    }
  };

  const keepAlive = setInterval(() => {
    const ping = `: ping ${Date.now()}\n\n`;
    for (const c of [...sseClients]) { try { c.res.write(ping); } catch { sseClients.delete(c); } }
  }, opts.keepAliveMs ?? 15_000);
  keepAlive.unref();

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `${host.toLowerCase()}:${actualPort}`]);
    if (!req.headers.host || !allowedHosts.has(req.headers.host.toLowerCase())) return sendJson(res, 403, { error: "Forbidden" });

    const rawUrl = req.url ?? "/";
    const rawPath = rawUrl.split("?")[0] ?? "/";
    if (rawPath.startsWith("/api/") && (rawPath.includes("..") || rawPath.includes("\0") || /%00|%2e%2e/i.test(rawPath))) {
      return sendJson(res, 400, { error: "Invalid path" });
    }

    const url = new URL(rawUrl, baseUrl);
    const { pathname } = url;
    if (pathname.startsWith("/api/") && req.headers.origin !== undefined) {
      if (req.headers.origin !== `http://127.0.0.1:${actualPort}` && req.headers.origin !== `http://localhost:${actualPort}`) {
        return sendJson(res, 403, { error: "Forbidden" });
      }
    }

    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET" && Object.hasOwn(STATIC_ASSETS, pathname)) {
      const [file, contentType] = STATIC_ASSETS[pathname];
      const filePath = resolveAsset(file);
      if (!filePath) return sendJson(res, 404, { error: "Asset not found" });
      const content = fs.readFileSync(filePath);
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": contentType, "Content-Length": content.length, "Cache-Control": "no-cache" });
      res.end(content);
      return;
    }
    if (method === "GET" && pathname === "/favicon.ico") { res.writeHead(204, SECURITY_HEADERS); res.end(); return; }
    if (method === "GET" && pathname === "/health") return sendJson(res, 200, { ok: true, pid: process.pid, port: actualPort, version: HUB_VERSION, ...(opts.standalone ? { build: HUB_BUILD } : {}) });

    if (method === "GET" && pathname === "/api/events") {
      const requestedId = url.searchParams.get("sessionId")?.trim() || url.searchParams.get("session")?.trim() || undefined;
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.write(": connected\n\n");
      const client = { res, sessionId: requestedId };
      sseClients.add(client);
      try {
        const list = store.listSessions();
        const targetId = requestedId ?? list.activeSessionId ?? undefined;
        let session = undefined;
        if (targetId) { try { session = store.getSession(targetId); } catch { /* ignore */ } }
        const snap: HubEvent = {
          type: "snapshot", ...(session ? { sessionId: session.id } : {}), timestamp: new Date().toISOString(),
          data: { sessions: list.sessions, activeSessionId: list.activeSessionId, ...(session ? { session } : {}), boardUrl: boardUrl(session?.id) },
        };
        res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
      } catch { /* keep stream open */ }
      const drop = () => { sseClients.delete(client); };
      req.on("close", drop); res.on("close", drop); res.on("error", drop);
      return;
    }

    if (pathname === "/api/sessions") {
      if (method === "GET") return sendJson(res, 200, store.listSessions());
      if (method === "POST") {
        const session = store.createSession(await readBody(req, CreateSessionSchema));
        const urlForSession = boardUrl(session.id);
        broadcast("session_updated", { session, activeSessionId: store.listSessions().activeSessionId, boardUrl: urlForSession }, session.id);
        return sendJson(res, 201, { session, boardUrl: urlForSession });
      }
      return sendJson(res, 405, { error: "Method not allowed" });
    }

    const seg = pathname.split("/").filter(Boolean);
    if (seg[0] === "api" && seg[1] === "sessions" && seg.length >= 3) {
      const rawId = decodeSeg(seg[2]);
      if (seg.length === 3) {
        if (method === "GET") { const session = store.getSession(rawId); return sendJson(res, 200, { session, boardUrl: boardUrl(session.id) }); }
        if (method === "PATCH") {
          const session = store.updateSession(rawId, await readBody(req, UpdateSessionSchema));
          broadcast("session_updated", { session, activeSessionId: store.listSessions().activeSessionId, boardUrl: boardUrl(session.id) }, session.id);
          return sendJson(res, 200, { session });
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }

      const sub = seg[3];
      if (sub === "report" && seg.length === 4 && method === "GET") {
        return sendJson(res, 200, report(store.getSession(rawId)));
      }
      if (sub === "members" && seg.length === 4 && method === "POST") {
        const body = await readBody(req, JoinMemberSchema);
        const sessionId = store.resolveSessionId(rawId);
        const prevCh = Object.keys(store.getSession(sessionId).channels).length;
        const result = store.joinMember(sessionId, body);
        broadcast("member_updated", { member: result.member, head: result.head }, sessionId);
        if (result.briefPost) broadcast("post_created", { post: result.briefPost, head: result.head, wakeTargets: [] }, sessionId);
        const updated = store.getSession(sessionId);
        if (Object.keys(updated.channels).length !== prevCh) broadcast("channel_updated", { channels: Object.values(updated.channels) }, sessionId);
        return sendJson(res, 201, { ...result, boardUrl: boardUrl(sessionId) });
      }
      if (sub === "members" && seg.length === 5 && method === "PATCH") {
        const body = await readBody(req, UpdateMemberSchema);
        const sessionId = store.resolveSessionId(rawId);
        const member = store.updateMember(sessionId, decodeSeg(seg[4]), body);
        broadcast("member_updated", { member }, sessionId);
        const updated = store.getSession(sessionId);
        const ownershipConflicts = body.owns !== undefined && member.state !== "dismissed" && member.state !== "done"
          ? findOwnershipConflicts(updated, member.name, member.owns)
          : [];
        const states: Record<string, MemberState> = {};
        for (const m of Object.values(updated.members)) states[m.name] = m.state;
        return sendJson(res, 200, {
          sessionId: updated.id,
          head: updated.head,
          boardUrl: boardUrl(sessionId),
          member,
          ...(ownershipConflicts.length ? { ownershipConflicts } : {}),
          states,
          taskSummary: getTaskBoardSummary(updated),
          activeBlockersCount: getActiveBlockers(updated).length,
        });
      }
      if (sub === "posts" && seg.length === 5 && seg[4] === "read") {
        if (method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        const body = await readBody(req, ReadPostsSchema);
        const sessionId = store.resolveSessionId(rawId);
        const before = body.agent ? store.getSession(sessionId) : undefined;
        const prevReadSeq = before && body.agent
          ? Object.values(before.members).find((m) => m.name.toLowerCase() === body.agent!.trim().replace(/^@+/, "").toLowerCase())?.lastReadSeq
          : undefined;
        const result = store.readPosts(sessionId, body);
        if (body.agent && body.advanceRead !== false) {
          const updated = store.getSession(sessionId);
          const matched = Object.values(updated.members).find((m) => m.name.toLowerCase() === body.agent!.trim().replace(/^@+/, "").toLowerCase());
          if (matched && matched.lastReadSeq !== prevReadSeq) broadcast("member_updated", { member: matched }, sessionId);
        }
        return sendJson(res, 200, result);
      }
      if (sub === "posts" && seg.length === 4) {
        if (method === "GET") {
          // GET is strictly read-only; pass advanceRead: false so lastReadSeq is never mutated on GET.
          const rawKind = url.searchParams.get("kind")?.trim() || undefined;
          return sendJson(res, 200, store.readPosts(store.resolveSessionId(rawId), {
            since: parseIntParam(url.searchParams.get("since")),
            limit: parseIntParam(url.searchParams.get("limit")),
            channel: url.searchParams.get("channel") ?? undefined,
            seqs: parseSeqs(url.searchParams),
            agent: url.searchParams.get("forAgent") ?? undefined,
            unreadOnly: parseBoolParam(url.searchParams.get("unreadOnly"), "unreadOnly"),
            mentionsOnly: parseBoolParam(url.searchParams.get("mentionsOnly"), "mentionsOnly"),
            kind: rawKind as PostKind | undefined,
            excludeKinds: parseExcludeKinds(url.searchParams),
            taskId: url.searchParams.get("taskId")?.trim() || undefined,
            digest: parseBoolParam(url.searchParams.get("digest"), "digest"),
            advanceRead: false,
          }));
        }
        if (method === "POST") {
          const body = await readBody(req, CreatePostSchema);
          const sessionId = store.resolveSessionId(rawId);
          const prevCh = Object.keys(store.getSession(sessionId).channels).length;
          const result = store.createPost(sessionId, body);
          broadcast("post_created", result, sessionId);
          const updated = store.getSession(sessionId);
          if (Object.hasOwn(updated.members, result.post.agent)) broadcast("member_updated", { member: updated.members[result.post.agent], head: result.head }, sessionId);
          if (Object.keys(updated.channels).length !== prevCh) broadcast("channel_updated", { channels: Object.values(updated.channels) }, sessionId);
          if (result.updatedTask) {
            broadcast("task_updated", {
              task: result.updatedTask,
              tasks: updated.tasks ?? [],
              unblockedTasks: result.unblockedTasks ?? [],
              summary: getTaskBoardSummary(updated),
            }, sessionId);
          }
          return sendJson(res, 201, result);
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }
      if (sub === "tools" && seg.length === 4) {
        const sessionId = store.resolveSessionId(rawId);
        if (method === "GET") return sendJson(res, 200, { tools: store.getSession(sessionId).tools ?? [] });
        if (method === "POST") {
          const result = store.manageTool(sessionId, await readBody(req, ManageToolSchema));
          if (result.announcedSeq !== undefined) {
            const post = store.getSession(sessionId).posts.find((p) => p.seq === result.announcedSeq);
            if (post) broadcast("post_created", { post, head: result.head }, sessionId);
          }
          broadcast("tools_updated", { tools: result.tools }, sessionId);
          return sendJson(res, 200, result);
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }
      if (sub === "channels" && seg.length === 4) {
        if (method === "GET") return sendJson(res, 200, store.manageChannel(store.resolveSessionId(rawId), { op: "list" }));
        if (method === "POST") {
          const body = await readBody(req, ManageChannelSchema);
          const sessionId = store.resolveSessionId(rawId);
          const result = store.manageChannel(sessionId, body);
          if (body.op !== "list") {
            broadcast("channel_updated", result, sessionId);
            if (body.member) {
              const target = body.member.trim().replace(/^@+/, "").toLowerCase();
              const matched = Object.values(store.getSession(sessionId).members).find((m) => m.name.toLowerCase() === target);
              if (matched) broadcast("member_updated", { member: matched }, sessionId);
            }
          }
          return sendJson(res, 200, result);
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }
      if (sub === "tasks" && seg.length === 4) {
        if (method === "GET") {
          const rawStatus = url.searchParams.get("status")?.trim() || undefined;
          return sendJson(res, 200, store.listTasks(store.resolveSessionId(rawId), {
            status: rawStatus as TaskStatus | undefined,
            assignee: url.searchParams.get("assignee")?.trim() || undefined,
            reviewer: url.searchParams.get("reviewer")?.trim() || undefined,
            member: url.searchParams.get("member")?.trim() || undefined,
            workstream: url.searchParams.get("workstream")?.trim() || undefined,
            readyOnly: parseBoolParam(url.searchParams.get("readyOnly"), "readyOnly"),
          }));
        }
        if (method === "POST") {
          const body = await readBody(req, CreateOrBatchTasksSchema);
          const sessionId = store.resolveSessionId(rawId);
          const result = "items" in body
            ? store.batchCreateTasks(sessionId, body)
            : store.createTask(sessionId, body);
          broadcast("task_updated", {
            ...(result.task ? { task: result.task } : {}),
            tasks: result.tasks,
            summary: result.summary,
          }, sessionId);
          return sendJson(res, 201, { ...result, boardUrl: boardUrl(sessionId) });
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }
      if (sub === "tasks" && seg.length === 5) {
        const taskId = decodeSeg(seg[4]);
        if (method === "GET") {
          return sendJson(res, 200, store.getTask(store.resolveSessionId(rawId), taskId));
        }
        if (method === "PATCH") {
          const body = await readBody(req, UpdateTaskSchema);
          const sessionId = store.resolveSessionId(rawId);
          const result = store.updateTask(sessionId, taskId, body);
          broadcast("task_updated", {
            ...(result.task ? { task: result.task } : {}),
            tasks: result.tasks,
            ...(result.unblockedTasks?.length ? { unblockedTasks: result.unblockedTasks } : {}),
            summary: result.summary,
          }, sessionId);
          return sendJson(res, 200, result);
        }
        if (method === "DELETE") {
          const sessionId = store.resolveSessionId(rawId);
          const result = store.deleteTask(sessionId, taskId);
          broadcast("task_updated", {
            deletedId: result.deletedId,
            tasks: result.tasks,
            summary: result.summary,
          }, sessionId);
          return sendJson(res, 200, result);
        }
        return sendJson(res, 405, { error: "Method not allowed" });
      }
      if ((sub === "members" && (seg.length === 4 || seg.length === 5)) || sub === "posts" || sub === "channels") {
        return sendJson(res, 405, { error: "Method not allowed" });
      }
    }

    sendJson(res, 404, { error: "Not found" });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
      if (err instanceof PackStoreError) return sendJson(res, err.statusCode, { error: err.message });
      if (err instanceof z.ZodError) return sendJson(res, 400, { error: err.issues[0]?.message ?? "Invalid request body" });
      sendJson(res, 500, { error: "Internal server error" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => { server.off("error", reject); resolve(); });
    server.listen(requestedPort, host);
  });

  const addr = server.address();
  if (addr && typeof addr === "object") actualPort = addr.port;
  baseUrl = `http://${host}:${actualPort}`;

  if (writeFile) {
    fs.mkdirSync(path.dirname(hubFilePath), { recursive: true });
    const payload = JSON.stringify({ pid: process.pid, port: actualPort, url: baseUrl, startedAt: new Date().toISOString() } satisfies HubInfo, null, 2) + "\n";
    const tmp = `${hubFilePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try { fs.writeFileSync(tmp, payload, "utf8"); fs.renameSync(tmp, hubFilePath); }
    catch { fs.writeFileSync(hubFilePath, payload, "utf8"); }
    finally { if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } } }
  }

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    for (const c of [...sseClients]) { try { c.res.end(); } catch { /* ignore */ } }
    sseClients.clear();
    if (writeFile && fs.existsSync(hubFilePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(hubFilePath, "utf8")) as Partial<HubInfo>;
        if (parsed.pid === process.pid && parsed.port === actualPort) fs.unlinkSync(hubFilePath);
      } catch { /* ignore */ }
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
  };

  return { server, store, port: actualPort, host, url: baseUrl, dataDir, hubFilePath, boardUrl, close };
}
