(() => {
  "use strict";

  // Read-only Kanban view. Every node is built with createElement / createElementNS via ctx.el.
  const COLUMNS = [
    ["todo", "To Do"],
    ["in_progress", "In Progress"],
    ["in_review", "In Review"],
    ["blocked", "Blocked"],
    ["done", "Done"],
  ];
  const STATUS_LABELS = Object.fromEntries(COLUMNS);

  const getTasks = (session) => (Array.isArray(session?.tasks) ? session.tasks.filter((t) => t && t.id) : []);
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);

  // Mirrors the store's TaskBoardSummary: ready = todo with no unresolved deps; blocked = blocked status or unfinished with unresolved deps.
  function summarizeTasks(tasks) {
    const byId = new Map(tasks.map((t) => [String(t.id).toLowerCase(), t]));
    const unresolved = new Map();
    const counts = { todo: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0 };
    const readyIds = [];
    const blockedIds = [];
    for (const t of tasks) {
      const deps = list(t.blockedBy).filter((d) => {
        const dep = byId.get(d.toLowerCase());
        return dep && dep.status !== "done";
      });
      unresolved.set(t.id, deps);
      if (counts[t.status] != null) counts[t.status] += 1;
      if (t.status === "todo" && deps.length === 0) readyIds.push(t.id);
      if (t.status === "blocked" || (t.status !== "done" && deps.length > 0)) blockedIds.push(t.id);
    }
    return { total: tasks.length, counts, readyIds, blockedIds, byId, unresolved };
  }

  function matches(task, ctx, summary) {
    const s = ctx.state;
    const people = [...list(task.assignees), ...list(task.reviewers)];
    if (s.kanbanMember !== "all" && !people.includes(s.kanbanMember)) return false;
    if (s.kanbanWorkstream !== "all" && task.workstream !== s.kanbanWorkstream) return false;
    if (s.kanbanReadyOnly && !summary.readyIds.includes(task.id)) return false;
    const q = s.kanbanQuery.trim().toLowerCase();
    if (!q) return true;
    const hay = [task.id, task.title, task.description, task.workstream, ...list(task.owns), ...people];
    return hay.some((v) => String(v || "").toLowerCase().includes(q));
  }

  function memberChip(ctx, name, cls, withWolf) {
    const { el } = ctx;
    const m = ctx.membersMap.get(name);
    const st = m ? (ctx.blockedSet.has(name) && !ctx.isRetired(ctx.normState(m.state)) ? "blocked" : ctx.normState(m.state)) : "waiting";
    const label = ctx.displayName(name, m?.role);
    const model = m ? [m.provider, m.model].filter(Boolean).join(" / ") : "";
    const tip = [`@${label}`, m?.role, model, m ? st : "not in roster"].filter(Boolean).join(" | ");
    const selected = ctx.state.selectedMember === name ? " is-selected" : "";
    const btn = el("button", `${cls} is-${st}${selected}`, null, { type: "button", title: `Inspect ${tip}` });
    if (withWolf) btn.appendChild(ctx.createWolfSvg(name, m?.role, st, 28, 21));
    btn.append(el("span", "kb-member-name", label), el("span", `kb-state-dot is-${st}`, null, { "aria-hidden": "true" }));
    btn.addEventListener("click", () => ctx.toggleMember(name));
    return btn;
  }

  function buildCard(task, ctx, summary) {
    const { el } = ctx;
    const deps = list(task.blockedBy);
    const unresolved = summary.unresolved.get(task.id) || [];
    const isFlash = ctx.state.flashTaskId && String(ctx.state.flashTaskId).toLowerCase() === String(task.id).toLowerCase();
    const card = el("article", `kb-card is-${task.status}${task.priority === "urgent" ? " is-urgent" : ""}${isFlash ? " is-flash" : ""}`, null, { id: `task-${task.id}`, "aria-label": `${task.id} ${task.title || ""}` });

    const head = el("div", "kb-card-head");
    head.appendChild(el("span", "kb-id", task.id));
    if (task.priority === "high" || task.priority === "urgent") head.appendChild(el("span", `kb-priority is-${task.priority}`, task.priority));
    if (task.workstream) head.appendChild(el("span", "kb-workstream", task.workstream, { title: `Workstream ${task.workstream}` }));
    // Waiting cards need no pill: the dependency row already says "Blocked by <id>".
    if (task.status === "todo" && unresolved.length === 0) head.appendChild(el("span", "kb-ready is-ready", "Ready"));
    card.appendChild(head);

    card.appendChild(el("h4", "kb-title", task.title || task.id));
    if (task.description) card.appendChild(el("p", "kb-desc", ctx.truncate(String(task.description).replace(/\s+/g, " ").trim(), 180), { title: task.description }));

    const assignees = list(task.assignees);
    const stack = el("div", "kb-assignees", null, { "aria-label": "Assignees" });
    if (assignees.length === 0) stack.appendChild(el("span", "kb-unassigned", "Unassigned"));
    for (const name of assignees) stack.appendChild(memberChip(ctx, name, "kb-wolf-chip", true));
    card.appendChild(stack);

    const reviewers = list(task.reviewers);
    if (reviewers.length > 0) {
      const row = el("div", "kb-row");
      row.appendChild(el("span", "kb-row-label", "Rev", { title: "Reviewers" }));
      const chips = el("div", "chip-row");
      for (const name of reviewers) chips.appendChild(memberChip(ctx, name, "kb-reviewer", false));
      row.appendChild(chips);
      card.appendChild(row);
    }

    if (deps.length > 0) {
      const chips = el("div", "chip-row kb-deps");
      for (const id of deps) {
        const dep = summary.byId.get(id.toLowerCase());
        const open = unresolved.includes(id);
        const label = open ? `Blocked by ${id}` : `${id} done`;
        const pill = el("button", `kb-dep ${open ? "is-open" : "is-done"}`, null, {
          type: "button",
          title: dep ? `${dep.id}: ${dep.title || ""} (${STATUS_LABELS[dep.status] || dep.status})` : `${id} not found`,
        });
        pill.appendChild(document.createTextNode(label));
        pill.addEventListener("click", () => ctx.jumpToTask(dep ? dep.id : id));
        chips.appendChild(pill);
      }
      card.appendChild(chips);
    }

    const owns = list(task.owns);
    if (owns.length > 0) {
      const chips = el("div", "chip-row");
      for (const f of owns.slice(0, 3)) chips.appendChild(el("code", "meta-chip is-file", f, { title: f }));
      if (owns.length > 3) chips.appendChild(el("span", "meta-chip is-more", `+${owns.length - 3} more`, { title: owns.slice(3).join("\n") }));
      card.appendChild(chips);
    }

    const foot = el("div", "kb-card-foot");
    if (typeof task.lastPostSeq === "number" && task.lastPostSeq > 0) {
      const seq = el("button", "seq-btn", `#${task.lastPostSeq}`, { type: "button", title: `Jump to #${task.lastPostSeq} in Board` });
      seq.addEventListener("click", () => ctx.jumpToPost(task.lastPostSeq));
      foot.appendChild(seq);
    } else foot.appendChild(el("span", "meta-mono", task.createdBy ? `by @${ctx.displayName(task.createdBy)}` : ""));
    const rel = ctx.formatRelative(task.updatedAt || task.createdAt);
    if (rel) foot.appendChild(el("span", "meta-mono", rel, { title: String(task.updatedAt || task.createdAt || "") }));
    card.appendChild(foot);
    return card;
  }

  function buildSelect(ctx, label, value, options, onChange) {
    const sel = ctx.el("select", "speed-select kb-select", null, { "aria-label": label });
    for (const [v, text] of options) sel.appendChild(ctx.el("option", "", text, { value: v }));
    sel.value = value;
    sel.addEventListener("change", () => onChange(sel.value));
    return sel;
  }

  function renderKanban(container, ctx) {
    const { el, state } = ctx;
    const tasks = getTasks(ctx.session);
    const summary = summarizeTasks(tasks);

    if (tasks.length === 0) {
      state.flashTaskId = null;
      const empty = el("div", "empty kb-empty");
      empty.appendChild(ctx.createWolfSvg("alpha", "alpha", "waiting", 64, 48));
      const msg = el("div", "");
      msg.append(document.createTextNode("No Kanban cards yet. alpha or any worker can add cards with "), el("code", "meta-chip", "pack_task"), document.createTextNode("."));
      empty.appendChild(msg);
      container.appendChild(empty);
      return;
    }

    // Make sure a jump target is visible even if the current filters hide it.
    const flashId = state.flashTaskId ? String(state.flashTaskId).toLowerCase() : null;
    const target = flashId ? summary.byId.get(flashId) : null;
    if (target && !matches(target, ctx, summary)) {
      state.kanbanQuery = "";
      state.kanbanMember = "all";
      state.kanbanWorkstream = "all";
      state.kanbanReadyOnly = false;
    }

    const people = new Set(ctx.membersMap.keys());
    const streams = new Set();
    for (const t of tasks) {
      for (const n of [...list(t.assignees), ...list(t.reviewers)]) people.add(n);
      if (t.workstream) streams.add(t.workstream);
    }
    if (state.kanbanMember !== "all" && !people.has(state.kanbanMember)) state.kanbanMember = "all";
    if (state.kanbanWorkstream !== "all" && !streams.has(state.kanbanWorkstream)) state.kanbanWorkstream = "all";

    // Toolbar
    const toolbar = el("div", "kb-toolbar");
    const searchRow = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search cards, files, members", value: state.kanbanQuery, "aria-label": "Search Kanban cards" });
    wrap.append(ctx.createSearchSvg(), input);
    searchRow.appendChild(wrap);
    toolbar.appendChild(searchRow);

    const controls = el("div", "kb-controls");
    const memberOpts = [["all", "All members"], ...Array.from(people).sort().map((n) => [n, `@${ctx.displayName(n, ctx.membersMap.get(n)?.role)}`])];
    const streamOpts = [["all", "All workstreams"], ...Array.from(streams).sort().map((w) => [w, w])];
    controls.append(
      buildSelect(ctx, "Filter by member", state.kanbanMember, memberOpts, (v) => { state.kanbanMember = v; fill(); }),
      buildSelect(ctx, "Filter by workstream", state.kanbanWorkstream, streamOpts, (v) => { state.kanbanWorkstream = v; fill(); }),
    );
    const readyBtn = el("button", `toggle-btn${state.kanbanReadyOnly ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(state.kanbanReadyOnly) });
    const track = el("span", "toggle-track");
    track.appendChild(el("span", "toggle-thumb"));
    readyBtn.append(track, document.createTextNode("Ready only"));
    readyBtn.addEventListener("click", () => {
      state.kanbanReadyOnly = !state.kanbanReadyOnly;
      readyBtn.classList.toggle("is-on", state.kanbanReadyOnly);
      readyBtn.setAttribute("aria-pressed", String(state.kanbanReadyOnly));
      fill();
    });
    controls.appendChild(readyBtn);

    const chips = el("div", "kb-summary");
    const blockedN = summary.blockedIds.length;
    // Zero counts are noise; Done always shows as the progress anchor.
    for (const [n, text, cls] of [
      [summary.readyIds.length, `${summary.readyIds.length} ready`, "is-ready"],
      [summary.counts.in_progress, `${summary.counts.in_progress} in progress`, "is-working"],
      [summary.counts.in_review, `${summary.counts.in_review} in review`, "is-review"],
      [blockedN, `${blockedN} blocked`, "is-blocked"],
      [summary.total, `${summary.counts.done}/${summary.total} done`, "is-done"],
    ]) if (n > 0) chips.appendChild(el("span", `kb-stat ${cls}`, text));
    controls.appendChild(chips);
    toolbar.appendChild(controls);
    container.appendChild(toolbar);

    const board = el("div", "kb-board");
    container.appendChild(board);

    function fill() {
      board.replaceChildren();
      const visible = tasks.filter((t) => matches(t, ctx, summary));
      let flashNode = null;
      for (const [status, label] of COLUMNS) {
        const cards = visible.filter((t) => t.status === status);
        const col = el("section", `kb-col is-${status}`, null, { "aria-label": `${label} column` });
        const head = el("header", "kb-col-head");
        head.append(el("span", "kb-col-accent", null, { "aria-hidden": "true" }), el("span", "kb-col-title", label), el("span", "tab-count kb-col-count", String(cards.length)));
        col.appendChild(head);
        const body = el("div", "kb-col-body");
        if (cards.length === 0) body.appendChild(el("div", "kb-col-empty", "No cards"));
        for (const t of cards) {
          const node = buildCard(t, ctx, summary);
          if (node.classList.contains("is-flash")) flashNode = node;
          body.appendChild(node);
        }
        col.appendChild(body);
        board.appendChild(col);
      }
      if (visible.length === 0) board.appendChild(el("div", "empty kb-nomatch", "No cards match these filters."));
      state.flashTaskId = null; // unknown or deleted ids must not fire later
      if (flashNode) {
        requestAnimationFrame(() => flashNode.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" }));
      }
    }

    input.addEventListener("input", () => { state.kanbanQuery = input.value; fill(); });
    fill();
  }

  window.PackKanban = { renderKanban, summarizeTasks, STATUS_LABELS };
})();
