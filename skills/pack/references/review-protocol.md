# Review and handoff

Use pack_handoff for new card work. The hub records the post, evidence, card state and worker handoff in one write.

```js
pack_handoff({
  sessionId, agent: "cache", taskId: "tiles", text: "Offline reads use the last complete region.",
  files: ["src/cache.ts"],
  evidence: {
    verdict: "submit", revision: "a3bc419",
    acceptanceCriteria: ["An interrupted update preserves the last complete region"],
    results: [{command: "npm test -- cache", passed: true}],
    knownLimitations: ["No device test"]
  }
})
```

- Use submit for a reviewed card and complete for an unreviewed card. Only submit passing work. For a failing check, report a blocker and keep the card open.
- The lead launches a fresh reviewer for this submission. Include the actual diff, workspace and base. Verify that the reviewer sees the submitted files. A clean shared checkout cannot establish what changed in an isolated worktree.
- A reviewer independently runs checks, quotes the same revision and criteria in the same order, and passes replyTo with the submission number. Use approve for passing work. Put optional improvements in suggestions. Use changes with blocking findings or failed results for defects.
- One assigned independent approval completes the card. For several mandatory reviews, create separate dependent review cards. Never approve your own work.
- Fixes go to the owner. A new submission cites the changes request. After two rounds, reassess the scope, approach or missing evidence with the lead.
- A changed scope, assignment or integrated revision invalidates the old review. Reopening a dependency returns its completed and in-review descendants to todo. Recheck them in dependency order before closing. Compare the actual files. The hub cannot inspect the checkout.
- Include usage only when the provider reports it. Send incremental tokens, costUsd and durationMs once per turn, never cumulative totals. Missing cost means unknown.

For questions and blockers use pack_post. A blocker names the owner and lead, states what failed and gives the next action.
A later reply resolves it. A proposal needs a decision reply. Use explicit kind for quoted tags.
The hub computes notification targets. The runtime decides how to deliver them.
