#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PackHubClient, PackHubError, checkHubHealth, ensureHubRunning, readHubInfo } from "./client.js";
import { DEFAULT_HUB_PORT, HUB_HOST, HUB_VERSION, formatBoardUrl, resolveDataDir, startHubServer } from "./hub.js";
import { PackStore, PackStoreError, getActiveBlockers, getTaskBoardSummary, getTaskPostCounts } from "./store.js";
import type { Session } from "./types.js";

interface ParsedArgs {
  command?: string; positionals: string[]; port?: number; dataDir?: string; limit?: number;
  json: boolean; help: boolean; version: boolean;
}

const HELP_TEXT = `t3-pack v${HUB_VERSION}

Usage:
  t3-pack mcp [--port N] [--data-dir DIR]                 Start the stdio MCP server
  t3-pack hub [--port N] [--data-dir DIR]                 Run the Pack Hub HTTP/SSE daemon
  t3-pack board [sessionId] [--port N] [--data-dir DIR]   Ensure hub is running and print board URL
  t3-pack status [sessionId] [--limit N] [--json]         Print session roster, channels, and messages

Options:
  --port, -p <N>       Hub port (default: T3_PACK_PORT or ${DEFAULT_HUB_PORT})
  --data-dir <DIR>     Data directory (default: T3_PACK_DATA_DIR or ~/.t3-pack)
  --limit, -n <N>      Recent messages count for status (default: 10)
  --json               Output JSON (board/status)
  --version, -v        Print version
  --help, -h           Show this help
`;

function parseIntFlag(flag: string, raw: string | undefined): number {
  const n = Number(raw);
  if (!raw?.trim() || !Number.isInteger(n) || n < 0) throw new Error(`Invalid integer for ${flag}: "${raw ?? ""}"`);
  return n;
}

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = { positionals: [], json: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") out.help = true;
    else if (a === "-v" || a === "--version") out.version = true;
    else if (a === "--json") out.json = true;
    else if (a === "-p" || a === "--port") out.port = parseIntFlag(a, argv[++i]);
    else if (a.startsWith("--port=")) out.port = parseIntFlag("--port", a.slice(7));
    else if (a === "--data-dir") { out.dataDir = argv[++i]; if (!out.dataDir) throw new Error("Missing value for --data-dir"); }
    else if (a.startsWith("--data-dir=")) out.dataDir = a.slice(11);
    else if (a === "-n" || a === "--limit") out.limit = parseIntFlag(a, argv[++i]);
    else if (a.startsWith("--limit=")) out.limit = parseIntFlag("--limit", a.slice(8));
    else if (a.startsWith("-")) throw new Error(`Unknown option: ${a}`);
    else if (!out.command) out.command = a;
    else out.positionals.push(a);
  }
  return out;
}

function printStatus(session: Session, boardUrl: string | null, limit: number, asJson: boolean): void {
  const recent = limit > 0 ? session.posts.slice(-limit) : [];
  const activeBlockers = getActiveBlockers(session);
  const taskSummary = getTaskBoardSummary(session);
  if (asJson) { process.stdout.write(JSON.stringify({ session, boardUrl, recentPosts: recent, activeBlockers, taskSummary }, null, 2) + "\n"); return; }
  const members = Object.values(session.members);
  const tasks = session.tasks ?? [];
  const postCountsById = getTaskPostCounts(session);
  const lines = [
    `Session: ${session.title} (${session.id}) [${session.status}]`,
    ...(session.plan?.goalTitle || session.plan?.goalLine ? [`Goal: ${[session.plan.goalTitle, session.plan.goalLine].filter(Boolean).join(": ")}`] : []),
    `Head: #${session.head} | Messages: ${session.posts.length} | Members: ${members.length}${tasks.length ? ` | Tasks: ${taskSummary.counts.done}/${taskSummary.total} done` : ""}${activeBlockers.length ? ` | Active Blockers: ${activeBlockers.length}` : ""}`,
    `Board: ${boardUrl ?? "(hub offline; run t3-pack board to start)"}`,
    "", "Pack Roster:",
    ...(members.length ? members.map((m) => {
      const pm = [m.provider, m.model].filter(Boolean).join("/");
      const meta = [m.role && `role=${m.role}`, pm && `model=${pm}`, m.owns?.length && `owns=${m.owns.length}`, `last=#${m.lastPostSeq}`, `read=#${m.lastReadSeq}`].filter(Boolean).join("  ");
      return `  - ${m.name} [${m.state}]  ${meta}`;
    }) : ["  (no members)"]),
    ...(tasks.length ? [
      "",
      `Kanban Tasks (${taskSummary.counts.done}/${taskSummary.total} done; todo=${taskSummary.counts.todo} in_progress=${taskSummary.counts.in_progress} in_review=${taskSummary.counts.in_review} blocked=${taskSummary.counts.blocked}):`,
      ...tasks.map((t) => {
        const postCount = postCountsById[t.id] ?? 0;
        const meta = [
          t.assignees.length ? `assignees=${t.assignees.join(",")}` : "unassigned",
          t.blockedBy?.length ? `blockedBy=${t.blockedBy.join(",")}` : "",
          t.owns?.length ? `owns=${t.owns.length}` : "",
          postCount > 0 ? `posts=${postCount}` : "",
        ].filter(Boolean).join("  ");
        return `  - ${t.id} [${t.status}] ${t.title}  ${meta}`;
      }),
    ] : []),
    "", "Channels:",
    ...Object.values(session.channels).map((c) => `  - #${c.name} (${c.subscribers.length})${c.archived ? " [archived]" : ""}${c.topic ? `: ${c.topic}` : ""}`),
    "", `Recent Messages (${recent.length} of ${session.posts.length}):`,
    ...(recent.length ? recent.map((p) => {
      const text = p.text.replace(/\r?\n/g, " ").trim();
      const t = Number.isNaN(Date.parse(p.time)) ? p.time : new Date(p.time).toISOString().slice(11, 19);
      return `  #${p.seq} [${t}] #${p.channel} ${p.agent}: ${text.length > 140 ? `${text.slice(0, 137)}...` : text}`;
    }) : ["  (no messages)"]),
  ];
  process.stdout.write(lines.join("\n") + "\n");
}

async function runStatus(args: ParsedArgs): Promise<void> {
  const sessionId = args.positionals[0];
  const dataDir = resolveDataDir(args.dataDir);
  let liveUrl: string | null = null;
  const info = readHubInfo(dataDir);
  if (info && (args.port === undefined || info.port === args.port) && await checkHubHealth(info.url, 800)) liveUrl = info.url;
  else if (args.port && args.port > 0 && await checkHubHealth(`http://${HUB_HOST}:${args.port}`, 800)) liveUrl = `http://${HUB_HOST}:${args.port}`;

  try {
    if (liveUrl) {
      const res = await new PackHubClient(liveUrl).getSession(sessionId);
      return printStatus(res.session, res.boardUrl, args.limit ?? 10, args.json);
    }
    printStatus(new PackStore(dataDir).getSession(sessionId), null, args.limit ?? 10, args.json);
  } catch (err) {
    const is404 = (err instanceof PackHubError && err.statusCode === 404) || (err instanceof PackStoreError && err.statusCode === 404);
    if (is404 && !sessionId) {
      process.stdout.write(args.json ? JSON.stringify({ session: null, boardUrl: liveUrl }, null, 2) + "\n" : "No active session found.\n");
      return;
    }
    throw err;
  }
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  if (args.version) { process.stdout.write(`${HUB_VERSION}\n`); return; }
  if (args.help || !args.command) { process.stdout.write(HELP_TEXT); return; }

  if (args.command === "mcp") {
    if (args.port !== undefined) process.env.T3_PACK_PORT = String(args.port);
    if (args.dataDir !== undefined) process.env.T3_PACK_DATA_DIR = resolveDataDir(args.dataDir);
    const { runMcpServer } = await import("./mcp.js");
    await runMcpServer({ port: args.port, dataDir: args.dataDir });
  } else if (args.command === "hub") {
    const handle = await startHubServer({ port: args.port, dataDir: args.dataDir, writeHubFile: true });
    process.stderr.write(`t3-pack hub listening on ${handle.url} (pid ${process.pid}, data ${handle.dataDir})\n`);
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; try { await handle.close(); } finally { process.exit(0); } };
    process.on("SIGINT", () => { void stop(); });
    process.on("SIGTERM", () => { void stop(); });
  } else if (args.command === "board") {
    const hub = await ensureHubRunning({ port: args.port, dataDir: args.dataDir });
    const boardUrl = formatBoardUrl(hub.url, args.positionals[0]);
    process.stdout.write(args.json ? JSON.stringify({ boardUrl, hub }, null, 2) + "\n" : `${boardUrl}\n`);
  } else if (args.command === "status") {
    await runStatus(args);
  } else {
    process.stderr.write(`Unknown command: ${args.command}\n\n${HELP_TEXT}`);
    process.exitCode = 1;
  }
}

function isDirectEntry(): boolean {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}

if (isDirectEntry()) {
  runCli().catch((err) => { process.stderr.write(`t3-pack error: ${err instanceof Error ? err.message : String(err)}\n`); process.exit(1); });
}
