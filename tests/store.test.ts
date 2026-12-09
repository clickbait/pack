import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_CHANNEL,
  DEFAULT_LEAD,
  PackStore,
  PackStoreError,
  normalizeChannelName,
  normalizeMemberName,
  parsePostText,
  sanitizeSessionId,
  sanitizeThreadLink,
} from "../src/store.js";

describe("PackStore & security sanitization", () => {
  let tempDir: string;
  let store: PackStore;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-pack-store-test-"));
    store = new PackStore(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("uses alpha as the default lead and validates channel/member/session IDs", () => {
    expect(DEFAULT_CHANNEL).toBe("main");
    expect(DEFAULT_LEAD).toBe("alpha");

    expect(normalizeChannelName("#Backend")).toBe("backend");
    expect(normalizeChannelName("  ##UI-Core ")).toBe("ui-core");
    expect(normalizeMemberName("@alpha")).toBe("alpha");
    expect(normalizeMemberName("  @@Builder ")).toBe("Builder");

    expect(() => normalizeChannelName("   ")).toThrow(PackStoreError);
    expect(() => normalizeChannelName("bad channel")).toThrow(PackStoreError);
    expect(() => normalizeChannelName("bad/chan")).toThrow(PackStoreError);
    expect(() => normalizeMemberName("bad name")).toThrow(PackStoreError);
    expect(() => normalizeMemberName("bad\\name")).toThrow(PackStoreError);

    expect(sanitizeSessionId("valid-session_01")).toBe("valid-session_01");
    for (const badId of [
      "",
      "active",
      "../evil",
      "a/b",
      "a\\b",
      "foo\0bar",
      "UPPERCASE",
      "a".repeat(65),
    ]) {
      expect(() => sanitizeSessionId(badId)).toThrow(PackStoreError);
    }
  });

  it("normalizes valid t3-thread and t3code links and rejects unsafe schemes or bad segments", () => {
    expect(sanitizeThreadLink("t3-thread://v2/env-1.local/thread:abc_1")).toBe(
      "t3-thread://v2/env-1.local/thread:abc_1",
    );
    expect(
      sanitizeThreadLink("[builder](t3-thread://v2/env-1/thread-2)"),
    ).toBe("t3-thread://v2/env-1/thread-2");
    expect(sanitizeThreadLink("t3code://threads/env-1.local/thread:abc_2")).toBe(
      "t3code://threads/env-1.local/thread:abc_2",
    );
    expect(
      sanitizeThreadLink("[builder](t3code://threads/env-1/thread-3)"),
    ).toBe("t3code://threads/env-1/thread-3");
    // Real delegate_task percent-encoded colons (%3A)
    expect(
      sanitizeThreadLink(
        "t3-thread://v2/env-local/thread:delegated-task:command%3Amcp%3A5970d649",
      ),
    ).toBe("t3-thread://v2/env-local/thread:delegated-task:command%3Amcp%3A5970d649");
    expect(
      sanitizeThreadLink(
        "[worker](t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649)",
      ),
    ).toBe("t3code://threads/env-local/thread:delegated-task:command%3Amcp%3A5970d649");

    for (const badLink of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://127.0.0.1/chat",
      "https://evil.example/chat",
      "t3-thread://v2/../escape",
      "t3code://threads/../escape",
      "t3-thread://v2/env/a/extra",
      "t3code://threads/env/a/extra",
      "t3-thread://v2/bad:env/thread-1",
      "t3code://threads/env/bad thread",
      "t3-thread://v2/env/abc\0def",
      "t3-thread://v2/env/bad%00null",
      "t3-thread://v2/env/%2e%2e",
      "t3code://threads/env/%2E%2E",
      "t3-thread://v2/env/a%2fb",
      "t3code://threads/env/a%2Fb",
      "t3-thread://v2/env/a%5cb",
      "t3code://threads/env/a%5Cb",
      "t3-thread://v2/env/bad%ZZescape",
      "[evil](javascript:alert(1))",
    ]) {
      expect(() => sanitizeThreadLink(badLink), `should reject ${badLink}`).toThrow(
        PackStoreError,
      );
    }
  });

  it("parses @mentions, @all, @#channel, kinds, and Screenshot lines", () => {
    const parsed = parsePostText(
      [
        "@Verifier @BUILDER @all please check @#backend and email dev@example.com",
        "[done] Build verified.",
        "Screenshot: /tmp/board.png | Live Pack Board capture",
      ].join("\n"),
      "alpha",
      ["alpha", "builder", "verifier"],
    );

    expect(parsed.mentions).toEqual(["verifier", "builder"]);
    expect(parsed.channelMentions).toEqual(["backend"]);
    expect(parsed.broadcast).toBe(true);
    expect(parsed.inferredKind).toBe("done");
    expect(parsed.screenshot).toEqual({
      path: "/tmp/board.png",
      caption: "Live Pack Board capture",
    });

    expect(
      parsePostText("@alpha [blocked] missing token", "builder").inferredKind,
    ).toBe("blocker");
    expect(
      parsePostText("@alpha [stall] no reply in 10m", "monitor").inferredKind,
    ).toBe("stall");
    expect(parsePostText("Looks great, ship it", "user").inferredKind).toBe("user");
    expect(parsePostText("Quick update", "builder").inferredKind).toBe("message");
  });

  it("creates, lists, resolves, updates, and closes sessions", () => {
    const session1 = store.createSession({
      id: "session-alpha",
      title: "First Session",
      goalTitle: "Ship v1",
      goalLine: "Build core modules",
    });

    expect(session1.id).toBe("session-alpha");
    expect(session1.title).toBe("First Session");
    expect(session1.status).toBe("active");
    expect(session1.head).toBe(0);
    expect(session1.channels[DEFAULT_CHANNEL]).toBeDefined();
    expect(session1.plan?.goalTitle).toBe("Ship v1");

    expect(() => store.createSession({ id: "session-alpha" })).toThrowError(
      /already exists/,
    );
    expect(() => store.createSession({ id: "active" })).toThrow(PackStoreError);
    expect(() => store.createSession({ id: "../escape" })).toThrow(PackStoreError);

    const session2 = store.createSession({
      title: "Second Session",
      setActive: false,
    });

    const list = store.listSessions();
    expect(list.activeSessionId).toBe("session-alpha");
    expect(list.sessions.map((s) => s.id)).toContain("session-alpha");
    expect(list.sessions.map((s) => s.id)).toContain(session2.id);

    expect(store.resolveSessionId()).toBe("session-alpha");
    expect(store.resolveSessionId("active")).toBe("session-alpha");
    expect(store.resolveSessionId(session2.id)).toBe(session2.id);

    const updated = store.updateSession("session-alpha", {
      title: "First Session Revised",
      goalLine: "Build & verify core modules",
      threads: [
        {
          id: "t1",
          title: "Backend",
          goal: "Store + Hub",
          members: ["builder", "hub"],
        },
      ],
      tasks: { builder: ["types.ts", "store.ts"] },
    });

    expect(updated.title).toBe("First Session Revised");
    expect(updated.plan?.goalLine).toBe("Build & verify core modules");
    expect(updated.plan?.threads).toHaveLength(1);
    expect(updated.plan?.tasks).toEqual({ builder: ["types.ts", "store.ts"] });

    const closed = store.updateSession("session-alpha", { status: "closed" });
    expect(closed.status).toBe("closed");
    expect(closed.closedAt).toBeTruthy();

    const reopened = store.updateSession("session-alpha", { status: "active" });
    expect(reopened.status).toBe("active");
    expect(reopened.closedAt).toBeUndefined();
  });

  it("joins members with alpha defaults, normalizes threadLink, and updates state", () => {
    const session = store.createSession({ id: "join-test", title: "Join Test" });

    const alphaRes = store.joinMember(session.id, {
      name: "alpha",
      role: "alpha",
      provider: "claude",
      model: "claude-opus-4",
      threadId: "thread-alpha",
      threadLink: "[alpha](t3-thread://v2/ws/thread-alpha)",
    });
    expect(alphaRes.member.state).toBe("working");
    expect(alphaRes.member.threadLink).toBe("t3-thread://v2/ws/thread-alpha");
    expect(alphaRes.member.channels).toEqual(["main"]);
    expect(alphaRes.briefPost).toBeUndefined();

    // Default postedBy is "alpha" when omitted
    const builderRes = store.joinMember(session.id, {
      name: "builder",
      role: "author",
      provider: "gemini",
      model: "gemini-2.5-pro",
      threadId: "thread-builder",
      threadLink: "t3-thread://v2/ws/thread-builder",
      workspace: "/repo/wt-builder",
      channels: ["backend", "#api"],
      brief: "Own src/store.ts and notify @alpha when ready.",
    });

    expect(builderRes.member.state).toBe("working");
    expect(builderRes.member.channels).toEqual(["main", "backend", "api"]);
    expect(builderRes.head).toBe(1);
    expect(builderRes.briefPost?.kind).toBe("brief");
    expect(builderRes.briefPost?.agent).toBe("alpha");
    expect(builderRes.briefPost?.mentions).toEqual(["builder", "alpha"]);

    // Reject unsafe threadLink on join and update
    expect(() =>
      store.joinMember(session.id, {
        name: "bad-link",
        threadLink: "javascript:alert(1)",
      }),
    ).toThrow(PackStoreError);
    expect(() =>
      store.updateMember(session.id, "builder", {
        threadLink: "javascript:alert(1)",
      }),
    ).toThrow(PackStoreError);

    const loaded = store.getSession(session.id);
    expect(loaded.channels.backend.subscribers).toContain("builder");
    expect(loaded.channels.api.subscribers).toContain("builder");
    expect(loaded.members.alpha.lastPostSeq).toBe(1);
    expect(loaded.members.alpha.lastReadSeq).toBe(1);

    const patched = store.updateMember(session.id, "BUILDER", {
      state: "waiting",
      model: "gemini-2.5-flash",
      channels: ["backend"],
    });
    expect(patched.name).toBe("builder");
    expect(patched.state).toBe("waiting");
    expect(patched.model).toBe("gemini-2.5-flash");
    expect(patched.channels).toEqual(["main", "backend"]);

    const afterPatch = store.getSession(session.id);
    expect(afterPatch.channels.api.subscribers).not.toContain("builder");
    expect(afterPatch.channels.backend.subscribers).toContain("builder");
  });

  it("computes wakeTargets for @name, @#channel, and @all while excluding sender and dismissed members", () => {
    const session = store.createSession({ id: "wake-test", title: "Wake Test" });

    store.joinMember(session.id, {
      name: "alpha",
      role: "alpha",
      provider: "claude",
      model: "sonnet",
      threadId: "t-alpha",
    });
    store.joinMember(session.id, {
      name: "builder",
      provider: "gemini",
      model: "pro",
      threadId: "t-builder",
      channels: ["backend"],
    });
    store.joinMember(session.id, {
      name: "verifier",
      provider: "codex",
      model: "o3",
      threadId: "t-verifier",
      channels: ["qa"],
    });
    store.joinMember(session.id, {
      name: "retired",
      provider: "claude",
      threadId: "t-retired",
      channels: ["backend"],
      state: "dismissed",
    });

    const direct = store.createPost(session.id, {
      agent: "builder",
      text: "@verifier @builder @retired [done] Store implemented.\nScreenshot: ./captures/pass.png | All green",
    });
    expect(direct.post.seq).toBe(1);
    expect(direct.post.kind).toBe("done");
    expect(direct.post.screenshot).toEqual({
      path: "./captures/pass.png",
      caption: "All green",
    });
    expect(direct.wakeTargets).toEqual([
      {
        name: "verifier",
        threadId: "t-verifier",
        provider: "codex",
        model: "o3",
        reason: "mentioned directly (@verifier)",
      },
    ]);

    const chanMention = store.createPost(session.id, {
      agent: "alpha",
      text: "@#backend please check the new schema",
    });
    expect(chanMention.wakeTargets).toEqual([
      {
        name: "builder",
        threadId: "t-builder",
        provider: "gemini",
        model: "pro",
        reason: "channel mention (@#backend)",
      },
    ]);

    const broadcast = store.createPost(session.id, {
      agent: "alpha",
      text: "@all freeze edits for release cut",
    });
    expect(broadcast.post.broadcast).toBe(true);
    expect(broadcast.wakeTargets.map((t) => t.name).sort()).toEqual([
      "builder",
      "verifier",
    ]);
    expect(broadcast.wakeTargets.every((t) => t.reason === "broadcast (@all)")).toBe(
      true,
    );
  });

  it("reads posts with since, seqs, channel, limit, and tracks lastReadSeq & unread counts", () => {
    const session = store.createSession({ id: "read-test", title: "Read Test" });
    store.joinMember(session.id, { name: "alpha" });
    store.joinMember(session.id, { name: "builder" });
    store.manageChannel(session.id, {
      op: "create",
      channel: "ui",
    });

    store.createPost(session.id, { agent: "alpha", text: "Post 1 on main" });
    store.createPost(session.id, {
      agent: "alpha",
      text: "Post 2 on ui",
      channel: "ui",
    });
    store.createPost(session.id, { agent: "builder", text: "Post 3 on main" });
    store.createPost(session.id, {
      agent: "alpha",
      text: "Post 4 on ui",
      channel: "ui",
    });

    expect(store.getUnreadCount(store.getSession(session.id), "builder")).toBe(1);

    const uiOnly = store.readPosts(session.id, { channel: "ui" });
    expect(uiOnly.posts.map((p) => p.seq)).toEqual([2, 4]);
    expect(uiOnly.head).toBe(4);

    const bySeqs = store.readPosts(session.id, { seqs: [1, 4] });
    expect(bySeqs.posts.map((p) => p.seq)).toEqual([1, 4]);

    const lastTwo = store.readPosts(session.id, { limit: 2 });
    expect(lastTwo.posts.map((p) => p.seq)).toEqual([3, 4]);

    const sinceOneLimitTwo = store.readPosts(session.id, { since: 1, limit: 2 });
    expect(sinceOneLimitTwo.posts.map((p) => p.seq)).toEqual([2, 3]);

    store.readPosts(session.id, { since: 3, agent: "builder" });
    expect(store.getSession(session.id).members.builder.lastReadSeq).toBe(4);
    expect(store.getUnreadCount(store.getSession(session.id), "builder")).toBe(0);
  });

  it("manages channels with default alpha creator (create, list, subscribe, unsubscribe, archive)", () => {
    const session = store.createSession({ id: "chan-test", title: "Channel Test" });
    store.joinMember(session.id, { name: "alpha" });
    store.joinMember(session.id, { name: "ui" });

    const created = store.manageChannel(session.id, {
      op: "create",
      channel: "design",
      topic: "UI layout & tokens",
    });
    expect(created.channel?.name).toBe("design");
    expect(created.channel?.createdBy).toBe("alpha");
    expect(created.channel?.subscribers).toEqual(["alpha"]);

    const subbed = store.manageChannel(session.id, {
      op: "subscribe",
      channel: "design",
      member: "ui",
    });
    expect(subbed.channel?.subscribers).toEqual(["alpha", "ui"]);
    expect(store.getSession(session.id).members.ui.channels).toContain("design");

    const unsubbed = store.manageChannel(session.id, {
      op: "unsubscribe",
      channel: "design",
      member: "ui",
    });
    expect(unsubbed.channel?.subscribers).toEqual(["alpha"]);
    expect(store.getSession(session.id).members.ui.channels).not.toContain("design");

    expect(() =>
      store.manageChannel(session.id, { op: "archive", channel: "main" }),
    ).toThrow(PackStoreError);

    const archived = store.manageChannel(session.id, {
      op: "archive",
      channel: "design",
    });
    expect(archived.channel?.archived).toBe(true);
    expect(() =>
      store.createPost(session.id, {
        agent: "alpha",
        channel: "design",
        text: "Should fail",
      }),
    ).toThrowError(/archived/);

    const listed = store.manageChannel(session.id, { op: "list" });
    expect(listed.channels.map((c) => c.name).sort()).toEqual(["design", "main"]);
  });

  it("persists atomically under sessions/ and reloads cleanly from disk (including index rebuild)", () => {
    const session = store.createSession({ id: "persist-1", title: "Persist Check" });
    store.joinMember(session.id, {
      name: "alpha",
      role: "alpha",
      provider: "claude",
      model: "opus",
      brief: "Start the session",
    });
    store.createPost(session.id, {
      agent: "alpha",
      text: "Persisted message #2",
    });

    const rootFiles = fs.readdirSync(tempDir);
    const sessionFiles = fs.readdirSync(path.join(tempDir, "sessions"));
    expect(sessionFiles).toContain("persist-1.json");
    expect(rootFiles.some((f) => f.endsWith(".tmp"))).toBe(false);
    expect(sessionFiles.some((f) => f.endsWith(".tmp"))).toBe(false);

    const reloadedStore = new PackStore(tempDir);
    const reloadedSession = reloadedStore.getSession("persist-1");
    expect(reloadedSession.title).toBe("Persist Check");
    expect(reloadedSession.head).toBe(2);
    expect(reloadedSession.posts).toHaveLength(2);
    expect(reloadedSession.members.alpha.provider).toBe("claude");

    fs.unlinkSync(path.join(tempDir, "index.json"));
    const rebuiltStore = new PackStore(tempDir);
    const listed = rebuiltStore.listSessions();
    expect(listed.activeSessionId).toBe("persist-1");
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0].postCount).toBe(2);
  });
});
