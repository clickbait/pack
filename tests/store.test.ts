import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_CHANNEL,
  DEFAULT_LEAD,
  PackStore,
  PackStoreError,
  findOwnershipConflicts,
  findTaskOwnershipConflicts,
  getActiveBlockers,
  getOpenProposals,
  getOwnershipMap,
  getRecentDecisions,
  getTaskBoardSummary,
  getUnresolvedDeps,
  buildReadDigest,
  normalizeChannelName,
  normalizeMemberName,
  normalizeOwnPath,
  parsePostText,
  postMentionsMember,
  sanitizeSessionId,
  sanitizeTaskId,
  sanitizeThreadLink,
} from "../src/store.js";

describe("PackStore & security sanitization", () => {
  let tempDir: string;
  let store: PackStore;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-store-test-"));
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
    expect(
      sanitizeThreadLink(
        "t3code://threads/env-local/thread%3Adelegated-task%3Acommand%253Amcp%253A5970d649",
      ),
    ).toBe("t3code://threads/env-local/thread%3Adelegated-task%3Acommand%253Amcp%253A5970d649");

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
      "t3code://threads/env/%252e%252e",
      "t3code://threads/env/a%252fb",
      "t3code://threads/env/a%255cb",
      "t3code://threads/env/bad%2500null",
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
        lastReadSeq: 0,
        state: "working",
        unreadCount: 1,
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
        lastReadSeq: 1,
        state: "working",
        unreadCount: 1,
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
    const builderWake = broadcast.wakeTargets.find((t) => t.name === "builder");
    const verifierWake = broadcast.wakeTargets.find((t) => t.name === "verifier");
    expect(builderWake).toMatchObject({ lastReadSeq: 1, state: "working", unreadCount: 2 });
    expect(verifierWake).toMatchObject({ lastReadSeq: 0, state: "working", unreadCount: 3 });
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

    // Posting does not acknowledge the earlier main-channel message.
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
    expect(store.getSession(session.id).members.builder.lastReadSeq).toBe(0);
    store.readPosts(session.id, { agent: "builder", unreadOnly: true });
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

  it("auto-detects [decision] and [review]/[approved]/[changes-requested] post kinds", () => {
    expect(
      parsePostText("[decision] Freeze API contract for v0.2", "alpha").inferredKind,
    ).toBe("decision");
    expect(
      parsePostText("@builder [review] Checking edge cases", "verifier").inferredKind,
    ).toBe("review");
    expect(
      parsePostText("@builder [approved] Looks clean and ready to merge", "verifier")
        .inferredKind,
    ).toBe("review");
    expect(
      parsePostText("@builder [changes-requested] Fix null check in store", "verifier")
        .inferredKind,
    ).toBe("review");
    // Precedence: [done] > [blocked] > [stall] > [decision] > [review]
    expect(
      parsePostText("[done] Implemented [decision] items", "builder").inferredKind,
    ).toBe("done");
    expect(
      parsePostText("[blocker] Waiting on [review]", "builder").inferredKind,
    ).toBe("blocker");
  });

  it("suppresses @all, @name, and @#channel mentions inside inline and fenced code blocks", () => {
    const inlineOnly = parsePostText(
      "Added toggle label `Expand @all` and docs for `@builder` and `@#backend`.",
      "alpha",
      ["alpha", "builder", "verifier"],
    );
    expect(inlineOnly.broadcast).toBe(false);
    expect(inlineOnly.mentions).toEqual([]);
    expect(inlineOnly.channelMentions).toEqual([]);

    const fencedAndProse = parsePostText(
      [
        "@verifier please check this snippet:",
        "```ts",
        "// @all @builder @#backend should not trigger wakeups",
        'const label = "Expand @all";',
        "```",
        "Also quoting `@alpha` inline while pinging @#qa in prose.",
      ].join("\n"),
      "builder",
      ["alpha", "builder", "verifier"],
    );
    expect(fencedAndProse.broadcast).toBe(false);
    expect(fencedAndProse.mentions).toEqual(["verifier"]);
    expect(fencedAndProse.channelMentions).toEqual(["qa"]);
  });

  it("stores structured post metadata, validates replyTo, and atomically updates nextState", () => {
    const session = store.createSession({ id: "meta-test", title: "Metadata Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "builder", role: "author" });
    store.joinMember(session.id, { name: "verifier", role: "verifier" });

    // Invalid replyTo when head is 0
    expect(() =>
      store.createPost(session.id, {
        agent: "builder",
        text: "Replying before any post exists",
        replyTo: 1,
      }),
    ).toThrow(PackStoreError);

    const p1 = store.createPost(session.id, {
      agent: "alpha",
      text: "[decision] Freeze structured handoff fields",
      contracts: ["Post.files?: string[]", "Post.checks?: string[]", "Post.files?: string[]"],
      priority: "high",
    });
    expect(p1.post.seq).toBe(1);
    expect(p1.post.kind).toBe("decision");
    expect(p1.post.contracts).toEqual(["Post.files?: string[]", "Post.checks?: string[]"]);
    expect(p1.post.priority).toBe("high");
    expect(p1.memberState).toBeUndefined();

    // Reject invalid replyTo values (<= 0, > head, non-integer)
    for (const badReplyTo of [0, -1, 2, 99, 1.5]) {
      expect(() =>
        store.createPost(session.id, {
          agent: "builder",
          text: "Bad reply",
          replyTo: badReplyTo,
        }),
      ).toThrow(PackStoreError);
    }

    // Valid replyTo + structured metadata + atomic nextState
    const p2 = store.createPost(session.id, {
      agent: "builder",
      text: "@verifier [done] Implemented metadata support",
      replyTo: 1,
      files: [" src/store.ts ", "src/types.ts", "src/store.ts", ""],
      checks: ["npm run typecheck: pass", "vitest: pass"],
      contracts: ["createPost supports nextState"],
      priority: "normal",
      nextState: "done",
    });
    expect(p2.post.seq).toBe(2);
    expect(p2.post.replyTo).toBe(1);
    expect(p2.post.files).toEqual(["src/store.ts", "src/types.ts"]);
    expect(p2.post.checks).toEqual(["npm run typecheck: pass", "vitest: pass"]);
    expect(p2.post.contracts).toEqual(["createPost supports nextState"]);
    expect(p2.post.priority).toBe("normal");
    expect(p2.memberState).toBe("done");

    const reloaded = store.getSession(session.id);
    expect(reloaded.members.builder.state).toBe("done");
    expect(reloaded.members.builder.lastPostSeq).toBe(2);
    expect(reloaded.members.builder.lastReadSeq).toBe(0);

    // Atomic nextState -> waiting
    const p3 = store.createPost(session.id, {
      agent: "verifier",
      text: "@alpha [review] Reviewing #2",
      replyTo: 2,
      priority: "urgent",
      nextState: "waiting",
    });
    expect(p3.post.kind).toBe("review");
    expect(p3.memberState).toBe("waiting");
    expect(store.getSession(session.id).members.verifier.state).toBe("waiting");
  });

  it("normalizes member owns paths and detects ownership conflicts across active members only", () => {
    expect(normalizeOwnPath(".\\src\\ui\\\\wolves.js/")).toBe("src/ui/wolves.js");
    expect(normalizeOwnPath("././tests/store.test.ts")).toBe("tests/store.test.ts");
    expect(normalizeOwnPath("  src/store.ts  ")).toBe("src/store.ts");
    expect(() => normalizeOwnPath("bad\0path")).toThrow(PackStoreError);

    const session = store.createSession({ id: "owns-test", title: "Ownership Test" });
    const first = store.joinMember(session.id, {
      name: "core-author",
      owns: ["./src/store.ts", "src\\ui\\", "SRC/STORE.TS"],
    });
    expect(first.member.owns).toEqual(["src/store.ts", "src/ui"]);
    expect(first.ownershipConflicts).toBeUndefined();

    // Exact match + nested directory prefix overlap
    const second = store.joinMember(session.id, {
      name: "ui-author",
      owns: ["src/ui/wolves.js", "src/store.ts", "tests/store.test.ts"],
    });
    expect(second.ownershipConflicts).toEqual([
      { member: "core-author", path: "src/ui/wolves.js", conflictingPath: "src/ui" },
      { member: "core-author", path: "src/store.ts", conflictingPath: "src/store.ts" },
    ]);

    // Reverse prefix overlap (broader directory overlaps child file)
    const conflictsBroad = findOwnershipConflicts(store.getSession(session.id), "broad-author", [
      "tests",
    ]);
    expect(conflictsBroad).toEqual([
      { member: "ui-author", path: "tests", conflictingPath: "tests/store.test.ts" },
    ]);

    // Done and dismissed members do not cause conflicts and are excluded from ownershipMap
    store.updateMember(session.id, "core-author", { state: "done" });
    store.updateMember(session.id, "ui-author", { state: "dismissed" });

    const third = store.joinMember(session.id, {
      name: "maintainer",
      owns: ["src/store.ts", "src/ui/wolves.js"],
    });
    expect(third.ownershipConflicts).toBeUndefined();
    expect(getOwnershipMap(store.getSession(session.id))).toEqual({
      maintainer: ["src/store.ts", "src/ui/wolves.js"],
    });
  });

  it("tracks active blockers, resolves them via replyTo or author [done], and returns recent decisions", () => {
    const session = store.createSession({ id: "blocker-test", title: "Blocker Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "builder", role: "author" });
    store.joinMember(session.id, { name: "ui-dev", role: "author" });
    store.joinMember(session.id, { name: "monitor", role: "monitor" });

    // Decision #1
    store.createPost(session.id, {
      agent: "alpha",
      text: "[decision] Use 32x24 wolf sprites",
      contracts: ["window.PackWolves.createWolfSvg"],
    });
    // Blocker #2 by builder
    const b1 = store.createPost(session.id, {
      agent: "builder",
      text: "@alpha [blocked] Missing schema export",
      priority: "high",
    });
    // Stall #3 by ui-dev
    const b2 = store.createPost(session.id, {
      agent: "ui-dev",
      text: "@alpha [stall] Waiting for design tokens",
    });
    // Blocker #4 by monitor (left unresolved)
    const b3 = store.createPost(session.id, {
      agent: "monitor",
      text: "@alpha [blocked] CI runner offline",
      priority: "urgent",
    });

    expect(getActiveBlockers(store.getSession(session.id)).map((b) => b.seq)).toEqual([
      b1.post.seq,
      b2.post.seq,
      b3.post.seq,
    ]);

    // A [done] from another agent does NOT resolve builder's or ui-dev's blockers
    store.createPost(session.id, {
      agent: "alpha",
      text: "[done] Unrelated chore finished",
    });
    expect(getActiveBlockers(store.getSession(session.id)).map((b) => b.seq)).toEqual([
      b1.post.seq,
      b2.post.seq,
      b3.post.seq,
    ]);

    // Resolve blocker #2 via replyTo === 2 from alpha
    store.createPost(session.id, {
      agent: "alpha",
      text: "@builder Export added on main",
      replyTo: b1.post.seq,
    });
    // Resolve stall #3 via a later [done] from the same agent (ui-dev)
    store.createPost(session.id, {
      agent: "ui-dev",
      text: "@alpha [done] Tokens landed and integrated",
    });

    const remaining = getActiveBlockers(store.getSession(session.id));
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      seq: b3.post.seq,
      agent: "monitor",
      kind: "blocker",
      priority: "urgent",
    });

    // Second decision + limit test
    store.createPost(session.id, {
      agent: "alpha",
      text: "[decision] Keep GET /posts read-only",
      contracts: ["advanceRead: false on GET"],
    });
    const allDecisions = getRecentDecisions(store.getSession(session.id));
    expect(allDecisions).toHaveLength(2);
    expect(allDecisions[0].contracts).toEqual(["window.PackWolves.createWolfSvg"]);
    expect(allDecisions[1].contracts).toEqual(["advanceRead: false on GET"]);
    expect(getRecentDecisions(store.getSession(session.id), 1)).toHaveLength(1);
    expect(getRecentDecisions(store.getSession(session.id), 1)[0].seq).toBe(allDecisions[1].seq);
  });

  it("supports smart readPosts filters (unreadOnly, mentionsOnly, kind) and advanceRead: false", () => {
    const session = store.createSession({ id: "smart-read", title: "Smart Read Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha", channels: ["ui"] });
    store.joinMember(session.id, { name: "builder", role: "author", channels: ["backend"] });
    store.joinMember(session.id, { name: "verifier", role: "verifier", channels: ["qa"] });

    // #1: decision mentioning @builder
    store.createPost(session.id, {
      agent: "alpha",
      text: "@builder [decision] API schema frozen",
    });
    // #2: normal message on #main mentioning @verifier
    store.createPost(session.id, {
      agent: "builder",
      text: "@verifier Please review store changes",
    });
    // #3: channel mention @#backend
    store.createPost(session.id, {
      agent: "alpha",
      text: "@#backend Check timeout setting",
    });
    // #4: broadcast @all by builder
    store.createPost(session.id, {
      agent: "builder",
      text: "@all Build is green",
    });
    // #5: review post mentioning @builder
    store.createPost(session.id, {
      agent: "verifier",
      text: "@builder [approved] Tests look solid",
    });

    const snap = store.getSession(session.id);
    // postMentionsMember excludes self-authored @all broadcast
    expect(postMentionsMember(snap, snap.posts[3], "builder", snap.members.builder)).toBe(false);
    expect(postMentionsMember(snap, snap.posts[3], "verifier", snap.members.verifier)).toBe(true);

    // advanceRead: false leaves verifier.lastReadSeq untouched (still 0? wait: verifier posted #5 -> lastReadSeq = 5; use alpha or fresh member)
    store.joinMember(session.id, { name: "scout", role: "scout", channels: ["backend"] });
    const peekAll = store.readPosts(session.id, {
      agent: "scout",
      unreadOnly: true,
      advanceRead: false,
    });
    expect(peekAll.posts.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(store.getSession(session.id).members.scout.lastReadSeq).toBe(0);

    // mentionsOnly for scout (subscribed to #backend -> gets #3 @#backend and #4 @all)
    const scoutMentions = store.readPosts(session.id, {
      agent: "scout",
      mentionsOnly: true,
      advanceRead: false,
    });
    expect(scoutMentions.posts.map((p) => p.seq)).toEqual([3, 4]);
    expect(store.getSession(session.id).members.scout.lastReadSeq).toBe(0);

    // kind filter
    const decisions = store.readPosts(session.id, { kind: "decision" });
    expect(decisions.posts.map((p) => p.seq)).toEqual([1]);
    const reviews = store.readPosts(session.id, { kind: "review" });
    expect(reviews.posts.map((p) => p.seq)).toEqual([5]);

    // Advance scout up to #3, then unreadOnly returns #4 and #5 and advances lastReadSeq to 5
    store.updateMember(session.id, "scout", { lastReadSeq: 3 });
    const unreadDelta = store.readPosts(session.id, {
      agent: "scout",
      unreadOnly: true,
    });
    expect(unreadDelta.posts.map((p) => p.seq)).toEqual([4, 5]);
    expect(store.getSession(session.id).members.scout.lastReadSeq).toBe(5);

    // Next unreadOnly returns empty and keeps lastReadSeq at 5
    const noMoreUnread = store.readPosts(session.id, {
      agent: "scout",
      unreadOnly: true,
    });
    expect(noMoreUnread.posts).toEqual([]);
    expect(store.getSession(session.id).members.scout.lastReadSeq).toBe(5);
  });

  it("creates Kanban tasks with T1/T2 auto-increment, custom ID validation, duplicate and traversal rejection", () => {
    const session = store.createSession({ id: "task-ids", title: "Task IDs Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });

    expect(sanitizeTaskId("T1")).toBe("T1");
    expect(sanitizeTaskId("api_v2-01")).toBe("api_v2-01");
    for (const badId of [
      "",
      "   ",
      "../escape",
      "a/b",
      "a\\b",
      "foo\0bar",
      "-leading-dash",
      "has space",
      "T".repeat(33),
    ]) {
      expect(() => sanitizeTaskId(badId), `should reject ${badId}`).toThrow(PackStoreError);
      expect(() =>
        store.createTask(session.id, { id: badId, title: "Bad ID task" }),
      ).toThrow(PackStoreError);
    }

    const t1 = store.createTask(session.id, { title: "First auto task" });
    expect(t1.task?.id).toBe("T1");
    expect(t1.task?.status).toBe("todo");
    expect(t1.task?.createdBy).toBe("alpha");

    const t2 = store.createTask(session.id, { title: "Second auto task" });
    expect(t2.task?.id).toBe("T2");

    const custom = store.createTask(session.id, {
      id: "AUTH-01",
      title: "Custom ID task",
      priority: "high",
      workstream: "backend",
    });
    expect(custom.task?.id).toBe("AUTH-01");
    expect(custom.summary.total).toBe(3);

    // Duplicate ID rejection (case-insensitive, 409)
    try {
      store.createTask(session.id, { id: "auth-01", title: "Duplicate task" });
      expect.unreachable("Expected duplicate task ID to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(PackStoreError);
      expect((err as PackStoreError).statusCode).toBe(409);
    }

    // Empty title rejected
    expect(() => store.createTask(session.id, { title: "   " })).toThrow(PackStoreError);
  });

  it("loads legacy session JSON files without tasks or taskSeq seamlessly", () => {
    const legacyDir = path.join(tempDir, "sessions");
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacySession = {
      id: "legacy-session",
      title: "Legacy Pre-Kanban Session",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      head: 0,
      channels: {
        main: {
          name: "main",
          topic: "Main session board",
          createdBy: "system",
          createdAt: "2026-01-01T00:00:00.000Z",
          archived: false,
          subscribers: [],
        },
      },
      members: {},
      posts: [],
    };
    fs.writeFileSync(
      path.join(legacyDir, "legacy-session.json"),
      JSON.stringify(legacySession, null, 2),
      "utf8",
    );

    const freshStore = new PackStore(tempDir);
    const loaded = freshStore.getSession("legacy-session");
    expect(loaded.tasks).toEqual([]);
    expect(loaded.taskSeq).toBe(0);

    const emptyList = freshStore.listTasks("legacy-session");
    expect(emptyList.tasks).toEqual([]);
    expect(emptyList.summary).toEqual({
      total: 0,
      counts: { todo: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0 },
      readyIds: [],
      blockedIds: [],
      inReviewIds: [],
    });

    // Creating a task initializes taskSeq at T1 cleanly
    const created = freshStore.createTask("legacy-session", { title: "First migrated task" });
    expect(created.task?.id).toBe("T1");
    expect(freshStore.getSession("legacy-session").taskSeq).toBe(1);
  });

  it("supports multi-assignee and multi-reviewer cards, claimBy/unclaimBy, and addAssignees/removeAssignees", () => {
    const session = store.createSession({ id: "multi-assignee", title: "Multi-Assignee Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "alice", role: "author" });
    store.joinMember(session.id, { name: "bob", role: "author" });
    store.joinMember(session.id, { name: "carol", role: "verifier" });
    store.joinMember(session.id, { name: "dave", role: "verifier" });

    const created = store.createTask(session.id, {
      title: "Build collaborative card",
      assignees: ["@ALICE", "bob", "alice"],
      reviewers: ["carol", "@dave", "CAROL"],
    });
    expect(created.task?.assignees).toEqual(["alice", "bob"]);
    expect(created.task?.reviewers).toEqual(["carol", "dave"]);
    expect(created.task?.status).toBe("todo");

    // Claiming by a third member preserves existing assignees and moves ready todo -> in_progress
    const claimed = store.updateTask(session.id, "T1", { claimBy: "carol" });
    expect(claimed.task?.assignees).toEqual(["alice", "bob", "carol"]);
    expect(claimed.task?.status).toBe("in_progress");

    // Unclaiming one member removes only that member and stays in_progress
    const unclaimedOne = store.updateTask(session.id, "T1", { unclaimBy: "bob" });
    expect(unclaimedOne.task?.assignees).toEqual(["alice", "carol"]);
    expect(unclaimedOne.task?.status).toBe("in_progress");

    // Unclaiming remaining assignees on in_progress transitions card back to todo
    const unclaimedRest = store.updateTask(session.id, "T1", { unclaimBy: ["alice", "carol"] });
    expect(unclaimedRest.task?.assignees).toEqual([]);
    expect(unclaimedRest.task?.status).toBe("todo");

    // addAssignees and removeAssignees
    const added = store.updateTask(session.id, "T1", { addAssignees: ["alice", "bob"] });
    expect(added.task?.assignees).toEqual(["alice", "bob"]);
    const removed = store.updateTask(session.id, "T1", { removeAssignees: ["ALICE"] });
    expect(removed.task?.assignees).toEqual(["bob"]);

    // Claiming with moveToInProgress: false keeps todo
    const claimStayTodo = store.updateTask(session.id, "T1", {
      claimBy: "alice",
      moveToInProgress: false,
    });
    expect(claimStayTodo.task?.assignees).toEqual(["bob", "alice"]);
    expect(claimStayTodo.task?.status).toBe("todo");
  });

  it("detects task ownership conflicts without penalizing co-assignees on the same card or done/dismissed records", () => {
    const session = store.createSession({ id: "task-conflicts", title: "Task Conflicts Test" });
    store.joinMember(session.id, {
      name: "alice",
      role: "author",
      owns: ["src/ui/kanban.js"],
    });
    store.joinMember(session.id, {
      name: "bob",
      role: "author",
      owns: ["src/ui/"],
    });
    store.joinMember(session.id, {
      name: "charlie",
      role: "author",
      owns: ["src/store.ts"],
    });
    store.joinMember(session.id, {
      name: "retired-dev",
      role: "author",
      owns: ["src/ui/kanban.js"],
      state: "dismissed",
    });
    store.joinMember(session.id, {
      name: "finished-dev",
      role: "author",
      owns: ["src/ui/kanban.js"],
      state: "done",
    });

    // Co-assignees alice + bob on the SAME card do NOT conflict with each other or with done/dismissed members
    const card1 = store.createTask(session.id, {
      id: "UI-1",
      title: "Kanban view",
      assignees: ["alice", "bob"],
      owns: ["src/ui/kanban.js"],
    });
    expect(card1.ownershipConflicts).toBeUndefined();

    // Another non-done card with different assignees overlapping src/ui/ conflicts with task:UI-1 and active non-assignee charlie
    const card2 = store.createTask(session.id, {
      id: "UI-2",
      title: "Overlapping card",
      assignees: ["alice"],
      owns: ["src/ui/kanban.js", "src/store.ts"],
    });
    expect(card2.ownershipConflicts).toEqual([
      { member: "task:UI-1", path: "src/ui/kanban.js", conflictingPath: "src/ui/kanban.js" },
      { member: "bob", path: "src/ui/kanban.js", conflictingPath: "src/ui" },
      { member: "charlie", path: "src/store.ts", conflictingPath: "src/store.ts" },
    ]);

    // Marking UI-1 done removes it from conflict checks
    store.updateTask(session.id, "UI-1", { status: "done" });
    const conflictsAfterDone = findTaskOwnershipConflicts(
      store.getSession(session.id),
      "UI-2",
      ["alice", "bob", "charlie"],
      ["src/ui/kanban.js", "src/store.ts"],
    );
    expect(conflictsAfterDone).toEqual([]);
  });

  it("enforces task dependency DAG, batch forward refs, cycle rejection, unblockedTasks, and delete cleanup", () => {
    const session = store.createSession({ id: "task-dag", title: "Task DAG Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });

    // Batch create with forward/internal blockedBy references (T-B depends on T-A declared after it)
    const batch = store.batchCreateTasks(session.id, {
      items: [
        { id: "T-C", title: "Step C", blockedBy: ["T-B"], workstream: "core" },
        { id: "T-B", title: "Step B", blockedBy: ["T-A"], workstream: "core" },
        { id: "T-A", title: "Step A", workstream: "core" },
      ],
    });
    expect(batch.created?.map((t) => t.id)).toEqual(["T-C", "T-B", "T-A"]);
    expect(batch.summary.readyIds).toEqual(["T-A"]);
    expect(batch.summary.blockedIds.sort()).toEqual(["T-B", "T-C"]);

    // readyOnly filter returns only T-A
    const readyList = store.listTasks(session.id, { readyOnly: true });
    expect(readyList.tasks.map((t) => t.id)).toEqual(["T-A"]);
    expect(readyList.unresolvedDepsById).toEqual({
      "T-C": ["T-B"],
      "T-B": ["T-A"],
      "T-A": [],
    });

    // getTask returns unresolvedDeps and blocksIds
    const getA = store.getTask(session.id, "T-A");
    expect(getA.unresolvedDeps).toEqual([]);
    expect(getA.blocksIds).toEqual(["T-B"]);

    const getB = store.getTask(session.id, "T-B");
    expect(getB.unresolvedDeps).toEqual(["T-A"]);
    expect(getB.blocksIds).toEqual(["T-C"]);

    // Reject missing dependency
    expect(() =>
      store.createTask(session.id, { title: "Bad dep", blockedBy: ["MISSING-99"] }),
    ).toThrowError(/unknown dependency/i);

    // Reject self-cycle
    expect(() =>
      store.updateTask(session.id, "T-A", { blockedBy: ["T-A"] }),
    ).toThrowError(/depend on itself/i);

    // Reject transitive cycle: T-A -> T-C -> T-B -> T-A
    expect(() =>
      store.updateTask(session.id, "T-A", { blockedBy: ["T-C"] }),
    ).toThrowError(/cycle/i);

    // Transitioning T-A to done returns unblockedTasks: [T-B]
    const doneA = store.updateTask(session.id, "T-A", { status: "done" });
    expect(doneA.unblockedTasks?.map((t) => t.id)).toEqual(["T-B"]);
    expect(doneA.summary.readyIds).toEqual(["T-B"]);
    expect(doneA.summary.blockedIds).toEqual(["T-C"]);
    expect(getUnresolvedDeps(store.getSession(session.id), doneA.tasks.find((t) => t.id === "T-B")!)).toEqual([]);

    // Deleting T-B cleans dangling blockedBy ref on T-C
    const deleted = store.deleteTask(session.id, "T-B");
    expect(deleted.deletedId).toBe("T-B");
    const cAfterDelete = store.getTask(session.id, "T-C");
    expect(cAfterDelete.task.blockedBy).toBeUndefined();
    expect(cAfterDelete.unresolvedDeps).toEqual([]);
    expect(getTaskBoardSummary(store.getSession(session.id)).readyIds).toEqual(["T-C"]);
  });

  it("atomically links posts to tasks with taskId and taskStatus, returning updatedTask and unblockedTasks", () => {
    const session = store.createSession({ id: "post-task", title: "Post Task Link Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "builder", role: "author" });

    store.batchCreateTasks(session.id, {
      items: [
        { id: "T1", title: "Upstream task", assignees: ["builder"], status: "in_progress" },
        { id: "T2", title: "Downstream task", blockedBy: ["T1"] },
      ],
    });

    // Reject invalid / unknown taskId
    expect(() =>
      store.createPost(session.id, {
        agent: "builder",
        text: "Linking bad task",
        taskId: "NOPE-99",
      }),
    ).toThrow(PackStoreError);

    // Atomic post moving T1 -> done links lastPostSeq, updates status, and returns unblockedTasks: [T2]
    const handoff = store.createPost(session.id, {
      agent: "builder",
      text: "@alpha [done] Finished T1",
      taskId: "T1",
      taskStatus: "done",
      nextState: "done",
    });
    expect(handoff.post.seq).toBe(1);
    expect(handoff.post.taskId).toBe("T1");
    expect(handoff.post.taskStatus).toBe("done");
    expect(handoff.memberState).toBe("done");
    expect(handoff.updatedTask).toMatchObject({
      id: "T1",
      status: "done",
      lastPostSeq: 1,
    });
    expect(handoff.unblockedTasks?.map((t) => t.id)).toEqual(["T2"]);

    const reloaded = store.getTask(session.id, "T1");
    expect(reloaded.task.status).toBe("done");
    expect(reloaded.task.lastPostSeq).toBe(1);
  });

  it("scales to 30 workers and 30 chained/diamond tasks with DAG unblocking and retirement exclusion", () => {
    const session = store.createSession({ id: "scale-30", title: "Scale 30" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    const pad = (n: number) => String(n).padStart(2, "0");
    const workers = Array.from({ length: 30 }, (_, i) => `worker-${pad(i + 1)}`);
    for (const [i, name] of workers.entries()) {
      store.joinMember(session.id, { name, threadId: `t-${name}`, owns: [`src/w${pad(i + 1)}/`] });
    }
    expect(Object.keys(store.getSession(session.id).members)).toHaveLength(31);

    // S01 root; S02-S15 fan out from S01; S16-S29 each join two fan-out cards (diamonds); S30 joins all of S16-S29.
    const id = (n: number) => `S${pad(n)}`;
    const items = Array.from({ length: 30 }, (_, k) => {
      const n = k + 1;
      const blockedBy = n === 1 ? undefined
        : n <= 15 ? [id(1)]
        : n <= 29 ? [id(n - 14), id(n === 29 ? 2 : n - 13)]
        : Array.from({ length: 14 }, (_, j) => id(16 + j));
      return { id: id(n), title: `Step ${n}`, assignees: [workers[k]], ...(blockedBy ? { blockedBy } : {}) };
    }).reverse(); // forward refs inside one batch must resolve
    const batch = store.batchCreateTasks(session.id, { items });
    expect(batch.created).toHaveLength(30);
    expect(batch.summary.total).toBe(30);
    expect(batch.summary.readyIds).toEqual([id(1)]);
    expect(batch.summary.blockedIds).toHaveLength(29);

    expect(() => store.updateTask(session.id, id(1), { blockedBy: [id(30)] })).toThrowError(/cycle/i);

    const done1 = store.updateTask(session.id, id(1), { status: "done" });
    expect(done1.unblockedTasks?.map((t) => t.id).sort()).toEqual(Array.from({ length: 14 }, (_, j) => id(j + 2)));

    // S16 needs S02 + S03: finishing S02 alone must not unblock it.
    const done2 = store.updateTask(session.id, id(2), { status: "done" });
    expect(done2.unblockedTasks ?? []).toEqual([]);
    const done3 = store.updateTask(session.id, id(3), { status: "done" });
    expect(done3.unblockedTasks?.map((t) => t.id).sort()).toEqual([id(16)]); // S29 still waits on S15
    for (let n = 4; n <= 15; n++) store.updateTask(session.id, id(n), { status: "done" });
    for (let n = 16; n <= 28; n++) {
      expect(store.updateTask(session.id, id(n), { status: "done" }).unblockedTasks ?? []).toEqual([]);
    }
    const done29 = store.updateTask(session.id, id(29), { status: "done" });
    expect(done29.unblockedTasks?.map((t) => t.id)).toEqual([id(30)]);
    expect(done29.summary.readyIds).toEqual([id(30)]);
    expect(done29.summary.counts.done).toBe(29);

    // Retire workers 1-10 (dismissed) and 11-15 (done).
    for (let i = 0; i < 10; i++) store.updateMember(session.id, workers[i], { state: "dismissed" });
    for (let i = 10; i < 15; i++) store.updateMember(session.id, workers[i], { state: "done" });
    const ownership = getOwnershipMap(store.getSession(session.id));
    expect(Object.keys(ownership).sort()).toEqual(workers.slice(15));

    const all = store.createPost(session.id, { agent: "alpha", text: "@all wave 3 starts" });
    const woken = all.wakeTargets.map((t) => t.name).sort();
    expect(woken).toEqual(workers.slice(10)); // dismissed excluded, done still reachable
    expect(woken).not.toContain("alpha");
  });

  it("serves cached sessions as isolated clones and reloads after external edit or deletion", () => {
    const session = store.createSession({ id: "cache-test", title: "Cache Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });

    const first = store.getSession(session.id);
    first.title = "mutated in caller";
    first.members.alpha.state = "dismissed";
    first.posts.push({ seq: 999 } as never);
    const second = store.getSession(session.id);
    expect(second.title).toBe("Cache Test");
    expect(second.members.alpha.state).toBe("working");
    expect(second.posts).toHaveLength(0);
    expect(second).not.toBe(store.getSession(session.id));

    // External edit (different size) must invalidate the stat-keyed cache.
    const sessionFile = path.join(tempDir, "sessions", `${session.id}.json`);
    const raw = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    raw.title = "Edited outside the store";
    fs.writeFileSync(sessionFile, JSON.stringify(raw, null, 2));
    expect(store.getSession(session.id).title).toBe("Edited outside the store");

    // Same size, newer mtime also invalidates.
    raw.title = "Edited outside the storE";
    fs.writeFileSync(sessionFile, JSON.stringify(raw, null, 2));
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(sessionFile, future, future);
    expect(store.getSession(session.id).title).toBe("Edited outside the storE");

    // Externally deleted index.json is rebuilt from session files.
    const indexFile = path.join(tempDir, "index.json");
    expect(store.listSessions().sessions.map((s) => s.id)).toContain(session.id);
    fs.unlinkSync(indexFile);
    expect(store.listSessions().sessions.map((s) => s.id)).toContain(session.id);
    expect(fs.existsSync(indexFile)).toBe(true);

    // Externally deleted session file is reported as missing, not served from cache.
    fs.unlinkSync(sessionFile);
    expect(() => store.getSession(session.id)).toThrowError(/not found/i);
  });

  it("skips index.json rewrites on lastReadSeq-only updates while still saving the session", () => {
    const session = store.createSession({ id: "idx-skip", title: "Index Skip" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "reader" });
    store.createPost(session.id, { agent: "alpha", text: "one" });
    store.createPost(session.id, { agent: "alpha", text: "two" });

    const indexFile = path.join(tempDir, "index.json");
    const sessionFile = path.join(tempDir, "sessions", `${session.id}.json`);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(indexFile, past, past);
    const before = { text: fs.readFileSync(indexFile, "utf8"), mtimeMs: fs.statSync(indexFile).mtimeMs };

    store.readPosts(session.id, { agent: "reader" });
    expect(JSON.parse(fs.readFileSync(sessionFile, "utf8")).members.reader.lastReadSeq).toBe(2);
    expect(fs.readFileSync(indexFile, "utf8")).toBe(before.text);
    expect(fs.statSync(indexFile).mtimeMs).toBe(before.mtimeMs);

    store.updateMember(session.id, "reader", { lastReadSeq: 1 });
    expect(JSON.parse(fs.readFileSync(sessionFile, "utf8")).members.reader.lastReadSeq).toBe(1);
    expect(fs.readFileSync(indexFile, "utf8")).toBe(before.text);
    expect(fs.statSync(indexFile).mtimeMs).toBe(before.mtimeMs);

    // Any other field still refreshes the index.
    store.updateMember(session.id, "reader", { lastReadSeq: 2, state: "done" });
    expect(fs.statSync(indexFile).mtimeMs).not.toBe(before.mtimeMs);
  });

  it("filters readPosts by taskId case-insensitively, rejects invalid taskId, and keeps empty task reads from advancing lastReadSeq", () => {
    const session = store.createSession({ id: "read-task-filter", title: "Read Task Filter" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "builder", role: "author" });
    store.joinMember(session.id, { name: "reader", role: "verifier" });

    store.batchCreateTasks(session.id, {
      items: [
        { id: "T1", title: "Core store", assignees: ["builder"] },
        { id: "T2", title: "Empty task", assignees: ["builder"] },
      ],
    });

    store.createPost(session.id, { agent: "alpha", text: "General board note" });
    store.createPost(session.id, { agent: "builder", text: "Started T1", taskId: "T1" });
    store.createPost(session.id, { agent: "builder", text: "Finished T1", taskId: "T1", taskStatus: "in_review" });

    // Case-insensitive match
    const filtered = store.readPosts(session.id, { taskId: "t1" });
    expect(filtered.posts.map((p) => p.seq)).toEqual([2, 3]);
    expect(filtered.head).toBe(3);

    // Invalid taskId throws PackStoreError
    for (const badId of ["../evil", "-bad", "a/b", "has space"]) {
      expect(() => store.readPosts(session.id, { taskId: badId })).toThrow(PackStoreError);
    }

    // Empty task-filtered read has isUnfiltered = false and must NOT advance lastReadSeq
    const emptyRead = store.readPosts(session.id, { taskId: "T2", agent: "reader" });
    expect(emptyRead.posts).toEqual([]);
    expect(store.getSession(session.id).members.reader.lastReadSeq).toBe(0);

    // A task lookup must leave unrelated messages unread
    store.createPost(session.id, { agent: "alpha", text: "Post 4 unrelated" });
    const t1Read = store.readPosts(session.id, { taskId: "t1", agent: "reader" });
    expect(t1Read.posts.map((p) => p.seq)).toEqual([2, 3]);
    expect(store.getSession(session.id).members.reader.lastReadSeq).toBe(0);
  });

  it("returns linked compact posts, deduped artifacts, task-scoped activeBlockers on getTask, and reviewer/member/postCountsById on listTasks", () => {
    const session = store.createSession({ id: "rich-task-get", title: "Rich Task Get" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "alice", role: "author" });
    store.joinMember(session.id, { name: "bob", role: "verifier" });
    store.joinMember(session.id, { name: "carol", role: "verifier" });

    store.batchCreateTasks(session.id, {
      items: [
        { id: "T1", title: "Backend", assignees: ["alice"], reviewers: ["bob"] },
        { id: "T2", title: "Frontend", assignees: ["bob"], reviewers: ["carol"] },
        { id: "T3", title: "Docs", assignees: ["carol"] },
      ],
    });

    // Posts linked to T1 (oldest-first) with overlapping artifacts and a blocker
    const b1 = store.createPost(session.id, {
      agent: "alice",
      text: "@alpha [blocked] Need schema decision",
      taskId: "T1",
      taskStatus: "blocked",
      priority: "high",
      files: ["src/store.ts", "src/types.ts"],
      checks: ["typecheck: pass"],
      contracts: ["TaskGetResult.posts"],
    });
    // Unrelated blocker on T2
    store.createPost(session.id, {
      agent: "bob",
      text: "@alpha [blocked] Waiting on T2 assets",
      taskId: "T2",
    });

    // getActiveBlockers populates taskId
    const blockers = getActiveBlockers(store.getSession(session.id));
    expect(blockers).toHaveLength(2);
    expect(blockers.find((b) => b.seq === b1.post.seq)?.taskId).toBe("T1");

    const beforeResolve = store.getTask(session.id, "t1");
    expect(beforeResolve.posts.map((p) => p.seq)).toEqual([1]);
    expect((beforeResolve.posts[0] as unknown as Record<string, unknown>).broadcast).toBeUndefined();
    expect((beforeResolve.posts[0] as unknown as Record<string, unknown>).channelMentions).toBeUndefined();
    expect(beforeResolve.activeBlockers.map((b) => b.seq)).toEqual([1]);
    expect(beforeResolve.activeBlockers[0].taskId).toBe("T1");

    // Resolve T1 blocker via replyTo and add overlapping + new artifacts
    store.createPost(session.id, {
      agent: "alpha",
      text: "@alice Unblocked, proceed",
      replyTo: b1.post.seq,
      taskId: "T1",
    });
    store.createPost(session.id, {
      agent: "alice",
      text: "[done] Backend ready",
      taskId: "T1",
      taskStatus: "in_review",
      files: ["src/store.ts", "src/hub.ts"],
      checks: ["typecheck: pass", "vitest: pass"],
      contracts: ["TaskGetResult.posts", "TaskGetResult.artifacts"],
    });

    const afterResolve = store.getTask(session.id, "T1");
    expect(afterResolve.posts.map((p) => p.seq)).toEqual([1, 3, 4]);
    expect(afterResolve.artifacts).toEqual({
      files: ["src/store.ts", "src/types.ts", "src/hub.ts"],
      checks: ["typecheck: pass", "vitest: pass"],
      contracts: ["TaskGetResult.posts", "TaskGetResult.artifacts"],
    });
    expect(afterResolve.activeBlockers).toEqual([]);

    // listTasks reviewer, member, and postCountsById
    const byReviewer = store.listTasks(session.id, { reviewer: "bob" });
    expect(byReviewer.tasks.map((t) => t.id)).toEqual(["T1"]);
    expect(byReviewer.postCountsById).toEqual({ T1: 3, T2: 1, T3: 0 });

    const byMember = store.listTasks(session.id, { member: "bob" });
    expect(byMember.tasks.map((t) => t.id)).toEqual(["T1", "T2"]);

    const carolMember = store.listTasks(session.id, { member: "carol" });
    expect(carolMember.tasks.map((t) => t.id)).toEqual(["T2", "T3"]);
  });

  it("computes task-aware automatic wakeTargets for in_review, review, unblocked done, and blockers without duplicates or dismissed/sender targets", () => {
    const session = store.createSession({ id: "task-wake-targets", title: "Task Wake Targets" });
    store.joinMember(session.id, { name: "alpha", role: "alpha", threadId: "t-alpha" });
    store.joinMember(session.id, { name: "alice", role: "author", threadId: "t-alice" });
    store.joinMember(session.id, { name: "bob", role: "author", threadId: "t-bob" });
    store.joinMember(session.id, { name: "rev1", role: "verifier", threadId: "t-rev1" });
    store.joinMember(session.id, { name: "rev2", role: "verifier", threadId: "t-rev2", state: "dismissed" });
    store.joinMember(session.id, { name: "downstream", role: "author", threadId: "t-down" });

    store.batchCreateTasks(session.id, {
      items: [
        { id: "T1", title: "Core", assignees: ["alice", "bob"], reviewers: ["rev1", "rev2"], status: "in_progress" },
        { id: "T2", title: "Follow-up", assignees: ["downstream", "alice"], blockedBy: ["T1"] },
      ],
    });

    // 1. taskStatus: "in_review" auto-wakes active reviewers (excludes dismissed rev2)
    const toReview = store.createPost(session.id, {
      agent: "alice",
      text: "[done] Ready for review",
      taskId: "T1",
      taskStatus: "in_review",
    });
    expect(toReview.wakeTargets).toEqual([
      expect.objectContaining({
        name: "rev1",
        threadId: "t-rev1",
        reason: "reviewer on T1 (in_review)",
      }),
    ]);

    // 2. kind: "review" auto-wakes assignees; deduplicates when already @mentioned
    const reviewPost = store.createPost(session.id, {
      agent: "rev1",
      text: "@alice [changes-requested] Please add edge-case check",
      taskId: "T1",
    });
    expect(reviewPost.post.kind).toBe("review");
    expect(reviewPost.wakeTargets.map((t) => ({ name: t.name, reason: t.reason }))).toEqual([
      { name: "alice", reason: "mentioned directly (@alice)" },
      { name: "bob", reason: "review posted on T1" },
    ]);

    // 3. blocker / stall / taskStatus: "blocked" auto-wakes co-assignees + alpha, never sender
    const blockerPost = store.createPost(session.id, {
      agent: "alice",
      text: "[blocked] Stuck on env var",
      taskId: "T1",
      taskStatus: "blocked",
    });
    expect(blockerPost.wakeTargets.map((t) => ({ name: t.name, reason: t.reason }))).toEqual([
      { name: "bob", reason: "blocker on T1" },
      { name: "alpha", reason: "blocker on T1" },
    ]);

    // 4. A legacy status alone cannot release a reviewed dependency.
    const donePost = store.createPost(session.id, {
      agent: "alice",
      text: "[done] T1 shipped",
      taskId: "T1",
      taskStatus: "done",
    });
    expect(donePost.unblockedTasks).toBeUndefined();
    expect(donePost.wakeTargets).toEqual([]);
    expect(store.getTask(session.id, "T2").unresolvedDeps).toEqual(["T1"]);

    // 5. review + taskStatus: "done" skips waking assignees (only wakes unblocked downstream)
    store.batchCreateTasks(session.id, {
      items: [
        { id: "T3", title: "Reviewable", assignees: ["alice"], reviewers: ["rev1"], status: "in_review" },
        { id: "T4", title: "After T3", assignees: ["downstream"], blockedBy: ["T3"] },
      ],
    });
    const evidence = { revision: "v1", acceptanceCriteria: ["Ready"], results: [{ command: "test", passed: true }] };
    const submitted = store.createPost(session.id, {
      agent: "alice", taskId: "T3", text: "Ready", evidence: { ...evidence, verdict: "submit" },
    });
    const approvedDone = store.createPost(session.id, {
      replyTo: submitted.post.seq, evidence: { ...evidence, verdict: "approve" },
      agent: "rev1",
      text: "[approved] Clean",
      kind: "review",
      taskId: "T3",
      taskStatus: "done",
    });
    expect(approvedDone.wakeTargets.map((t) => t.name)).toEqual(["downstream"]);
  });

  it("rejects prototype-polluting keys and guards member/channel lookups with Object.hasOwn", () => {
    for (const bad of ["__proto__", "constructor", "prototype", "CONSTRUCTOR"]) {
      expect(() => normalizeChannelName(bad)).toThrow(PackStoreError);
      expect(() => normalizeMemberName(bad)).toThrow(PackStoreError);
      expect(() => sanitizeTaskId(bad)).toThrow(PackStoreError);
    }
    for (const bad of ["__proto__", "constructor", "prototype"]) {
      expect(() => sanitizeSessionId(bad)).toThrow(PackStoreError);
    }

    const session = store.createSession({ id: "proto-guard", title: "Proto Guard" });
    // Inherited Object.prototype keys like "toString" must not resolve as existing members or channels.
    expect(() => store.updateMember(session.id, "toString", { state: "waiting" })).toThrow(PackStoreError);
    expect(() => store.manageChannel(session.id, { op: "archive", channel: "toString" })).toThrow(PackStoreError);
    expect((Object.prototype.toString as unknown as Record<string, unknown>).state).toBeUndefined();
    expect((Object.prototype.toString as unknown as Record<string, unknown>).archived).toBeUndefined();
    expect((Object as unknown as Record<string, unknown>).archived).toBeUndefined();

    // Posting to a channel named "toString" creates an own channel cleanly without crashing.
    const post = store.createPost(session.id, { agent: "alpha", channel: "toString", text: "Safe own channel" });
    expect(post.post.channel).toBe("tostring");
  });

  it("parses [proposal] with proper precedence and tracks openProposals until ratified by [decision] replyTo", () => {
    expect(parsePostText("[proposal] Option A vs B", "alice").inferredKind).toBe("proposal");
    expect(parsePostText("[decision] Pick A over [proposal]", "alpha").inferredKind).toBe("decision");
    expect(parsePostText("[proposal] Needs [review]", "alice").inferredKind).toBe("proposal");

    const session = store.createSession({ id: "proposal-test", title: "Proposal Test" });
    store.joinMember(session.id, { name: "alpha", role: "alpha" });
    store.joinMember(session.id, { name: "alice", role: "author" });
    store.joinMember(session.id, { name: "bob", role: "author" });

    const p1 = store.createPost(session.id, { agent: "alice", text: "[proposal] Use compact JSON" });
    store.createPost(session.id, { agent: "bob", text: "Agreed, saves ~30% tokens", replyTo: p1.post.seq });

    const openBefore = getOpenProposals(store.getSession(session.id));
    expect(openBefore).toHaveLength(1);
    expect(openBefore[0]).toMatchObject({ seq: p1.post.seq, agent: "alice", replyCount: 1 });
    expect(buildReadDigest(store.getSession(session.id), "alpha").openProposals).toHaveLength(1);

    // Ratify via [decision] with replyTo -> clears openProposals
    store.createPost(session.id, {
      agent: "alpha",
      text: "[decision] Compact JSON ratified",
      replyTo: p1.post.seq,
    });
    expect(getOpenProposals(store.getSession(session.id))).toEqual([]);
    expect(buildReadDigest(store.getSession(session.id), "alpha").openProposals).toEqual([]);
  });

  it("supports team-lead reportsTo, postBrief: false, task-blocker lead routing, and excludeKinds", () => {
    const session = store.createSession({ id: "team-leads-test", title: "Team Leads" });
    store.joinMember(session.id, { name: "alpha", role: "alpha", threadId: "thr-alpha" });
    store.joinMember(session.id, {
      name: "ui-lead",
      role: "team-lead",
      threadId: "thr-ui-lead",
      channels: ["ui"],
      brief: "Leads UI pod",
      postBrief: false,
    });

    // postBrief: false stores brief on the member without appending a #main brief post
    expect(store.getSession(session.id).head).toBe(0);
    expect(store.getSession(session.id).members["ui-lead"].brief).toBe("Leads UI pod");

    // Self-reporting is rejected
    expect(() =>
      store.joinMember(session.id, { name: "ui-worker", reportsTo: "ui-worker" }),
    ).toThrow(PackStoreError);

    // Sub-worker registers under @ui-lead (normalized & canonicalized)
    const sub = store.joinMember(session.id, {
      name: "ui-worker",
      role: "author",
      threadId: "thr-ui-worker",
      channels: ["ui"],
      reportsTo: "@UI-LEAD",
      brief: "Builds cards",
      postBrief: true,
    });
    expect(sub.member.reportsTo).toBe("ui-lead");
    expect(sub.briefPost?.kind).toBe("brief");
    expect(store.getSession(session.id).head).toBe(1);

    // Task blocker routes automatic lead wakeup to reportsTo (ui-lead) instead of alpha
    store.createTask(session.id, { id: "UI-1", title: "Build UI", assignees: ["ui-worker"], workstream: "ui" });
    const blocker = store.createPost(session.id, {
      agent: "ui-worker",
      channel: "ui",
      text: "[blocked] Need icon dimensions",
      taskId: "UI-1",
      taskStatus: "blocked",
    });
    expect(blocker.wakeTargets.map((t) => t.name)).toEqual(["ui-lead"]);

    // excludeKinds skips brief posts and advances lastReadSeq to head on unfiltered reads
    const decision = store.createPost(session.id, {
      agent: "alpha",
      text: "[decision] Use 24px icons",
      contracts: ["iconSize=24"],
    });
    store.joinMember(session.id, { name: "late-worker", role: "author", brief: "Late brief" });
    const readRes = store.readPosts(session.id, {
      since: 0,
      excludeKinds: ["brief"],
      agent: "late-worker",
    });
    // late-worker is not on #ui, so the #ui blocker stays off its board; ui-lead was woken by it and sees it.
    expect(readRes.posts.map((p) => p.seq)).toEqual([decision.post.seq]);
    const everything = store.readPosts(session.id, { since: 0, excludeKinds: ["brief"], agent: "late-worker", channel: "all", advanceRead: false });
    expect(everything.posts.map((p) => p.seq)).toEqual([blocker.post.seq, decision.post.seq]);
    store.updateMember(session.id, "ui-lead", { channels: [] });
    const leadRead = store.readPosts(session.id, { agent: "ui-lead", unreadOnly: true, advanceRead: false });
    expect(leadRead.posts.map((p) => p.seq)).toContain(blocker.post.seq);
    // Joining a worker into a new team channel does not subscribe its lead-side poster.
    store.joinMember(session.id, { name: "alpha" });
    store.joinMember(session.id, { name: "api-worker", channels: ["backend"], brief: "Builds API", postedBy: "alpha", postBrief: false });
    expect(store.getSession(session.id).members.alpha.channels).toEqual(["main"]);
    expect(store.getSession(session.id).channels.backend.subscribers).toEqual(["api-worker"]);
    // A seqs lookup never moves the read marker.
    const before = store.getSession(session.id).members["ui-lead"].lastReadSeq;
    store.readPosts(session.id, { agent: "ui-lead", seqs: [decision.post.seq] });
    expect(store.getSession(session.id).members["ui-lead"].lastReadSeq).toBe(before);
    expect(store.getSession(session.id).members["late-worker"].lastReadSeq).toBe(store.getSession(session.id).head);

    // Clearing reportsTo with empty string removes it
    const cleared = store.updateMember(session.id, "ui-worker", { reportsTo: "" });
    expect(cleared.reportsTo).toBeUndefined();
  });
});
