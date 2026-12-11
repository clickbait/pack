import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

interface MockNode {
  tag: string;
  attrs: Record<string, string>;
  children: MockNode[];
  textContent: string;
  className: string;
  isConnected: boolean;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  appendChild: (c: MockNode) => MockNode;
  append: (...cs: MockNode[]) => void;
  replaceChildren: (...cs: MockNode[]) => void;
  addEventListener: () => void;
  querySelector: () => null;
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
}

function makeNode(tag: string): MockNode {
  const classes = new Set<string>();
  const node: MockNode = {
    tag,
    attrs: {},
    children: [],
    textContent: "",
    get className() {
      return [...classes].join(" ");
    },
    set className(val: string) {
      classes.clear();
      for (const part of String(val || "").split(/\s+/)) if (part) classes.add(part);
      node.attrs.class = [...classes].join(" ");
    },
    isConnected: true,
    classList: {
      add: (...cls) => {
        for (const c of cls) classes.add(c);
        node.attrs.class = [...classes].join(" ");
      },
      remove: (...cls) => {
        for (const c of cls) classes.delete(c);
        node.attrs.class = [...classes].join(" ");
      },
      toggle: (cls, force) => {
        const on = force === undefined ? !classes.has(cls) : Boolean(force);
        if (on) classes.add(cls);
        else classes.delete(cls);
        node.attrs.class = [...classes].join(" ");
      },
      contains: (cls) => classes.has(cls),
    },
    setAttribute(k, v) {
      node.attrs[k] = String(v);
      if (k === "class") {
        classes.clear();
        for (const part of String(v).split(/\s+/)) if (part) classes.add(part);
      }
    },
    getAttribute(k) {
      return k in node.attrs ? node.attrs[k] : null;
    },
    removeAttribute(k) {
      delete node.attrs[k];
    },
    appendChild(c) {
      node.children.push(c);
      return c;
    },
    append(...cs) {
      for (const c of cs) node.children.push(c);
    },
    replaceChildren(...cs) {
      node.children.length = 0;
      for (const c of cs) node.children.push(c);
    },
    addEventListener() {},
    querySelector() {
      return null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 960, height: 400 };
    },
  };
  return node;
}

function walk(root: MockNode, pred: (n: MockNode) => boolean, out: MockNode[] = []): MockNode[] {
  if (pred(root)) out.push(root);
  for (const c of root.children) walk(c, pred, out);
  return out;
}

function loadPackGraph() {
  const code = fs.readFileSync(path.join(REPO_ROOT, "src", "ui", "graph.js"), "utf8");
  const win: Record<string, unknown> = {
    addEventListener() {},
  };
  const doc = {
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeNode(tag),
    createTextNode: (t: string) => {
      const n = makeNode("#text");
      n.textContent = String(t);
      return n;
    },
    addEventListener() {},
  };
  vm.runInNewContext(code, { window: win, document: doc, Math, Number, String, Array, Map, Set, Object, Date, Float64Array, Int32Array, Uint8Array });
  return win.PackGraph as { renderGraph: (container: MockNode, ctx: unknown) => void };
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  node?: string;
}

interface Pt {
  x: number;
  y: number;
}

function segHitsRect(x0: number, y0: number, x1: number, y1: number, r: Rect): boolean {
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
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (y0 < r.y0 || y0 > r.y1) return false;
  } else {
    const inv = 1 / dy;
    let a = (r.y0 - y0) * inv;
    let b = (r.y1 - y0) * inv;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return t0 <= t1;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function sampleSvgPath(d: string, stepsPerSeg = 40): Pt[] {
  const tokens = d.match(/[MQCL]|-?\d+(?:\.\d+)?/g) ?? [];
  const pts: Pt[] = [];
  let i = 0;
  let cur: Pt = { x: 0, y: 0 };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M") {
      cur = { x: Number(tokens[i++]), y: Number(tokens[i++]) };
      pts.push(cur);
    } else if (cmd === "Q") {
      const cx = Number(tokens[i++]);
      const cy = Number(tokens[i++]);
      const x2 = Number(tokens[i++]);
      const y2 = Number(tokens[i++]);
      for (let s = 1; s <= stepsPerSeg; s += 1) {
        const t = s / stepsPerSeg;
        const mt = 1 - t;
        pts.push({
          x: mt * mt * cur.x + 2 * mt * t * cx + t * t * x2,
          y: mt * mt * cur.y + 2 * mt * t * cy + t * t * y2,
        });
      }
      cur = { x: x2, y: y2 };
    } else if (cmd === "C") {
      const c1x = Number(tokens[i++]);
      const c1y = Number(tokens[i++]);
      const c2x = Number(tokens[i++]);
      const c2y = Number(tokens[i++]);
      const x3 = Number(tokens[i++]);
      const y3 = Number(tokens[i++]);
      for (let s = 1; s <= stepsPerSeg; s += 1) {
        const t = s / stepsPerSeg;
        const mt = 1 - t;
        pts.push({
          x: mt ** 3 * cur.x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t ** 3 * x3,
          y: mt ** 3 * cur.y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t ** 3 * y3,
        });
      }
      cur = { x: x3, y: y3 };
    } else if (cmd === "L") {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      pts.push({ x: x1, y: y1 });
      cur = { x: x1, y: y1 };
    }
  }
  return pts;
}

interface TestMember {
  name: string;
  role: string;
  model?: string;
  state?: string;
}

interface TestPost {
  seq: number;
  agent: string;
  mentions?: string[];
  broadcast?: boolean;
  kind?: string;
  text: string;
  time: string;
}

function renderMentionsGraph(members: TestMember[], posts: TestPost[], opts?: { expandAll?: boolean }) {
  const PackGraph = loadPackGraph();
  const container = makeNode("div");
  const membersMap = new Map(members.map((m) => [m.name, m]));
  const ctx = {
    session: { members, posts },
    state: {
      graphView: "mentions",
      graphFilter: "all",
      expandAll: Boolean(opts?.expandAll),
      hideInactive: false,
      zoom: 1,
      panX: 0,
      panY: 0,
      scrubSeq: null,
      playing: false,
      playSpeed: 1,
      selectedMember: null,
      hoveredMember: null,
    },
    helpers: {
      getPosts: (s: { posts: TestPost[] }) => s.posts,
      getMembers: (s: { members: TestMember[] }) => s.members,
      getMembersMap: () => membersMap,
      getActiveBlockerMembers: () => [],
      getStateAtSeq: (m: TestMember) => m.state || "done",
      isAlpha: (name: string, role?: string) => name === "alpha" || role === "alpha",
      isRetired: (st: string) => st === "dismissed",
      displayName: (name: string) => name,
      formatClock: () => "12:00",
      formatDuration: () => "1m",
    },
    actions: {
      renderView() {},
      stopPlayback() {},
      startPlayback() {},
      selectMember() {},
      jumpToPost() {},
    },
  };
  PackGraph.renderGraph(container, ctx);

  const svg = walk(container, (n) => n.tag === "svg" && n.classList.contains("graph-svg"))[0];
  expect(svg, "expected graph SVG").toBeTruthy();
  const [, , vbW, vbH] = svg.attrs.viewBox.split(/\s+/).map(Number);

  const nodeGroups = walk(svg, (n) => n.tag === "g" && n.classList.contains("m-node"));
  const boxes: Rect[] = nodeGroups.map((g) => {
    const r = g.children.find((c) => c.tag === "rect" && c.classList.contains("m-pill"))!;
    const x = Number(r.attrs.x);
    const y = Number(r.attrs.y);
    const w = Number(r.attrs.width);
    const h = Number(r.attrs.height);
    return { x0: x, y0: y, x1: x + w, y1: y + h, node: g.attrs["data-node"] };
  });

  const edgePaths = walk(svg, (n) => n.tag === "path" && n.classList.contains("m-edge")).map((p) => ({
    d: p.attrs.d,
    title: p.children.find((c) => c.tag === "title")?.textContent || "",
  }));

  const badges: Rect[] = walk(svg, (n) => n.tag === "g" && n.classList.contains("m-edge-badge")).map((bg) => {
    const r = bg.children.find((c) => c.tag === "rect" && c.classList.contains("m-edge-bg"))!;
    const x = Number(r.attrs.x);
    const y = Number(r.attrs.y);
    const w = Number(r.attrs.width);
    const h = Number(r.attrs.height);
    return { x0: x, y0: y, x1: x + w, y1: y + h };
  });

  return { vbW, vbH, boxes, edgePaths, badges };
}

function assertAllClear(result: ReturnType<typeof renderMentionsGraph>, label: string) {
  const { vbW, vbH, boxes, edgePaths, badges } = result;
  const failures: string[] = [];
  for (const edge of edgePaths) {
    const pts = sampleSvgPath(edge.d, 40);
    if (pts.length <= 2) failures.push(`${label} ${edge.title}: too few curve points`);
    for (const p of pts) {
      if (p.x < 0 || p.y < 0 || p.x > vbW || p.y > vbH) {
        failures.push(`${label} ${edge.title}: point (${p.x.toFixed(1)},${p.y.toFixed(1)}) outside viewBox ${vbW}x${vbH}`);
        break;
      }
    }
    for (const box of boxes) {
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (segHitsRect(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, box)) {
          failures.push(
            `${label} edge "${edge.title}" (${edge.d}) intersected member box ${box.node} [${box.x0},${box.y0},${box.x1},${box.y1}] at seg ${i} (${pts[i].x.toFixed(1)},${pts[i].y.toFixed(1)})->(${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)})`,
          );
          break;
        }
      }
    }
  }
  for (const badge of badges) {
    if (badge.x0 < 0 || badge.y0 < 0 || badge.x1 > vbW || badge.y1 > vbH) {
      failures.push(`${label}: badge [${badge.x0},${badge.y0},${badge.x1},${badge.y1}] outside viewBox ${vbW}x${vbH}`);
    }
    for (const box of boxes) {
      if (rectsOverlap(badge, box)) {
        failures.push(`${label}: badge [${badge.x0},${badge.y0},${badge.x1},${badge.y1}] overlapped box ${box.node}`);
      }
    }
  }
  expect(failures).toEqual([]);
}

describe("Mentions graph obstacle-avoiding curves", () => {
  it("avoids all member boxes for single-tier adjacent, skip-1, skip-2, and bidirectional edges", () => {
    const members: TestMember[] = [
      { name: "alpha", role: "alpha", model: "gemini-4-neon" },
      { name: "cache-compat", role: "worker", model: "gemini-4-neon" },
      { name: "code-reviewer", role: "worker", model: "opus-5.5" },
      { name: "optimizer-ao", role: "worker", model: "gemini-4-neon" },
      { name: "qa-verifier", role: "worker", model: "gemini-4-neon" },
    ];
    const baseTime = "2026-12-11T00:00:00Z";
    const posts: TestPost[] = [
      { seq: 1, agent: "cache-compat", mentions: ["code-reviewer"], kind: "done", text: "[done] ready", time: baseTime },
      { seq: 2, agent: "optimizer-ao", mentions: ["code-reviewer"], kind: "done", text: "[done] ready", time: baseTime },
      { seq: 3, agent: "code-reviewer", mentions: ["alpha"], text: "reviewed", time: baseTime },
      { seq: 4, agent: "code-reviewer", mentions: ["alpha"], text: "approved", time: baseTime },
      { seq: 5, agent: "qa-verifier", mentions: ["alpha"], kind: "done", text: "[done] verified", time: baseTime },
      // Non-adjacent horizontal edges that previously cut straight through intermediate member boxes
      { seq: 6, agent: "cache-compat", mentions: ["optimizer-ao"], text: "sync", time: baseTime },
      { seq: 7, agent: "optimizer-ao", mentions: ["cache-compat"], text: "ack", time: baseTime },
      { seq: 8, agent: "cache-compat", mentions: ["qa-verifier"], kind: "done", text: "[done] handoff", time: baseTime },
      { seq: 9, agent: "code-reviewer", mentions: ["qa-verifier"], text: "check this", time: baseTime },
      { seq: 10, agent: "qa-verifier", mentions: ["code-reviewer"], kind: "blocker", text: "[blocked] fail", time: baseTime },
    ];
    const result = renderMentionsGraph(members, posts);
    expect(result.edgePaths.length).toBe(9);
    assertAllClear(result, "single-tier-4-workers");

    // Bidirectional skip-1 edges should separate onto distinct curves (not overlap).
    const fwd = result.edgePaths.find((e) => e.title.startsWith("cache-compat → optimizer-ao"))!;
    const rev = result.edgePaths.find((e) => e.title.startsWith("optimizer-ao → cache-compat"))!;
    const fwdPts = sampleSvgPath(fwd.d, 20);
    const revPts = sampleSvgPath(rev.d, 20);
    const fwdMid = fwdPts[Math.floor(fwdPts.length / 2)];
    const revMid = revPts[Math.floor(revPts.length / 2)];
    expect(Math.hypot(fwdMid.x - revMid.x, fwdMid.y - revMid.y)).toBeGreaterThan(24);
  });

  it("avoids all member boxes across 2 staggered tiers (alpha to tier 1 and cross-tier edges)", () => {
    const members: TestMember[] = [
      { name: "alpha", role: "alpha" },
      ...Array.from({ length: 8 }, (_, i) => ({ name: `w${i + 1}`, role: "worker" })),
    ];
    const baseTime = "2026-12-11T00:00:00Z";
    const posts: TestPost[] = [
      { seq: 1, agent: "alpha", mentions: ["w5", "w6", "w7", "w8"], text: "tier 1 tasks", time: baseTime },
      { seq: 2, agent: "w6", mentions: ["alpha"], kind: "done", text: "[done] report", time: baseTime },
      { seq: 3, agent: "w1", mentions: ["w4"], text: "across tier 0", time: baseTime },
      { seq: 4, agent: "w5", mentions: ["w8"], text: "across tier 1", time: baseTime },
      { seq: 5, agent: "w1", mentions: ["w8"], text: "diagonal", time: baseTime },
      { seq: 6, agent: "w4", mentions: ["w5"], kind: "blocker", text: "[blocked]", time: baseTime },
      { seq: 7, agent: "alpha", broadcast: true, text: "heads up", time: baseTime },
    ];
    const result = renderMentionsGraph(members, posts);
    expect(result.edgePaths.length).toBe(9);
    assertAllClear(result, "two-staggered-tiers");
  });

  it("avoids all member boxes across 3 staggered tiers including alpha to tier 2 and Expand @all", () => {
    const members: TestMember[] = [
      { name: "alpha", role: "alpha" },
      ...Array.from({ length: 18 }, (_, i) => ({ name: `w${i + 1}`, role: "worker" })),
    ];
    const baseTime = "2026-12-11T00:00:00Z";
    const posts: TestPost[] = [
      { seq: 1, agent: "alpha", broadcast: true, text: "kickoff", time: baseTime },
      { seq: 2, agent: "w15", mentions: ["alpha"], kind: "done", text: "[done] bottom center", time: baseTime },
      { seq: 3, agent: "w16", mentions: ["alpha"], text: "status", time: baseTime },
      { seq: 4, agent: "w1", mentions: ["w6"], text: "tier 0 span", time: baseTime },
      { seq: 5, agent: "w2", mentions: ["w17"], text: "tier 0 to tier 2", time: baseTime },
      { seq: 6, agent: "w13", mentions: ["w18"], text: "tier 2 span", time: baseTime },
    ];
    const t0 = Date.now();
    const result = renderMentionsGraph(members, posts, { expandAll: true });
    const elapsedMs = Date.now() - t0;
    expect(result.edgePaths.length).toBe(23);
    expect(elapsedMs).toBeLessThan(1000);
    assertAllClear(result, "three-staggered-tiers-expand-all");
  });

  it("handles parallel multi-type lanes on the same pair without touching boxes", () => {
    const members: TestMember[] = [
      { name: "alpha", role: "alpha" },
      { name: "a", role: "worker" },
      { name: "b", role: "worker" },
      { name: "c", role: "worker" },
      { name: "d", role: "worker" },
    ];
    const baseTime = "2026-12-11T00:00:00Z";
    const posts: TestPost[] = [
      { seq: 1, agent: "a", mentions: ["c"], text: "direct", time: baseTime },
      { seq: 2, agent: "a", mentions: ["c"], kind: "done", text: "[done]", time: baseTime },
      { seq: 3, agent: "a", mentions: ["c"], kind: "blocker", text: "[blocked]", time: baseTime },
      { seq: 4, agent: "b", mentions: ["c"], text: "adj direct", time: baseTime },
      { seq: 5, agent: "b", mentions: ["c"], kind: "done", text: "[done] adj", time: baseTime },
    ];
    const result = renderMentionsGraph(members, posts);
    expect(result.edgePaths.length).toBe(5);
    assertAllClear(result, "multi-lane-parallel");
  });
});
