import { execFileSync, spawn } from "node:child_process";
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

import { PackHubClient, PackHubError, checkHubHealth, ensureHubRunning } from "../src/client.js";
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-hub-test-"));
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
    expect(uiRes.headers.get("x-frame-options")).toBeNull();
    expect(uiRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    const csp = uiRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-ancestors 'self' http://127.0.0.1:* http://localhost:* app: t3code:");
    expect(uiRes.headers.get("access-control-allow-origin")).toBeNull();

    const apiRes = await fetch(`${hub.url}/api/sessions`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("cache-control")).toBe("no-store");
    expect(apiRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(apiRes.headers.get("access-control-allow-origin")).toBeNull();

    const healthRes = await fetch(`${hub.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    const healthBody = (await healthRes.json()) as { ok: boolean; version: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.version).toBe("0.2.0");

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

    // 5b. Oversized payload (> 256 KB) rejected (413 or abrupt socket close; never creates a session)
    const oversizedBody = JSON.stringify({ title: "Oversized_" + "x".repeat(260 * 1024) });
    let oversizedStatus: number | "reset" = "reset";
    try {
      const tooLarge = await rawHttpRequest({
        port: hub.port,
        method: "POST",
        path: "/api/sessions",
        headers: {
          Host: `127.0.0.1:${hub.port}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(oversizedBody)),
        },
        body: oversizedBody,
      });
      oversizedStatus = tooLarge.status;
    } catch {
      oversizedStatus = "reset";
    }
    expect([413, "reset"]).toContain(oversizedStatus);
    const sessionsAfterOversized = await client.listSessions();
    expect(sessionsAfterOversized.sessions.some((s) => s.title.startsWith("Oversized_"))).toBe(
      false,
    );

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

    // Extra/unknown fields rejected by strict Zod .strict() on v0.2 POST /members, PATCH /members/:name, and POST /posts
    const badJoinExtra = await fetch(`${hub.url}/api/sessions/sec-test/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "builder", owns: ["src/a.ts"], unknownJoinKey: true }),
    });
    expect(badJoinExtra.status).toBe(400);

    await client.joinMember("sec-test", { name: "builder", owns: ["src/a.ts"] });
    const badPatch = await fetch(`${hub.url}/api/sessions/sec-test/members/builder`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "waiting", owns: ["src/b.ts"], __proto_extra__: 1 }),
    });
    expect(badPatch.status).toBe(400);

    const badPostExtra = await fetch(`${hub.url}/api/sessions/sec-test/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: "builder",
        text: "Testing strict schema",
        files: ["src/a.ts"],
        nextState: "waiting",
        sneakyField: "nope",
      }),
    });
    expect(badPostExtra.status).toBe(400);
    // Opaque error body: never leaks stack traces
    const badPostBody = await badPostExtra.text();
    expect(badPostBody).not.toContain("at ");
    expect(badPostBody).not.toContain("node_modules");

    // 8. GET /api/sessions/:id/posts with v0.2 query params + digest=1 is strictly read-only (never mutates lastReadSeq)
    await client.createPost("sec-test", { agent: "alpha", text: "[decision] Freeze API for @builder" });
    await client.createPost("sec-test", { agent: "alpha", text: "General update on main" });
    const rawGetPosts = await fetch(
      `${hub.url}/api/sessions/sec-test/posts?forAgent=builder&unreadOnly=true&mentionsOnly=true&kind=decision&digest=1`,
    );
    expect(rawGetPosts.status).toBe(200);
    const filteredJson = (await rawGetPosts.json()) as {
      posts: Array<{ seq: number; kind: string }>;
      head: number;
      digest?: { head: number; unreadCount: number };
    };
    expect(filteredJson.posts.map((p) => p.seq)).toEqual([1]);
    expect(filteredJson.posts[0].kind).toBe("decision");
    expect(filteredJson.digest?.head).toBe(2);
    expect(filteredJson.digest?.unreadCount).toBe(2);
    const afterRawGet = await client.getSession("sec-test");
    expect(afterRawGet.session.members.builder.lastReadSeq).toBe(0);

    // 8b. Prototype-polluting member/channel payloads rejected or 404 (never mutate Object.prototype)
    const protoChan = await fetch(`${hub.url}/api/sessions/sec-test/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "archive", channel: "constructor" }),
    });
    expect(protoChan.status).toBe(400);
    expect((Object as unknown as Record<string, unknown>).archived).toBeUndefined();

    const protoMemberJoin = await fetch(`${hub.url}/api/sessions/sec-test/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "__proto__" }),
    });
    expect(protoMemberJoin.status).toBe(400);

    const toStringPatch = await fetch(`${hub.url}/api/sessions/sec-test/members/toString`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "waiting" }),
    });
    expect(toStringPatch.status).toBe(404);
    expect((Object.prototype.toString as unknown as Record<string, unknown>).state).toBeUndefined();

    // 8c. POST /posts/read rejects unknown keys (400) and wrong Content-Type (415)
    const badReadExtra = await fetch(`${hub.url}/api/sessions/sec-test/posts/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "builder", sneaky: true }),
    });
    expect(badReadExtra.status).toBe(400);

    // Client readPosts advances lastReadSeq cleanly in a single POST /posts/read RTT
    const readWithDigest = await client.readPosts("sec-test", { agent: "builder", digest: true });
    expect(readWithDigest.digest?.unreadCount).toBe(0);
    const afterClientRead = await client.getSession("sec-test");
    expect(afterClientRead.session.members.builder.lastReadSeq).toBe(2);
  });

  it("serves read-only 4-view UI with animated pixel wolves, zero innerHTML, and passes $unslop checks", async () => {
    expect(fs.existsSync(hub.hubFilePath)).toBe(true);

    const htmlRes = await fetch(`${hub.url}/`);
    expect(htmlRes.status).toBe(200);
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain("<title>Pack</title>");
    expect(htmlText).toContain("Overview");
    expect(htmlText).toContain("Kanban");
    expect(htmlText).toContain("Board");
    expect(htmlText).toContain("Members");
    expect(htmlText).toContain("Graph");
    expect(htmlText).toContain('src="/wolves.js"');
    expect(htmlText).toContain('src="/graph.js"');
    expect(htmlText).toContain('src="/kanban.js"');
    expect(htmlText).toContain('src="/app.js"');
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

    // Verify /wolves.js and /graph.js served with 200, application/javascript; charset=utf-8, and strict SECURITY_HEADERS / CSP
    const wolvesRes = await fetch(`${hub.url}/wolves.js`);
    expect(wolvesRes.status).toBe(200);
    expect(wolvesRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(wolvesRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(wolvesRes.headers.get("x-frame-options")).toBeNull();
    expect(wolvesRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(wolvesRes.headers.get("content-security-policy")).toContain("script-src 'self'");
    const wolvesText = await wolvesRes.text();
    expect(wolvesText).toContain("window.PackWolves");
    expect(wolvesText).toContain("0 0 64 48");
    expect(wolvesText).toContain("crispEdges");
    for (const pose of ["working", "waiting", "done", "blocked", "dismissed"]) {
      expect(wolvesText, `wolves.js should support pose ${pose}`).toContain(pose);
    }

    // Execute wolves.js in VM to verify pose mapping (working=howling, waiting=standing, done=sleeping, dismissed=greyed sleeping) and emblem head
    type SvgStub = {
      tag: string;
      attrs: Record<string, string>;
      children: SvgStub[];
      textContent: string;
      firstChild: SvgStub | null;
      setAttribute: (k: string, v: string) => void;
      getAttribute: (k: string) => string | undefined;
      removeAttribute: (k: string) => void;
      appendChild: (c: SvgStub) => SvgStub;
      append: (...cs: SvgStub[]) => void;
      insertBefore: (c: SvgStub, ref: SvgStub | null) => SvgStub;
      cloneNode: (deep?: boolean) => SvgStub;
    };
    const makeSvgStub = (tag: string): SvgStub => {
      const node: SvgStub = {
        tag,
        attrs: {},
        children: [],
        textContent: "",
        get firstChild() { return this.children[0] ?? null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        removeAttribute(k) { delete this.attrs[k]; },
        appendChild(c) { this.children.push(c); return c; },
        append(...cs) { this.children.push(...cs); },
        insertBefore(c, ref) {
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, c); else this.children.unshift(c);
          return c;
        },
        cloneNode(deep = false) {
          const copy = makeSvgStub(this.tag);
          copy.attrs = { ...this.attrs };
          copy.textContent = this.textContent;
          if (deep) copy.children = this.children.map((ch) => ch.cloneNode(true));
          return copy;
        },
      };
      return node;
    };
    const wolvesSandbox: Record<string, unknown> = {
      window: { matchMedia: () => ({ matches: false }) },
      document: { createElementNS: (_ns: string, tag: string) => makeSvgStub(tag) },
    };
    vm.runInNewContext(wolvesText, wolvesSandbox);
    const packWolves = (wolvesSandbox.window as {
      PackWolves: {
        createWolfSvg: (n: string, r: string, s: string, w?: number, h?: number) => SvgStub;
        createEmblemSvg: (size?: number) => SvgStub;
      };
    }).PackWolves;
    const minRectY = (g: SvgStub) => Math.min(...g.children.filter((c) => c.tag === "rect").map((c) => Number(c.attrs.y)));
    const groupByClass = (svg: SvgStub, cls: string) => svg.children.find((c) => c.tag === "g" && (c.attrs.class || "").includes(cls));

    const workingSvg = packWolves.createWolfSvg("scout", "author", "working");
    expect(groupByClass(workingSvg, "wolf-frame-a")).toBeDefined();
    expect(groupByClass(workingSvg, "wave-1")).toBeDefined();

    const waitingSvg = packWolves.createWolfSvg("scout", "author", "waiting");
    const waitingBody = groupByClass(waitingSvg, "wolf-waiting-body")!;
    expect(waitingBody).toBeDefined();
    expect(minRectY(waitingBody)).toBe(4); // standing wolf ears start at row 4
    expect(groupByClass(waitingSvg, "wolf-breath-a")).toBeUndefined();

    const doneSvg = packWolves.createWolfSvg("scout", "author", "done");
    const doneBody = groupByClass(doneSvg, "wolf-breath-a")!;
    expect(doneBody).toBeDefined();
    expect(minRectY(doneBody)).toBe(15); // sleeping wolf starts at row 15
    expect(groupByClass(doneSvg, "wolf-crest-glint")).toBeDefined();

    const dismissedSvg = packWolves.createWolfSvg("scout", "author", "dismissed");
    const dismissedBody = groupByClass(dismissedSvg, "wolf-dismissed-body")!;
    expect(dismissedBody).toBeDefined();
    expect(dismissedSvg.attrs.class).toContain("wolf-dismissed");
    expect(minRectY(dismissedBody)).toBe(15); // same sleeping silhouette as done
    const rectGeom = (g: SvgStub) => g.children.filter((c) => c.tag === "rect").map((r) => `${r.attrs.x},${r.attrs.y},${r.attrs.width}`);
    const rectFills = (g: SvgStub) => new Set(g.children.filter((c) => c.tag === "rect").map((r) => r.attrs.fill));
    expect(rectGeom(dismissedBody)).toEqual(rectGeom(doneBody));
    expect(rectFills(dismissedBody)).not.toEqual(rectFills(doneBody));

    const emblemSvg = packWolves.createEmblemSvg(22);
    const emblemHead = emblemSvg.children.find((c) => c.tag === "g");
    expect(emblemHead?.children.length).toBeGreaterThan(20);

    const graphRes = await fetch(`${hub.url}/graph.js`);
    expect(graphRes.status).toBe(200);
    expect(graphRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(graphRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(graphRes.headers.get("x-frame-options")).toBeNull();
    expect(graphRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(graphRes.headers.get("content-security-policy")).toContain("script-src 'self'");
    const graphText = await graphRes.text();
    expect(graphText).toContain("window.PackGraph");
    expect(graphText).toContain("replay-banner");
    expect(graphText).toContain("Jump to Board");
    expect(graphText).toContain('"Pack"');
    expect(graphText).toContain('"Mentions"');
    expect(graphText).toContain('"range"');
    expect(graphText).toContain("Hide inactive");
    expect(graphText).toContain("Expand @all");
    expect(graphText).toContain("Message just sent");
    expect(graphText).toContain("Waiting on");
    expect(graphText).toContain("Handoffs");
    expect(graphText).toContain("Blockers");
    expect(graphText).toContain("zoom-controls");
    expect(graphText).toContain("panX");
    expect(graphText).toContain("panY");
    expect(graphText).toContain('"Fit"');

    // Verify /kanban.js served with 200, application/javascript; charset=utf-8, and strict SECURITY_HEADERS / CSP
    const kanbanRes = await fetch(`${hub.url}/kanban.js`);
    expect(kanbanRes.status).toBe(200);
    expect(kanbanRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(kanbanRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(kanbanRes.headers.get("x-frame-options")).toBeNull();
    expect(kanbanRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(kanbanRes.headers.get("content-security-policy")).toContain("script-src 'self'");
    const kanbanText = await kanbanRes.text();
    expect(kanbanText).toContain("window.PackKanban");
    expect(kanbanText).toContain("renderKanban");
    expect(kanbanText).toContain("summarizeTasks");
    expect(kanbanText).not.toMatch(/\b(POST|PATCH|DELETE)\b/);

    // Execute kanban.js in VM to verify syntax and PackKanban.summarizeTasks + renderKanban behavior
    type StubNode = {
      tag: string;
      className: string;
      text: string;
      attrs: Record<string, string>;
      children: StubNode[];
      value: string;
      classList: { contains: (c: string) => boolean; toggle: (c: string, on?: boolean) => void };
      appendChild: (c: StubNode) => StubNode;
      append: (...cs: StubNode[]) => void;
      replaceChildren: (...cs: StubNode[]) => void;
      setAttribute: (k: string, v: string) => void;
      addEventListener: () => void;
      scrollIntoView: () => void;
    };
    const makeNode = (tag: string, cls = "", text = "", attrs: Record<string, string> = {}): StubNode => {
      const classes = new Set(cls.split(/\s+/).filter(Boolean));
      const node: StubNode = {
        tag,
        className: cls,
        text,
        attrs: { ...attrs },
        children: [],
        value: attrs.value ?? "",
        classList: {
          contains: (c: string) => classes.has(c),
          toggle: (c: string, on?: boolean) => {
            if (on === undefined ? !classes.has(c) : on) classes.add(c);
            else classes.delete(c);
            node.className = [...classes].join(" ");
          },
        },
        appendChild(c: StubNode) { this.children.push(c); return c; },
        append(...cs: StubNode[]) { this.children.push(...cs); },
        replaceChildren(...cs: StubNode[]) { this.children = [...cs]; },
        setAttribute(k: string, v: string) { this.attrs[k] = v; },
        addEventListener() { /* noop */ },
        scrollIntoView() { /* noop */ },
      };
      return node;
    };
    const kanbanSandbox: Record<string, unknown> = {
      window: {},
      document: {
        createTextNode: (t: string) => makeNode("#text", "", String(t)),
      },
      requestAnimationFrame: (fn: () => void) => fn(),
    };
    vm.runInNewContext(kanbanText, kanbanSandbox);
    const packKanban = (kanbanSandbox.window as {
      PackKanban: {
        summarizeTasks: (tasks: unknown[]) => {
          total: number;
          counts: Record<string, number>;
          readyIds: string[];
          blockedIds: string[];
        };
        renderKanban: (container: StubNode, ctx: Record<string, unknown>) => void;
      };
    }).PackKanban;
    expect(typeof packKanban.summarizeTasks).toBe("function");
    expect(typeof packKanban.renderKanban).toBe("function");
    const sampleTasks = [
      { id: "T1", title: "Setup", status: "todo", assignees: ["alice", "bob"], workstream: "core" },
      { id: "T2", title: "Blocked card", status: "todo", assignees: ["bob"], blockedBy: ["T1"], reviewers: ["carol"], owns: ["src/a.ts"], lastPostSeq: 2 },
      { id: "T3", title: "Finished", status: "done", assignees: ["alice"] },
    ];
    const kSummary = packKanban.summarizeTasks(sampleTasks);
    expect(kSummary.total).toBe(3);
    expect(kSummary.readyIds).toEqual(["T1"]);
    expect(kSummary.blockedIds).toEqual(["T2"]);
    expect(kSummary.counts.done).toBe(1);
    const rootContainer = makeNode("div", "kb-root");
    packKanban.renderKanban(rootContainer, {
      el: (tag: string, cls?: string, text?: string | null, attrs?: Record<string, string>) =>
        makeNode(tag, cls ?? "", text ?? "", attrs ?? {}),
      session: { tasks: sampleTasks },
      state: {
        kanbanQuery: "",
        kanbanMember: "all",
        kanbanWorkstream: "all",
        kanbanReadyOnly: false,
        flashTaskId: "T2",
        selectedMember: null,
      },
      membersMap: new Map([
        ["alice", { name: "alice", role: "author", state: "working" }],
        ["bob", { name: "bob", role: "author", state: "waiting" }],
      ]),
      blockedSet: new Set(),
      isRetired: () => false,
      normState: (s: string) => s || "working",
      displayName: (n: string) => n,
      createWolfSvg: () => makeNode("svg", "wolf"),
      createSearchSvg: () => makeNode("svg", "search"),
      truncate: (s: string) => s,
      formatRelative: () => "1m ago",
      toggleMember: () => {},
      jumpToTask: () => {},
      jumpToPost: () => {},
    });
    expect(rootContainer.children.length).toBe(2); // toolbar + board
    expect(rootContainer.children[1].children.length).toBe(5); // 5 Kanban columns

    const jsRes = await fetch(`${hub.url}/app.js`);
    expect(jsRes.status).toBe(200);
    const jsText = await jsRes.text();
    // A late report must not replace a newer one or clear the current view during fetch.
    const pending: Array<(value: unknown) => void> = [];
    const session = { id: "health", members: [{name:"old"}], posts: [{agent:"old",seq:1}] };
    const renderHealth = vm.runInNewContext(
      jsText.slice(jsText.indexOf("  let healthRequest"), jsText.indexOf("  function renderView(")) + "\nrenderHealth",
      {
        el: makeNode, statCell: () => makeNode("div"), state: {session},
        apiGet: () => new Promise(resolve => pending.push(resolve)),
        getMembers: () => session.members, getPosts: () => session.posts,
      },
    );
    const root = Object.assign(makeNode("div"), {isConnected:true});
    const original = makeNode("div");
    root.append(original);
    const first = renderHealth(root,session);
    const second = renderHealth(root,session);
    expect(root.children[0]).toBe(original);
    const report = { sessionId:"health", issues:["check is todo"], warnings:["test"], reviews:[],
      history:[], outstanding:[], dependencies:[], criticalPath:[] };
    pending[1](report);
    await second;
    const current = root.children[0];
    const attention = current.children[1];
    expect(attention.children[1].children[0].tag).toBe("span");
    expect(attention.children[2].children[0].tag).toBe("button");
    expect(current.children.at(-1)?.children[1].children[0].text).toBe("Unknown");
    pending[0](report);
    await first;
    expect(root.children[0]).toBe(current);


    expect(jsText).toContain("EventSource");
    expect(jsText).toContain("/api/sessions");
    expect(jsText).toContain("session_updated");
    expect(jsText).toContain("toT3CodeDeepLink");
    expect(jsText).toContain("t3-thread:\\/\\/v2\\/");
    expect(jsText).toContain("t3code:\\/\\/threads\\/");
    expect(jsText).toContain("`t3code://threads/${envId}/${encodedThreadId}`");
    // Execute actual toT3CodeDeepLink from app.js against real %3A links & dangerous encodings
    const helperMatch = jsText.match(
      /const T3_THREAD_RE[\s\S]*?const UNSAFE_PCT_RE[^\n]+\n/,
    );
    const fnMatch = jsText.match(/function toT3CodeDeepLink\(raw\) \{[\s\S]*?\n  \}/);
    expect(helperMatch && fnMatch).toBeTruthy();
    const toT3CodeDeepLink = vm.runInNewContext(
      `${helperMatch![0]}\n${fnMatch![0]}\ntoT3CodeDeepLink;`,
    ) as (raw: unknown) => string | null;
    const delegatedDeepLink = toT3CodeDeepLink(
      "t3-thread://v2/env-local/thread:delegated-task:command%3Amcp%3A5970d649",
    );
    expect(delegatedDeepLink).toBe(
      "t3code://threads/env-local/thread%3Adelegated-task%3Acommand%253Amcp%253A5970d649",
    );
    // One decodeURIComponent by T3 Code's URL/route parser recovers the exact literal threadId
    expect(decodeURIComponent(delegatedDeepLink!.split("/")[4]!)).toBe(
      "thread:delegated-task:command%3Amcp%3A5970d649",
    );
    // Idempotent when already encoded, and also encodes raw delegated IDs passed with t3code://
    expect(toT3CodeDeepLink(delegatedDeepLink)).toBe(delegatedDeepLink);
    expect(
      toT3CodeDeepLink(
        "t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649",
      ),
    ).toBe(delegatedDeepLink);
    expect(
      toT3CodeDeepLink("t3-thread://v2/env-local/97a5c903-c832-4ade-8f28-eca608a4be88"),
    ).toBe("t3code://threads/env-local/97a5c903-c832-4ade-8f28-eca608a4be88");
    expect(
      toT3CodeDeepLink("t3-thread://v2/env-local/thread:subagent:e7e58af1e05d3eab"),
    ).toBe("t3code://threads/env-local/thread%3Asubagent%3Ae7e58af1e05d3eab");
    for (const bad of [
      "javascript:alert(1)",
      "t3-thread://v2/env/bad%00null",
      "t3-thread://v2/env/%2e%2e",
      "t3code://threads/env/%2E%2E",
      "t3code://threads/env/%252e%252e",
      "t3code://threads/env/a%252fb",
      "t3code://threads/env/a%255cb",
      "t3code://threads/env/bad%2500null",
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
    // Strict DOM safety across ALL src/ui/* files (index.html, app.js, wolves.js, graph.js, kanban.js)
    for (const uiFile of ["index.html", "app.js", "wolves.js", "graph.js", "kanban.js"]) {
      const uiContent = fs.readFileSync(path.join(REPO_ROOT, "src", "ui", uiFile), "utf8");
      expect(uiContent, `${uiFile} must not use innerHTML`).not.toContain("innerHTML");
      expect(uiContent, `${uiFile} must not use outerHTML`).not.toContain("outerHTML");
      expect(uiContent, `${uiFile} must not use insertAdjacentHTML`).not.toContain(
        "insertAdjacentHTML",
      );
      expect(uiContent, `${uiFile} must not use document.write`).not.toContain("document.write");
      expect(uiContent, `${uiFile} must not use eval(`).not.toMatch(/\beval\s*\(/);
      expect(uiContent, `${uiFile} must have no legacy jargon`).not.toMatch(LEGACY_JARGON_RE);
      expect(uiContent, `${uiFile} must have no em/en dashes or curly quotes`).not.toMatch(
        DASH_OR_CURLY_RE,
      );
      expect(uiContent, `${uiFile} must have no banned AI buzzwords`).not.toMatch(
        BANNED_UNSLOP_WORDS_RE,
      );
      if (uiFile.endsWith(".js")) {
        expect(uiContent, `${uiFile} must not mutate .style.`).not.toContain(".style.");
        expect(uiContent, `${uiFile} must not set inline style attr`).not.toMatch(
          /setAttribute\s*\(\s*["']style["']/,
        );
      }
    }
    expect(jsText).not.toContain("POST");
    expect(jsText).not.toMatch(/\b(PATCH|DELETE)\b/);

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
      if (rel === "README.md") expect(docText).toContain("t3-thread://v2/");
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

  it("executes all 7 MCP tools end-to-end with alpha defaults and strict schema checks", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "pack-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const { tools } = await mcpClient.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "pack_channel",
        "pack_checkpoint",
        "pack_context",
        "pack_dispatch",
        "pack_handoff",
        "pack_join",
        "pack_post",
        "pack_read",
        "pack_reconcile",
        "pack_session",
        "pack_status",
        "pack_task",
        "pack_tool",
        "pack_verify",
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
        previewTarget: { kind: string; port: number; protocol: string; path: string };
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
      expect(createRes.previewTarget).toEqual({
        kind: "environment-port",
        port: hub.port,
        protocol: "http",
        path: `/?session=${encodeURIComponent(sessionId)}`,
      });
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
            sessionId,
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
          arguments: { sessionId, action: "title", title: "MCP E2E Session v2" },
        }),
      );
      expect(retitleRes.session.title).toBe("MCP E2E Session v2");

      // 2. pack_join with alpha defaults & threadLink
      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          sessionId,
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
            sessionId,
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
          sessionId,
          name: "verifier",
          role: "verifier",
          provider: "codex",
          model: "o3",
          threadId: "thread-verifier-3",
        },
      });
      await mcpClient.callTool({
        name: "pack_status",
        arguments: { sessionId, action: "set_state", name: "verifier", state: "waiting" },
      });

      // 3. pack_channel
      const chCreated = parseToolJson<{
        channel: { name: string; createdBy: string };
        channels: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: {
            sessionId,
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
        arguments: { sessionId, op: "subscribe", channel: "qa", member: "builder" },
      });

      const chList = parseToolJson<{ channels: Array<{ name: string }> }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: { sessionId, op: "list" },
        }),
      );
      expect(chList.channels.map((c) => c.name)).toContain("qa");

      // 4. pack_post -> wakeTargets + slim wakeup_hint + screenshot + omits echoed post.text + compact JSON
      const rawPostResult = await mcpClient.callTool({
        name: "pack_post",
        arguments: {
          sessionId,
          agent: "builder",
          text: "@verifier [done] Ready for testing.\nScreenshot: /shots/ui.png | Board UI",
        },
      });
      const rawPostText = (rawPostResult.content as Array<{ text?: string }>)[0]?.text ?? "";
      expect(rawPostText).not.toContain("\n  ");
      const postRes = parseToolJson<{
        post: {
          seq: number;
          kind: string;
          text?: string;
          screenshot?: { path: string; caption: string };
        };
        head: number;
        wakeTargets: Array<{ name: string; threadId?: string }>;
        wakeup_hint: string;
      }>(rawPostResult);
      expect(postRes.post.seq).toBe(2);
      expect(postRes.post.kind).toBe("done");
      expect(postRes.post.text).toBeUndefined();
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
          arguments: { sessionId, since: 0, agent: "verifier" },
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
          arguments: { sessionId, action: "get" },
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
          arguments: { sessionId, action: "set_state", name: "builder", state: "waiting" },
        }),
      );
      expect(setState.updatedMember.state).toBe("waiting");
      expect(setState.states.builder).toBe("waiting");

      await mcpClient.callTool({
        name: "pack_status",
        arguments: { sessionId, action: "dismiss", name: "builder" },
      });

      const broadcastRes = parseToolJson<{
        wakeTargets: Array<{ name: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: { sessionId, agent: "alpha", text: "@all wrapping up" },
        }),
      );
      expect(broadcastRes.wakeTargets.map((w) => w.name)).toEqual(["verifier"]);

      const archived = parseToolJson<{ channel: { archived: boolean } }>(
        await mcpClient.callTool({
          name: "pack_channel",
          arguments: { sessionId, op: "archive", channel: "qa" },
        }),
      );
      expect(archived.channel.archived).toBe(true);

      const closed = parseToolJson<{ session: { status: string } }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: { sessionId, action: "close" },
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
      name: "pack-stdio-smoke",
      version: "1.0.0",
    });

    await stdioClient.connect(transport);
    try {
      const { tools } = await stdioClient.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "pack_channel",
        "pack_checkpoint",
        "pack_context",
        "pack_dispatch",
        "pack_handoff",
        "pack_join",
        "pack_post",
        "pack_read",
        "pack_reconcile",
        "pack_session",
        "pack_status",
        "pack_task",
        "pack_tool",
        "pack_verify",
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

      const status = parseToolJson<{
        sessionId: string;
        title: string;
        activeBlockers: unknown[];
        decisions: unknown[];
        ownershipMap: Record<string, string[]>;
      }>(
        await stdioClient.callTool({
          name: "pack_status",
          arguments: { sessionId: created.session.id, action: "get" },
        }),
      );
      expect(status.sessionId).toBe(created.session.id);
      expect(status.title).toBe("Stdio Smoke Session");
      expect(status.activeBlockers).toEqual([]);
      expect(status.decisions).toEqual([]);
      expect(status.ownershipMap).toEqual({});
    } finally {
      await stdioClient.close();
    }
  });

  it("supports v0.2 MCP workflow end-to-end (owns conflicts, structured handoffs, nextState, delta wakeup_hint, smart pack_read + digest, pack_status intelligence)", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "pack-v02-client", version: "0.2.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const created = parseToolJson<{ session: { id: string } }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: {
            action: "create",
            title: "v0.2 Protocol E2E",
            goalTitle: "Verify v0.2 features",
          },
        }),
      );
      const sessionId = created.session.id;

      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          sessionId,
          name: "alpha",
          role: "alpha",
          provider: "claude",
          model: "claude-opus-5-5",
          threadId: "thr-alpha",
        },
      });

      // Join core-builder with owns
      const joinCore = parseToolJson<{
        member: { name: string; owns?: string[] };
        ownershipConflicts?: Array<{ member: string; path: string; conflictingPath: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_join",
          arguments: {
            sessionId,
            name: "core-builder",
            role: "author",
            provider: "gemini",
            model: "gemini-4-neon",
            threadId: "thr-core",
            owns: ["src/store.ts", "src/ui/"],
          },
        }),
      );
      expect(joinCore.member.owns).toEqual(["src/store.ts", "src/ui"]);
      expect(joinCore.ownershipConflicts).toBeUndefined();

      // Join overlapping ui-builder -> returns ownershipConflicts
      const joinUi = parseToolJson<{
        member: { name: string; owns?: string[] };
        ownershipConflicts?: Array<{ member: string; path: string; conflictingPath: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_join",
          arguments: {
            sessionId,
            name: "ui-builder",
            role: "author",
            provider: "claude",
            model: "claude-opus-5-5",
            threadId: "thr-ui",
            owns: ["src/ui/graph.js"],
          },
        }),
      );
      expect(joinUi.ownershipConflicts).toEqual([
        { member: "core-builder", path: "src/ui/graph.js", conflictingPath: "src/ui" },
      ]);

      // Join verifier (set to waiting so wakeup_hint emits mode: "auto")
      await mcpClient.callTool({
        name: "pack_join",
        arguments: {
          sessionId,
          name: "verifier",
          role: "verifier",
          provider: "gemini",
          model: "gemini-4-neon",
          threadId: "thr-verifier",
          owns: ["tests/store.test.ts"],
        },
      });
      await mcpClient.callTool({
        name: "pack_status",
        arguments: { sessionId, action: "set_state", name: "verifier", state: "waiting" },
      });

      // 1. Alpha publishes a [decision] with contracts
      const decisionPost = parseToolJson<{
        post: { seq: number; kind: string; contracts?: string[] };
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: {
            sessionId,
            agent: "alpha",
            text: "[decision] Freeze v0.2 handoff contract",
            contracts: ["Post.files?: string[]", "Post.checks?: string[]"],
          },
        }),
      );
      expect(decisionPost.post.seq).toBe(1);
      expect(decisionPost.post.kind).toBe("decision");

      // Verifier reads up to #1 so its lastReadSeq becomes 1
      await mcpClient.callTool({
        name: "pack_read",
        arguments: { sessionId, since: 0, agent: "verifier", compact: true },
      });

      // 2. ui-builder posts a [blocked] post with priority: "high"
      const blockerPost = parseToolJson<{
        post: { seq: number; kind: string; priority?: string };
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: {
            sessionId,
            agent: "ui-builder",
            text: "@alpha [blocked] Need PackWolves export signature",
            priority: "high",
          },
        }),
      );
      expect(blockerPost.post.seq).toBe(2);
      expect(blockerPost.post.kind).toBe("blocker");

      // 3. core-builder posts structured [done] handoff with files/checks/contracts/replyTo/nextState
      const handoff = parseToolJson<{
        post: {
          seq: number;
          kind: string;
          replyTo?: number;
          files?: string[];
          checks?: string[];
          contracts?: string[];
        };
        memberState?: string;
        wakeTargets: Array<{ name: string; lastReadSeq?: number; state?: string; unreadCount?: number }>;
        wakeup_hint: string;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: {
            sessionId,
            agent: "core-builder",
            text: "@verifier [done] Protocol upgraded. Note: `Expand @all` in code ticks does not broadcast.",
            replyTo: 1,
            files: ["src/store.ts", "src/mcp.ts"],
            checks: ["npm run typecheck: 0 errors"],
            contracts: ["pack_read supports compact + digest"],
            nextState: "done",
          },
        }),
      );
      expect(handoff.post.seq).toBe(3);
      expect(handoff.post.kind).toBe("done");
      // The poster sent these fields; the result does not echo them back.
      expect(Object.keys(handoff.post).sort()).toEqual(["channel", "kind", "seq"]);
      expect(handoff.memberState).toBe("done");
      expect(handoff.wakeTargets).toHaveLength(1);
      expect(handoff.wakeTargets[0]).toMatchObject({
        name: "verifier",
        lastReadSeq: 1,
        state: "waiting",
        unreadCount: 2,
      });
      // Delta wakeup_hint uses verifier's lastReadSeq (1) and compact: true, with mode: "auto" for waiting state
      expect(handoff.wakeup_hint).toContain("since: 1");
      expect(handoff.wakeup_hint).toContain("compact: true");
      expect(handoff.wakeup_hint).toContain('mode: "auto"');

      // 4. pack_status get reports activeBlockers, decisions, ownershipMap (excluding done core-builder)
      const status = parseToolJson<{
        states: Record<string, string>;
        activeBlockers: Array<{ seq: number; agent: string; priority?: string }>;
        decisions: Array<{ seq: number; contracts?: string[] }>;
        ownershipMap: Record<string, string[]>;
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { sessionId, action: "get" },
        }),
      );
      expect(status.states["core-builder"]).toBe("done");
      expect(status.activeBlockers).toHaveLength(1);
      expect(status.activeBlockers[0]).toMatchObject({
        seq: 2,
        agent: "ui-builder",
        priority: "high",
      });
      expect(status.decisions).toHaveLength(1);
      expect(status.decisions[0]).toMatchObject({
        seq: 1,
        contracts: ["Post.files?: string[]", "Post.checks?: string[]"],
      });
      expect(status.ownershipMap).toEqual({
        "ui-builder": ["src/ui/graph.js"],
        verifier: ["tests/store.test.ts"],
      });

      // 5. pack_read with unreadOnly, mentionsOnly, compact returns compact posts + digest
      const verifierRead = parseToolJson<{
        posts: Array<{
          seq: number;
          kind: string;
          files?: string[];
          broadcast?: boolean;
          channelMentions?: string[];
        }>;
        count: number;
        head: number;
        digest: {
          head: number;
          unreadCount: number;
          activeBlockers: Array<{ seq: number }>;
          pendingMentions: number[];
          memberStates: Record<string, string>;
        };
      }>(
        await mcpClient.callTool({
          name: "pack_read",
          arguments: {
            sessionId,
            agent: "verifier",
            unreadOnly: true,
            mentionsOnly: true,
            compact: true,
          },
        }),
      );
      expect(verifierRead.count).toBe(1);
      expect(verifierRead.posts[0].seq).toBe(3);
      expect(verifierRead.posts[0].files).toEqual(["src/store.ts", "src/mcp.ts"]);
      // Compact post omits empty channelMentions and false broadcast
      expect(verifierRead.posts[0].broadcast).toBeUndefined();
      expect(verifierRead.posts[0].channelMentions).toBeUndefined();
      expect(verifierRead.digest.head).toBe(3);
      expect(verifierRead.digest.unreadCount).toBe(2);
      expect(verifierRead.digest.pendingMentions).toEqual([3]);
      expect(verifierRead.digest.activeBlockers.map((b) => b.seq)).toEqual([2]);
      expect(verifierRead.digest.memberStates["core-builder"]).toBe("done");

      // 6. Alpha resolves blocker #2 via replyTo: 2 -> activeBlockers becomes empty
      await mcpClient.callTool({
        name: "pack_post",
        arguments: {
          sessionId,
          agent: "alpha",
          text: "@ui-builder Export signature published in #1.",
          replyTo: 2,
        },
      });
      const statusAfterResolve = parseToolJson<{
        activeBlockers: Array<{ seq: number }>;
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { sessionId, action: "get" },
        }),
      );
      expect(statusAfterResolve.activeBlockers).toEqual([]);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });

  it("supports Hub REST /tasks endpoints, strict schema/security checks, and live SSE task_updated events", async () => {
    const created = await client.createSession({ id: "kanban-rest", title: "Kanban REST Test" });
    expect(created.session.id).toBe("kanban-rest");
    await client.joinMember("kanban-rest", { name: "alpha", role: "alpha" });
    await client.joinMember("kanban-rest", { name: "alice", role: "author" });
    await client.joinMember("kanban-rest", { name: "bob", role: "author" });

    const sse = new SseTestCollector();
    await sse.connect(`${hub.url}/api/events`);

    try {
      await sse.waitFor((m) => m.event === "snapshot");

      // Strict schema rejection on POST /tasks (unknown field -> 400)
      const badCreate = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Strict task", sneakyExtra: 123 }),
      });
      expect(badCreate.status).toBe(400);

      // Invalid taskId traversal rejected (400)
      for (const badPath of [
        "/api/sessions/kanban-rest/tasks/..%2Fevil",
        "/api/sessions/kanban-rest/tasks/bad%00id",
        "/api/sessions/kanban-rest/tasks/-bad-leading",
      ]) {
        const r = await rawHttpRequest({
          port: hub.port,
          path: badPath,
          headers: { Host: `127.0.0.1:${hub.port}` },
        });
        expect(r.status).toBe(400);
      }

      // Unsupported HTTP methods return 405
      const badMethodList = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks`, {
        method: "DELETE",
      });
      expect(badMethodList.status).toBe(405);
      const badMethodItem = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks/T1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "nope" }),
      });
      expect(badMethodItem.status).toBe(405);

      // Single POST /tasks -> 201 + SSE task_updated
      const singleRes = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Core API",
          assignees: ["alice"],
          workstream: "backend",
          priority: "high",
        }),
      });
      expect(singleRes.status).toBe(201);
      const singleBody = (await singleRes.json()) as {
        task: { id: string; title: string };
        boardUrl: string;
      };
      expect(singleBody.task.id).toBe("T1");
      expect(singleBody.boardUrl).toContain("/?session=kanban-rest");

      const createEvt = await sse.waitFor(
        (m) =>
          m.event === "task_updated" &&
          m.data.sessionId === "kanban-rest" &&
          (m.data.data as { task?: { id?: string } }).task?.id === "T1",
      );
      expect((createEvt.data.data as { summary: { total: number } }).summary.total).toBe(1);

      // Batch POST /tasks -> 201 + SSE task_updated
      const batchRes = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            { id: "T2", title: "UI Wiring", blockedBy: ["T1"], workstream: "ui" },
            { id: "T3", title: "E2E Tests", blockedBy: ["T2"], workstream: "qa" },
          ],
        }),
      });
      expect(batchRes.status).toBe(201);
      const batchBody = (await batchRes.json()) as { created: Array<{ id: string }> };
      expect(batchBody.created.map((t) => t.id)).toEqual(["T2", "T3"]);

      const batchEvt = await sse.waitFor(
        (m) =>
          m.event === "task_updated" &&
          m.data.sessionId === "kanban-rest" &&
          (m.data.data as { tasks?: unknown[] }).tasks?.length === 3,
      );
      expect((batchEvt.data.data as { summary: { readyIds: string[] } }).summary.readyIds).toEqual([
        "T1",
      ]);

      // GET /tasks is read-only and supports query filters
      const listReady = await fetch(
        `${hub.url}/api/sessions/kanban-rest/tasks?readyOnly=true&assignee=alice`,
      );
      expect(listReady.status).toBe(200);
      const listReadyJson = (await listReady.json()) as {
        tasks: Array<{ id: string }>;
        unresolvedDepsById: Record<string, string[]>;
      };
      expect(listReadyJson.tasks.map((t) => t.id)).toEqual(["T1"]);
      expect(listReadyJson.unresolvedDepsById.T2).toEqual(["T1"]);

      // GET /tasks/:taskId
      const getT2 = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks/T2`);
      expect(getT2.status).toBe(200);
      const getT2Json = (await getT2.json()) as {
        task: { id: string };
        unresolvedDeps: string[];
        blocksIds: string[];
      };
      expect(getT2Json.unresolvedDeps).toEqual(["T1"]);
      expect(getT2Json.blocksIds).toEqual(["T3"]);

      // Strict PATCH /tasks/:taskId rejects unknown fields (400)
      const badPatch = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks/T1`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimBy: "bob", unexpected: true }),
      });
      expect(badPatch.status).toBe(400);

      // Valid PATCH /tasks/:taskId (multi-assignee claim) -> 200 + SSE task_updated
      const patchRes = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks/T1`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimBy: "bob" }),
      });
      expect(patchRes.status).toBe(200);
      const patchJson = (await patchRes.json()) as {
        task: { id: string; assignees: string[]; status: string };
      };
      expect(patchJson.task.assignees).toEqual(["alice", "bob"]);
      expect(patchJson.task.status).toBe("in_progress");

      await sse.waitFor(
        (m) =>
          m.event === "task_updated" &&
          (m.data.data as { task?: { id?: string; status?: string } }).task?.id === "T1" &&
          (m.data.data as { task?: { status?: string } }).task?.status === "in_progress",
      );

      // Atomic POST /posts with taskId + taskStatus: "done" -> emits SSE task_updated with unblockedTasks
      const atomicPost = await fetch(`${hub.url}/api/sessions/kanban-rest/posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: "alice",
          text: "@alpha [done] Core API landed",
          taskId: "T1",
          taskStatus: "done",
        }),
      });
      expect(atomicPost.status).toBe(201);
      const atomicJson = (await atomicPost.json()) as {
        updatedTask?: { id: string; status: string; lastPostSeq?: number };
        unblockedTasks?: Array<{ id: string }>;
      };
      expect(atomicJson.updatedTask).toMatchObject({ id: "T1", status: "done", lastPostSeq: 1 });
      expect(atomicJson.unblockedTasks?.map((t) => t.id)).toEqual(["T2"]);

      const postTaskEvt = await sse.waitFor(
        (m) =>
          m.event === "task_updated" &&
          (m.data.data as { task?: { id?: string; status?: string } }).task?.id === "T1" &&
          (m.data.data as { task?: { status?: string } }).task?.status === "done",
      );
      expect(
        (postTaskEvt.data.data as { unblockedTasks?: Array<{ id: string }> }).unblockedTasks?.map(
          (t) => t.id,
        ),
      ).toEqual(["T2"]);

      // DELETE /tasks/:taskId -> 200 + SSE task_updated with deletedId
      const delRes = await fetch(`${hub.url}/api/sessions/kanban-rest/tasks/T2`, {
        method: "DELETE",
      });
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as { deletedId: string; tasks: Array<{ id: string }> };
      expect(delJson.deletedId).toBe("T2");
      expect(delJson.tasks.map((t) => t.id)).toEqual(["T1", "T3"]);

      await sse.waitFor(
        (m) =>
          m.event === "task_updated" &&
          (m.data.data as { deletedId?: string }).deletedId === "T2",
      );
    } finally {
      await sse.close();
    }
  });

  it("executes full MCP pack_task workflow, atomic pack_post handoffs, pack_status/pack_read summaries, and CLI status output", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "pack-kanban-mcp-client", version: "0.2.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const created = parseToolJson<{ session: { id: string } }>(
        await mcpClient.callTool({
          name: "pack_session",
          arguments: { action: "create", title: "Kanban MCP E2E", goalTitle: "Ship Kanban" },
        }),
      );
      const sessionId = created.session.id;

      for (const member of [
        { name: "alpha", role: "alpha" },
        { name: "alice", role: "author", owns: ["src/a.ts"] },
        { name: "bob", role: "author", owns: ["src/b.ts"] },
        { name: "carol", role: "verifier" },
      ]) {
        await mcpClient.callTool({
          name: "pack_join",
          arguments: { sessionId, ...member },
        });
      }

      // 1. batch_create
      const batch = parseToolJson<{
        created: Array<{ id: string }>;
        summary: { total: number; readyIds: string[]; blockedIds: string[] };
      }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: {
            op: "batch_create",
            sessionId,
            items: [
              { id: "K1", title: "Backend schema", workstream: "core", priority: "high" },
              { id: "K2", title: "UI board", blockedBy: ["K1"], workstream: "ui" },
              { id: "K3", title: "Docs cleanup", blockedBy: ["K2"], workstream: "docs" },
            ],
          },
        }),
      );
      expect(batch.created.map((t) => t.id)).toEqual(["K1", "K2", "K3"]);
      expect(batch.summary.readyIds).toEqual(["K1"]);
      expect(batch.summary.blockedIds.sort()).toEqual(["K2", "K3"]);

      // 2. list with readyOnly
      const readyList = parseToolJson<{ tasks: Array<{ id: string }> }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "list", sessionId, readyOnly: true },
        }),
      );
      expect(readyList.tasks.map((t) => t.id)).toEqual(["K1"]);

      // 3. claim by single member, then multiple members
      const claimAlice = parseToolJson<{ task: { assignees: string[]; status: string } }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "claim", sessionId, taskId: "K1", member: "alice" },
        }),
      );
      expect(claimAlice.task.assignees).toEqual(["alice"]);
      expect(claimAlice.task.status).toBe("in_progress");

      const claimMulti = parseToolJson<{ task: { assignees: string[]; status: string } }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "claim", sessionId, taskId: "K1", members: ["bob", "carol"] },
        }),
      );
      expect(claimMulti.task.assignees).toEqual(["alice", "bob", "carol"]);

      // list filtered by assignee
      const bobList = parseToolJson<{ tasks: Array<{ id: string }> }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "list", sessionId, assignee: "bob" },
        }),
      );
      expect(bobList.tasks.map((t) => t.id)).toEqual(["K1"]);

      // 4. unclaim carol
      const unclaimCarol = parseToolJson<{ task: { assignees: string[]; status: string } }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "unclaim", sessionId, taskId: "K1", member: "carol" },
        }),
      );
      expect(unclaimCarol.task.assignees).toEqual(["alice", "bob"]);
      expect(unclaimCarol.task.status).toBe("in_progress");

      // 5. update with addAssignees / removeAssignees and cycle rejection
      const updatedAssignees = parseToolJson<{ task: { assignees: string[] } }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: {
            op: "update",
            sessionId,
            taskId: "K1",
            addAssignees: ["carol"],
            removeAssignees: ["bob"],
          },
        }),
      );
      expect(updatedAssignees.task.assignees).toEqual(["alice", "carol"]);

      const cycleRes = await mcpClient.callTool({
        name: "pack_task",
        arguments: { op: "update", sessionId, taskId: "K1", blockedBy: ["K3"] },
      });
      expect(cycleRes.isError).toBe(true);

      // 6. atomic pack_post with taskId + taskStatus: "done"
      const postDone = parseToolJson<{
        post: { seq: number; taskId?: string; taskStatus?: string };
        updatedTask?: { id: string; status: string; lastPostSeq?: number };
        unblockedTasks?: Array<{ id: string }>;
      }>(
        await mcpClient.callTool({
          name: "pack_post",
          arguments: {
            sessionId,
            agent: "alice",
            text: "@alpha [done] Completed K1 schema",
            taskId: "K1",
            taskStatus: "done",
          },
        }),
      );
      expect(postDone.updatedTask).toMatchObject({ id: "K1", status: "done", lastPostSeq: 1 });
      expect(postDone.unblockedTasks?.map((t) => t.id)).toEqual(["K2"]);

      // 7. pack_status defaults to compact:true (omits tasks), compact:false returns full tasks + taskSummary
      const compactStatus = parseToolJson<{
        tasks?: Array<{ id: string }>;
        taskSummary: { total: number; counts: Record<string, number>; readyIds: string[] };
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { sessionId, action: "get" },
        }),
      );
      expect(compactStatus.tasks).toBeUndefined();
      expect(compactStatus.taskSummary.total).toBe(3);

      const status = parseToolJson<{
        tasks: Array<{ id: string }>;
        taskSummary: { total: number; counts: Record<string, number>; readyIds: string[] };
      }>(
        await mcpClient.callTool({
          name: "pack_status",
          arguments: { sessionId, action: "get", compact: false },
        }),
      );
      expect(status.tasks.map((t) => t.id)).toEqual(["K1", "K2", "K3"]);
      expect(status.taskSummary.total).toBe(3);
      expect(status.taskSummary.counts.done).toBe(1);
      expect(status.taskSummary.readyIds).toEqual(["K2"]);

      // 8. pack_read compact returns digest.taskSummary + compact post taskId/taskStatus
      const compactRead = parseToolJson<{
        posts: Array<{ seq: number; taskId?: string; taskStatus?: string }>;
        digest: { taskSummary: { total: number; counts: Record<string, number>; readyIds: string[] } };
      }>(
        await mcpClient.callTool({
          name: "pack_read",
          arguments: { sessionId, since: 0, agent: "carol", compact: true },
        }),
      );
      expect(compactRead.posts[0]).toMatchObject({ seq: 1, taskId: "K1", taskStatus: "done" });
      expect(compactRead.digest.taskSummary.total).toBe(3);
      expect(compactRead.digest.taskSummary.counts.done).toBe(1);
      expect(compactRead.digest.taskSummary.readyIds).toEqual(["K2"]);

      // 9. get + delete
      const gotK2 = parseToolJson<{
        task: { id: string };
        unresolvedDeps: string[];
        blocksIds: string[];
      }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "get", sessionId, taskId: "K2" },
        }),
      );
      expect(gotK2.unresolvedDeps).toEqual([]);
      expect(gotK2.blocksIds).toEqual(["K3"]);

      const deletedK3 = parseToolJson<{ deletedId: string; summary: { total: number } }>(
        await mcpClient.callTool({
          name: "pack_task",
          arguments: { op: "delete", sessionId, taskId: "K3" },
        }),
      );
      expect(deletedK3.deletedId).toBe("K3");
      expect(deletedK3.summary.total).toBe(2);

      // 10. CLI status (text and --json) prints Kanban task summary / taskSummary
      const distCliPath = path.join(REPO_ROOT, "dist", "cli.js");
      expect(fs.existsSync(distCliPath)).toBe(true);

      const textOut = execFileSync(
        process.execPath,
        [distCliPath, "status", sessionId, "--data-dir", tempDir, "--port", String(hub.port)],
        { encoding: "utf8" },
      );
      expect(textOut).toContain("Tasks: 1/2 done");
      expect(textOut).toContain("Kanban Tasks (1/2 done;");
      expect(textOut).toContain("K1 [done] Backend schema");
      expect(textOut).toContain("K2 [todo] UI board");

      const jsonOut = execFileSync(
        process.execPath,
        [distCliPath, "status", sessionId, "--data-dir", tempDir, "--port", String(hub.port), "--json"],
        { encoding: "utf8" },
      );
      const parsedCli = JSON.parse(jsonOut) as {
        taskSummary: { total: number; counts: Record<string, number>; readyIds: string[] };
      };
      expect(parsedCli.taskSummary.total).toBe(2);
      expect(parsedCli.taskSummary.counts.done).toBe(1);
      expect(parsedCli.taskSummary.readyIds).toEqual(["K2"]);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });

  it("keeps MCP payloads lean for 30 workers and 30 tasks and rejects unknown or negative options", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "pack-scale-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);
    const call = (name: string, args: Record<string, unknown>) => mcpClient.callTool({ name, arguments: args });
    const json = async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = await call(name, args);
      expect(res.isError, `${name} ${JSON.stringify(args)}`).toBeFalsy();
      return parseToolJson<T>(res);
    };

    try {
      const sessionId: string = (await json("pack_session", { action: "create", title: "Scale MCP" })).session.id;
      await json("pack_join", { sessionId, name: "alpha", role: "alpha" });
      const pad = (n: number) => String(n).padStart(2, "0");
      const workers = Array.from({ length: 30 }, (_, i) => `worker-${pad(i + 1)}`);
      for (const [i, name] of workers.entries()) {
        await json("pack_join", { sessionId, name, brief: `Own src/w${pad(i + 1)}/`, owns: [`src/w${pad(i + 1)}/`] });
      }
      for (let d = 1; d <= 22; d++) {
        await json("pack_post", { sessionId, agent: "alpha", text: `[decision] Contract ${d}` });
      }

      // batch_create: lean, no full tasks echo
      const batch = await json("pack_task", {
        op: "batch_create",
        sessionId,
        items: Array.from({ length: 30 }, (_, k) => ({
          id: `S${pad(k + 1)}`,
          title: `Step ${k + 1}`,
          description: `Details for step ${k + 1}`,
          assignees: [workers[k]],
          ...(k > 0 ? { blockedBy: [`S${pad(k)}`] } : {}),
        })),
      });
      expect(batch.tasks).toBeUndefined();
      expect(batch.created).toHaveLength(30);
      expect(batch.summary.total).toBe(30);

      const created = await json("pack_task", { op: "create", sessionId, id: "EXTRA", title: "Extra", description: "x" });
      expect(created.tasks).toBeUndefined();
      expect(created.task.id).toBe("EXTRA");
      expect(created.summary.total).toBe(31);

      const claimed = await json("pack_task", { op: "claim", sessionId, taskId: "S01", member: "worker-02" });
      expect(claimed.tasks).toBeUndefined();
      expect(claimed.task.assignees).toEqual(["worker-01", "worker-02"]);
      expect(claimed.summary).toBeDefined();

      const unclaimed = await json("pack_task", { op: "unclaim", sessionId, taskId: "S01", member: "worker-02" });
      expect(unclaimed.tasks).toBeUndefined();
      expect(unclaimed.task.assignees).toEqual(["worker-01"]);

      const updated = await json("pack_task", { op: "update", sessionId, taskId: "S01", status: "done" });
      expect(updated.tasks).toBeUndefined();
      expect(updated.task.status).toBe("done");
      expect(updated.unblockedTasks.map((t: { id: string }) => t.id)).toEqual(["S02"]);
      expect(updated.summary.counts.done).toBe(1);

      const deleted = await json("pack_task", { op: "delete", sessionId, taskId: "EXTRA" });
      expect(deleted.tasks).toBeUndefined();
      expect(deleted.deletedId).toBe("EXTRA");
      expect(deleted.summary.total).toBe(30);

      const fullList = await json("pack_task", { op: "list", sessionId });
      expect(fullList.tasks).toHaveLength(30);
      expect(fullList.tasks[0].description).toBeDefined();
      const compactList = await json("pack_task", { op: "list", sessionId, compact: true });
      expect(compactList.tasks).toHaveLength(30);
      for (const t of compactList.tasks) {
        expect(t.description).toBeUndefined();
        expect(t.title).toBeDefined();
      }

      // set_state / dismiss lean delta
      const leanKeys = ["roster", "tasks", "channels", "decisions", "ownershipMap"];
      for (let i = 0; i < 10; i++) {
        const delta = await json("pack_status", { sessionId, action: "dismiss", name: workers[i] });
        expect(delta.updatedMember.state).toBe("dismissed");
        expect(delta.states[workers[i]]).toBe("dismissed");
        expect(delta.taskSummary.total).toBe(30);
        expect(typeof delta.activeBlockersCount).toBe("number");
        for (const k of leanKeys) expect(delta[k], `dismiss omits ${k}`).toBeUndefined();
      }
      const setState = await json("pack_status", { sessionId, action: "set_state", name: workers[10], state: "done" });
      expect(setState.updatedMember).toMatchObject({ name: workers[10], state: "done" });
      expect(Object.keys(setState.states)).toHaveLength(31);
      expect(setState.taskSummary.total).toBe(30);
      expect(typeof setState.activeBlockersCount).toBe("number");
      expect(setState.sessionId).toBe(sessionId);
      for (const k of leanKeys) expect(setState[k], `set_state omits ${k}`).toBeUndefined();
      await json("pack_status", { sessionId, action: "set_state", name: workers[11], state: "waiting" });

      // get with compact + activeOnly + decisionsLimit
      const lean = await json("pack_status", { sessionId, compact: true, activeOnly: true, decisionsLimit: 5 });
      expect(lean.tasks).toBeUndefined();
      expect(lean.taskSummary.total).toBe(30);
      expect(Object.keys(lean.states)).toHaveLength(31);
      const activeNames = lean.roster.map((m: { name: string }) => m.name);
      expect(activeNames).toHaveLength(31 - 11); // alpha + 19 working + 1 waiting
      expect(activeNames).not.toContain(workers[0]);
      expect(activeNames).not.toContain(workers[10]);
      expect(activeNames).toContain(workers[11]);
      for (const m of lean.roster) {
        expect(m.brief).toBeUndefined();
        expect(["working", "waiting"]).toContain(m.state);
      }
      expect(lean.decisions).toHaveLength(5);
      expect(lean.decisionsTotal).toBe(22);

      const defaultCompact = await json("pack_status", { sessionId });
      expect(defaultCompact.tasks).toBeUndefined();
      expect(defaultCompact.roster.find((m: { name: string }) => m.name === workers[20]).brief).toBeUndefined();

      const full = await json("pack_status", { sessionId, compact: false });
      expect(full.roster).toHaveLength(31);
      expect(full.roster.find((m: { name: string }) => m.name === workers[20]).brief).toContain("src/w21/");
      expect(full.tasks).toHaveLength(30);
      expect(full.decisions).toHaveLength(20); // default limit
      expect(full.decisionsTotal).toBe(22);
      const all = await json("pack_status", { sessionId, compact: false, decisionsLimit: 0 });
      expect(all.decisions).toHaveLength(22);

      // Hub REST stays backward compatible: mutations still return the full tasks array.
      const rest = await client.updateTask(sessionId, "S02", { status: "in_progress" });
      expect(rest.tasks).toHaveLength(30);

      // $vibesec strict schemas
      for (const [name, args] of [
        ["pack_status", { sessionId, decisionsLimit: -1 }],
        ["pack_status", { sessionId, decisionsLimit: 1.5 }],
        ["pack_status", { sessionId, unknownKey: true }],
        ["pack_status", { sessionId, includeTasks: true }],
        ["pack_task", { op: "list", sessionId, unknownKey: true }],
        ["pack_task", { op: "batch_create", sessionId, items: [{ title: "x", sneaky: 1 }] }],
      ] as Array<[string, Record<string, unknown>]>) {
        const res = await call(name, args);
        expect(res.isError, `${name} must reject ${JSON.stringify(args)}`).toBe(true);
      }
      expect((await json("pack_task", { op: "list", sessionId })).tasks).toHaveLength(30);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });

  it("scales the Pack Board UI to 30+ members (16 coats, Pack view expansion, adaptive tiers, board paging)", () => {
    const uiDir = path.join(REPO_ROOT, "src", "ui");
    const wolvesText = fs.readFileSync(path.join(uiDir, "wolves.js"), "utf8");
    const sandbox: Record<string, unknown> = { window: {} };
    vm.runInNewContext(wolvesText, sandbox);
    const wolves = (sandbox.window as { PackWolves: { getCoat: (n: string, r?: string) => { paletteName: string; alpha: boolean } } }).PackWolves;
    const coats = new Set<string>();
    for (let i = 1; i <= 400; i++) {
      const c = wolves.getCoat(`worker-${i}`);
      expect(c.alpha).toBe(false);
      coats.add(c.paletteName);
    }
    expect(coats.size).toBe(16);
    expect(wolves.getCoat("alpha").paletteName).toBe("Timber Silver");
    const thirty = new Set(Array.from({ length: 30 }, (_, i) => wolves.getCoat(`worker-${i + 1}`).paletteName));
    expect(thirty.size).toBeGreaterThanOrEqual(10);

    const graphText = fs.readFileSync(path.join(uiDir, "graph.js"), "utf8");
    // Hide inactive is built before the Mentions-only branch so the Pack view gets it too.
    const hideIdx = graphText.indexOf('toggle("Hide inactive"');
    const mentionsIdx = graphText.indexOf('if (st.graphView === "mentions")', graphText.indexOf("const toggle ="));
    expect(hideIdx).toBeGreaterThan(0);
    expect(mentionsIdx).toBeGreaterThan(hideIdx);
    expect(graphText).toContain("territory-more");
    expect(graphText).toContain('"Show fewer"');
    expect(graphText).toContain("more`");
    expect(graphText).toContain("expandedTerritories");
    expect(graphText).toContain("aria-expanded");
    expect(graphText).toContain("All retired");
    const tierLine = graphText.match(/const TIER_CAP = [^;]+;/);
    expect(tierLine).toBeTruthy();
    const tierCap = (n: number) => vm.runInNewContext(`${tierLine![0]} TIER_CAP;`, { n }) as number;
    expect([tierCap(5), tierCap(10), tierCap(11), tierCap(15), tierCap(16), tierCap(31)]).toEqual([5, 5, 6, 6, 8, 8]);

    const appText = fs.readFileSync(path.join(uiDir, "app.js"), "utf8");
    expect(appText).toContain("function scheduleRender()");
    expect(appText).toContain("requestAnimationFrame");
    expect(appText).toContain("boardVisibleLimit: 80");
    expect(appText).toContain("expandedTerritories: new Set()");
    expect(appText).toContain("Load earlier");
    expect(appText).toContain("Show all");
    expect(appText).not.toContain("threads.slice(0, 6)");
    // SSE handler routes every live render through the rAF coalescer.
    const sseFn = appText.match(/function handleSse\(eventType, raw\) \{[\s\S]*?\n  \}/);
    expect(sseFn).toBeTruthy();
    expect(sseFn![0]).not.toContain("renderView()");
    expect(sseFn![0]).toContain("scheduleRender()");
    for (const uiFile of ["app.js", "graph.js", "wolves.js", "styles.css"]) {
      const text = fs.readFileSync(path.join(uiDir, uiFile), "utf8");
      expect(text, `${uiFile} innerHTML`).not.toContain("innerHTML");
      expect(text, `${uiFile} dashes/curly`).not.toMatch(DASH_OR_CURLY_RE);
      expect(text, `${uiFile} banned words`).not.toMatch(BANNED_UNSLOP_WORDS_RE);
      expect(text, `${uiFile} legacy jargon`).not.toMatch(LEGACY_JARGON_RE);
      if (uiFile.endsWith(".js")) {
        expect(text).not.toContain(".style.");
        expect(text).not.toMatch(/\beval\s*\(/);
      }
    }
    expect(appText).not.toMatch(/\b(POST|PATCH|DELETE)\b/);
    const kanbanText = fs.readFileSync(path.join(uiDir, "kanban.js"), "utf8");
    expect(kanbanText).not.toMatch(/\b(POST|PATCH|DELETE)\b/);
    for (const assign of appText.match(/href\s*:\s*[^,}\n]+/g) ?? []) expect(assign).toBe("href: deepLink");
    const kanbanHrefAssignments = kanbanText.match(/href\s*:\s*[^,}\n]+/g) ?? [];
    expect(kanbanHrefAssignments.length).toBeGreaterThanOrEqual(1);
    for (const assign of kanbanHrefAssignments) expect(assign).toBe("href: deepLink");
    expect(kanbanText).not.toMatch(/href\s*[:=]\s*["'`]t3-thread:\/\//);
    expect(kanbanText).not.toMatch(/setAttribute\s*\(\s*["']href["']/);
  });

  it("unifies task-scoped reads, rich getTask, reviewer/member list filters, automatic task wakeTargets, CLI posts=N, and $vibesec checks", async () => {
    const mcpServer = createPackMcpServer(client);
    const mcpClient = new Client({ name: "pack-unified-client", version: "0.2.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);

    const call = (name: string, args: Record<string, unknown>) => mcpClient.callTool({ name, arguments: args });
    const json = async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = await call(name, args);
      expect(res.isError, `${name} ${JSON.stringify(args)}`).toBeFalsy();
      return parseToolJson<T>(res);
    };

    try {
      const created = await json<{ session: { id: string } }>("pack_session", {
        action: "create",
        title: "Unified Workflow",
      });
      const sessionId = created.session.id;

      await json("pack_join", { sessionId, name: "alpha", role: "alpha", threadId: "t-alpha" });
      await json("pack_join", { sessionId, name: "alice", role: "author", threadId: "t-alice" });
      await json("pack_join", { sessionId, name: "bob", role: "verifier", threadId: "t-bob" });
      await json("pack_join", { sessionId, name: "carol", role: "author", threadId: "t-carol" });
      await json("pack_join", { sessionId, name: "idle-dev", role: "author", threadId: "t-idle" });
      await json("pack_status", { sessionId, action: "set_state", name: "bob", state: "waiting" });
      await json("pack_status", { sessionId, action: "set_state", name: "carol", state: "waiting" });

      await json("pack_task", {
        op: "batch_create",
        sessionId,
        items: [
          { id: "T1", title: "Core API", assignees: ["alice"], reviewers: ["bob"], priority: "high", status: "in_progress" },
          { id: "T2", title: "Shared card", assignees: ["bob"], reviewers: ["bob"], blockedBy: ["T1"] },
          { id: "T3", title: "Downstream", assignees: ["carol"], blockedBy: ["T1"] },
          { id: "T4", title: "Already done", assignees: ["idle-dev"], status: "done" },
        ],
      });

      // $vibesec negative tests: invalid taskId query params return 400
      for (const badQs of ["taskId=..%2Fevil", "taskId=-bad"]) {
        const badRes = await rawHttpRequest({
          port: hub.port,
          path: `/api/sessions/${sessionId}/posts?${badQs}`,
          headers: { Host: `127.0.0.1:${hub.port}` },
        });
        expect(badRes.status, `GET posts?${badQs} must return 400`).toBe(400);
      }

      // Strict MCP schemas reject unknown keys on pack_read and pack_task
      for (const [name, args] of [
        ["pack_read", { sessionId, taskId: "T1", sneaky: true }],
        ["pack_task", { op: "get", sessionId, taskId: "T1", sneaky: true }],
        ["pack_task", { op: "list", sessionId, reviewer: "bob", sneaky: true }],
      ] as Array<[string, Record<string, unknown>]>) {
        const res = await call(name, args);
        expect(res.isError, `${name} must reject unknown key`).toBe(true);
      }

      // Post a blocker on T1, then move T1 to in_review (auto-wakes reviewer bob)
      const blockerRes = await json("pack_post", {
        sessionId,
        agent: "alice",
        text: "[blocked] Need contract check",
        taskId: "T1",
        taskStatus: "blocked",
        files: ["src/a.ts"],
        checks: ["lint: pass"],
      });
      expect(blockerRes.wakeTargets.map((t: { name: string }) => t.name)).toEqual(["alpha"]);

      // GET /api/sessions/:id/posts?taskId=T1&forAgent=bob is strictly read-only
      const rawTaskGet = await fetch(
        `${hub.url}/api/sessions/${sessionId}/posts?taskId=T1&forAgent=bob`,
      );
      expect(rawTaskGet.status).toBe(200);
      const rawTaskJson = (await rawTaskGet.json()) as { posts: Array<{ seq: number }> };
      expect(rawTaskJson.posts.map((p) => p.seq)).toEqual([1]);
      expect((await client.getSession(sessionId)).session.members.bob.lastReadSeq).toBe(0);

      // Resolve blocker and move T1 -> in_review
      const inReview = await json("pack_post", {
        sessionId,
        agent: "alice",
        text: "[done] Ready for review",
        replyTo: 1,
        taskId: "T1",
        taskStatus: "in_review",
        files: ["src/a.ts", "src/b.ts"],
        checks: ["lint: pass", "test: pass"],
        contracts: ["TaskGetResult"],
      });
      expect(inReview.wakeTargets).toEqual([
        expect.objectContaining({ name: "bob", reason: "reviewer on T1 (in_review)" }),
      ]);
      expect(inReview.wakeup_hint).toContain("[task T1 -> in_review]");

      // pack_read({ taskId, compact: true, agent }) returns only linked posts + digest.myTasks
      await json("pack_post", { sessionId, agent: "alpha", text: "Unrelated general note" });
      const bobRead = await json("pack_read", {
        sessionId,
        taskId: "t1",
        agent: "bob",
        compact: true,
      });
      expect(bobRead.posts.map((p: { seq: number }) => p.seq)).toEqual([1, 2]);
      expect(bobRead.digest.myTasks).toEqual([
        expect.objectContaining({ id: "T1", role: "reviewer", status: "in_review", priority: "high" }),
        expect.objectContaining({ id: "T2", role: "both", status: "todo", unresolvedDeps: ["T1"] }),
      ]);

      const aliceRead = await json("pack_read", { sessionId, agent: "alice", compact: true });
      expect(aliceRead.digest.myTasks).toEqual([
        expect.objectContaining({ id: "T1", role: "assignee", status: "in_review" }),
      ]);

      // idle-dev only has a done task -> myTasks omitted when empty
      const idleRead = await json("pack_read", { sessionId, agent: "idle-dev", compact: true });
      expect(idleRead.digest.myTasks).toBeUndefined();

      // pack_task({ op: "get", taskId }) returns posts, artifacts, activeBlockers
      const gotT1 = await json("pack_task", { op: "get", sessionId, taskId: "T1" });
      expect(gotT1.posts.map((p: { seq: number }) => p.seq)).toEqual([1, 2]);
      expect(gotT1.artifacts).toEqual({
        files: ["src/a.ts", "src/b.ts"],
        checks: ["lint: pass", "test: pass"],
        contracts: ["TaskGetResult"],
      });
      expect(gotT1.activeBlockers).toEqual([]);

      // pack_task({ op: "list", reviewer }) and { member } + postCountsById
      const byReviewer = await json("pack_task", { op: "list", sessionId, reviewer: "bob" });
      expect(byReviewer.tasks.map((t: { id: string }) => t.id)).toEqual(["T1", "T2"]);
      expect(byReviewer.postCountsById).toEqual({ T1: 2, T2: 0, T3: 0, T4: 0 });

      const byMember = await json("pack_task", { op: "list", sessionId, member: "carol" });
      expect(byMember.tasks.map((t: { id: string }) => t.id)).toEqual(["T3"]);

      // Approval releases downstream work, excluding the reviewer who sent it.
      const evidence = { revision: "v1", acceptanceCriteria: ["Ready"], results: [{ command: "test", passed: true }] };
      const submission = await json("pack_handoff", {
        sessionId, agent: "alice", taskId: "T1", text: "Ready", evidence: { ...evidence, verdict: "submit" },
      });
      const doneRes = await json("pack_handoff", {
        sessionId, agent: "bob", taskId: "T1", text: "[approved] Looks good, merging T1",
        replyTo: submission.post.seq, evidence: { ...evidence, verdict: "approve" },
      });
      expect(doneRes.wakeTargets.map((t: { name: string; reason: string }) => ({ name: t.name, reason: t.reason }))).toEqual([
        { name: "carol", reason: "unblocked task T3 (T1 done)" },
      ]);
      expect(doneRes.wakeup_hint).toContain("[task T1 -> done]");

      // Proposal lifecycle via MCP: openProposals surfaced in pack_read digest and pack_status, cleared by [decision] replyTo
      const prop = await json("pack_post", {
        sessionId,
        agent: "alice",
        text: "[proposal] Pick caching strategy",
      });
      expect(prop.post.kind).toBe("proposal");
      expect(prop.wakeup_hint).toBeUndefined();
      const readWithProp = await json("pack_read", { sessionId, agent: "alpha" });
      expect(readWithProp.digest.openProposals).toHaveLength(1);
      expect(readWithProp.digest.openProposals[0].seq).toBe(prop.post.seq);
      const statusWithProp = await json("pack_status", { sessionId, action: "get" });
      expect(statusWithProp.openProposals).toHaveLength(1);

      await json("pack_post", {
        sessionId,
        agent: "alpha",
        text: "[decision] Use stat-keyed cache",
        replyTo: prop.post.seq,
      });
      const statusCleared = await json("pack_status", { sessionId, action: "get" });
      expect(statusCleared.openProposals).toEqual([]);

      // CLI status prints posts=N on Kanban tasks with linked posts
      const distCliPath = path.join(REPO_ROOT, "dist", "cli.js");
      expect(fs.existsSync(distCliPath)).toBe(true);
      const cliOut = execFileSync(
        process.execPath,
        [distCliPath, "status", sessionId, "--data-dir", tempDir, "--port", String(hub.port)],
        { encoding: "utf8" },
      );
      expect(cliOut).toContain("T1 [done] Core API");
      expect(cliOut).toContain("posts=4");
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });

  it("renders PackKanban.renderTaskDetail drawer with deps, validated deepLinks, handoff union, and linked posts, and wires drawer controls in HTML/app.js", () => {
    const uiDir = path.join(REPO_ROOT, "src", "ui");
    const htmlText = fs.readFileSync(path.join(uiDir, "index.html"), "utf8");
    const appText = fs.readFileSync(path.join(uiDir, "app.js"), "utf8");
    const kanbanText = fs.readFileSync(path.join(uiDir, "kanban.js"), "utf8");

    expect(htmlText).toContain('id="drawer-root"');
    for (const sym of [
      "openTask",
      "closeTask",
      "filterBoardByTask",
      "locateTaskInKanban",
      "boardTaskFilter",
      "selectedTaskId",
      '"Escape"',
    ]) {
      expect(appText, `app.js must include ${sym}`).toContain(sym);
    }

    type StubNode = {
      tag: string;
      className: string;
      text: string;
      attrs: Record<string, string>;
      children: StubNode[];
      listeners: Record<string, Array<(e?: unknown) => void>>;
      appendChild: (c: StubNode) => StubNode;
      append: (...cs: StubNode[]) => void;
      replaceChildren: (...cs: StubNode[]) => void;
      setAttribute: (k: string, v: string) => void;
      addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
    };
    const makeNode = (tag: string, cls = "", text = "", attrs: Record<string, string> = {}): StubNode => ({
      tag,
      className: cls,
      text,
      attrs: { ...attrs },
      children: [],
      listeners: {},
      appendChild(c: StubNode) { this.children.push(c); return c; },
      append(...cs: StubNode[]) { this.children.push(...cs); },
      replaceChildren(...cs: StubNode[]) { this.children = [...cs]; },
      setAttribute(k: string, v: string) { this.attrs[k] = v; },
      addEventListener(ev: string, fn: (e?: unknown) => void) { (this.listeners[ev] ??= []).push(fn); },
    });
    const collectNodes = (root: StubNode): StubNode[] => {
      const out: StubNode[] = [root];
      for (const c of root.children) out.push(...collectNodes(c));
      return out;
    };

    const sandbox: Record<string, unknown> = {
      window: {},
      document: { createTextNode: (t: string) => makeNode("#text", "", String(t)) },
      requestAnimationFrame: (fn: () => void) => fn(),
    };
    vm.runInNewContext(kanbanText, sandbox);
    const { renderTaskDetail } = (sandbox.window as {
      PackKanban: { renderTaskDetail: (root: StubNode, ctx: Record<string, unknown>) => void };
    }).PackKanban;
    expect(typeof renderTaskDetail).toBe("function");

    const tasks = [
      { id: "T1", title: "Base schema", status: "done", assignees: ["alice"] },
      {
        id: "T2",
        title: "Card Detail Drawer",
        description: "Render live slide-over task details.",
        status: "in_review",
        priority: "high",
        workstream: "ui",
        assignees: ["alice"],
        reviewers: ["bob"],
        blockedBy: ["T1"],
        owns: ["src/ui/kanban.js", "src/ui/app.js"],
        createdBy: "alpha",
        updatedAt: "2026-12-09T05:10:00.000Z",
      },
      { id: "T3", title: "QA tests", status: "todo", assignees: ["carol"], blockedBy: ["T2"] },
    ];
    const posts = [
      {
        seq: 5,
        agent: "bob",
        kind: "review",
        text: "Second post (out of order input)",
        taskId: "T2",
        files: ["src/ui/kanban.js", "src/ui/styles.css"],
        checks: ["vitest: pass"],
        contracts: ["PackKanban.renderTaskDetail"],
      },
      {
        seq: 2,
        agent: "alice",
        kind: "done",
        text: "First post on T2",
        taskId: "T2",
        taskStatus: "in_review",
        files: ["src/ui/kanban.js"],
        checks: ["typecheck: pass"],
      },
    ];

    const openedTasks: string[] = [];
    const jumpedPosts: number[] = [];
    let handoffArg: { files: string[]; checks: string[]; contracts: string[] } | null = null;
    const makeCtx = (selectedTaskId: string | null) => ({
      el: (tag: string, cls?: string, text?: string | null, attrs?: Record<string, string>) =>
        makeNode(tag, cls ?? "", text ?? "", attrs ?? {}),
      session: { tasks, posts },
      state: { selectedTaskId, tab: "kanban" },
      membersMap: new Map([
        ["alice", { name: "alice", role: "author", state: "working", threadLink: "t3-thread://v2/env-1/thr-alice" }],
        ["bob", { name: "bob", role: "verifier", state: "waiting", threadLink: "javascript:alert(1)" }],
      ]),
      blockedSet: new Set(),
      isRetired: () => false,
      normState: (s: string) => s || "working",
      displayName: (n: string) => n,
      createWolfSvg: () => makeNode("svg", "wolf"),
      formatRelative: () => "2m ago",
      formatClock: () => "05:10",
      KIND_LABELS: { done: "Done", review: "Review" },
      toT3CodeDeepLink: (raw?: string) =>
        raw?.startsWith("t3-thread://v2/") ? `t3code://threads/${raw.slice("t3-thread://v2/".length)}` : null,
      buildMessageBody: (text: string) => makeNode("div", "msg-body", text),
      buildHandoffCard: (arg: { files: string[]; checks: string[]; contracts: string[] }) => {
        handoffArg = arg;
        return makeNode("div", "handoff-card", "handoff");
      },
      openTask: (id: string) => openedTasks.push(id),
      closeTask: () => {},
      filterBoardByTask: () => {},
      locateTaskInKanban: () => {},
      selectMember: () => {},
      toggleMember: () => {},
      jumpToPost: (seq: number) => jumpedPosts.push(seq),
    });

    const drawerRoot = makeNode("div", "drawer-root");
    renderTaskDetail(drawerRoot, makeCtx("T2"));
    const nodes = collectNodes(drawerRoot);
    const texts = nodes.map((n) => n.text).filter(Boolean);

    expect(texts).toContain("Card Detail Drawer");
    expect(texts).toContain("Render live slide-over task details.");
    expect(texts).toContain("Blocked by");
    expect(texts).toContain("Blocks");
    expect(texts).toContain("src/ui/kanban.js");
    expect(texts).toContain("src/ui/app.js");

    // Validated t3code:// Open chat link rendered for alice, omitted for unsafe bob threadLink
    const chatLinks = nodes.filter((n) => n.tag === "a" && n.text === "Open chat");
    expect(chatLinks).toHaveLength(1);
    expect(chatLinks[0].attrs.href).toBe("t3code://threads/env-1/thr-alice");

    // Clickable Blocked by (T1) and Blocks (T3) deps invoke openTask
    const depBtns = nodes.filter((n) => n.className.includes("drawer-dep") && n.tag === "button");
    expect(depBtns).toHaveLength(2);
    for (const btn of depBtns) btn.listeners.click?.[0]?.();
    expect(openedTasks).toEqual(["T1", "T3"]);

    // Aggregated handoff artifacts unioned across linked posts (oldest-first)
    expect(handoffArg).toEqual({
      files: ["src/ui/kanban.js", "src/ui/styles.css"],
      checks: ["typecheck: pass", "vitest: pass"],
      contracts: ["PackKanban.renderTaskDetail"],
    });

    // Chronological linked posts (#2 before #5) with #seq jump buttons
    const seqBtns = nodes.filter((n) => n.className === "seq-btn");
    expect(seqBtns.map((b) => b.text)).toEqual(["#2", "#5"]);
    seqBtns[0].listeners.click?.[0]?.();
    expect(jumpedPosts).toEqual([2]);

    // Clears cleanly when selectedTaskId is null or unknown
    renderTaskDetail(drawerRoot, makeCtx("UNKNOWN-99"));
    expect(drawerRoot.children).toHaveLength(0);
    renderTaskDetail(drawerRoot, makeCtx(null));
    expect(drawerRoot.children).toHaveLength(0);
  });

  it("wires reportsTo, postBrief: false, and excludeKinds end-to-end through Hub REST and MCP", async () => {
    const server = createPackMcpServer(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "pack-leads-test", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);

    try {
      const callJson = async (name: string, args: Record<string, unknown>) => {
        const res = await mcpClient.callTool({ name, arguments: args });
        const text = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "{}";
        return { isError: Boolean(res.isError), data: JSON.parse(text) as Record<string, unknown> };
      };

      const created = await callJson("pack_session", { action: "create", title: "Hierarchical Pack" });
      expect(created.isError).toBe(false);
      const sid = (created.data.session as { id: string }).id;

      await callJson("pack_join", { sessionId: sid, name: "alpha", role: "alpha", threadId: "thr-a" });
      const leadJoin = await callJson("pack_join", {
        sessionId: sid,
        name: "ui-lead",
        role: "team-lead",
        threadId: "thr-lead",
        channels: ["ui"],
        brief: "Owns UI pod",
        postBrief: false,
      });
      expect(leadJoin.isError).toBe(false);
      expect(leadJoin.data.briefPost).toBeUndefined();
      expect(leadJoin.data.head).toBe(0);

      const subJoin = await callJson("pack_join", {
        sessionId: sid,
        name: "ui-card",
        role: "author",
        threadId: "thr-sub",
        channels: ["ui"],
        reportsTo: "ui-lead",
        brief: "Builds cards",
        postBrief: true,
      });
      expect(subJoin.isError).toBe(false);
      expect((subJoin.data.member as { reportsTo?: string }).reportsTo).toBe("ui-lead");
      expect(subJoin.data.head).toBe(1);

      await callJson("pack_task", {
        op: "create",
        sessionId: sid,
        id: "UI-CARD",
        title: "Card component",
        assignees: ["ui-card"],
        workstream: "ui",
      });

      const blocked = await callJson("pack_post", {
        sessionId: sid,
        agent: "ui-card",
        channel: "ui",
        text: "[blocked] Missing tokens",
        taskId: "UI-CARD",
        taskStatus: "blocked",
      });
      expect(blocked.isError).toBe(false);
      expect((blocked.data.wakeTargets as Array<{ name: string }>).map((t) => t.name)).toEqual(["ui-lead"]);

      const readSkipped = await callJson("pack_read", {
        sessionId: sid,
        since: 0,
        excludeKinds: ["brief"],
        agent: "ui-lead",
      });
      expect(readSkipped.isError).toBe(false);
      expect((readSkipped.data.posts as Array<{ kind: string }>).map((p) => p.kind)).toEqual(["blocker"]);

      // Verify GET /posts also supports excludeKinds without mutating read state
      const getRes = await fetch(`${hub.url}/api/sessions/${sid}/posts?since=0&excludeKinds=brief`);
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as { posts: Array<{ kind: string }> };
      expect(getJson.posts.map((p) => p.kind)).toEqual(["blocker"]);

      // Verify pack_status exposes reportsTo and updates it via set_state
      const status = await callJson("pack_status", { sessionId: sid });
      const roster = status.data.roster as Array<{ name: string; reportsTo?: string }>;
      expect(roster.find((m) => m.name === "ui-card")?.reportsTo).toBe("ui-lead");
      const reassigned = await callJson("pack_status", {
        action: "set_state",
        sessionId: sid,
        name: "ui-card",
        reportsTo: "alpha",
      });
      expect((reassigned.data.updatedMember as { reportsTo?: string }).reportsTo).toBe("alpha");

      // Scoped reads through MCP: a post on a channel alpha is not on stays off alpha's board until channel "all"
      const side = await callJson("pack_post", { sessionId: sid, agent: "ui-card", channel: "side-team", text: "internal note" });
      const sideSeq = (side.data.post as { seq: number }).seq;
      const seqsOf = (r: { data: Record<string, unknown> }) => (r.data.posts as Array<{ seq: number }>).map((p) => p.seq);
      expect(seqsOf(await callJson("pack_read", { sessionId: sid, agent: "alpha", since: 0 }))).not.toContain(sideSeq);
      expect(seqsOf(await callJson("pack_read", { sessionId: sid, agent: "alpha", since: 0, channel: "all" }))).toContain(sideSeq);

      // Lean payloads: pack_post drops what wakeup_hint already carries, compact status drops board-only fields
      const wake = await callJson("pack_post", { sessionId: sid, agent: "alpha", text: "@ui-lead ping" });
      const target = (wake.data.wakeTargets as Array<Record<string, unknown>>)[0];
      expect(target).toMatchObject({ name: "ui-lead", threadId: "thr-lead" });
      for (const k of ["threadLink", "provider", "model"]) expect(target[k]).toBeUndefined();
      const compactStatus = await callJson("pack_status", { sessionId: sid });
      const first = (compactStatus.data.roster as Array<Record<string, unknown>>)[0];
      for (const k of ["brief", "owns", "threadLink", "joinedAt", "updatedAt"]) expect(first[k]).toBeUndefined();
      expect((compactStatus.data.channels as Array<Record<string, unknown>>)[0].subscribers).toBeUndefined();

      // pack_tool: register announces on #main, anyone can update, each reader sees a change once in its digest
      const reg = await callJson("pack_tool", { sessionId: sid, op: "register", agent: "ui-card", name: "Bump-Imports", path: "./scripts/pack/bump.mjs", usage: "Rewrites imports. Run: node scripts/pack/bump.mjs <dir>" });
      expect(reg.isError).toBe(false);
      expect(reg.data.tool).toMatchObject({ name: "bump-imports", path: "scripts/pack/bump.mjs", createdBy: "ui-card" });
      expect(reg.data.tools).toBeUndefined();
      const digestOf = async (agent: string) => (await callJson("pack_read", { sessionId: sid, agent, unreadOnly: true })).data.digest as { toolCount?: number; tools?: Array<{ name: string }> };
      expect((await digestOf("alpha")).tools?.map((t) => t.name)).toEqual(["bump-imports"]);
      const again = await digestOf("alpha");
      expect(again.tools).toBeUndefined();
      expect(again.toolCount).toBe(1);
      const upd = await callJson("pack_tool", { sessionId: sid, op: "register", agent: "ui-lead", name: "bump-imports", path: "scripts/pack/bump.mjs", usage: "Now handles .tsx" });
      expect(upd.data.tool).toMatchObject({ createdBy: "ui-card", updatedBy: "ui-lead", usage: "Now handles .tsx" });
      expect((await digestOf("alpha")).tools).toHaveLength(1);
      const listed = await callJson("pack_tool", { sessionId: sid, op: "list" });
      expect(listed.data.tools).toHaveLength(1);
      for (const bad of ["../evil.sh", "/etc/passwd", "C:/x.ps1", "a`b"]) {
        expect((await callJson("pack_tool", { sessionId: sid, op: "register", name: "x", path: bad, usage: "u" })).isError).toBe(true);
      }
      expect((await callJson("pack_tool", { sessionId: sid, op: "register", name: "@alpha oops", path: "a.sh", usage: "u" })).isError).toBe(true);
      expect((await callJson("pack_tool", { sessionId: sid, op: "remove", name: "bump-imports" })).data.removed).toBe("bump-imports");
      // Batch join and set_state: one call each for a spawn wave.
      const wave = await callJson("pack_join", { sessionId: sid, members: [
        { name: "ui-form", role: "author", channels: ["ui"], reportsTo: "ui-lead", spawnedBy: "ui-lead", owns: ["src/form.ts"], brief: "Form", postBrief: false },
        { name: "ui-qa", role: "team-lead", channels: ["ui-qa"], owns: ["src/form.ts"] },
      ] });
      expect(wave.isError).toBe(false);
      expect((wave.data.joined as Array<{ name: string; ownershipConflicts?: unknown[] }>).map((j) => [j.name, Boolean(j.ownershipConflicts)])).toEqual([["ui-form", false], ["ui-qa", true]]);
      expect((await callJson("pack_join", { sessionId: sid })).isError).toBe(true);
      const states = await callJson("pack_status", { sessionId: sid, action: "set_state", members: [
        { name: "ui-form", threadId: "thr-form" }, { name: "ui-qa", threadId: "thr-qa", owns: ["src/qa/"] },
      ] });
      expect(states.isError).toBe(false);
      expect((states.data.updated as Array<{ name: string }>).map((u) => u.name)).toEqual(["ui-form", "ui-qa"]);
      expect((await callJson("pack_status", { sessionId: sid, action: "dismiss", members: [{ name: "ui-qa" }] })).isError).toBe(true);

      // The thread that started the poster stays a wake target but gets no t3_thread_send line.
      await callJson("pack_status", { sessionId: sid, action: "set_state", name: "ui-lead", state: "waiting" });
      const handback = await callJson("pack_post", { sessionId: sid, agent: "ui-form", channel: "ui", text: "@ui-lead @ui-card [done] form" });
      const hint = handback.data.wakeup_hint as string;
      expect(hint).toContain("@ui-lead (started you");
      expect(hint).not.toContain("thr-lead");
      expect(hint).toContain("@ui-card (working");

      // Protocol arrives once, on the first read, filled from the member record; alpha gets none.
      const firstRead = (await callJson("pack_read", { sessionId: sid, agent: "ui-form", unreadOnly: true })).data.digest as { protocol?: string };
      expect(firstRead.protocol).toContain(`channel: "ui"`);
      expect(firstRead.protocol).toContain("@ui-lead [blocked]");
      expect(firstRead.protocol).toContain("except @ui-lead, who started you");
      expect(((await callJson("pack_read", { sessionId: sid, agent: "ui-form", unreadOnly: true })).data.digest as { protocol?: string }).protocol).toBeUndefined();
      const qaRead = (await callJson("pack_read", { sessionId: sid, agent: "ui-qa", unreadOnly: true })).data.digest as { protocol?: string };
      expect(qaRead.protocol).toContain("rollup");
      const fresh = await callJson("pack_join", { sessionId: sid, name: "alpha-2-shadow", role: "alpha" });
      expect(fresh.isError).toBe(false);
      expect(((await callJson("pack_read", { sessionId: sid, agent: "alpha-2-shadow" })).data.digest as { protocol?: string }).protocol).toBeUndefined();

      // A seqs lookup returns only the cited posts.
      const cited = await callJson("pack_read", { sessionId: sid, agent: "ui-form", seqs: [(handback.data.post as { seq: number }).seq] });
      expect(cited.data.digest).toBeUndefined();
      expect(cited.data.count).toBe(1);

      const htmlText = await (await fetch(`${hub.url}/`)).text();
      expect(htmlText).toContain('data-tab="tools"');
    } finally {
      await Promise.all([mcpClient.close(), server.close()]);
    }
  });

  it("restarts a standalone hub that runs older code than the client, and only one this data dir recorded", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-stale-"));
    // A fake standalone hub that reports an ancient build on a free port.
    const fake = spawn(process.execPath, ["-e", `
      const s = require("http").createServer((q, r) => { r.setHeader("Content-Type", "application/json");
        r.end(JSON.stringify({ ok: true, pid: process.pid, port: s.address().port, version: "0", build: 1 })); });
      s.listen(0, "127.0.0.1", () => console.log(s.address().port));`], { stdio: ["ignore", "pipe", "ignore"] });
    const port = Number(await new Promise<string>((res) => fake.stdout.once("data", (d) => res(String(d)))));
    const url = `http://127.0.0.1:${port}`;
    let fresh: { pid: number } | undefined;
    try {
      // Not recorded in hub.json: left alone.
      expect((await ensureHubRunning({ dataDir: dir, port })).pid).toBe(fake.pid);
      fs.writeFileSync(path.join(dir, "hub.json"), JSON.stringify({ pid: fake.pid, port, url, startedAt: "" }));
      fresh = await ensureHubRunning({ dataDir: dir, port, timeoutMs: 15_000 });
      expect(fresh.pid).not.toBe(fake.pid);
      expect((await checkHubHealth(url))?.pid).toBe(fresh.pid);
    } finally {
      fake.kill();
      if (fresh) { try { process.kill(fresh.pid); } catch { /* gone */ } }
    }
  }, 30_000);
});
