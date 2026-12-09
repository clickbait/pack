import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PackHubClient, PackHubError } from "../src/client.js";
import { startHubServer, type HubServerHandle } from "../src/hub.js";
import { createPackMcpServer } from "../src/mcp.js";
import type { HubEvent } from "../src/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const LEGACY_JARGON_RE = /\b(hunt|hunts|hunting|trail|trails|howl|howls|howling|resting)\b/i;

interface SseMessage {
  event: string;
  data: HubEvent;
}

class SseTestCollector {
  private readonly controller = new AbortController();
  private readonly events: SseMessage[] = [];
  private readonly waiters: Array<() => void> = [];
  private readerPromise: Promise<void> | null = null;

  async connect(url: string): Promise<void> {
    const res = await fetch(url, {
      headers: { Accept: "text/event-stream" },
      signal: this.controller.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`SSE connect failed: HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    this.readerPromise = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let sepIdx: number;
          while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
            const rawFrame = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);

            let eventName = "message";
            const dataLines: string[] = [];
            for (const line of rawFrame.split(/\r?\n/)) {
              if (line.startsWith(":") || line.trim() === "") continue;
              if (line.startsWith("event:")) {
                eventName = line.slice("event:".length).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice("data:".length).trim());
              }
            }

            if (dataLines.length > 0) {
              const parsed = JSON.parse(dataLines.join("\n")) as HubEvent;
              this.events.push({ event: eventName, data: parsed });
              for (const wake of this.waiters.splice(0)) {
                wake();
              }
            }
          }
        }
      } catch {
        // Expected on abort/close
      }
    })();
  }

  async waitFor(
    predicate: (msg: SseMessage) => boolean,
    timeoutMs = 3_000,
  ): Promise<SseMessage> {
    const existing = this.events.find(predicate);
    if (existing) return existing;

    return new Promise<SseMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for SSE event. Received so far: ${this.events
              .map((e) => e.event)
              .join(", ")}`,
          ),
        );
      }, timeoutMs);

      const check = () => {
        const match = this.events.find(predicate);
        if (match) {
          clearTimeout(timer);
          resolve(match);
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.readerPromise?.catch(() => {});
  }
}

function parseToolJson<T = Record<string, unknown>>(
  result: Awaited<ReturnType<Client["callTool"]>>,
): T {
  const content = result.content as Array<{ type: string; text?: string }>;
  const textBlock = content.find((c) => c.type === "text");
  if (!textBlock?.text) {
    throw new Error("Expected JSON text content from MCP tool call");
  }
  return JSON.parse(textBlock.text) as T;
}

describe("Pack Hub HTTP, SSE, Pixel-Art UI & MCP Server", () => {
  let tempDir: string;
  let hub: HubServerHandle;
  let client: PackHubClient;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-pack-hub-test-"));
    hub = await startHubServer({
      port: 0,
      dataDir: tempDir,
      writeHubFile: true,
      keepAliveMs: 60_000,
    });
    client = new PackHubClient(hub.url);
  });

  afterEach(async () => {
    await hub.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("writes hub.json, serves crisp pixel-art wolf UI with clean copy, and cleans up on close", async () => {
    expect(fs.existsSync(hub.hubFilePath)).toBe(true);
    const hubJson = JSON.parse(fs.readFileSync(hub.hubFilePath, "utf8")) as {
      pid: number;
      port: number;
      url: string;
    };
    expect(hubJson.pid).toBe(process.pid);
    expect(hubJson.port).toBe(hub.port);
    expect(hubJson.url).toBe(hub.url);

    const health = await client.health();
    expect(health).toMatchObject({
      ok: true,
      pid: process.pid,
      port: hub.port,
      version: "0.1.0",
    });

    // Static UI assets: index.html
    const htmlRes = await fetch(`${hub.url}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toContain("text/html");
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain("T3 PACK");
    expect(htmlText).toContain("/styles.css");
    expect(htmlText).toContain("/app.js");
    // Header Alpha side-profile pixel-art wolf SVG (24x16)
    expect(htmlText).toContain('shape-rendering="crispEdges"');
    expect(htmlText).toContain("pixel-wolf-alpha");
    expect(htmlText).toContain('viewBox="0 0 24 16"');
    expect(htmlText).toContain("wolf-waves");
    expect(htmlText).not.toMatch(LEGACY_JARGON_RE);

    // Static UI assets: styles.css
    const cssRes = await fetch(`${hub.url}/styles.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("text/css");
    const cssText = await cssRes.text();
    expect(cssText.length).toBeGreaterThan(200);
    expect(cssText).toContain(".pixel-wolf");
    expect(cssText).not.toMatch(LEGACY_JARGON_RE);

    // Static UI assets: app.js
    const jsRes = await fetch(`${hub.url}/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    const jsText = await jsRes.text();
    expect(jsText).toContain("EventSource");
    expect(jsText).toContain("/api/events");
    expect(jsText).toContain("/api/sessions");
    expect(jsText).toContain("session_updated");
    // 24x16 side-profile pixel-art wolf generator (status poses + muted grey coats)
    expect(jsText).toContain("POSE_WORKING");
    expect(jsText).toContain("POSE_WAITING");
    expect(jsText).toContain("POSE_DONE");
    expect(jsText).toContain("ALPHA_RIDGE_ROW");
    expect(jsText).toContain("timber-silver");
    expect(jsText).toContain("WORKER_PALETTES");
    expect(jsText).toContain('viewBox="0 0 24 16"');
    expect(jsText).toContain('shape-rendering="crispEdges"');
    expect(jsText).toContain("pixel-wolf-alpha");
    expect(jsText).toContain("pixel-wolf-worker");
    expect(jsText).not.toMatch(LEGACY_JARGON_RE);

    // 404 on unknown route
    const notFound = await fetch(`${hub.url}/api/does-not-exist`);
    expect(notFound.status).toBe(404);

    // Close cleans up hub.json
    await hub.close();
    expect(fs.existsSync(hub.hubFilePath)).toBe(false);
  });

  it("supports all Hub REST /api/sessions endpoints and emits live SSE events", async () => {
    const sse = new SseTestCollector();
    await sse.connect(`${hub.url}/api/events`);

    try {
      const snapshot = await sse.waitFor((m) => m.event === "snapshot");
      expect(snapshot.data.type).toBe("snapshot");

      // Create session -> session_updated
      const created = await client.createSession({
        id: "sse-session",
        title: "SSE Integration Session",
        goalTitle: "Verify Hub + SSE",
      });
      expect(created.session.id).toBe("sse-session");
      expect(created.boardUrl).toBe(`${hub.url}/?session=sse-session`);

      const sessionEvt = await sse.waitFor(
        (m) => m.event === "session_updated" && m.data.sessionId === "sse-session",
      );
      expect((sessionEvt.data.data as { session: { id: string } }).session.id).toBe(
        "sse-session",
      );

      // Join member with brief -> member_updated + post_created
      const joined = await client.joinMember("sse-session", {
        name: "builder",
        role: "author",
        provider: "claude",
        model: "sonnet",
        threadId: "thr-builder",
        brief: "Implement core store",
        postedBy: "coordinator",
      });
      expect(joined.member.name).toBe("builder");
      expect(joined.member.state).toBe("working");
      expect(joined.briefPost?.seq).toBe(1);

      const memberEvt = await sse.waitFor(
        (m) =>
          m.event === "member_updated" &&
          (m.data.data as { member?: { name?: string } }).member?.name === "builder",
      );
      expect(memberEvt.data.sessionId).toBe("sse-session");

      // Create channel -> channel_updated
      const chRes = await client.manageChannel("sse-session", {
        op: "create",
        channel: "ops",
        topic: "Release ops",
        creator: "builder",
      });
      expect(chRes.channel?.name).toBe("ops");

      const chanEvt = await sse.waitFor(
        (m) =>
          m.event === "channel_updated" &&
          (m.data.data as { channel?: { name?: string } }).channel?.name === "ops",
      );
      expect(chanEvt.data.sessionId).toBe("sse-session");

      // Create post -> post_created with wakeTargets
      const postRes = await client.createPost("sse-session", {
        agent: "coordinator",
        text: "@builder check the SSE event payload",
      });
      expect(postRes.post.seq).toBe(2);
      expect(postRes.post.kind).toBe("message");
      expect(postRes.wakeTargets).toHaveLength(1);
      expect(postRes.wakeTargets[0].threadId).toBe("thr-builder");

      const postEvt = await sse.waitFor(
        (m) =>
          m.event === "post_created" &&
          (m.data.data as { post?: { seq?: number } }).post?.seq === 2,
      );
      const postPayload = postEvt.data.data as {
        post: { text: string };
        wakeTargets: Array<{ name: string }>;
      };
      expect(postPayload.post.text).toContain("SSE event payload");
      expect(postPayload.wakeTargets[0].name).toBe("builder");

      // Read posts via REST query params
      const postsRes = await client.readPosts("sse-session", {
        since: 1,
        agent: "builder",
      });
      expect(postsRes.posts).toHaveLength(1);
      expect(postsRes.posts[0].seq).toBe(2);

      // Update member via PATCH
      const patched = await client.updateMember("sse-session", "builder", {
        state: "done",
      });
      expect(patched.member.state).toBe("done");

      // Bad session returns PackHubError with 404
      await expect(client.getSession("missing-session")).rejects.toMatchObject({
        name: "PackHubError",
        statusCode: 404,
      } satisfies Partial<PackHubError>);
    } finally {
      await sse.close();
    }
  });

  it("executes all 6 professional MCP tools end-to-end via MCP Client over InMemoryTransport", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "t3-pack-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      // List tools & verify zero legacy jargon in tool names/descriptions
      const { tools } = await mcpClient.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "pack_channel",
        "pack_join",
        "pack_post",
        "pack_read",
        "pack_session",
        "pack_status",
      ]);
      for (const tool of tools) {
        expect(tool.name).not.toMatch(LEGACY_JARGON_RE);
        expect(tool.description ?? "").not.toMatch(LEGACY_JARGON_RE);
      }

      // 1. pack_session create
      const createRes = parseToolJson<{
        session: { id: string; title: string; status: string };
        boardUrl: string;
        note: string;
      }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: {
            action: "create",
            title: "MCP E2E Session",
            goalTitle: "Verify Wolf Pack",
            goalLine: "All 6 tools working together",
          },
        }),
      );
      const sessionId = createRes.session.id;
      expect(createRes.session.title).toBe("MCP E2E Session");
      expect(createRes.boardUrl).toContain(
        `/?session=${encodeURIComponent(sessionId)}`,
      );
      expect(createRes.note).toContain("preview_open");

      // pack_session plan & title
      const planRes = parseToolJson<{
        session: { plan?: { threads?: Array<{ title?: string }> } };
      }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: {
            action: "plan",
            threads: [
              {
                title: "Verification",
                goal: "Full test coverage",
                members: ["verifier"],
              },
            ],
          },
        }),
      );
      expect(planRes.session.plan?.threads?.[0]?.title).toBe("Verification");

      const retitleRes = parseToolJson<{ session: { title: string } }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: { action: "title", title: "MCP E2E Session v2" },
        }),
      );
      expect(retitleRes.session.title).toBe("MCP E2E Session v2");

      // 2. pack_join
      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          name: "coordinator",
          role: "coordinator",
          provider: "claude",
          model: "claude-opus-4",
          threadId: "thread-coord-1",
        },
      });
      const joinBuilder = parseToolJson<{
        member: { name: string; state: string; channels: string[] };
        briefPost?: { seq: number; kind: string };
        head: number;
      }>(
        await mcpClient.callTool({
          name: "pack_join",
          arguments: {
            name: "builder",
            role: "author",
            provider: "gemini",
            model: "gemini-2.5-pro",
            threadId: "thread-builder-2",
            channels: ["core"],
            brief: "Build core package and notify @coordinator.",
            postedBy: "coordinator",
          },
        }),
      );
      expect(joinBuilder.member.state).toBe("working");
      expect(joinBuilder.member.channels).toEqual(["main", "core"]);
      expect(joinBuilder.briefPost?.seq).toBe(1);
      expect(joinBuilder.briefPost?.kind).toBe("brief");

      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          name: "verifier",
          role: "verifier",
          provider: "codex",
          model: "o3",
          threadId: "thread-verifier-3",
        },
      });

      // 3. pack_channel
      const chCreated = parseToolJson<{
        channel: { name: string; topic: string };
        channels: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: {
            op: "create",
            channel: "qa",
            topic: "Test verification",
            creator: "verifier",
          },
        }),
      );
      expect(chCreated.channel.name).toBe("qa");

      await mcpClient.callTool({
        name: "pack_channel",
        arguments: { op: "subscribe", channel: "qa", member: "builder" },
      });

      const chList = parseToolJson<{ channels: Array<{ name: string }> }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: { op: "list" },
        }),
      );
      expect(chList.channels.map((c) => c.name)).toContain("qa");

      // 4. pack_post -> verify wakeTargets + wakeup_hint + screenshot
      const postRes = parseToolJson<{
        post: {
          seq: number;
          kind: string;
          screenshot?: { path: string; caption: string };
        };
        head: number;
        wakeTargets: Array<{ name: string; threadId?: string }>;
        wakeup_hint: string;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: {
            agent: "builder",
            text: "@verifier [done] Ready for testing.\nScreenshot: /shots/ui.png | Board UI",
          },
        }),
      );
      expect(postRes.post.seq).toBe(2);
      expect(postRes.post.kind).toBe("done");
      expect(postRes.post.screenshot).toEqual({
        path: "/shots/ui.png",
        caption: "Board UI",
      });
      expect(postRes.wakeTargets).toHaveLength(1);
      expect(postRes.wakeTargets[0]).toMatchObject({
        name: "verifier",
        threadId: "thread-verifier-3",
      });
      expect(postRes.wakeup_hint).toContain("t3_thread_send");
      expect(postRes.wakeup_hint).toContain("pack_read");
      expect(postRes.wakeup_hint).toContain("thread-verifier-3");

      // 5. pack_read
      const readRes = parseToolJson<{
        posts: Array<{ seq: number; agent: string }>;
        head: number;
        count: number;
      }>(
        await mcpClient.callTool({
          name: "pack_read",
          arguments: { since: 0, agent: "verifier" },
        }),
      );
      expect(readRes.count).toBe(2);
      expect(readRes.head).toBe(2);

      // 6. pack_status (get, set_state, dismiss)
      const statusBefore = parseToolJson<{
        sessionId: string;
        head: number;
        boardUrl: string;
        unreadCounts: Record<string, number>;
        states: Record<string, string>;
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { action: "get" },
        }),
      );
      expect(statusBefore.sessionId).toBe(sessionId);
      expect(statusBefore.unreadCounts.verifier).toBe(0);
      expect(statusBefore.states.builder).toBe("working");

      const setState = parseToolJson<{
        updatedMember: { name: string; state: string };
        states: Record<string, string>;
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { action: "set_state", name: "builder", state: "waiting" },
        }),
      );
      expect(setState.updatedMember.state).toBe("waiting");
      expect(setState.states.builder).toBe("waiting");

      await mcpClient.callTool({
        name: "pack_status",
        arguments: { action: "dismiss", name: "builder" },
      });

      // Dismissed member is excluded from @all wakeTargets
      const broadcastRes = parseToolJson<{
        wakeTargets: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: { agent: "coordinator", text: "@all wrapping up" },
        }),
      );
      expect(broadcastRes.wakeTargets.map((w) => w.name)).toEqual(["verifier"]);

      // Archive channel & close session
      const archived = parseToolJson<{ channel: { archived: boolean } }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: { op: "archive", channel: "qa" },
        }),
      );
      expect(archived.channel.archived).toBe(true);

      const closed = parseToolJson<{ session: { status: string } }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: { action: "close" },
        }),
      );
      expect(closed.session.status).toBe("closed");

      // pack_session list
      const listed = parseToolJson<{
        sessions: Array<{ id: string }>;
        activeSessionId: string | null;
      }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: { action: "list" },
        }),
      );
      expect(listed.activeSessionId).toBe(sessionId);
      expect(listed.sessions).toHaveLength(1);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });

  it("connects cleanly over real stdio to compiled dist/cli.js mcp", async () => {
    const distCliPath = path.join(REPO_ROOT, "dist", "cli.js");
    expect(fs.existsSync(distCliPath)).toBe(true);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        distCliPath,
        "mcp",
        "--data-dir",
        tempDir,
        "--port",
        String(hub.port),
      ],
      stderr: "pipe",
    });

    const stdioClient = new Client({
      name: "t3-pack-stdio-smoke",
      version: "1.0.0",
    });

    await stdioClient.connect(transport);
    try {
      const { tools } = await stdioClient.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "pack_channel",
        "pack_join",
        "pack_post",
        "pack_read",
        "pack_session",
        "pack_status",
      ]);

      const created = parseToolJson<{
        session: { id: string; title: string };
        boardUrl: string;
      }>(
        await stdioClient.callTool({
          name: "pack_session",
          arguments: { action: "create", title: "Stdio Smoke Session" },
        }),
      );
      expect(created.session.title).toBe("Stdio Smoke Session");
      expect(created.boardUrl).toContain(hub.url);

      const status = parseToolJson<{ sessionId: string; title: string }>(
        await stdioClient.callTool({
          name: "pack_status",
          arguments: { action: "get" },
        }),
      );
      expect(status.sessionId).toBe(created.session.id);
      expect(status.title).toBe("Stdio Smoke Session");
    } finally {
      await stdioClient.close();
    }
  });
});
