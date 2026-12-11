import { recordEvidence, report } from "./coordination.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ActiveBlocker, BatchCreateTasksInput, Channel, CompactPost, CreatePostInput, CreatePostResult, CreateSessionInput,
  CreateTaskInput, DecisionSummary, JoinMemberInput, JoinMemberResult, ListSessionsResponse,
  ListTasksOptions, ManageChannelInput, ManageChannelResult, Member, MemberState, MyTaskSummary, OpenProposal, OwnershipConflict,
  PackIndex, PlanThread, Post, PostKind, PostPriority, PostScreenshot, ReadDigest, ReadPostsOptions, ReadPostsResult,
  Session, SessionPlan, SessionStatus, SessionSummary, TaskArtifacts, TaskBoardSummary, TaskCard, TaskDeleteResult,
  TaskGetResult, TaskListResult, TaskMutationResult, TaskStatus, UpdateMemberInput, UpdateSessionInput,
  UpdateTaskInput, WakeTarget,
  ManageToolInput, ManageToolResult, PackTool,
} from "./types.js";

export const DEFAULT_CHANNEL = "main";
export const DEFAULT_LEAD = "alpha";

export const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const THREAD_LINK_RE = /^(?:t3-thread:\/\/v2|t3code:\/\/threads)\/[A-Za-z0-9._-]+\/(?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+$/;
const MD_THREAD_LINK_RE = /^\[[^\]]*\]\(((?:t3-thread:\/\/v2|t3code:\/\/threads)\/[A-Za-z0-9._-]+\/(?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)\)$/;
const UNSAFE_PCT_RE = /%(?:00|2e|2f|5c)/i;
const MEMBER_STATES = new Set<MemberState>(["working", "waiting", "done", "dismissed"]);
const SESSION_STATUSES = new Set<SessionStatus>(["active", "closed"]);
const TASK_STATUSES = new Set<TaskStatus>(["todo", "in_progress", "in_review", "blocked", "done"]);
const POST_KINDS = new Set<PostKind>(["brief", "message", "done", "blocker", "stall", "user", "decision", "proposal", "review"]);
const BANNED_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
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
  if (!out || /[\s\\/\0]/.test(out) || BANNED_RECORD_KEYS.has(out.toLowerCase())) {
    throw new PackStoreError(`Invalid ${label}: "${raw}"`, 400);
  }
  return out;
}

export const normalizeChannelName = (raw: string): string => cleanId(raw, /^#+/, "channel name", true);
export const normalizeMemberName = (raw: string): string => cleanId(raw, /^@+/, "member name");

export function sanitizeSessionId(raw: string): string {
  const id = raw.trim();
  if (!id || id === "active" || id.includes("..") || id.includes("\0") || BANNED_RECORD_KEYS.has(id) || !SESSION_ID_RE.test(id)) {
    throw new PackStoreError(`Invalid session id: "${raw}"`, 400);
  }
  return id;
}

export function sanitizeTaskId(raw: string): string {
  const id = raw.trim();
  if (!id || id.includes("..") || id.includes("\0") || BANNED_RECORD_KEYS.has(id.toLowerCase()) || !TASK_ID_RE.test(id)) {
    throw new PackStoreError(`Invalid task id: "${raw}"`, 400);
  }
  return id;
}

function hasUnsafeThreadSegment(seg: string): boolean {
  let cur = seg;
  for (let i = 0; i < 4; i += 1) {
    if (cur.includes("..") || cur.includes("\0") || cur.includes("/") || cur.includes("\\") || UNSAFE_PCT_RE.test(cur)) {
      return true;
    }
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      return true;
    }
    if (next === cur) return false;
    cur = next;
  }
  return true;
}

export function sanitizeThreadLink(raw: string): string {
  const trimmed = raw.trim();
  const url = trimmed.match(MD_THREAD_LINK_RE)?.[1] ?? trimmed;
  if (!THREAD_LINK_RE.test(url)) {
    throw new PackStoreError("Invalid threadLink: expected t3-thread://v2/<env>/<thread> or t3code://threads/<env>/<thread>", 400);
  }
  const parts = url.split("/");
  const envId = parts[3] ?? "";
  const threadId = parts[4] ?? "";
  if (envId.includes("..") || envId.includes("\0") || hasUnsafeThreadSegment(threadId)) {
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

const getSessionTasks = (session: Session): TaskCard[] => (Array.isArray(session.tasks) ? session.tasks : []);

export function findTaskOwnershipConflicts(
  session: Session,
  taskId: string | undefined,
  assignees: string[],
  owns?: string[],
): OwnershipConflict[] {
  if (!owns?.length) return [];
  const normalized = normalizeOwns(owns);
  if (!normalized.length) return [];
  const selfLower = taskId?.toLowerCase();
  const assigneeSet = new Set(assignees.map((a) => a.toLowerCase()));
  const conflicts: OwnershipConflict[] = [];

  for (const other of getSessionTasks(session)) {
    if (selfLower && other.id.toLowerCase() === selfLower) continue;
    if (other.status === "done") continue;
    if (!other.owns?.length) continue;
    const otherAssignees = new Set(other.assignees.map((a) => a.toLowerCase()));
    const identicalNonEmpty = assigneeSet.size > 0 && assigneeSet.size === otherAssignees.size &&
      [...assigneeSet].every((a) => otherAssignees.has(a));
    if (identicalNonEmpty) continue;
    const otherOwns = normalizeOwns(other.owns);
    for (const p of normalized) {
      for (const op of otherOwns) {
        if (pathsOverlap(p, op)) {
          conflicts.push({ member: `task:${other.id}`, path: p, conflictingPath: op });
        }
      }
    }
  }

  for (const m of Object.values(session.members)) {
    if (m.state === "dismissed" || m.state === "done") continue;
    if (assigneeSet.has(m.name.toLowerCase())) continue;
    if (!m.owns?.length) continue;
    for (const p of normalized) {
      for (const mp of m.owns) {
        if (pathsOverlap(p, mp)) {
          conflicts.push({ member: m.name, path: p, conflictingPath: mp });
        }
      }
    }
  }
  return conflicts;
}

function validateTaskDag(tasks: TaskCard[]): void {
  const byLower = new Map<string, TaskCard>();
  for (const t of tasks) byLower.set(t.id.toLowerCase(), t);

  for (const t of tasks) {
    for (const dep of t.blockedBy ?? []) {
      const depLower = dep.toLowerCase();
      if (depLower === t.id.toLowerCase()) {
        throw new PackStoreError(`Task ${t.id} cannot depend on itself`, 400);
      }
      if (!byLower.has(depLower)) {
        throw new PackStoreError(`Task ${t.id} references unknown dependency: ${dep}`, 400);
      }
    }
  }

  const color = new Map<string, 0 | 1 | 2>();
  for (const startId of byLower.keys()) {
    if ((color.get(startId) ?? 0) !== 0) continue;
    const frames: Array<{ idLower: string; deps: string[]; idx: number }> = [
      { idLower: startId, deps: byLower.get(startId)!.blockedBy ?? [], idx: 0 },
    ];
    const pathIds: string[] = [byLower.get(startId)!.id];
    color.set(startId, 1);

    while (frames.length > 0) {
      const top = frames[frames.length - 1];
      if (top.idx < top.deps.length) {
        const depLower = top.deps[top.idx++].toLowerCase();
        const state = color.get(depLower) ?? 0;
        if (state === 1) {
          const start = pathIds.findIndex((s) => s.toLowerCase() === depLower);
          const cycle = [...pathIds.slice(start), byLower.get(depLower)!.id].join(" -> ");
          throw new PackStoreError(`Dependency cycle detected: ${cycle}`, 400);
        }
        if (state === 0) {
          const depTask = byLower.get(depLower)!;
          color.set(depLower, 1);
          pathIds.push(depTask.id);
          frames.push({ idLower: depLower, deps: depTask.blockedBy ?? [], idx: 0 });
        }
      } else {
        frames.pop();
        pathIds.pop();
        color.set(top.idLower, 2);
      }
    }
  }
}

export function isComplete(card: TaskCard): boolean {
  return card.status === "done" && (!(card.reviewers?.length || card.revision) || !!card.verified);
}

// Invalidate the whole dependent chain before another worker can act on stale approvals.
function invalidateDependents(session: Session, root: TaskCard, ts: string): void {
  const children = new Map<string, TaskCard[]>();
  for (const card of getSessionTasks(session)) {
    for (const id of card.blockedBy ?? []) {
      const list = children.get(id) ?? [];
      list.push(card);
      children.set(id, list);
    }
  }
  const changed = new Set([root.id]);
  for (const id of changed) {
    for (const child of children.get(id) ?? []) {
      changed.add(child.id);
      if (child.status !== "done" && child.status !== "in_review") continue;
      child.status = "todo";
      child.updatedAt = ts;
      delete child.verified;
      delete child.submission;
    }
  }
}

export function getUnresolvedDeps(session: Session, task: TaskCard): string[] {
  if (!task.blockedBy?.length) return [];
  const byLower = new Map(getSessionTasks(session).map((t) => [t.id.toLowerCase(), t]));
  const unresolved: string[] = [];
  for (const dep of task.blockedBy) {
    const target = byLower.get(dep.toLowerCase());
    if (target && !isComplete(target)) unresolved.push(target.id);
  }
  return unresolved;
}

export function getUnresolvedDepsMap(session: Session): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const t of getSessionTasks(session)) {
    map[t.id] = getUnresolvedDeps(session, t);
  }
  return map;
}

export function getTaskBoardSummary(session: Session): TaskBoardSummary {
  const tasks = getSessionTasks(session);
  const counts: Record<TaskStatus, number> = {
    todo: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0,
  };
  const readyIds: string[] = [];
  const blockedIds: string[] = [];
  const inReviewIds: string[] = [];
  const unresolvedMap = getUnresolvedDepsMap(session);

  for (const t of tasks) {
    counts[t.status] += 1;
    const unresolved = unresolvedMap[t.id] ?? [];
    if (t.status === "todo" && unresolved.length === 0) readyIds.push(t.id);
    if (t.status === "blocked" || (t.status !== "done" && unresolved.length > 0)) blockedIds.push(t.id);
    if (t.status === "in_review") inReviewIds.push(t.id);
  }
  return { total: tasks.length, counts, readyIds, blockedIds, inReviewIds };
}

function findNewlyUnblockedTasks(session: Session, completedTaskId: string): TaskCard[] {
  const targetLower = completedTaskId.toLowerCase();
  return getSessionTasks(session).filter((t) =>
    t.status !== "done" &&
    Boolean(t.blockedBy?.some((d) => d.toLowerCase() === targetLower)) &&
    getUnresolvedDeps(session, t).length === 0,
  );
}

export function getTaskPostCounts(session: Session): Record<string, number> {
  const counts: Record<string, number> = {};
  const byLower = new Map<string, string>();
  for (const t of getSessionTasks(session)) {
    counts[t.id] = 0;
    byLower.set(t.id.toLowerCase(), t.id);
  }
  for (const p of session.posts) {
    if (!p.taskId) continue;
    const id = byLower.get(p.taskId.toLowerCase());
    if (id) counts[id] += 1;
  }
  return counts;
}

export function toCompactPost(p: Post): CompactPost {
  return {
    ...(p.evidence ? { evidence: p.evidence } : {}),
    ...(p.usage ? { usage: p.usage } : {}),
    seq: p.seq, agent: p.agent, channel: p.channel, kind: p.kind, text: p.text, time: p.time,
    ...(p.replyTo !== undefined ? { replyTo: p.replyTo } : {}),
    ...(p.priority !== undefined ? { priority: p.priority } : {}),
    ...(p.taskId !== undefined ? { taskId: p.taskId } : {}),
    ...(p.taskStatus !== undefined ? { taskStatus: p.taskStatus } : {}),
    ...(p.files?.length ? { files: p.files } : {}),
    ...(p.checks?.length ? { checks: p.checks } : {}),
    ...(p.contracts?.length ? { contracts: p.contracts } : {}),
    ...(p.mentions.length ? { mentions: p.mentions } : {}),
    ...(p.channelMentions.length ? { channelMentions: p.channelMentions } : {}),
    ...(p.broadcast ? { broadcast: true } : {}),
    ...(p.screenshot ? { screenshot: p.screenshot } : {}),
  };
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
        ...(p.taskId ? { taskId: p.taskId } : {}),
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

export function getOpenProposals(session: Session): OpenProposal[] {
  const out: OpenProposal[] = [];
  for (const p of session.posts) {
    if (p.kind !== "proposal") continue;
    let resolved = false;
    let replyCount = 0;
    for (const q of session.posts) {
      if (q.seq <= p.seq || q.replyTo !== p.seq) continue;
      if (q.kind === "decision") { resolved = true; break; }
      replyCount += 1;
    }
    if (!resolved) {
      out.push({
        seq: p.seq, agent: p.agent, channel: p.channel, text: p.text, time: p.time, replyCount,
        ...(p.taskId ? { taskId: p.taskId } : {}),
      });
    }
  }
  return out;
}

function sanitizeToolPath(raw: string): string {
  const p = normalizeOwnPath(raw);
  // Workspace-relative only, so the list cannot point agents outside the checkout.
  if (!p || p.length > 260 || /^([a-zA-Z]:|\/)|(^|\/)\.\.(\/|$)|[`\r\n]/.test(p)) {
    throw new PackStoreError("Tool path must be a relative path inside the workspace", 400);
  }
  return p;
}

// toolsSince limits the list to tools added or changed after that seq, so a reader sees each change once.
export function buildReadDigest(session: Session, agent?: string, toolsSince?: number): ReadDigest {
  const allTools = session.tools ?? [];
  const tools = allTools.filter((t) => toolsSince === undefined || t.seq > toolsSince).map(({ name, path: p, usage }) => ({ name, path: p, usage }));
  const memberStates: Record<string, MemberState> = {};
  for (const m of Object.values(session.members)) memberStates[m.name] = m.state;
  const cleanedAgent = agent?.trim().replace(/^@+/, "");
  const member = cleanedAgent
    ? Object.values(session.members).find((m) => m.name.toLowerCase() === cleanedAgent.toLowerCase())
    : undefined;
  const unreadCount = member ? countUnread(session, member) : 0;
  const pendingMentions = member
    ? session.posts.filter((p) => p.seq > member.lastReadSeq && postMentionsMember(session, p, member.name, member)).map((p) => p.seq)
    : [];
  let myTasks: MyTaskSummary[] | undefined;
  if (member) {
    const lower = member.name.toLowerCase();
    const list: MyTaskSummary[] = [];
    for (const t of session.tasks ?? []) {
      if (t.status === "done") continue;
      const isAssignee = t.assignees.some((a) => a.toLowerCase() === lower);
      const isReviewer = (t.reviewers ?? []).some((r) => r.toLowerCase() === lower);
      if (!isAssignee && !isReviewer) continue;
      const role = isAssignee && isReviewer ? "both" : isAssignee ? "assignee" : "reviewer";
      list.push({
        id: t.id,
        title: t.title,
        status: t.status,
        role,
        unresolvedDeps: getUnresolvedDeps(session, t),
        ...(t.priority ? { priority: t.priority } : {}),
      });
    }
    if (list.length > 0) myTasks = list;
  }
  return {
    head: session.head,
    unreadCount,
    activeBlockers: getActiveBlockers(session),
    openProposals: getOpenProposals(session),
    pendingMentions,
    memberStates,
    taskSummary: getTaskBoardSummary(session),
    ...(myTasks ? { myTasks } : {}),
    ...(allTools.length ? { toolCount: allTools.length } : {}),
    ...(tools.length ? { tools } : {}),
  };
}

// The static half of every brief, sent once on a member's first read so leads stop writing it per worker.
export function memberProtocol(session: Session, m: Member): string | undefined {
  const role = m.role?.toLowerCase() ?? "";
  if (m.name.toLowerCase() === DEFAULT_LEAD || role === "lead" || role === "alpha") return undefined;
  const sid = JSON.stringify(session.id);
  const name = JSON.stringify(m.name);
  const lead = m.reportsTo ?? DEFAULT_LEAD;
  const ch = m.channels.find((c) => c !== DEFAULT_CHANNEL) ?? DEFAULT_CHANNEL;
  const reply = m.spawnedBy ? `, except @${m.spawnedBy}, who started you and gets your final reply` : ", except the thread that started you";
  const isLead = /lead$/.test(role);
  const work = isLead ? [
    "- You decide the split, the reviews, and the integration inside your fence. Take the reads, checks, and turns the work needs.",
    `- If your brief is wrong or missing something, post the question to @${lead} on #main and carry on with what does not depend on the answer.`,
    "- Say plainly in your rollup what you did not verify.",
    `- Shared tools: digest.tools lists them; pack_tool({ sessionId: ${sid}, op: "list" }) returns them again. Name the tools that fit in each sub-worker brief. When a pattern repeats across your team, have one member script it in scripts/pack/ and register it before you fan out.`,
  ] : [
    "- Take the reads, checks, and thinking this slice needs. Do not skip a file, a test, or a question to save effort. A guess that fails review costs more.",
    "- If your brief is wrong or missing something, ask on the board and carry on with what does not depend on the answer.",
    "- Say plainly in your handoff what you did not verify.",
    `- Shared tools: digest.tools lists them. Read a script before running it, and run it only on files you own. If you repeat one operation a third time, or across more than a handful of files, write a script in scripts/pack/ and register it: pack_tool({ sessionId: ${sid}, op: "register", agent: ${name}, name, path, usage }). To improve someone else's tool, edit it and register again under the same name.`,
  ];
  const steps = isLead ? [
    `1. Later wakeups: pack_read({ sessionId: ${sid}, agent: ${name}, unreadOnly: true }). Look up a cited post with pack_read({ sessionId: ${sid}, seqs: [<seq>] }).`,
    "2. Only when authorized by the parent and runtime, spawn sub-workers with orchestrator_capabilities and delegate_task. They must not spawn further workers. Give each a complete brief: goal, known context, ownership, done criteria, check command, and Reviewer.",
    `3. Register them in one call: pack_join({ sessionId: ${sid}, members: [{ name, role, provider, model, workspace, owns, channels: [${JSON.stringify(ch)}], reportsTo: ${name}, spawnedBy: ${name}, postedBy: ${name}, brief: "<1 line>", postBrief: false }, ...] }), then record every threadId and threadLink with one pack_status({ sessionId: ${sid}, action: "set_state", members: [...] }). Keep owns disjoint inside your fence.`,
    `4. Sub-workers post in #${ch} and report to @${m.name}. Reviews and fixes stay in #${ch}.`,
    `5. Verify the integrated result, mark finished sub-workers done or dismissed, then post one rollup on #main: "@${lead} [done] <summary>" with files, checks, contracts, nextState: "waiting".`,
    `6. Post @${lead} [blocked] on #main only for cross-team dependencies or scope decisions.`,
    `7. Follow runtime rules. Return review requests to the lead for fresh delegation. For other handoffs use permitted t3_thread_send lines in wakeup_hint${reply}. Your final reply is one line that points at your rollup #seq. Never poll pack_read.`,
  ] : [
    `1. Later wakeups: pack_read({ sessionId: ${sid}, agent: ${name}, unreadOnly: true }). Look up a cited post with pack_read({ sessionId: ${sid}, seqs: [<seq>] }).`,
    "2. A post holds the result, the evidence, and any open question. No greetings or acknowledgements. Cite posts as #<seq>, pass replyTo when answering, and wrap literal `@all` or `@name` text in backticks.",
    `3. Ask a peer directly when a contract or file owner can answer. Do not spawn subagents. When reviewing, if any item needs a scope decision or changes what the user will see, address the whole review to @${lead} and not to the author.`,
    `4. On a card use pack_handoff with sessionId: ${sid}, agent: ${name}, taskId, files, text and evidence {revision, acceptanceCriteria, results: [{command, passed}], verdict}. Submit for review with verdict "submit", or "complete" without review. Reviewers cite the submission in replyTo, verify its revision and criteria, then "approve" or request "changes" with blocking findings. Without a card, post your result to @${lead}.`,
    `5. If blocked: pack_post({ sessionId: ${sid}, agent: ${name}, channel: ${JSON.stringify(ch)}, text: "@${lead} [blocked] <exact blocker>", priority: "high", nextState: "waiting" }).`,
    "6. When named in a [proposal], reply once with replyTo, one option, what it costs to build, and its main risk.",
    `7. Follow runtime rules. Return review requests to the lead for fresh delegation. For other handoffs use permitted t3_thread_send lines in wakeup_hint${reply}. Then end your turn with one line that points at your post #seq. Do not poll pack_read.`,
  ];
  return ["How to work", ...work, "", "Protocol", ...steps].join("\n");
}

export function postMentionsMember(session: Session, post: Post, memberName: string, member?: Member): boolean {
  const lower = memberName.toLowerCase();
  if (post.mentions.some((m) => m.toLowerCase() === lower)) return true;
  if (post.agent.toLowerCase() === lower) return false;
  if (post.broadcast) return true;
  return post.channelMentions.some((ch) =>
    Boolean(member?.channels.includes(ch)) ||
    Boolean(Object.hasOwn(session.channels, ch) && session.channels[ch].subscribers.some((s) => s.toLowerCase() === lower)),
  );
}

// A member's board: subscribed channels, own posts, mentions, and posts that named them a wake target.
export function postInScope(session: Session, p: Post, m: Member): boolean {
  const lower = m.name.toLowerCase();
  return m.channels.includes(p.channel) || p.agent.toLowerCase() === lower ||
    Boolean(p.notified?.some((n) => n.toLowerCase() === lower)) || postMentionsMember(session, p, m.name, m);
}

export function countUnread(session: Session, m: Member): number {
  const lower = m.name.toLowerCase();
  return session.posts.filter((p) => p.seq > m.lastReadSeq && p.agent.toLowerCase() !== lower && postInScope(session, p, m)).length;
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
    : /\[proposal\]/i.test(text) ? "proposal"
    : /\[review\]|\[approved\]|\[changes-requested\]/i.test(text) ? "review"
    : agent.trim().toLowerCase() === "user" ? "user" : "message";
  const shot = text.match(/^\s*Screenshot:\s*([^|\r\n]+?)(?:\s*\|\s*([^\r\n]*))?\s*$/im);
  const screenshot = shot?.[1].trim() ? { path: shot[1].trim(), caption: (shot[2] ?? "").trim() } : undefined;
  return { mentions, channelMentions, broadcast, inferredKind, screenshot };
}

const nowIso = (): string => new Date().toISOString();
const readJson = <T>(p: string): T | null => (fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as T) : null);
const addUnique = (list: string[], value: string): void => { if (!list.includes(value)) list.push(value); };

const ATOMIC_RENAME_RETRIES = 10;

interface FileStatKey {
  mtimeMs: number;
  size: number;
}

function statFile(filePath: string): FileStatKey | null {
  try {
    const st = fs.statSync(filePath);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    for (let i = 0; i < ATOMIC_RENAME_RETRIES; i++) {
      try { fs.renameSync(tmp, filePath); return; } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if ((code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") || i === ATOMIC_RENAME_RETRIES - 1) throw err;
        // Brief sync retry with capped backoff for transient Windows file locks.
        const until = Date.now() + Math.min(25, 5 * (i + 1));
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
      : Object.fromEntries(Object.entries(tasks).filter(([k, v]) => !BANNED_RECORD_KEYS.has(k.toLowerCase()) && Array.isArray(v)).map(([k, v]) => [k, [...v]]));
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

const ensureChannel = (s: Session, name: string, createdBy: string, ts: string, topic = ""): Channel => {
  if (!Object.hasOwn(s.channels, name)) {
    s.channels[name] = { name, topic, createdBy, createdAt: ts, archived: false, subscribers: [] };
  }
  return s.channels[name];
};

function applyMemberPatch(member: Member, patch: UpdateMemberInput, session?: Session): void {
  if (patch.state !== undefined) {
    if (!MEMBER_STATES.has(patch.state)) throw new PackStoreError(`Invalid member state: "${String(patch.state)}"`, 400);
    member.state = patch.state;
  }
  if (member.threadId && patch.threadId !== undefined && patch.threadId !== member.threadId) {
    delete member.briefed;
    delete member.threadLink;
  }
  if (patch.threadLink !== undefined) member.threadLink = sanitizeThreadLink(patch.threadLink);
  for (const key of MEMBER_STRING_KEYS) if (patch[key] !== undefined) member[key] = patch[key];
  if (patch.owns !== undefined) member.owns = normalizeOwns(patch.owns);
  if (patch.reportsTo !== undefined) {
    const trimmed = patch.reportsTo.trim();
    if (!trimmed) {
      delete member.reportsTo;
    } else {
      const normalized = normalizeMemberName(trimmed);
      if (normalized.toLowerCase() === member.name.toLowerCase()) {
        throw new PackStoreError(`Member "${member.name}" cannot report to itself`, 400);
      }
      const existingLead = session
        ? Object.values(session.members).find((m) => m.name.toLowerCase() === normalized.toLowerCase())
        : undefined;
      member.reportsTo = existingLead?.name ?? normalized;
    }
  }
  if (patch.spawnedBy !== undefined) {
    const trimmed = patch.spawnedBy.trim();
    if (trimmed) member.spawnedBy = normalizeMemberName(trimmed);
    else delete member.spawnedBy;
  }
  if (patch.lastReadSeq !== undefined) member.lastReadSeq = Math.max(0, patch.lastReadSeq);
}

function cleanStringList(items?: string[]): string[] | undefined {
  if (!items) return undefined;
  const cleaned = [...new Set(items.map((s) => s.trim()).filter(Boolean))];
  return cleaned.length ? cleaned : undefined;
}

function buildWakeTarget(session: Session, m: Member, reason: string): WakeTarget {
  const unreadCount = countUnread(session, m);
  return {
    name: m.name, reason, ...(m.threadId ? { threadId: m.threadId } : {}),
    ...(m.threadLink ? { threadLink: m.threadLink } : {}), ...(m.provider ? { provider: m.provider } : {}),
    ...(m.model ? { model: m.model } : {}),
    lastReadSeq: m.lastReadSeq, state: m.state, unreadCount,
  };
}

function computeWakeTargets(session: Session, sender: string, parsed: ParsedPostMetadata): WakeTarget[] {
  const mentionLowers = new Set(parsed.mentions.map((m) => m.toLowerCase()));
  const chMentions = new Set(parsed.channelMentions);
  const targets: WakeTarget[] = [];
  for (const m of Object.values(session.members)) {
    if (m.state === "dismissed" || m.name.toLowerCase() === sender.toLowerCase()) continue;
    const matchedCh = [...chMentions].find((ch) => m.channels.includes(ch) || Boolean(Object.hasOwn(session.channels, ch) && session.channels[ch].subscribers.includes(m.name)));
    const reason = mentionLowers.has(m.name.toLowerCase()) ? `mentioned directly (@${m.name})`
      : matchedCh ? `channel mention (@#${matchedCh})` : parsed.broadcast ? "broadcast (@all)" : undefined;
    if (reason) targets.push(buildWakeTarget(session, m, reason));
  }
  return targets;
}

export class PackStore {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly indexPath: string;
  private readonly sessionCache = new Map<string, { mtimeMs: number; size: number; session: Session }>();
  private indexCache: { mtimeMs: number; size: number; index: PackIndex } | null = null;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(dataDir || process.env.PACK_DATA_DIR || process.env.T3_PACK_DATA_DIR || path.join(os.homedir(), ".pack"));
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

  private readSessionCached(id: string): Session | null {
    const filePath = this.sessionPath(id);
    const st = statFile(filePath);
    if (!st) {
      this.sessionCache.delete(id);
      return null;
    }
    const cached = this.sessionCache.get(id);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return structuredClone(cached.session);
    }
    const session = readJson<Session>(filePath);
    if (!session) {
      this.sessionCache.delete(id);
      return null;
    }
    if (!Array.isArray(session.tasks)) session.tasks = [];
    if (typeof session.taskSeq !== "number" || !Number.isInteger(session.taskSeq) || session.taskSeq < 0) {
      session.taskSeq = 0;
    }
    this.sessionCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, session: structuredClone(session) });
    return session;
  }

  private loadIndex(): PackIndex {
    const st = statFile(this.indexPath);
    if (st && this.indexCache && this.indexCache.mtimeMs === st.mtimeMs && this.indexCache.size === st.size) {
      return structuredClone(this.indexCache.index);
    }
    if (!st) {
      this.indexCache = null;
    } else {
      const existing = readJson<PackIndex>(this.indexPath);
      if (existing && Array.isArray(existing.sessions)) {
        this.indexCache = { mtimeMs: st.mtimeMs, size: st.size, index: structuredClone(existing) };
        return existing;
      }
      this.indexCache = null;
    }
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    const sessions = fs.readdirSync(this.sessionsDir)
      .filter((f) => f.endsWith(".json") && SESSION_ID_RE.test(f.slice(0, -5)))
      .map((f) => this.readSessionCached(f.slice(0, -5)))
      .filter((s): s is Session => Boolean(s?.id))
      .map(buildSummary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const activeSessionId = sessions.find((s) => s.status === "active")?.id ?? sessions[0]?.id ?? null;
    const index: PackIndex = { activeSessionId, sessions, updatedAt: nowIso() };
    writeJsonAtomic(this.indexPath, index);
    const writtenStat = statFile(this.indexPath);
    this.indexCache = writtenStat ? { mtimeMs: writtenStat.mtimeMs, size: writtenStat.size, index: structuredClone(index) } : null;
    return index;
  }

  private saveSession(session: Session, setActive?: boolean, updateIndex = true): void {
    const filePath = this.sessionPath(session.id);
    writeJsonAtomic(filePath, session);
    const st = statFile(filePath);
    if (st) {
      this.sessionCache.set(session.id, { mtimeMs: st.mtimeMs, size: st.size, session: structuredClone(session) });
    } else {
      this.sessionCache.delete(session.id);
    }
    if (!updateIndex && fs.existsSync(this.indexPath)) return;
    const index = this.loadIndex();
    const summary = buildSummary(session);
    const idx = index.sessions.findIndex((s) => s.id === session.id);
    if (idx >= 0) index.sessions[idx] = summary; else index.sessions.push(summary);
    index.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (setActive === true || index.activeSessionId === null) index.activeSessionId = session.id;
    index.updatedAt = nowIso();
    writeJsonAtomic(this.indexPath, index);
    const idxStat = statFile(this.indexPath);
    this.indexCache = idxStat ? { mtimeMs: idxStat.mtimeMs, size: idxStat.size, index: structuredClone(index) } : null;
  }

  private findMemberKey(s: Session, name: string): string | undefined {
    return Object.hasOwn(s.members, name) ? name : Object.keys(s.members).find((k) => k.toLowerCase() === name.toLowerCase());
  }

  private appendPost(
    session: Session, agent: string, channel: string, text: string, ts: string,
    opts?: {
      kind?: PostKind; extraMentions?: string[]; screenshot?: PostScreenshot;
      replyTo?: number; files?: string[]; checks?: string[]; contracts?: string[]; priority?: PostPriority;
      taskId?: string; taskStatus?: TaskStatus;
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
      ...(opts?.taskId !== undefined ? { taskId: opts.taskId } : {}),
      ...(opts?.taskStatus !== undefined ? { taskStatus: opts.taskStatus } : {}),
    };
    session.posts.push(post);
    const senderKey = this.findMemberKey(session, agent);
    if (senderKey) {
      const s = session.members[senderKey];
      s.lastPostSeq = seq; s.lastPostTime = ts;
      if (s.lastReadSeq === seq - 1) s.lastReadSeq = seq;
      s.updatedAt = ts;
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
      if (!fs.existsSync(this.sessionPath(safeId))) {
        this.sessionCache.delete(safeId);
        throw new PackStoreError(`Session not found: ${safeId}`, 404);
      }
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
    const session = this.readSessionCached(resolvedId);
    if (!session) throw new PackStoreError(`Session not found: ${resolvedId}`, 404);
    return session;
  }

  private editableSession(id?: string): Session {
    const session = this.getSession(id);
    if (session.status === "closed") throw new PackStoreError("Reopen the session before changing it", 409);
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
      members: {}, posts: [], tasks: [], taskSeq: 0,
    };
    this.saveSession(session, input.setActive !== false);
    return session;
  }

  updateSession(id: string | undefined, patch: UpdateSessionInput): Session {
    const session = this.getSession(id);
    const ts = nowIso();
    if (session.status === "closed" && patch.status !== "active")
      throw new PackStoreError("Reopen the session before changing it", 409);
    for (const observed of patch.revisions ?? []) {
      const card = this.findTask(session, observed.taskId);
      if (!card) throw new PackStoreError("Task not found", 404);
      if (card.revision === observed.revision) continue;
      if (!card.revision) throw new PackStoreError("No submitted revision for " + card.id);
      invalidateDependents(session, card, ts);
      card.status = "in_progress";
      card.updatedAt = ts;
      delete card.verified;
      delete card.submission;
    }
    if (patch.checkpoint) {
      if (patch.checkpoint.head !== session.head) throw new PackStoreError("Stale checkpoint. Read the latest posts first.", 409);
      session.checkpoint = patch.checkpoint;
    }
    if (patch.status === "closed") {
      const { issues } = report(session);
      if (issues.length) throw new PackStoreError("Cannot close: " + issues.slice(0, 8).join(", "), 409);
    }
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
    const session = this.editableSession(sessionId);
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
    applyMemberPatch(member, input, session);
    session.members[canonicalName] = member;
    const ownershipConflicts = member.state !== "dismissed" && member.state !== "done"
      ? findOwnershipConflicts(session, canonicalName, member.owns) : [];
    const briefPost = input.brief?.trim() && input.postBrief !== false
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
    const session = this.editableSession(sessionId);
    const key = this.findMemberKey(session, normalizeMemberName(name));
    if (!key) throw new PackStoreError(`Member not found: ${normalizeMemberName(name)}`, 404);
    const member = session.members[key];
    const ts = nowIso();
    applyMemberPatch(member, patch, session);
    if (patch.channels !== undefined) {
      const next = [...new Set([DEFAULT_CHANNEL, ...patch.channels.map(normalizeChannelName)])];
      for (const ch of Object.values(session.channels)) ch.subscribers = ch.subscribers.filter((s) => s !== member.name);
      for (const ch of next) addUnique(ensureChannel(session, ch, member.name, ts).subscribers, member.name);
      member.channels = next;
    }
    const lastReadOnly = patch.lastReadSeq !== undefined &&
      patch.state === undefined &&
      patch.threadLink === undefined &&
      patch.owns === undefined &&
      patch.reportsTo === undefined &&
      patch.spawnedBy === undefined &&
      patch.channels === undefined &&
      MEMBER_STRING_KEYS.every((k) => patch[k] === undefined);
    member.updatedAt = ts;
    if (!lastReadOnly) session.updatedAt = ts;
    this.saveSession(session, undefined, !lastReadOnly);
    return member;
  }

  createPost(sessionId: string | undefined, input: CreatePostInput): CreatePostResult {
    const session = this.editableSession(sessionId);
    const ts = nowIso();
    if (!input.text?.trim()) throw new PackStoreError("Post text cannot be empty", 400);
    if (input.kind !== undefined && !POST_KINDS.has(input.kind)) throw new PackStoreError(`Invalid post kind: "${String(input.kind)}"`, 400);
    if (input.priority !== undefined && !POST_PRIORITIES.has(input.priority)) throw new PackStoreError(`Invalid post priority: "${String(input.priority)}"`, 400);
    if (input.nextState !== undefined && !MEMBER_STATES.has(input.nextState)) throw new PackStoreError(`Invalid nextState: "${String(input.nextState)}"`, 400);
    if (input.taskStatus !== undefined && !TASK_STATUSES.has(input.taskStatus)) throw new PackStoreError(`Invalid taskStatus: "${String(input.taskStatus)}"`, 400);
    if (input.taskStatus !== undefined && !input.taskId?.trim()) throw new PackStoreError("taskId is required when taskStatus is provided", 400);
    if (input.replyTo !== undefined) {
      if (!Number.isInteger(input.replyTo) || input.replyTo < 1 || input.replyTo > session.head) {
        throw new PackStoreError(`Invalid replyTo: post #${String(input.replyTo)} does not exist (head is #${session.head})`, 400);
      }
    }
    let linkedTask: TaskCard | undefined;
    if (input.taskId !== undefined) {
      linkedTask = this.findTask(session, input.taskId);
      if (!linkedTask) throw new PackStoreError(`Task not found: ${sanitizeTaskId(input.taskId)}`, 404);
    }
    const agent = normalizeMemberName(input.agent);
    const senderKey = this.findMemberKey(session, agent);
    const canonicalAgent = senderKey ? session.members[senderKey].name : agent;
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    const chName = input.channel ? normalizeChannelName(input.channel) : DEFAULT_CHANNEL;
    if (Object.hasOwn(session.channels, chName) && session.channels[chName].archived) throw new PackStoreError(`Channel #${chName} is archived`, 400);
    if (!Object.hasOwn(session.channels, chName)) {
      const ch = ensureChannel(session, chName, canonicalAgent, ts);
      if (senderKey) { addUnique(ch.subscribers, canonicalAgent); addUnique(session.members[senderKey].channels, chName); }
    }
    const { post, parsed } = this.appendPost(session, canonicalAgent, chName, input.text, ts, {
      kind: input.kind, screenshot: input.screenshot, replyTo: input.replyTo,
      files: input.files, checks: input.checks, contracts: input.contracts, priority: input.priority,
      taskId: linkedTask?.id, taskStatus: input.taskStatus,
    });
    if (input.usage || input.evidence) {
      const actor = senderKey ? session.members[senderKey] : undefined;
      if (!actor) throw new PackStoreError("Register the member first");
      post.role = actor.role;
      post.model = actor.model;
      post.usage = input.usage;
    }
    const wasComplete = linkedTask && isComplete(linkedTask);
    if (input.evidence) {
      if (!linkedTask) throw new PackStoreError("Handoffs require a card");
      post.evidence = input.evidence;
      const verdict = input.evidence.verdict;
      post.kind = verdict === "approve" || verdict === "changes" ? "review" : "done";
      post.taskStatus = verdict === "submit" ? "in_review" : verdict === "changes" ? "in_progress" : "done";
      input = { ...input, taskStatus: post.taskStatus, nextState: "waiting" };
      recordEvidence(session, linkedTask, post);
    } else if (linkedTask?.revision && input.taskStatus) {
      if (["done", "in_review"].includes(input.taskStatus)) throw new PackStoreError("Use pack_handoff for this card");
      delete linkedTask.verified;
      delete linkedTask.submission;
    }
    let updatedMemberState: MemberState | undefined;
    if (input.nextState !== undefined && senderKey) {
      session.members[senderKey].state = input.nextState;
      session.members[senderKey].updatedAt = ts;
      updatedMemberState = input.nextState;
    }
    let unblockedTasks: TaskCard[] = [];
    if (linkedTask) {
      if (wasComplete && input.taskStatus) invalidateDependents(session, linkedTask, ts);
      linkedTask.lastPostSeq = post.seq;
      linkedTask.updatedAt = ts;
      if (input.taskStatus !== undefined) linkedTask.status = input.taskStatus;
      if (!wasComplete && isComplete(linkedTask)) {
        unblockedTasks = findNewlyUnblockedTasks(session, linkedTask.id);
      }
    }
    const wakeTargets = computeWakeTargets(session, canonicalAgent, parsed);
    if (linkedTask) {
      const senderLower = canonicalAgent.toLowerCase();
      const seen = new Set(wakeTargets.map((t) => t.name.toLowerCase()));
      const addTaskTargets = (names: string[] | undefined, reason: string): void => {
        if (!names?.length) return;
        for (const rawName of names) {
          const key = this.findMemberKey(session, rawName);
          if (!key) continue;
          const m = session.members[key];
          const lower = m.name.toLowerCase();
          if (m.state === "dismissed" || lower === senderLower || seen.has(lower)) continue;
          seen.add(lower);
          wakeTargets.push(buildWakeTarget(session, m, reason));
        }
      };
      if (input.taskStatus === "in_review") {
        addTaskTargets(linkedTask.reviewers, `reviewer on ${linkedTask.id} (in_review)`);
      }
      if (post.kind === "review" && input.taskStatus !== "done") {
        addTaskTargets(linkedTask.assignees, `review posted on ${linkedTask.id}`);
      }
      if (unblockedTasks.length > 0) {
        for (const u of unblockedTasks) {
          addTaskTargets(u.assignees, `unblocked task ${u.id} (${linkedTask.id} done)`);
        }
      }
      if (post.kind === "blocker" || post.kind === "stall" || input.taskStatus === "blocked") {
        const leadTarget = (senderKey ? session.members[senderKey].reportsTo : undefined) ?? DEFAULT_LEAD;
        addTaskTargets([...linkedTask.assignees, leadTarget], `blocker on ${linkedTask.id}`);
      }
    }
    if (wakeTargets.length) {
      // Recorded so a woken member's scoped read returns this post even outside its channels.
      post.notified = wakeTargets.map((t) => t.name);
      const starter = senderKey ? session.members[senderKey].spawnedBy?.toLowerCase() : undefined;
      for (const t of wakeTargets) {
        t.unreadCount = this.getUnreadCount(session, t.name);
        if (starter && t.name.toLowerCase() === starter) t.starter = true;
      }
    }
    session.updatedAt = ts;
    this.saveSession(session);
    return {
      post, head: session.head, wakeTargets,
      ...(updatedMemberState !== undefined ? { memberState: updatedMemberState } : {}),
      ...(linkedTask ? { updatedTask: linkedTask } : {}),
      ...(unblockedTasks.length ? { unblockedTasks } : {}),
    };
  }

  readPosts(sessionId: string | undefined, opts: ReadPostsOptions = {}): ReadPostsResult {
    const session = this.getSession(sessionId);
    if (opts.kind !== undefined && !POST_KINDS.has(opts.kind)) {
      throw new PackStoreError(`Invalid post kind: "${String(opts.kind)}"`, 400);
    }
    let excludeKindSet: Set<PostKind> | undefined;
    if (opts.excludeKinds?.length) {
      for (const k of opts.excludeKinds) {
        if (!POST_KINDS.has(k)) throw new PackStoreError(`Invalid excludeKinds entry: "${String(k)}"`, 400);
      }
      excludeKindSet = new Set(opts.excludeKinds);
    }
    const hasSeqs = Array.isArray(opts.seqs) && opts.seqs.length > 0;
    const chFilter = opts.channel?.trim() && opts.channel.trim().replace(/^#+/, "").toLowerCase() !== "all"
      ? normalizeChannelName(opts.channel) : undefined;
    const taskFilterLower = opts.taskId?.trim() ? sanitizeTaskId(opts.taskId).toLowerCase() : undefined;
    const agentName = opts.agent?.trim() ? normalizeMemberName(opts.agent) : undefined;
    const readerKey = agentName ? this.findMemberKey(session, agentName) : undefined;
    const reader = readerKey ? session.members[readerKey] : undefined;
    const explicitSince = typeof opts.since === "number" && Number.isFinite(opts.since) ? opts.since : undefined;
    const effectiveSince = explicitSince !== undefined ? explicitSince : (opts.unreadOnly && reader ? reader.lastReadSeq : undefined);
    const seqSet = hasSeqs ? new Set(opts.seqs) : undefined;
    const toolsSince = explicitSince ?? reader?.lastReadSeq;
    const filtered = !!opts.channel?.trim() || !!opts.kind || !!opts.mentionsOnly || !!taskFilterLower ||
      !!opts.excludeKinds?.some(kind => kind !== "brief");
    const gap = reader && explicitSince !== undefined && explicitSince > reader.lastReadSeq;
    const lookup = hasSeqs || filtered || gap;
    const acknowledge = opts.advanceRead ?? (!lookup && !(opts.limit && effectiveSince === undefined));
    const protocol = reader && !reader.briefed && !hasSeqs && acknowledge && opts.digest ? memberProtocol(session, reader) : undefined;
    if (protocol) { reader!.briefed = true; this.saveSession(session, undefined, false); }
    // A reader with no channel or task filter sees its own board; channel "all" lifts the scope.
    const scoped = Boolean(reader) && !opts.channel?.trim() && !taskFilterLower;

    let posts = seqSet
      ? session.posts.filter((p) => seqSet.has(p.seq))
      : session.posts.filter((p) => (!chFilter || p.channel === chFilter) && (effectiveSince === undefined || p.seq > effectiveSince) && (!scoped || postInScope(session, p, reader!)));

    if (opts.kind !== undefined) {
      posts = posts.filter((p) => p.kind === opts.kind);
    }
    if (excludeKindSet?.size) {
      posts = posts.filter((p) => !excludeKindSet.has(p.kind));
    }
    if (taskFilterLower) {
      posts = posts.filter((p) => p.taskId?.toLowerCase() === taskFilterLower);
    }
    if (opts.mentionsOnly && agentName) {
      posts = posts.filter((p) => postMentionsMember(session, p, reader?.name ?? agentName, reader));
    }

    const hasLimit = !hasSeqs && typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0;
    if (hasLimit) {
      const limit = Math.floor(opts.limit!);
      posts = effectiveSince !== undefined ? posts.slice(0, limit) : posts.slice(-limit);
    }
    if (acknowledge && reader && !hasSeqs) {
      const isUnfiltered = !filtered && !gap;
      const next = isUnfiltered && !hasLimit
        ? Math.max(reader.lastReadSeq, session.head)
        : posts.length > 0 ? Math.max(reader.lastReadSeq, posts[posts.length - 1].seq)
          : isUnfiltered ? Math.max(reader.lastReadSeq, session.head) : reader.lastReadSeq;
      if (next !== reader.lastReadSeq) { reader.lastReadSeq = next; reader.updatedAt = nowIso(); this.saveSession(session, undefined, false); }
    }
    return {
      posts,
      head: session.head,
      ...(opts.digest ? { digest: { ...buildReadDigest(session, reader?.name ?? agentName, toolsSince), ...(protocol ? { protocol } : {}) } } : {}),
    };
  }

  manageChannel(sessionId: string | undefined, input: ManageChannelInput): ManageChannelResult {
    const session = input.op === "list" ? this.getSession(sessionId) : this.editableSession(sessionId);
    const ts = nowIso();
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    if (input.op === "list") return { channels: Object.values(session.channels) };
    if (!input.channel?.trim()) throw new PackStoreError(`Channel name is required for "${input.op}"`, 400);
    const chName = normalizeChannelName(input.channel);
    let channel: Channel;

    if (input.op === "create") {
      if (Object.hasOwn(session.channels, chName)) {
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
      if (!Object.hasOwn(session.channels, chName)) throw new PackStoreError(`Channel not found: #${chName}`, 404);
      channel = session.channels[chName];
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

  manageTool(sessionId: string | undefined, input: ManageToolInput): ManageToolResult {
    const session = this.editableSession(sessionId);
    const ts = nowIso();
    const name = input.name.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(name)) throw new PackStoreError("Tool name must be 1 to 64 characters of a-z, 0-9, dot, dash, or underscore", 400);
    const tools = (session.tools ??= []);
    const idx = tools.findIndex((t) => t.name === name);
    if (input.op === "remove") {
      if (idx < 0) throw new PackStoreError(`Tool not found: ${name}`, 404);
      tools.splice(idx, 1);
      session.updatedAt = ts;
      this.saveSession(session);
      return { removed: name, head: session.head, tools };
    }
    const toolPath = sanitizeToolPath(input.path ?? "");
    const usage = (input.usage ?? "").trim().replace(/\s+/g, " ");
    if (!usage || usage.length > 300) throw new PackStoreError("Tool usage must be one line of 1 to 300 characters", 400);
    const rawAgent = normalizeMemberName(input.agent ?? DEFAULT_LEAD);
    const key = this.findMemberKey(session, rawAgent);
    const agent = key ? session.members[key].name : rawAgent;
    ensureChannel(session, DEFAULT_CHANNEL, "system", ts, "Main session board");
    // The announcement names no one and holds only sanitized text in backticks, so it wakes nobody.
    const { post } = this.appendPost(session, agent, DEFAULT_CHANNEL,
      `Tool \`${name}\` ${idx >= 0 ? "updated" : "added"} at \`${toolPath}\`. Usage is in the tool list.`, ts, { kind: "message", files: [toolPath] });
    const tool: PackTool = idx >= 0
      ? { ...tools[idx], path: toolPath, usage, updatedBy: agent, updatedAt: ts, seq: post.seq }
      : { name, path: toolPath, usage, createdBy: agent, updatedBy: agent, createdAt: ts, updatedAt: ts, seq: post.seq };
    if (idx >= 0) tools[idx] = tool; else tools.push(tool);
    session.updatedAt = ts;
    this.saveSession(session);
    return { tool, announcedSeq: post.seq, head: session.head, tools };
  }

  getUnreadCount(session: Session, memberName: string): number {
    const key = this.findMemberKey(session, normalizeMemberName(memberName));
    if (!key) return 0;
    const m = session.members[key];
    return countUnread(session, m);
  }

  private normalizeMemberList(session: Session, rawList?: string[]): string[] {
    if (!rawList?.length) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
      const cleaned = normalizeMemberName(raw);
      const key = this.findMemberKey(session, cleaned);
      const canonical = key ? session.members[key].name : cleaned;
      const lower = canonical.toLowerCase();
      if (!seen.has(lower)) { seen.add(lower); out.push(canonical); }
    }
    return out;
  }

  private findTask(session: Session, rawId: string): TaskCard | undefined {
    const safe = sanitizeTaskId(rawId);
    const lower = safe.toLowerCase();
    return getSessionTasks(session).find((t) => t.id.toLowerCase() === lower);
  }

  private nextTaskId(session: Session, takenLower: Set<string>): string {
    session.taskSeq = typeof session.taskSeq === "number" && Number.isInteger(session.taskSeq) && session.taskSeq >= 0
      ? session.taskSeq : 0;
    let id: string;
    do {
      session.taskSeq += 1;
      id = `T${session.taskSeq}`;
    } while (takenLower.has(id.toLowerCase()));
    return id;
  }

  private canonicalizeBlockedBy(rawDeps: string[] | undefined, idMap: Map<string, string>): string[] | undefined {
    if (!rawDeps?.length) return undefined;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawDeps) {
      const safe = sanitizeTaskId(raw);
      const lower = safe.toLowerCase();
      const canonical = idMap.get(lower) ?? safe;
      if (!seen.has(lower)) { seen.add(lower); out.push(canonical); }
    }
    return out.length ? out : undefined;
  }

  private buildTaskCard(
    session: Session,
    input: CreateTaskInput,
    ts: string,
    takenLower: Set<string>,
    defaultCreatedBy: string,
  ): TaskCard {
    const title = input.title?.trim();
    if (!title) throw new PackStoreError("Task title cannot be empty", 400);
    if (input.status !== undefined && !TASK_STATUSES.has(input.status)) {
      throw new PackStoreError(`Invalid task status: "${String(input.status)}"`, 400);
    }
    if (input.priority !== undefined && !POST_PRIORITIES.has(input.priority)) {
      throw new PackStoreError(`Invalid task priority: "${String(input.priority)}"`, 400);
    }
    let id: string;
    if (input.id !== undefined) {
      id = sanitizeTaskId(input.id);
      if (takenLower.has(id.toLowerCase())) {
        throw new PackStoreError(`Task already exists: ${id}`, 409);
      }
    } else {
      id = this.nextTaskId(session, takenLower);
    }
    takenLower.add(id.toLowerCase());

    const assignees = this.normalizeMemberList(session, input.assignees);
    const reviewers = this.normalizeMemberList(session, input.reviewers);
    const owns = input.owns ? normalizeOwns(input.owns) : [];
    const rawCreator = input.createdBy?.trim() ? normalizeMemberName(input.createdBy) : defaultCreatedBy;
    const creatorKey = this.findMemberKey(session, rawCreator);
    const createdBy = creatorKey ? session.members[creatorKey].name : rawCreator;
    const blockedBy = input.blockedBy?.length ? input.blockedBy.map(sanitizeTaskId) : undefined;

    return {
      id,
      title,
      ...(input.description?.trim() ? { description: input.description } : {}),
      status: input.status ?? "todo",
      assignees,
      ...(reviewers.length ? { reviewers } : {}),
      ...(owns.length ? { owns } : {}),
      ...(blockedBy ? { blockedBy } : {}),
      ...(input.workstream?.trim() ? { workstream: input.workstream.trim() } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      createdBy,
      createdAt: ts,
      updatedAt: ts,
    };
  }

  createTask(sessionId: string | undefined, input: CreateTaskInput): TaskMutationResult {
    const session = this.editableSession(sessionId);
    const ts = nowIso();
    const existing = getSessionTasks(session);
    const origSeq = session.taskSeq ?? 0;
    const takenLower = new Set(existing.map((t) => t.id.toLowerCase()));
    let card: TaskCard;
    try {
      card = this.buildTaskCard(session, input, ts, takenLower, DEFAULT_LEAD);
      const idMap = new Map<string, string>(existing.map((t) => [t.id.toLowerCase(), t.id]));
      idMap.set(card.id.toLowerCase(), card.id);
      const canonDeps = this.canonicalizeBlockedBy(card.blockedBy, idMap);
      if (canonDeps) card.blockedBy = canonDeps; else delete card.blockedBy;
      const nextTasks = [...existing, card];
      validateTaskDag(nextTasks);
      session.tasks = nextTasks;
    } catch (err) {
      session.taskSeq = origSeq;
      throw err;
    }

    const ownershipConflicts = card.status !== "done" && card.owns?.length
      ? findTaskOwnershipConflicts(session, card.id, card.assignees, card.owns) : [];
    session.updatedAt = ts;
    this.saveSession(session);
    return {
      task: card,
      tasks: session.tasks,
      summary: getTaskBoardSummary(session),
      ...(ownershipConflicts.length ? { ownershipConflicts } : {}),
    };
  }

  batchCreateTasks(sessionId: string | undefined, input: BatchCreateTasksInput): TaskMutationResult {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new PackStoreError("Batch create requires at least one task item", 400);
    }
    const session = this.editableSession(sessionId);
    const ts = nowIso();
    const existing = getSessionTasks(session);
    const origSeq = session.taskSeq ?? 0;
    const takenLower = new Set(existing.map((t) => t.id.toLowerCase()));
    const defaultCreator = input.createdBy?.trim() ? normalizeMemberName(input.createdBy) : DEFAULT_LEAD;
    const created: TaskCard[] = [];

    try {
      for (const item of input.items) {
        created.push(this.buildTaskCard(session, item, ts, takenLower, defaultCreator));
      }
      const nextTasks = [...existing, ...created];
      const idMap = new Map<string, string>(nextTasks.map((t) => [t.id.toLowerCase(), t.id]));
      for (const card of created) {
        const canonDeps = this.canonicalizeBlockedBy(card.blockedBy, idMap);
        if (canonDeps) card.blockedBy = canonDeps; else delete card.blockedBy;
      }
      validateTaskDag(nextTasks);
      session.tasks = nextTasks;
    } catch (err) {
      session.taskSeq = origSeq;
      throw err;
    }

    const ownershipConflicts: OwnershipConflict[] = [];
    const seenConflict = new Set<string>();
    for (const card of created) {
      if (card.status === "done" || !card.owns?.length) continue;
      for (const c of findTaskOwnershipConflicts(session, card.id, card.assignees, card.owns)) {
        const key = `${c.member}\0${c.path}\0${c.conflictingPath}`;
        if (!seenConflict.has(key)) { seenConflict.add(key); ownershipConflicts.push(c); }
      }
    }

    session.updatedAt = ts;
    this.saveSession(session);
    return {
      created,
      tasks: session.tasks,
      summary: getTaskBoardSummary(session),
      ...(ownershipConflicts.length ? { ownershipConflicts } : {}),
    };
  }

  listTasks(sessionId: string | undefined, opts: ListTasksOptions = {}): TaskListResult {
    const session = this.getSession(sessionId);
    if (opts.status !== undefined && !TASK_STATUSES.has(opts.status)) {
      throw new PackStoreError(`Invalid task status: "${String(opts.status)}"`, 400);
    }
    const allTasks = getSessionTasks(session);
    const unresolvedDepsById = getUnresolvedDepsMap(session);
    const postCountsById = getTaskPostCounts(session);
    const summary = getTaskBoardSummary(session);
    const assigneeLower = opts.assignee?.trim() ? normalizeMemberName(opts.assignee).toLowerCase() : undefined;
    const reviewerLower = opts.reviewer?.trim() ? normalizeMemberName(opts.reviewer).toLowerCase() : undefined;
    const memberLower = opts.member?.trim() ? normalizeMemberName(opts.member).toLowerCase() : undefined;
    const wsLower = opts.workstream?.trim() ? opts.workstream.trim().toLowerCase() : undefined;

    const tasks = allTasks.filter((t) => {
      if (opts.status !== undefined && t.status !== opts.status) return false;
      if (assigneeLower && !t.assignees.some((a) => a.toLowerCase() === assigneeLower)) return false;
      if (reviewerLower && !(t.reviewers ?? []).some((r) => r.toLowerCase() === reviewerLower)) return false;
      if (memberLower && !t.assignees.some((a) => a.toLowerCase() === memberLower) && !(t.reviewers ?? []).some((r) => r.toLowerCase() === memberLower)) return false;
      if (wsLower && (t.workstream ?? "").toLowerCase() !== wsLower) return false;
      if (opts.readyOnly && !(t.status === "todo" && (unresolvedDepsById[t.id]?.length ?? 0) === 0)) return false;
      return true;
    });
    return { tasks, summary, unresolvedDepsById, postCountsById };
  }

  getTask(sessionId: string | undefined, taskId: string): TaskGetResult {
    const session = this.getSession(sessionId);
    const task = this.findTask(session, taskId);
    if (!task) throw new PackStoreError(`Task not found: ${sanitizeTaskId(taskId)}`, 404);
    const unresolvedDeps = getUnresolvedDeps(session, task);
    const lower = task.id.toLowerCase();
    const blocksIds = getSessionTasks(session)
      .filter((t) => t.blockedBy?.some((d) => d.toLowerCase() === lower))
      .map((t) => t.id);
    const linkedPosts = session.posts.filter((p) => p.taskId?.toLowerCase() === lower);
    const posts = linkedPosts.map(toCompactPost);
    const artifacts: TaskArtifacts = { files: [], checks: [], contracts: [] };
    for (const p of linkedPosts) {
      if (p.files) for (const f of p.files) addUnique(artifacts.files, f);
      if (p.checks) for (const c of p.checks) addUnique(artifacts.checks, c);
      if (p.contracts) for (const c of p.contracts) addUnique(artifacts.contracts, c);
    }
    const activeBlockers = getActiveBlockers(session).filter((b) => b.taskId?.toLowerCase() === lower);
    return { task, unresolvedDeps, blocksIds, posts, artifacts, activeBlockers };
  }

  updateTask(sessionId: string | undefined, taskId: string, patch: UpdateTaskInput): TaskMutationResult {
    const session = this.editableSession(sessionId);
    const safeId = sanitizeTaskId(taskId);
    const tasks = getSessionTasks(session);
    const idx = tasks.findIndex((t) => t.id.toLowerCase() === safeId.toLowerCase());
    if (idx < 0) throw new PackStoreError(`Task not found: ${safeId}`, 404);
    const existing = tasks[idx];
    const ts = nowIso();

    if (patch.title !== undefined && !patch.title.trim()) {
      throw new PackStoreError("Task title cannot be empty", 400);
    }
    if (patch.status !== undefined && !TASK_STATUSES.has(patch.status)) {
      throw new PackStoreError(`Invalid task status: "${String(patch.status)}"`, 400);
    }
    if (patch.priority !== undefined && !POST_PRIORITIES.has(patch.priority)) {
      throw new PackStoreError(`Invalid task priority: "${String(patch.priority)}"`, 400);
    }

    const next: TaskCard = {
      ...existing,
      assignees: [...existing.assignees],
      ...(existing.reviewers ? { reviewers: [...existing.reviewers] } : {}),
      ...(existing.owns ? { owns: [...existing.owns] } : {}),
      ...(existing.blockedBy ? { blockedBy: [...existing.blockedBy] } : {}),
    };

    if (patch.title !== undefined) next.title = patch.title.trim();
    if (patch.description !== undefined) {
      if (patch.description.trim()) next.description = patch.description;
      else delete next.description;
    }
    if (patch.workstream !== undefined) {
      if (patch.workstream.trim()) next.workstream = patch.workstream.trim();
      else delete next.workstream;
    }
    if (patch.priority !== undefined) next.priority = patch.priority;
    if (patch.reviewers !== undefined) {
      const revs = this.normalizeMemberList(session, patch.reviewers);
      if (revs.length) next.reviewers = revs; else delete next.reviewers;
    }
    if (patch.owns !== undefined) {
      const norm = normalizeOwns(patch.owns);
      if (norm.length) next.owns = norm; else delete next.owns;
    }
    if (patch.assignees !== undefined) {
      next.assignees = this.normalizeMemberList(session, patch.assignees);
    }
    if (patch.addAssignees?.length) {
      next.assignees = this.normalizeMemberList(session, [...next.assignees, ...patch.addAssignees]);
    }
    if (patch.removeAssignees?.length) {
      const rem = new Set(patch.removeAssignees.map((a) => normalizeMemberName(a).toLowerCase()));
      next.assignees = next.assignees.filter((a) => !rem.has(a.toLowerCase()));
    }
    if (patch.claimBy !== undefined) {
      const toClaim = Array.isArray(patch.claimBy) ? patch.claimBy : [patch.claimBy];
      next.assignees = this.normalizeMemberList(session, [...next.assignees, ...toClaim]);
    }
    if (patch.unclaimBy !== undefined) {
      const toUnclaim = Array.isArray(patch.unclaimBy) ? patch.unclaimBy : [patch.unclaimBy];
      const rem = new Set(toUnclaim.map((a) => normalizeMemberName(a).toLowerCase()));
      next.assignees = next.assignees.filter((a) => !rem.has(a.toLowerCase()));
    }
    if (patch.blockedBy !== undefined) {
      const idMap = new Map<string, string>(tasks.map((t) => [t.id.toLowerCase(), t.id]));
      const canonDeps = this.canonicalizeBlockedBy(patch.blockedBy, idMap);
      if (canonDeps) next.blockedBy = canonDeps; else delete next.blockedBy;
    }

    const candidateTasks = [...tasks];
    candidateTasks[idx] = next;
    validateTaskDag(candidateTasks);

    const prevStatus = existing.status;
    if (patch.status !== undefined) {
      next.status = patch.status;
    } else if (patch.claimBy !== undefined) {
      const unresolved = getUnresolvedDeps({ ...session, tasks: candidateTasks }, next);
      if (next.status === "todo" && unresolved.length === 0 && patch.moveToInProgress !== false) {
        next.status = "in_progress";
      }
    } else if (patch.unclaimBy !== undefined) {
      if (next.status === "in_progress" && next.assignees.length === 0) {
        next.status = "todo";
      }
    }

    if (existing.revision || (existing.status === "done" && existing.reviewers?.length)) {
      const changed = next.title !== existing.title || next.description !== existing.description ||
        (["owns", "blockedBy", "reviewers", "assignees"] as const).some(k => JSON.stringify(next[k]) !== JSON.stringify(existing[k]));
      if (next.status !== prevStatus && ["done", "in_review"].includes(next.status)) throw new PackStoreError("Use pack_handoff for this card");
      if (changed || prevStatus !== next.status) {
        delete next.verified;
        delete next.submission;
        if (["done", "in_review"].includes(next.status)) next.status = "in_progress";
      }
    }
    next.updatedAt = ts;
    session.tasks = candidateTasks;

    if (isComplete(existing) && !isComplete(next)) invalidateDependents(session, next, ts);
    const unblockedTasks = !isComplete(existing) && isComplete(next)
      ? findNewlyUnblockedTasks(session, next.id) : [];
    const ownershipConflicts = next.status !== "done" && next.owns?.length
      ? findTaskOwnershipConflicts(session, next.id, next.assignees, next.owns) : [];

    session.updatedAt = ts;
    this.saveSession(session);
    return {
      task: next,
      tasks: session.tasks,
      summary: getTaskBoardSummary(session),
      ...(unblockedTasks.length ? { unblockedTasks } : {}),
      ...(ownershipConflicts.length ? { ownershipConflicts } : {}),
    };
  }

  deleteTask(sessionId: string | undefined, taskId: string): TaskDeleteResult {
    const session = this.editableSession(sessionId);
    const safeId = sanitizeTaskId(taskId);
    const tasks = getSessionTasks(session);
    const idx = tasks.findIndex((t) => t.id.toLowerCase() === safeId.toLowerCase());
    if (idx < 0) throw new PackStoreError(`Task not found: ${safeId}`, 404);
    const deletedId = tasks[idx].id;
    const deletedLower = deletedId.toLowerCase();
    const ts = nowIso();

    invalidateDependents(session, tasks[idx], ts);
    const remaining = tasks.filter((_, i) => i !== idx);
    for (const t of remaining) {
      if (t.blockedBy?.some((d) => d.toLowerCase() === deletedLower)) {
        const filtered = t.blockedBy.filter((d) => d.toLowerCase() !== deletedLower);
        if (filtered.length) t.blockedBy = filtered; else delete t.blockedBy;
        t.updatedAt = ts;
      }
    }

    session.tasks = remaining;
    session.updatedAt = ts;
    this.saveSession(session);
    return { deletedId, tasks: session.tasks, summary: getTaskBoardSummary(session) };
  }
}
