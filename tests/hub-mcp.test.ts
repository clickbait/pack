import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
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
const BANNED_UNSLOP_WORDS_RE =
  /\b(additionally|crucial|delve|enhance|foster|landscape|pivotal|showcase|testament|underscore|vibrant|utilize|leverage|substrate|wedge|vector|nexus|primitive|harness|scaffolding|paradigm|ratchet|flywheel)\b/i;
const DASH_OR_CURLY_RE = /[\u2013\u2014\u2018\u2019\u201C\u201D]/;

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawHttpRequest(opts: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: opts.port,
        method: opts.method ?? "GET",
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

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

describe("Pack Hub HTTP, Security, SSE, Read-Only Pixel-Art UI & MCP Server", () => {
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

  it("enforces $vibesec security headers, Host/Origin checks, strict schemas, Content-Type, and path/link safety", async () => {
    // 1. Security headers on static UI, /health, and /api/*
    const uiRes = await fetch(`${hub.url}/`);
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(uiRes.headers.get("x-frame-options")).toBe("DENY");
    expect(uiRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    const csp = uiRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(uiRes.headers.get("access-control-allow-origin")).toBeNull();

    const apiRes = await fetch(`${hub.url}/api/sessions`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("cache-control")).toBe("no-store");
    expect(apiRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(apiRes.headers.get("access-control-allow-origin")).toBeNull();

    const healthRes = await fetch(`${hub.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");

    // 2. DNS rebinding protection: reject non-loopback Host header (403)
    const badHost = await rawHttpRequest({
      port: hub.port,
      path: "/api/sessions",
      headers: { Host: `evil.example:${hub.port}` },
    });
    expect(badHost.status).toBe(403);

    // 3. Cross-origin Origin header rejected on /api/* (403), loopback Origin allowed
    const badOrigin = await rawHttpRequest({
      port: hub.port,
      path: "/api/sessions",
      headers: {
        Host: `127.0.0.1:${hub.port}`,
        Origin: "https://evil.example",
      },
    });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers["access-control-allow-origin"]).toBeUndefined();

    const goodOrigin = await rawHttpRequest({
      port: hub.port,
      path: "/api/sessions",
      headers: {
        Host: `127.0.0.1:${hub.port}`,
        Origin: `http://127.0.0.1:${hub.port}`,
      },
    });
    expect(goodOrigin.status).toBe(200);

    // 4. Wrong Content-Type rejected (415)
    const wrongCt = await rawHttpRequest({
      port: hub.port,
      method: "POST",
      path: "/api/sessions",
      headers: {
        Host: `127.0.0.1:${hub.port}`,
        "Content-Type": "text/plain",
      },
      body: '{"title":"nope"}',
    });
    expect(wrongCt.status).toBe(415);

    // 5. Extra/unknown fields rejected by strict Zod schemas (400)
    const extraField = await fetch(`${hub.url}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Strict Check", isAdmin: true }),
    });
    expect(extraField.status).toBe(400);

    // 6. Path traversal & invalid sessionId rejected (400)
    for (const badPath of [
      "/api/sessions/..%2Fevil",
      "/api/sessions/foo%00bar",
      "/api/sessions/UPPERCASE",
    ]) {
      const r = await rawHttpRequest({
        port: hub.port,
        path: badPath,
        headers: { Host: `127.0.0.1:${hub.port}` },
      });
      expect(r.status).toBe(400);
    }

    const badCreateId = await fetch(`${hub.url}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "../evil" }),
    });
    expect(badCreateId.status).toBe(400);

    // Create a valid session to test member/post security invariants
    const created = await client.createSession({ id: "sec-test", title: "Sec Test" });
    expect(created.session.id).toBe("sec-test");

    // 7. Unsafe threadLink rejected (400)
    const badLinkRes = await fetch(`${hub.url}/api/sessions/sec-test/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "builder",
        threadLink: "javascript:alert(1)",
      }),
    });
    expect(badLinkRes.status).toBe(400);

    // Extra field on member PATCH rejected (400)
    await client.joinMember("sec-test", { name: "builder" });
    const badPatch = await fetch(`${hub.url}/api/sessions/sec-test/members/builder`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "waiting", __proto_extra__: 1 }),
    });
    expect(badPatch.status).toBe(400);

    // 8. GET /api/sessions/:id/posts is strictly read-only (does NOT mutate lastReadSeq)
    await client.createPost("sec-test", { agent: "alpha", text: "Hello @builder" });
    const rawGetPosts = await fetch(
      `${hub.url}/api/sessions/sec-test/posts?agent=builder`,
    );
    expect(rawGetPosts.status).toBe(200);
    const afterRawGet = await client.getSession("sec-test");
    expect(afterRawGet.session.members.builder.lastReadSeq).toBe(0);

    // Client readPosts advances lastReadSeq cleanly via PATCH
    await client.readPosts("sec-test", { agent: "builder" });
    const afterClientRead = await client.getSession("sec-test");
    expect(afterClientRead.session.members.builder.lastReadSeq).toBe(1);
  });

  it("serves read-only 4-view UI with animated pixel wolves, zero innerHTML, and passes $unslop checks", async () => {
    expect(fs.existsSync(hub.hubFilePath)).toBe(true);

    const htmlRes = await fetch(`${hub.url}/`);
    expect(htmlRes.status).toBe(200);
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain("T3 Pack");
    expect(htmlText).toContain("Overview");
    expect(htmlText).toContain("Board");
    expect(htmlText).toContain("Members");
    expect(htmlText).toContain("Graph");
    expect(htmlText).not.toMatch(/<form\b/i);
    expect(htmlText).not.toMatch(LEGACY_JARGON_RE);
    expect(htmlText).not.toMatch(DASH_OR_CURLY_RE);
    expect(htmlText).not.toMatch(BANNED_UNSLOP_WORDS_RE);

    const cssRes = await fetch(`${hub.url}/styles.css`);
    expect(cssRes.status).toBe(200);
    const cssText = await cssRes.text();
    expect(cssText).toContain("@keyframes");
    expect(cssText).toContain("steps(1)");
    expect(cssText).not.toMatch(LEGACY_JARGON_RE);

    const jsRes = await fetch(`${hub.url}/app.js`);
    expect(jsRes.status).toBe(200);
    const jsText = await jsRes.text();
    expect(jsText).toContain("EventSource");
    expect(jsText).toContain("/api/sessions");
    expect(jsText).toContain("session_updated");
    expect(jsText).toContain("toT3CodeDeepLink");
    expect(jsText).toContain("t3-thread:\\/\\/v2\\/");
    expect(jsText).toContain("t3code:\\/\\/threads\\/");
    expect(jsText).toContain("`t3code://threads/${envId}/${threadId}`");
    // Execute actual toT3CodeDeepLink from app.js against real %3A links & dangerous encodings
    const helperMatch = jsText.match(
      /const T3_THREAD_RE[\s\S]*?const UNSAFE_PCT_RE[^\n]+\n/,
    );
    const fnMatch = jsText.match(/function toT3CodeDeepLink\(raw\) \{[\s\S]*?\n  \}/);
    expect(helperMatch && fnMatch).toBeTruthy();
    const toT3CodeDeepLink = vm.runInNewContext(
      `${helperMatch![0]}\n${fnMatch![0]}\ntoT3CodeDeepLink;`,
    ) as (raw: unknown) => string | null;
    expect(
      toT3CodeDeepLink(
        "t3-thread://v2/env-local/thread:delegated-task:command%3Amcp%3A5970d649",
      ),
    ).toBe("t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649");
    expect(
      toT3CodeDeepLink(
        "t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649",
      ),
    ).toBe("t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649");
    for (const bad of [
      "javascript:alert(1)",
      "t3-thread://v2/env/bad%00null",
      "t3-thread://v2/env/%2e%2e",
      "t3code://threads/env/%2E%2E",
      "t3-thread://v2/env/a%2fb",
      "t3code://threads/env/a%2Fb",
      "t3-thread://v2/env/a%5cb",
      "t3code://threads/env/a%5Cb",
      "t3-thread://v2/../escape",
      "t3-thread://v2/env/bad%ZZ",
    ]) {
      expect(toT3CodeDeepLink(bad), `toT3CodeDeepLink should reject ${bad}`).toBeNull();
    }
    expect(jsText).toContain("Open chat");
    expect(jsText).toContain("buildMemberInspector");
    expect(jsText).toContain("Copy link");
    expect(jsText).toContain("View mentions");
    expect(jsText).toContain("navigator.clipboard");
    // Graph sub-views, timeline scrubber, Mentions toggles, and Members retired section
    expect(jsText).toContain('"Pack"');
    expect(jsText).toContain('"Mentions"');
    expect(jsText).toContain('"range"');
    expect(jsText).toContain("Hide inactive");
    expect(jsText).toContain("Expand @all");
    expect(jsText).toContain("Message just sent");
    expect(jsText).toContain("Waiting on");
    expect(jsText).toContain("RETIRED");
    expect(jsText).toContain("alpha");
    expect(jsText).toContain("crispEdges");
    expect(jsText).toContain("0 0 24 16");
    // Every href in app.js must strictly use the validated deepLink (never raw t3-thread:// or arbitrary URLs)
    const hrefAssignments = jsText.match(/href\s*:\s*[^,}\n]+/g) ?? [];
    expect(hrefAssignments.length).toBeGreaterThanOrEqual(3);
    for (const assign of hrefAssignments) {
      expect(assign).toBe("href: deepLink");
    }
    expect(jsText).not.toMatch(/href\s*[:=]\s*["'`]t3-thread:\/\//);
    expect(jsText).not.toMatch(/setAttribute\s*\(\s*["']href["']/);
    // Strict DOM safety, zero inline styles, and read-only board checks
    expect(jsText).not.toContain("innerHTML");
    expect(jsText).not.toContain("outerHTML");
    expect(jsText).not.toContain("insertAdjacentHTML");
    expect(jsText).not.toContain(".style.");
    expect(jsText).not.toMatch(/setAttribute\s*\(\s*["']style["']/);
    expect(jsText).not.toContain("POST");
    expect(jsText).not.toMatch(LEGACY_JARGON_RE);

    // $unslop checks on README.md and skills/pack/SKILL.md
    for (const rel of ["README.md", "skills/pack/SKILL.md"]) {
      const docText = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(docText, `${rel} must have no em/en dashes or curly quotes`).not.toMatch(
        DASH_OR_CURLY_RE,
      );
      expect(docText, `${rel} must have no banned AI buzzwords`).not.toMatch(
        BANNED_UNSLOP_WORDS_RE,
      );
      expect(docText, `${rel} must have no legacy jargon`).not.toMatch(
        LEGACY_JARGON_RE,
      );
      expect(docText).toContain("alpha");
      expect(docText).toContain("t3-thread://v2/");
      expect(docText).toContain("t3code://threads/");
    }

    await hub.close();
    expect(fs.existsSync(hub.hubFilePath)).toBe(false);
  });

  it("supports all Hub REST /api/sessions endpoints and emits live SSE events", async () => {
    const sse = new SseTestCollector();
    await sse.connect(`${hub.url}/api/events`);

    try {
      const snapshot = await sse.waitFor((m) => m.event === "snapshot");
      expect(snapshot.data.type).toBe("snapshot");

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

      const joined = await client.joinMember("sse-session", {
        name: "builder",
        role: "author",
        provider: "claude",
        model: "sonnet",
        threadId: "thr-builder",
        threadLink: "[builder](t3-thread://v2/ws/thr-builder)",
        brief: "Implement core store",
      });
      expect(joined.member.name).toBe("builder");
      expect(joined.member.state).toBe("working");
      expect(joined.member.threadLink).toBe("t3-thread://v2/ws/thr-builder");
      expect(joined.briefPost?.seq).toBe(1);
      expect(joined.briefPost?.agent).toBe("alpha");

      const memberEvt = await sse.waitFor(
        (m) =>
          m.event === "member_updated" &&
          (m.data.data as { member?: { name?: string } }).member?.name === "builder",
      );
      expect(memberEvt.data.sessionId).toBe("sse-session");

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

      const postRes = await client.createPost("sse-session", {
        agent: "alpha",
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

      const postsRes = await client.readPosts("sse-session", {
        since: 1,
        agent: "builder",
      });
      expect(postsRes.posts).toHaveLength(1);
      expect(postsRes.posts[0].seq).toBe(2);

      const patched = await client.updateMember("sse-session", "builder", {
        state: "done",
      });
      expect(patched.member.state).toBe("done");

      await expect(client.getSession("missing-session")).rejects.toMatchObject({
        name: "PackHubError",
        statusCode: 404,
      } satisfies Partial<PackHubError>);
    } finally {
      await sse.close();
    }
  });

  it("executes all 6 MCP tools end-to-end with alpha defaults and strict schema checks", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "t3-pack-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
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
        expect(tool.description ?? "").not.toMatch(DASH_OR_CURLY_RE);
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

      // Strict MCP schema rejects unknown keys
      const extraToolRes = await mcpClient.callTool({
        name: "pack_session",
        arguments: { action: "list", extraUnknownKey: true },
      });
      expect(extraToolRes.isError).toBe(true);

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

      // 2. pack_join with alpha defaults & threadLink
      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          name: "alpha",
          role: "alpha",
          provider: "claude",
          model: "claude-opus-4",
          threadId: "thread-alpha-1",
          threadLink: "t3-thread://v2/ws/thread-alpha-1",
        },
      });
      const joinBuilder = parseToolJson<{
        member: { name: string; state: string; channels: string[]; threadLink?: string };
        briefPost?: { seq: number; kind: string; agent: string };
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
            threadLink: "[builder](t3-thread://v2/ws/thread-builder-2)",
            channels: ["core"],
            brief: "Build core package and notify @alpha.",
          },
        }),
      );
      expect(joinBuilder.member.state).toBe("working");
      expect(joinBuilder.member.threadLink).toBe("t3-thread://v2/ws/thread-builder-2");
      expect(joinBuilder.member.channels).toEqual(["main", "core"]);
      expect(joinBuilder.briefPost?.seq).toBe(1);
      expect(joinBuilder.briefPost?.kind).toBe("brief");
      expect(joinBuilder.briefPost?.agent).toBe("alpha");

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
        channel: { name: string; createdBy: string };
        channels: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: {
            op: "create",
            channel: "qa",
            topic: "Test verification",
          },
        }),
      );
      expect(chCreated.channel.name).toBe("qa");
      expect(chCreated.channel.createdBy).toBe("alpha");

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

      // 4. pack_post -> wakeTargets + wakeup_hint + screenshot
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

      const broadcastRes = parseToolJson<{
        wakeTargets: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: { agent: "alpha", text: "@all wrapping up" },
        }),
      );
      expect(broadcastRes.wakeTargets.map((w) => w.name)).toEqual(["verifier"]);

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
