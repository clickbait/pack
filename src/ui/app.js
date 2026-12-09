(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const THREAD_LINK_RE = /^t3-thread:\/\/v2\/[A-Za-z0-9:._/-]+$/;

  // 24x16 side-profile pixel-art wolf frames (O=outline, D=shadow, M=coat, L=light, E=eye, S/H=alpha ridge)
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

  // 8 desaturated natural-grey coats with earthy/mineral tints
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
    channel: "all",
    mentionFilter: "all",
    selectedMember: null,
    flashSeq: null,
    sseConnected: false,
    hasConnectedOnce: false,
  };

  const dom = {
    brandWolf: document.getElementById("brand-wolf"),
    sessionSelect: document.getElementById("session-select"),
    sseStatus: document.getElementById("sse-status"),
    sseLabel: document.getElementById("sse-label"),
    tabs: Array.from(document.querySelectorAll(".tab")),
    view: document.getElementById("view"),
  };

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
  const validateThreadLink = (raw) => (typeof raw === "string" && THREAD_LINK_RE.test(raw.trim()) ? raw.trim() : null);
  const copyText = (text, btn) => {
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
  };
  const safeImageSrc = (raw) => (typeof raw === "string" && /^(https?:\/\/|\/|data:image\/)/.test(raw.trim()) ? raw.trim() : null);
  const normState = (raw) => (/^(working|waiting|done|dismissed)$/.test(String(raw || "").toLowerCase()) ? String(raw).toLowerCase() : "waiting");
  const getCoat = (name, role) => {
    if (isAlpha(name, role)) return { coat: ALPHA_COAT, alpha: true };
    const clean = String(name || "").trim().toLowerCase();
    return clean === "user" || clean === "human"
      ? { coat: USER_COAT, alpha: false }
      : { coat: WORKER_COATS[hashStr(clean || "pack") % WORKER_COATS.length], alpha: false };
  };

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

  function formatTime(raw) {
    if (!raw) return "";
    const d = new Date(String(raw));
    if (Number.isNaN(d.getTime())) {
      const m = String(raw).match(/\b(\d{2}:\d{2}:\d{2})\b/);
      return m ? m[1] : String(raw);
    }
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  }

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
    return Array.from(map.values()).sort((a, b) => (a.name === "main" ? -1 : b.name === "main" ? 1 : Number(Boolean(a.archived)) - Number(Boolean(b.archived)) || a.name.localeCompare(b.name)));
  }

  // Safe DOM text builder for post content
  function appendInlineTokens(parent, text) {
    const re = /(`[^`\n]+`|\[(?:done|blocked|stall)\]|@#[a-zA-Z0-9][a-zA-Z0-9_-]*|@[a-zA-Z0-9][a-zA-Z0-9_-]*)/gi;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith("`")) parent.appendChild(el("code", "inline-code", tok.slice(1, -1)));
      else if (tok.startsWith("[")) parent.appendChild(el("span", `status-token is-${tok.slice(1, -1).toLowerCase()}`, tok.toLowerCase()));
      else parent.appendChild(el("span", tok.startsWith("@#") ? "channel-token" : "mention-token", tok));
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function buildPostBody(rawText) {
    const body = el("div", "post-body");
    const text = String(rawText || "").replace(/\r\n/g, "\n");
    const fenceRe = /```[a-zA-Z0-9_+-]*\n?([\s\S]*?)```/g;
    let last = 0;
    let m;
    const addProse = (chunk) => {
      const trimmed = chunk.replace(/^\n+|\n+$/g, "");
      if (!trimmed) return;
      for (const para of trimmed.split(/\n{2,}/)) {
        const p = el("p");
        para.split("\n").forEach((line, i, arr) => {
          appendInlineTokens(p, line);
          if (i < arr.length - 1) p.appendChild(document.createElement("br"));
        });
        body.appendChild(p);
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

  function buildPostRow(p, membersMap, opts = {}) {
    const m = membersMap.get(p.agent);
    const alpha = isAlpha(p.agent, m?.role);
    const row = el("article", `post-row${opts.flash ? " is-flash" : ""}`);
    const head = el("div", "post-head");
    const who = el("div", "post-who");

    if (opts.onSeqClick) {
      const seqBtn = el("button", "post-seq-btn", `#${p.seq}`, { type: "button", title: "View in Board" });
      seqBtn.addEventListener("click", opts.onSeqClick);
      who.appendChild(seqBtn);
    } else {
      who.appendChild(el("span", "seq-tag", `#${p.seq}`));
    }

    who.append(createWolfSvg(p.agent, m?.role, m?.state || "done", alpha ? 30 : 24, alpha ? 20 : 16), el("span", "post-author", displayName(p.agent, m?.role)));
    if (opts.route) who.appendChild(el("span", "mention-route", `-> ${opts.route}`));

    const meta = el("div", "post-meta");
    const kindTag = opts.showOpenStatus
      ? (p.kind === "done" || p.kind === "blocker" || p.kind === "stall" ? p.kind : "open")
      : (p.kind && p.kind !== "message" ? p.kind : null);
    if (kindTag) meta.appendChild(el("span", `kind-label is-${kindTag}`, kindTag));
    meta.appendChild(el("span", "", `#${p.channel || "main"}`));
    const tStr = formatTime(p.time);
    if (tStr) meta.appendChild(el("span", "", tStr));

    head.append(who, meta);
    row.append(head, buildPostBody(p.text));

    if (opts.showScreenshot && p.screenshot) {
      const rawPath = typeof p.screenshot === "string" ? p.screenshot : p.screenshot.path || "";
      const caption = typeof p.screenshot === "string" ? "" : p.screenshot.caption || "";
      if (rawPath || caption) {
        const box = el("div", "screenshot-box");
        const src = safeImageSrc(rawPath);
        if (src) {
          const img = el("img", "screenshot-img", null, { src, alt: caption || "Screenshot", loading: "lazy" });
          img.addEventListener("error", () => img.remove());
          box.appendChild(img);
        }
        const sm = el("div", "screenshot-meta");
        sm.appendChild(el("div", "", caption || "Screenshot"));
        if (rawPath) sm.appendChild(el("div", "screenshot-path", rawPath));
        box.appendChild(sm);
        row.appendChild(box);
      }
    }
    return row;
  }

  function buildMemberInspector(member, opts = {}) {
    const alpha = isAlpha(member.name, member.role);
    const st = normState(member.state);
    const label = displayName(member.name, member.role);
    const box = el("section", `member-inspector${opts.embedded ? " is-embedded" : ""}`, null, { "aria-label": `${label} inspector` });

    const top = el("div", "inspector-top");
    const ident = el("div", "inspector-ident");
    ident.appendChild(createWolfSvg(member.name, member.role, st, alpha ? 48 : 39, alpha ? 32 : 26));
    const info = el("div", "roster-info");
    const line = el("div", "roster-name-line");
    line.appendChild(el("strong", "roster-name", label));
    const roleText = alpha ? "alpha" : String(member.role || "").trim();
    if (roleText && roleText !== label.toLowerCase()) line.appendChild(el("span", "roster-role", roleText));
    const stateEl = el("span", `state-label is-${st}`);
    stateEl.append(el("span", "state-dot"), document.createTextNode(st));
    line.appendChild(stateEl);
    info.appendChild(line);

    const sub = [];
    const model = [member.provider, member.model].filter(Boolean).join(" / ");
    if (model) sub.push(model);
    if (Array.isArray(member.channels) && member.channels.length) sub.push(member.channels.map((c) => `#${c}`).join(" "));
    if (member.lastPostSeq > 0) sub.push(`last #${member.lastPostSeq}`);
    if (sub.length) info.appendChild(el("div", "roster-model", sub.join("  |  ")));
    ident.appendChild(info);

    const actions = el("div", "graph-inspector-actions");
    const validLink = validateThreadLink(member.threadLink);
    const copyValue = validLink || (typeof member.threadId === "string" && member.threadId.trim() ? member.threadId.trim() : null);
    if (copyValue) {
      const copyBtn = el("button", "btn-link", "Copy link", { type: "button", title: validLink ? "Copy t3-thread link" : "Copy thread ID" });
      copyBtn.addEventListener("click", () => copyText(copyValue, copyBtn));
      actions.appendChild(copyBtn);
    }
    const mBtn = el("button", "btn-link", "View mentions", { type: "button" });
    mBtn.addEventListener("click", () => { state.mentionFilter = member.name; setTab("mentions"); });
    actions.appendChild(mBtn);
    if (opts.closable) {
      const closeBtn = el("button", "btn-link", "Close", { type: "button", "aria-label": "Close inspector" });
      closeBtn.addEventListener("click", () => { state.selectedMember = null; renderView(); });
      actions.appendChild(closeBtn);
    }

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
        const seqBtn = el("button", "post-seq-btn", `#${p.seq}`, { type: "button", title: "View in Board" });
        seqBtn.addEventListener("click", () => { state.channel = "all"; state.flashSeq = p.seq; setTab("board"); });
        const snippet = String(p.text || "").replace(/\s+/g, " ").trim();
        item.append(seqBtn, el("span", "inspector-snippet", snippet.length > 110 ? `${snippet.slice(0, 110)}...` : snippet));
        list.appendChild(item);
      }
      box.appendChild(list);
    }
    return box;
  }

  function renderOverview(container) {
    const session = state.session;
    const members = getMembers(session);
    const membersMap = getMembersMap(session);

    const goal = el("section", "goal-block");
    const head = el("div", "goal-head");
    const title = session.plan?.goalTitle || session.title || session.id;
    const status = session.status === "closed" ? "closed" : "active";
    head.append(el("h1", "goal-title", title), el("span", `status-tag is-${status}`, status));
    goal.appendChild(head);
    const line = session.plan?.goalLine || (session.title && session.title !== title ? session.title : "");
    if (line) goal.appendChild(el("p", "goal-line", line));
    container.appendChild(goal);

    const threads = Array.isArray(session.plan?.threads) ? session.plan.threads : [];
    if (threads.length > 0) {
      const sec = el("section", "section");
      sec.appendChild(el("h2", "section-title", "Plan"));
      const list = el("div", "card-list");
      for (const t of threads) {
        const row = el("div", "plan-row");
        const rHead = el("div", "plan-row-head");
        rHead.appendChild(el("span", "plan-row-title", t.title || t.name || t.id || "Thread"));
        if (t.status) rHead.appendChild(el("span", "status-tag", t.status));
        row.appendChild(rHead);
        if (t.goal) row.appendChild(el("div", "plan-row-goal", t.goal));
        const assigned = [...new Set([...(t.members || []), ...(t.tasks || [])])];
        if (assigned.length > 0) {
          const chips = el("div", "chip-row");
          for (const mName of assigned) {
            const m = membersMap.get(mName);
            const label = displayName(mName, m?.role);
            const selected = state.selectedMember === mName;
            const chip = el("button", `member-chip is-clickable${selected ? " is-selected" : ""}`, null, { type: "button", title: `Inspect ${label}` });
            chip.append(createWolfSvg(mName, m?.role, m?.state || "done", 21, 14), el("span", "", label));
            chip.addEventListener("click", () => { state.selectedMember = state.selectedMember === mName ? null : mName; renderView(); });
            chips.appendChild(chip);
          }
          row.appendChild(chips);
        }
        list.appendChild(row);
      }
      sec.appendChild(list);
      container.appendChild(sec);
    }

    const rosterSec = el("section", "section");
    rosterSec.appendChild(el("h2", "section-title", `Pack roster (${members.length})`));
    if (members.length === 0) {
      rosterSec.appendChild(el("div", "empty", "No members joined yet."));
    } else {
      const roster = el("div", "card-list");
      for (const m of members) {
        const alpha = isAlpha(m.name, m.role);
        const st = normState(m.state);
        const label = displayName(m.name, m.role);
        const selected = state.selectedMember === m.name;
        const cls = `roster-row is-clickable${selected ? " is-selected" : ""}${st === "dismissed" ? " is-dismissed" : ""}`;
        const row = el("button", cls, null, { type: "button", title: `Inspect ${label}` });
        row.addEventListener("click", () => { state.selectedMember = state.selectedMember === m.name ? null : m.name; renderView(); });

        const left = el("div", "roster-left");
        left.appendChild(createWolfSvg(m.name, m.role, st, alpha ? 54 : 42, alpha ? 36 : 28));
        const info = el("div", "roster-info");
        const nameLine = el("div", "roster-name-line");
        nameLine.appendChild(el("span", "roster-name", label));
        const roleText = alpha ? "alpha" : String(m.role || "").trim();
        if (roleText && roleText !== label.toLowerCase()) nameLine.appendChild(el("span", "roster-role", roleText));
        info.appendChild(nameLine);
        const modelText = [m.provider, m.model].filter(Boolean).join(" / ");
        if (modelText) info.appendChild(el("span", "roster-model", modelText));
        left.appendChild(info);

        const right = el("div", "roster-right");
        if (m.lastPostSeq > 0) right.appendChild(el("span", "seq-tag", `#${m.lastPostSeq}`));
        const stateEl = el("span", `state-label is-${st}`);
        stateEl.append(el("span", "state-dot"), document.createTextNode(st));
        right.appendChild(stateEl);
        row.append(left, right);
        roster.appendChild(row);
      }
      rosterSec.appendChild(roster);
    }
    container.appendChild(rosterSec);

    const inspected = state.selectedMember ? membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected, { closable: true }));
  }

  function renderPackGraph(container) {
    const members = getMembers(state.session);
    if (members.length === 0) { container.appendChild(el("div", "empty", "No members in this session yet.")); return; }

    const alphaMember = members.find((m) => isAlpha(m.name, m.role)) || members[0];
    const workers = members.filter((m) => m !== alphaMember);
    const cx = 320;
    const cy = 188;
    const ringR = workers.length > 6 ? 142 : 128;
    const pos = new Map([[alphaMember.name, { x: cx, y: cy, r: 34, member: alphaMember, alpha: true }]]);
    workers.forEach((w, idx) => {
      const a = -Math.PI / 2 + (2 * Math.PI * idx) / Math.max(workers.length, 1);
      pos.set(w.name, { x: Math.round(cx + ringR * Math.cos(a)), y: Math.round(cy + ringR * Math.sin(a)), r: 26, member: w, alpha: false });
    });

    const edgeMap = new Map();
    let latestEdgeKey = null;
    for (const p of getPosts(state.session)) {
      if (!pos.has(p.agent)) continue;
      const targets = p.broadcast ? members.map((m) => m.name).filter((n) => n !== p.agent) : (p.mentions || []);
      for (const t of targets) {
        if (t === p.agent || !pos.has(t)) continue;
        const key = `${p.agent}->${t}`;
        const prev = edgeMap.get(key) || { from: p.agent, to: t, count: 0 };
        prev.count += 1;
        edgeMap.set(key, prev);
        latestEdgeKey = key;
      }
    }

    const wrap = el("div", "card-list");
    const svg = svgEl("svg", { class: "pack-svg", viewBox: "0 0 640 376", role: "img", "aria-label": "Pack communication graph" });
    const defs = svgEl("defs");
    for (const [id, fill] of [["arrow-default", "rgba(255,255,255,0.34)"], ["arrow-recent", "#d9a452"]]) {
      const mk = svgEl("marker", { id, viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: "auto" });
      mk.appendChild(svgEl("path", { d: "M0,1 L7,4 L0,7 Z", fill }));
      defs.appendChild(mk);
    }
    svg.appendChild(defs);
    if (workers.length > 0) svg.appendChild(svgEl("circle", { class: "graph-ring", cx, cy, r: ringR }));

    const edgeEls = [];
    const edgesLayer = svgEl("g");
    for (const [key, edge] of edgeMap.entries()) {
      const a = pos.get(edge.from);
      const b = pos.get(edge.to);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const bend = edgeMap.has(`${edge.to}->${edge.from}`) ? 24 : 10;
      const sx = a.x + ux * (a.r + 3);
      const sy = a.y + uy * (a.r + 3);
      const ex = b.x - ux * (b.r + 6);
      const ey = b.y - uy * (b.r + 6);
      const mx = (sx + ex) / 2 - uy * bend;
      const my = (sy + ey) / 2 + ux * bend;
      const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      const isRecent = key === latestEdgeKey;

      const g = svgEl("g");
      const path = svgEl("path", { class: isRecent ? "graph-edge is-recent" : "graph-edge", d, "marker-end": isRecent ? "url(#arrow-recent)" : "url(#arrow-default)" });
      const lx = 0.25 * sx + 0.5 * mx + 0.25 * ex;
      const ly = 0.25 * sy + 0.5 * my + 0.25 * ey;
      const lbl = svgEl("text", { class: "graph-edge-label", x: lx.toFixed(1), y: (ly + 3.5).toFixed(1) });
      lbl.textContent = String(edge.count);
      g.append(path, svgEl("rect", { class: "graph-edge-bg", x: (lx - 9).toFixed(1), y: (ly - 7).toFixed(1), width: 18, height: 14, rx: 3 }), lbl);
      if (isRecent) {
        const dot = svgEl("circle", { r: 2.5, fill: "#d9a452" });
        dot.appendChild(svgEl("animateMotion", { dur: "2.2s", repeatCount: "indefinite", path: d }));
        g.appendChild(dot);
      }
      edgesLayer.appendChild(g);
      edgeEls.push({ from: edge.from, to: edge.to, el: path });
    }
    svg.appendChild(edgesLayer);

    const nodesLayer = svgEl("g");
    for (const [mName, n] of pos.entries()) {
      const m = n.member;
      const st = normState(m.state);
      const nodeCls = `graph-node${n.alpha ? " is-alpha" : ""}${st === "working" ? " is-working" : ""}${state.selectedMember === mName ? " is-selected" : ""}`;
      const holder = svgEl("g", { class: nodeCls, role: "button", tabindex: "0", "aria-label": `Inspect ${displayName(m.name, m.role)}` });
      const w = n.alpha ? 48 : 36;
      const h = n.alpha ? 32 : 24;
      const sprite = createWolfSvg(m.name, m.role, st, w, h);
      sprite.setAttribute("x", String(n.x - w / 2));
      sprite.setAttribute("y", String(n.y - h / 2));
      const label = svgEl("text", { class: "graph-node-label", x: n.x, y: n.y + n.r + 13 });
      label.textContent = displayName(m.name, m.role);
      const sub = svgEl("text", { class: "graph-node-sub", x: n.x, y: n.y + n.r + 24 });
      sub.textContent = st;
      holder.append(svgEl("circle", { class: "graph-node-circle", cx: n.x, cy: n.y, r: n.r }), sprite, label, sub);

      const toggleSelect = () => { state.selectedMember = state.selectedMember === mName ? null : mName; renderView(); };
      holder.addEventListener("mouseenter", () => { for (const e of edgeEls) e.el.classList.toggle("is-dim", e.from !== mName && e.to !== mName); });
      holder.addEventListener("mouseleave", () => { for (const e of edgeEls) e.el.classList.remove("is-dim"); });
      holder.addEventListener("click", toggleSelect);
      holder.addEventListener("keydown", (evt) => { if (evt.key === "Enter" || evt.key === " ") { evt.preventDefault(); toggleSelect(); } });
      nodesLayer.appendChild(holder);
    }
    svg.appendChild(nodesLayer);
    wrap.appendChild(svg);

    const inspected = (state.selectedMember && pos.get(state.selectedMember)?.member) || alphaMember;
    if (inspected) wrap.appendChild(buildMemberInspector(inspected, { embedded: true }));
    container.appendChild(wrap);
  }

  function renderMentions(container) {
    const members = getMembers(state.session);
    const membersMap = getMembersMap(state.session);
    const bar = el("div", "filter-bar");
    for (const [id, label] of [["all", "All"], ...members.map((m) => [m.name, displayName(m.name, m.role)])]) {
      const btn = el("button", `filter-pill${state.mentionFilter === id ? " is-active" : ""}`, label, { type: "button" });
      btn.addEventListener("click", () => { state.mentionFilter = id; renderView(); });
      bar.appendChild(btn);
    }
    container.appendChild(bar);

    const directed = getPosts(state.session).filter((p) => {
      const targets = p.broadcast ? ["all"] : (p.mentions || []);
      if (targets.length === 0) return false;
      return state.mentionFilter === "all" || p.agent === state.mentionFilter || targets.includes(state.mentionFilter) || p.broadcast;
    });
    if (directed.length === 0) { container.appendChild(el("div", "empty", "No directed mentions yet.")); return; }

    const feed = el("div", "card-list");
    for (const p of directed) {
      const route = p.broadcast ? "@all" : (p.mentions || []).map((t) => `@${displayName(t, membersMap.get(t)?.role)}`).join(" ");
      feed.appendChild(buildPostRow(p, membersMap, {
        route,
        showOpenStatus: true,
        onSeqClick: () => { state.channel = "all"; state.flashSeq = p.seq; setTab("board"); },
      }));
    }
    container.appendChild(feed);
  }

  function renderBoard(container) {
    const channels = getChannels(state.session);
    const posts = getPosts(state.session);
    const membersMap = getMembersMap(state.session);
    const counts = new Map();
    for (const p of posts) counts.set(p.channel || "main", (counts.get(p.channel || "main") || 0) + 1);
    if (state.channel !== "all" && !channels.some((c) => c.name === state.channel)) state.channel = "all";

    const bar = el("div", "filter-bar");
    for (const [id, label, archived] of [["all", `all (${posts.length})`, false], ...channels.map((c) => [c.name, `#${c.name} (${counts.get(c.name) || 0})${c.archived ? " archived" : ""}`, Boolean(c.archived)])]) {
      const btn = el("button", `filter-pill${state.channel === id ? " is-active" : ""}${archived ? " is-archived" : ""}`, label, { type: "button" });
      btn.addEventListener("click", () => { state.channel = id; renderView(); });
      bar.appendChild(btn);
    }
    container.appendChild(bar);

    const visible = state.channel === "all" ? posts : posts.filter((p) => (p.channel || "main") === state.channel);
    if (visible.length === 0) { container.appendChild(el("div", "empty", "No messages in this channel.")); return; }

    const feed = el("div", "card-list");
    let flashNode = null;
    for (const p of visible) {
      const row = buildPostRow(p, membersMap, { flash: state.flashSeq === p.seq, showScreenshot: true });
      if (state.flashSeq === p.seq) flashNode = row;
      feed.appendChild(row);
    }
    container.appendChild(feed);
    if (flashNode) { flashNode.scrollIntoView({ behavior: "smooth", block: "center" }); state.flashSeq = null; }
  }

  function renderSessionSelect() {
    dom.sessionSelect.replaceChildren();
    if (state.sessions.length === 0) {
      dom.sessionSelect.appendChild(el("option", "", "No sessions"));
      dom.sessionSelect.disabled = true;
      return;
    }
    dom.sessionSelect.disabled = false;
    for (const s of state.sessions) {
      const opt = el("option", "", s.title || s.id, { value: s.id });
      opt.selected = s.id === state.selectedSessionId;
      dom.sessionSelect.appendChild(opt);
    }
  }

  function renderView() {
    const prevScroll = dom.view.scrollTop;
    const inner = el("div", "view-inner");
    if (!state.session) {
      const empty = el("div", "empty");
      empty.append(createWolfSvg("alpha", "alpha", "working", 60, 40), el("div", "", "No active session. Waiting for alpha to start one."));
      inner.appendChild(empty);
    } else if (state.tab === "overview") renderOverview(inner);
    else if (state.tab === "pack") renderPackGraph(inner);
    else if (state.tab === "mentions") renderMentions(inner);
    else renderBoard(inner);
    dom.view.replaceChildren(inner);
    dom.view.scrollTop = prevScroll;
  }

  function setTab(nextTab) {
    state.tab = nextTab;
    for (const btn of dom.tabs) {
      const active = btn.dataset.tab === nextTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    dom.view.scrollTop = 0;
    renderView();
  }

  const apiGet = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  async function loadSessions() {
    const data = await apiGet("/api/sessions");
    state.sessions = (Array.isArray(data?.sessions) ? data.sessions : []).sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || 0) || 0) - (Date.parse(a.updatedAt || a.createdAt || 0) || 0));
    state.activeSessionId = data?.activeSessionId || null;
    renderSessionSelect();
    return state.sessions;
  }

  async function selectSession(id, updateUrl = true) {
    state.selectedSessionId = id || null;
    if (!id) { state.session = null; renderView(); return; }
    const data = await apiGet(`/api/sessions/${encodeURIComponent(id)}`);
    state.session = data?.session || data;
    if (updateUrl) {
      try { const u = new URL(window.location.href); u.searchParams.set("session", id); window.history.replaceState(null, "", u.toString()); } catch {}
    }
    renderSessionSelect();
    renderView();
  }

  const setSseState = (live) => {
    state.sseConnected = live;
    dom.sseStatus.className = `sse-status ${live ? "is-live" : "is-reconnecting"}`;
    dom.sseLabel.textContent = live ? "live" : "reconnecting";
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
      if (Array.isArray(data.sessions)) { state.sessions = data.sessions; state.activeSessionId = data.activeSessionId ?? state.activeSessionId; renderSessionSelect(); }
      if (data.session?.id && (!state.selectedSessionId || state.selectedSessionId === data.session.id)) { state.selectedSessionId = data.session.id; state.session = data.session; renderSessionSelect(); renderView(); }
      return;
    }
    if (type === "session_updated") {
      if (data.activeSessionId !== undefined) state.activeSessionId = data.activeSessionId;
      if (data.session?.id) {
        const summary = { id: data.session.id, title: data.session.title, status: data.session.status, updatedAt: data.session.updatedAt };
        const idx = state.sessions.findIndex((s) => s.id === summary.id);
        if (idx >= 0) state.sessions[idx] = { ...state.sessions[idx], ...summary }; else state.sessions.unshift(summary);
        if (!state.selectedSessionId || state.selectedSessionId === summary.id) { state.selectedSessionId = summary.id; state.session = data.session; renderView(); }
        renderSessionSelect();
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
    dom.brandWolf.appendChild(createWolfSvg("alpha", "alpha", "working", 36, 24));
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
