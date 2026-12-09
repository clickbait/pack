import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ActiveBlocker, Channel, CreatePostInput, CreatePostResult, CreateSessionInput, DecisionSummary,
  JoinMemberInput, JoinMemberResult, ListSessionsResponse, ManageChannelInput, ManageChannelResult,
  Member, MemberState, OwnershipConflict, PackIndex, PlanThread, Post, PostKind, PostPriority,
  PostScreenshot, ReadPostsOptions, ReadPostsResult, Session, SessionPlan, SessionStatus,
  SessionSummary, UpdateMemberInput, UpdateSessionInput, WakeTarget,
} from "./types.js";

export const DEFAULT_CHANNEL = "main";
export const DEFAULT_LEAD = "alpha";

const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const THREAD_LINK_RE = /^(?:t3-thread:\/\/v2|t3code:\/\/threads)\/[A-Za-z0-9._-]+\/(?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+$/;
const MD_THREAD_LINK_RE = /^\[[^\]]*\]\(((?:t3-thread:\/\/v2|t3code:\/\/threads)\/[A-Za-z0-9._-]+\/(?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)\)$/;
const UNSAFE_PCT_RE = /%(?:00|2e|2f|5c)/i;
const MEMBER_STATES = new Set<MemberState>(["working", "waiting", "done", "dismissed"]);
const SESSION_STATUSES = new Set<SessionStatus>(["active", "closed"]);
const POST_KINDS = new Set<PostKind>(["brief", "message", "done", "blocker", "stall", "user", "decision", "review"]);
const POST_PRIORITIES = new Set<PostPriority>(["normal", "high", "urgent"]);
const MEMBER_STRING_KEYS = ["role", "provider", "model", "threadId", "workspace", "brief"] as const;

export class PackStoreError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = "PackStoreError";
  }
}

function cleanId(raw: string, prefix: RegExp, label: string, lower = false): string {
  const out = lower ? raw.trim().replace(prefix, "").toLowerCase() : raw.trim().replace(prefix, "");
  if (!out || /[\s\\/\0]/.test(out)) throw new PackStoreError(`Invalid ${label}: "${raw}"`, 400);
  return out;
}

export const normalizeChannelName = (raw: string): string => cleanId(raw, /^#+/, "channel name", true);
export const normalizeMemberName = (raw: string): string => cleanId(raw, /^@+/, "member name");

export function sanitizeSessionId(raw: string): string {
  const id = raw.trim();
  if (!id || id === "active" || id.includes("..") || id.includes("\0") || !SESSION_ID_RE.test(id)) {
    throw new PackStoreError(`Invalid session id: "${raw}"`, 400);
  }
  return id;
}

export function sanitizeThreadLink(raw: string): string {
  const trimmed = raw.trim();
  const url = trimmed.match(MD_THREAD_LINK_RE)?.[1] ?? trimmed;
  if (!THREAD_LINK_RE.test(url) || url.includes("..") || url.includes("\0") || UNSAFE_PCT_RE.test(url)) {
    throw new PackStoreError("Invalid threadLink: expected t3-thread://v2/<env>/<thread> or t3code://threads/<env>/<thread>", 400);
  }
  return url;
}

export function normalizeOwnPath(raw: string): string {
  if (raw.includes("\0")) throw new PackStoreError("Invalid ownership path", 400);
  return raw.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
}

function normalizeOwns(owns: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of owns) {
    const p = normalizeOwnPath(raw);
    if (!p) continue;
    const key = p.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(p); }
  }
  return out;
}

function pathsOverlap(a: string, b: string): boolean {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return al === "." || bl === "." || al === bl || al.startsWith(`${bl}/`) || bl.startsWith(`${al}/`);
}

export function findOwnershipConflicts(session: Session, memberName: string, owns?: string[]): OwnershipConflict[] {
  if (!owns?.length) return [];
  const selfLower = memberName.toLowerCase();
  const conflicts: OwnershipConflict[] = [];
  for (const other of Object.values(session.members)) {
    if (other.name.toLowerCase() === selfLower) continue;
    if (other.state === "dismissed" || other.state === "done") continue;
    if (!other.owns?.length) continue;
    for (const p of owns) {
      for (const otherPath of other.owns) {
        if (pathsOverlap(p, otherPath)) {
          conflicts.push({ member: other.name, path: p, conflictingPath: otherPath });
        }
      }
    }
  }
  return conflicts;
}

export function getActiveBlockers(session: Session): ActiveBlocker[] {
  const out: ActiveBlocker[] = [];
  for (const p of session.posts) {
    if (p.kind !== "blocker" && p.kind !== "stall") continue;
    const pLower = p.agent.toLowerCase();
    const resolved = session.posts.some(
      (q) => q.seq > p.seq && (q.replyTo === p.seq || (q.kind === "done" && q.agent.toLowerCase() === pLower)),
    );
    if (!resolved) {
      out.push({
        seq: p.seq, agent: p.agent, channel: p.channel, kind: p.kind, text: p.text, time: p.time,
        ...(p.priority ? { priority: p.priority } : {}),
      });
    }
  }
  return out;
}

export function getRecentDecisions(session: Session, limit = 20): DecisionSummary[] {
  const decisions = session.posts
    .filter((p) => p.kind === "decision")
    .map((p): DecisionSummary => ({
      seq: p.seq, agent: p.agent, channel: p.channel, text: p.text, time: p.time,
      ...(p.contracts?.length ? { contracts: p.contracts } : {}),
    }));
  return limit > 0 ? decisions.slice(-limit) : decisions;
}

export function getOwnershipMap(session: Session): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const m of Object.values(session.members)) {
    if (m.state !== "dismissed" && m.state !== "done" && m.owns?.length) {
      map[m.name] = [...m.owns];
    }
  }
  return map;
}

export function postMentionsMember(session: Session, post: Post, memberName: string, member?: Member): boolean {
  const lower = memberName.toLowerCase();
  if (post.mentions.some((m) => m.toLowerCase() === lower)) return true;
  if (post.agent.toLowerCase() === lower) return false;
  if (post.broadcast) return true;
  return post.channelMentions.some((ch) =>
    Boolean(member?.channels.includes(ch)) ||
    Boolean(session.channels[ch]?.subscribers.some((s) => s.toLowerCase() === lower)),
  );
}

export interface ParsedPostMetadata {
  mentions: string[];
  channelMentions: string[];
  broadcast: boolean;
  inferredKind: PostKind;
  screenshot?: PostScreenshot;
}

export function parsePostText(text: string, agent: string, knownMembers: Iterable<string> = []): ParsedPostMetadata {
  const byLower = new Map(Array.from(knownMembers, (n) => [n.toLowerCase(), n]));
  // Ignore @mentions / @all / @#channel inside fenced or inline code blocks to avoid accidental wake storms.
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, " ");
  const channelMentions = [...new Set(Array.from(prose.matchAll(/(?<![a-zA-Z0-9_.-])@#([a-zA-Z0-9][a-zA-Z0-9_-]*)/g), (m) => m[1].toLowerCase()))];
  const broadcast = /(?<![a-zA-Z0-9_.-])@all(?![a-zA-Z0-9_-])/i.test(prose);
  const mentions = [...new Set(
    Array.from(prose.matchAll(/(?<![a-zA-Z0-9_.-])@([a-zA-Z0-9][a-zA-Z0-9_-]*)/g), (m) => m[1])
      .filter((n) => n.toLowerCase() !== "all")
      .map((n) => byLower.get(n.toLowerCase()) ?? n),
  )];
  const inferredKind: PostKind = /\[done\]/i.test(text) ? "done"
    : /\[blocked\]|\[blocker\]/i.test(text) ? "blocker"
    : /\[stall\]/i.test(text) ? "stall"
    : /\[decision\]/i.test(text) ? "decision"
    : /\[review\]|\[approved\]|\[changes-requested\]/i.test(text) ? "review"
    : agent.trim().toLowerCase() === "user" ? "user" : "message";
  const shot = text.match(/^\s*Screenshot:\s*([^|\r\n]+?)(?:\s*\|\s*([^\r\n]*))?\s*$/im);
  const screenshot = shot?.[1].trim() ? { path: shot[1].trim(), caption: (shot[2] ?? "").trim() } : undefined;
  return { mentions, channelMentions, broadcast, inferredKind, screenshot };
}

const nowIso = (): string => new Date().toISOString();
const readJson = <T>(p: string): T | null => (fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as T) : null);
const addUnique = (list: string[], value: string): void => { if (!list.includes(value)) list.push(value); };

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    for (let i = 0; i < 5; i++) {
      try { fs.renameSync(tmp, filePath); return; } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if ((code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") || i === 4) throw err;
        // Brief sync retry for transient Windows file locks.
        const until = Date.now() + 10 * (i + 1);
        while (Date.now() < until) { /* wait */ }
      }
    }
  } finally {
    if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }
}

function mergePlan(
  existing: SessionPlan | undefined,
  patch: Pick<UpdateSessionInput, "plan" | "goalTitle" | "goalLine" | "tasks" | "threads">,
  ts: string,
): SessionPlan | undefined {
  const goalTitle = patch.goalTitle ?? patch.plan?.goalTitle;
  const goalLine = patch.goalLine ?? patch.plan?.goalLine;
  const tasks = patch.tasks ?? patch.plan?.tasks;
  const threads = patch.threads ?? patch.plan?.threads;
  if (goalTitle === undefined && goalLine === undefined && tasks === undefined && threads === undefined) return existing;
  const merged: SessionPlan = { ...(existing ?? {}), updatedAt: ts };
  if (goalTitle !== undefined) merged.goalTitle = goalTitle;
  if (goalLine !== undefined) merged.goalLine = goalLine;
  if (tasks !== undefined) {
    merged.tasks = Array.isArray(tasks)
      ? [...tasks]
      : Object.fromEntries(Object.entries(tasks).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, [...v]]));
  }
  if (threads !== undefined) {
    merged.threads = threads.map((t): PlanThread => ({
      goal: String(t.goal),
      ...(t.id !== undefined ? { id: t.id } : {}), ...(t.name !== undefined ? { name: t.name } : {}),
      ...(t.title !== undefined ? { title: t.title } : {}), ...(t.status !== undefined ? { status: t.status } : {}),
      ...(t.members !== undefined ? { members: [...t.members] } : {}), ...(t.tasks !== undefined ? { tasks: [...t.tasks] } : {}),
    }));
  }
  return merged;
}

function buildSummary(s: Session): SessionSummary {
  const members = Object.values(s.members);
  return {
    id: s.id, title: s.title, status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt, head: s.head,
    memberCount: members.length, activeMemberCount: members.filter((m) => m.state !== "dismissed").length,
    postCount: s.posts.length, ...(s.closedAt ? { closedAt: s.closedAt } : {}),
    ...(s.plan?.goalTitle ? { goalTitle: s.plan.goalTitle } : {}), ...(s.plan?.goalLine ? { goalLine: s.plan.goalLine } : {}),
  };
}

const ensureChannel = (s: Session, name: string, createdBy: string, ts: string, topic = ""): Channel =>
  (s.channels[name] ??= { name, topic, createdBy, createdAt: ts, archived: false, subscribers: [] });

function applyMemberPatch(member: Member, patch: UpdateMemberInput): void {
  if (patch.state !== undefined) {
    if (!MEMBER_STATES.has(patch.state)) throw new PackStoreError(`Invalid member state: "${String(patch.state)}"`, 400);
    member.state = patch.state;
  }
  if (patch.threadLink !== undefined) member.threadLink = sanitizeThreadLink(patch.threadLink);
  for (const key of MEMBER_STRING_KEYS) if (patch[key] !== undefined) member[key] = patch[key];
  if (patch.owns !== undefined) member.owns = normalizeOwns(patch.owns);
  if (patch.lastReadSeq !== undefined) member.lastReadSeq = Math.max(0, patch.lastReadSeq);
}

function cleanStringList(items?: string[]): string[] | undefined {
  if (!items) return undefined;
  const cleaned = [...new Set(items.map((s) => s.trim()).filter(Boolean))];
  return cleaned.length ? cleaned : undefined;
}

function computeWakeTargets(session: Session, sender: string, parsed: ParsedPostMetadata): WakeTarget[] {
  const mentionLowers = new Set(parsed.mentions.map((m) => m.toLowerCase()));
  const chMentions = new Set(parsed.channelMentions);
  const targets: WakeTarget[] = [];
  for (const m of Object.values(session.members)) {
    if (m.state === "dismissed" || m.name.toLowerCase() === sender.toLowerCase()) continue;
    const matchedCh = [...chMentions].find((ch) => m.channels.includes(ch) || Boolean(session.channels[ch]?.subscribers.includes(m.name)));
    const reason = mentionLowers.has(m.name.toLowerCase()) ? `mentioned directly (@${m.name})`
      : matchedCh ? `channel mention (@#${matchedCh})` : parsed.broadcast ? "broadcast (@all)" : undefined;
    if (reason) {
      const lower = m.name.toLowerCase();
      const unreadCount = session.posts.filter((p) => p.seq > m.lastReadSeq && p.agent.toLowerCase() !== lower).length;
      targets.push({
        name: m.name, reason, ...(m.threadId ? { threadId: m.threadId } : {}),
        ...(m.threadLink ? { threadLink: m.threadLink } : {}), ...(m.provider ? { provider: m.provider } : {}),
        ...(m.model ? { model: m.model } : {}),
        lastReadSeq: m.lastReadSeq, state: m.state, unreadCount,
      });
    }
  }
  return targets;
}

export class PackStore {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly indexPath: string;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(dataDir || process.env.T3_PACK_DATA_DIR || path.join(os.homedir(), ".t3-pack"));
    this.sessionsDir = path.join(this.dataDir, "sessions");
    this.indexPath = path.join(this.dataDir, "index.json");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  private sessionPath(id: string): string {
    const safeId = sanitizeSessionId(id);
    const base = path.resolve(this.sessionsDir);
    const target = path.resolve(base, `${safeId}.json`);
    if (!target.startsWith(base + path.sep)) throw new PackStoreError("Invalid session path", 400);
    return target;
  }

  private loadIndex(): PackIndex {
    const existing = readJson<PackIndex>(this.indexPath);
    if (existing && Array.isArray(existing.sessions)) return existing;
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    const sessions = fs.readdirSync(this.sessionsDir)
      .filter((f) => f.endsWith(".json") && SESSION_ID_RE.test(f.slice(0, -5)))
      .map((f) => readJson<Session>(this.sessionPath(f.slice(0, -5))))
      .filter((s): s is Session => Boolean(s?.id))
      .map(buildSummary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const activeSessionId = sessions.find((s) => s.status === "active")?.id ?? sessions[0]?.id ?? null;
    const index: PackIndex = { activeSessionId, sessions, updatedAt: nowIso() };
    writeJsonAtomic(this.indexPath, index);
    return index;
  }

  private saveSession(session: Session, setActive?: boolean): void {
    writeJsonAtomic(this.sessionPath(session.id), session);
    const index = this.loadIndex();
    const summary = buildSummary(session);
    const idx = index.sessions.findIndex((s) => s.id === session.id);
    if (idx >= 0) index.sessions[idx] = summary; else index.sessions.push(summary);
    index.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (setActive === true || index.activeSessionId === null) index.activeSessionId = session.id;
    index.updatedAt = nowIso();
    writeJsonAtomic(this.indexPath, index);
  }

  private findMemberKey(s: Session, name: string): string | undefined {
    return s.members[name] ? name : Object.keys(s.members).find((k) => k.toLowerCase() === name.toLowerCase());
  }

  private appendPost(
    session: Session, agent: string, channel: string, text: string, ts: string,
    opts?: {
      kind?: PostKind; extraMentions?: string[]; screenshot?: PostScreenshot;
      replyTo?: number; files?: string[]; checks?: string[]; contracts?: string[]; priority?: PostPriority;
    },
  ): { post: Post; parsed: ParsedPostMetadata } {
    const parsed = parsePostText(text, agent, Object.keys(session.members));
    const screenshot = opts?.screenshot?.path.trim()
      ? { path: opts.screenshot.path.trim(), caption: (opts.screenshot.caption ?? "").trim() } : parsed.screenshot;
    const files = cleanStringList(opts?.files);
    const checks = cleanStringList(opts?.checks);
    const contracts = cleanStringList(opts?.contracts);
    const seq = ++session.head;
    const post: Post = {
      seq, agent, channel, text, time: ts, kind: opts?.kind ?? parsed.inferredKind,
      mentions: opts?.extraMentions ? [...new Set([...opts.extraMentions, ...parsed.mentions])] : parsed.mentions,
      channelMentions: parsed.channelMentions, broadcast: parsed.broadcast,
      ...(screenshot ? { screenshot } : {}),
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(files ? { files } : {}),
      ...(checks ? { checks } : {}),
      ...(contracts ? { contracts } : {}),
      ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
    };
    session.posts.push(post);
    const senderKey = this.findMemberKey(session, agent);
    if (senderKey) {
      const s = session.members[senderKey];
      s.lastPostSeq = seq; s.lastPostTime = ts; s.lastReadSeq = Math.max(s.lastReadSeq, seq); s.updatedAt = ts;
    }
    return { post, parsed };
  }

  listSessions(): ListSessionsResponse {
    const { sessions, activeSessionId } = this.loadIndex();
    return { sessions, activeSessionId };
  }

  resolveSessionId(id?: string): string {
    if (id?.trim() && id.trim() !== "active") {
      const safeId = sanitizeSessionId(id);
      if (!fs.existsSync(this.sessionPath(safeId))) throw new PackStoreError(`Session not found: ${safeId}`, 404);
      return safeId;
    }
    const index = this.loadIndex();
    const ok = (sid: string | null | undefined): sid is string => Boolean(sid && SESSION_ID_RE.test(sid) && fs.existsSync(this.sessionPath(sid)));
    if (ok(index.activeSessionId)) return index.activeSessionId;
    const fallback = index.sessions.find((s) => s.status === "active" && ok(s.id)) ?? index.sessions.find((s) => ok(s.id));
    if (!fallback) throw new PackStoreError("No active session found. Create a session first.", 404);
    return fallback.id;
  }

  getSession(id?: string): Session {
    const resolvedId = this.resolveSessionId(id);
    const session = readJson<Session>(this.sessionPath(resolvedId));
    if (!session) throw new PackStoreError(`Session not found: ${resolvedId}`, 404);
    return session;
  }

  createSession(input: CreateSessionInput = {}): Session {
    const ts = nowIso();
    const slug = (input.title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28);
    const rand = crypto.randomBytes(3).toString("hex");
    let id = input.id ? sanitizeSessionId(input.id) : (slug ? `${slug}-${rand}` : `session-${ts.replace(/[-:T.Z]/g, "").slice(0, 14)}-${rand}`);
    if (fs.existsSync(this.sessionPath(id))) {
      if (input.id) throw new PackStoreError(`Session already exists: ${id}`, 409);
      id = `${id}-${crypto.randomBytes(2).toString("hex")}`;
    }
    const plan = mergePlan(undefined, input, ts);
    const session: Session = {
      id, title: input.title?.trim() || plan?.goalTitle?.trim() || "Pack Session",
      status: "active", createdAt: ts, updatedAt: ts, head: 0, ...(plan ? { plan } : {}),
      channels: { [DEFAULT_CHANNEL]: { name: DEFAULT_CHANNEL, topic: "Main session board", createdBy: "system", createdAt: ts, archived: false, subscribers: [] } },
      members: {}, posts: [],
    };
    this.saveSession(session, input.setActive !== false);
    return session;
  }

  updateSession(id: string | undefined, patch: UpdateSessionInput): Session {
    const session = this.getSession(id);
    const ts = nowIso();
    if (patch.title !== undefined) {
      if (!patch.title.trim()) throw new PackStoreError("Session title cannot be empty", 400);
      session.title = patch.title.trim();
    }
    if (patch.status !== undefined) {
      if (!SESSION_STATUSES.has(patch.status)) throw new PackStoreError(`Invalid session status: "${String(patch.status)}"`, 400);
      session.status = patch.status;
      if (patch.status === "closed") session.closedAt = session.closedAt ?? ts; else delete session.closedAt;
    }
    const plan = mergePlan(session.plan, patch, ts);
    if (plan) session.plan = plan;
    session.updatedAt = ts;
    this.saveSession(session, patch.setActive);
    return session;
  }

  joinMember(sessionId: string | undefined, input: JoinMemberInput): JoinMemberResult {
    const session = this.getSession(sessionId);
    const ts = nowIso();
    const name = normalizeMemberName(input.name);
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    const existingKey = this.findMemberKey(session, name);
    const existing = existingKey ? session.members[existingKey] : undefined;
    const canonicalName = existing?.name ?? name;
    const channels = [...new Set([DEFAULT_CHANNEL, ...(existing?.channels ?? []), ...(input.channels ?? []).map(normalizeChannelName)])];
    const creator = input.postedBy ? normalizeMemberName(input.postedBy) : canonicalName;
    for (const ch of channels) addUnique(ensureChannel(session, ch, creator, ts).subscribers, canonicalName);
    const member: Member = existing
      ? { ...existing, channels, updatedAt: ts }
      : { name: canonicalName, state: "working", channels, joinedAt: ts, updatedAt: ts, lastPostSeq: 0, lastReadSeq: 0 };
    applyMemberPatch(member, input);
    session.members[canonicalName] = member;
    const ownershipConflicts = member.state !== "dismissed" && member.state !== "done"
      ? findOwnershipConflicts(session, canonicalName, member.owns) : [];
    const briefPost = input.brief?.trim()
      ? this.appendPost(session, input.postedBy ? normalizeMemberName(input.postedBy) : DEFAULT_LEAD, DEFAULT_CHANNEL, input.brief, ts, { kind: "brief", extraMentions: [canonicalName] }).post
      : undefined;
    session.updatedAt = ts;
    this.saveSession(session);
    return {
      member,
      ...(briefPost ? { briefPost } : {}),
      head: session.head,
      ...(ownershipConflicts.length ? { ownershipConflicts } : {}),
    };
  }

  updateMember(sessionId: string | undefined, name: string, patch: UpdateMemberInput): Member {
    const session = this.getSession(sessionId);
    const key = this.findMemberKey(session, normalizeMemberName(name));
    if (!key) throw new PackStoreError(`Member not found: ${normalizeMemberName(name)}`, 404);
    const member = session.members[key];
    const ts = nowIso();
    applyMemberPatch(member, patch);
    if (patch.channels !== undefined) {
      const next = [...new Set([DEFAULT_CHANNEL, ...patch.channels.map(normalizeChannelName)])];
      for (const ch of Object.values(session.channels)) ch.subscribers = ch.subscribers.filter((s) => s !== member.name);
      for (const ch of next) addUnique(ensureChannel(session, ch, member.name, ts).subscribers, member.name);
      member.channels = next;
    }
    member.updatedAt = ts;
    session.updatedAt = ts;
    this.saveSession(session);
    return member;
  }

  createPost(sessionId: string | undefined, input: CreatePostInput): CreatePostResult {
    const session = this.getSession(sessionId);
    const ts = nowIso();
    if (!input.text?.trim()) throw new PackStoreError("Post text cannot be empty", 400);
    if (input.kind !== undefined && !POST_KINDS.has(input.kind)) throw new PackStoreError(`Invalid post kind: "${String(input.kind)}"`, 400);
    if (input.priority !== undefined && !POST_PRIORITIES.has(input.priority)) throw new PackStoreError(`Invalid post priority: "${String(input.priority)}"`, 400);
    if (input.nextState !== undefined && !MEMBER_STATES.has(input.nextState)) throw new PackStoreError(`Invalid nextState: "${String(input.nextState)}"`, 400);
    if (input.replyTo !== undefined) {
      if (!Number.isInteger(input.replyTo) || input.replyTo < 1 || input.replyTo > session.head) {
        throw new PackStoreError(`Invalid replyTo: post #${String(input.replyTo)} does not exist (head is #${session.head})`, 400);
      }
    }
    const agent = normalizeMemberName(input.agent);
    const senderKey = this.findMemberKey(session, agent);
    const canonicalAgent = senderKey ? session.members[senderKey].name : agent;
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    const chName = input.channel ? normalizeChannelName(input.channel) : DEFAULT_CHANNEL;
    if (session.channels[chName]?.archived) throw new PackStoreError(`Channel #${chName} is archived`, 400);
    if (!session.channels[chName]) {
      const ch = ensureChannel(session, chName, canonicalAgent, ts);
      if (senderKey) { addUnique(ch.subscribers, canonicalAgent); addUnique(session.members[senderKey].channels, chName); }
    }
    const { post, parsed } = this.appendPost(session, canonicalAgent, chName, input.text, ts, {
      kind: input.kind, screenshot: input.screenshot, replyTo: input.replyTo,
      files: input.files, checks: input.checks, contracts: input.contracts, priority: input.priority,
    });
    let updatedMemberState: MemberState | undefined;
    if (input.nextState !== undefined && senderKey) {
      session.members[senderKey].state = input.nextState;
      session.members[senderKey].updatedAt = ts;
      updatedMemberState = input.nextState;
    }
    const wakeTargets = computeWakeTargets(session, canonicalAgent, parsed);
    session.updatedAt = ts;
    this.saveSession(session);
    return { post, head: session.head, wakeTargets, ...(updatedMemberState !== undefined ? { memberState: updatedMemberState } : {}) };
  }

  readPosts(sessionId: string | undefined, opts: ReadPostsOptions = {}): ReadPostsResult {
    const session = this.getSession(sessionId);
    if (opts.kind !== undefined && !POST_KINDS.has(opts.kind)) {
      throw new PackStoreError(`Invalid post kind: "${String(opts.kind)}"`, 400);
    }
    const hasSeqs = Array.isArray(opts.seqs) && opts.seqs.length > 0;
    const chFilter = opts.channel?.trim() && opts.channel.trim().replace(/^#+/, "").toLowerCase() !== "all"
      ? normalizeChannelName(opts.channel) : undefined;
    const agentName = opts.agent?.trim() ? normalizeMemberName(opts.agent) : undefined;
    const readerKey = agentName ? this.findMemberKey(session, agentName) : undefined;
    const reader = readerKey ? session.members[readerKey] : undefined;
    const explicitSince = typeof opts.since === "number" && Number.isFinite(opts.since) ? opts.since : undefined;
    const effectiveSince = explicitSince !== undefined ? explicitSince : (opts.unreadOnly && reader ? reader.lastReadSeq : undefined);
    const seqSet = hasSeqs ? new Set(opts.seqs) : undefined;

    let posts = seqSet
      ? session.posts.filter((p) => seqSet.has(p.seq))
      : session.posts.filter((p) => (!chFilter || p.channel === chFilter) && (effectiveSince === undefined || p.seq > effectiveSince));

    if (opts.kind !== undefined) {
      posts = posts.filter((p) => p.kind === opts.kind);
    }
    if (opts.mentionsOnly && agentName) {
      posts = posts.filter((p) => postMentionsMember(session, p, reader?.name ?? agentName, reader));
    }

    if (!hasSeqs && typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0) {
      const limit = Math.floor(opts.limit);
      posts = effectiveSince !== undefined ? posts.slice(0, limit) : posts.slice(-limit);
    }
    if (opts.advanceRead !== false && reader) {
      const isUnfiltered = !hasSeqs && !chFilter && !opts.kind && !opts.mentionsOnly;
      const next = posts.length > 0 ? Math.max(reader.lastReadSeq, posts[posts.length - 1].seq)
        : isUnfiltered ? Math.max(reader.lastReadSeq, session.head) : reader.lastReadSeq;
      if (next !== reader.lastReadSeq) { reader.lastReadSeq = next; reader.updatedAt = nowIso(); this.saveSession(session); }
    }
    return { posts, head: session.head };
  }

  manageChannel(sessionId: string | undefined, input: ManageChannelInput): ManageChannelResult {
    const session = this.getSession(sessionId);
    const ts = nowIso();
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    if (input.op === "list") return { channels: Object.values(session.channels) };
    if (!input.channel?.trim()) throw new PackStoreError(`Channel name is required for "${input.op}"`, 400);
    const chName = normalizeChannelName(input.channel);
    let channel: Channel;

    if (input.op === "create") {
      if (session.channels[chName]) {
        channel = session.channels[chName];
        if (input.topic !== undefined) channel.topic = input.topic;
        channel.archived = false;
      } else {
        const creator = input.creator ? normalizeMemberName(input.creator) : DEFAULT_LEAD;
        const cKey = this.findMemberKey(session, creator);
        channel = ensureChannel(session, chName, cKey ? session.members[cKey].name : creator, ts, input.topic ?? "");
        if (cKey) { addUnique(channel.subscribers, session.members[cKey].name); addUnique(session.members[cKey].channels, chName); }
      }
    } else {
      channel = session.channels[chName];
      if (!channel) throw new PackStoreError(`Channel not found: #${chName}`, 404);
      if (input.op === "subscribe" || input.op === "unsubscribe") {
        if (!input.member?.trim()) throw new PackStoreError(`Member name is required for ${input.op}`, 400);
        const mName = normalizeMemberName(input.member);
        const mKey = this.findMemberKey(session, mName);
        const canonical = mKey ? session.members[mKey].name : mName;
        if (input.op === "subscribe") {
          addUnique(channel.subscribers, canonical);
          if (mKey) addUnique(session.members[mKey].channels, chName);
        } else {
          channel.subscribers = channel.subscribers.filter((s) => s.toLowerCase() !== canonical.toLowerCase());
          if (mKey) session.members[mKey].channels = session.members[mKey].channels.filter((c) => c !== chName);
        }
        if (mKey) session.members[mKey].updatedAt = ts;
      } else if (input.op === "archive") {
        if (chName === DEFAULT_CHANNEL) throw new PackStoreError("Cannot archive the #main channel", 400);
        channel.archived = true;
      } else {
        throw new PackStoreError(`Unsupported channel op: ${String(input.op)}`, 400);
      }
    }
    session.updatedAt = ts;
    this.saveSession(session);
    return { channels: Object.values(session.channels), channel };
  }

  getUnreadCount(session: Session, memberName: string): number {
    const key = this.findMemberKey(session, normalizeMemberName(memberName));
    if (!key) return 0;
    const m = session.members[key];
    return session.posts.filter((p) => p.seq > m.lastReadSeq && p.agent.toLowerCase() !== m.name.toLowerCase()).length;
  }
}
