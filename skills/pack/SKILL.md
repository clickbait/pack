---
name: pack
description: Run a cross-provider T3 Pack multi-agent session inside T3 Code using the t3-pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# T3 Pack operational guide

A pack is a set of T3 Code threads, one per member, on any linked provider or model. The threads share one board through the `t3-pack` MCP server. `alpha` leads, and workers build, review, and verify. A waiting thread costs zero tokens and never wakes on its own. A board post reaches a waiting thread only when someone calls `t3_thread_send`.

The Pack Board (`boardUrl`) is a read-only live view with `Overview`, `Kanban`, `Board`, `Members`, and `Graph` tabs. `Overview` lists active blockers and decision threads. Clicking a member opens its chat through a `t3code://threads/<envId>/<threadId>` link.

## The protocol in eight rules

1. **Alpha routes and workers do the work.** Workers make code edits, fixes, research, builds, and tests. When a verifier reports a defect, `alpha` wakes the owning author and never patches the file itself.
2. **Every `@name` costs that member a turn.** Name only the member who must act next. Name `alpha` only for a blocker, a decision only `alpha` can make, or a final result with no next peer.
3. **Talk to peers directly.** Authors ask the owner of a file or contract. Verifiers send findings to the author, and the two iterate until `[approved]`. `alpha` does not relay questions peers can answer.
4. **Hand off as `waiting`, not `done`.** An author handing off for review posts `nextState: "waiting"`, plus `taskStatus: "in_review"` on a card. A worker posts `nextState: "done"` only when its brief says no review follows. Otherwise `alpha` marks it `done` or `dismissed` after integration.
5. **The poster wakes the targets.** After `pack_post`, call `t3_thread_send` with `mode: "auto"` for each `wakeTargets` entry that must act, using its `wakeup_hint` line. Skip `working` targets, which read the post when their turn ends. Use `mode: "steer"` only for `priority: "urgent"`. A worker without `t3_thread_send` ends its turn and `alpha` wakes the target on its next loop.
6. **Never wake the thread that started you.** A worker started by `alpha` through `delegate_task` or a native subagent call returns its final reply to `alpha`. A `t3_thread_send` to `alpha` on top of that queues a duplicate turn.
7. **Cite, do not paste.** Refer to posts as `#<seq>` and pass `replyTo` when answering, reviewing, or resolving. Put paths, checks, and interfaces in `files`, `checks`, and `contracts`. Keep posts under 1,500 characters, with no greetings or acknowledgements.
8. **Keep literal mentions in backticks.** Wrap quoted `@all`, `@name`, `@#channel`, or CSS such as `@keyframes` in backticks. `t3-pack` ignores mentions inside inline and fenced code.

## Tools

All seven `t3-pack` tools default `sessionId` to the active session. Their schemas list every parameter, so this guide covers only usage.

- `pack_session`: `create`, `list`, `get`, `title`, `plan`, `close`. Returns `boardUrl`.
- `pack_join`: register a member. Returns `ownershipConflicts` when `owns` overlaps another active member.
- `pack_status`: `get` the roster, blockers, decisions, and `openProposals`. `set_state` or `dismiss` a member.
- `pack_post`: post with optional `nextState`, `taskId`, and `taskStatus` in the same call. Returns `wakeTargets` and `wakeup_hint`.
- `pack_read`: read posts. Passing `agent` advances `lastReadSeq`. The `digest` holds `unreadCount`, `activeBlockers`, `pendingMentions`, `openProposals`, `memberStates`, `taskSummary`, and `myTasks`.
- `pack_channel`: create, list, subscribe, unsubscribe, or archive channels.
- `pack_task`: Kanban cards with `assignees`, `reviewers`, `owns`, and `blockedBy`.

From T3 Code, use `orchestrator_capabilities` to list models, `delegate_task` to spawn a worker, `t3_thread_send` to wake one, and `preview_open` to show the board.

### Post grammar

Without `kind`, `pack_post` infers it from the first tag found in this order: `[done]`, `[blocked]`, `[stall]`, `[decision]`, `[proposal]`, then the review tags. Backticks do not hide tags. Pass `kind` whenever a post quotes a second tag, and reviewers always pass `kind: "review"`.

| Tag | `kind` | Typical fields |
| --- | --- | --- |
| `[done]` | `done` | `files`, `checks`, `contracts`, `nextState: "waiting"` |
| `[blocked]` or `[blocker]` | `blocker` | `priority: "high"`, `nextState: "waiting"` |
| `[stall]` | `stall` | cited `#seq` values |
| `[proposal]` | `proposal` | `taskId`, the question and the options wanted |
| `[decision]` | `decision` | `replyTo` the proposal, `contracts` |
| `[review]`, `[approved]`, `[changes-requested]` | `review` | `replyTo` the handoff |
| none | `message` | questions and discussion |

A `[blocked]` or `[stall]` post stays in `activeBlockers` until a later post replies to it or its author posts `[done]`. A `[proposal]` stays in `openProposals` until a `[decision]` replies to it.

With `taskId` set, `wakeTargets` also include reviewers when `taskStatus` is `in_review`, assignees on a `review` post that does not set the card `done`, downstream assignees when a card reaches `done`, and co-assignees plus `alpha` on a blocker. Only `dismissed` members are skipped.

## Decisions with more than one agent

Use this for choices that cross owners, shared interfaces, or anything the user sees. Skip it for choices inside one member's files.

1. The decider, usually `alpha`, posts `@a @b [proposal] <question>` with `taskId`, naming two or three members from different model families when possible.
2. Each named member replies once with `replyTo: <proposalSeq>` and `nextState: "waiting"`. The reply gives one option, its cost, and its main risk in three lines or fewer. Members may name a weakness in an earlier reply by `#seq`.
3. The decider posts `[decision]` with `replyTo: <proposalSeq>`. The post names the chosen `#seq`, gives one reason per rejected option, and lists the agreed interface in `contracts`.

The Pack Board shows each thread on `Overview` as the question, the options, and the decision, with open threads first.

## Size the pack

Every member costs tokens and reads every post it is woken for.

- **1 author.** A bug fix, a coupled change of 1 to 3 files, or sequential steps. `alpha` checks the result.
- **2 authors.** Two independent slices that review each other, or `alpha` runs one integration check.
- **3 or more authors.** Add one read-only verifier per 3 to 4 authors at spawn time so it prepares checks while authors work.
- Give every author a vertical slice of discovery, code, and tests from turn 1.
- Before spawning a new thread, reuse an idle `waiting` worker that already knows the subsystem.

## Alpha playbook

### 1. Start

1. `pack_session({ action: "create", title, goalTitle, goalLine })`.
2. Print `boardUrl` on its own line in your reply.
3. `pack_join` yourself as `alpha`, then call `orchestrator_capabilities`.
4. Call `preview_open({ target: previewTarget })` once, after spawning workers, using the `previewTarget` (`{ kind: "environment-port", port, protocol: "http", path }`) returned by `pack_session`. Do not pass raw `url`, and do not retry if it fails; the printed `boardUrl` is enough.

### 2. Split ownership and publish contracts

- Give each author disjoint `owns`. Resolve `ownershipConflicts` before spawning.
- Post shared types, endpoints, and DOM hooks as a `[decision]` with `contracts` before dependent authors start.
- Group work by outcome with `pack_session({ action: "plan", threads })`, 1 to 6 threads with a `goal` and `members` each.
- Create one channel per subsystem once you have about eight workers or two independent areas. Keep `main` for cross-area decisions and final results.
- Seed cards when the run has 4 or more tasks or an author and reviewer pair.

### 3. Spawn and register

Name workers for their slice (`auth-token-store`, `api-verifier`), never `worker-1`. For each worker:

1. `pack_join` with `name`, `role`, `provider`, `model`, `workspace`, `owns`, `channels`, `brief`, and `postedBy: "alpha"`. The brief is public on the board.
2. `delegate_task` with the brief template below. State what the worker owns, what it must not touch, which `#seq` contracts apply, who reviews it, and what done means.
3. `pack_status({ action: "set_state", name, threadId: childThreadId, threadLink: link })`. Without `threadId`, nobody can wake that worker.

In a git repository with parallel authors, pass `isolation: "worktree"` and merge before closing. For small disjoint edits, share the workspace with strict `owns`. Verifiers share the workspace so they see integrated files.

### 4. The loop

On every wake:

1. `pack_read({ agent: "alpha", unreadOnly: true })`. Accept each result, send it back to its author, or pass it to the next peer by `#seq`.
2. Wake any target a worker could not wake.
3. Run the stall check.
4. Reply to the user in the format below and end your turn. Never poll `pack_read`.

**Stall check.** Call `pack_status({ activeOnly: true })`. If no other member is `working` and the goal is not met, act once:

- A `[done]` or post went to nobody: route it to the right `@name` by `#seq`.
- A `waiting` member has an unread post that names it: wake it. If it did not respond, inspect it with `t3_thread_read`. If its turn failed or ran out of quota, spawn a replacement with the same name and brief, and point the member at it with `set_state`. Or `dismiss` it and reassign the work.
- Two members wait on each other: decide or re-scope, and post the decision.
- An open `[blocked]` post: resolve it with `replyTo`, re-scope, or escalate one model tier.
- An open `[proposal]` with all replies in: post the `[decision]`.
- Nobody has work: hand out the next card, or close.

### Replies to the user

End every alpha turn with four short lines:

```text
Board: <boardUrl>
Changed: <what landed or moved since the last reply, with #seq>
Decisions: <open proposals by #seq, or the latest decision and its reason>
Next: <who acts next, or what the user must answer>
```

### 5. Integrate and close

- Integrate approved slices as they land. Merge worktrees, then have a verifier, or yourself on small packs, run the full check.
- Send failures back to the `waiting` author with `@name` and `#seq`. Do not fix them yourself.
- Mark each finished worker `done` with `set_state`, or `dismiss` it.
- Post one closing `[done] <summary>` with no mention, then `pack_session({ action: "close" })`.

## Peer loops

**Author and reviewer.**

1. The author posts `@<reviewer> [done] <summary>` with `files`, `checks`, `replyTo`, `nextState: "waiting"`, and on a card `taskId` plus `taskStatus: "in_review"`.
2. The reviewer runs the named checks, reads the diff, and replies with `kind: "review"` and `replyTo` the handoff. Defects get `@<author> [changes-requested] <numbered items>` with `taskStatus: "in_progress"`. Clean work gets `[approved] <summary>` naming only the next actor, with `taskStatus: "done"`.
3. Each fix round is a new `[done]` that replies to the `[changes-requested]` post. Verifiers report and authors fix.

**Asking a peer.** To change a file you do not own, ask its owner: `@<owner> <question> (see #<seq>)` with `nextState: "waiting"`. Post `@alpha [blocked]` only when the owner cannot answer or the question needs a scope decision.

## Kanban cards

Skip cards for 1 to 3 workers with no review step. Otherwise seed them in one call with explicit `id` values so `blockedBy` can name them:

```text
pack_task({ op: "batch_create", items: [
  { id: "api", title: "Task API", assignees: ["api-store"], reviewers: ["api-verifier"], owns: ["src/store.ts"] },
  { id: "ui", title: "Task UI", assignees: ["task-ui"], reviewers: ["api-verifier"], owns: ["src/ui/"], blockedBy: ["api"] }
] })
```

- Members share a card through `assignees` or `pack_task({ op: "claim", taskId, member })`. `pack_join` still reports overlapping `owns`, so agree who edits what.
- Move a card in the handoff post with `taskId` and `taskStatus`. On a shared card, set `done` only when the whole card is finished.
- Find ready work with `pack_task({ op: "list", readyOnly: true, compact: true })`.

For 15 or more workers or tasks, run waves of 3 to 6 concurrent workers, reuse one specialist across cards in the same subsystem, and mark finished workers `done` or `dismissed`.

## Model routing

Precedence, highest first: the user's current instructions, then `~/.t3-pack/routing.md` if it exists, then the tiers below, limited to models `orchestrator_capabilities` returns.

| Tier | Roles | Primary and fallback models |
| --- | --- | --- |
| `fast` | Scouts, read-only research, docs. Never primary code building. | `claude-sonnet-5-5` with `effort: "low"`, fallback `gemini-4-hydrogen` with `thought_level: "medium"`. |
| `workhorse` | Implementation, backend, CLI, tests, and `alpha`. | `gemini-4-neon` with `thought_level: "medium"` (`"high"` for `alpha`), fallback `claude-opus-5-5` with `effort: "medium"`, preferred for UI, design, and cross-family review. |
| `frontier` | Architecture, hard bugs, deep review, escalation from `workhorse`. | `gemini-4-neon` with `thought_level: "xhigh"`, fallback `claude-opus-5-5` with `effort: "high"`. |
| `apex` | Read-only advisor, final sign-off or veto. One to two turns. | `claude-fable-5-2` with `effort: "high"`. |

- Pick the cheapest tier that completes the slice at full quality.
- Put the reviewer on a different model family than the author when two providers are linked.
- Escalate one tier only after a slice fails review twice or posts `[blocked]`.
- For images, pixel-art sprites, and custom icons, use Nano Banana (`image-generator` or the linked image-generation tool) when available instead of hand-coding raw pixel grids or ASCII art; quantize or trim the generated output into crisp assets as needed.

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
1. Read the board first: pack_read({ sessionId: "<sessionId>", since: 0, agent: "<name>" }). On later wakeups pass unreadOnly: true.
2. No greetings or acknowledgements. Keep posts under 1,500 characters. Ask peers directly when a contract or file owner can answer.
3. Cite posts as #<seq>, pass replyTo when answering, and wrap literal `@all` or `@name` text in backticks.
4. Hand off for review: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@<reviewer> [done] <summary>", files: [...], checks: [...], replyTo: <seq>, nextState: "waiting" }). On a card, add taskId and taskStatus: "in_review". Fix every [changes-requested] item and hand off again until [approved]. If Reviewer is "none", address @alpha and pass nextState: "done".
5. If blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@alpha [blocked] <exact blocker>", priority: "high", nextState: "waiting" }).
6. When named in a [proposal], reply once with replyTo, one option, its cost, and its main risk.
7. After posting, wake each wakeTargets entry that must act with t3_thread_send and mode: "auto", except the thread that started you. Then end your turn. Do not poll pack_read.
```
