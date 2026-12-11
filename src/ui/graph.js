/* Pack Graph tab: window.PackGraph.renderGraph(container, ctx). CSP-safe: DOM/SVG built with createElement(NS) only. */
(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SANS = "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  const MONO = "ui-monospace, Cascadia Code, Fira Code, Consolas, Menlo, monospace";
  // Presentation-attribute fallbacks; styles.css overrides them through the same class names.
  const C = {
    sent: "#60a5fa", wait: "#eab308", blocked: "#ef4444", done: "#34d399", mention: "#a1a1aa", all: "#52525c",
    text: "#f4f4f6", soft: "#c9c9d1", muted: "#7e7e8a", faint: "#52525c",
    card: "#101014", alphaCard: "#131318", sub: "#0a0a0d", line: "rgba(255,255,255,0.10)", gold: "#d4a052",
  };
  const STATE_COLOR = { working: C.wait, waiting: C.muted, done: C.done, blocked: C.blocked, dismissed: C.faint };
  const ZOOM_MIN = 0.4;
  const ZOOM_MAX = 2.5;
  // Small graphs keep 1:1 scale instead of stretching to the full frame width.
  const MIN_VB_W = 960;

  // Latest render; module-level listeners read it so re-renders never stack handlers.
  const live = { ctx: null, container: null, drag: null, dragMoved: false };

  const s = (tag, attrs, text) => {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    if (text != null) n.textContent = String(text);
    return n;
  };
  const h = (tag, cls, text, attrs) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    return n;
  };
  const clip = (str, n) => {
    const v = String(str || "");
    return v.length > n ? `${v.slice(0, n - 1)}…` : v;
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const f1 = (v) => Number(v.toFixed(1));
  const shortModel = (m) => (m ? clip(String(m).replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2"), 14) : "");
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const isDoneKind = (p) => p.kind === "done" || /\[done\]/i.test(p.text || "");
  const isBlockKind = (p) => p.kind === "blocker" || p.kind === "stall" || /\[(blocked|stall)\]/i.test(p.text || "");

  function blockerNames(ctx, postsUpTo) {
    let raw;
    try { raw = ctx.helpers.getActiveBlockerMembers?.(ctx.session, postsUpTo); } catch { raw = null; }
    const out = new Set();
    if (raw) for (const x of raw) { const n = typeof x === "string" ? x : x?.name || x?.agent; if (n) out.add(n); }
    return out;
  }

  function wolf(name, role, pose, w, hgt, title) {
    const api = window.PackWolves;
    if (api?.createWolfSvg) return api.createWolfSvg(name, role, pose, w, hgt, title ? { title } : undefined);
    return s("svg", { width: w, height: hgt, viewBox: "0 0 64 48" });
  }

  function timeline(ctx) {
    const st = ctx.state;
    const all = ctx.helpers.getPosts(ctx.session);
    const maxSeq = all.length ? all[all.length - 1].seq : 0;
    const minSeq = all.length ? all[0].seq : 0;
    const currentSeq = st.scrubSeq == null || st.scrubSeq > maxSeq ? maxSeq : Math.max(minSeq, st.scrubSeq);
    const isAtHead = st.scrubSeq == null || currentSeq >= maxSeq;
    const postsUpTo = all.filter((p) => p.seq <= currentSeq);
    return { all, maxSeq, minSeq, currentSeq, isAtHead, postsUpTo };
  }

  function seekTo(ctx, seq) {
    const { maxSeq } = timeline(ctx);
    ctx.state.scrubSeq = seq == null || seq >= maxSeq ? null : seq;
  }

  function step(ctx, dir) {
    const tl = timeline(ctx);
    const target = dir < 0 ? [...tl.all].reverse().find((p) => p.seq < tl.currentSeq) : tl.all.find((p) => p.seq > tl.currentSeq);
    if (!target) return false;
    ctx.actions.stopPlayback();
    seekTo(ctx, target.seq);
    return true;
  }

  function togglePlay(ctx) {
    if (ctx.state.playing) { ctx.actions.stopPlayback(); ctx.actions.renderView(); } else ctx.actions.startPlayback();
  }

  // Global listeners, bound once.
  let bound = false;
  function bindGlobal() {
    if (bound) return;
    bound = true;
    document.addEventListener("keydown", (e) => {
      const ctx = live.ctx;
      if (!ctx || !live.container?.isConnected || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      if (t?.closest?.("input, select, textarea, [contenteditable='true'], [contenteditable='']")) return;
      if (e.key === " " || e.code === "Space") {
        if (t?.closest?.("button, a")) return;
        e.preventDefault();
        togglePlay(ctx);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        if (step(ctx, e.key === "ArrowLeft" ? -1 : 1)) ctx.actions.renderView();
      }
    });
    window.addEventListener("pointermove", (e) => {
      const d = live.drag;
      if (!d) return;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      if (!live.dragMoved && Math.hypot(dx, dy) < 4) return;
      live.dragMoved = true;
      d.frame.classList.add("is-panning");
      const st = live.ctx.state;
      st.panX = d.panX0 + dx * d.unit;
      st.panY = d.panY0 + dy * d.unit;
      d.apply();
    });
    const end = () => {
      if (!live.drag) return;
      live.drag.frame.classList.remove("is-panning");
      live.drag = null;
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  // Scrubber, replay banner, toolbar
  function buildScrubber(ctx, onSeek) {
    const st = ctx.state;
    const bar = h("div", "scrubber-bar", null, { role: "group", "aria-label": "Timeline replay" });
    const first = h("button", "scrub-btn", "|<", { type: "button", title: "First post", "aria-label": "First post" });
    const prev = h("button", "scrub-btn", "<", { type: "button", title: "Previous post (←)", "aria-label": "Previous post" });
    const play = h("button", "scrub-btn is-primary", null, { type: "button" });
    const next = h("button", "scrub-btn", ">", { type: "button", title: "Next post (→)", "aria-label": "Next post" });
    const range = h("input", "scrub-range", null, { type: "range", step: 1, "aria-label": "Timeline scrubber" });
    const liveBtn = h("button", "live-btn", null, { type: "button", title: "Jump to live head" });
    const liveDot = h("span", "sse-dot");
    const liveText = document.createTextNode("");
    liveBtn.append(liveDot, liveText);
    const speed = h("select", "speed-select", null, { "aria-label": "Replay speed" });
    for (const v of [0.5, 1, 2]) speed.appendChild(h("option", "", `${v}x`, { value: String(v) }));
    speed.value = String(st.playSpeed || 1);

    const refresh = () => {
      const tl = timeline(ctx);
      const empty = tl.maxSeq === 0;
      first.disabled = empty || tl.currentSeq <= tl.minSeq;
      prev.disabled = empty || tl.currentSeq <= tl.minSeq;
      next.disabled = empty || tl.isAtHead;
      play.disabled = tl.all.length < 2;
      play.textContent = st.playing ? "❚❚" : "▶";
      play.title = st.playing ? "Pause (Space)" : "Replay (Space)";
      play.setAttribute("aria-label", st.playing ? "Pause replay" : "Start replay");
      range.min = String(tl.minSeq);
      range.max = String(tl.maxSeq);
      range.value = String(tl.currentSeq);
      range.disabled = empty;
      liveBtn.classList.toggle("is-at-head", tl.isAtHead);
      liveText.textContent = tl.isAtHead ? "Live" : `#${tl.currentSeq}`;
    };

    first.addEventListener("click", () => { ctx.actions.stopPlayback(); seekTo(ctx, timeline(ctx).minSeq); ctx.actions.renderView(); });
    prev.addEventListener("click", () => { if (step(ctx, -1)) ctx.actions.renderView(); });
    next.addEventListener("click", () => { if (step(ctx, 1)) ctx.actions.renderView(); });
    play.addEventListener("click", () => togglePlay(ctx));
    liveBtn.addEventListener("click", () => { ctx.actions.stopPlayback(); st.scrubSeq = null; ctx.actions.renderView(); });
    // Dragging the slider repaints only the canvas so the range input is not replaced mid-drag.
    range.addEventListener("input", () => {
      if (st.playing) ctx.actions.stopPlayback();
      const v = Number(range.value);
      const tl = timeline(ctx);
      const snap = [...tl.all].reverse().find((p) => p.seq <= v);
      seekTo(ctx, snap ? snap.seq : tl.minSeq);
      refresh();
      onSeek();
    });
    speed.addEventListener("change", () => {
      st.playSpeed = Number(speed.value) || 1;
      if (st.playing) ctx.actions.startPlayback();
    });

    bar.append(first, prev, play, next, range, liveBtn, speed);
    refresh();
    return bar;
  }

  function buildBanner(ctx, tl) {
    const H = ctx.helpers;
    const post = tl.postsUpTo[tl.postsUpTo.length - 1];
    if (!post) {
      const b = h("div", "replay-banner is-empty", null, { role: "status" });
      b.appendChild(h("span", "replay-banner-text", "Waiting for first board message…"));
      return b;
    }
    const members = H.getMembersMap(ctx.session);
    const label = (n) => `@${H.displayName(n, members.get(n)?.role)}`;
    const kind = String(post.kind || "message");
    const b = h("div", "replay-banner", null, { role: "status", "aria-live": "polite" });
    const metaTip = [`#${post.channel || "main"}`, H.formatClock(post.time)].filter(Boolean).join(" · ");
    const meta = h("span", "replay-banner-meta", null, { title: metaTip || null });
    meta.appendChild(h("span", "replay-seq", `#${post.seq}`));
    if (kind === "blocker" || kind === "stall") meta.appendChild(h("span", `replay-kind-pill is-${kind}`, kind));
    const targets = post.broadcast ? ["@all"] : (Array.isArray(post.mentions) ? post.mentions : []).map(label);
    const route = h("span", "replay-banner-route", `${label(post.agent)}${targets.length ? ` -> ${clip(targets.join(" "), 48)}` : ""}`);
    const rawLine = oneLine(post.text);
    const cleanLine = rawLine.replace(/^(?:@[a-zA-Z0-9_-]+\s+|\[(?:done|blocked|stall|decision|review|approved|changes-requested)\]\s*)+/i, "") || rawLine;
    const text = h("span", "replay-banner-text", clip(cleanLine, 180), { title: clip(rawLine, 600) });
    const jump = h("button", "replay-banner-jump", "Jump to Board", { type: "button", title: `Open #${post.seq} on the Board` });
    jump.addEventListener("click", () => ctx.actions.jumpToPost(post.seq));
    b.append(meta, route, text, jump);
    return b;
  }

  function buildToolbar(ctx, tl, zoomUi) {
    const st = ctx.state;
    const H = ctx.helpers;
    const bar = h("div", "graph-toolbar");
    const stats = h("div", "graph-stats");
    const spanMs = tl.postsUpTo.length >= 2 ? Date.parse(tl.postsUpTo[tl.postsUpTo.length - 1].time) - Date.parse(tl.postsUpTo[0].time) : 0;
    const active = H.getMembers(ctx.session).filter((m) => !H.isRetired(H.getStateAtSeq(m, tl.postsUpTo, tl.isAtHead))).length;
    stats.append(
      h("strong", "", `${tl.postsUpTo.length} ${tl.postsUpTo.length === 1 ? "post" : "posts"}`),
      document.createTextNode(`${spanMs > 0 ? ` over ${H.formatDuration(spanMs)}` : ""} · `),
      h("strong", "", String(active)),
      document.createTextNode(` active ${active === 1 ? "wolf" : "wolves"}`),
    );

    const controls = h("div", "graph-controls");
    const seg = h("div", "seg-group", null, { role: "group", "aria-label": "Graph mode" });
    for (const [id, lbl] of [["pack", "Pack"], ["mentions", "Mentions"]]) {
      const b = h("button", `seg-btn${st.graphView === id ? " is-active" : ""}`, lbl, { type: "button", "aria-pressed": String(st.graphView === id) });
      b.addEventListener("click", () => { if (st.graphView !== id) { st.graphView = id; ctx.actions.renderView(); } });
      seg.appendChild(b);
    }
    controls.appendChild(seg);

    const toggle = (label, on, flip) => {
      const b = h("button", `toggle-btn${on ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(on) });
      const track = h("span", "toggle-track");
      track.appendChild(h("span", "toggle-thumb"));
      b.append(track, document.createTextNode(label));
      b.addEventListener("click", () => { flip(); ctx.actions.renderView(); });
      return b;
    };
    controls.appendChild(toggle("Hide inactive", Boolean(st.hideInactive), () => { st.hideInactive = !st.hideInactive; }));
    if (st.graphView === "mentions") {
      controls.appendChild(toggle("Expand @all", Boolean(st.expandAll), () => { st.expandAll = !st.expandAll; }));
      const pills = h("div", "filter-pills", null, { role: "group", "aria-label": "Edge filter" });
      for (const [id, lbl, cls] of [["all", "All", ""], ["handoffs", "Handoffs", " is-done"], ["blockers", "Blockers", " is-blocker"]]) {
        const on = (st.graphFilter || "all") === id;
        const b = h("button", `kind-pill filter-pill${cls}${on ? " is-active" : ""}`, lbl, { type: "button", "aria-pressed": String(on) });
        b.addEventListener("click", () => { st.graphFilter = id; ctx.actions.renderView(); });
        pills.appendChild(b);
      }
      controls.appendChild(pills);
    }
    controls.appendChild(zoomUi);
    bar.append(stats, controls);
    return bar;
  }

  // Zoom / pan: a transform attribute on <g class="graph-viewport">; never re-renders.
  function buildZoom(ctx) {
    const st = ctx.state;
    const box = h("div", "zoom-controls", null, { role: "group", "aria-label": "Zoom" });
    const out = h("button", "zoom-btn", "−", { type: "button", title: "Zoom out", "aria-label": "Zoom out" });
    const readout = h("span", "zoom-readout", null, { "aria-live": "polite" });
    const inn = h("button", "zoom-btn", "+", { type: "button", title: "Zoom in", "aria-label": "Zoom in" });
    const fit = h("button", "zoom-btn is-fit", "Fit", { type: "button", title: "Fit graph to view" });
    box.append(out, readout, inn, fit);
    const ui = { box, target: null };
    const apply = () => {
      readout.textContent = `${Math.round(st.zoom * 100)}%`;
      ui.target?.viewport.setAttribute("transform", `translate(${f1(st.panX)} ${f1(st.panY)}) scale(${Number(st.zoom.toFixed(3))})`);
    };
    const zoomAt = (z, px, py) => {
      const nz = clamp(z, ZOOM_MIN, ZOOM_MAX);
      st.panX = px - (px - st.panX) * (nz / st.zoom);
      st.panY = py - (py - st.panY) * (nz / st.zoom);
      st.zoom = nz;
      apply();
    };
    const center = () => (ui.target ? [ui.target.vbW / 2, ui.target.vbH / 2] : [0, 0]);
    out.addEventListener("click", () => zoomAt(st.zoom / 1.2, ...center()));
    inn.addEventListener("click", () => zoomAt(st.zoom * 1.2, ...center()));
    fit.addEventListener("click", () => { st.zoom = 1; st.panX = 0; st.panY = 0; apply(); });

    // Wire a freshly built canvas to the zoom state.
    ui.attach = (frame, svg, viewport, vbW, vbH) => {
      ui.target = { viewport, vbW, vbH };
      apply();
      const toVb = (e) => {
        const r = svg.getBoundingClientRect();
        const k = r.width > 0 ? vbW / r.width : 1;
        return [(e.clientX - r.left) * k, (e.clientY - r.top) * k, k];
      };
      frame.addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const [px, py] = toVb(e);
        zoomAt(st.zoom * Math.exp(-clamp(e.deltaY, -120, 120) * 0.0022), px, py);
      }, { passive: false });
      frame.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        live.dragMoved = false;
        live.drag = { frame, x0: e.clientX, y0: e.clientY, panX0: st.panX, panY0: st.panY, unit: toVb(e)[2], apply };
      });
      // A drag that started on a card must not also select it.
      frame.addEventListener("click", (e) => { if (live.dragMoved) { e.stopPropagation(); e.preventDefault(); live.dragMoved = false; } }, true);
    };
    return ui;
  }

  function buildCanvas(vbW, vbH, label, zoomUi) {
    const frame = h("div", "graph-canvas-frame");
    const svg = s("svg", { class: "graph-svg", viewBox: `0 0 ${f1(vbW)} ${f1(vbH)}`, role: "img", "aria-label": label, "font-family": SANS });
    const defs = s("defs");
    const viewport = s("g", { class: "graph-viewport" });
    svg.append(defs, viewport);
    frame.appendChild(svg);
    zoomUi.attach(frame, svg, viewport, vbW, vbH);
    return { frame, svg, defs, viewport };
  }

  function addMarker(defs, id, color, size = 9) {
    const m = s("marker", { id, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: size, markerHeight: size, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" });
    m.appendChild(s("path", { d: "M0,1 L9,5 L0,9 Z", fill: color }));
    defs.appendChild(m);
  }

  function legendSwatch(color, dash) {
    const sv = s("svg", { class: "legend-swatch", width: 24, height: 10, viewBox: "0 0 24 10", "aria-hidden": "true" });
    sv.appendChild(s("line", { x1: 1, y1: 5, x2: 23, y2: 5, stroke: color, "stroke-width": 2, "stroke-dasharray": dash || null, "stroke-linecap": "round" }));
    return sv;
  }

  function buildLegend(items, hint) {
    const lg = h("div", "graph-legend");
    for (const [node, text] of items) {
      const it = h("span", "legend-item");
      it.append(node, document.createTextNode(text));
      lg.appendChild(it);
    }
    if (hint) lg.appendChild(h("span", "graph-hint", hint));
    return lg;
  }

  // Focus: dim everything not incident to the focused node via class + opacity toggles.
  function makeFocus(nodes, edges) {
    const neighbors = (id) => {
      const set = new Set([id]);
      for (const e of edges) if (e.a === id || e.b === id) { set.add(e.a); set.add(e.b); }
      return set;
    };
    return (id) => {
      const keep = id ? neighbors(id) : null;
      for (const [nid, g] of nodes) {
        const dim = Boolean(keep && !keep.has(nid));
        g.classList.toggle("is-dimmed", dim);
        g.classList.toggle("is-focused", Boolean(id && nid === id));
        // styles.css dims the child card via .is-dimmed > rect too, so the group stays at 0.5 to avoid compounding to invisible.
        if (dim) g.setAttribute("opacity", "0.5"); else g.removeAttribute("opacity");
        g.querySelector(":scope > .m-pill, :scope > .territory-card")?.classList.toggle("is-focused", Boolean(id && nid === id));
      }
      for (const e of edges) {
        const on = Boolean(id && (e.a === id || e.b === id));
        const dim = Boolean(id && !on);
        for (const el of e.els) { el.classList.toggle("is-focused", on); el.classList.toggle("is-dimmed", dim); }
        if (dim) e.g.setAttribute("opacity", "0.12"); else e.g.removeAttribute("opacity");
      }
    };
  }

  // Pack topology
  const CARD_W = 264;
  const SUB_W = 116;
  const SUB_H = 74;
  const SUB_GAP = 10;
  const HEAD_H = 56;
  const MAX_SHOWN = 6;
  const ALPHA_W = 344;
  const ALPHA_H = 142;
  const GAP_X = 44;
  const BAND = 74;
  const PAD = 32;

  const cardHeight = (n, expanded) => {
    if (n === 0) return HEAD_H + 30;
    const rows = Math.ceil((expanded ? n : Math.min(n, MAX_SHOWN)) / 2);
    return HEAD_H + rows * (SUB_H + SUB_GAP) - SUB_GAP + 14 + (n > MAX_SHOWN ? 18 : 0);
  };

  function layoutPack(threads) {
    const n = threads.length;
    const topCount = n <= 3 ? 0 : Math.min(3, Math.ceil(n / 2));
    const rowSets = [];
    if (topCount) rowSets.push({ items: threads.slice(0, topCount), top: true });
    rowSets.push({ alpha: true });
    for (let i = topCount; i < n; i += 3) rowSets.push({ items: threads.slice(i, i + 3) });

    const rowW = (k) => k * CARD_W + (k - 1) * GAP_X;
    const contentW = Math.max(ALPHA_W, ...rowSets.filter((r) => r.items).map((r) => rowW(r.items.length)));
    const vbW = Math.max(MIN_VB_W, contentW + PAD * 2);
    const cx = vbW / 2;
    const boxes = new Map();
    const rows = [];
    let y = PAD;
    rowSets.forEach((rs, idx) => {
      const row = { index: idx, top: y, boxes: [] };
      if (rs.alpha) {
        const b = { id: "__alpha__", x: cx - ALPHA_W / 2, y, w: ALPHA_W, h: ALPHA_H, row: idx };
        boxes.set(b.id, b);
        row.boxes.push(b);
        row.bottom = y + ALPHA_H;
      } else {
        const hgt = Math.max(...rs.items.map((t) => cardHeight(t.items.length, t.expanded)));
        let x = cx - rowW(rs.items.length) / 2;
        for (const t of rs.items) {
          const b = { id: t.id, x, y, w: CARD_W, h: hgt, row: idx, thread: t };
          boxes.set(b.id, b);
          row.boxes.push(b);
          x += CARD_W + GAP_X;
        }
        row.bottom = y + hgt;
      }
      rows.push(row);
      y = row.bottom + BAND;
    });
    for (const b of boxes.values()) { b.cx = b.x + b.w / 2; b.cy = b.y + b.h / 2; }
    return { boxes, rows, vbW, vbH: y - BAND + PAD, alphaRow: rows.findIndex((r) => r.boxes[0]?.id === "__alpha__") };
  }

  // Orthogonal-ish cubic routing through the free bands between rows (and column gutters when rows must be crossed).
  function routePack(lay, a, b, offA, offB) {
    const { rows, alphaRow } = lay;
    const portX = (box, other, off) => {
      if (box.id !== "__alpha__") return box.cx + off;
      const spread = ((other.cx - box.cx) / Math.max(1, lay.vbW / 2)) * (box.w / 2 - 28);
      return clamp(box.cx + spread + off, box.x + 18, box.x + box.w - 18);
    };
    const x0 = portX(a, b, offA);
    const x3 = portX(b, a, offB);
    if (a.row === b.row) {
      const down = a.row < alphaRow;
      const y0 = down ? a.y + a.h : a.y;
      const y3 = (down ? b.y + b.h : b.y) + (down ? 3 : -3);
      const d = (down ? 1 : -1) * BAND * 0.62;
      return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(y0 + d)} ${f1(x3)} ${f1(y3 + d)} ${f1(x3)} ${f1(y3)}`;
    }
    const down = a.row < b.row;
    const y0 = down ? a.y + a.h : a.y;
    const y3 = (down ? b.y : b.y + b.h) + (down ? -3 : 3);
    const lo = Math.min(a.row, b.row);
    const hi = Math.max(a.row, b.row);
    const between = rows.slice(lo + 1, hi);
    if (!between.length) {
      const m = (y0 + y3) / 2;
      return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(m)} ${f1(x3)} ${f1(m)} ${f1(x3)} ${f1(y3)}`;
    }
    const free = (gx) => between.every((r) => r.boxes.every((bx) => gx < bx.x - 12 || gx > bx.x + bx.w + 12));
    const cands = [];
    for (const r of between) {
      const bs = r.boxes;
      cands.push(bs[0].x - GAP_X / 2, bs[bs.length - 1].x + bs[bs.length - 1].w + GAP_X / 2);
      for (let i = 1; i < bs.length; i += 1) cands.push((bs[i - 1].x + bs[i - 1].w + bs[i].x) / 2);
    }
    const want = (x0 + x3) / 2;
    const gx = cands.filter(free).sort((p, q) => Math.abs(p - want) - Math.abs(q - want))[0] ?? PAD / 2;
    const bandMid = (rowIdx, goingDown) => (goingDown ? (rows[rowIdx].bottom + rows[rowIdx + 1].top) / 2 : (rows[rowIdx].top + rows[rowIdx - 1].bottom) / 2);
    const yA = bandMid(a.row, down);
    const yB = bandMid(b.row, !down);
    const mA = (y0 + yA) / 2;
    const mB = (yB + y3) / 2;
    return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(mA)} ${f1(gx)} ${f1(mA)} ${f1(gx)} ${f1(yA)} L ${f1(gx)} ${f1(yB)} C ${f1(gx)} ${f1(mB)} ${f1(x3)} ${f1(mB)} ${f1(x3)} ${f1(y3)}`;
  }

  function renderPack(ctx, tl, stageHost, zoomUi) {
    const H = ctx.helpers;
    const st = ctx.state;
    const session = ctx.session;
    const model = H.buildThreadsModel(session, tl.postsUpTo, tl.isAtHead);
    const blocked = blockerNames(ctx, tl.postsUpTo);
    const poseOf = (name, base) => (blocked.has(name) ? "blocked" : base);

    const threads = model.threads.map((t) => {
      const allItems = t.items.map((it) => ({ ...it, pose: poseOf(it.name, it.state) }));
      const anyBlocked = allItems.some((i) => i.pose === "blocked");
      const status = t.allDone ? "done" : anyBlocked ? "blocked" : t.anyWorking ? "active" : "idle";
      // items = visible cards; allItems keeps counters and edge routing complete.
      const items = st.hideInactive ? allItems.filter((i) => !H.isRetired(i.pose)) : allItems;
      return { ...t, allItems, items, status, expanded: Boolean(st.expandedTerritories?.has(t.id)) };
    });
    const lay = layoutPack(threads);
    const canvas = buildCanvas(lay.vbW, lay.vbH, "Pack topology: alpha and workstream territories", zoomUi);
    const { defs, viewport } = canvas;
    addMarker(defs, "pg-arr-sent", C.sent);
    addMarker(defs, "pg-arr-wait", C.wait);
    addMarker(defs, "pg-arr-blocked", C.blocked);
    addMarker(defs, "pg-arr-done", C.done, 7);

    const alphaMember = model.alpha || { name: "alpha", role: "alpha", state: "working" };
    const memberBox = new Map([[alphaMember.name, "__alpha__"]]);
    for (const t of threads) for (const it of t.allItems) memberBox.set(it.name, t.id);

    // Edges
    const edgeSpecs = [];
    for (const t of threads) {
      if (t.status === "blocked") edgeSpecs.push({ type: "blocked", from: t.id, to: "__alpha__" });
      else if (t.status === "active") edgeSpecs.push({ type: "wait", from: "__alpha__", to: t.id });
      else if (t.status === "done") edgeSpecs.push({ type: "done", from: t.id, to: "__alpha__" });
    }
    const last = tl.postsUpTo[tl.postsUpTo.length - 1];
    if (last) {
      const fromId = memberBox.get(last.agent) || "__alpha__";
      const targets = last.broadcast ? [...lay.boxes.keys()] : (last.mentions || []).map((n) => memberBox.get(n)).filter(Boolean);
      for (const toId of new Set(targets)) if (toId !== fromId && lay.boxes.has(fromId)) edgeSpecs.push({ type: "sent", from: fromId, to: toId });
    }
    const OFF = { sent: -14, wait: 0, blocked: 14, done: 14 };
    const edgesG = s("g", { class: "pg-edges" });
    const edges = [];
    for (const e of edgeSpecs) {
      const a = lay.boxes.get(e.from);
      const b = lay.boxes.get(e.to);
      if (!a || !b) continue;
      const d = routePack(lay, a, b, OFF[e.type], OFF[e.type]);
      const g = s("g", { class: `pg-edge is-${e.type}`, "data-from": e.from, "data-to": e.to });
      const els = [];
      if (e.type === "sent") {
        const p = s("path", { class: "edge-sent", d, fill: "none", stroke: C.sent, "stroke-width": 2, "stroke-dasharray": "7 5", "marker-end": "url(#pg-arr-sent)" });
        p.appendChild(s("animate", { attributeName: "stroke-dashoffset", from: 24, to: 0, dur: "0.9s", repeatCount: "indefinite" }));
        els.push(p);
      } else if (e.type === "wait") {
        const p = s("path", { class: "edge-wait", d, fill: "none", stroke: C.wait, "stroke-width": 1.6, "stroke-dasharray": "5 4", "marker-end": "url(#pg-arr-wait)" });
        p.appendChild(s("animate", { attributeName: "stroke-dashoffset", from: 18, to: 0, dur: "1.6s", repeatCount: "indefinite" }));
        els.push(p);
      } else if (e.type === "blocked") {
        const p = s("path", { class: "edge-blocked", d, fill: "none", stroke: C.blocked, "stroke-width": 1.8, "stroke-dasharray": "3 4", "marker-end": "url(#pg-arr-blocked)" });
        p.appendChild(s("animate", { attributeName: "stroke-opacity", values: "1;0.35;1", dur: "1.4s", repeatCount: "indefinite" }));
        els.push(p);
      } else {
        els.push(s("path", { class: "edge-done", d, fill: "none", stroke: C.done, "stroke-width": 1.3, "stroke-opacity": 0.55, "marker-end": "url(#pg-arr-done)" }));
      }
      for (const p of els) g.appendChild(p);
      g.appendChild(s("title", null, e.type === "sent" ? "Message just sent" : e.type === "wait" ? "Alpha waiting on this workstream" : e.type === "blocked" ? "Blocked: escalated to alpha" : "Done / handed off"));
      edgesG.appendChild(g);
      edges.push({ a: e.from, b: e.to, g, els });
    }

    const nodes = new Map();
    const nodesG = s("g", { class: "pg-nodes" });
    let applyFocus = () => {};
    const baseFocus = () => {
      const m = st.selectedMember || st.hoveredMember;
      return m ? memberBox.get(m) || null : null;
    };

    // Alpha command card
    {
      const b = lay.boxes.get("__alpha__");
      const alphaSt = model.alpha ? H.getStateAtSeq(model.alpha, tl.postsUpTo, tl.isAtHead) : "working";
      const allDone = model.totalTasks > 0 && model.doneTasks === model.totalTasks;
      const anyBlocked = threads.some((t) => t.status === "blocked");
      const g = s("g", { class: "territory is-alpha", "data-node": "__alpha__", role: "button", tabindex: 0, cursor: "pointer", "aria-label": "Alpha command card" });
      g.appendChild(s("rect", {
        class: `territory-card is-alpha${anyBlocked ? " is-blocked" : allDone ? " is-done" : alphaSt === "working" ? " is-working" : ""}`,
        x: b.x, y: b.y, width: b.w, height: b.h, rx: 10, fill: C.alphaCard, stroke: anyBlocked ? C.blocked : allDone ? C.done : C.gold, "stroke-opacity": 0.5, "stroke-width": 1.2,
      }));
      const sprite = wolf(alphaMember.name, "alpha", alphaSt, 60, 45);
      sprite.setAttribute("x", String(b.x + 18));
      sprite.setAttribute("y", String(b.y + 18));
      g.appendChild(sprite);
      const tx = b.x + 90;
      const am = shortModel(alphaMember.model);
      g.append(
        s("text", { class: "alpha-name", x: tx, y: b.y + 40, fill: C.text, "font-size": 15, "font-weight": 700 }, `@${clip(H.displayName(alphaMember.name, "alpha"), 16)}`),
        s("text", { class: "alpha-sub", x: tx, y: b.y + 57, fill: C.muted, "font-family": MONO, "font-size": 10 }, [am, alphaSt].filter(Boolean).join(" · ")),
      );
      // Progress ring
      const rcx = b.x + b.w - 48;
      const rcy = b.y + 44;
      const r = 22;
      const len = 2 * Math.PI * r;
      const pct = model.totalTasks > 0 ? model.doneTasks / model.totalTasks : 0;
      g.append(
        s("circle", { class: "alpha-ring-track", cx: rcx, cy: rcy, r, fill: "none", stroke: "rgba(255,255,255,0.08)", "stroke-width": 5 }),
        s("circle", { class: "alpha-ring", cx: rcx, cy: rcy, r, fill: "none", stroke: allDone ? C.done : C.gold, "stroke-width": 5, "stroke-linecap": "round", "stroke-dasharray": `${f1(len * pct)} ${f1(len)}`, transform: `rotate(-90 ${rcx} ${rcy})` }),
        s("text", { class: "alpha-ring-pct", x: rcx, y: rcy + 2, "text-anchor": "middle", fill: C.text, "font-size": 12, "font-weight": 700 }, `${Math.round(pct * 100)}%`),
        s("text", { class: "alpha-ring-sub", x: rcx, y: rcy + 12.5, "text-anchor": "middle", fill: C.muted, "font-family": MONO, "font-size": 8.5 }, `${model.doneTasks}/${model.totalTasks}`),
      );
      // Live counters
      const count = { working: 0, waiting: 0, done: 0, blocked: 0 };
      for (const t of threads) for (const it of t.allItems) {
        if (it.pose === "blocked") count.blocked += 1;
        else if (it.pose === "working") count.working += 1;
        else if (it.pose === "done" || it.pose === "dismissed") count.done += 1;
        else count.waiting += 1;
      }
      const chipW = (b.w - 32 - 18) / 4;
      ["working", "waiting", "done", "blocked"].forEach((k, i) => {
        const x = b.x + 16 + i * (chipW + 6);
        const y = b.y + 92;
        const chip = s("g", { class: `alpha-counter is-${k}` });
        chip.append(
          s("rect", { x: f1(x), y, width: f1(chipW), height: 34, rx: 6, fill: C.sub, stroke: "rgba(255,255,255,0.06)" }),
          s("circle", { cx: f1(x + 11), cy: y + 13, r: 3, fill: STATE_COLOR[k] }),
          s("text", { x: f1(x + 20), y: y + 17, fill: count[k] > 0 && k === "blocked" ? C.blocked : C.text, "font-size": 12.5, "font-weight": 700 }, String(count[k])),
          s("text", { x: f1(x + 10), y: y + 29, fill: C.muted, "font-family": MONO, "font-size": 8.5 }, k),
        );
        g.appendChild(chip);
      });
      g.appendChild(s("title", null, `Alpha: ${model.doneTasks} of ${model.totalTasks} tasks done`));
      if (model.alpha) {
        const pick = () => ctx.actions.selectMember(st.selectedMember === model.alpha.name ? null : model.alpha.name);
        g.addEventListener("click", pick);
        g.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      }
      g.addEventListener("mouseenter", () => applyFocus("__alpha__"));
      nodes.set("__alpha__", g);
      nodesG.appendChild(g);
    }

    // Workstream territory cards
    for (const t of threads) {
      const b = lay.boxes.get(t.id);
      const color = t.status === "done" ? C.done : t.status === "blocked" ? C.blocked : t.status === "active" ? C.wait : C.muted;
      const g = s("g", { class: `territory is-${t.status}`, "data-node": t.id });
      g.appendChild(s("rect", {
        class: `territory-card${t.status === "done" ? " is-done" : t.status === "blocked" ? " is-blocked" : t.status === "active" ? " is-working" : ""}`,
        x: b.x, y: b.y, width: b.w, height: b.h, rx: 10, fill: C.card, stroke: t.status === "idle" ? C.line : color, "stroke-opacity": t.status === "idle" ? 1 : 0.55, "stroke-width": 1.2,
      }));
      const counter = `${t.doneCount}/${t.total}`;
      const title = s("text", { class: "territory-title", x: b.x + 26, y: b.y + 25, "text-anchor": "start", fill: C.text, "font-size": 12, "font-weight": 600 }, clip(t.title, 26));
      title.appendChild(s("title", null, t.goal ? `${t.title}: ${t.goal}` : t.title));
      const barW = b.w - 28;
      const pct = t.total > 0 ? t.doneCount / t.total : 0;
      g.append(
        s("circle", { class: `status-dot is-${t.status}`, cx: b.x + 16, cy: b.y + 21, r: 3.5, fill: color }),
        title,
        s("text", { class: "territory-sub", x: b.x + b.w - 14, y: b.y + 25, "text-anchor": "end", fill: C.muted, "font-family": MONO, "font-size": 10.5 }, counter),
        s("rect", { class: "territory-progress-track", x: b.x + 14, y: b.y + 37, width: barW, height: 3, rx: 1.5, fill: "rgba(255,255,255,0.07)" }),
        s("rect", { class: "territory-progress", x: b.x + 14, y: b.y + 37, width: f1(Math.max(pct > 0 ? 4 : 0, barW * pct)), height: 3, rx: 1.5, fill: t.allDone ? C.done : color }),
        s("line", { x1: b.x + 14, y1: b.y + HEAD_H - 6, x2: b.x + b.w - 14, y2: b.y + HEAD_H - 6, stroke: "rgba(255,255,255,0.05)" }),
      );

      const shown = t.expanded ? t.items : t.items.slice(0, MAX_SHOWN);
      if (!shown.length) g.appendChild(s("text", { class: "territory-sub", x: b.cx, y: b.y + HEAD_H + 14, "text-anchor": "middle", fill: C.faint, "font-size": 11 }, t.allItems.length ? "All retired" : "No members yet"));
      shown.forEach((it, idx) => {
        const rowI = Math.floor(idx / 2);
        const inRow = Math.min(2, shown.length - rowI * 2);
        const col = idx % 2;
        const sx = b.cx - (inRow * SUB_W + (inRow - 1) * SUB_GAP) / 2 + col * (SUB_W + SUB_GAP);
        const sy = b.y + HEAD_H + rowI * (SUB_H + SUB_GAP);
        const full = H.displayName(it.name, it.member.role);
        const mg = s("g", { class: `territory-wolf is-${it.pose}`, "data-member": it.name, role: "button", tabindex: 0, cursor: "pointer", "aria-label": `${full}, ${it.pose}` });
        mg.appendChild(s("title", null, `${full} · ${it.pose}${it.member.model ? ` · ${it.member.model}` : ""}`));
        const sel = st.selectedMember === it.name;
        const card = s("rect", {
          class: `territory-wolf-card${sel ? " is-selected" : ""}${it.pose === "blocked" ? " is-blocked" : it.pose === "working" ? " is-active" : ""}`,
          x: f1(sx), y: f1(sy), width: SUB_W, height: SUB_H, rx: 8,
          fill: sel ? "rgba(96,165,250,0.08)" : C.sub, stroke: sel ? C.sent : it.pose === "blocked" ? C.blocked : "rgba(255,255,255,0.06)",
        });
        mg.appendChild(card);
        const sprite = wolf(it.name, it.member.role, it.pose, 44, 33);
        sprite.setAttribute("x", String(f1(sx + (SUB_W - 44) / 2)));
        sprite.setAttribute("y", String(f1(sy + 7)));
        const sm = shortModel(it.member.model);
        mg.append(
          sprite,
          s("circle", { class: `status-dot is-${it.pose}`, cx: f1(sx + 10), cy: f1(sy + 10), r: 3, fill: STATE_COLOR[it.pose] || C.muted }),
          s("text", { class: `territory-wolf-label${it.pose === "working" ? " is-active" : ""}`, x: f1(sx + SUB_W / 2), y: f1(sy + (sm ? 53 : 58)), "text-anchor": "middle", fill: C.soft, "font-size": 10.5, "font-weight": 600 }, clip(full, 17)),
        );
        if (sm) mg.appendChild(s("text", { class: "territory-wolf-model", x: f1(sx + SUB_W / 2), y: f1(sy + 66), "text-anchor": "middle", fill: C.faint, "font-family": MONO, "font-size": 8.5 }, clip(sm, 18)));
        const pick = () => ctx.actions.selectMember(st.selectedMember === it.name ? null : it.name);
        mg.addEventListener("click", pick);
        mg.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
        mg.addEventListener("mouseenter", () => { st.hoveredMember = it.name; applyFocus(t.id); card.classList.add("is-focused"); });
        mg.addEventListener("mouseleave", () => { card.classList.remove("is-focused"); });
        g.appendChild(mg);
      });
      if (t.items.length > MAX_SHOWN) {
        const label = t.expanded ? "Show fewer" : `+${t.items.length - MAX_SHOWN} more`;
        const more = s("g", { class: "territory-more", role: "button", tabindex: 0, cursor: "pointer", "aria-expanded": String(t.expanded), "aria-label": `${label} in ${t.title}` });
        more.append(
          s("rect", { class: "territory-more-hit", x: b.cx - 60, y: b.y + b.h - 24, width: 120, height: 20, rx: 6, fill: "transparent" }),
          s("text", { class: "territory-sub", x: b.cx, y: b.y + b.h - 10, "text-anchor": "middle", fill: C.muted, "font-family": MONO, "font-size": 10 }, label),
        );
        const flip = (e) => {
          e.stopPropagation();
          const set = st.expandedTerritories || (st.expandedTerritories = new Set());
          if (set.has(t.id)) set.delete(t.id); else set.add(t.id);
          ctx.actions.renderView();
        };
        more.addEventListener("click", flip);
        more.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(e); } });
        g.appendChild(more);
      }
      g.addEventListener("mouseenter", () => applyFocus(t.id));
      nodes.set(t.id, g);
      nodesG.appendChild(g);
    }

    viewport.append(edgesG, nodesG);
    applyFocus = makeFocus(nodes, edges);
    canvas.svg.addEventListener("mouseleave", () => { st.hoveredMember = null; applyFocus(baseFocus()); });
    applyFocus(baseFocus());
    stageHost.appendChild(canvas.frame);

    stageHost.appendChild(buildLegend([
      [legendSwatch(C.sent, "6 4"), "Message just sent"],
      [legendSwatch(C.wait, "5 4"), "Waiting on"],
      [legendSwatch(C.blocked, "3 3"), "Blocked"],
      [legendSwatch(C.done), "Done / handed off"],
    ], "Drag to pan · Ctrl/⌘ + wheel to zoom · Space / ← → to replay"));
  }

  // Mentions network
  const PILL_W = 172;
  const PILL_H = 38;
  const ALPHA_PILL_W = 196;
  const ALPHA_PILL_H = 44;
  const NODE_STEP = 212;
  const TIER_GAP = 132;
  const ARC_DEPTH = 56;
  const M_PAD_X = 12;
  const M_PAD_Y = 14;
  const M_CANVAS_PAD = 24;

  function rectAnchor(box, tx, ty, pad) {
    const dx = tx - box.x;
    const dy = ty - box.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ax = Math.abs(dx) / (box.w / 2);
    const ay = Math.abs(dy) / (box.h / 2);
    const scale = 1 / Math.max(ax, ay, 1e-6);
    // Keep shallow-angle exits clear of the box border so arrowheads never clip the edge.
    const faceCos = ax >= ay ? Math.abs(dx) / dist : Math.abs(dy) / dist;
    const effPad = Math.min(pad * 1.8, pad / Math.max(faceCos, 0.35));
    return { x: box.x + dx * scale + (dx / dist) * effPad, y: box.y + dy * scale + (dy / dist) * effPad };
  }

  function boxRect(box, px, py, topExtra = 0) {
    return {
      x0: box.x - box.w / 2 - px,
      y0: box.y - box.h / 2 - py - topExtra,
      x1: box.x + box.w / 2 + px,
      y1: box.y + box.h / 2 + py,
    };
  }

  function rectsOverlap(a, b) {
    return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  }

  function pointInRect(x, y, r) {
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  }

  function segHitsRect(x0, y0, x1, y1, r) {
    let t0 = 0;
    let t1 = 1;
    const dx = x1 - x0;
    const dy = y1 - y0;
    if (Math.abs(dx) < 1e-9) {
      if (x0 < r.x0 || x0 > r.x1) return false;
    } else {
      const inv = 1 / dx;
      let a = (r.x0 - x0) * inv;
      let b = (r.x1 - x0) * inv;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return false;
    }
    if (Math.abs(dy) < 1e-9) {
      if (y0 < r.y0 || y0 > r.y1) return false;
    } else {
      const inv = 1 / dy;
      let a = (r.y0 - y0) * inv;
      let b = (r.y1 - y0) * inv;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return false;
    }
    return t0 <= t1;
  }

  function makeQuadCurve(p1, c, p2) {
    return {
      q: { p1, c, p2 },
      segs: [{
        p0: p1,
        c1: { x: p1.x + ((c.x - p1.x) * 2) / 3, y: p1.y + ((c.y - p1.y) * 2) / 3 },
        c2: { x: p2.x + ((c.x - p2.x) * 2) / 3, y: p2.y + ((c.y - p2.y) * 2) / 3 },
        p3: p2,
      }],
    };
  }

  function makeCubicCurve(p1, c1, c2, p2) {
    return { q: null, segs: [{ p0: p1, c1, c2, p3: p2 }] };
  }

  function sampleCurve(curve, stepsPerSeg = 20) {
    const pts = [];
    const cumLen = [0];
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const push = (x, y) => {
      if (pts.length) {
        const prev = pts[pts.length - 1];
        cumLen.push(cumLen[cumLen.length - 1] + Math.hypot(x - prev.x, y - prev.y));
      }
      pts.push({ x, y });
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    };
    curve.segs.forEach((seg, si) => {
      const start = si === 0 ? 0 : 1;
      for (let i = start; i <= stepsPerSeg; i += 1) {
        const t = i / stepsPerSeg;
        const mt = 1 - t;
        const mt2 = mt * mt;
        const t2 = t * t;
        const a = mt2 * mt;
        const b = 3 * mt2 * t;
        const c = 3 * mt * t2;
        const d = t2 * t;
        push(
          a * seg.p0.x + b * seg.c1.x + c * seg.c2.x + d * seg.p3.x,
          a * seg.p0.y + b * seg.c1.y + c * seg.c2.y + d * seg.p3.y,
        );
      }
    });
    return { pts, cumLen, totalLen: cumLen[cumLen.length - 1] || 0, bbox: { x0, y0, x1, y1 } };
  }

  function pointAtFrac(sampled, frac) {
    const { pts, cumLen, totalLen } = sampled;
    if (!pts.length) return { x: 0, y: 0 };
    if (totalLen <= 1e-6) return pts[Math.floor(pts.length / 2)];
    const target = clamp(frac, 0, 1) * totalLen;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid; else hi = mid;
    }
    const span = cumLen[hi] - cumLen[lo];
    const u = span > 1e-6 ? (target - cumLen[lo]) / span : 0;
    return {
      x: pts[lo].x + (pts[hi].x - pts[lo].x) * u,
      y: pts[lo].y + (pts[hi].y - pts[lo].y) * u,
    };
  }

  function curveHitsAny(sampled, rects) {
    const { pts, bbox } = sampled;
    for (let rIdx = 0; rIdx < rects.length; rIdx += 1) {
      const r = rects[rIdx];
      if (!rectsOverlap(bbox, r)) continue;
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (segHitsRect(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, r)) return true;
      }
    }
    return false;
  }

  function curveHitCount(sampled, rects) {
    const { pts, bbox } = sampled;
    let hits = 0;
    for (let rIdx = 0; rIdx < rects.length; rIdx += 1) {
      const r = rects[rIdx];
      if (!rectsOverlap(bbox, r)) continue;
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (segHitsRect(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, r)) hits += 1;
      }
    }
    return hits;
  }

  function curveToPath(curve, sx, sy) {
    if (curve.q) {
      const { p1, c, p2 } = curve.q;
      return `M ${f1(p1.x + sx)} ${f1(p1.y + sy)} Q ${f1(c.x + sx)} ${f1(c.y + sy)} ${f1(p2.x + sx)} ${f1(p2.y + sy)}`;
    }
    const first = curve.segs[0].p0;
    let d = `M ${f1(first.x + sx)} ${f1(first.y + sy)}`;
    for (const seg of curve.segs) {
      d += ` C ${f1(seg.c1.x + sx)} ${f1(seg.c1.y + sy)} ${f1(seg.c2.x + sx)} ${f1(seg.c2.y + sy)} ${f1(seg.p3.x + sx)} ${f1(seg.p3.y + sy)}`;
    }
    return d;
  }

  function smoothWaypoints(a, b, pathPts, obsRects, selfRects) {
    if (pathPts.length < 3) return null;
    const p1 = rectAnchor(a, pathPts[1].x, pathPts[1].y, 2);
    const p2 = rectAnchor(b, pathPts[pathPts.length - 2].x, pathPts[pathPts.length - 2].y, 4);
    const pts = [p1, ...pathPts.slice(1, -1), p2];
    const m = pts.length;
    for (const alpha of [0.4, 0.28, 0.18, 0.1, 0.04]) {
      const inH = new Array(m);
      const outH = new Array(m);
      for (let i = 1; i < m - 1; i += 1) {
        const ax = pts[i].x - pts[i - 1].x;
        const ay = pts[i].y - pts[i - 1].y;
        const bx = pts[i + 1].x - pts[i].x;
        const by = pts[i + 1].y - pts[i].y;
        const lenIn = Math.hypot(ax, ay) || 1;
        const lenOut = Math.hypot(bx, by) || 1;
        let tx = ax / lenIn + bx / lenOut;
        let ty = ay / lenIn + by / lenOut;
        const tLen = Math.hypot(tx, ty);
        if (tLen < 1e-4) { tx = -ay / lenIn; ty = ax / lenIn; } else { tx /= tLen; ty /= tLen; }
        const hLen = Math.min(lenIn * alpha, lenOut * alpha, 54);
        inH[i] = { x: pts[i].x - tx * hLen, y: pts[i].y - ty * hLen };
        outH[i] = { x: pts[i].x + tx * hLen, y: pts[i].y + ty * hLen };
      }
      outH[0] = { x: pts[0].x + (inH[1].x - pts[0].x) * 0.55, y: pts[0].y + (inH[1].y - pts[0].y) * 0.55 };
      inH[m - 1] = {
        x: pts[m - 1].x + (outH[m - 2].x - pts[m - 1].x) * 0.55,
        y: pts[m - 1].y + (outH[m - 2].y - pts[m - 1].y) * 0.55,
      };
      const segs = [];
      for (let i = 0; i < m - 1; i += 1) {
        segs.push({ p0: pts[i], c1: outH[i], c2: inH[i + 1], p3: pts[i + 1] });
      }
      const curve = { q: null, segs };
      const sampled = sampleCurve(curve, 14);
      if (!curveHitsAny(sampled, obsRects) && !curveHitsAny(sampled, selfRects)) return { curve, sampled };
    }
    return null;
  }

  function routeViaWaypoints(a, b, obsBoxes, obsRects, selfRects, padX, padY) {
    const nodes = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    const mX = padX + 5;
    const mY = padY + 5;
    const nearRect = {
      x0: Math.min(a.x, b.x) - 300,
      y0: Math.min(a.y, b.y) - 240,
      x1: Math.max(a.x, b.x) + 300,
      y1: Math.max(a.y, b.y) + 240,
    };
    const filtered = obsBoxes.length <= 24 ? obsBoxes : obsBoxes.filter((_, idx) => rectsOverlap(obsRects[idx], nearRect));
    const addPt = (x, y) => {
      for (let i = 0; i < obsRects.length; i += 1) if (pointInRect(x, y, obsRects[i])) return;
      for (let i = 0; i < selfRects.length; i += 1) if (pointInRect(x, y, selfRects[i])) return;
      for (let i = 2; i < nodes.length; i += 1) if (Math.abs(nodes[i].x - x) < 10 && Math.abs(nodes[i].y - y) < 10) return;
      nodes.push({ x, y });
    };
    for (const o of filtered) {
      const topExtra = o.topExtra || 0;
      const lx = o.x - o.w / 2 - mX;
      const rx = o.x + o.w / 2 + mX;
      const ty = o.y - o.h / 2 - mY - topExtra;
      const by = o.y + o.h / 2 + mY;
      addPt(lx, ty);
      addPt(rx, ty);
      addPt(lx, by);
      addPt(rx, by);
    }
    // Add gutter center waypoints between horizontally adjacent boxes so multi-tier edges thread gaps cleanly.
    const sorted = [...filtered].sort((p, q) => p.y - q.y || p.x - q.x);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const p = sorted[i];
        const q = sorted[j];
        if (Math.abs(p.y - q.y) > 42) continue;
        const left = p.x < q.x ? p : q;
        const right = p.x < q.x ? q : p;
        const gap = (right.x - right.w / 2) - (left.x + left.w / 2);
        if (gap < padX * 2 + 1 || gap > 96) continue;
        const gx = (left.x + left.w / 2 + right.x - right.w / 2) / 2;
        const ty = Math.min(left.y - left.h / 2 - (left.topExtra || 0), right.y - right.h / 2 - (right.topExtra || 0)) - mY;
        const by = Math.max(left.y + left.h / 2, right.y + right.h / 2) + mY;
        addPt(gx, (left.y + right.y) / 2);
        addPt(gx, ty);
        addPt(gx, by);
      }
    }

    const n = nodes.length;
    const gScore = new Float64Array(n).fill(Infinity);
    const fScore = new Float64Array(n).fill(Infinity);
    const heur = new Float64Array(n);
    for (let i = 0; i < n; i += 1) heur[i] = Math.hypot(nodes[i].x - b.x, nodes[i].y - b.y);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    gScore[0] = 0;
    fScore[0] = heur[0];

    const segClear = (u, v) => {
      let x0 = nodes[u].x;
      let y0 = nodes[u].y;
      let x1 = nodes[v].x;
      let y1 = nodes[v].y;
      if (u === 0) { const p = rectAnchor(a, x1, y1, 2); x0 = p.x; y0 = p.y; }
      if (v === 1) { const p = rectAnchor(b, x0, y0, 4); x1 = p.x; y1 = p.y; }
      const minX = x0 < x1 ? x0 : x1;
      const maxX = x0 > x1 ? x0 : x1;
      const minY = y0 < y1 ? y0 : y1;
      const maxY = y0 > y1 ? y0 : y1;
      for (let i = 0; i < obsRects.length; i += 1) {
        const r = obsRects[i];
        if (maxX < r.x0 || minX > r.x1 || maxY < r.y0 || minY > r.y1) continue;
        if (segHitsRect(x0, y0, x1, y1, r)) return false;
      }
      for (let i = 0; i < selfRects.length; i += 1) {
        const r = selfRects[i];
        if (maxX < r.x0 || minX > r.x1 || maxY < r.y0 || minY > r.y1) continue;
        if (segHitsRect(x0, y0, x1, y1, r)) return false;
      }
      return true;
    };

    for (let iter = 0; iter < n; iter += 1) {
      let u = -1;
      let bestF = Infinity;
      for (let i = 0; i < n; i += 1) {
        if (!done[i] && fScore[i] < bestF) { bestF = fScore[i]; u = i; }
      }
      if (u === -1 || u === 1) break;
      done[u] = 1;
      const ux = nodes[u].x;
      const uy = nodes[u].y;
      const gU = gScore[u];
      for (let v = 1; v < n; v += 1) {
        if (done[v]) continue;
        const w = Math.hypot(nodes[v].x - ux, nodes[v].y - uy) + (v === 1 ? 0 : 14);
        const cand = gU + w;
        if (cand >= gScore[v]) continue;
        if (!segClear(u, v)) continue;
        gScore[v] = cand;
        fScore[v] = cand + heur[v];
        prev[v] = u;
      }
    }
    if (prev[1] === -1) return null;
    const rev = [];
    for (let cur = 1; cur !== -1; cur = prev[cur]) rev.push(nodes[cur]);
    rev.reverse();
    return smoothWaypoints(a, b, rev, obsRects, selfRects);
  }

  function routeMentionEdge(a, b, allBoxes, opts) {
    const { baseBend, reverse, lane, usedMids } = opts;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const obsBoxes = allBoxes.filter((o) => o !== a && o !== b);
    const selfRects = [boxRect(a, 0, 0), boxRect(b, 0, 0)];

    const evalQuad = (bend, side) => {
      const cx = midX + nx * side * bend;
      const cy = midY + ny * side * bend;
      const p1 = rectAnchor(a, cx, cy, 2);
      const p2 = rectAnchor(b, cx, cy, 4);
      return makeQuadCurve(p1, { x: cx, y: cy }, p2);
    };

    const evalCubic = (height, side, spread) => {
      const c1 = { x: a.x + ux * (dist * spread) + nx * side * height, y: a.y + uy * (dist * spread) + ny * side * height };
      const c2 = { x: b.x - ux * (dist * spread) + nx * side * height, y: b.y - uy * (dist * spread) + ny * side * height };
      const p1 = rectAnchor(a, c1.x, c1.y, 2);
      const p2 = rectAnchor(b, c2.x, c2.y, 4);
      return makeCubicCurve(p1, c1, c2, p2);
    };

    const crowdingPenalty = (mid) => {
      let pen = 0;
      for (let i = 0; i < usedMids.length; i += 1) {
        const d = Math.hypot(mid.x - usedMids[i].x, mid.y - usedMids[i].y);
        if (d < 22) pen += 42 * (1 - d / 22);
      }
      return pen;
    };

    const sortedUnique = (vals) => {
      vals.sort((p, q) => p - q);
      const out = [];
      for (const v of vals) if (!out.length || v - out[out.length - 1] >= 6) out.push(v);
      return out;
    };

    const search = (padX, padY) => {
      const obsRects = obsBoxes.map((o) => boxRect(o, padX, padY, o.topExtra || 0));

      // Fast path: default gentle curve (lifted slightly if adjacent boxes leave a tight gap).
      const defCurve = evalQuad(baseBend, 1);
      const defChord = Math.hypot(defCurve.q.p2.x - defCurve.q.p1.x, defCurve.q.p2.y - defCurve.q.p1.y);
      if (defChord < 52) {
        const lifted = evalQuad(Math.max(baseBend, 50 + lane * 14), 1);
        const liftedSample = sampleCurve(lifted, 16);
        if (!curveHitsAny(liftedSample, obsRects) && !curveHitsAny(liftedSample, selfRects)) {
          return { best: { curve: lifted, sampled: liftedSample, mid: pointAtFrac(liftedSample, 0.5) }, leastBad: null };
        }
      }
      const defSample = sampleCurve(defCurve, 16);
      if (!curveHitsAny(defSample, obsRects) && !curveHitsAny(defSample, selfRects)) {
        const mid = pointAtFrac(defSample, 0.5);
        if (crowdingPenalty(mid) < 18) return { best: { curve: defCurve, sampled: defSample, mid }, leastBad: null };
      }

      // Measure perpendicular obstacle extents in the corridor between a and b.
      let maxPos = 0;
      let maxNeg = 0;
      for (const r of obsRects) {
        const corners = [[r.x0, r.y0], [r.x1, r.y0], [r.x0, r.y1], [r.x1, r.y1]];
        let minP = Infinity;
        let maxP = -Infinity;
        for (const [cx, cy] of corners) {
          const proj = (cx - a.x) * ux + (cy - a.y) * uy;
          if (proj < minP) minP = proj;
          if (proj > maxP) maxP = proj;
        }
        if (maxP < -20 || minP > dist + 20) continue;
        for (const [cx, cy] of corners) {
          const perp = (cx - a.x) * nx + (cy - a.y) * ny;
          if (perp > maxPos) maxPos = perp;
          if (-perp > maxNeg) maxNeg = -perp;
        }
      }

      let best = null;
      let leastBad = null;

      const consider = (curve, side, kindPenalty, sampledIn) => {
        const sampled = sampledIn || sampleCurve(curve, 16);
        const hitsObs = curveHitsAny(sampled, obsRects);
        const hitsSelf = curveHitsAny(sampled, selfRects);
        const mid = pointAtFrac(sampled, 0.5);
        if (!hitsObs && !hitsSelf) {
          const dirPen = side === -1 ? (reverse ? 90 : 6) : 0;
          const topPen = sampled.bbox.y0 < 16 ? (16 - sampled.bbox.y0) * 1.4 : 0;
          const crowd = crowdingPenalty(mid);
          const score = sampled.totalLen + kindPenalty + dirPen + topPen + crowd;
          if (!best || score < best.score) best = { curve, sampled, mid, score };
          return crowd === 0 ? 2 : 1;
        }
        if (!best) {
          const hits = curveHitCount(sampled, obsRects) + curveHitCount(sampled, selfRects);
          if (!leastBad || hits < leastBad.hits || (hits === leastBad.hits && sampled.totalLen < leastBad.sampled.totalLen)) {
            leastBad = { curve, sampled, mid, hits };
          }
        }
        return 0;
      };

      const laneBoost = lane * 14;
      const minArch = baseBend + Math.min(24, dist * 0.035);
      for (const side of [1, -1]) {
        const ext = side === 1 ? maxPos : maxNeg;
        const qVals = [minArch, 48, 68, 92, 120, 154, 194, 240, 296, 360, 440];
        if (ext > 0) qVals.push(ext * 1.6 + 24, ext * 2.1 + 36, ext * 2.6 + 48);
        let qHits = 0;
        for (const bVal of sortedUnique(qVals.map((v) => Math.max(minArch, v + laneBoost)))) {
          const res = consider(evalQuad(bVal, side), side, 0);
          if (res === 2) break;
          if (res === 1 && ++qHits >= 2) break;
        }
        const cVals = [42, 58, 76, 98, 124, 156, 194, 240, 296, 360];
        if (ext > 0) cVals.push(ext + 18, ext * 1.25 + 26, ext * 1.55 + 36);
        let cHits = 0;
        for (const hVal of sortedUnique(cVals.map((v) => Math.max(minArch, v + laneBoost)))) {
          const r1 = consider(evalCubic(hVal, side, 0.22), side, 8);
          let r2 = 0;
          if (dist > 360 && r1 !== 2) r2 = consider(evalCubic(hVal, side, 0.14), side, 12);
          if (r1 === 2 || r2 === 2) break;
          if ((r1 === 1 || r2 === 1) && ++cHits >= 2) break;
        }
      }

      if (!best || best.sampled.totalLen > dist * 1.45) {
        const routed = routeViaWaypoints(a, b, obsBoxes, obsRects, selfRects, padX, padY);
        if (routed) consider(routed.curve, 1, 24, routed.sampled);
      }

      if (!best && !leastBad) {
        leastBad = { curve: defCurve, sampled: defSample, mid: pointAtFrac(defSample, 0.5), hits: 999 };
      }

      return { best, leastBad };
    };

    const primary = search(M_PAD_X, M_PAD_Y);
    if (primary.best) return primary.best;
    const tight = search(5, 6);
    if (tight.best) return tight.best;
    return tight.leastBad || primary.leastBad;
  }

  function pickBadgePos(sampled, badgeW, allNodeRects, usedBadges) {
    const fracs = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74];
    let best = null;
    for (const frac of fracs) {
      const pt = pointAtFrac(sampled, frac);
      const r = { x0: pt.x - badgeW / 2 - 2, y0: pt.y - 9.5, x1: pt.x + badgeW / 2 + 2, y1: pt.y + 9.5 };
      let cost = Math.abs(frac - 0.5) * 6;
      for (let i = 0; i < allNodeRects.length; i += 1) if (rectsOverlap(r, allNodeRects[i])) cost += 1000;
      for (let i = 0; i < usedBadges.length; i += 1) if (rectsOverlap(r, usedBadges[i])) cost += 20;
      if (!best || cost < best.cost) best = { pt, r, cost };
      if (cost === 0) break;
    }
    usedBadges.push(best.r);
    return best.pt;
  }

  function layoutMentions(focal, workers) {
    const n = workers.length;
    const TIER_CAP = n > 15 ? 8 : n > 10 ? 6 : 5;
    const tiers = Math.max(1, Math.ceil(n / TIER_CAP));
    const counts = Array.from({ length: tiers }, (_, k) => Math.floor(n / tiers) + (k < n % tiers ? 1 : 0));
    const widest = Math.max(1, ...counts);
    const shiftAny = counts.some((c, k) => k % 2 === 1 && c === counts[k - 1]);
    const contentW = Math.max(ALPHA_PILL_W, (widest - 1) * NODE_STEP + PILL_W + (shiftAny ? NODE_STEP / 2 : 0));
    const vbW = Math.max(MIN_VB_W, contentW + 96);
    const cx = vbW / 2;
    const pos = new Map();
    const alphaY = 54;
    if (focal) pos.set(focal.name, { x: cx, y: alphaY, w: ALPHA_PILL_W, h: ALPHA_PILL_H, member: focal, alpha: true });
    let idx = 0;
    let maxY = alphaY + ALPHA_PILL_H;
    counts.forEach((m, k) => {
      const base = alphaY + 112 + k * TIER_GAP;
      const shift = k % 2 === 1 && m === counts[k - 1] ? NODE_STEP / 2 : 0;
      const half = ((m - 1) * NODE_STEP) / 2 + NODE_STEP / 2;
      for (let i = 0; i < m; i += 1) {
        const dx = (i - (m - 1) / 2) * NODE_STEP;
        const y = base + ARC_DEPTH * (1 - (dx / half) ** 2);
        pos.set(workers[idx].name, { x: cx + dx + shift, y, w: PILL_W, h: PILL_H, member: workers[idx], alpha: false });
        maxY = Math.max(maxY, y + PILL_H / 2);
        idx += 1;
      }
    });
    return { pos, vbW, vbH: maxY + 48 };
  }

  function renderMentions(ctx, tl, stageHost, zoomUi) {
    const H = ctx.helpers;
    const st = ctx.state;
    const members = H.getMembers(ctx.session);
    const blocked = blockerNames(ctx, tl.postsUpTo);
    const poseOf = (m) => (blocked.has(m.name) ? "blocked" : H.getStateAtSeq(m, tl.postsUpTo, tl.isAtHead));
    const focal = members.find((m) => H.isAlpha(m.name, m.role)) || members[0] || null;
    const workers = members.filter((m) => m !== focal && (!st.hideInactive || !H.isRetired(poseOf(m))));
    const lay = layoutMentions(focal, workers);
    const filter = st.graphFilter || "all";

    // Aggregate edges per (from, to, type); @all is drawn only when expanded.
    const broadcastsBy = new Map();
    const edgeMap = new Map();
    const bump = (from, to, type) => {
      if (from === to || !lay.pos.has(from) || !lay.pos.has(to)) return;
      const k = `${from}\u0000${to}\u0000${type}`;
      const e = edgeMap.get(k) || { from, to, type, count: 0 };
      e.count += 1;
      edgeMap.set(k, e);
    };
    for (const p of tl.postsUpTo) {
      const type = isBlockKind(p) ? "blocked" : isDoneKind(p) ? "done" : "direct";
      if (p.broadcast) {
        broadcastsBy.set(p.agent, (broadcastsBy.get(p.agent) || 0) + 1);
        if (st.expandAll && filter === "all") for (const name of lay.pos.keys()) bump(p.agent, name, "all");
      }
      for (const t of Array.isArray(p.mentions) ? p.mentions : []) bump(p.agent, t, type);
    }
    const keepType = (t) => filter === "all" || (filter === "handoffs" ? t === "done" : t === "blocked");
    const drawn = [...edgeMap.values()].filter((e) => e.type === "all" || keepType(e.type));
    const dense = drawn.length > 14;

    const allBoxes = [];
    for (const [name, n] of lay.pos) {
      n.topExtra = (broadcastsBy.get(name) || 0) > 0 ? 12 : 0;
      allBoxes.push(n);
    }
    const allNodeRects = allBoxes.map((b) => boxRect(b, 2, 2, b.topExtra));

    const pairTypes = new Map();
    for (const e of drawn) {
      const k = `${e.from}\u0000${e.to}`;
      pairTypes.set(k, [...(pairTypes.get(k) || []), e.type]);
    }

    // Route edges before building the canvas so curves curving around boxes never clip at the viewBox edge.
    const usedMids = [];
    const usedBadges = [];
    let minX = M_CANVAS_PAD;
    let minY = M_CANVAS_PAD;
    let maxX = lay.vbW - M_CANVAS_PAD;
    let maxY = lay.vbH - M_CANVAS_PAD;
    const routed = [];
    for (const e of drawn) {
      const a = lay.pos.get(e.from);
      const b = lay.pos.get(e.to);
      const reverse = pairTypes.has(`${e.to}\u0000${e.from}`);
      const lane = (pairTypes.get(`${e.from}\u0000${e.to}`) || []).indexOf(e.type);
      const baseBend = (reverse ? 26 : 16) + lane * 14;
      const route = routeMentionEdge(a, b, allBoxes, { baseBend, reverse, lane, usedMids, isAll: e.type === "all" });
      usedMids.push(route.mid);
      const { bbox } = route.sampled;
      if (bbox.x0 < minX) minX = bbox.x0;
      if (bbox.y0 < minY) minY = bbox.y0;
      if (bbox.x1 > maxX) maxX = bbox.x1;
      if (bbox.y1 > maxY) maxY = bbox.y1;
      const isAll = e.type === "all";
      let badge = null;
      if (!isAll && (dense ? e.count >= 2 : e.count >= 1)) {
        const txt = String(e.count);
        const w = 10 + txt.length * 6.2;
        const pt = pickBadgePos(route.sampled, w, allNodeRects, usedBadges);
        if (pt.x - w / 2 < minX) minX = pt.x - w / 2;
        if (pt.y - 8 < minY) minY = pt.y - 8;
        if (pt.x + w / 2 > maxX) maxX = pt.x + w / 2;
        if (pt.y + 8 > maxY) maxY = pt.y + 8;
        badge = { txt, w, pt };
      }
      routed.push({ e, route, badge });
    }
    const shiftX = minX < M_CANVAS_PAD ? M_CANVAS_PAD - minX : 0;
    const shiftY = minY < M_CANVAS_PAD ? M_CANVAS_PAD - minY : 0;
    const vbW = Math.max(lay.vbW, maxX + shiftX + M_CANVAS_PAD);
    const vbH = Math.max(lay.vbH, maxY + shiftY + M_CANVAS_PAD);
    if (shiftX || shiftY) {
      for (const n of lay.pos.values()) { n.x += shiftX; n.y += shiftY; }
    }

    const canvas = buildCanvas(vbW, vbH, "Mentions network: who messaged whom", zoomUi);
    const { defs, viewport } = canvas;
    const TYPE_COLOR = { direct: C.mention, done: C.done, blocked: C.blocked, all: C.all };
    for (const [k, col] of Object.entries(TYPE_COLOR)) addMarker(defs, `pg-m-arr-${k}`, col, 8);

    const edgesG = s("g", { class: "m-edges" });
    const badgesG = s("g", { class: "m-badges" });
    const edges = [];
    for (const { e, route, badge } of routed) {
      const d = curveToPath(route.curve, shiftX, shiftY);
      const isAll = e.type === "all";
      const g = s("g", { class: `pg-edge m-edge-group is-${e.type}` });
      const path = s("path", {
        class: `m-edge${e.type === "direct" ? "" : ` is-${e.type}`}`,
        d, fill: "none", stroke: TYPE_COLOR[e.type], "stroke-opacity": isAll ? 0.55 : 0.85,
        "stroke-width": isAll ? 1 : f1(1.2 + Math.min(e.count, 8) * 0.4),
        "stroke-dasharray": isAll ? "4 3" : e.type === "blocked" ? "4 3" : null,
        "marker-end": `url(#pg-m-arr-${e.type})`,
      });
      path.appendChild(s("title", null, `${e.from} → ${e.to}: ${e.count} ${isAll ? "@all" : e.type === "direct" ? "mention" : e.type}${e.count === 1 ? "" : "s"}`));
      g.appendChild(path);
      edgesG.appendChild(g);
      const els = [path];
      if (badge) {
        const lx = badge.pt.x + shiftX;
        const ly = badge.pt.y + shiftY;
        const bg = s("g", { class: "m-edge-badge" });
        bg.append(
          s("rect", { class: "m-edge-bg", x: f1(lx - badge.w / 2), y: f1(ly - 7.5), width: f1(badge.w), height: 15, rx: 6, fill: C.sub, stroke: TYPE_COLOR[e.type], "stroke-opacity": 0.45 }),
          s("text", { class: "m-edge-count", x: f1(lx), y: f1(ly + 3.5), "text-anchor": "middle", fill: C.soft, "font-family": MONO, "font-size": 10 }, badge.txt),
        );
        badgesG.appendChild(bg);
        edges.push({ a: e.from, b: e.to, g, els, badge: bg });
      } else edges.push({ a: e.from, b: e.to, g, els });
    }

    // Nodes
    const nodes = new Map();
    const nodesG = s("g", { class: "m-nodes" });
    const egoBar = h("div", "graph-ego-bar", null, { role: "status", "aria-live": "polite" });
    const ego = (name) => {
      egoBar.replaceChildren();
      if (!name) { egoBar.appendChild(h("span", "graph-hint", "Hover or click a wolf to focus its network")); return; }
      let sent = 0;
      let received = 0;
      let handoffs = 0;
      for (const p of tl.postsUpTo) {
        if (p.agent === name) { sent += 1; if (isDoneKind(p)) handoffs += 1; } else if (p.broadcast || (Array.isArray(p.mentions) && p.mentions.includes(name))) received += 1;
      }
      const m = lay.pos.get(name)?.member;
      egoBar.append(h("strong", "", `@${H.displayName(name, m?.role)}`), document.createTextNode(` · ${sent} sent · ${received} received · ${handoffs} ${handoffs === 1 ? "handoff" : "handoffs"}`));
    };
    let applyFocus = () => {};
    const focusOn = (name) => { applyFocus(name); ego(name); };
    const baseFocus = () => {
      const m = st.selectedMember || st.hoveredMember;
      return m && lay.pos.has(m) ? m : null;
    };

    for (const [name, n] of lay.pos) {
      const m = n.member;
      const pose = poseOf(m);
      const inactive = !n.alpha && H.isRetired(pose);
      const full = H.displayName(m.name, m.role);
      const x0 = n.x - n.w / 2;
      const y0 = n.y - n.h / 2;
      const g = s("g", { class: "m-node", "data-node": name, role: "button", tabindex: 0, cursor: "pointer", "aria-label": `${full}, ${pose}` });
      g.appendChild(s("title", null, `${full} · ${pose}${m.model ? ` · ${m.model}` : ""}`));
      const stateCls = pose === "working" ? " is-working" : pose === "done" ? " is-done" : pose === "blocked" ? " is-blocked" : "";
      g.appendChild(s("rect", {
        class: `m-pill${n.alpha ? " is-alpha" : ""}${inactive ? " is-inactive" : ""}${stateCls}${st.selectedMember === name ? " is-focused" : ""}`,
        x: f1(x0), y: f1(y0), width: n.w, height: n.h, rx: 8,
        fill: n.alpha ? C.alphaCard : C.card, stroke: n.alpha ? C.gold : pose === "blocked" ? C.blocked : C.line, "stroke-opacity": n.alpha ? 0.55 : 1, "stroke-width": n.alpha ? 1.2 : 1,
        opacity: inactive ? 0.5 : null,
      }));
      const ww = n.alpha ? 32 : 26;
      const wh = n.alpha ? 24 : 19.5;
      const sprite = wolf(m.name, m.role, pose, ww, wh);
      sprite.setAttribute("x", String(f1(x0 + 10)));
      sprite.setAttribute("y", String(f1(n.y - wh / 2 - 0.5)));
      const tx = x0 + 10 + ww + 8;
      const sub = shortModel(m.model) || (n.alpha ? "" : m.role || "");
      g.append(
        sprite,
        s("text", { class: `m-pill-text${inactive ? " is-inactive" : ""}`, x: f1(tx), y: f1(sub ? n.y - 1.5 : n.y + 3.5), fill: inactive ? C.muted : C.text, "font-size": n.alpha ? 12 : 11, "font-weight": 600 }, `@${clip(full, 15)}`),
        s("circle", { class: `status-dot is-${pose}`, cx: f1(x0 + n.w - 13), cy: f1(n.y), r: 3.2, fill: STATE_COLOR[pose] || C.muted }),
      );
      if (sub) g.appendChild(s("text", { class: "m-pill-sub", x: f1(tx), y: f1(n.y + 10.5), fill: C.faint, "font-family": MONO, "font-size": 9 }, clip(sub, 18)));
      const bCount = broadcastsBy.get(name) || 0;
      if (bCount > 0) {
        const label = `@all ${bCount}`;
        const bw = label.length * 6 + 12;
        const bx = x0 + n.w - bw / 2 - 16;
        const by = y0 - 4;
        g.append(
          s("rect", { class: "m-badge-bg", x: f1(bx - bw / 2), y: f1(by - 8), width: f1(bw), height: 16, rx: 6, fill: "#18181d", stroke: "rgba(255,255,255,0.16)" }),
          s("text", { class: "m-badge-text", x: f1(bx), y: f1(by + 3.4), "text-anchor": "middle", fill: C.soft, "font-family": MONO, "font-size": 9.5 }, label),
        );
      }
      const pick = () => ctx.actions.selectMember(st.selectedMember === name ? null : name);
      g.addEventListener("click", pick);
      g.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      g.addEventListener("mouseenter", () => { st.hoveredMember = name; focusOn(name); });
      g.addEventListener("focus", () => focusOn(name));
      nodes.set(name, g);
      nodesG.appendChild(g);
    }

    viewport.append(edgesG, badgesG, nodesG);
    const baseApply = makeFocus(nodes, edges);
    applyFocus = (id) => {
      baseApply(id);
      for (const e of edges) if (e.badge) { if (id && e.a !== id && e.b !== id) e.badge.setAttribute("opacity", "0.12"); else e.badge.removeAttribute("opacity"); }
    };
    canvas.svg.addEventListener("mouseleave", () => { st.hoveredMember = null; focusOn(baseFocus()); });

    stageHost.appendChild(egoBar);
    stageHost.appendChild(canvas.frame);
    focusOn(baseFocus());
    if (!lay.pos.size) canvas.viewport.appendChild(s("text", { x: lay.vbW / 2, y: lay.vbH / 2, "text-anchor": "middle", fill: C.muted, "font-size": 12 }, "No wolves have joined yet"));

    const totalAll = [...broadcastsBy.values()].reduce((a, b) => a + b, 0);
    const badge = h("span", "legend-badge", `@all ${totalAll}`);
    stageHost.appendChild(buildLegend([
      [legendSwatch(C.mention), "Direct @mention (width = count)"],
      [legendSwatch(C.done), "[done] handoff"],
      [legendSwatch(C.blocked, "4 3"), "[blocked] / [stall] escalation"],
      [legendSwatch(C.all, "4 3"), "via @all (Expand @all)"],
      [badge, "broadcasts sent"],
    ], "Hover a wolf for its ego network · Drag to pan · Ctrl/⌘ + wheel to zoom"));
  }

  function renderGraph(container, ctx) {
    const st = ctx.state;
    if (st.zoom === undefined || !Number.isFinite(st.zoom)) st.zoom = 1;
    if (st.panX === undefined || !Number.isFinite(st.panX)) st.panX = 0;
    if (st.panY === undefined || !Number.isFinite(st.panY)) st.panY = 0;
    if (st.graphFilter === undefined) st.graphFilter = "all";
    if (st.graphView !== "mentions") st.graphView = "pack";
    live.ctx = ctx;
    live.container = container;
    bindGlobal();

    const shell = h("div", "graph-shell");
    const body = h("div", "graph-body");
    const paint = () => {
      const tl = timeline(ctx);
      const zoomUi = buildZoom(ctx);
      const stage = h("div", "graph-stage");
      body.replaceChildren(buildBanner(ctx, tl), buildToolbar(ctx, tl, zoomUi.box), stage);
      if (st.graphView === "mentions") renderMentions(ctx, tl, stage, zoomUi);
      else renderPack(ctx, tl, stage, zoomUi);
    };
    shell.append(buildScrubber(ctx, paint), body);
    paint();
    container.appendChild(shell);
  }

  window.PackGraph = Object.freeze({ renderGraph });
})();
