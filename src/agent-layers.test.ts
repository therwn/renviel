import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAvatar } from "./components/AgentAvatar";
import { SHAPES } from "./lib/agents";
import { pathBox, unionBox } from "./lib/path-box";
import css from "./styles.css?raw";

// 2026-12-09: a transform on an SVG group is repainted on the main thread
// every frame (WKWebView harness: the rail's face ~3 % of a core in
// WebContent plus ~2 % in the GPU process, asleep too); on an HTML element
// it is composited (0.0 % plus 0.0 %). The faces move as HTML layers.
const face = (state: string, size = 26, shape = "circle") =>
  renderToStaticMarkup(createElement(AgentAvatar, { face: { shape, hue: 200, sat: 80 } as never, size, state: state as never }));

describe("the faces' moving layers", () => {
  it("are HTML elements, never SVG groups", () => {
    for (const st of ["idle", "think", "work", "wait", "done", "error"]) {
      const html = face(st);
      expect(html, st).not.toMatch(/<(g|circle)\b/);
      for (const layer of ["agent-lean", "agent-move", "agent-breath", "agent-gaze", "agent-eyes"]) expect(html, st).toContain(`<span class="${layer}"`);
    }
    expect(face("wait")).toMatch(/<span class="agent-dot agent-dot-warn"/);
    expect(face("error")).toMatch(/<span class="agent-dot agent-dot-bad"/);
    expect(face("think").match(/class="agent-bub"/g)).toHaveLength(3);
    expect(face("done").match(/class="agent-spark"/g)).toHaveLength(5);
    // 16 px and under: nothing drawn around it
    expect(face("wait", 16)).not.toContain("agent-dot");
  });

  it("each sit on the box of the group they stand for", () => {
    // a 48 px circle: 2 px a unit, the shape from 2 to 22 units
    const html = face("idle", 48);
    expect(html).toContain('class="agent-lean" style="left:4px;top:4px;width:40px;height:40px"');
    expect(html).toContain('class="agent-breath" style="left:0;top:0;width:40px;height:40px"');
    // the drawing put back where the SVG had it
    expect(html).toContain('viewBox="0 0 24 24" style="left:-4px;top:-4px;width:48px;height:48px"');
    // the eyes blink about their own centre
    expect(html).toContain(`style="transform-origin:24px ${SHAPES.circle.ey * 2}px"`);
  });

  it("keep their CSS on HTML: no fill-box, percentages for the eyes' units", () => {
    const faces = css.slice(css.indexOf("/* the suggestion agents' faces"), css.indexOf("/* Customize (CustomizePage.tsx)."));
    expect(faces).not.toContain("transform-box");
    expect(faces).not.toMatch(/\bfill:\s*var\(--(warn|destructive|muted-foreground)\)/);
    // the eyes' keyframes move in % of the 24-unit layer, never in px
    for (const k of ["av-idle-eyes", "av-lookup", "av-smile", "av-sad-eyes"]) {
      const body = faces.slice(faces.indexOf(`@keyframes ${k}`), faces.indexOf("}\n@keyframes", faces.indexOf(`@keyframes ${k}`)));
      expect(body, k).not.toMatch(/translate[XY]?\([^)]*px/);
    }
  });
});

describe("pathBox", () => {
  it("finds a path's fill-box: lines, arcs and curves", () => {
    expect(pathBox("M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z")).toEqual({ x: 2, y: 2, w: 20, h: 20 });
    expect(pathBox("M1 1L5 1L5 4Z")).toEqual({ x: 1, y: 1, w: 4, h: 3 });
    expect(pathBox("M1 1h4v3H1z")).toEqual({ x: 1, y: 1, w: 4, h: 3 });
    // a symmetric quadratic peaks halfway to its control point
    const q = pathBox("M0 0Q5 -4 10 0");
    expect(q.y).toBeCloseTo(-2, 3);
    expect(q.h).toBeCloseTo(2, 3);
    // the drop: a cubic shoulder and a round bottom, measured against WebKit's getBBox
    const drop = pathBox(SHAPES.drop.d);
    expect(drop.x).toBeCloseTo(3, 2);
    expect(drop.y).toBeCloseTo(1.6, 2);
    expect(drop.w).toBeCloseTo(18, 2);
    expect(drop.h).toBeCloseTo(22, 2);
  });

  it("stays inside the face's box for every shape but the ones drawn past it", () => {
    for (const [name, s] of Object.entries(SHAPES)) {
      const b = pathBox(s.d);
      expect(b.w > 10 && b.h > 10, name).toBe(true);
      expect(b.x > -3 && b.y > -3 && b.x + b.w < 27 && b.y + b.h < 27, name).toBe(true);
    }
  });

  it("joins two boxes", () => {
    expect(unionBox({ x: 2, y: 2, w: 20, h: 20 }, { x: 18, y: 0, w: 6, h: 6 })).toEqual({ x: 2, y: 0, w: 22, h: 22 });
  });
});
