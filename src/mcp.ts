import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { PackHubClient, PackHubError, ensureHubRunning, type EnsureHubOptions } from "./client.js";
import { HUB_VERSION } from "./hub.js";
import {
  getActiveBlockers, getOwnershipMap, getRecentDecisions, getTaskBoardSummary, getUnresolvedDeps,
  postMentionsMember, toCompactPost,
} from "./store.js";
import type {
  Member, MemberState, MyTaskSummary, OwnershipConflict, Post, ReadDigest, Session, UpdateMemberInput,
  UpdateTaskInput, WakeTarget,
} from "./types.js";

const sessionIdField = z.string().optional().describe("Session ID. Defaults to the active session.");
const memberStateSchema = z.enum(["working", "waiting", "done", "dismissed"]);
const postKindSchema = z.enum(["brief", "message", "done", "blocker", "stall", "user", "decision", "review"]);
const postPrioritySchema = z.enum(["normal", "high", "urgent"]);
const channelOpSchema = z.enum(["create", "list", "subscribe", "unsubscribe", "archive"]);
const taskStatusSchema = z.enum(["todo", "in_progress", "in_review", "blocked", "done"]);
const taskOpSchema = z.enum(["create", "batch_create", "claim", "unclaim", "update", "list", "get", "delete"]);
const batchTaskItemSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: taskStatusSchema.optional(),
  assignees: z.array(z.string().min(1)).optional(),
  reviewers: z.array(z.string().min(1)).optional(),
  owns: z.array(z.string().min(1)).optional(),
  blockedBy: z.array(z.string().min(1)).optional(),
  workstream: z.string().optional(),
  priority: postPrioritySchema.optional(),
  createdBy: z.string().min(1).optional(),
}).strict();
const tasksSchema = z.union([z.record(z.string(), z.array(z.string())), z.array(z.string())]);
const planThreadSchema = z.object({
  id: z.string().optional(), name: z.string().optional(), title: z.string().optional(),
  goal: z.string(), members: z.array(z.string()).optional(), tasks: z.array(z.string()).optional(), status: z.string().optional(),
}).strict();

class ToolInputError extends Error {}

const jsonResult = (payload: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
});

async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonResult(await fn());
  } catch (err) {
    // Keep unexpected errors opaque so stack traces and host paths never leak to callers.
    const body =
      err instanceof PackHubError
        ? { error: err.message, statusCode: err.statusCode }
        : err instanceof ToolInputError
          ? { error: err.message, statusCode: 400 }
          : { error: "Internal server error" };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
  }
}

function buildReadDigest(session: Session, agent?: string): ReadDigest {
  const memberStates: Record<string, MemberState> = {};
  for (const m of Object.values(session.members)) memberStates[m.name] = m.state;
  const cleanedAgent = agent?.trim().replace(/^@+/, "");
  const member = cleanedAgent
    ? Object.values(session.members).find((m) => m.name.toLowerCase() === cleanedAgent.toLowerCase())
    : undefined;
  const unreadCount = member
    ? session.posts.filter((p) => p.seq > member.lastReadSeq && p.agent.toLowerCase() !== member.name.toLowerCase()).length
    : 0;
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
    pendingMentions,
    memberStates,
    taskSummary: getTaskBoardSummary(session),
    ...(myTasks ? { myTasks } : {}),
  };
}

interface StatusPayloadOptions {
  compact?: boolean;
  activeOnly?: boolean;
  decisionsLimit?: number;
}

function buildStatusPayload(session: Session, boardUrl: string, opts: StatusPayloadOptions = {}) {
  const states: Record<string, MemberState> = {};
  const unreadCounts: Record<string, number> = {};
  const roster = [];
  for (const member of Object.values(session.members)) {
    const lower = member.name.toLowerCase();
    const unreadCount = session.posts.filter(
      (p) => p.seq > member.lastReadSeq && p.agent.toLowerCase() !== lower,
    ).length;
    states[member.name] = member.state;
    unreadCounts[member.name] = unreadCount;
    if (opts.activeOnly && member.state !== "working" && member.state !== "waiting") continue;
    if (opts.compact) {
      const { brief: _brief, ...rest } = member;
      roster.push({ ...rest, unreadCount });
    } else {
      roster.push({ ...member, unreadCount });
    }
  }

  const decisionsTotal = session.posts.reduce((n, p) => n + (p.kind === "decision" ? 1 : 0), 0);
  const decisions = getRecentDecisions(session, opts.decisionsLimit ?? 20);

  return {
    sessionId: session.id, title: session.title, status: session.status, head: session.head,
    boardUrl, roster, states, unreadCounts, channels: Object.values(session.channels),
    activeBlockers: getActiveBlockers(session),
    decisions,
    decisionsTotal,
    ownershipMap: getOwnershipMap(session),
    taskSummary: getTaskBoardSummary(session),
    ...(opts.compact ? {} : { tasks: session.tasks ?? [] }),
  };
}

function buildStatusDelta(session: Session, boardUrl: string, updatedMember: Member, ownershipConflicts?: OwnershipConflict[]) {
  const states: Record<string, MemberState> = {};
  for (const member of Object.values(session.members)) {
    states[member.name] = member.state;
  }
  return {
    sessionId: session.id,
    head: session.head,
    boardUrl,
    updatedMember,
    ...(ownershipConflicts?.length ? { ownershipConflicts } : {}),
    states,
    taskSummary: getTaskBoardSummary(session),
    activeBlockersCount: getActiveBlockers(session).length,
  };
}

function stripTasksList<T extends { tasks?: unknown }>(res: T): Omit<T, "tasks"> {
  const { tasks: _tasks, ...rest } = res;
  return rest;
}

function buildPostPreview(post: Post, maxLen = 100): string {
  const singleLine = post.text.replace(/\s+/g, " ").trim();
  const truncated = singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 3)}...` : singleLine;
  return `#${post.seq} [${post.kind}] ${truncated}`;
}

function buildWakeupHint(post: Post, wakeTargets: WakeTarget[], sessionId?: string): string {
  if (wakeTargets.length === 0) return "No wakeups needed. No other pack members were mentioned.";

  const withThread = wakeTargets.filter((t): t is WakeTarget & { threadId: string } => Boolean(t.threadId?.trim()));
  const withoutThread = wakeTargets.filter((t) => !t.threadId?.trim());
  const preview = buildPostPreview(post);
  const lines: string[] = [];

  if (withThread.length > 0) {
    lines.push(`Wake ${withThread.length} mentioned member(s) with t3_thread_send:`);
    for (const t of withThread) {
      const since = t.lastReadSeq ?? 0;
      const readArgs = sessionId
        ? `sessionId: ${JSON.stringify(sessionId)}, since: ${since}, agent: ${JSON.stringify(t.name)}, compact: true`
        : `since: ${since}, agent: ${JSON.stringify(t.name)}, compact: true`;
      const unreadNote = typeof t.unreadCount === "number" && t.unreadCount > 0 ? ` (${t.unreadCount} unread)` : "";
      const taskNote = post.taskId ? ` [task ${post.taskId}${post.taskStatus ? ` -> ${post.taskStatus}` : ""}]` : "";
      const msg = `Board update ${preview}${taskNote} from ${post.agent} on #${post.channel} (${t.reason})${unreadNote}. Run pack_read({ ${readArgs} }) to catch up.`;
      if (t.state === "working") {
        const steerNote = post.priority === "urgent"
          ? 'currently active (urgent - use mode: "steer")'
          : 'currently active - wait for their next read or use mode: "steer" only if urgent';
        lines.push(`- @${t.name} (${t.reason}, state=working, ${steerNote}): t3_thread_send({ threadId: ${JSON.stringify(t.threadId)}, message: ${JSON.stringify(msg)}, mode: "steer" })`);
      } else {
        const stateNote = t.state ? `, state=${t.state}` : "";
        lines.push(`- @${t.name} (${t.reason}${stateNote}): t3_thread_send({ threadId: ${JSON.stringify(t.threadId)}, message: ${JSON.stringify(msg)}, mode: "auto" })`);
      }
    }
  }
  if (withoutThread.length > 0) {
    const names = withoutThread.map((t) => `@${t.name}`).join(", ");
    lines.push(`Missing threadId for ${names}. Ask alpha to register each threadId via pack_status({ action: "set_state", name, threadId }) or wake them manually.`);
  }
  return lines.join("\n");
}

export function createPackMcpServer(client?: PackHubClient): McpServer {
  const hubClient = client ?? new PackHubClient();
  const server = new McpServer({ name: "t3-pack", version: HUB_VERSION });

  server.registerTool(
    "pack_session",
    {
      title: "Manage pack session",
      description:
        "Create, list, inspect, retitle, update the plan of, or close a T3 Pack session. Returns boardUrl. When creating a session, alpha should open boardUrl with preview_open.",
      inputSchema: z.object({
        action: z.enum(["create", "list", "get", "title", "plan", "close"]).describe("Session action."),
        sessionId: sessionIdField,
        title: z.string().optional().describe("Short session title."),
        goalTitle: z.string().optional().describe("Goal heading shown on the Pack Board."),
        goalLine: z.string().optional().describe("One-line goal summary."),
        tasks: tasksSchema.optional().describe("Task list or per-member task map."),
        threads: z.array(planThreadSchema).optional().describe("Workstream tracks with goals and members."),
      }).strict(),
    },
    (args) =>
      runTool(async () => {
        if (args.action === "create") {
          const { title, goalTitle, goalLine, tasks, threads } = args;
          const res = await hubClient.createSession({ title, goalTitle, goalLine, tasks, threads });
          return {
            ...res,
            note: `Session "${res.session.title}" (${res.session.id}) is active. Alpha should open the Pack Board with preview_open({ url: "${res.boardUrl}" }) and print ${res.boardUrl} on its own line in the reply to the user so they can reopen it if they close the Preview Panel.`,
          };
        }
        if (args.action === "list") {
          const res = await hubClient.listSessions();
          return { ...res, boardUrl: await hubClient.getBoardUrl(res.activeSessionId ?? undefined) };
        }
        if (args.action === "get") return hubClient.getSession(args.sessionId);
        if (args.action === "title") {
          const title = args.title?.trim();
          if (!title) throw new ToolInputError('A non-empty "title" is required for action "title".');
          const { session } = await hubClient.updateSession(args.sessionId, { title });
          return { session, boardUrl: await hubClient.getBoardUrl(session.id) };
        }
        const patch = args.action === "close"
          ? { status: "closed" as const }
          : { goalTitle: args.goalTitle, goalLine: args.goalLine, tasks: args.tasks, threads: args.threads };
        const { session } = await hubClient.updateSession(args.sessionId, patch);
        return { session, boardUrl: await hubClient.getBoardUrl(session.id) };
      }),
  );

  server.registerTool(
    "pack_join",
    {
      title: "Join pack roster",
      description:
        "Register or update a pack member, subscribe them to #main and any extra channels, and post their brief if given. Pass threadLink (t3-thread://v2/...) so clicking the wolf in the Pack Board opens that agent's chat directly in T3 Code.",
      inputSchema: z.object({
        sessionId: sessionIdField,
        name: z.string().min(1).describe("Roster name (for example alpha, builder, verifier)."),
        role: z.string().optional().describe("Role label (for example alpha, author, verifier)."),
        provider: z.string().optional().describe("Model provider (for example claude, gemini, codex)."),
        model: z.string().optional().describe("Model ID shown in the Pack Board."),
        threadId: z.string().optional().describe("T3 Code thread ID used for t3_thread_send wakeups."),
        threadLink: z.string().optional().describe("T3 Code chat link (t3-thread://v2/...) so clicking the wolf opens that agent's chat."),
        workspace: z.string().optional().describe("Workspace or git worktree path."),
        brief: z.string().optional().describe("Initial assignment posted to the board."),
        owns: z.array(z.string().min(1)).optional().describe("File or directory paths owned by this member. Checked for active overlaps."),
        channels: z.array(z.string()).optional().describe("Extra channels to subscribe to alongside main."),
        postedBy: z.string().optional().describe("Sender name for the brief. Defaults to alpha."),
      }).strict(),
    },
    ({ sessionId, postedBy, ...rest }) =>
      runTool(() => hubClient.joinMember(sessionId, { ...rest, postedBy: postedBy ?? (rest.brief ? "alpha" : undefined) })),
  );

  server.registerTool(
    "pack_status",
    {
      title: "Inspect or update pack status",
      description:
        "Read the pack roster, member states, unread counts, active blockers, recent decisions, ownership map, channels, head, and boardUrl, or update or dismiss a member. Pass compact, activeOnly, or decisionsLimit on get to keep responses small; set_state and dismiss return a lean delta.",
      inputSchema: z.object({
        action: z.enum(["get", "set_state", "dismiss"]).optional().describe('Action to run. Defaults to "get".'),
        sessionId: sessionIdField,
        name: z.string().optional().describe('Member name. Required for "set_state" and "dismiss".'),
        state: memberStateSchema.optional().describe("Member state: working, waiting, done, or dismissed."),
        provider: z.string().optional().describe("Updated provider name."),
        model: z.string().optional().describe("Updated model ID."),
        threadId: z.string().optional().describe("Updated T3 Code thread ID."),
        threadLink: z.string().optional().describe("Updated T3 Code chat link (t3-thread://v2/...)."),
        owns: z.array(z.string().min(1)).optional().describe("Updated file or directory ownership claims."),
        compact: z.boolean().optional().describe('When true on "get", omit member briefs and the full tasks array (keeps taskSummary).'),
        activeOnly: z.boolean().optional().describe('When true on "get", filter roster to active members (working or waiting).'),
        decisionsLimit: z.number().int().min(0).optional().describe('Max recent decisions to return on "get". Defaults to 20; pass 0 for all.'),
      }).strict(),
    },
    (args) =>
      runTool(async () => {
        const action = args.action ?? "get";
        if (action === "get") {
          const res = await hubClient.getSession(args.sessionId);
          return buildStatusPayload(res.session, res.boardUrl, {
            compact: args.compact,
            activeOnly: args.activeOnly,
            decisionsLimit: args.decisionsLimit,
          });
        }
        const name = args.name?.trim();
        if (!name) throw new ToolInputError(`"name" is required for pack_status action "${action}".`);

        const patch: UpdateMemberInput = {
          ...(action === "dismiss" ? { state: "dismissed" } : args.state !== undefined ? { state: args.state } : {}),
          ...(args.provider !== undefined ? { provider: args.provider } : {}),
          ...(args.model !== undefined ? { model: args.model } : {}),
          ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
          ...(args.threadLink !== undefined ? { threadLink: args.threadLink } : {}),
          ...(args.owns !== undefined ? { owns: args.owns } : {}),
        };
        if (Object.keys(patch).length === 0) {
          throw new ToolInputError('Provide at least one field: "state", "provider", "model", "threadId", "threadLink", or "owns".');
        }

        const { member, ownershipConflicts } = await hubClient.updateMember(args.sessionId, name, patch);
        const sessionRes = await hubClient.getSession(args.sessionId);
        return buildStatusDelta(sessionRes.session, sessionRes.boardUrl, member, ownershipConflicts);
      }),
  );

  server.registerTool(
    "pack_post",
    {
      title: "Post a message to the board",
      description:
        "Post a message to the shared board. Parses @name, @all, and @#channel mentions plus [done]/[blocked]/[stall]/[decision]/[review] tags, supports structured metadata and atomic nextState updates, and returns wakeTargets and delta t3_thread_send wakeup hints.",
      inputSchema: z.object({
        sessionId: sessionIdField,
        agent: z.string().min(1).describe("Sender roster name (for example alpha, builder, verifier)."),
        text: z.string().min(1).describe("Message text. Supports @name, @all, @#channel, [done]/[blocked]/[stall]/[decision]/[review], and Screenshot lines."),
        channel: z.string().optional().describe('Target channel. Defaults to "main".'),
        kind: postKindSchema.optional().describe("Explicit post kind. Auto-detected from text when omitted."),
        screenshot: z.object({ path: z.string().min(1), caption: z.string().optional() }).strict().optional().describe("Optional screenshot attachment."),
        replyTo: z.number().int().positive().optional().describe("Sequence number of an earlier post being replied to or resolved."),
        files: z.array(z.string().min(1)).optional().describe("Files created or modified in this update."),
        checks: z.array(z.string().min(1)).optional().describe("Verification checks run and their outcomes."),
        contracts: z.array(z.string().min(1)).optional().describe("Exported interfaces, APIs, or decisions for peer agents."),
        priority: postPrioritySchema.optional().describe("Message priority: normal, high, or urgent."),
        nextState: memberStateSchema.optional().describe("Atomically update the sender state alongside this post."),
        taskId: z.string().min(1).optional().describe("Kanban task ID linked to this post."),
        taskStatus: taskStatusSchema.optional().describe("Atomically update the linked Kanban task status alongside this post."),
      }).strict(),
    },
    ({ sessionId, screenshot, ...rest }) =>
      runTool(async () => {
        const res = await hubClient.createPost(sessionId, {
          ...rest,
          screenshot: screenshot ? { path: screenshot.path, caption: screenshot.caption ?? "" } : undefined,
        });
        return { ...res, wakeup_hint: buildWakeupHint(res.post, res.wakeTargets, sessionId) };
      }),
  );

  server.registerTool(
    "pack_read",
    {
      title: "Read board messages",
      description:
        "Read board messages oldest first. Filter by since, seqs, channel, limit, unreadOnly, mentionsOnly, kind, or taskId. Pass compact for concise posts and digest, and pass agent to advance lastReadSeq.",
      inputSchema: z.object({
        sessionId: sessionIdField,
        since: z.number().int().min(0).optional().describe("Return messages with seq greater than this value."),
        seqs: z.array(z.number().int().positive()).optional().describe("Return only messages with these sequence numbers."),
        channel: z.string().optional().describe('Filter to one channel name, or "all" for every channel.'),
        limit: z.number().int().positive().optional().describe("Maximum number of messages to return."),
        agent: z.string().optional().describe("Reader roster name. Advances that member's lastReadSeq."),
        unreadOnly: z.boolean().optional().describe("When agent is set and since is omitted, return only posts with seq greater than member.lastReadSeq."),
        mentionsOnly: z.boolean().optional().describe("Return only posts mentioning agent, @all, or a subscribed @#channel."),
        kind: postKindSchema.optional().describe("Filter posts by kind."),
        taskId: z.string().min(1).optional().describe("Filter posts linked to a Kanban task ID."),
        compact: z.boolean().optional().describe("Return compact post objects and a concise session digest."),
      }).strict(),
    },
    ({ sessionId, compact, ...opts }) =>
      runTool(async () => {
        const res = await hubClient.readPosts(sessionId, opts);
        const posts = compact ? res.posts.map(toCompactPost) : res.posts;
        if (compact || opts.agent?.trim()) {
          const sessionRes = await hubClient.getSession(sessionId);
          const digest = buildReadDigest(sessionRes.session, opts.agent);
          return { posts, head: res.head, count: posts.length, digest };
        }
        return { posts, head: res.head, count: posts.length };
      }),
  );

  server.registerTool(
    "pack_channel",
    {
      title: "Manage pack channels",
      description: "Create, list, subscribe, unsubscribe, or archive channels in a T3 Pack session.",
      inputSchema: z.object({
        op: channelOpSchema.describe("Channel operation."),
        sessionId: sessionIdField,
        channel: z.string().optional().describe("Channel name. Required for create, subscribe, unsubscribe, and archive."),
        topic: z.string().optional().describe("Short channel topic for create."),
        member: z.string().optional().describe("Member name for subscribe or unsubscribe."),
        creator: z.string().optional().describe("Creator name for create. Defaults to alpha."),
      }).strict(),
    },
    ({ sessionId, creator, ...rest }) =>
      runTool(() => hubClient.manageChannel(sessionId, { ...rest, creator: creator ?? (rest.op === "create" ? "alpha" : undefined) })),
  );

  server.registerTool(
    "pack_task",
    {
      title: "Manage Kanban tasks",
      description:
        "Create, batch create, claim, unclaim, update, list, inspect, or delete Kanban task cards with multi-assignee support, ownership conflict checks, and dependency tracking. Mutations return lean results without the full tasks array; pass compact on list to omit descriptions.",
      inputSchema: z.object({
        op: taskOpSchema.describe("Task operation: create, batch_create, claim, unclaim, update, list, get, or delete."),
        sessionId: sessionIdField,
        taskId: z.string().min(1).optional().describe("Target task ID for get, update, claim, unclaim, or delete."),
        id: z.string().min(1).optional().describe("Optional custom task ID for create."),
        title: z.string().min(1).optional().describe("Task title. Required for create."),
        description: z.string().optional().describe("Task description or acceptance notes."),
        status: taskStatusSchema.optional().describe("Task status: todo, in_progress, in_review, blocked, or done."),
        member: z.string().min(1).optional().describe("Single member name for claim, unclaim, or list filtering."),
        members: z.array(z.string().min(1)).optional().describe("Multiple member names for claim or unclaim."),
        assignees: z.array(z.string().min(1)).optional().describe("Assigned member names for create, update, claim, or unclaim."),
        addAssignees: z.array(z.string().min(1)).optional().describe("Member names to add to assignees on update."),
        removeAssignees: z.array(z.string().min(1)).optional().describe("Member names to remove from assignees on update."),
        reviewers: z.array(z.string().min(1)).optional().describe("Reviewer member names."),
        owns: z.array(z.string().min(1)).optional().describe("File or directory paths owned by this task."),
        blockedBy: z.array(z.string().min(1)).optional().describe("Upstream task IDs that must finish before this task."),
        workstream: z.string().optional().describe("Workstream label for grouping or filtering."),
        priority: postPrioritySchema.optional().describe("Task priority: normal, high, or urgent."),
        createdBy: z.string().min(1).optional().describe("Creator name for create or batch_create. Defaults to alpha."),
        moveToInProgress: z.boolean().optional().describe("When claiming a ready todo task, move it to in_progress. Defaults to true."),
        assignee: z.string().min(1).optional().describe("Filter tasks by assigned member on list."),
        reviewer: z.string().min(1).optional().describe("Filter tasks by reviewer on list."),
        readyOnly: z.boolean().optional().describe("When true on list, return only todo tasks with zero unresolved dependencies."),
        compact: z.boolean().optional().describe('When true on "list", omit task descriptions from returned cards.'),
        items: z.array(batchTaskItemSchema).optional().describe("Task definitions for batch_create."),
      }).strict(),
    },
    (args) =>
      runTool(async () => {
        if (args.op === "list") {
          const res = await hubClient.listTasks(args.sessionId, {
            status: args.status,
            assignee: args.assignee,
            reviewer: args.reviewer,
            member: !args.assignee && !args.reviewer ? args.member : undefined,
            workstream: args.workstream,
            readyOnly: args.readyOnly,
          });
          if (!args.compact) return res;
          return {
            ...res,
            tasks: res.tasks.map(({ description: _description, ...card }) => card),
          };
        }
        if (args.op === "create") {
          const title = args.title?.trim();
          if (!title) throw new ToolInputError('A non-empty "title" is required for pack_task op "create".');
          return stripTasksList(await hubClient.createTask(args.sessionId, {
            ...(args.id ?? args.taskId ? { id: args.id ?? args.taskId } : {}),
            title,
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.status !== undefined ? { status: args.status } : {}),
            ...(args.assignees !== undefined ? { assignees: args.assignees } : {}),
            ...(args.reviewers !== undefined ? { reviewers: args.reviewers } : {}),
            ...(args.owns !== undefined ? { owns: args.owns } : {}),
            ...(args.blockedBy !== undefined ? { blockedBy: args.blockedBy } : {}),
            ...(args.workstream !== undefined ? { workstream: args.workstream } : {}),
            ...(args.priority !== undefined ? { priority: args.priority } : {}),
            createdBy: args.createdBy ?? "alpha",
          }));
        }
        if (args.op === "batch_create") {
          if (!args.items?.length) {
            throw new ToolInputError('A non-empty "items" array is required for pack_task op "batch_create".');
          }
          return stripTasksList(await hubClient.batchCreateTasks(args.sessionId, {
            items: args.items,
            createdBy: args.createdBy ?? "alpha",
          }));
        }

        const targetId = (args.taskId ?? args.id)?.trim();
        if (!targetId) throw new ToolInputError(`"taskId" is required for pack_task op "${args.op}".`);

        if (args.op === "get") return hubClient.getTask(args.sessionId, targetId);
        if (args.op === "delete") return stripTasksList(await hubClient.deleteTask(args.sessionId, targetId));

        if (args.op === "claim" || args.op === "unclaim") {
          const combined = [
            ...(args.member ? [args.member] : []),
            ...(args.members ?? []),
            ...(args.assignees ?? []),
          ];
          if (combined.length === 0) {
            throw new ToolInputError(`Provide "member", "members", or "assignees" for pack_task op "${args.op}".`);
          }
          const value = combined.length === 1 ? combined[0] : combined;
          const patch: UpdateTaskInput = args.op === "claim"
            ? { claimBy: value, ...(args.moveToInProgress !== undefined ? { moveToInProgress: args.moveToInProgress } : {}) }
            : { unclaimBy: value };
          return stripTasksList(await hubClient.updateTask(args.sessionId, targetId, patch));
        }

        const patch: UpdateTaskInput = {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.assignees !== undefined ? { assignees: args.assignees } : {}),
          ...(args.addAssignees !== undefined ? { addAssignees: args.addAssignees } : {}),
          ...(args.removeAssignees !== undefined ? { removeAssignees: args.removeAssignees } : {}),
          ...(args.reviewers !== undefined ? { reviewers: args.reviewers } : {}),
          ...(args.owns !== undefined ? { owns: args.owns } : {}),
          ...(args.blockedBy !== undefined ? { blockedBy: args.blockedBy } : {}),
          ...(args.workstream !== undefined ? { workstream: args.workstream } : {}),
          ...(args.priority !== undefined ? { priority: args.priority } : {}),
        };
        if (Object.keys(patch).length === 0) {
          throw new ToolInputError('Provide at least one updatable field for pack_task op "update".');
        }
        return stripTasksList(await hubClient.updateTask(args.sessionId, targetId, patch));
      }),
  );

  return server;
}

export async function runMcpServer(opts?: EnsureHubOptions): Promise<McpServer> {
  try {
    const hubInfo = await ensureHubRunning(opts);
    const client = new PackHubClient({ baseUrl: hubInfo.url, dataDir: opts?.dataDir, port: opts?.port, autoStart: true });
    const server = createPackMcpServer(client);
    await server.connect(new StdioServerTransport());
    return server;
  } catch (err) {
    process.stderr.write(`t3-pack mcp fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    throw err;
  }
}
