#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PackHubClient,
  PackHubError,
  checkHubHealth,
  ensureHubRunning,
  readHubInfo,
} from "./client.js";
import {
  DEFAULT_HUB_PORT,
  HUB_HOST,
  HUB_VERSION,
  formatBoardUrl,
  resolveDataDir,
  startHubServer,
} from "./hub.js";
import { PackStore, PackStoreError } from "./store.js";
import type { Session } from "./types.js";

interface ParsedArgs {
  command?: string;
  positionals: string[];
  port?: number;
  dataDir?: string;
  limit?: number;
  json: boolean;
  help: boolean;
  version: boolean;
}

const HELP_TEXT = `t3-pack v${HUB_VERSION} — Cross-provider Wolf Pack swarm MCP server & Live Pack Board

Usage:
  t3-pack mcp [--port N] [--data-dir DIR]
      Start the stdio MCP server (auto-starts the local Pack Hub daemon).

  t3-pack hub [--port N] [--data-dir DIR]
      Run the Pack Hub HTTP + SSE daemon in the foreground.

  t3-pack board [sessionId] [--port N] [--data-dir DIR]
      Ensure the Pack Hub is running and print the Live Pack Board URL.

  t3-pack status [sessionId] [--limit N] [--json] [--port N] [--data-dir DIR]
      Print the active session roster, channels, and recent board messages.

Options:
  --port, -p <N>       Hub port (default: T3_PACK_PORT or ${DEFAULT_HUB_PORT})
  --data-dir <DIR>     Data directory (default: T3_PACK_DATA_DIR or ~/.t3-pack)
  --limit, -n <N>      Number of recent messages to display in status (default: 10)
  --json               Output machine-readable JSON (board/status)
  --version, -v        Print version
  --help, -h           Show this help
`;

function parseIntFlag(flag: string, raw: string | undefined): number {
  if (!raw || raw.trim() === "") {
    throw new Error(`Missing value for ${flag}`);
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`Invalid integer value for ${flag}: "${raw}"`);
  }
  return num;
}

function parseArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    positionals: [],
    json: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      result.help = true;
    } else if (arg === "-v" || arg === "--version") {
      result.version = true;
    } else if (arg === "--json") {
      result.json = true;
    } else if (arg === "-p" || arg === "--port") {
      result.port = parseIntFlag(arg, argv[++i]);
    } else if (arg.startsWith("--port=")) {
      result.port = parseIntFlag("--port", arg.slice("--port=".length));
    } else if (arg === "--data-dir") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --data-dir");
      result.dataDir = val;
    } else if (arg.startsWith("--data-dir=")) {
      result.dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "-n" || arg === "--limit") {
      result.limit = parseIntFlag(arg, argv[++i]);
    } else if (arg.startsWith("--limit=")) {
      result.limit = parseIntFlag("--limit", arg.slice("--limit=".length));
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!result.command) {
      result.command = arg;
    } else {
      result.positionals.push(arg);
    }
  }

  return result;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().slice(11, 19);
}

function printSessionStatus(
  session: Session,
  boardUrl: string | null,
  limit: number,
  asJson: boolean,
): void {
  const members = Object.values(session.members);
  const channels = Object.values(session.channels);
  const recentPosts = limit > 0 ? session.posts.slice(-limit) : [];

  if (asJson) {
    process.stdout.write(
      JSON.stringify(
        {
          session,
          boardUrl,
          recentPosts,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  const lines: string[] = [];
  lines.push(`Session: ${session.title} (${session.id}) [${session.status}]`);
  if (session.plan?.goalTitle || session.plan?.goalLine) {
    const goal = [session.plan.goalTitle, session.plan.goalLine]
      .filter(Boolean)
      .join(" — ");
    lines.push(`Goal: ${goal}`);
  }
  lines.push(
    `Head: #${session.head} | Messages: ${session.posts.length} | Members: ${members.length}`,
  );
  lines.push(`Board: ${boardUrl ?? "(hub offline — run `t3-pack board` to start)"}`);

  lines.push("");
  lines.push("Pack Roster:");
  if (members.length === 0) {
    lines.push("  (no members joined yet)");
  } else {
    for (const m of members) {
      const providerModel = [m.provider, m.model].filter(Boolean).join("/");
      const meta = [
        m.role ? `role=${m.role}` : "",
        providerModel ? `model=${providerModel}` : "",
        `last=#${m.lastPostSeq}`,
        `read=#${m.lastReadSeq}`,
      ]
        .filter(Boolean)
        .join("  ");
      lines.push(`  - ${m.name} [${m.state}]${meta ? `  ${meta}` : ""}`);
    }
  }

  lines.push("");
  lines.push("Channels:");
  for (const ch of channels) {
    const archivedTag = ch.archived ? " [archived]" : "";
    const topicPart = ch.topic ? ` — ${ch.topic}` : "";
    lines.push(
      `  - #${ch.name} (${ch.subscribers.length} sub${ch.subscribers.length === 1 ? "" : "s"})${archivedTag}${topicPart}`,
    );
  }

  lines.push("");
  lines.push(`Recent Messages (last ${recentPosts.length} of ${session.posts.length}):`);
  if (recentPosts.length === 0) {
    lines.push("  (no messages yet)");
  } else {
    for (const post of recentPosts) {
      const snippet = post.text.replace(/\r?\n/g, " ").trim();
      const truncated =
        snippet.length > 140 ? `${snippet.slice(0, 137)}...` : snippet;
      lines.push(
        `  #${post.seq} [${formatShortTime(post.time)}] #${post.channel} ${post.agent}: ${truncated}`,
      );
    }
  }

  process.stdout.write(lines.join("\n") + "\n");
}

async function runMcpCommand(args: ParsedArgs): Promise<void> {
  if (args.port !== undefined) {
    process.env.T3_PACK_PORT = String(args.port);
  }
  if (args.dataDir !== undefined) {
    process.env.T3_PACK_DATA_DIR = resolveDataDir(args.dataDir);
  }
  const { runMcpServer } = await import("./mcp.js");
  await runMcpServer({
    port: args.port,
    dataDir: args.dataDir,
  });
}

async function runHubCommand(args: ParsedArgs): Promise<void> {
  const handle = await startHubServer({
    port: args.port,
    dataDir: args.dataDir,
    writeHubFile: true,
  });

  process.stderr.write(
    `t3-pack hub listening on ${handle.url} (pid ${process.pid}, data ${handle.dataDir})\n`,
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await handle.close();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

async function runBoardCommand(args: ParsedArgs): Promise<void> {
  const info = await ensureHubRunning({
    port: args.port,
    dataDir: args.dataDir,
  });
  const sessionId = args.positionals[0];
  const url = formatBoardUrl(info.url, sessionId);

  if (args.json) {
    process.stdout.write(
      JSON.stringify({ boardUrl: url, hub: info }, null, 2) + "\n",
    );
    return;
  }
  process.stdout.write(`${url}\n`);
}

async function runStatusCommand(args: ParsedArgs): Promise<void> {
  const sessionId = args.positionals[0];
  const limit = args.limit ?? 10;
  const dataDir = resolveDataDir(args.dataDir);

  // Check if Hub is already running without spawning a daemon just for a status read
  let liveHubUrl: string | null = null;
  const hubInfo = readHubInfo(dataDir);
  if (hubInfo && (args.port === undefined || hubInfo.port === args.port)) {
    const health = await checkHubHealth(hubInfo.url, 800);
    if (health) {
      liveHubUrl = hubInfo.url;
    }
  }
  if (!liveHubUrl && args.port !== undefined && args.port > 0) {
    const candidate = `http://${HUB_HOST}:${args.port}`;
    const health = await checkHubHealth(candidate, 800);
    if (health) {
      liveHubUrl = candidate;
    }
  }

  try {
    if (liveHubUrl) {
      const client = new PackHubClient(liveHubUrl);
      const res = await client.getSession(sessionId);
      printSessionStatus(res.session, res.boardUrl, limit, args.json);
      return;
    }

    const store = new PackStore(dataDir);
    const session = store.getSession(sessionId);
    printSessionStatus(session, null, limit, args.json);
  } catch (err) {
    const isNotFound =
      (err instanceof PackHubError && err.statusCode === 404) ||
      (err instanceof PackStoreError && err.statusCode === 404);
    if (isNotFound && !sessionId) {
      if (args.json) {
        process.stdout.write(
          JSON.stringify({ session: null, boardUrl: liveHubUrl }, null, 2) + "\n",
        );
      } else {
        process.stdout.write(
          "No active session found. Create one with `pack_session` or the Pack Hub API.\n",
        );
      }
      return;
    }
    throw err;
  }
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);

  if (args.version) {
    process.stdout.write(`${HUB_VERSION}\n`);
    return;
  }

  if (args.help || !args.command) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  switch (args.command) {
    case "mcp":
      await runMcpCommand(args);
      return;
    case "hub":
      await runHubCommand(args);
      return;
    case "board":
      await runBoardCommand(args);
      return;
    case "status":
      await runStatusCommand(args);
      return;
    default:
      process.stderr.write(`Unknown command: ${args.command}\n\n${HELP_TEXT}`);
      process.exitCode = 1;
  }
}

function isDirectEntrypoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const entryPath = fs.realpathSync(path.resolve(argv1));
    const currentPath = fs.realpathSync(fileURLToPath(import.meta.url));
    return entryPath === currentPath;
  } catch {
    return path.resolve(argv1) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntrypoint()) {
  runCli().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`t3-pack error: ${msg}\n`);
    process.exit(1);
  });
}
