// The window's background drawn with WebGL (2026-12-09). Measured in the
// app's engine (WKWebView, 1440×900 at 2×, pitch 5, 20 frames a second): a
// 2D fill per dot kept the page's process at ~30 % and the graphics process
// at ~60 % of a core; one path per colour ~75 % together; all the dots in one
// WebGL draw ~10 %, nearly all of it working out the picture
// (`layoutDots`). Each dot is a point sprite whose fragment shader draws the
// same anti-aliased disc the 2D canvas does: coverage = radius − distance +
// ½ px, in device pixels, premultiplied like the canvas keeps it.
// `dotGl` returns null where WebGL isn't there (or can't draw a big enough
// point): the caller then draws with `drawPicture` on a 2D canvas.
import { layoutDots, Palette, type Covered, type DrawOpts, type Picture } from "./dot-pictures";

const VS = `
attribute vec3 p;
attribute vec4 c;
uniform vec2 size;
uniform float dpr;
varying vec4 vc;
varying float vr;
varying float vs;
void main() {
  gl_Position = vec4(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0);
  vr = p.z * dpr;
  vs = 2.0 * vr + 2.0;
  gl_PointSize = vs;
  vc = c;
}`;
const FS = `
precision mediump float;
varying vec4 vc;
varying float vr;
varying float vs;
void main() {
  float d = length((gl_PointCoord - 0.5) * vs);
  gl_FragColor = vc * clamp(vr - d + 0.5, 0.0, 1.0);
}`;

const OPTS: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: "low-power" };

let works: boolean | null = null;
/** whether WebGL here can draw the dots (a context, a big enough point, the
 *  shaders), asked once on a throwaway canvas whose context is let go */
export function webglWorks(): boolean {
  if (works !== null) return works;
  works = false;
  try {
    const gl = document.createElement("canvas").getContext("webgl", OPTS) as WebGLRenderingContext | null;
    if (gl) {
      const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
      works = !!range && range[1] >= MIN_POINT && !!setup(gl);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    works = false;
  }
  return works;
}

/** floats per dot: x, y, r (css px), then r, g, b, a premultiplied */
const STRIDE = 7;
/** the largest dot is 4 px across at the largest size setting, at 3×: 2·4·3 + 2 */
const MIN_POINT = 32;

export interface DotGl {
  /** draws one frame, like `drawPicture`, into a canvas whose size (device
   *  px) is already set; `dpr` = device px per css px */
  draw(
    pic: Picture,
    o: DrawOpts,
    box: { ox: number; oy: number; w: number; h: number; W: number; H: number; covered?: readonly Covered[] },
    t: number,
    dpr: number
  ): void;
  /** an empty frame */
  clear(): void;
  /** frees the GPU side; `gone`: the canvas left the page, so its context
   *  is let go too (WebKit keeps 16 a page and drops the OLDEST past that:
   *  the window's ground, mounted first, would go blank for good) */
  dispose(gone?: boolean): void;
}

/** A WebGL drawer on `cv`, or null without WebGL. `restored` is called when
 *  the browser gives back a context it took away (draw the frame again). */
export function dotGl(cv: HTMLCanvasElement, restored?: () => void): DotGl | null {
  // a canvas that takes a WebGL context can never take a 2D one: ask a
  // throwaway canvas first, so where WebGL can't draw the dots the real one
  // stays free for drawPicture
  if (!webglWorks()) return null;
  const gl = cv.getContext("webgl", OPTS) as WebGLRenderingContext | null;
  if (!gl) return null;
  const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
  if (!range || range[1] < MIN_POINT) return null;

  let st = setup(gl);
  if (!st) return null;
  const palette = new Palette();
  let data = new Float32Array(STRIDE * 8192);
  let lost = false;
  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
  };
  const onRestored = () => {
    st = setup(gl);
    lost = !st;
    if (st) restored?.();
  };
  cv.addEventListener("webglcontextlost", onLost);
  cv.addEventListener("webglcontextrestored", onRestored);

  return {
    draw(pic, o, box, t, dpr) {
      if (lost || !st) return;
      let n = 0;
      palette.use(o);
      // neighbours mostly share a colour: the last one is kept at hand
      let lastKey = -1;
      let cr = 0;
      let cg = 0;
      let cb = 0;
      let ca = 0;
      layoutDots(pic, o, box, t, (x, y, r, key) => {
        if ((n + 1) * STRIDE > data.length) {
          const more = new Float32Array(data.length * 2);
          more.set(data);
          data = more;
        }
        if (key !== lastKey) {
          lastKey = key;
          [cr, cg, cb, ca] = palette.get(key).rgba;
        }
        const k = n * STRIDE;
        data[k] = x;
        data[k + 1] = y;
        data[k + 2] = r;
        data[k + 3] = cr * ca;
        data[k + 4] = cg * ca;
        data[k + 5] = cb * ca;
        data[k + 6] = ca;
        n++;
      });
      gl.viewport(0, 0, cv.width, cv.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!n) return;
      gl.useProgram(st.prog);
      gl.uniform2f(st.size, box.w, box.h);
      gl.uniform1f(st.dpr, dpr);
      gl.bindBuffer(gl.ARRAY_BUFFER, st.buf);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * STRIDE), gl.STREAM_DRAW);
      gl.drawArrays(gl.POINTS, 0, n);
    },
    clear() {
      if (lost || !st) return;
      gl.viewport(0, 0, cv.width, cv.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    dispose(gone = false) {
      cv.removeEventListener("webglcontextlost", onLost);
      cv.removeEventListener("webglcontextrestored", onRestored);
      if (st && !gl.isContextLost()) {
        gl.deleteBuffer(st.buf);
        gl.deleteProgram(st.prog);
      }
      // the context stays while the canvas does: the next picture on the
      // same canvas draws with it again
      st = null;
      if (gone) gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

interface State {
  prog: WebGLProgram;
  buf: WebGLBuffer;
  size: WebGLUniformLocation;
  dpr: WebGLUniformLocation;
}

function setup(gl: WebGLRenderingContext): State | null {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, VS);
  const fs = shader(gl.FRAGMENT_SHADER, FS);
  const prog = gl.createProgram();
  const buf = gl.createBuffer();
  if (!vs || !fs || !prog || !buf) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const p = gl.getAttribLocation(prog, "p");
  const c = gl.getAttribLocation(prog, "c");
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 3, gl.FLOAT, false, STRIDE * 4, 0);
  gl.enableVertexAttribArray(c);
  gl.vertexAttribPointer(c, 4, gl.FLOAT, false, STRIDE * 4, 12);
  // source-over on premultiplied colours, like the 2D canvas
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const size = gl.getUniformLocation(prog, "size");
  const dpr = gl.getUniformLocation(prog, "dpr");
  if (!size || !dpr) return null;
  return { prog, buf, size, dpr };
}
