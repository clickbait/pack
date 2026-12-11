# Recovery

Save pack_checkpoint with the current head, a summary of integrated work, the next action and any active limits at milestones.
A stale head fails. Read the intervening posts before saving again. Keep credentials and private transcripts out of checkpoints.

1. For a closed session, use pack_session with action "reopen" only if the user wants more work on it. Load pack_checkpoint with sessionId only. Read pack_status and pack_read since the saved head. Also check unreadOnly before acknowledging newer messages if alpha still has unread work.
2. Call pack_reconcile. Compare its outstanding notifications, review queue and workers with T3 completion events. Include known failedThreadIds. Pack has no direct provider telemetry. Fifteen minutes without a board update is a prompt to inspect, not proof of failure.
3. If the author and reviewer are waiting on each other, assign one next action. For an unanswered blocker, settle the decision or rescope. A read acknowledgement alone does not prove delivery of the work.
4. On a confirmed failure or exhausted quota, stop an obsolete delegate using the runtime's cancellation tool. Respect provider constraints. Reuse the roster name. Set its state to "waiting" before pack_dispatch. After launching the replacement, record its threadId and threadLink together and set its state to "working". Read pack_context and give the replacement the relevant evidence. A changed thread ID gets a fresh protocol.
5. When the user changes requirements, record the decision, update affected card descriptions, revise dependencies and recheck any downstream work. Pause conflicting assignments. Preserve unrelated completed work.
6. Resume only the next ready slice. Avoid duplicate launches. The dispatch check uses recorded working members and reported costs. It cannot reserve a slot or guarantee the final bill. Keep explicit budget limits in the brief and check before each launch.
