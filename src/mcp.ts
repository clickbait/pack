import { revisionsSchema, checkpointSchema, context, evidenceSchema, report, usageSchema } from "./coordination.js";
import { dispatch } from "./dispatch.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { PackHubClient, PackHubError, ensureHubRunning, type EnsureHubOptions } from "./client.js";
import { HUB_VERSION } from "./hub.js";
import {
  PackStoreError, SESSION_ID_RE, countUnread, getActiveBlockers, getOpenProposals, getOwnershipMap, getRecentDecisions, getTaskBoardSummary,
  toCompactPost,
} from "./store.js";
import type {
  Member, MemberState, OwnershipConflict, Post, Session, UpdateMemberInput,
  UpdateTaskInput, WakeTarget,
} from "./types.js";

const sessionIdField = z.string().trim().regex(SESSION_ID_RE).refine(id => id !== "active", "Use the explicit session ID").describe("Session ID returned by pack_session create or list.");
const memberStateSchema = z.enum(["working", "waiting", "done", "dismissed"]);
const postKindSchema = z.enum(["brief", "message", "done", "blocker", "stall", "user", "decision", "proposal", "review"]);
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

const spawnedByField = z.string().optional().describe("Roster name of the member whose delegate_task or subagent call started this thread. That member gets the final reply, so wakeup_hint never wakes it.");
const joinFields = {
  state: memberStateSchema.optional(),
  name: z.string().min(1).describe("Roster name (for example alpha, ui-lead, api-store, verifier)."),
  role: z.string().optional().describe('Role label (for example alpha, team-lead, author, scout, verifier). Avoid bare "lead"; Pack Board treats bare "lead" as alpha.'),
  provider: z.string().optional().describe("Model provider (for example claude, gemini, codex)."),
  model: z.string().optional().describe("Model ID shown in the Pack Board."),
  threadId: z.string().optional().describe("T3 Code thread ID used for t3_thread_send wakeups."),
  threadLink: z.string().optional().describe("T3 Code chat link (t3-thread://v2/...) so clicking the wolf opens that agent's chat."),
  workspace: z.string().optional().describe("Workspace or git worktree path."),
  brief: z.string().optional().describe("Short assignment summary stored on the member profile (and posted to #main unless postBrief is false)."),
  postBrief: z.boolean().optional().describe("Whether to append brief as a #main post. Defaults to true; pass false to avoid flooding #main when spawning many workers."),
  owns: z.array(z.string().min(1)).optional().describe("File or directory paths owned by this member. Checked for active overlaps."),
  reportsTo: z.string().optional().describe("Roster name of this member's direct lead (for example ui-lead, qa-lead, or alpha). Task blockers route to reportsTo first."),
  spawnedBy: spawnedByField,
  channels: z.array(z.string()).optional().describe("Extra channels to subscribe to alongside main."),
  postedBy: z.string().optional().describe("Sender name for the brief. Defaults to alpha."),
};
const joinObject = z.object(joinFields);
const memberPatchFields = {
  state: memberStateSchema.optional().describe("Member state: working, waiting, done, or dismissed."),
  provider: z.string().optional().describe("Updated provider name."),
  model: z.string().optional().describe("Updated model ID."),
  threadId: z.string().optional().describe("Updated T3 Code thread ID."),
  threadLink: z.string().optional().describe("Updated T3 Code chat link (t3-thread://v2/...)."),
  owns: z.array(z.string().min(1)).optional().describe("Updated file or directory ownership claims."),
  reportsTo: z.string().optional().describe("Updated direct lead roster name (or empty string to clear)."),
  spawnedBy: spawnedByField,
};

class ToolInputError extends Error {}

const jsonResult = (payload: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(payload) }],
});

async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonResult(await fn());
  } catch (err) {
    // Keep unexpected errors opaque so stack traces and host paths never leak to callers.
    const body =
      err instanceof PackHubError || err instanceof PackStoreError
        ? { error: err.message, statusCode: err.statusCode }
        : err instanceof ToolInputError
          ? { error: err.message, statusCode: 400 }
          : { error: "Internal server error" };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
  }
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
    const unreadCount = countUnread(session, member);
    states[member.name] = member.state;
    unreadCounts[member.name] = unreadCount;
    if (opts.activeOnly && member.state !== "working" && member.state !== "waiting") continue;
    if (opts.compact) {
      // owns is in ownershipMap; timestamps and the chat link are for the board UI, not for routing.
      const { brief: _b, owns: _o, threadLink: _l, joinedAt: _j, updatedAt: _u, lastPostTime: _t, ...rest } = member;
      roster.push({ ...rest, unreadCount });
    } else {
      roster.push({ ...member, unreadCount });
    }
  }

  const decisionsTotal = session.posts.reduce((n, p) => n + (p.kind === "decision" ? 1 : 0), 0);
  const decisions = getRecentDecisions(session, opts.decisionsLimit ?? 20);

  return {
    sessionId: session.id, title: session.title, status: session.status, head: session.head,
    boardUrl, roster, states, unreadCounts,
    channels: opts.compact
      ? Object.values(session.channels).map(({ name, topic, archived }) => ({ name, ...(topic ? { topic } : {}), ...(archived ? { archived } : {}) }))
      : Object.values(session.channels),
    activeBlockers: getActiveBlockers(session),
    openProposals: getOpenProposals(session),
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

function buildWakeupHint(post: Post, wakeTargets: WakeTarget[], sessionId?: string, reviewers: string[] = []): string | undefined {
  if (wakeTargets.length === 0) return undefined;

  const withThread = wakeTargets.filter((t): t is WakeTarget & { threadId: string } => Boolean(t.threadId?.trim()));
  const withoutThread = wakeTargets.filter((t) => !t.threadId?.trim());
  const taskNote = post.taskId ? ` [task ${post.taskId}${post.taskStatus ? ` -> ${post.taskStatus}` : ""}]` : "";
  const lines: string[] = [];

  for (const t of withThread) {
    if (!t.starter && post.evidence?.verdict === "submit" && reviewers.some(name => name.toLowerCase() === t.name.toLowerCase())) {
      lines.push(`- @${t.name}: lead coordinates fresh review of #${post.seq}. Do not wake an old reviewer.`);
      continue;
    }
    if (t.starter) {
      lines.push(`- @${t.name} (started you; gets your final reply, so do not wake it)`);
      continue;
    }
    if (t.state === "working" && post.priority !== "urgent") {
      lines.push(`- @${t.name} (working; reads on next turn)`);
      continue;
    }
    const since = t.lastReadSeq ?? 0;
    const readArgs = sessionId
      ? `sessionId: ${JSON.stringify(sessionId)}, since: ${since}, agent: ${JSON.stringify(t.name)}, compact: true`
      : `since: ${since}, agent: ${JSON.stringify(t.name)}, compact: true`;
    const mode = t.state === "working" ? "steer" : "auto";
    const msg = `Board #${post.seq} [${post.kind}]${taskNote} from ${post.agent} on #${post.channel}. Run pack_read({ ${readArgs} }).`;
    lines.push(`- @${t.name}: t3_thread_send({ threadId: ${JSON.stringify(t.threadId)}, message: ${JSON.stringify(msg)}, mode: ${JSON.stringify(mode)} })`);
  }
  if (withoutThread.length > 0) {
    const names = withoutThread.map((t) => `@${t.name}`).join(", ");
    lines.push(`Missing threadId for ${names}; register via pack_status set_state.`);
  }
  return lines.join("\n");
}

export function createPackMcpServer(client?: PackHubClient): McpServer {
  const hubClient = client ?? new PackHubClient();
  const server = new McpServer({ name: "pack", version: HUB_VERSION });

  server.registerTool(
    "pack_session",
    {
      title: "Manage pack session",
      description:
        "Create, list, inspect, retitle, update the plan of, close or reopen a Pack session. Returns boardUrl. Pass the returned ID to every session operation.",
      inputSchema: z.object({
        action: z.enum(["create", "list", "get", "title", "plan", "close", "reopen"]).describe("Session action."),
        sessionId: sessionIdField.optional(),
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
          const parsedBoard = new URL(res.boardUrl);
          const previewTarget = {
            kind: "environment-port" as const,
            port: Number(parsedBoard.port) || 43120,
            protocol: parsedBoard.protocol === "https:" ? ("https" as const) : ("http" as const),
            path: `${parsedBoard.pathname}${parsedBoard.search}`,
          };
          return {
            ...res,
            previewTarget,
            note: `Session "${res.session.title}" (${res.session.id}) is active. Use this ID in every call. Share ${res.boardUrl}. When requested, open the board with preview_open({ target: ${JSON.stringify(previewTarget)} }).`,
          };
        }
        if (args.action === "list") {
          const res = await hubClient.listSessions();
          return { ...res, boardUrl: await hubClient.getBoardUrl(res.activeSessionId ?? undefined) };
        }
        if (!args.sessionId) throw new ToolInputError("Provide sessionId");
        if (args.action === "get") return hubClient.getSession(args.sessionId);
        if (args.action === "title") {
          const title = args.title?.trim();
          if (!title) throw new ToolInputError('A non-empty "title" is required for action "title".');
          const { session } = await hubClient.updateSession(args.sessionId, { title });
          return { session, boardUrl: await hubClient.getBoardUrl(session.id) };
        }
        if (args.action === "reopen") {
          const { session } = await hubClient.updateSession(args.sessionId, { status: "active" });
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
        "Register or update a pack member, or a whole wave through members, subscribe them to #main and any extra channels, and post their brief if given. Register before spawning so the member's first pack_read returns its protocol. Pass threadLink (t3-thread://v2/...) so clicking the wolf in the Pack Board opens that agent's chat directly in T3 Code.",
      inputSchema: z.object({
        sessionId: sessionIdField,
        members: z.array(z.object(joinFields).strict()).min(1).optional().describe("Register several members in one call, each with the fields below. Replaces the top-level member fields."),
        ...joinFields,
        name: joinFields.name.optional(),
      }).strict(),
    },
    ({ sessionId, members, ...one }) =>
      runTool(async () => {
        const join = (m: z.infer<typeof joinObject>) => {
          const { postedBy, ...rest } = m;
          return hubClient.joinMember(sessionId, { ...rest, postedBy: postedBy ?? (rest.brief ? "alpha" : undefined) });
        };
        if (!members) {
          if (!one.name) throw new ToolInputError('Provide "name" or "members".');
          return join({ ...one, name: one.name });
        }
        // Sequential so briefs post in order and each join sees the last one's ownership.
        const joined = [];
        let last: Awaited<ReturnType<typeof join>> | undefined;
        for (const m of members) {
          last = await join(m);
          joined.push({ name: last.member.name, ...(last.ownershipConflicts?.length ? { ownershipConflicts: last.ownershipConflicts } : {}) });
        }
        return { joined, head: last!.head, boardUrl: last!.boardUrl };
      }),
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
        ...memberPatchFields,
        members: z.array(z.object({ name: z.string().min(1), ...memberPatchFields }).strict()).min(1).optional()
          .describe('Update several members in one "set_state" call, each with name plus the fields above. Replaces the top-level member fields.'),
        compact: z.boolean().optional().describe('Defaults to true on "get" (omits member briefs, owns, timestamps, chat links, channel subscriber lists, and the tasks array); pass false for full payload.'),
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
            compact: args.compact ?? true,
            activeOnly: args.activeOnly,
            decisionsLimit: args.decisionsLimit,
          });
        }
        const toPatch = (m: Partial<Record<keyof typeof memberPatchFields, unknown>> & { name?: string }) => {
          const name = m.name?.trim();
          if (!name) throw new ToolInputError(`"name" is required for pack_status action "${action}".`);
          const patch = Object.fromEntries(Object.entries(m).filter(([k, v]) => k !== "name" && v !== undefined)) as UpdateMemberInput;
          if (action === "dismiss") patch.state = "dismissed";
          if (Object.keys(patch).length === 0) {
            throw new ToolInputError(`Provide at least one field for ${name}: ${Object.keys(memberPatchFields).map((k) => `"${k}"`).join(", ")}.`);
          }
          return { name, patch };
        };
        const { members: batch, action: _a, sessionId: _s, compact: _c, activeOnly: _o, decisionsLimit: _d, ...single } = args;
        if (batch) {
          if (action !== "set_state") throw new ToolInputError('"members" is only supported for action "set_state".');
          const patches = batch.map(toPatch);
          const updatedNames: Array<{ name: string; state: MemberState; ownershipConflicts?: OwnershipConflict[] }> = [];
          let last: Awaited<ReturnType<typeof hubClient.updateMember>> | undefined;
          for (const { name, patch } of patches) {
            last = await hubClient.updateMember(args.sessionId, name, patch);
            updatedNames.push({ name: last.member.name, state: last.member.state, ...(last.ownershipConflicts?.length ? { ownershipConflicts: last.ownershipConflicts } : {}) });
          }
          return { sessionId: last!.sessionId, head: last!.head, updated: updatedNames, states: last!.states, taskSummary: last!.taskSummary, activeBlockersCount: last!.activeBlockersCount ?? 0 };
        }
        const { name, patch } = toPatch(single);

        const updated = await hubClient.updateMember(args.sessionId, name, patch);
        if (updated.states && updated.taskSummary && updated.sessionId !== undefined && updated.head !== undefined && updated.boardUrl) {
          return {
            sessionId: updated.sessionId,
            head: updated.head,
            boardUrl: updated.boardUrl,
            updatedMember: updated.member,
            ...(updated.ownershipConflicts?.length ? { ownershipConflicts: updated.ownershipConflicts } : {}),
            states: updated.states,
            taskSummary: updated.taskSummary,
            activeBlockersCount: updated.activeBlockersCount ?? 0,
          };
        }
        const sessionRes = await hubClient.getSession(args.sessionId);
        return buildStatusDelta(sessionRes.session, sessionRes.boardUrl, updated.member, updated.ownershipConflicts);
      }),
  );

  server.registerTool(
    "pack_post",
    {
      title: "Post a message to the board",
      description:
        "Post a message to the shared board. Parses @name, @all, and @#channel mentions plus [done]/[blocked]/[stall]/[decision]/[proposal]/[review] tags, supports structured metadata and atomic nextState/taskStatus updates, and returns wakeTargets and slim wakeup_hint.",
      inputSchema: z.object({
        sessionId: sessionIdField,
        agent: z.string().min(1).describe("Sender roster name (for example alpha, builder, verifier)."),
        text: z.string().min(1).describe("Message text. Supports @name, @all, @#channel, [done]/[blocked]/[stall]/[decision]/[review], and Screenshot lines."),
        channel: z.string().optional().describe('Target channel. Defaults to "main".'),
        kind: postKindSchema.optional().describe("Explicit post kind. Auto-detected from text when omitted."),
        usage: usageSchema.optional(),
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
        const hint = buildWakeupHint(res.post, res.wakeTargets, sessionId, res.updatedTask?.reviewers);
        // The poster already holds its text and metadata; return only what it did not send.
        return {
          post: { seq: res.post.seq, kind: res.post.kind, channel: res.post.channel, ...(res.post.screenshot ? { screenshot: res.post.screenshot } : {}) },
          head: res.head,
          wakeTargets: res.wakeTargets.map(({ threadLink: _l, provider: _p, model: _m, ...t }) => t),
          ...(res.memberState ? { memberState: res.memberState } : {}),
          ...(res.updatedTask ? { updatedTask: { id: res.updatedTask.id, status: res.updatedTask.status, lastPostSeq: res.updatedTask.lastPostSeq } } : {}),
          ...(res.unblockedTasks?.length ? { unblockedTasks: res.unblockedTasks.map((t) => ({ id: t.id, assignees: t.assignees })) } : {}),
          ...(hint ? { wakeup_hint: hint } : {}),
        };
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
        advanceRead: z.boolean().optional().describe("Filtered lookups preserve unread posts by default. True explicitly acknowledges through the last result. Sequence lookups never advance."),
        seqs: z.array(z.number().int().positive()).optional().describe("Return only messages with these sequence numbers. Does not advance lastReadSeq."),
        channel: z.string().optional().describe('Filter to one channel name. With agent set, the default is that member\'s subscribed channels plus posts that name or wake them; pass "all" for every channel.'),
        limit: z.number().int().positive().optional().describe("Maximum number of messages to return."),
        agent: z.string().optional().describe("Reader roster name. Ordinary catch-up reads advance lastReadSeq."),
        unreadOnly: z.boolean().optional().describe("When agent is set and since is omitted, return only posts with seq greater than member.lastReadSeq."),
        mentionsOnly: z.boolean().optional().describe("Return only posts mentioning agent, @all, or a subscribed @#channel."),
        kind: postKindSchema.optional().describe("Filter posts by kind."),
        excludeKinds: z.array(postKindSchema).optional().describe('Exclude posts of these kinds (for example ["brief"] on turn-1 catch-up).'),
        taskId: z.string().min(1).optional().describe("Filter posts linked to a Kanban task ID."),
        compact: z.boolean().optional().describe("Defaults to true (compact posts + digest); pass false for full post objects."),
      }).strict(),
    },
    ({ sessionId, compact, ...opts }) =>
      runTool(async () => {
        const useCompact = compact !== false;
        // A seqs lookup fetches cited posts; the reader already has a fresh digest.
        const wantDigest = !opts.seqs?.length && (useCompact || Boolean(opts.agent?.trim()));
        const res = await hubClient.readPosts(sessionId, { ...opts, digest: wantDigest });
        const posts = useCompact ? res.posts.map(toCompactPost) : res.posts;
        return { posts, head: res.head, count: posts.length, ...(res.digest ? { digest: res.digest } : {}) };
      }),
  );

  server.registerTool(
    "pack_channel",
    {
      title: "Manage pack channels",
      description: "Create, list, subscribe, unsubscribe, or archive channels in a Pack session.",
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
    "pack_tool",
    {
      title: "Share pack tools",
      description:
        "List, register, update, or remove shared scripts that any pack member can run. An entry points at a script file in the workspace. Registering under an existing name updates that entry, whoever made it, and every register announces itself on #main.",
      inputSchema: z.object({
        op: z.enum(["list", "register", "remove"]).describe("Tool operation."),
        sessionId: sessionIdField,
        name: z.string().min(1).optional().describe("Tool name, for example rename-imports. Required for register and remove."),
        path: z.string().min(1).optional().describe("Script path relative to the workspace, for example scripts/pack/rename-imports.mjs. Required for register."),
        usage: z.string().min(1).optional().describe("One line: what it does and the command to run it. Required for register."),
        agent: z.string().min(1).optional().describe("Roster name of the member registering. Defaults to alpha."),
      }).strict(),
    },
    ({ sessionId, op, name, ...rest }) =>
      runTool(async () => {
        if (op === "list") return hubClient.listTools(sessionId);
        if (!name?.trim()) throw new ToolInputError(`"name" is required for pack_tool op "${op}".`);
        const { tools, ...res } = await hubClient.manageTool(sessionId, { op, name, ...rest });
        return { ...res, toolCount: tools.length };
      }),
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

  const scoped = z.object({ sessionId: sessionIdField }).strict();
  const assignment = scoped.extend({ agent: z.string().trim().min(1), taskId: z.string().trim().min(1) });
  server.registerTool("pack_context", {
    description: "Read assigned tasks, relevant decisions, artifacts, tools and checkpoint without advancing the cursor.",
    inputSchema: assignment.partial({ taskId: true }),
  }, ({ sessionId, agent, taskId }) => runTool(async () => context((await hubClient.getSession(sessionId)).session, agent, taskId)));

  server.registerTool("pack_dispatch", {
    description: "Validate one assignment and generate its brief. Register waiting members first. This does not spawn a thread.",
    inputSchema: assignment.extend({ check: z.string().trim().min(1) }),
  }, ({ sessionId, agent, taskId, check }) => runTool(async () =>
    dispatch((await hubClient.getSession(sessionId)).session, agent, taskId, check)));

  server.registerTool("pack_handoff", {
    description: "Submit a revision, approve it, request changes or complete an unreviewed task. Reviews must reply to the current submission.",
    inputSchema: assignment.extend({
      text: z.string().trim().min(1), evidence: evidenceSchema, usage: usageSchema.optional(),
      channel: z.string().optional(), replyTo: z.number().int().positive().optional(),
      files: z.array(z.string()).optional(), contracts: z.array(z.string()).optional(),
    }),
  }, ({ sessionId, ...args }) => runTool(async () => {
    const res = await hubClient.createPost(sessionId, { ...args, checks: args.evidence.results.map(r => (r.passed ? "PASS " : "FAIL ") + r.command) });
    return { ...res, wakeup_hint: buildWakeupHint(res.post, res.wakeTargets, sessionId, res.updatedTask?.reviewers) };
  }));

  server.registerTool("pack_checkpoint", {
    description: "Save a recovery summary at the current head, or load it by omitting checkpoint. Include any continuing budgets.",
    inputSchema: scoped.extend({ checkpoint: checkpointSchema.optional() }),
  }, ({ sessionId, checkpoint }) => runTool(async () => {
    const { session } = checkpoint ? await hubClient.updateSession(sessionId, { checkpoint }) : await hubClient.getSession(sessionId);
    return { sessionId, head: session.head, checkpoint: session.checkpoint, plan: session.plan };
  }));

  server.registerTool("pack_reconcile", {
    description: "Inspect outstanding notifications, idle members, dependency paths, review queue and reported usage. Supply observed failed thread IDs when known.",
    inputSchema: scoped.extend({ failedThreadIds: z.array(z.string().min(1)).optional() }),
  }, ({ sessionId, failedThreadIds }) => runTool(async () => {
    const { session } = await hubClient.getSession(sessionId);
    const failed = Object.values(session.members).filter(m => m.threadId && failedThreadIds?.includes(m.threadId)).map(m => m.name);
    return { ...report(session), failed };
  }));

  server.registerTool("pack_verify", {
    description: "Check closure requirements. Supplying observed revisions reopens cards whose submitted revision differs.",
    inputSchema: scoped.extend({ revisions: revisionsSchema.optional() }),
  }, ({ sessionId, revisions }) => runTool(async () => {
    const { session } = revisions?.length ? await hubClient.updateSession(sessionId, { revisions }) : await hubClient.getSession(sessionId);
    const { issues, warnings, head } = report(session);
    return { sessionId, head, issues, warnings, readyToClose: !issues.length };
  }));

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
    process.stderr.write(`pack mcp fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    throw err;
  }
}
