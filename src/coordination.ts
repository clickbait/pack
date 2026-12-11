import { z } from "zod";
import type { Session, TaskCard, Post } from "./types.js";
import { findOwnershipConflicts, findTaskOwnershipConflicts, getActiveBlockers, getOpenProposals, getUnresolvedDeps, isComplete, PackStoreError, toCompactPost } from "./store.js";

const line = z.string().trim().min(1).max(2048);
export const revisionsSchema = z.array(z.object({ taskId: line, revision: line }).strict()).max(1000);
export const evidenceSchema = z.object({
  revision: line,
  results: z.array(z.object({ command: line, passed: z.boolean() }).strict()).min(1).max(100),
  acceptanceCriteria: z.array(line).min(1).max(100),
  knownLimitations: z.array(line).max(100).optional(),
  suggestions: z.array(line).max(100).optional(),
  blocking: z.array(line).max(100).optional(),
  verdict: z.enum(["submit", "approve", "changes", "complete"]),
}).strict();
export const checkpointSchema = z.object({
  summary: line, next: line, head: z.number().int().nonnegative(),
  concurrency: z.number().int().positive().optional(), budgetUsd: z.number().finite().nonnegative().optional(),
}).strict();
export const usageSchema = z.object({
  tokens: z.number().int().nonnegative().optional(), costUsd: z.number().finite().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
}).strict();

const has = (names: string[] | undefined, name: string) => names?.some(n => n.toLowerCase() === name.toLowerCase());
const active = (state: string) => state === "working" || state === "waiting";

export function recordEvidence(s: Session, card: TaskCard, post: Post) {
  const e = post.evidence!;
  const review = e.verdict === "approve" || e.verdict === "changes";
  const actor = Object.values(s.members).find(m => m.name === post.agent);
  if (!actor || !active(actor.state) || !has(review ? card.reviewers : card.assignees, post.agent))
    throw new PackStoreError("Handoff requires an active assigned member");
  if (getUnresolvedDeps(s, card).length) throw new PackStoreError("Finish dependencies first");
  if (!review && card.revision === e.revision && (card.status === "done" || card.status === "in_review"))
    throw new PackStoreError("Revision already submitted", 409);
  if (review) {
    const submission = s.posts.find(p => p.seq === card.submission);
    if (card.status !== "in_review" || !submission || post.replyTo !== submission.seq ||
        submission.evidence?.revision !== e.revision || has(card.assignees, post.agent))
      throw new PackStoreError("Review must cite the current submission and revision from an independent reviewer");
    if (JSON.stringify(e.acceptanceCriteria) !== JSON.stringify(submission.evidence.acceptanceCriteria))
      throw new PackStoreError("Review must cover the submitted criteria");
  }
  if (e.verdict === "complete" && card.reviewers?.length) throw new PackStoreError("Review required");
  if (e.verdict === "submit" && !card.reviewers?.length) throw new PackStoreError("Assign a reviewer first");
  if (e.verdict !== "changes" && (e.results.some(r => !r.passed) || e.blocking?.length))
    throw new PackStoreError("Resolve failed checks and blocking findings first");
  if (e.verdict === "changes" && !e.blocking?.length && e.results.every(r => r.passed))
    throw new PackStoreError("Identify a blocking finding or failed check");
  if (!review) card.submission = post.seq;
  card.verified = post.taskStatus === "done" ? post.seq : undefined;
  card.revision = e.revision;
}

function criticalPath(tasks: TaskCard[]) {
  // No duration estimates. Count remaining cards in topological order.
  const edges = new Map<string, string[]>(), pending = new Map<string, number>();
  const depth = new Map<string, number>(), parent = new Map<string, string>();
  for (const t of tasks) edges.set(t.id, []);
  const queue: string[] = [];
  for (const t of tasks) {
    const deps = t.blockedBy?.filter(id => edges.has(id)) ?? [];
    pending.set(t.id, deps.length);
    if (!deps.length) queue.push(t.id);
    for (const id of deps) edges.get(id)!.push(t.id);
  }
  let end = "";
  for (const id of queue) {
    if (!end || (depth.get(id) ?? 0) > (depth.get(end) ?? 0)) end = id;
    for (const next of edges.get(id)!) {
      const d = (depth.get(id) ?? 0) + 1;
      if (d > (depth.get(next) ?? 0)) { depth.set(next, d); parent.set(next, id); }
      pending.set(next, pending.get(next)! - 1);
      if (!pending.get(next)) queue.push(next);
    }
  }
  const path: string[] = [];
  while (end) { path.push(end); end = parent.get(end) ?? ""; }
  return path.reverse();
}

export function report(s: Session, now = Date.now()) {
  const tasks = s.tasks ?? [], open = tasks.filter(t => !isComplete(t));
  const live = Object.values(s.members).filter(m => active(m.state));
  const issues: string[] = [], warnings: string[] = [];
  const waits = new Map<string, string[]>();
  for (const m of live) {
    if (m.state === "working" && m.name.toLowerCase() !== "alpha") issues.push(m.name + " is still working");
    const last = s.posts.find(p => p.seq === m.lastPostSeq);
    if (m.state === "waiting" && last) waits.set(m.name, last.notified ?? []);
    if (m.state === "working" && now - Date.parse(m.updatedAt) > 900000) warnings.push(m.name + " has no board activity for 15 minutes");
    for (const c of findOwnershipConflicts(s, m.name, m.owns))
      if (m.name < c.member) issues.push(m.name + " and " + c.member + " overlap at " + c.path);
  }
  for (const [name, targets] of waits) for (const other of targets)
    if (name < other && waits.get(other)?.includes(name)) warnings.push(name + " and " + other + " may be waiting on each other");
  for (const b of getActiveBlockers(s)) issues.push("Blocker #" + b.seq + " by " + b.agent);
  for (const p of getOpenProposals(s)) issues.push("Open proposal #" + p.seq);
  for (const t of tasks) {
    if (t.status === "done") {
      if (!isComplete(t)) issues.push(t.id + " has no verified revision");
      if (getUnresolvedDeps(s,t).length) issues.push(t.id + " has unfinished dependencies");
      continue;
    }
    issues.push(t.id + " is " + t.status);
    const names = t.status === "in_review" ? t.reviewers : t.assignees;
    if (!live.some(m => has(names, m.name))) warnings.push(t.id + " needs an active " + (t.status === "in_review" ? "reviewer" : "author"));
    if (t.status === "in_review" && !t.submission) warnings.push(t.id + " lacks review evidence");
    if (s.posts.filter(p => p.taskId === t.id && p.evidence?.verdict === "changes").length >= 2)
      warnings.push(t.id + " needs a reassessment after repeated changes");
    for (const c of findTaskOwnershipConflicts(s,t.id,t.assignees,t.owns)) warnings.push(t.id + " overlaps " + c.member + " at " + c.path);
  }
  const outstanding = live.flatMap(m => s.posts.filter(p => p.seq > m.lastReadSeq && p.notified?.includes(m.name))
    .map(p => ({ agent: m.name, threadId: m.threadId, state: m.state, seq: p.seq, taskId: p.taskId })));
  const history = s.posts.filter(p => p.usage || p.evidence).map(p => ({
    seq: p.seq, agent: p.agent, role: p.role, model: p.model, verdict: p.evidence?.verdict, ...p.usage,
  }));
  // Compare provider costs in millionths of a dollar.
  const micros = history.reduce((sum,p) => sum + Math.round((p.costUsd ?? 0) * 1e6), 0);
  const spent = micros / 1e6;
  const cp = s.checkpoint;
  const budgetReached = cp?.budgetUsd !== undefined && micros >= Math.round(cp.budgetUsd * 1e6);
  if (budgetReached) warnings.push("Reported spending reached the budget");
  const running = live.filter(m => m.state === "working" && m.name.toLowerCase() !== "alpha").length;
  return { sessionId: s.id, head: s.head, checkpoint: cp, issues, warnings, outstanding, history, spent, budgetReached, running,
    readyToClose: !issues.length, criticalPath: criticalPath(open),
    dependencies: open.map(t => ({ id: t.id, waitingFor: getUnresolvedDeps(s,t) })),
    reviews: open.filter(t => t.status === "in_review").map(t => ({ id: t.id, reviewers: t.reviewers, revision: t.revision, submission: t.submission })) };
}

export function context(s: Session, agent: string, taskId?: string) {
  const m = Object.values(s.members).find(x => x.name.toLowerCase() === agent.toLowerCase());
  if (!m) throw new PackStoreError("Member not found", 404);
  const tasks = (s.tasks ?? []).filter(t => (!taskId || t.id.toLowerCase() === taskId.toLowerCase()) && (has(t.assignees,m.name) || has(t.reviewers,m.name)));
  if (taskId && !tasks.length) throw new PackStoreError("Assignment not found", 404);
  const ids = new Set(tasks.flatMap(t => [t.id, ...t.blockedBy ?? []]));
  const posts = s.posts.filter(p => (p.taskId && ids.has(p.taskId)) ||
    (!p.taskId && m.channels.includes(p.channel) && (p.kind === "decision" || p.contracts?.length)) ||
    p.notified?.includes(m.name));
  return { sessionId:s.id, head:s.head, goal:s.plan ?? s.title, member:m, tasks, checkpoint:s.checkpoint,
    posts:posts.slice(-30).map(toCompactPost), omitted:Math.max(0,posts.length-30), tools:s.tools ?? [] };
}
