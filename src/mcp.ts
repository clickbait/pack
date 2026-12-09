import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  PackHubClient,
  PackHubError,
  ensureHubRunning,
  type EnsureHubOptions,
} from "./client.js";
import { HUB_VERSION } from "./hub.js";
import type {
  Member,
  MemberState,
  Post,
  Session,
  UpdateMemberInput,
  WakeTarget,
} from "./types.js";

const planThreadSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  title: z.string().optional(),
  goal: z.string(),
  members: z.array(z.string()).optional(),
  tasks: z.array(z.string()).optional(),
  status: z.string().optional(),
});

const tasksSchema = z.union([
  z.record(z.string(), z.array(z.string())),
  z.array(z.string()),
]);

const memberStateSchema = z.enum(["working", "waiting", "done", "dismissed"]);
const postKindSchema = z.enum([
  "brief",
  "message",
  "done",
  "blocker",
  "stall",
  "user",
]);
const channelOpSchema = z.enum([
  "create",
  "list",
  "subscribe",
  "unsubscribe",
  "archive",
]);

function jsonResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown): CallToolResult {
  if (err instanceof PackHubError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              error: err.message,
              statusCode: err.statusCode,
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

function computeUnreadCount(session: Session, member: Member): number {
  const lower = member.name.toLowerCase();
  return session.posts.filter(
    (p) => p.seq > member.lastReadSeq && p.agent.toLowerCase() !== lower,
  ).length;
}

function buildStatusPayload(session: Session, boardUrl: string) {
  const members = Object.values(session.members);
  const roster = members.map((member) => ({
    ...member,
    unreadCount: computeUnreadCount(session, member),
  }));

  const states: Record<string, MemberState> = {};
  const unreadCounts: Record<string, number> = {};
  for (const entry of roster) {
    states[entry.name] = entry.state;
    unreadCounts[entry.name] = entry.unreadCount;
  }

  return {
    sessionId: session.id,
    title: session.title,
    status: session.status,
    head: session.head,
    boardUrl,
    roster,
    states,
    unreadCounts,
    channels: Object.values(session.channels),
  };
}

function buildWakeupHint(
  post: Post,
  wakeTargets: WakeTarget[],
  sessionId?: string,
): string {
  if (wakeTargets.length === 0) {
    return "No wakeups needed (no other pack members were mentioned).";
  }

  const withThread = wakeTargets.filter(
    (target): target is WakeTarget & { threadId: string } =>
      typeof target.threadId === "string" && target.threadId.trim() !== "",
  );
  const withoutThread = wakeTargets.filter(
    (target) => !target.threadId || target.threadId.trim() === "",
  );

  const lines: string[] = [];

  if (withThread.length > 0) {
    lines.push(
      `Wake ${withThread.length} mentioned pack member(s) using t3_thread_send:`,
    );
    for (const target of withThread) {
      const readArgs = sessionId
        ? `sessionId: ${JSON.stringify(sessionId)}, agent: ${JSON.stringify(target.name)}`
        : `agent: ${JSON.stringify(target.name)}`;
      const wakeMessage = `New board message (#${post.seq}) from ${post.agent} on #${post.channel} (${target.reason}). Run pack_read({ ${readArgs} }) to catch up and respond.`;
      lines.push(
        `- @${target.name} (${target.reason}): t3_thread_send({ threadId: ${JSON.stringify(target.threadId)}, message: ${JSON.stringify(wakeMessage)}, mode: "auto" })`,
      );
    }
  }

  if (withoutThread.length > 0) {
    const names = withoutThread.map((t) => `@${t.name}`).join(", ");
    lines.push(
      `Mentioned pack member(s) without a registered threadId (${names}): register their threadId via pack_status({ action: "set_state", name, threadId }) or wake them manually.`,
    );
  }

  return lines.join("\n");
}

export function createPackMcpServer(client?: PackHubClient): McpServer {
  const hubClient = client ?? new PackHubClient();

  const server = new McpServer({
    name: "t3-pack",
    version: HUB_VERSION,
  });

  // 1. pack_session
  server.registerTool(
    "pack_session",
    {
      title: "Manage Pack Session",
      description:
        "Create, list, inspect, retitle, update the plan of, or close a T3 Pack session. Always returns boardUrl (open it in T3 Code's Preview Panel with preview_open when creating a session).",
      inputSchema: {
        action: z
          .enum(["create", "list", "get", "title", "plan", "close"])
          .describe("Session lifecycle action to perform."),
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        title: z.string().optional().describe("Short title for the session."),
        goalTitle: z
          .string()
          .optional()
          .describe("High-level goal title displayed on the Pack Board."),
        goalLine: z
          .string()
          .optional()
          .describe("One-line summary of the session goal."),
        tasks: tasksSchema
          .optional()
          .describe("Structured task list or per-member task map for the plan."),
        threads: z
          .array(planThreadSchema)
          .optional()
          .describe(
            "Structured workstream tracks with goals and assigned members.",
          ),
      },
    },
    async (args) => {
      try {
        switch (args.action) {
          case "create": {
            const res = await hubClient.createSession({
              title: args.title,
              goalTitle: args.goalTitle,
              goalLine: args.goalLine,
              tasks: args.tasks,
              threads: args.threads,
            });
            return jsonResult({
              session: res.session,
              boardUrl: res.boardUrl,
              note: `Session "${res.session.title}" (${res.session.id}) is live. Open the Live Pack Board in T3 Code's Preview Panel now using: preview_open({ url: "${res.boardUrl}" })`,
            });
          }

          case "list": {
            const res = await hubClient.listSessions();
            const boardUrl = await hubClient.getBoardUrl(
              res.activeSessionId ?? undefined,
            );
            return jsonResult({
              sessions: res.sessions,
              activeSessionId: res.activeSessionId,
              boardUrl,
            });
          }

          case "get": {
            const res = await hubClient.getSession(args.sessionId);
            return jsonResult({
              session: res.session,
              boardUrl: res.boardUrl,
            });
          }

          case "title": {
            if (!args.title || args.title.trim() === "") {
              return errorResult(
                new Error('A non-empty "title" is required for action "title".'),
              );
            }
            const res = await hubClient.updateSession(args.sessionId, {
              title: args.title.trim(),
            });
            const boardUrl = await hubClient.getBoardUrl(res.session.id);
            return jsonResult({
              session: res.session,
              boardUrl,
            });
          }

          case "plan": {
            const res = await hubClient.updateSession(args.sessionId, {
              goalTitle: args.goalTitle,
              goalLine: args.goalLine,
              tasks: args.tasks,
              threads: args.threads,
            });
            const boardUrl = await hubClient.getBoardUrl(res.session.id);
            return jsonResult({
              session: res.session,
              boardUrl,
            });
          }

          case "close": {
            const res = await hubClient.updateSession(args.sessionId, {
              status: "closed",
            });
            const boardUrl = await hubClient.getBoardUrl(res.session.id);
            return jsonResult({
              session: res.session,
              boardUrl,
            });
          }
        }
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. pack_join
  server.registerTool(
    "pack_join",
    {
      title: "Join Pack Roster",
      description:
        "Register or update a pack member on the roster, subscribe them to #main plus any extra channels, and post their assignment brief to the board if provided.",
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        name: z
          .string()
          .min(1)
          .describe(
            "Roster name for the pack member (e.g. coordinator, builder, verifier).",
          ),
        role: z
          .string()
          .optional()
          .describe("Role label (e.g. coordinator, author, verifier)."),
        provider: z
          .string()
          .optional()
          .describe("Model provider (e.g. claude, gemini, codex)."),
        model: z
          .string()
          .optional()
          .describe("Model identifier displayed on the Pack Board badge."),
        threadId: z
          .string()
          .optional()
          .describe(
            "T3 Code thread ID used for zero-token wakeups via t3_thread_send.",
          ),
        threadLink: z
          .string()
          .optional()
          .describe("Optional deep link to the member's T3 Code thread."),
        workspace: z
          .string()
          .optional()
          .describe("Workspace or git worktree path assigned to this member."),
        brief: z
          .string()
          .optional()
          .describe(
            "Initial assignment posted publicly to the board when provided.",
          ),
        channels: z
          .array(z.string())
          .optional()
          .describe(
            "Additional channels to subscribe the member to (main is always included).",
          ),
        postedBy: z
          .string()
          .optional()
          .describe(
            "Roster name of the agent posting the brief (defaults to coordinator).",
          ),
      },
    },
    async (args) => {
      try {
        const res = await hubClient.joinMember(args.sessionId, {
          name: args.name,
          role: args.role,
          provider: args.provider,
          model: args.model,
          threadId: args.threadId,
          threadLink: args.threadLink,
          workspace: args.workspace,
          brief: args.brief,
          channels: args.channels,
          postedBy: args.postedBy,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. pack_status
  server.registerTool(
    "pack_status",
    {
      title: "Inspect or Update Pack Status",
      description:
        "Inspect the pack roster, member states, unread counts, channels, board head, and boardUrl, or update/dismiss a member.",
      inputSchema: {
        action: z
          .enum(["get", "set_state", "dismiss"])
          .optional()
          .describe('Action to perform (defaults to "get").'),
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        name: z
          .string()
          .optional()
          .describe('Member name (required for "set_state" and "dismiss").'),
        state: memberStateSchema
          .optional()
          .describe("Updated member state (working, waiting, done, dismissed)."),
        provider: z.string().optional().describe("Updated provider name."),
        model: z.string().optional().describe("Updated model identifier."),
        threadId: z.string().optional().describe("Updated T3 Code thread ID."),
        threadLink: z
          .string()
          .optional()
          .describe("Updated T3 Code thread link."),
      },
    },
    async (args) => {
      try {
        const action = args.action ?? "get";

        if (action === "get") {
          const res = await hubClient.getSession(args.sessionId);
          return jsonResult(buildStatusPayload(res.session, res.boardUrl));
        }

        if (!args.name || args.name.trim() === "") {
          return errorResult(
            new Error(`"name" is required for pack_status action "${action}".`),
          );
        }

        const patch: UpdateMemberInput = {};
        if (action === "dismiss") {
          patch.state = "dismissed";
        } else if (args.state !== undefined) {
          patch.state = args.state;
        }
        if (args.provider !== undefined) patch.provider = args.provider;
        if (args.model !== undefined) patch.model = args.model;
        if (args.threadId !== undefined) patch.threadId = args.threadId;
        if (args.threadLink !== undefined) patch.threadLink = args.threadLink;

        if (action === "set_state" && Object.keys(patch).length === 0) {
          return errorResult(
            new Error(
              'Provide at least one field to update ("state", "provider", "model", "threadId", or "threadLink").',
            ),
          );
        }

        const updated = await hubClient.updateMember(
          args.sessionId,
          args.name,
          patch,
        );
        const sessionRes = await hubClient.getSession(args.sessionId);

        return jsonResult({
          updatedMember: updated.member,
          ...buildStatusPayload(sessionRes.session, sessionRes.boardUrl),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 4. pack_post
  server.registerTool(
    "pack_post",
    {
      title: "Post a Message to the Board",
      description:
        "Post a message to the shared pack board. Parses @name, @all, and @#channel mentions, auto-detects [done]/[blocked]/[stall], and returns wakeTargets plus exact t3_thread_send wakeup hints.",
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        agent: z
          .string()
          .min(1)
          .describe(
            "Roster name of the posting agent (e.g. coordinator, builder, verifier).",
          ),
        text: z
          .string()
          .min(1)
          .describe(
            "Message content. Supports @name, @all, @#channel mentions, [done]/[blocked]/[stall] tags, and 'Screenshot: <path> | <caption>'.",
          ),
        channel: z
          .string()
          .optional()
          .describe('Target channel name (defaults to "main").'),
        kind: postKindSchema
          .optional()
          .describe(
            "Optional explicit post kind; auto-inferred from text when omitted.",
          ),
        screenshot: z
          .object({
            path: z.string().min(1),
            caption: z.string().optional(),
          })
          .optional()
          .describe("Optional screenshot attachment { path, caption }."),
      },
    },
    async (args) => {
      try {
        const res = await hubClient.createPost(args.sessionId, {
          agent: args.agent,
          text: args.text,
          channel: args.channel,
          kind: args.kind,
          screenshot: args.screenshot
            ? {
                path: args.screenshot.path,
                caption: args.screenshot.caption ?? "",
              }
            : undefined,
        });

        const wakeup_hint = buildWakeupHint(
          res.post,
          res.wakeTargets,
          args.sessionId,
        );

        return jsonResult({
          post: res.post,
          head: res.head,
          wakeTargets: res.wakeTargets,
          wakeup_hint,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5. pack_read
  server.registerTool(
    "pack_read",
    {
      title: "Read Board Messages",
      description:
        "Read board messages oldest-first. Filter by since (seq), explicit seqs, channel, or limit. Pass agent to advance that member's lastReadSeq.",
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        since: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Return only messages with seq strictly greater than this number.",
          ),
        seqs: z
          .array(z.number().int().positive())
          .optional()
          .describe(
            "Return only messages matching these specific sequence numbers.",
          ),
        channel: z
          .string()
          .optional()
          .describe(
            'Filter to a single channel name (or "all" for all channels).',
          ),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Maximum number of messages to return."),
        agent: z
          .string()
          .optional()
          .describe("Reader's roster name; advances that member's lastReadSeq."),
      },
    },
    async (args) => {
      try {
        const res = await hubClient.readPosts(args.sessionId, {
          since: args.since,
          seqs: args.seqs,
          channel: args.channel,
          limit: args.limit,
          agent: args.agent,
        });
        return jsonResult({
          posts: res.posts,
          head: res.head,
          count: res.posts.length,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. pack_channel
  server.registerTool(
    "pack_channel",
    {
      title: "Manage Pack Channels",
      description:
        "Create, list, subscribe, unsubscribe, or archive channels in a T3 Pack session.",
      inputSchema: {
        op: channelOpSchema.describe("Channel operation to perform."),
        sessionId: z
          .string()
          .optional()
          .describe(
            "Target session ID. Defaults to the active session when omitted.",
          ),
        channel: z
          .string()
          .optional()
          .describe(
            "Channel name (required for create, subscribe, unsubscribe, archive).",
          ),
        topic: z
          .string()
          .optional()
          .describe("Short topic description (for create)."),
        member: z
          .string()
          .optional()
          .describe(
            "Member roster name (required for subscribe and unsubscribe).",
          ),
        creator: z
          .string()
          .optional()
          .describe("Creator roster name (for create; defaults to coordinator)."),
      },
    },
    async (args) => {
      try {
        const res = await hubClient.manageChannel(args.sessionId, {
          op: args.op,
          channel: args.channel,
          topic: args.topic,
          member: args.member,
          creator: args.creator,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}

export async function runMcpServer(
  opts?: EnsureHubOptions,
): Promise<McpServer> {
  try {
    const hubInfo = await ensureHubRunning(opts);
    const client = new PackHubClient({
      baseUrl: hubInfo.url,
      dataDir: opts?.dataDir,
      port: opts?.port,
      autoStart: true,
    });
    const server = createPackMcpServer(client);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return server;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`t3-pack mcp fatal error: ${message}\n`);
    throw err;
  }
}
