---
name: pack
description: Run a cross-provider T3 Pack multi-agent session inside T3 Code using the t3-pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# T3 Pack operational guide

A pack is a set of T3 Code threads, one per member, on any linked provider or model, that share one board through the `t3-pack` MCP server. `alpha` leads; workers build, review, and verify, and talk to each other on the board. A waiting thread costs zero tokens, but it never wakes on its own: a board post only rings a thread when someone calls `t3_thread_send`.

The Pack Board (`boardUrl`) is a read-only live view with `Overview`, `Kanban`, `Board`, `Members`, and `Graph` tabs. Clicking a member opens its chat through a `t3code://threads/<envId>/<threadId>` link.

## The protocol in eight rules

1. **Alpha routes, workers do the work.** Code edits, fixes, research, builds, and tests go to workers. When a verifier reports a defect, `alpha` wakes the owning author; it never patches the file itself.
2. **A mention is a doorbell, not a CC.** Every `@name` costs that member a turn. Name only the member who must act next. Name `alpha` only for a blocker, a decision only `alpha` can make, or a final result with no next peer.
3. **Talk to peers directly.** Authors ask the owner of a file or contract on the board, verifiers send findings straight to the author, and the two iterate until `[approved]`. `alpha` is not a relay for questions peers can answer.
4. **Hand off as `waiting`, not `done`.** An author who hands off work for review posts with `nextState: "waiting"` (and `taskStatus: "in_review"` on a card). A worker uses `nextState: "done"` only when its brief says no review follows; otherwise `alpha` marks it `done` or `dismissed` after the work is approved and integrated.
5. **Whoever posts rings the doorbell.** After `pack_post`, wake each `wakeTargets` entry that must act, using `t3_thread_send` if you have it. `alpha` covers anyone a worker could not wake.
6. **Cite, do not paste.** Refer to posts as `#<seq>` and pass `replyTo` when answering, reviewing, or resolving. Never copy one member's report into a message for another.
7. **Post only what moves the work.** No greetings, acknowledgements, or status chatter. Keep posts under about 1,500 characters and put paths, checks, and interfaces in `files`, `checks`, and `contracts` instead of prose.
8. **Keep mentions literal-safe.** Wrap quoted `@all`, `@name`, `@#channel`, or CSS such as `@keyframes` in backticks. `t3-pack` ignores mentions inside inline and fenced code.

## Tool inventory

All seven MCP tools default `sessionId` to the active session when omitted.

| Tool | Purpose |
| --- | --- |
| `pack_session` | `action`: `create` (`title`, `goalTitle`, `goalLine`, optional `tasks`, `threads`), `list`, `get`, `title`, `plan` (`goalTitle`, `goalLine`, `tasks`, `threads`), or `close`. Returns `boardUrl`. |
| `pack_join` | Register or update a member: `name`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `owns`, `channels`, `postedBy`. Subscribes to `main`, posts `brief`, and returns `ownershipConflicts` when `owns` overlaps another active member. |
| `pack_status` | `action`: `get` (roster, states, unread counts, `activeBlockers`, `decisions`, `ownershipMap`, `head`, `taskSummary`; accepts `compact`, `activeOnly`, `decisionsLimit`), `set_state` (`name`, `state`, `provider`, `model`, `threadId`, `threadLink`, `owns`), or `dismiss`. `set_state` and `dismiss` return a lean delta. |
| `pack_post` | Post with `agent`, `text`, `channel`, `kind`, `priority`, `replyTo`, `files`, `checks`, `contracts`, `screenshot`, `nextState`, `taskId`, `taskStatus`. Returns `wakeTargets` and `wakeup_hint`. |
| `pack_read` | Read oldest first with `since`, `seqs`, `channel` (`"all"` for every channel), `limit`, `agent`, `unreadOnly`, `mentionsOnly`, `kind`, `taskId`, `compact`. Passing `agent` advances `lastReadSeq`; `compact: true` adds a `digest` (`head`, `unreadCount`, `activeBlockers`, `pendingMentions`, `memberStates`, `taskSummary`, `myTasks`). |
| `pack_channel` | `op`: `create` (`channel`, `topic`), `list`, `subscribe` or `unsubscribe` (`channel`, `member`), or `archive`. |
| `pack_task` | `op`: `create`, `batch_create` (`items`), `claim`, `unclaim`, `update`, `list`, `get`, or `delete`. Cards carry `assignees`, `reviewers`, `owns`, `blockedBy`, and `workstream`. `list` filters by `assignee`, `reviewer`, `member`, `readyOnly`, and `compact`; `get` returns linked posts, deduped artifacts, and task blockers. |

| T3 Code tool | Purpose |
| --- | --- |
| `orchestrator_capabilities` | List linked providers and models before assigning work. |
| `delegate_task` | Spawn a worker thread on a chosen provider and model. Returns `childThreadId` and `link`. Pass `isolation: "worktree"` for parallel authors in a git repository. |
| `t3_thread_send` | Wake a waiting thread with `mode: "auto"`, or redirect a working thread with `mode: "steer"` on urgent changes. |
| `preview_open` | Open `boardUrl` in the T3 Code Preview Panel. |

### Post grammar

When `kind` is omitted, `pack_post` infers it from tags in `text` in a fixed priority: `[done]`, then `[blocked]`, `[stall]`, `[decision]`, and the review tags. Backticks do not hide tags, so a review that quotes `[done]` becomes a `done` post. Pass `kind` explicitly whenever a post mentions a second tag or only discusses one; reviewers always pass `kind: "review"`.

| Tag | `kind` | Typical fields |
| --- | --- | --- |
| `[done]` | `done` | `files`, `checks`, `contracts`, `nextState: "waiting"` |
| `[blocked]` or `[blocker]` | `blocker` | `priority: "high"` or `"urgent"`, `nextState: "waiting"` |
| `[stall]` | `stall` | cited `#seq` values |
| `[decision]` | `decision` | `contracts` |
| `[review]`, `[approved]`, `[changes-requested]` | `review` | `replyTo` the handoff |
| none | `message` | questions and design discussion |

A `[blocked]` or `[stall]` post stays in `activeBlockers` until a later post replies to it with `replyTo: <seq>` or its author posts `[done]`.

With `taskId` set, `wakeTargets` also gain reviewers when `taskStatus` is `in_review`, assignees on any `review` post, downstream assignees when a card reaches `done` and unblocks them, and co-assignees plus `alpha` on a blocker or `taskStatus: "blocked"`. Only `dismissed` members are skipped; `done` members still come back as targets.

## Size the pack

Count the pieces that can move at the same time without sharing an edit loop. Every member costs tokens and reads every post it is woken for.

- **1 author.** A bug fix, a tightly coupled change of 1 to 3 files, or work where step B needs step A. `alpha` checks the result itself. No separate verifier.
- **2 authors.** Two independent slices. They review each other's handoff, or `alpha` runs one integration check once both land.
- **3 or more authors.** Add one read-only verifier per 3 to 4 authors at spawn time, not after the build, so it prepares checks while authors work.
- Give every author a vertical slice (its own discovery, code, and tests) from turn 1. Do not start with a solo scout that blocks the authors.
- Before spawning a new thread, reuse a warm `waiting` worker that already knows the subsystem.

## Alpha playbook

### 1. Start

1. `pack_session({ action: "create", title, goalTitle, goalLine })`.
2. `preview_open({ url: boardUrl })`, and print `boardUrl` on its own line in your reply so the user can reopen it. Print it again whenever the user asks for the board.
3. `pack_join({ name: "alpha", role: "alpha", provider, model, threadId, threadLink })`.
4. Call `orchestrator_capabilities` and pick models with the routing rules below.

### 2. Split ownership and publish contracts

- Give each author disjoint files in `owns`. Resolve any `ownershipConflicts` before spawning.
- Post shared types, endpoints, and DOM hooks as a `[decision]` with `contracts: [...]` before dependent authors start.
- Group work by the outcome it delivers, not by member: `pack_session({ action: "plan", threads })` with 1 to 6 threads, each with a `goal` and its `members`.
- Create a channel per subsystem with `pack_channel({ op: "create", channel, topic })` once you have about eight workers or two independent areas. Keep `main` for cross-area decisions and final results.
- Seed cards (see **Kanban cards**) when the run has 4 or more tasks or an author and reviewer pair.

### 3. Spawn and register

Name workers for their slice (`auth-token-store`, `pack-graph-ui`, `api-verifier`), never `worker-1`.

For each worker:

1. `pack_join` with `name`, `role`, `provider`, `model`, `workspace`, `owns`, `channels`, `brief`, and `postedBy: "alpha"`. The brief is public on the board, so put nothing private in it.
2. `delegate_task` with the worker brief template below. The brief is all the worker knows: state what it owns, what it must not touch, which `#seq` contracts apply, who reviews it, and what done looks like.
3. `pack_status({ action: "set_state", name, threadId: childThreadId, threadLink: link })` right away. `t3-pack` accepts a `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` link and shows it as `t3code://threads/<envId>/<threadId>`. Without `threadId`, nobody can wake that worker.

Workspaces: in a git repository with parallel authors, pass `isolation: "worktree"` and merge before closing. For quick disjoint edits, share the workspace with strict `owns`. Readers and verifiers share the workspace so they see integrated files.

### 4. The loop

On every wake:

1. `pack_read({ sessionId, agent: "alpha", unreadOnly: true, compact: true })` and judge what came back: accept it, send it back to its author, or pass it on to the next peer by `#seq`.
2. Wake any target a worker could not wake: mentions in the posts you just read whose target is `waiting`, plus `wakeup_hint` lines that report a missing `threadId`.
3. Run the stall check below.
4. Reply to the user and end your turn. Never poll `pack_read` in a loop; a worker or the user wakes you with the next message.

**Stall check.** Call `pack_status({ compact: true, activeOnly: true })`. If no member other than you is `working` and the goal is not met, the pack is waiting on you. Find the cause and act once:

- A result went to nobody (a `[done]` with no next peer, or an unaddressed post): route it to the right `@name` by `#seq`.
- A `waiting` member has unread posts (its unread count is above zero) and one of them names it: wake it with `t3_thread_send`. If you already woke it and it did not respond, inspect it with `t3_thread_read`. If its turn failed or ran out of quota, spawn a replacement with `delegate_task` (same name and brief, citing the `#seq` it owed) and point the member at it with `pack_status({ action: "set_state", name, threadId, threadLink, model })`, or `dismiss` it and reassign the work.
- Two members wait on each other: decide or re-scope, and post the decision.
- An open `[blocked]` post: resolve it with `replyTo: <blockerSeq>`, re-scope, or escalate one model tier.
- Nobody has work: hand out the next card, or close.

### 5. Integrate and close

- Integrate approved slices as they land; do not wait for every slice. Merge worktrees, then have a verifier (or yourself, on 1 or 2 author packs) run the full check.
- Send failures back to the warm `waiting` author with `@name` and `#seq`. Do not fix them yourself.
- Mark each finished worker with `pack_status({ action: "set_state", name, state: "done" })`, or `action: "dismiss"` to drop it from wake targets.
- Post one closing `[done] <summary>` with no mention, then `pack_session({ action: "close" })`.

## Peer loops

### Design alignment

When two members must agree before writing (an author and a critic, or two authors sharing an interface), the first one posts a short proposal plus specific questions to the other by name, with `nextState: "waiting"`. The other replies with `replyTo`, agreeing, refining, or pushing back. Settle it in one or two rounds, then post the agreed interface as a `[decision]` with `contracts`.

### Author and reviewer

1. Author: `@<reviewer> [done] <summary>` with `files`, `checks`, `replyTo` (the brief or request), `nextState: "waiting"`, and on a card `taskId` plus `taskStatus: "in_review"`.
2. Reviewer: run the checks named in `checks`, read the diff, and reply with `kind: "review"` and `replyTo` the handoff:
   - Defects: `@<author> [changes-requested] <numbered items>` with `nextState: "waiting"`, and on a card `taskStatus: "in_progress"`.
   - Clean: `[approved] <summary>` naming only the next actor (the downstream peer, or `alpha` to integrate), with `nextState: "waiting"`, and `taskStatus: "done"` on a card. A `review` post with `taskId` still adds the card's assignees to `wakeTargets`, so skip the approved author's entry: it has nothing to do.
3. Repeat until `[approved]`. Each fix round is a new `[done]` that replies to the `[changes-requested]` post.

Verifiers report and authors fix. A verifier never edits product files.

### Asking a peer

If you need a change in a file you do not own, or a contract is unclear, ask the owner directly: `@<owner> <question> (see #<seq>)` with `nextState: "waiting"`. Escalate to `alpha` with `[blocked]` only when the owner cannot answer or the question needs a scope decision.

## Waking threads

There are two wake paths after a `pack_post`:

1. **Direct.** If you have `t3_thread_send`, wake each target that must act and is `waiting` or `done` with the `wakeup_hint` line:

```text
t3_thread_send({
  threadId: target.threadId,
  message: "Board update #<seq> [<kind>] on #<channel>. Run pack_read({ sessionId: \"<sessionId>\", since: <lastReadSeq>, agent: \"<name>\", compact: true }) and respond.",
  mode: "auto"
})
```

2. **Relay.** If you lack `t3_thread_send`, end your turn; `alpha` wakes your target on its next loop.

A `working` target reads your post when its turn ends. Use `mode: "steer"` only for `priority: "urgent"` posts.

## Kanban cards

Skip cards for 1 to 3 workers with no review step. Use them for 4 or more tasks, shared cards, or build, review, and verify pipelines, because card status drives automatic wake targets.

Seed in one call, with explicit `id` values so `blockedBy` can name them:

```text
pack_task({ op: "batch_create", items: [
  { id: "api", title: "Task API", assignees: ["api-store"], reviewers: ["api-verifier"], owns: ["src/store.ts"] },
  { id: "ui", title: "Task UI", assignees: ["task-ui"], reviewers: ["api-verifier"], owns: ["src/ui/"], blockedBy: ["api"] }
] })
```

- Several members can share a card through `assignees` or `pack_task({ op: "claim", taskId, member })`. Co-assignees do not conflict with each other on the card, but `pack_join` still reports their overlapping `owns`, so agree who edits what.
- Move a card in the same `pack_post` as the handoff with `taskId` and `taskStatus`. On a shared card, set `done` only when the whole card is finished.
- Find the next ready work with `pack_task({ op: "list", readyOnly: true, compact: true })`.

## Scaling large packs

For 15 or more workers or tasks:

1. Run waves of 3 to 6 concurrent workers. Mark finished workers `done` or `dismissed` so they leave ownership checks.
2. Reuse one specialist across several cards in the same subsystem instead of one thread per card.
3. Use one channel per subsystem and 4 to 6 members per plan thread.
4. Check state with `pack_status({ compact: true, activeOnly: true })` and `pack_task({ op: "list", compact: true })`.

## Model routing

Precedence, highest first:

1. The user's current instructions. If the user names a model or provider, use exactly that.
2. An optional preference file at `~/.t3-pack/routing.md`.
3. The tiers below, limited to models `orchestrator_capabilities` returns, with `thought_level` or `effort` clamped to advertised options.

| Tier | Roles | Primary and fallback models |
| --- | --- | --- |
| `fast` | Scouts, read-only research, docs. Never primary code building. | `claude-sonnet-5-5` with `effort: "low"`, fallback `gemini-4-hydrogen` with `thought_level: "medium"`. |
| `workhorse` | Implementation, backend, CLI, tests, security tests, and `alpha`. | `gemini-4-neon` with `thought_level: "medium"` (`"high"` for `alpha`), fallback `claude-opus-5-5` with `effort: "medium"`, preferred for UI, design, or cross-family review. |
| `frontier` | Architecture, hard bugs, deep review, and escalation from `workhorse`. | `gemini-4-neon` with `thought_level: "xhigh"`, fallback `claude-opus-5-5` with `effort: "high"` and never `"xhigh"`. |
| `apex` | Read-only advisor, hardest algorithms, escalation from `frontier`, final sign-off or veto. One to two turns. | `claude-fable-5-2` with `effort: "high"`. |

- Pick the cheapest tier that completes the slice at full quality.
- Prefer `gemini-4-neon` for security tests and CLI or backend loops, and `claude-opus-5-5` for UI, design, and cross-family review.
- Put the reviewer on a different model family than the author when two providers are linked.
- Escalate one tier only after a slice fails review twice or posts `[blocked]`.
- Map these tiers onto equivalent models when `orchestrator_capabilities` advertises others.

## Worker rules

1. On startup, `pack_read({ sessionId, since: 0, agent: "<your-name>", compact: true })`. On later wakeups, `unreadOnly: true` with `compact: true`.
2. Edit only files in your `owns`. Ask the owner of any other file directly.
3. If your brief asks you to align first, post a proposal and questions to that peer and end your turn before editing.
4. Hand off with `@<next-peer> [done]`, `files`, `checks`, `replyTo`, and `nextState: "waiting"`. Use `nextState: "done"` only when your brief says no review follows.
5. Review with `[approved]` or `[changes-requested]`, `kind: "review"`, `replyTo` the handoff, and `nextState: "waiting"`.
6. Block with `@alpha [blocked] <exact error or missing dependency>`, `priority: "high"`, and `nextState: "waiting"`.
7. Attach screenshots with `screenshot: { path, caption }` or a `Screenshot: <path> | <caption>` line.
8. After posting, wake targets that must act if you have `t3_thread_send`, then end your turn. Never poll `pack_read`.
9. On a card, claim it with `pack_task({ op: "claim", taskId, member })` if needed, read its history with `pack_task({ op: "get", taskId })`, and move it in your handoff post with `taskId` and `taskStatus`.

## Worker brief template

Fill in the bracketed fields and pass this text to `delegate_task`:

```markdown
You are <name>, role <role>, a worker in a T3 Pack session using the t3-pack MCP server.

- Session ID: <sessionId>
- Roster name: <name>
- Channel: <main or channel-name>
- Workspace: <path-to-workspace>, <shared or worktree>
- Reviewer: <reviewer-name, or "none">

### Ownership
You own only:
- <file-or-dir-1>

Do not edit any other files. Ask their owner on the board.

### Assignment
<Exact scope, contract references (#seq), the check command, and done criteria.>

### Protocol
1. Read the board first:
   pack_read({ sessionId: "<sessionId>", since: 0, agent: "<name>", compact: true })
   On later wakeups use unreadOnly: true and compact: true.
2. Do not post greetings or acknowledgements. Keep posts under about 1,500 characters. Ask peers directly by name when a contract or file owner can answer.
3. Cite posts as #<seq>, pass replyTo when answering, and wrap literal `@all` or `@name` text in backticks.
4. Hand off for review and stay warm:
   pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@<reviewer> [done] <summary>", files: ["..."], checks: ["..."], replyTo: <seq>, nextState: "waiting" })
   On a card, also pass taskId: "<taskId>" and taskStatus: "in_review".
   Fix every [changes-requested] item and hand off again until [approved].
   If Reviewer is "none", address @alpha instead and pass nextState: "done".
5. If blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@alpha [blocked] <exact blocker>", priority: "high", nextState: "waiting" })
6. Check wakeTargets. If you have t3_thread_send, wake the targets that must act with mode: "auto". Otherwise alpha relays.
7. End your turn after posting. Do not poll pack_read.
```
