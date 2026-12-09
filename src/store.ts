import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  Channel,
  CreatePostInput,
  CreatePostResult,
  CreateSessionInput,
  JoinMemberInput,
  JoinMemberResult,
  ListSessionsResponse,
  ManageChannelInput,
  ManageChannelResult,
  Member,
  PackIndex,
  Post,
  PostKind,
  PostScreenshot,
  ReadPostsOptions,
  ReadPostsResult,
  Session,
  SessionPlan,
  SessionSummary,
  UpdateMemberInput,
  UpdateSessionInput,
  WakeTarget,
} from "./types.js";

export const DEFAULT_CHANNEL = "main";

export class PackStoreError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "PackStoreError";
    this.statusCode = statusCode;
  }
}

export function normalizeChannelName(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, "").toLowerCase();
  if (!cleaned || /\s/.test(cleaned) || /[\\/]/.test(cleaned)) {
    throw new PackStoreError(`Invalid channel name: "${raw}"`, 400);
  }
  return cleaned;
}

export function normalizeMemberName(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "");
  if (!cleaned || /\s/.test(cleaned) || /[\\/]/.test(cleaned)) {
    throw new PackStoreError(`Invalid member name: "${raw}"`, 400);
  }
  return cleaned;
}

export interface ParsedPostMetadata {
  mentions: string[];
  channelMentions: string[];
  broadcast: boolean;
  inferredKind: PostKind;
  screenshot?: PostScreenshot;
}

export function parsePostText(
  text: string,
  agent: string,
  knownMembers: Iterable<string> = [],
): ParsedPostMetadata {
  const canonicalByLower = new Map<string, string>();
  for (const name of knownMembers) {
    canonicalByLower.set(name.toLowerCase(), name);
  }

  const channelMentionsSet = new Set<string>();
  const channelRegex = /(?<![a-zA-Z0-9_.\-])@#([a-zA-Z0-9][a-zA-Z0-9_-]*)/g;
  for (const match of text.matchAll(channelRegex)) {
    channelMentionsSet.add(match[1].toLowerCase());
  }

  const broadcastRegex = /(?<![a-zA-Z0-9_.\-])@all(?![a-zA-Z0-9_-])/i;
  const broadcast = broadcastRegex.test(text);

  const mentionsSet = new Set<string>();
  const mentionRegex = /(?<![a-zA-Z0-9_.\-])@([a-zA-Z0-9][a-zA-Z0-9_-]*)/g;
  for (const match of text.matchAll(mentionRegex)) {
    const rawName = match[1];
    if (rawName.toLowerCase() === "all") {
      continue;
    }
    const canonical = canonicalByLower.get(rawName.toLowerCase()) ?? rawName;
    mentionsSet.add(canonical);
  }

  let inferredKind: PostKind = "message";
  if (/\[done\]/i.test(text)) {
    inferredKind = "done";
  } else if (/\[blocked\]|\[blocker\]/i.test(text)) {
    inferredKind = "blocker";
  } else if (/\[stall\]/i.test(text)) {
    inferredKind = "stall";
  } else if (agent.trim().toLowerCase() === "user") {
    inferredKind = "user";
  }

  let screenshot: PostScreenshot | undefined;
  const screenshotMatch = text.match(
    /^\s*Screenshot:\s*([^|\r\n]+?)(?:\s*\|\s*([^\r\n]*))?\s*$/im,
  );
  if (screenshotMatch) {
    const imgPath = screenshotMatch[1].trim();
    const caption = (screenshotMatch[2] ?? "").trim();
    if (imgPath) {
      screenshot = { path: imgPath, caption };
    }
  }

  return {
    mentions: Array.from(mentionsSet),
    channelMentions: Array.from(channelMentionsSet),
    broadcast,
    inferredKind,
    screenshot,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function sanitizeSessionId(raw: string): string {
  const cleaned = raw.trim();
  if (
    !cleaned ||
    cleaned === "active" ||
    cleaned.includes("..") ||
    /[\\/\s]/.test(cleaned) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(cleaned)
  ) {
    throw new PackStoreError(`Invalid session id: "${raw}"`, 400);
  }
  return cleaned;
}

function generateSessionId(title?: string): string {
  const slug = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, "")
    .slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return slug ? `${slug}-${rand}` : `session-${stamp}-${rand}`;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(data, null, 2) + "\n";
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;

  try {
    fs.writeFileSync(tmpPath, payload, "utf8");

    let lastErr: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
          lastErr = err;
          // Brief synchronous backoff for transient Windows file locks
          const end = Date.now() + 10 * (attempt + 1);
          while (Date.now() < end) {
            // spin briefly
          }
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

function readJsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

function buildSessionSummary(session: Session): SessionSummary {
  const members = Object.values(session.members);
  const activeMemberCount = members.filter((m) => m.state !== "dismissed").length;
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.closedAt ? { closedAt: session.closedAt } : {}),
    head: session.head,
    memberCount: members.length,
    activeMemberCount,
    postCount: session.posts.length,
    ...(session.plan?.goalTitle ? { goalTitle: session.plan.goalTitle } : {}),
    ...(session.plan?.goalLine ? { goalLine: session.plan.goalLine } : {}),
  };
}

function mergePlan(
  existing: SessionPlan | undefined,
  patch: {
    plan?: SessionPlan;
    goalTitle?: string;
    goalLine?: string;
    tasks?: Record<string, string[]> | string[];
    threads?: SessionPlan["threads"];
  },
  timestamp: string,
): SessionPlan | undefined {
  const hasUpdates =
    patch.plan !== undefined ||
    patch.goalTitle !== undefined ||
    patch.goalLine !== undefined ||
    patch.tasks !== undefined ||
    patch.threads !== undefined;

  if (!hasUpdates) {
    return existing;
  }

  const merged: SessionPlan = {
    ...(existing ?? {}),
    ...(patch.plan ?? {}),
  };

  if (patch.goalTitle !== undefined) {
    merged.goalTitle = patch.goalTitle;
  }
  if (patch.goalLine !== undefined) {
    merged.goalLine = patch.goalLine;
  }
  if (patch.tasks !== undefined) {
    merged.tasks = patch.tasks;
  }
  if (patch.threads !== undefined) {
    merged.threads = patch.threads;
  }
  merged.updatedAt = timestamp;
  return merged;
}

function createDefaultMainChannel(createdAt: string): Channel {
  return {
    name: DEFAULT_CHANNEL,
    topic: "Main session board",
    createdBy: "system",
    createdAt,
    archived: false,
    subscribers: [],
  };
}

function addUnique(list: string[], value: string): string[] {
  if (!list.includes(value)) {
    list.push(value);
  }
  return list;
}

export class PackStore {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly indexPath: string;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(
      dataDir || process.env.T3_PACK_DATA_DIR || path.join(os.homedir(), ".t3-pack"),
    );
    this.sessionsDir = path.join(this.dataDir, "sessions");
    this.indexPath = path.join(this.dataDir, "index.json");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  private sessionPath(id: string): string {
    return path.join(this.sessionsDir, `${id}.json`);
  }

  private loadIndex(): PackIndex {
    const existing = readJsonFile<PackIndex>(this.indexPath);
    if (existing && Array.isArray(existing.sessions)) {
      return existing;
    }
    return this.rebuildIndex();
  }

  private rebuildIndex(): PackIndex {
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    const files = fs
      .readdirSync(this.sessionsDir)
      .filter((f) => f.endsWith(".json"));
    const summaries: SessionSummary[] = [];

    for (const file of files) {
      const session = readJsonFile<Session>(path.join(this.sessionsDir, file));
      if (session && session.id) {
        summaries.push(buildSessionSummary(session));
      }
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const active =
      summaries.find((s) => s.status === "active")?.id ??
      summaries[0]?.id ??
      null;

    const index: PackIndex = {
      activeSessionId: active,
      sessions: summaries,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.indexPath, index);
    return index;
  }

  private saveSession(session: Session, setActive?: boolean): void {
    writeJsonAtomic(this.sessionPath(session.id), session);
    const index = this.loadIndex();
    const summary = buildSessionSummary(session);
    const existingIdx = index.sessions.findIndex((s) => s.id === session.id);
    if (existingIdx >= 0) {
      index.sessions[existingIdx] = summary;
    } else {
      index.sessions.push(summary);
    }
    index.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    if (setActive === true || index.activeSessionId === null) {
      index.activeSessionId = session.id;
    }
    index.updatedAt = nowIso();
    writeJsonAtomic(this.indexPath, index);
  }

  private loadSessionRaw(id: string): Session | null {
    return readJsonFile<Session>(this.sessionPath(id));
  }

  private findMemberKey(session: Session, name: string): string | undefined {
    if (session.members[name]) {
      return name;
    }
    const lower = name.toLowerCase();
    return Object.keys(session.members).find((k) => k.toLowerCase() === lower);
  }

  private ensureMainChannel(session: Session, timestamp: string): Channel {
    if (!session.channels[DEFAULT_CHANNEL]) {
      session.channels[DEFAULT_CHANNEL] = createDefaultMainChannel(timestamp);
    }
    return session.channels[DEFAULT_CHANNEL];
  }

  listSessions(): ListSessionsResponse {
    const index = this.loadIndex();
    return {
      sessions: index.sessions,
      activeSessionId: index.activeSessionId,
    };
  }

  resolveSessionId(id?: string): string {
    if (id && id.trim() !== "" && id.trim() !== "active") {
      const safeId = sanitizeSessionId(id);
      if (!fs.existsSync(this.sessionPath(safeId))) {
        throw new PackStoreError(`Session not found: ${safeId}`, 404);
      }
      return safeId;
    }

    const index = this.loadIndex();
    if (index.activeSessionId && fs.existsSync(this.sessionPath(index.activeSessionId))) {
      return index.activeSessionId;
    }

    const fallback =
      index.sessions.find(
        (s) => s.status === "active" && fs.existsSync(this.sessionPath(s.id)),
      ) ?? index.sessions.find((s) => fs.existsSync(this.sessionPath(s.id)));

    if (!fallback) {
      throw new PackStoreError("No active session found. Create a session first.", 404);
    }

    return fallback.id;
  }

  getSession(id?: string): Session {
    const resolvedId = this.resolveSessionId(id);
    const session = this.loadSessionRaw(resolvedId);
    if (!session) {
      throw new PackStoreError(`Session not found: ${resolvedId}`, 404);
    }
    return session;
  }

  createSession(input: CreateSessionInput = {}): Session {
    const timestamp = nowIso();
    let id = input.id ? sanitizeSessionId(input.id) : generateSessionId(input.title);
    if (fs.existsSync(this.sessionPath(id))) {
      if (input.id) {
        throw new PackStoreError(`Session already exists: ${id}`, 409);
      }
      id = `${id}-${crypto.randomBytes(2).toString("hex")}`;
    }

    const plan = mergePlan(undefined, input, timestamp);
    const title = input.title?.trim() || plan?.goalTitle?.trim() || "Pack Session";

    const session: Session = {
      id,
      title,
      status: "active",
      createdAt: timestamp,
      updatedAt: timestamp,
      head: 0,
      ...(plan ? { plan } : {}),
      channels: {
        [DEFAULT_CHANNEL]: createDefaultMainChannel(timestamp),
      },
      members: {},
      posts: [],
    };

    this.saveSession(session, input.setActive !== false);
    return session;
  }

  updateSession(id: string | undefined, patch: UpdateSessionInput): Session {
    const session = this.getSession(id);
    const timestamp = nowIso();

    if (patch.title !== undefined) {
      const trimmed = patch.title.trim();
      if (!trimmed) {
        throw new PackStoreError("Session title cannot be empty", 400);
      }
      session.title = trimmed;
    }

    if (patch.status !== undefined) {
      session.status = patch.status;
      if (patch.status === "closed") {
        session.closedAt = session.closedAt ?? timestamp;
      } else {
        delete session.closedAt;
      }
    }

    const updatedPlan = mergePlan(session.plan, patch, timestamp);
    if (updatedPlan) {
      session.plan = updatedPlan;
    }

    session.updatedAt = timestamp;
    this.saveSession(session, patch.setActive);
    return session;
  }

  joinMember(sessionId: string | undefined, input: JoinMemberInput): JoinMemberResult {
    const session = this.getSession(sessionId);
    const timestamp = nowIso();
    const name = normalizeMemberName(input.name);

    this.ensureMainChannel(session, timestamp);

    const existingKey = this.findMemberKey(session, name);
    const existing = existingKey ? session.members[existingKey] : undefined;
    const canonicalName = existing ? existing.name : name;

    const requestedChannels = [
      DEFAULT_CHANNEL,
      ...(existing?.channels ?? []),
      ...(input.channels ?? []).map(normalizeChannelName),
    ];
    const uniqueChannels = Array.from(new Set(requestedChannels));

    for (const chName of uniqueChannels) {
      if (!session.channels[chName]) {
        session.channels[chName] = {
          name: chName,
          topic: "",
          createdBy: input.postedBy ? normalizeMemberName(input.postedBy) : canonicalName,
          createdAt: timestamp,
          archived: false,
          subscribers: [],
        };
      }
      addUnique(session.channels[chName].subscribers, canonicalName);
    }

    const member: Member = {
      name: canonicalName,
      role: input.role ?? existing?.role,
      provider: input.provider ?? existing?.provider,
      model: input.model ?? existing?.model,
      threadId: input.threadId ?? existing?.threadId,
      threadLink: input.threadLink ?? existing?.threadLink,
      workspace: input.workspace ?? existing?.workspace,
      brief: input.brief ?? existing?.brief,
      state: input.state ?? existing?.state ?? "working",
      channels: uniqueChannels,
      joinedAt: existing?.joinedAt ?? timestamp,
      updatedAt: timestamp,
      lastPostSeq: existing?.lastPostSeq ?? 0,
      ...(existing?.lastPostTime ? { lastPostTime: existing.lastPostTime } : {}),
      lastReadSeq: existing?.lastReadSeq ?? 0,
    };

    if (member.role === undefined) delete member.role;
    if (member.provider === undefined) delete member.provider;
    if (member.model === undefined) delete member.model;
    if (member.threadId === undefined) delete member.threadId;
    if (member.threadLink === undefined) delete member.threadLink;
    if (member.workspace === undefined) delete member.workspace;
    if (member.brief === undefined) delete member.brief;

    session.members[canonicalName] = member;
    session.updatedAt = timestamp;

    let briefPost: Post | undefined;
    if (input.brief && input.brief.trim() !== "") {
      const postedBy = input.postedBy ? normalizeMemberName(input.postedBy) : "coordinator";
      const parsed = parsePostText(input.brief, postedBy, Object.keys(session.members));
      const mentions = Array.from(new Set([canonicalName, ...parsed.mentions]));
      const seq = session.head + 1;
      session.head = seq;

      briefPost = {
        seq,
        agent: postedBy,
        channel: DEFAULT_CHANNEL,
        text: input.brief,
        time: timestamp,
        kind: "brief",
        mentions,
        channelMentions: parsed.channelMentions,
        broadcast: parsed.broadcast,
        ...(parsed.screenshot ? { screenshot: parsed.screenshot } : {}),
      };
      session.posts.push(briefPost);

      const senderKey = this.findMemberKey(session, postedBy);
      if (senderKey) {
        const sender = session.members[senderKey];
        sender.lastPostSeq = seq;
        sender.lastPostTime = timestamp;
        sender.lastReadSeq = Math.max(sender.lastReadSeq, seq);
        sender.updatedAt = timestamp;
      }
    }

    this.saveSession(session);
    return {
      member,
      ...(briefPost ? { briefPost } : {}),
      head: session.head,
    };
  }

  updateMember(
    sessionId: string | undefined,
    name: string,
    patch: UpdateMemberInput,
  ): Member {
    const session = this.getSession(sessionId);
    const normalizedName = normalizeMemberName(name);
    const key = this.findMemberKey(session, normalizedName);
    if (!key) {
      throw new PackStoreError(`Member not found: ${normalizedName}`, 404);
    }

    const member = session.members[key];
    const timestamp = nowIso();

    if (patch.role !== undefined) member.role = patch.role;
    if (patch.provider !== undefined) member.provider = patch.provider;
    if (patch.model !== undefined) member.model = patch.model;
    if (patch.threadId !== undefined) member.threadId = patch.threadId;
    if (patch.threadLink !== undefined) member.threadLink = patch.threadLink;
    if (patch.workspace !== undefined) member.workspace = patch.workspace;
    if (patch.brief !== undefined) member.brief = patch.brief;
    if (patch.state !== undefined) member.state = patch.state;
    if (patch.lastReadSeq !== undefined) {
      member.lastReadSeq = Math.max(0, patch.lastReadSeq);
    }

    if (patch.channels !== undefined) {
      const nextChannels = Array.from(
        new Set([DEFAULT_CHANNEL, ...patch.channels.map(normalizeChannelName)]),
      );
      for (const ch of Object.values(session.channels)) {
        ch.subscribers = ch.subscribers.filter((s) => s !== member.name);
      }
      for (const chName of nextChannels) {
        if (!session.channels[chName]) {
          session.channels[chName] = {
            name: chName,
            topic: "",
            createdBy: member.name,
            createdAt: timestamp,
            archived: false,
            subscribers: [],
          };
        }
        addUnique(session.channels[chName].subscribers, member.name);
      }
      member.channels = nextChannels;
    }

    member.updatedAt = timestamp;
    session.updatedAt = timestamp;
    this.saveSession(session);
    return member;
  }

  createPost(sessionId: string | undefined, input: CreatePostInput): CreatePostResult {
    const session = this.getSession(sessionId);
    const timestamp = nowIso();

    if (!input.text || input.text.trim() === "") {
      throw new PackStoreError("Post text cannot be empty", 400);
    }

    const agentName = normalizeMemberName(input.agent);
    const senderKey = this.findMemberKey(session, agentName);
    const canonicalAgent = senderKey ? session.members[senderKey].name : agentName;

    this.ensureMainChannel(session, timestamp);
    const channelName = input.channel
      ? normalizeChannelName(input.channel)
      : DEFAULT_CHANNEL;

    const existingChannel = session.channels[channelName];
    if (existingChannel?.archived) {
      throw new PackStoreError(`Channel #${channelName} is archived`, 400);
    }
    if (!existingChannel) {
      session.channels[channelName] = {
        name: channelName,
        topic: "",
        createdBy: canonicalAgent,
        createdAt: timestamp,
        archived: false,
        subscribers: senderKey ? [canonicalAgent] : [],
      };
      if (senderKey) {
        addUnique(session.members[senderKey].channels, channelName);
      }
    }

    const parsed = parsePostText(input.text, canonicalAgent, Object.keys(session.members));
    const kind: PostKind = input.kind ?? parsed.inferredKind;

    let screenshot: PostScreenshot | undefined;
    if (input.screenshot && input.screenshot.path.trim() !== "") {
      screenshot = {
        path: input.screenshot.path.trim(),
        caption: (input.screenshot.caption ?? "").trim(),
      };
    } else if (parsed.screenshot) {
      screenshot = parsed.screenshot;
    }

    const seq = session.head + 1;
    session.head = seq;

    const post: Post = {
      seq,
      agent: canonicalAgent,
      channel: channelName,
      text: input.text,
      time: timestamp,
      kind,
      mentions: parsed.mentions,
      channelMentions: parsed.channelMentions,
      broadcast: parsed.broadcast,
      ...(screenshot ? { screenshot } : {}),
    };

    session.posts.push(post);

    if (senderKey) {
      const sender = session.members[senderKey];
      sender.lastPostSeq = seq;
      sender.lastPostTime = timestamp;
      sender.lastReadSeq = Math.max(sender.lastReadSeq, seq);
      sender.updatedAt = timestamp;
    }

    const mentionLowerSet = new Set(parsed.mentions.map((m) => m.toLowerCase()));
    const channelMentionSet = new Set(parsed.channelMentions);

    const wakeTargets: WakeTarget[] = [];
    for (const member of Object.values(session.members)) {
      if (member.state === "dismissed") {
        continue;
      }
      if (member.name.toLowerCase() === canonicalAgent.toLowerCase()) {
        continue;
      }

      let reason: string | undefined;
      if (mentionLowerSet.has(member.name.toLowerCase())) {
        reason = `mentioned directly (@${member.name})`;
      } else {
        const matchedChannel = Array.from(channelMentionSet).find(
          (chName) =>
            member.channels.includes(chName) ||
            Boolean(session.channels[chName]?.subscribers.includes(member.name)),
        );
        if (matchedChannel) {
          reason = `channel mention (@#${matchedChannel})`;
        } else if (parsed.broadcast) {
          reason = "broadcast (@all)";
        }
      }

      if (reason) {
        wakeTargets.push({
          name: member.name,
          ...(member.threadId ? { threadId: member.threadId } : {}),
          ...(member.threadLink ? { threadLink: member.threadLink } : {}),
          ...(member.provider ? { provider: member.provider } : {}),
          ...(member.model ? { model: member.model } : {}),
          reason,
        });
      }
    }

    session.updatedAt = timestamp;
    this.saveSession(session);

    return {
      post,
      head: session.head,
      wakeTargets,
    };
  }

  readPosts(
    sessionId: string | undefined,
    opts: ReadPostsOptions = {},
  ): ReadPostsResult {
    const session = this.getSession(sessionId);
    let posts: Post[];

    const hasSeqsFilter = Array.isArray(opts.seqs) && opts.seqs.length > 0;
    const normalizedChannel =
      opts.channel &&
      opts.channel.trim() !== "" &&
      opts.channel.trim().replace(/^#+/, "").toLowerCase() !== "all"
        ? normalizeChannelName(opts.channel)
        : undefined;

    if (hasSeqsFilter) {
      const seqSet = new Set(opts.seqs);
      posts = session.posts.filter((p) => seqSet.has(p.seq));
    } else {
      posts = session.posts;
      if (normalizedChannel) {
        posts = posts.filter((p) => p.channel === normalizedChannel);
      }
      if (typeof opts.since === "number" && Number.isFinite(opts.since)) {
        const since = opts.since;
        posts = posts.filter((p) => p.seq > since);
      }
      if (typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0) {
        const limit = Math.floor(opts.limit);
        if (typeof opts.since === "number" && Number.isFinite(opts.since)) {
          posts = posts.slice(0, limit);
        } else {
          posts = posts.slice(-limit);
        }
      }
    }

    if (opts.agent && opts.agent.trim() !== "") {
      const agentKey = this.findMemberKey(session, normalizeMemberName(opts.agent));
      if (agentKey) {
        const member = session.members[agentKey];
        let nextReadSeq = member.lastReadSeq;
        if (posts.length > 0) {
          nextReadSeq = Math.max(nextReadSeq, posts[posts.length - 1].seq);
        } else if (!hasSeqsFilter && !normalizedChannel) {
          nextReadSeq = Math.max(nextReadSeq, session.head);
        }
        if (nextReadSeq !== member.lastReadSeq) {
          member.lastReadSeq = nextReadSeq;
          member.updatedAt = nowIso();
          this.saveSession(session);
        }
      }
    }

    return {
      posts,
      head: session.head,
    };
  }

  manageChannel(
    sessionId: string | undefined,
    input: ManageChannelInput,
  ): ManageChannelResult {
    const session = this.getSession(sessionId);
    const timestamp = nowIso();
    this.ensureMainChannel(session, timestamp);

    if (input.op === "list") {
      return {
        channels: Object.values(session.channels),
      };
    }

    if (!input.channel || input.channel.trim() === "") {
      throw new PackStoreError(`Channel name is required for "${input.op}"`, 400);
    }

    const chName = normalizeChannelName(input.channel);

    if (input.op === "create") {
      const existing = session.channels[chName];
      if (existing) {
        if (input.topic !== undefined) {
          existing.topic = input.topic;
        }
        if (existing.archived) {
          existing.archived = false;
        }
        session.updatedAt = timestamp;
        this.saveSession(session);
        return {
          channels: Object.values(session.channels),
          channel: existing,
        };
      }

      const creator = input.creator ? normalizeMemberName(input.creator) : "coordinator";
      const creatorKey = this.findMemberKey(session, creator);
      const subscribers: string[] = [];
      if (creatorKey) {
        const canonicalCreator = session.members[creatorKey].name;
        subscribers.push(canonicalCreator);
        addUnique(session.members[creatorKey].channels, chName);
      }

      const created: Channel = {
        name: chName,
        topic: input.topic ?? "",
        createdBy: creatorKey ? session.members[creatorKey].name : creator,
        createdAt: timestamp,
        archived: false,
        subscribers,
      };
      session.channels[chName] = created;
      session.updatedAt = timestamp;
      this.saveSession(session);

      return {
        channels: Object.values(session.channels),
        channel: created,
      };
    }

    const target = session.channels[chName];
    if (!target) {
      throw new PackStoreError(`Channel not found: #${chName}`, 404);
    }

    if (input.op === "subscribe") {
      if (!input.member || input.member.trim() === "") {
        throw new PackStoreError("Member name is required for subscribe", 400);
      }
      const memberName = normalizeMemberName(input.member);
      const memberKey = this.findMemberKey(session, memberName);
      const canonical = memberKey ? session.members[memberKey].name : memberName;

      addUnique(target.subscribers, canonical);
      if (memberKey) {
        addUnique(session.members[memberKey].channels, chName);
        session.members[memberKey].updatedAt = timestamp;
      }
      session.updatedAt = timestamp;
      this.saveSession(session);

      return {
        channels: Object.values(session.channels),
        channel: target,
      };
    }

    if (input.op === "unsubscribe") {
      if (!input.member || input.member.trim() === "") {
        throw new PackStoreError("Member name is required for unsubscribe", 400);
      }
      const memberName = normalizeMemberName(input.member);
      const memberKey = this.findMemberKey(session, memberName);
      const canonical = memberKey ? session.members[memberKey].name : memberName;

      target.subscribers = target.subscribers.filter(
        (s) => s.toLowerCase() !== canonical.toLowerCase(),
      );
      if (memberKey) {
        session.members[memberKey].channels = session.members[memberKey].channels.filter(
          (c) => c !== chName,
        );
        session.members[memberKey].updatedAt = timestamp;
      }
      session.updatedAt = timestamp;
      this.saveSession(session);

      return {
        channels: Object.values(session.channels),
        channel: target,
      };
    }

    if (input.op === "archive") {
      if (chName === DEFAULT_CHANNEL) {
        throw new PackStoreError("Cannot archive the #main channel", 400);
      }
      target.archived = true;
      session.updatedAt = timestamp;
      this.saveSession(session);

      return {
        channels: Object.values(session.channels),
        channel: target,
      };
    }

    throw new PackStoreError(`Unsupported channel op: ${String(input.op)}`, 400);
  }

  getUnreadCount(session: Session, memberName: string): number {
    const key = this.findMemberKey(session, normalizeMemberName(memberName));
    if (!key) {
      return 0;
    }
    const member = session.members[key];
    return session.posts.filter(
      (p) => p.seq > member.lastReadSeq && p.agent.toLowerCase() !== member.name.toLowerCase(),
    ).length;
  }
}
