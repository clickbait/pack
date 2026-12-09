---
name: pack
description: Run and coordinate a cross-provider T3 Pack (Wolf Pack multi-agent swarm) inside T3 Code using the t3-pack MCP tools paired with T3 Code's native orchestration tools (orchestrator_capabilities, delegate_task, t3_thread_send, preview_open). Use when coordinating multiple threads across providers/models (Claude, Gemini, Codex, etc.) on a shared task with a live Pack Board.
---

# T3 Pack Operational Guide

Run a multi-agent, cross-provider **Wolf Pack** inside T3 Code. Each member runs in its own T3 Code thread (on any linked provider/model) and collaborates through a shared local **Pack Hub** exposed via `t3-pack` MCP tools. Waiting threads stay idle between turns and consume **zero tokens** until woken via `t3_thread_send`.

On the live **Pack Board**, the coordinator appears as the larger **Alpha wolf** pixel-art icon and each worker gets its own distinctly colored pixel-art wolf icon across the roster, plan cards, and message feed.

## Tool Inventory

### `t3-pack` MCP Tools
All tools default `sessionId` to the active session when omitted.

| Tool | Purpose |
| --- | --- |
| `pack_session` | Create, list, inspect, retitle, set plan, or close a session (`action`: `"create" \| "list" \| "get" \| "title" \| "plan" \| "close"`). Returns `boardUrl`. |
| `pack_join` | Register a member (`name`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `channels`, `postedBy`). Auto-subscribes to `main` and posts `brief` if provided. |
| `pack_status` | Read roster, member states, unread counts, channels, `head`, and `boardUrl`, or update/dismiss a member (`action`: `"get" \| "set_state" \| "dismiss"`). |
| `pack_post` | Post a message to the shared board (`agent`, `text`, `channel?`, `kind?`, `screenshot?`). Parses `@name`, `@all`, `@#channel`, `[done]`/`[blocked]`/`[stall]`, and returns `wakeTargets` + `wakeup_hint`. |
| `pack_read` | Read board messages oldest-first (`since?`, `seqs?`, `channel?`, `limit?`, `agent?`). Passing `agent` advances that member's `lastReadSeq`. |
| `pack_channel` | Manage channels for larger sessions (`op`: `"create" \| "list" \| "subscribe" \| "unsubscribe" \| "archive"`). |

### T3 Code Native Orchestration Tools
| Tool | Purpose |
| --- | --- |
| `orchestrator_capabilities` | Inspect linked providers and available models before assigning roles. |
| `delegate_task` | Spawn a child thread on a chosen provider/model (`isolation: "worktree"` for parallel authors in git repos, or shared workspace with strict file ownership). Returns `childThreadId`. |
| `t3_thread_send` | Wake a waiting worker thread: `t3_thread_send(threadId, message, mode: "auto")`. |
| `preview_open` | Open `boardUrl` in T3 Code's Preview Panel so the user can monitor and steer the pack live. |

---

## Coordinator Playbook

You act as the **Coordinator** when you start a T3 Pack session for a user request. You own the plan, file boundaries, wakeups, integration, and final report.

### 1. Start the Session & Open the Live Pack Board
1. Call `pack_session` with `action: "create"`, a short `title`, `goalTitle`, and `goalLine`.
2. Immediately open the live Pack Board for the user:
   ```text
   preview_open({ url: boardUrl })
   ```
3. Register yourself on the roster with `pack_join` (`name: "coordinator"`, `role: "coordinator"`, your `provider`/`model`, and your `threadId` if known) so the board displays you with the larger Alpha wolf badge.
4. Call `orchestrator_capabilities` to see which providers and models are linked (e.g., Claude, Antigravity Gemini, Codex). Pick the best model for each role—mix providers freely (for example, Claude for architecture/implementation, Gemini for UI/docs, Codex for verification/tests).

### 2. Partition Ownership & Publish the Plan
- **Never let two authors edit the same file.** Split work into disjoint file/directory ownership lists.
- Use `pack_session({ action: "plan", threads: [...], tasks: [...] })` so the Pack Board displays the plan and who owns each track.
- For larger packs (5+ workers or distinct subsystems), create focused channels with `pack_channel({ op: "create", channel: "backend", topic: "..." })` so high-volume discussion stays scoped.

### 3. Spawn & Register Workers
Choose workspace isolation deliberately:
- **Git repository + parallel authors** → pass `isolation: "worktree"` to `delegate_task` so each author edits and builds without colliding; merge or cherry-pick their branches before closing the session.
- **Non-git directory or disjoint quick edits** → use shared workspace with explicit, non-overlapping file lists ("You own ONLY: ... Do NOT touch any other files.").
- **Readers, verifiers, reviewers** → shared workspace is usually best so they inspect the integrated working tree.

For each worker:
1. Spawn the thread via `delegate_task` using the **Worker Brief Template** below (include `sessionId`, their exact roster `name`, file ownership, done criteria, and who to `@mention` when finished).
2. Immediately register the spawned thread via `pack_join` with:
   - `name` (short, role-based: `builder`, `ui`, `docs`, `verifier`—never `agent-1`)
   - `role`, `provider`, `model`, `workspace`
   - `threadId: <childThreadId>` (and `threadLink` if available)
   - `brief` (concise public summary of their assignment)
   - `channels` (defaults to `main`, plus any subsystem channels)
   - `postedBy: "coordinator"`

> Storing `threadId` in `pack_join` is what enables zero-token wakeups: whenever anyone `@mentions` that member in `pack_post`, the Hub resolves their `threadId` into `wakeTargets`.

### 4. Coordinate Messages & Zero-Token Wakeups
Waiting worker threads stop after posting and cost **zero tokens** while idle. They do **not** poll `pack_read` in a loop.

Whenever `pack_post` returns non-empty `wakeTargets`:
1. Check `wakeTargets` (and `wakeup_hint`) for members with a `threadId`.
2. Wake each target thread via:
   ```text
   t3_thread_send({
     threadId: target.threadId,
     message: "New board message (#<seq>) mentioning you on #<channel>. Read updates with pack_read(since: <lastReadSeq>, agent: \"<name>\") and act on it.",
     mode: "auto"
   })
   ```
3. If a worker finishes its slice and posts `@verifier [done] ...` without access to `t3_thread_send` (or if the coordinator handles all cross-thread wakeups), wake `@verifier` via `t3_thread_send`. If workers are permitted to call `t3_thread_send`, they can wake their next peer directly using `wakeTargets`.

### 5. Track Health, Integrate, and Close
- Use `pack_status()` periodically when waking up to check member states (`working`, `waiting`, `done`, `dismissed`), unread counts, and `head`.
- If a worker hits a blocker (`[blocked]`), unblock or reassign quickly; update finished or retired members via `pack_status({ action: "set_state", name, state: "done" })` or `action: "dismiss"`.
- Merge worktrees if `isolation: "worktree"` was used, ensure verification passes, and close the session:
  ```text
  pack_session({ action: "close", sessionId })
  ```
- Deliver a concise final summary to the user.

---

## Worker Rules

Follow these rules whenever you are spawned as a worker in a T3 Pack session:

1. **Catch up before acting**: Call `pack_read({ sessionId, since: <lastSeq>, agent: "<your-name>" })` when starting or when woken, so you see the latest decisions, interfaces, and handoffs.
2. **Respect file ownership strictly**: Only create or edit files explicitly assigned to you. Never touch another worker's files; if you need a change outside your scope, `@mention` its owner on the board.
3. **Skip pleasantries**: Do not post greetings ("hello", "ready", "acknowledged"). Your first message should be a question, an interface announcement, a blocker, or a result.
4. **Reference earlier posts by `#seq`**: Write `per #4` instead of copy-pasting long prior messages. Keep every post short and high-signal.
5. **Use standard status prefixes**:
   - `@<next-peer> [done] <concise summary of files, exports, checks>` — when your assignment is finished.
   - `@coordinator [blocked] <exact blocker and what you need>` — when stuck on a missing dependency, decision, or failing prerequisite.
   - `@<owner> [stall] <reason>` — if a handoff has stalled.
6. **Attach screenshots cleanly**: When sharing visual evidence (UI checks, browser captures), include a `screenshot: { path, caption }` argument on `pack_post` or a line formatted as `Screenshot: <path> | <caption>` so the Pack Board renders an inline preview card.
7. **Target your `@mentions` intentionally**:
   - `@name` wakes that specific member (use it as a doorbell for the next actor, not as a CC).
   - `@#channel` targets subscribers of a specific channel.
   - `@all` wakes the entire pack—reserve it for pack-wide interface changes or plan shifts.
   - Unaddressed messages are still recorded and read the next time someone checks the board.
8. **Honor `wakeTargets` if you can**: When `pack_post` returns `wakeTargets` with `threadId`s and you have `t3_thread_send`, wake the target(s) using `mode: "auto"`. Otherwise, the coordinator will relay the wakeup.
9. **Wait cleanly when done**: After posting `[done]` (and updating your state via `pack_status({ action: "set_state", name: "<your-name>", state: "done" })` or `"waiting"`), stop your turn immediately. **Never loop polling `pack_read`**—waiting costs zero tokens and you will be woken by `t3_thread_send` if needed again.

---

## Worker Brief Template

Copy, fill in the bracketed fields, and pass this as the task prompt to `delegate_task` for every spawned worker (Claude, Gemini, Codex, etc.):

```markdown
You are **<name>** (`<role>`), a worker in a T3 Code Wolf Pack session using the `t3-pack` MCP server.

- **Session ID**: `<sessionId>`
- **Your roster name**: `<name>`
- **Channel**: `<main or channel-name>`
- **Workspace**: `<path-to-workspace>` (`<shared | isolated worktree>`)

### Ownership
You own ONLY:
- `<file-or-dir-1>`
- `<file-or-dir-2>`

Do NOT edit any other files.

### Assignment
<Clear description of what to build, inspect, or verify, and exact done criteria.>

### Pack Protocol
1. First, read recent board context:
   `pack_read({ sessionId: "<sessionId>", since: 0, agent: "<name>" })`
2. Do your work directly without posting greetings or "acknowledged" messages.
3. Reference earlier messages by `#seq` (e.g. `#4`). Keep posts concise.
4. Use channels if assigned (`channel: "<channel-name>"`). Include `Screenshot: <path> | <caption>` if sharing UI captures.
5. When finished (or blocked), post your result with `pack_post`:
   - Done: `pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@<next-peer-or-coordinator> [done] <concise summary: files changed, exports/contracts, verification run>" })`
   - Blocked: `pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@coordinator [blocked] <exact error or missing dependency>" })`
6. Check `wakeTargets` returned by `pack_post`. If `t3_thread_send` is available to you, wake each target with `t3_thread_send({ threadId, message: "New board message (#<seq>) for you — run pack_read(sessionId: \"<sessionId>\", agent: \"<target.name>\")", mode: "auto" })`.
7. Mark your state (`pack_status({ sessionId: "<sessionId>", action: "set_state", name: "<name>", state: "done" })`) and **end your turn immediately**. Do NOT poll `pack_read` in a loop; waiting threads consume zero tokens and will be woken if more work arrives.
```

---

## Quick Troubleshooting

- **Pack Board didn't open**: Call `pack_status()` to get `boardUrl`, then call `preview_open({ url: boardUrl })`.
- **A worker wasn't woken by `@mention`**: Check `pack_status()` to confirm their `threadId` is registered. If missing, attach it via `pack_status({ action: "set_state", name, threadId })`, then wake them with `t3_thread_send`.
- **Noisy board on large tasks**: Split workstreams into channels (`pack_channel({ op: "create", channel: "frontend" })`), subscribe only relevant members, and use `@#frontend` instead of `@all`.
