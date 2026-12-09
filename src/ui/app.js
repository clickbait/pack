(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const T3_THREAD_RE = /^t3-thread:\/\/v2\/([A-Za-z0-9._-]+)\/((?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)$/;
  const T3_CODE_RE = /^t3code:\/\/threads\/([A-Za-z0-9._-]+)\/((?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)$/;
  const UNSAFE_PCT_RE = /%(?:00|2e|2f|5c)/i;

  // 24x16 side-profile pixel-art wolf poses (O=outline, D=shadow, M=coat, L=light, E=eye, S/H=alpha ridge)
  const POSES = {
    workingA: {
      y0: 1,
      rows: ".................MO.....|.............O..MML.....|............OM.MMLL.....|............OMMEML......|...........OMMMMMLL.....|..........ODMMMMMLL.....|.........ODMMMMMMLL.....|........ODMMMMMMML......|.......ODMMMMMMMMD......|.L....ODMMMMMMMMD.......|.LM..ODMMMMD.MMMD.......|..MMOODMMMMD..MMD.......|...DDDDMMMD...MMD.......|......ODDDMM..MML.......".split("|"),
    },
    workingB: {
      y0: 0,
      rows: ".................MO.....|.............O..MML.....|............OM.MMLL.....|............OMMEML......|...........OMMMMMLL.....|..........ODMMMMMLL.....|.........ODMMMMMMLL.....|........ODMMMMMMML......|.......ODMMMMMMMMD......|.L....ODMMMMMMMMD.......|.LM..ODMMMMMMMMD........|..MMOODMMMMD.MMMD.......|..DMMODMMMMD..MMD.......|...DDDDMMMD...MMD.......|......ODDDMM..MML.......".split("|"),
    },
    waiting: {
      y0: 8,
      rows: "...............O.O......|........OOOOO..OMM......|......OMMMMMMOOMMMEM....|....OMMMMMMMMMMMMMMMMO..|..OMMMMDMMMMMMMDMMMMLL..|.LLMMMDMMMMMMMMDLLLLLLL.|.LLDDDDDDDDDDDDDMMMMMMO.".split("|"),
    },
    done: {
      y0: 2,
      rows: "...............O.O......|...............OMM......|..............OMMMEMM...|.............ODMMMMMMMO.|............ODMMMMMMLL..|......OO...OODMMMMMLL...|....OMMMOOOOMMMMMMML....|..OMMMMMMMMMMMMMMMML....|.LLMMMD.ODMMDLLLLMMMD...|.LLM....ODMMD....MDMD...|........OD.MD...MD.MD...|.......OD..MD...MD.MD...|.......MO..MO...MO.MO...".split("|"),
    },
  };

  const ALPHA_RIDGE = {
    working: ".....SHHHHHHHHHHHHS.....",
    waiting: ".SHHHHHHHHHHHHHHHHHHHHS.",
    done: ".....SHHHHHHHHHHHHHHHS..",
  };

  const WAVE_GROUPS = [
    ["wave-1", [[20, 1], [21, 2]]],
    ["wave-2", [[21, 0], [22, 1], [22, 2]]],
    ["wave-3", [[22, 0], [23, 1], [23, 2], [22, 3]]],
  ];

  const ALPHA_COAT = { M: "#aeb4bc", L: "#d8dde3", D: "#7b828c", O: "#2e333c", E: "#d9a452", V: "#d9a452", S: "#394252", H: "#556176" };
  const USER_COAT = { M: "#b8c0c8", L: "#e2e7ec", D: "#828a94", O: "#31363f", E: "#d9a452", V: "#b8c0c8" };
  const WORKER_COATS = [
    { M: "#8f959c", L: "#c4c9cf", D: "#636970", O: "#2b2f36", E: "#d4c39a", V: "#c4c9cf" },
    { M: "#9e7e78", L: "#cbb6b1", D: "#6f5550", O: "#302423", E: "#dec49b", V: "#cbb6b1" },
    { M: "#7a8c9b", L: "#b5c3ce", D: "#526270", O: "#232c35", E: "#cfdbe3", V: "#b5c3ce" },
    { M: "#7f8f83", L: "#b8c4bb", D: "#56645a", O: "#242c27", E: "#d4cfa0", V: "#b8c4bb" },
    { M: "#9e907b", L: "#cdc3b3", D: "#6e6352", O: "#2f2a22", E: "#e0c896", V: "#cdc3b3" },
    { M: "#8d7f90", L: "#c2b7c5", D: "#615564", O: "#2a242c", E: "#d8cadc", V: "#c2b7c5" },
    { M: "#6b717a", L: "#a1a7b0", D: "#494e56", O: "#1f2228", E: "#d9b46c", V: "#a1a7b0" },
    { M: "#968073", L: "#c8b9af", D: "#68564c", O: "#2d2520", E: "#dcc194", V: "#c8b9af" },
  ];

  const state = {
    sessions: [],
    activeSessionId: null,
    selectedSessionId: null,
    session: null,
    tab: "overview",
    graphView: "pack",
    scrubSeq: null,
    playing: false,
    playTimer: null,
    playSpeed: 1,
    hideInactive: false,
    expandAll: false,
    tasksOpen: true,
    showAllTasks: false,
    openThreads: new Set(),
    threadsInitFor: null,
    retiredOpen: true,
    boardQuery: "",
    boardChannel: "all",
    memberQuery: "",
    selectedMember: null,
    flashSeq: null,
    sseConnected: false,
    hasConnectedOnce: false,
  };

  const dom = {
    sessionTitle: document.getElementById("session-title"),
    sessionSelect: document.getElementById("session-select"),
    sseStatus: document.getElementById("sse-status"),
    sseLabel: document.getElementById("sse-label"),
    boardCount: document.getElementById("tab-board-count"),
    membersCount: document.getElementById("tab-members-count"),
    tabs: Array.from(document.querySelectorAll(".tab")),
    view: document.getElementById("view"),
  };

  // DOM & formatting utilities
  const el = (tag, cls, text, attrs) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    return n;
  };
  const svgEl = (tag, attrs = {}) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    return n;
  };
  const hashStr = (str) => {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const isAlpha = (name, role) => /^(alpha|coordinator)$/.test(String(name || "").trim().toLowerCase()) || /^(alpha|coordinator|lead)$/.test(String(role || "").trim().toLowerCase());
  const displayName = (name, role) => {
    const n = String(name || "").trim();
    return n.toLowerCase() === "coordinator" ? "alpha" : (n || (isAlpha(name, role) ? "alpha" : "member"));
  };
  function toT3CodeDeepLink(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    const m = T3_THREAD_RE.exec(trimmed) || T3_CODE_RE.exec(trimmed);
    if (!m) return null;
    const [, envId, threadId] = m;
    if (envId.includes("..") || threadId.includes("..") || UNSAFE_PCT_RE.test(threadId)) return null;
    return `t3code://threads/${envId}/${threadId}`;
  }
  const safeImageSrc = (raw) => (typeof raw === "string" && /^(https?:\/\/|\/|data:image\/)/.test(raw.trim()) ? raw.trim() : null);
  const normState = (raw) => (/^(working|waiting|done|dismissed)$/.test(String(raw || "").toLowerCase()) ? String(raw).toLowerCase() : "waiting");
  const isRetired = (st) => st === "done" || st === "dismissed";
  const truncate = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

  const getCoat = (name, role) => {
    if (isAlpha(name, role)) return { coat: ALPHA_COAT, alpha: true };
    const clean = String(name || "").trim().toLowerCase();
    return clean === "user" || clean === "human"
      ? { coat: USER_COAT, alpha: false }
      : { coat: WORKER_COATS[hashStr(clean || "pack") % WORKER_COATS.length], alpha: false };
  };

  function copyText(text, btn) {
    const done = () => {
      const prev = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("is-copied");
      setTimeout(() => { btn.textContent = prev; btn.classList.remove("is-copied"); }, 1800);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {});
    } else {
      const ta = el("textarea", "sr-only", text);
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); done(); } catch {}
      ta.remove();
    }
  }

  function appendRows(parent, rows, y0, coat) {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      for (let x = 0; x < row.length; ) {
        const ch = row[x];
        if (ch === ".") { x += 1; continue; }
        let end = x + 1;
        while (end < row.length && row[end] === ch) end += 1;
        if (coat[ch]) parent.appendChild(svgEl("rect", { x, y: y0 + i, width: end - x, height: 1, fill: coat[ch] }));
        x = end;
      }
    }
  }

  function createWolfSvg(name, role, memberState, width, height) {
    const { coat, alpha } = getCoat(name, role);
    const st = normState(memberState);
    const poseKey = st === "working" ? "working" : st === "done" ? "done" : "waiting";
    const svg = svgEl("svg", {
      class: st === "dismissed" ? "pixel-wolf wolf-dismissed" : "pixel-wolf",
      viewBox: "0 0 24 16",
      width,
      height,
      "shape-rendering": "crispEdges",
      "aria-hidden": "true",
    });

    if (st === "working") {
      for (const [cls, pose] of [["wolf-frame-a", POSES.workingA], ["wolf-frame-b", POSES.workingB]]) {
        const g = svgEl("g", { class: cls });
        appendRows(g, pose.rows, pose.y0, coat);
        svg.appendChild(g);
      }
      for (const [cls, pts] of WAVE_GROUPS) {
        const gw = svgEl("g", { class: cls });
        for (const [wx, wy] of pts) gw.appendChild(svgEl("rect", { x: wx, y: wy, width: 1, height: 1, fill: coat.V }));
        svg.appendChild(gw);
      }
    } else {
      const pose = poseKey === "done" ? POSES.done : POSES.waiting;
      appendRows(svg, pose.rows, pose.y0, coat);
    }
    if (alpha) appendRows(svg, [ALPHA_RIDGE[poseKey]], 15, coat);
    return svg;
  }

  function createStatusSlot(st, useDotOnly = false) {
    const slot = el("span", "status-slot", null, { "aria-hidden": "true" });
    if (!useDotOnly && (st === "done" || st === "dismissed")) {
      const s = svgEl("svg", { class: "status-icon", viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" });
      s.append(
        svgEl("circle", { cx: 8, cy: 8, r: 6.5, fill: "rgba(110,168,110,0.16)", stroke: "#6ea86e", "stroke-width": 1.2 }),
        svgEl("path", { d: "M5.2 8.2L7.1 10.1L11 6", fill: "none", stroke: "#6ea86e", "stroke-width": 1.4, "stroke-linecap": "round", "stroke-linejoin": "round" }),
      );
      slot.appendChild(s);
    } else {
      slot.appendChild(el("span", `status-dot${st === "done" ? " is-done" : st === "working" ? " is-working" : ""}`));
    }
    return slot;
  }

  function createSearchSvg() {
    const s = svgEl("svg", { class: "search-icon", viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true" });
    s.append(
      svgEl("circle", { cx: 7, cy: 7, r: 4.5, fill: "none", stroke: "currentColor", "stroke-width": 1.4 }),
      svgEl("path", { d: "M10.5 10.5L13.5 13.5", stroke: "currentColor", "stroke-width": 1.4, "stroke-linecap": "round" }),
    );
    return s;
  }

  function createProgressSvg(done, total) {
    const pct = total > 0 ? Math.round((done / total) * 44) : 0;
    const s = svgEl("svg", { class: "progress-svg", viewBox: "0 0 44 4", width: 44, height: 4, "aria-hidden": "true" });
    s.append(
      svgEl("rect", { x: 0, y: 0, width: 44, height: 4, rx: 2, fill: "rgba(255,255,255,0.08)" }),
      svgEl("rect", { x: 0, y: 0, width: pct, height: 4, rx: 2, fill: done === total && total > 0 ? "#6ea86e" : "#d9a452" }),
    );
    return s;
  }

  function formatClock(raw) {
    if (!raw) return "";
    const d = new Date(String(raw));
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "0m";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m`;
    const h = Math.floor(min / 60);
    const rem = min % 60;
    return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  }

  // Session data helpers
  function getMembers(session) {
    if (!session?.members) return [];
    const list = Array.isArray(session.members) ? session.members.slice() : Object.values(session.members);
    const order = { working: 0, waiting: 1, done: 2, dismissed: 3 };
    return list.sort((a, b) => {
      const aa = isAlpha(a.name, a.role);
      const ba = isAlpha(b.name, b.role);
      if (aa !== ba) return aa ? -1 : 1;
      const diff = (order[normState(a.state)] ?? 9) - (order[normState(b.state)] ?? 9);
      return diff !== 0 ? diff : String(a.name || "").localeCompare(String(b.name || ""));
    });
  }

  const getMembersMap = (s) => new Map(getMembers(s).filter((m) => m?.name).map((m) => [m.name, m]));
  const getPosts = (s) => (Array.isArray(s?.posts) ? s.posts.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)) : []);

  function getChannels(session) {
    const map = new Map();
    const raw = session?.channels ? (Array.isArray(session.channels) ? session.channels : Object.values(session.channels)) : [];
    for (const ch of raw) if (ch?.name) map.set(ch.name, ch);
    if (!map.has("main")) map.set("main", { name: "main", archived: false });
    for (const p of getPosts(session)) if (!map.has(p.channel || "main")) map.set(p.channel || "main", { name: p.channel || "main", archived: false });
    return Array.from(map.values()).sort((a, b) => (a.name === "main" ? -1 : b.name === "main" ? 1 : a.name.localeCompare(b.name)));
  }

  function getMemberTaskTitle(session, member) {
    const tasks = session?.plan?.tasks;
    if (tasks && !Array.isArray(tasks) && tasks[member.name]) {
      const val = tasks[member.name];
      return Array.isArray(val) ? String(val[0] || "Task") : String(val);
    }
    if (member.brief) {
      const first = String(member.brief).split(/\r?\n/)[0].replace(/^@[a-z0-9_-]+\s+/i, "").trim();
      if (first) return truncate(first, 84);
    }
    return member.role || "Task";
  }

  function getLatestPostBy(posts, agentName) {
    for (let i = posts.length - 1; i >= 0; i -= 1) if (posts[i].agent === agentName) return posts[i];
    return null;
  }

  function getStateAtSeq(member, postsUpTo, isAtHead) {
    if (isAtHead) return normState(member.state);
    let lastSelf = null;
    let lastMention = 0;
    for (const p of postsUpTo) {
      if (p.agent === member.name) lastSelf = p;
      if ((Array.isArray(p.mentions) && p.mentions.includes(member.name)) || p.broadcast) lastMention = p.seq;
    }
    if (lastSelf && (lastSelf.kind === "done" || /\[done\]/i.test(lastSelf.text || ""))) return "done";
    if (lastMention > (lastSelf?.seq || 0)) return "working";
    return lastSelf ? "waiting" : "waiting";
  }

  function buildThreadsModel(session, postsUpTo, isAtHead) {
    const members = getMembers(session);
    const membersMap = getMembersMap(session);
    const workers = members.filter((m) => !isAlpha(m.name, m.role));

    const taskItems = workers.map((m) => {
      const st = getStateAtSeq(m, postsUpTo, isAtHead);
      const last = getLatestPostBy(postsUpTo, m.name);
      return {
        member: m,
        name: m.name,
        title: getMemberTaskTitle(session, m),
        preview: last ? truncate(String(last.text || "").replace(/\s+/g, " ").trim(), 110) : "",
        state: st,
        done: isRetired(st),
      };
    });
    const itemByName = new Map(taskItems.map((t) => [t.name, t]));

    const threads = [];
    const assigned = new Set();
    const rawThreads = Array.isArray(session?.plan?.threads) ? session.plan.threads : [];

    for (const rt of rawThreads) {
      const names = [...new Set([...(rt.members || []), ...(rt.tasks || [])])].filter((n) => itemByName.has(n));
      names.forEach((n) => assigned.add(n));
      const items = names.map((n) => itemByName.get(n));
      const doneCount = items.filter((i) => i.done).length;
      threads.push({
        id: rt.id || rt.name || rt.title || `thread-${threads.length}`,
        title: rt.title || rt.name || rt.id || "Thread",
        goal: rt.goal || "",
        items,
        doneCount,
        total: items.length,
        allDone: items.length > 0 && doneCount === items.length,
        anyWorking: items.some((i) => i.state === "working"),
      });
    }

    const leftovers = taskItems.filter((t) => !assigned.has(t.name));
    if (leftovers.length > 0) {
      const doneCount = leftovers.filter((i) => i.done).length;
      threads.push({
        id: "__other__",
        title: threads.length > 0 ? "Other" : "Tasks",
        goal: "",
        items: leftovers,
        doneCount,
        total: leftovers.length,
        allDone: doneCount === leftovers.length,
        anyWorking: leftovers.some((i) => i.state === "working"),
      });
    }

    return {
      alpha: members.find((m) => isAlpha(m.name, m.role)) || null,
      members,
      membersMap,
      taskItems,
      doneTasks: taskItems.filter((t) => t.done).length,
      totalTasks: taskItems.length,
      threads,
    };
  }

  // Safe DOM markdown-lite renderer
  function appendInlineTokens(parent, text) {
    const re = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\[(?:done|blocked|stall)\]|@#[a-zA-Z0-9][a-zA-Z0-9_-]*|@[a-zA-Z0-9][a-zA-Z0-9_-]*)/gi;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith("`")) parent.appendChild(el("code", "inline-code", tok.slice(1, -1)));
      else if (tok.startsWith("**")) parent.appendChild(el("strong", "", tok.slice(2, -2)));
      else if (tok.startsWith("[")) parent.appendChild(el("span", `status-token is-${tok.slice(1, -1).toLowerCase()}`, tok.toLowerCase()));
      else parent.appendChild(el("span", tok.startsWith("@#") ? "channel-token" : "mention-token", tok));
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function buildMessageBody(rawText) {
    const body = el("div", "msg-body");
    const text = String(rawText || "").replace(/\r\n/g, "\n");
    const fenceRe = /```[a-zA-Z0-9_+-]*\n?([\s\S]*?)```/g;
    let last = 0;
    let m;

    const addProse = (chunk) => {
      const trimmed = chunk.replace(/^\n+|\n+$/g, "");
      if (!trimmed) return;
      for (const block of trimmed.split(/\n{2,}/)) {
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          const ul = el("ul");
          for (const l of lines) {
            const li = el("li");
            appendInlineTokens(li, l.replace(/^\s*[-*]\s+/, ""));
            ul.appendChild(li);
          }
          body.appendChild(ul);
        } else {
          const p = el("p");
          lines.forEach((line, idx) => {
            appendInlineTokens(p, line);
            if (idx < lines.length - 1) p.appendChild(document.createElement("br"));
          });
          body.appendChild(p);
        }
      }
    };

    while ((m = fenceRe.exec(text)) !== null) {
      if (m.index > last) addProse(text.slice(last, m.index));
      body.appendChild(el("pre", "code-block", (m[1] || "").replace(/\n$/, "")));
      last = fenceRe.lastIndex;
    }
    if (last < text.length) addProse(text.slice(last));
    return body;
  }

  function buildMemberInspector(member) {
    const alpha = isAlpha(member.name, member.role);
    const st = normState(member.state);
    const label = displayName(member.name, member.role);
    const box = el("section", "member-inspector", null, { "aria-label": `${label} inspector` });

    const top = el("div", "inspector-top");
    const ident = el("div", "inspector-ident");
    ident.appendChild(createWolfSvg(member.name, member.role, st, alpha ? 48 : 39, alpha ? 32 : 26));
    const info = el("div", "inspector-info");
    const line = el("div", "inspector-line");
    line.appendChild(el("strong", "", `@${label}`));
    line.appendChild(el("span", "collapse-sub", st));
    info.appendChild(line);

    const meta = [];
    const model = [member.provider, member.model].filter(Boolean).join(" / ");
    if (model) meta.push(model);
    if (Array.isArray(member.channels) && member.channels.length) meta.push(member.channels.map((c) => `#${c}`).join(" "));
    if (member.lastPostSeq > 0) meta.push(`#${member.lastPostSeq}`);
    if (meta.length) info.appendChild(el("div", "inspector-sub", meta.join(" · ")));
    ident.appendChild(info);

    const actions = el("div", "inspector-actions");
    const deepLink = toT3CodeDeepLink(member.threadLink);
    if (deepLink) {
      actions.appendChild(el("a", "btn-chip is-open-chat", "Open chat \u2197", { href: deepLink, title: `Open ${label} chat in T3 Code` }));
    }
    const copyVal = deepLink || (typeof member.threadId === "string" && member.threadId.trim() ? member.threadId.trim() : null);
    if (copyVal) {
      const copyBtn = el("button", "btn-chip", "Copy link", { type: "button", title: deepLink ? "Copy t3code deep link" : "Copy thread ID" });
      copyBtn.addEventListener("click", () => copyText(copyVal, copyBtn));
      actions.appendChild(copyBtn);
    }
    const mentionsBtn = el("button", "btn-chip", "View mentions", { type: "button" });
    mentionsBtn.addEventListener("click", () => {
      state.graphView = "mentions";
      setTab("graph");
    });
    const closeBtn = el("button", "btn-chip", "Close", { type: "button" });
    closeBtn.addEventListener("click", () => { state.selectedMember = null; renderView(); });
    actions.append(mentionsBtn, closeBtn);
    top.append(ident, actions);
    box.appendChild(top);

    const recent = getPosts(state.session)
      .filter((p) => p.agent === member.name || (Array.isArray(p.mentions) && p.mentions.includes(member.name)))
      .slice(-3)
      .reverse();
    if (recent.length > 0) {
      const list = el("div", "inspector-recent");
      for (const p of recent) {
        const item = el("div", "inspector-item");
        const seqBtn = el("button", "seq-btn", `#${p.seq}`, { type: "button", title: "Jump to post in Board" });
        seqBtn.addEventListener("click", () => { state.boardQuery = ""; state.boardChannel = "all"; state.flashSeq = p.seq; setTab("board"); });
        item.append(seqBtn, el("span", "inspector-snippet", truncate(String(p.text || "").replace(/\s+/g, " ").trim(), 110)));
        list.appendChild(item);
      }
      box.appendChild(list);
    }
    return box;
  }

  function makeWolfPill(member, st) {
    const label = displayName(member.name, member.role);
    const deepLink = toT3CodeDeepLink(member.threadLink);
    if (deepLink) {
      const link = el("a", "wolf-pill is-linked", null, { href: deepLink, title: `Open ${label} chat in T3 Code` });
      link.append(createWolfSvg(member.name, member.role, st, 24, 16), el("span", "wolf-pill-name", label), el("span", "pill-arrow", "\u2197"));
      return link;
    }
    const btn = el("button", `wolf-pill${state.selectedMember === member.name ? " is-selected" : ""}`, null, { type: "button", title: `Inspect ${label}` });
    btn.append(createWolfSvg(member.name, member.role, st, 24, 16), el("span", "wolf-pill-name", label));
    btn.addEventListener("click", () => { state.selectedMember = state.selectedMember === member.name ? null : member.name; renderView(); });
    return btn;
  }

  // Tab 1: Overview
  function renderOverview(container) {
    const session = state.session;
    const posts = getPosts(session);
    const model = buildThreadsModel(session, posts, true);

    if (state.threadsInitFor !== session.id) {
      state.threadsInitFor = session.id;
      state.openThreads.clear();
      if (model.threads[0]) state.openThreads.add(model.threads[0].id);
    }

    // GOAL card
    const goalCard = el("section", "card goal-card");
    goalCard.appendChild(el("div", "goal-kicker", "GOAL"));
    const title = session.plan?.goalTitle || session.title || session.id;
    goalCard.appendChild(el("h2", "goal-title", title));
    const sub = session.plan?.goalLine || (session.title && session.title !== title ? session.title : "");
    if (sub) goalCard.appendChild(el("p", "goal-sub", sub));
    container.appendChild(goalCard);

    // N of M tasks done card
    if (model.totalTasks > 0) {
      const taskCard = el("section", "card");
      const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(state.tasksOpen) });
      const left = el("div", "collapse-left");
      const allDone = model.doneTasks === model.totalTasks;
      const anyWork = model.taskItems.some((t) => t.state === "working");
      const headText = el("span", "collapse-label-group");
      headText.append(el("span", "collapse-title", `${model.doneTasks} of ${model.totalTasks}`), el("span", "collapse-sub", "tasks done"));
      left.append(createStatusSlot(allDone ? "done" : anyWork ? "working" : "waiting"), headText);
      head.append(left, el("span", "chevron", state.tasksOpen ? "\u2303" : "\u2304"));
      head.addEventListener("click", () => { state.tasksOpen = !state.tasksOpen; renderView(); });
      taskCard.appendChild(head);

      if (state.tasksOpen) {
        const list = el("div", "task-list");
        const limit = state.showAllTasks ? model.taskItems.length : 8;
        for (const item of model.taskItems.slice(0, limit)) {
          const row = el("div", "task-row");
          const tLeft = el("div", "task-left");
          const tText = el("div", "task-text");
          tText.appendChild(el("div", "task-title", item.title));
          if (item.preview) tText.appendChild(el("div", "task-preview", item.preview));
          tLeft.append(createStatusSlot(item.state), tText);
          row.append(tLeft, makeWolfPill(item.member, item.state));
          list.appendChild(row);
        }
        if (model.taskItems.length > 8) {
          const rem = model.taskItems.length - 8;
          const more = el("button", "more-btn", state.showAllTasks ? "Show fewer" : `+${rem} more`, { type: "button" });
          more.addEventListener("click", () => { state.showAllTasks = !state.showAllTasks; renderView(); });
          list.appendChild(more);
        }
        taskCard.appendChild(list);
      }
      container.appendChild(taskCard);
    }

    // Threads section
    if (model.threads.length > 0) {
      container.appendChild(el("h3", "section-heading", "Threads"));
      for (const th of model.threads) {
        const isOpen = state.openThreads.has(th.id);
        const card = el("section", "card");
        const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(isOpen) });
        const left = el("div", "collapse-left");
        const tLabel = el("span", "collapse-label-group");
        tLabel.append(el("span", "collapse-title", th.title), el("span", "collapse-sub", th.allDone ? "Done" : "Active"));
        left.append(createStatusSlot(th.allDone ? "done" : th.anyWorking ? "working" : "waiting", true), tLabel);
        const right = el("div", "collapse-right");
        right.append(createProgressSvg(th.doneCount, th.total), el("span", "", `${th.doneCount}/${th.total}`), el("span", "chevron", isOpen ? "\u2303" : "\u2304"));
        head.append(left, right);
        head.addEventListener("click", () => {
          if (state.openThreads.has(th.id)) state.openThreads.delete(th.id);
          else state.openThreads.add(th.id);
          renderView();
        });
        card.appendChild(head);

        if (isOpen) {
          if (th.goal) card.appendChild(el("div", "thread-goal", th.goal));
          const list = el("div", "task-list");
          for (const item of th.items) {
            const row = el("div", "task-row is-compact");
            const tLeft = el("div", "task-left");
            tLeft.append(createStatusSlot(item.state), el("div", "task-title is-muted", item.title));
            row.append(tLeft, makeWolfPill(item.member, item.state));
            list.appendChild(row);
          }
          card.appendChild(list);
        }
        container.appendChild(card);
      }
    }

    const inspected = state.selectedMember ? model.membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Tab 2: Board
  function renderBoard(container) {
    const session = state.session;
    const channels = getChannels(session);
    const allPosts = getPosts(session);
    const membersMap = getMembersMap(session);

    const chCounts = new Map();
    for (const p of allPosts) chCounts.set(p.channel || "main", (chCounts.get(p.channel || "main") || 0) + 1);
    if (state.boardChannel !== "all" && !channels.some((c) => c.name === state.boardChannel)) state.boardChannel = "all";

    const bar = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search", value: state.boardQuery, "aria-label": "Search messages" });
    wrap.append(createSearchSvg(), input);
    bar.appendChild(wrap);
    container.appendChild(bar);

    const pillsHost = el("div", "channel-pills", null, { role: "tablist", "aria-label": "Channels" });
    container.appendChild(pillsHost);

    const listHost = el("div", "board-list");
    container.appendChild(listHost);

    const renderPills = () => {
      pillsHost.replaceChildren();
      const defs = [
        ["all", `all ${allPosts.length}`, false],
        ...channels.map((c) => [c.name, `#${c.name} ${chCounts.get(c.name) || 0}${c.archived ? " archived" : ""}`, Boolean(c.archived)]),
      ];
      for (const [id, lbl, archived] of defs) {
        const cls = `chan-pill${state.boardChannel === id ? " is-active" : ""}${archived ? " is-archived" : ""}`;
        const b = el("button", cls, lbl, { type: "button", role: "tab", "aria-selected": String(state.boardChannel === id) });
        b.addEventListener("click", () => { state.boardChannel = id; renderPills(); fillList(); });
        pillsHost.appendChild(b);
      }
    };

    const fillList = () => {
      listHost.replaceChildren();
      const q = state.boardQuery.trim().toLowerCase();
      const posts = allPosts.filter((p) => {
        if (state.boardChannel !== "all" && (p.channel || "main") !== state.boardChannel) return false;
        if (!q) return true;
        return String(p.text || "").toLowerCase().includes(q) || String(p.agent || "").toLowerCase().includes(q) || String(p.channel || "main").toLowerCase().includes(q);
      });
      if (posts.length === 0) { listHost.appendChild(el("div", "empty", "No matching messages.")); return; }

      let flashNode = null;
      for (const p of posts) {
        const m = membersMap.get(p.agent);
        const alpha = isAlpha(p.agent, m?.role);
        const st = m ? normState(m.state) : "done";
        const chName = p.channel || "main";
        const isFlash = state.flashSeq === p.seq;
        const row = el("article", `msg-row${isFlash ? " is-flash" : ""}`);
        if (isFlash) flashNode = row;

        const tile = el("div", `avatar-tile${alpha ? " is-alpha" : ""}`);
        tile.appendChild(createWolfSvg(p.agent, m?.role, st, alpha ? 36 : 30, alpha ? 24 : 20));

        const main = el("div", "msg-main");
        const head = el("div", "msg-head");
        const who = el("div", "msg-who");
        who.appendChild(el("span", "msg-sender", `@${displayName(p.agent, m?.role)}`));
        const targets = p.broadcast ? ["@all"] : (p.mentions || []).map((t) => `@${displayName(t, membersMap.get(t)?.role)}`);
        if (targets.length > 0) who.appendChild(el("span", "msg-route", `-> ${targets.join(" ")}`));

        const meta = el("div", "msg-meta-group");
        const chTag = el("button", "msg-chan-pill", `#${chName}`, { type: "button", title: `Filter by #${chName}` });
        chTag.addEventListener("click", () => { state.boardChannel = chName; renderPills(); fillList(); });
        const metaParts = [`#${p.seq}`];
        const tStr = formatClock(p.time);
        if (tStr) metaParts.push(tStr);
        meta.append(chTag, el("span", "msg-meta", metaParts.join(" · ")));
        head.append(who, meta);

        main.append(head, buildMessageBody(p.text));
        if (p.screenshot) {
          const rawPath = typeof p.screenshot === "string" ? p.screenshot : p.screenshot.path || "";
          const caption = typeof p.screenshot === "string" ? "" : p.screenshot.caption || "";
          if (rawPath || caption) {
            const sBox = el("div", "screenshot-box");
            const src = safeImageSrc(rawPath);
            if (src) {
              const img = el("img", "screenshot-img", null, { src, alt: caption || "Screenshot", loading: "lazy" });
              img.addEventListener("error", () => img.remove());
              sBox.appendChild(img);
            }
            const sm = el("div", "screenshot-meta");
            sm.appendChild(el("div", "", caption || "Screenshot"));
            if (rawPath) sm.appendChild(el("div", "screenshot-path", rawPath));
            sBox.appendChild(sm);
            main.appendChild(sBox);
          }
        }
        row.append(tile, main);
        listHost.appendChild(row);
      }
      if (flashNode) { flashNode.scrollIntoView({ behavior: "smooth", block: "center" }); state.flashSeq = null; }
    };

    input.addEventListener("input", () => { state.boardQuery = input.value; fillList(); });
    renderPills();
    fillList();
  }

  // Tab 3: Members
  function renderMembers(container) {
    const session = state.session;
    const posts = getPosts(session);
    const membersMap = getMembersMap(session);

    const bar = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search members", value: state.memberQuery, "aria-label": "Search members" });
    wrap.append(createSearchSvg(), input);
    bar.appendChild(wrap);
    container.appendChild(bar);

    const host = el("div", "member-list");
    container.appendChild(host);

    const makeRow = (m, retired) => {
      const alpha = isAlpha(m.name, m.role);
      const st = normState(m.state);
      const label = displayName(m.name, m.role);
      const deepLink = toT3CodeDeepLink(m.threadLink);
      const selected = state.selectedMember === m.name;
      const rowCls = `member-row${retired ? " is-retired" : ""}${selected ? " is-selected" : ""}${deepLink ? " is-linked" : ""}`;
      const row = deepLink
        ? el("a", rowCls, null, { href: deepLink, title: `Open ${label} chat in T3 Code` })
        : el("button", rowCls, null, { type: "button" });
      if (!deepLink) row.addEventListener("click", () => { state.selectedMember = state.selectedMember === m.name ? null : m.name; renderView(); });

      const tile = el("div", `avatar-tile${alpha ? " is-alpha" : ""}${retired ? " is-retired" : ""}`);
      tile.appendChild(createWolfSvg(m.name, m.role, st, alpha ? 38 : 30, alpha ? 25 : 20));
      if (st === "waiting") tile.appendChild(el("span", "zz-badge", "zZ"));

      const body = el("div", "member-body");
      const top = el("div", "member-top");
      const ident = el("div", "member-ident");
      ident.appendChild(el("span", "member-handle", `@${label}`));
      const taskLabel = alpha ? "Alpha" : getMemberTaskTitle(session, m);
      if (taskLabel) ident.appendChild(el("span", "member-task", taskLabel));
      const rightWrap = el("div", "member-meta-right");
      const chans = Array.isArray(m.channels) && m.channels.length ? m.channels : ["main"];
      for (const ch of chans.slice(0, 4)) rightWrap.appendChild(el("span", "member-chan", `#${ch}`));
      const rightParts = [];
      const model = m.model || m.provider || "";
      if (model) rightParts.push(model);
      if (m.lastPostSeq > 0) rightParts.push(`#${m.lastPostSeq}`);
      if (rightParts.length) rightWrap.appendChild(el("span", "member-right", rightParts.join(" · ")));
      top.append(ident, rightWrap);

      const last = getLatestPostBy(posts, m.name);
      body.appendChild(top);
      if (last) body.appendChild(el("div", "member-preview", String(last.text || "").replace(/\s+/g, " ").trim()));
      row.append(tile, body);

      if (!deepLink) return row;
      const rowWrap = el("div", `member-row-wrap${retired ? " is-retired" : ""}${selected ? " is-selected" : ""}`);
      const detailsBtn = el("button", "details-btn", "Details", { type: "button", title: `Inspect ${label}` });
      detailsBtn.addEventListener("click", () => { state.selectedMember = state.selectedMember === m.name ? null : m.name; renderView(); });
      rowWrap.append(row, detailsBtn);
      return rowWrap;
    };

    const fillMembers = () => {
      host.replaceChildren();
      const q = state.memberQuery.trim().toLowerCase();
      const all = getMembers(session).filter((m) => !q || String(m.name || "").toLowerCase().includes(q) || String(m.model || "").toLowerCase().includes(q) || String(m.role || "").toLowerCase().includes(q));
      const active = all.filter((m) => !isRetired(normState(m.state)));
      const retired = all.filter((m) => isRetired(normState(m.state)));

      for (const m of active) host.appendChild(makeRow(m, false));
      if (retired.length > 0) {
        const rHead = el("button", "retired-head", null, { type: "button", "aria-expanded": String(state.retiredOpen) });
        rHead.append(el("span", "", `RETIRED ${retired.length}`), el("span", "chevron", state.retiredOpen ? "\u2303" : "\u2304"));
        rHead.addEventListener("click", () => { state.retiredOpen = !state.retiredOpen; fillMembers(); });
        host.appendChild(rHead);
        if (state.retiredOpen) for (const m of retired) host.appendChild(makeRow(m, true));
      }
      if (active.length === 0 && retired.length === 0) host.appendChild(el("div", "empty", "No matching members."));
    };

    input.addEventListener("input", () => { state.memberQuery = input.value; fillMembers(); });
    fillMembers();

    const inspected = state.selectedMember ? membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Tab 4: Graph (Timeline Scrubber + Pack Territory View + Mentions Graph View)
  function stopPlayback() {
    state.playing = false;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; }
  }

  function rectAnchor(box, target, pad = 2) {
    const dx = target.cx - box.cx;
    const dy = target.cy - box.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const scale = 1 / Math.max(Math.abs(dx) / (box.w / 2), Math.abs(dy) / (box.h / 2));
    return {
      x: box.cx + dx * scale + (dx / dist) * pad,
      y: box.cy + dy * scale + (dy / dist) * pad,
    };
  }

  function curvePath(a, b, offset) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const mx = (a.x + b.x) / 2 - (dy / dist) * offset;
    const my = (a.y + b.y) / 2 + (dx / dist) * offset;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }

  function renderPackSubView(stage, session, postsUpTo, isAtHead) {
    const model = buildThreadsModel(session, postsUpTo, isAtHead);
    const threads = model.threads.slice(0, 6);
    const svgW = 760;
    const cardW = 316;
    const gapX = 68;
    const gapY = 74;
    const alphaW = 224;
    const alphaH = 128;

    const cardHeight = (th) => (th.items.length > 3 ? 204 : 152);
    const topThreads = threads.slice(0, 2);
    const bottomThreads = threads.slice(2);
    const topRowH = topThreads.length > 0 ? Math.max(...topThreads.map(cardHeight)) : 0;
    const topY = 20;
    const alphaY = topThreads.length > 0 ? topY + topRowH + gapY : 28;

    const boxes = new Map();
    const alphaBox = { id: "__alpha__", x: (svgW - alphaW) / 2, y: alphaY, w: alphaW, h: alphaH, cx: svgW / 2, cy: alphaY + alphaH / 2 };
    boxes.set("__alpha__", alphaBox);

    const placeRow = (rowThreads, startY) => {
      const n = rowThreads.length;
      const totalW = n * cardW + (n - 1) * gapX;
      const startX = (svgW - totalW) / 2;
      let maxH = 0;
      rowThreads.forEach((th, idx) => {
        const h = cardHeight(th);
        if (h > maxH) maxH = h;
        const x = startX + idx * (cardW + gapX);
        boxes.set(th.id, { id: th.id, x, y: startY, w: cardW, h, cx: x + cardW / 2, cy: startY + h / 2 });
      });
      return maxH;
    };

    if (topThreads.length > 0) placeRow(topThreads, topY);
    let bottomY = alphaY + alphaH + 24;
    if (bottomThreads.length > 0) {
      let curY = alphaY + alphaH + gapY;
      for (let i = 0; i < bottomThreads.length; i += 2) {
        const rowH = placeRow(bottomThreads.slice(i, i + 2), curY);
        curY += rowH + 36;
      }
      bottomY = curY - 12;
    }

    const svgH = Math.max(360, bottomY);
    const svg = svgEl("svg", { class: "graph-svg", viewBox: `0 0 ${svgW} ${svgH}`, role: "img", "aria-label": "Pack territory graph" });

    const defs = svgEl("defs");
    const waitMk = svgEl("marker", { id: "wait-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: "auto" });
    waitMk.appendChild(svgEl("path", { d: "M0,1 L7,4 L0,7 Z", fill: "#d9a452" }));
    defs.appendChild(waitMk);
    svg.appendChild(defs);

    const memberBoxId = new Map();
    if (model.alpha) memberBoxId.set(model.alpha.name, "__alpha__");
    for (const th of threads) for (const it of th.items) memberBoxId.set(it.name, th.id);

    // Collect "Message just sent" edges and "Waiting on" edges; curve apart if both share a pair
    const sentPairs = [];
    const waitPairs = [];
    const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const sentKeys = new Set();
    const waitKeys = new Set();

    const lastPost = postsUpTo[postsUpTo.length - 1];
    if (lastPost) {
      const fromId = memberBoxId.get(lastPost.agent) || "__alpha__";
      const targetIds = lastPost.broadcast
        ? threads.map((t) => t.id)
        : [...new Set((lastPost.mentions || []).map((n) => memberBoxId.get(n)).filter(Boolean))];
      for (const toId of targetIds) {
        if (toId && toId !== fromId && boxes.has(fromId) && boxes.has(toId)) {
          sentPairs.push([fromId, toId]);
          sentKeys.add(pairKey(fromId, toId));
        }
      }
    }
    for (const th of threads) {
      if (th.anyWorking) {
        waitPairs.push(["__alpha__", th.id]);
        waitKeys.add(pairKey("__alpha__", th.id));
      }
    }

    const edgesG = svgEl("g");
    for (const [fromId, toId] of sentPairs) {
      const a = boxes.get(fromId);
      const b = boxes.get(toId);
      const shared = waitKeys.has(pairKey(fromId, toId));
      const p1 = rectAnchor(a, b, 2);
      const p2 = rectAnchor(b, a, 2);
      edgesG.appendChild(svgEl("path", { class: "edge-sent", d: curvePath(p1, p2, shared ? -12 : 0) }));
    }
    for (const [fromId, toId] of waitPairs) {
      const a = boxes.get(fromId);
      const b = boxes.get(toId);
      const shared = sentKeys.has(pairKey(fromId, toId));
      const p1 = rectAnchor(a, b, 2);
      const p2 = rectAnchor(b, a, 7);
      edgesG.appendChild(svgEl("path", { class: "edge-wait", d: curvePath(p1, p2, shared ? 12 : 0), "marker-end": "url(#wait-arrow)" }));
    }
    svg.appendChild(edgesG);

    // Draw Thread territory rounded cards
    for (const th of threads) {
      const b = boxes.get(th.id);
      const g = svgEl("g");
      const cardCls = `territory-card${th.allDone ? " is-done" : th.anyWorking ? " is-working" : ""}`;
      g.appendChild(svgEl("rect", { class: cardCls, x: b.x, y: b.y, width: b.w, height: b.h, rx: 14 }));

      const tTitle = svgEl("text", { class: "territory-title", x: b.cx, y: b.y + 26 });
      tTitle.textContent = truncate(th.title, 30);
      const titleTip = svgEl("title");
      titleTip.textContent = th.title;
      tTitle.appendChild(titleTip);

      const tSub = svgEl("text", { class: "territory-sub", x: b.cx, y: b.y + 44 });
      tSub.textContent = `${th.doneCount}/${th.total}`;
      g.append(tTitle, tSub);

      const shown = th.items.slice(0, 6);
      const colStep = 94;
      shown.forEach((it, idx) => {
        const row = idx < 3 ? 0 : 1;
        const colsInRow = row === 0 ? Math.min(shown.length, 3) : shown.length - 3;
        const col = row === 0 ? idx : idx - 3;
        const wx = b.cx + (col - (colsInRow - 1) / 2) * colStep;
        const wy = b.y + 82 + row * 56;
        const fullName = displayName(it.name, it.member.role);

        const clickG = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
        const tip = svgEl("title");
        tip.textContent = `${fullName} (${it.state})`;
        clickG.appendChild(tip);
        const sprite = createWolfSvg(it.name, it.member.role, it.state, 42, 28);
        sprite.setAttribute("x", String(wx - 21));
        sprite.setAttribute("y", String(wy - 16));
        const lbl = svgEl("text", { class: `territory-wolf-label${it.state === "working" ? " is-active" : ""}`, x: wx, y: wy + 25 });
        lbl.textContent = truncate(fullName, 11);
        clickG.append(sprite, lbl);
        clickG.addEventListener("click", () => { state.selectedMember = it.name; renderView(); });
        g.appendChild(clickG);
      });
      if (th.items.length > 6) {
        const more = svgEl("text", { class: "territory-sub", x: b.x + b.w - 22, y: b.y + b.h - 12 });
        more.textContent = `+${th.items.length - 6}`;
        g.appendChild(more);
      }
      svg.appendChild(g);
    }

    // Draw central Alpha rounded territory card
    const ag = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
    const allDone = model.totalTasks > 0 && model.doneTasks === model.totalTasks;
    const alphaSt = model.alpha ? getStateAtSeq(model.alpha, postsUpTo, isAtHead) : "working";
    ag.appendChild(svgEl("rect", {
      class: `territory-card is-alpha${allDone ? " is-done" : alphaSt === "working" ? " is-working" : ""}`,
      x: alphaBox.x,
      y: alphaBox.y,
      width: alphaBox.w,
      height: alphaBox.h,
      rx: 14,
    }));
    const alphaSprite = createWolfSvg(model.alpha?.name || "alpha", "alpha", alphaSt, 60, 40);
    alphaSprite.setAttribute("x", String(alphaBox.cx - 30));
    alphaSprite.setAttribute("y", String(alphaBox.y + 18));
    const aTitle = svgEl("text", { class: "territory-title", x: alphaBox.cx, y: alphaBox.y + 82 });
    aTitle.textContent = "Alpha";
    const aSub = svgEl("text", { class: "territory-sub", x: alphaBox.cx, y: alphaBox.y + 100 });
    aSub.textContent = `${model.doneTasks} of ${model.totalTasks} done`;
    ag.append(alphaSprite, aTitle, aSub);
    if (model.alpha) ag.addEventListener("click", () => { state.selectedMember = model.alpha.name; renderView(); });
    svg.appendChild(ag);
    stage.appendChild(svg);

    const legend = el("div", "graph-legend");
    for (const [cls, txt] of [["is-done", "Tasks done"], ["is-sent", "Message just sent"], ["is-wait", "Waiting on"]]) {
      const it = el("span", "legend-item");
      it.append(el("span", `legend-line ${cls}`), document.createTextNode(txt));
      legend.appendChild(it);
    }
    stage.appendChild(legend);
  }

  function renderMentionsSubView(stage, session, postsUpTo, isAtHead) {
    const members = getMembers(session);
    const alpha = members.find((m) => isAlpha(m.name, m.role)) || members[0];
    const allWorkers = members.filter((m) => m !== alpha);

    // Count broadcasts, direct mentions, and posts without mentions
    const broadcastsBy = new Map();
    const postedNoMention = new Set();
    const directEdges = new Map();
    const allEdges = new Map();

    for (const p of postsUpTo) {
      if (p.broadcast) {
        broadcastsBy.set(p.agent, (broadcastsBy.get(p.agent) || 0) + 1);
        for (const m of members) {
          if (m.name !== p.agent) {
            const k = `${p.agent}->${m.name}`;
            allEdges.set(k, (allEdges.get(k) || 0) + 1);
          }
        }
      } else if (Array.isArray(p.mentions) && p.mentions.length > 0) {
        for (const t of p.mentions) {
          if (t !== p.agent) {
            const k = `${p.agent}->${t}`;
            directEdges.set(k, (directEdges.get(k) || 0) + 1);
          }
        }
      } else {
        postedNoMention.add(p.agent);
      }
    }

    const visibleWorkers = allWorkers.filter((m) => !state.hideInactive || !isRetired(getStateAtSeq(m, postsUpTo, isAtHead)));
    const cols = Math.min(Math.max(visibleWorkers.length, 1), 4);
    const rowsCount = Math.ceil(visibleWorkers.length / cols);
    const svgW = 760;
    const svgH = Math.max(270, 146 + rowsCount * 82);
    const svg = svgEl("svg", { class: "graph-svg", viewBox: `0 0 ${svgW} ${svgH}`, role: "img", "aria-label": "Mentions communication graph" });

    const defs = svgEl("defs");
    const mk = svgEl("marker", { id: "m-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 5, markerHeight: 5, orient: "auto" });
    mk.appendChild(svgEl("path", { d: "M0,1 L7,4 L0,7 Z", fill: "rgba(255,255,255,0.45)" }));
    defs.appendChild(mk);
    svg.appendChild(defs);

    const pillW = 142;
    const pillH = 30;
    const pos = new Map();
    if (alpha) pos.set(alpha.name, { x: svgW / 2, y: 44, w: 146, h: 34, member: alpha, alpha: true });

    const colGap = 180;
    visibleWorkers.forEach((w, idx) => {
      const rIdx = Math.floor(idx / cols);
      const cIdx = idx % cols;
      const countInRow = Math.min(cols, visibleWorkers.length - rIdx * cols);
      const startX = svgW / 2 - ((countInRow - 1) * colGap) / 2;
      const stagger = cIdx % 2 === 1 ? 14 : 0;
      pos.set(w.name, { x: startX + cIdx * colGap, y: 132 + rIdx * 80 + stagger, w: pillW, h: pillH, member: w, alpha: false });
    });

    // Draw edges
    const edgesLayer = svgEl("g");
    const drawEdges = (map, isAll) => {
      for (const [key, count] of map.entries()) {
        const [from, to] = key.split("->");
        const a = pos.get(from);
        const b = pos.get(to);
        if (!a || !b) continue;
        const p1 = rectAnchor({ cx: a.x, cy: a.y, w: a.w, h: a.h }, { cx: b.x, cy: b.y }, 2);
        const p2 = rectAnchor({ cx: b.x, cy: b.y, w: b.w, h: b.h }, { cx: a.x, cy: a.y }, 5);
        const bend = map.has(`${to}->${from}`) ? 24 : 14;
        const d = curvePath(p1, p2, bend);
        edgesLayer.appendChild(svgEl("path", {
          class: isAll ? "m-edge is-all" : "m-edge",
          d,
          "stroke-width": isAll ? 1 : (1 + Math.min(count, 6) * 0.45).toFixed(2),
          "marker-end": "url(#m-arrow)",
        }));
        if (!isAll && count >= 2) {
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const dist = Math.hypot(dx, dy) || 1;
          const mx = (p1.x + p2.x) / 2 - (dy / dist) * bend;
          const my = (p1.y + p2.y) / 2 + (dx / dist) * bend;
          const lx = 0.25 * p1.x + 0.5 * mx + 0.25 * p2.x;
          const ly = 0.25 * p1.y + 0.5 * my + 0.25 * p2.y;
          edgesLayer.appendChild(svgEl("rect", { class: "m-edge-bg", x: (lx - 9).toFixed(1), y: (ly - 7).toFixed(1), width: 18, height: 14, rx: 4 }));
          const lbl = svgEl("text", { class: "m-edge-count", x: lx.toFixed(1), y: (ly + 3.5).toFixed(1) });
          lbl.textContent = String(count);
          edgesLayer.appendChild(lbl);
        }
      }
    };
    if (state.expandAll) drawEdges(allEdges, true);
    drawEdges(directEdges, false);
    svg.appendChild(edgesLayer);

    // Draw member pill nodes
    const nodesLayer = svgEl("g");
    for (const [mName, n] of pos.entries()) {
      const m = n.member;
      const st = getStateAtSeq(m, postsUpTo, isAtHead);
      const inactive = isRetired(st);
      const unmentioned = postedNoMention.has(mName);
      const fullName = displayName(m.name, m.role);
      const g = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
      const tip = svgEl("title");
      tip.textContent = `${fullName} (${st})`;
      g.appendChild(tip);
      g.appendChild(svgEl("rect", {
        class: `m-pill${n.alpha ? " is-alpha" : ""}${unmentioned ? " is-unmentioned" : ""}${inactive && !n.alpha ? " is-inactive" : ""}`,
        x: (n.x - n.w / 2).toFixed(1),
        y: (n.y - n.h / 2).toFixed(1),
        width: n.w,
        height: n.h,
        rx: n.h / 2,
      }));
      const sprite = createWolfSvg(m.name, m.role, st, n.alpha ? 27 : 21, n.alpha ? 18 : 14);
      sprite.setAttribute("x", String(n.x - n.w / 2 + 10));
      sprite.setAttribute("y", String(n.y - (n.alpha ? 9 : 7)));
      const txt = svgEl("text", { class: `m-pill-text${inactive && !n.alpha ? " is-inactive" : ""}`, x: n.x - n.w / 2 + (n.alpha ? 44 : 38), y: n.y + 4 });
      txt.textContent = truncate(fullName, 12);
      g.append(sprite, txt);

      const bCount = broadcastsBy.get(mName) || 0;
      if (bCount > 0) {
        const bx = n.x + n.w / 2 - 14;
        const by = n.y - n.h / 2 - 4;
        g.appendChild(svgEl("rect", { class: "m-badge-bg", x: bx - 18, y: by - 8, width: 36, height: 15, rx: 7.5 }));
        const bt = svgEl("text", { class: "m-badge-text", x: bx, y: by + 2.5 });
        bt.textContent = `@all ${bCount}`;
        g.appendChild(bt);
      }
      g.addEventListener("click", () => { state.selectedMember = mName; renderView(); });
      nodesLayer.appendChild(g);
    }
    svg.appendChild(nodesLayer);
    stage.appendChild(svg);

    const totalBroadcasts = Array.from(broadcastsBy.values()).reduce((a, b) => a + b, 0);
    const legend = el("div", "graph-legend");
    const addLeg = (iconNode, text) => { const it = el("span", "legend-item"); it.append(iconNode, document.createTextNode(text)); legend.appendChild(it); };
    addLeg(el("span", "legend-line is-mention"), "@mention, width = count");
    addLeg(el("span", "legend-line is-all"), "via @all");
    addLeg(el("span", "legend-dotted"), "posted with no mention");
    addLeg(el("span", "legend-badge", `@all ${totalBroadcasts}`), "@all posts, drawn by Expand @all");
    stage.appendChild(legend);
  }

  function renderGraph(container) {
    const session = state.session;
    const allPosts = getPosts(session);
    const maxSeq = allPosts.length > 0 ? allPosts[allPosts.length - 1].seq : 0;
    const minSeq = allPosts.length > 0 ? allPosts[0].seq : 0;
    const currentSeq = state.scrubSeq == null || state.scrubSeq > maxSeq ? maxSeq : Math.max(minSeq, state.scrubSeq);
    const isAtHead = state.scrubSeq == null || currentSeq >= maxSeq;
    const postsUpTo = allPosts.filter((p) => p.seq <= currentSeq);

    // Scrubber bar
    const scrub = el("div", "scrubber-bar");
    const startBtn = el("button", "scrub-btn", "|<", { type: "button", title: "First post", disabled: maxSeq === 0 ? "" : null });
    const prevBtn = el("button", "scrub-btn", "<", { type: "button", title: "Previous post", disabled: currentSeq <= minSeq ? "" : null });
    const playBtn = el("button", "scrub-btn is-primary", state.playing ? "||" : "\u25B6", { type: "button", title: state.playing ? "Pause" : "Replay", disabled: maxSeq === 0 ? "" : null });
    const nextBtn = el("button", "scrub-btn", ">", { type: "button", title: "Next post", disabled: currentSeq >= maxSeq ? "" : null });
    const slider = el("input", "scrub-range", null, { type: "range", min: minSeq || 0, max: maxSeq || 0, value: currentSeq || 0, "aria-label": "Timeline scrubber" });
    if (maxSeq === 0) slider.disabled = true;
    const liveBtn = el("button", `live-btn${isAtHead ? " is-at-head" : ""}`, null, { type: "button", title: "Jump to live" });
    liveBtn.append(el("span", "sse-dot"), document.createTextNode(isAtHead ? "Live" : `#${currentSeq}`));

    startBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = minSeq; renderView(); });
    prevBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = Math.max(minSeq, currentSeq - 1); renderView(); });
    nextBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = currentSeq + 1 >= maxSeq ? null : currentSeq + 1; renderView(); });
    liveBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = null; renderView(); });
    slider.addEventListener("input", () => {
      stopPlayback();
      const v = Number(slider.value);
      state.scrubSeq = v >= maxSeq ? null : v;
      renderView();
    });
    playBtn.addEventListener("click", () => {
      if (state.playing) { stopPlayback(); renderView(); return; }
      if (isAtHead && minSeq < maxSeq) state.scrubSeq = minSeq;
      state.playing = true;
      renderView();
      state.playTimer = setInterval(() => {
        const cur = state.scrubSeq ?? minSeq;
        if (cur >= maxSeq) { stopPlayback(); state.scrubSeq = null; renderView(); return; }
        state.scrubSeq = cur + 1 >= maxSeq ? null : cur + 1;
        renderView();
      }, state.playSpeed === 2 ? 350 : 750);
    });
    scrub.append(startBtn, prevBtn, playBtn, nextBtn, slider, liveBtn);
    container.appendChild(scrub);

    // Toolbar row
    const toolbar = el("div", "graph-toolbar");
    const stats = el("div", "graph-stats");
    const spanMs = postsUpTo.length >= 2 ? (Date.parse(postsUpTo[postsUpTo.length - 1].time) - Date.parse(postsUpTo[0].time)) : 0;
    stats.append(el("strong", "", `${postsUpTo.length} ${postsUpTo.length === 1 ? "post" : "posts"}`), document.createTextNode(spanMs > 0 ? ` over ${formatDuration(spanMs)}` : ""));

    const controls = el("div", "graph-controls");
    const seg = el("div", "seg-group", null, { role: "group", "aria-label": "Graph mode" });
    for (const [id, lbl] of [["pack", "Pack"], ["mentions", "Mentions"]]) {
      const b = el("button", `seg-btn${state.graphView === id ? " is-active" : ""}`, lbl, { type: "button" });
      b.addEventListener("click", () => { state.graphView = id; renderView(); });
      seg.appendChild(b);
    }
    controls.appendChild(seg);

    if (state.graphView === "mentions") {
      const makeToggle = (label, on, onClick) => {
        const btn = el("button", `toggle-btn${on ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(on) });
        const track = el("span", "toggle-track");
        track.appendChild(el("span", "toggle-thumb"));
        btn.append(track, document.createTextNode(label));
        btn.addEventListener("click", onClick);
        return btn;
      };
      controls.append(
        makeToggle("Hide inactive", state.hideInactive, () => { state.hideInactive = !state.hideInactive; renderView(); }),
        makeToggle("Expand @all", state.expandAll, () => { state.expandAll = !state.expandAll; renderView(); }),
      );
    }

    const speed = el("select", "speed-select", null, { "aria-label": "Replay speed" });
    speed.append(el("option", "", "1x", { value: "1" }), el("option", "", "2x", { value: "2" }));
    speed.value = String(state.playSpeed);
    speed.addEventListener("change", () => { state.playSpeed = Number(speed.value) || 1; });
    controls.appendChild(speed);

    toolbar.append(stats, controls);
    container.appendChild(toolbar);

    const stage = el("div", "graph-stage");
    if (state.graphView === "pack") renderPackSubView(stage, session, postsUpTo, isAtHead);
    else renderMentionsSubView(stage, session, postsUpTo, isAtHead);
    container.appendChild(stage);

    const inspected = state.selectedMember ? getMembersMap(session).get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Header & shell rendering
  function renderHeader() {
    const s = state.session;
    dom.sessionTitle.textContent = s ? (s.title || s.id) : "T3 Pack";
    document.title = s ? `${s.title || s.id} - T3 Pack` : "T3 Pack";

    dom.sessionSelect.replaceChildren();
    dom.sessionSelect.hidden = state.sessions.length <= 1;
    for (const item of state.sessions) {
      const opt = el("option", "", item.title || item.id, { value: item.id });
      opt.selected = item.id === state.selectedSessionId;
      dom.sessionSelect.appendChild(opt);
    }

    const posts = getPosts(s);
    const activeMembers = getMembers(s).filter((m) => !isRetired(normState(m.state)));
    dom.boardCount.textContent = posts.length > 0 ? String(posts.length) : "";
    dom.membersCount.textContent = activeMembers.length > 0 ? String(activeMembers.length) : "";
  }

  function renderView() {
    renderHeader();
    const prevScroll = dom.view.scrollTop;
    const inner = el("div", "view-inner");
    if (!state.session) {
      const empty = el("div", "empty");
      empty.append(createWolfSvg("alpha", "alpha", "working", 60, 40), el("div", "", "No active session. Waiting for alpha to start one."));
      inner.appendChild(empty);
    } else if (state.tab === "overview") renderOverview(inner);
    else if (state.tab === "board") renderBoard(inner);
    else if (state.tab === "members") renderMembers(inner);
    else renderGraph(inner);
    dom.view.replaceChildren(inner);
    dom.view.scrollTop = prevScroll;
  }

  function setTab(nextTab) {
    if (nextTab !== "graph") stopPlayback();
    state.tab = nextTab;
    for (const btn of dom.tabs) {
      const active = btn.dataset.tab === nextTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    dom.view.scrollTop = 0;
    renderView();
  }

  // Read-only API & SSE
  const apiGet = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  async function loadSessions() {
    const data = await apiGet("/api/sessions");
    state.sessions = (Array.isArray(data?.sessions) ? data.sessions : []).sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || 0) || 0) - (Date.parse(a.updatedAt || a.createdAt || 0) || 0));
    state.activeSessionId = data?.activeSessionId || null;
    renderHeader();
    return state.sessions;
  }

  async function selectSession(id, updateUrl = true) {
    stopPlayback();
    state.scrubSeq = null;
    state.selectedMember = null;
    state.selectedSessionId = id || null;
    if (!id) { state.session = null; renderView(); return; }
    const data = await apiGet(`/api/sessions/${encodeURIComponent(id)}`);
    state.session = data?.session || data;
    if (updateUrl) {
      try { const u = new URL(window.location.href); u.searchParams.set("session", id); window.history.replaceState(null, "", u.toString()); } catch {}
    }
    renderView();
  }

  const setSseState = (live) => {
    state.sseConnected = live;
    dom.sseStatus.className = `sse-status ${live ? "is-live" : "is-reconnecting"}`;
    dom.sseLabel.textContent = live ? "Live" : "Reconnecting";
  };

  function handleSse(eventType, raw) {
    setSseState(true);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return; }
    if (!parsed || typeof parsed !== "object") return;
    const data = parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
    const sid = parsed.sessionId || data.sessionId || data.session?.id || null;
    const type = eventType || parsed.type;

    if (type === "snapshot") {
      if (Array.isArray(data.sessions)) { state.sessions = data.sessions; state.activeSessionId = data.activeSessionId ?? state.activeSessionId; }
      if (data.session?.id && (!state.selectedSessionId || state.selectedSessionId === data.session.id)) {
        state.selectedSessionId = data.session.id;
        state.session = data.session;
        renderView();
      } else renderHeader();
      return;
    }
    if (type === "session_updated") {
      if (data.activeSessionId !== undefined) state.activeSessionId = data.activeSessionId;
      if (data.session?.id) {
        const summary = { id: data.session.id, title: data.session.title, status: data.session.status, updatedAt: data.session.updatedAt };
        const idx = state.sessions.findIndex((s) => s.id === summary.id);
        if (idx >= 0) state.sessions[idx] = { ...state.sessions[idx], ...summary }; else state.sessions.unshift(summary);
        if (!state.selectedSessionId || state.selectedSessionId === summary.id) {
          state.selectedSessionId = summary.id;
          state.session = data.session;
          renderView();
        } else renderHeader();
      }
      return;
    }
    if (!state.session || (sid && sid !== state.session.id)) return;
    if (type === "member_updated" && data.member?.name) {
      if (!state.session.members || Array.isArray(state.session.members)) state.session.members = {};
      state.session.members[data.member.name] = data.member;
      renderView();
    } else if (type === "post_created" && data.post && typeof data.post.seq === "number") {
      if (!Array.isArray(state.session.posts)) state.session.posts = [];
      const idx = state.session.posts.findIndex((p) => p.seq === data.post.seq);
      if (idx >= 0) state.session.posts[idx] = data.post; else state.session.posts.push(data.post);
      if (state.session.members?.[data.post.agent]) state.session.members[data.post.agent].lastPostSeq = data.post.seq;
      renderView();
    } else if (type === "channel_updated" && data.channels) {
      const next = {};
      for (const ch of Array.isArray(data.channels) ? data.channels : Object.values(data.channels)) if (ch?.name) next[ch.name] = ch;
      state.session.channels = next;
      renderView();
    }
  }

  function connectSse() {
    const es = new EventSource("/api/events");
    es.onopen = () => {
      const reconnected = state.hasConnectedOnce && !state.sseConnected;
      state.hasConnectedOnce = true;
      setSseState(true);
      if (reconnected) loadSessions().then(() => (state.selectedSessionId ? selectSession(state.selectedSessionId, false) : null)).catch(() => {});
    };
    es.onerror = () => setSseState(false);
    for (const evt of ["snapshot", "session_updated", "member_updated", "post_created", "channel_updated"]) {
      es.addEventListener(evt, (e) => handleSse(evt, e.data));
    }
    es.onmessage = (e) => handleSse(null, e.data);
  }

  async function init() {
    for (const btn of dom.tabs) btn.addEventListener("click", () => setTab(btn.dataset.tab));
    dom.sessionSelect.addEventListener("change", () => { if (dom.sessionSelect.value) selectSession(dom.sessionSelect.value, true).catch(() => {}); });
    connectSse();
    try {
      const list = await loadSessions();
      const params = new URLSearchParams(window.location.search);
      const qId = params.get("session") || params.get("sessionId");
      await selectSession(qId || state.activeSessionId || list[0]?.id || null, Boolean(qId));
    } catch {
      renderView();
    }
  }

  init();
})();
