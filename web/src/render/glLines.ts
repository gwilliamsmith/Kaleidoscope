/**
 * WebGL2 line layer: draws every line as an instanced, anti-aliased capsule into
 * the world canvas, redrawing the whole pattern on each flush.
 *
 * Why: the Canvas 2D path redraws dirty 8x8-cell tiles through a scratch canvas,
 * and the per-tile drawImage dominated frame time at high step rates (about half
 * of all CPU time on a 201x201 grid). The GPU draws ~50k instanced lines in well
 * under a millisecond, so the cost no longer grows with how much changed.
 *
 * Draw order matches the 2D path: non-border lines oldest first (by id), then the
 * border ("edge") lines. Line ids only grow, so new lines are appended; removed
 * lines leave a hole (alpha 0) until the buffer is compacted.
 *
 * Lines are drawn straight into screen pixels using the current zoom and pan
 * (see draw()), so they stay sharp at any zoom level. Exports draw the same way
 * at whatever resolution is asked for. Curved lines are split into CURVE_SEGMENTS
 * short capsules that share endpoints, so they join seamlessly.
 *
 * The GPU draws into an OffscreenCanvas and each frame is handed over as an
 * ImageBitmap (transferToImageBitmap), which the 2D screen canvas can blit
 * without waiting on the GL context. Blitting a WebGL canvas element directly
 * halved the frame rate on Chrome/ANGLE (measured: 60 fps -> 33 fps at 201x201).
 */
import { displayColor, lineColor } from './palette';
import type { LineView } from '../sim';
import { curvePoints } from './curves';

/**
 * Bytes per instance: x0, y0, x1, y1 as float32 + RGB8 color + one byte of width
 * (128 = normal, 0 = removed line, drawn as nothing).
 */
const STRIDE = 20;
const FLOATS = STRIDE / 4;

const VS = `#version 300 es
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 seg;
layout(location = 2) in vec4 color;
uniform vec2 targetSize;
uniform vec2 origin;
uniform float cellPx;
uniform float halfWidth;
out vec2 vPos;
flat out vec4 vSeg;
flat out vec4 vColor;
flat out float vHalf;
void main() {
  vec2 a = origin + (seg.xy + 0.5) * cellPx;
  vec2 b = origin + (seg.zw + 0.5) * cellPx;
  vec2 d = b - a;
  float len = length(d);
  vec2 dir = len > 0.0 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  vHalf = halfWidth * color.a * (255.0 / 128.0);
  float r = vHalf + 1.0;
  // corner.x in {0,1} along the segment (extended by r at both ends), corner.y in {-1,1} across it.
  vec2 p = mix(a - dir * r, b + dir * r, corner.x) + nrm * (corner.y * r);
  vPos = p;
  vSeg = vec4(a, b);
  vColor = color;
  vec2 clip = p / targetSize * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vPos;
flat in vec4 vSeg;
flat in vec4 vColor;
flat in float vHalf;
out vec4 outColor;
void main() {
  vec2 a = vSeg.xy;
  vec2 ba = vSeg.zw - a;
  vec2 pa = vPos - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float dist = length(pa - ba * h);
  if (vColor.a == 0.0) discard;
  float cover = clamp(vHalf + 0.5 - dist, 0.0, 1.0);
  if (cover <= 0.0) discard;
  outColor = vec4(vColor.rgb * cover, cover);
}`;

/** One growable instance buffer (normal lines or edge lines). */
class InstanceList {
  data = new ArrayBuffer(STRIDE * 1024);
  f32 = new Float32Array(this.data);
  u8 = new Uint8Array(this.data);
  count = 0;
  holes = 0;
  /** Line id -> [first instance, instance count]. */
  readonly slots = new Map<number, [number, number]>();
  /** Instance range that changed since the last upload. */
  dirtyLo = Infinity;
  dirtyHi = -1;
  /** Set when the GPU buffer must be reallocated (grew or compacted). */
  realloc = true;
  readonly vbo: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;

  constructor(gl: WebGL2RenderingContext, quad: WebGLBuffer) {
    this.vbo = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, STRIDE, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
  }

  clear(): void {
    this.count = 0;
    this.holes = 0;
    this.slots.clear();
    this.realloc = true;
  }

  add(l: LineView): void {
    const pts = curvePoints(l);
    const n = pts ? pts.length / 2 - 1 : 1;
    while ((this.count + n) * STRIDE > this.data.byteLength) this.grow();
    const first = this.count;
    const color = lineColor(l);
    const width = Math.max(1, Math.min(255, Math.round((l.thickness ?? 1) * 128)));
    if (!pts) {
      this.write(this.count++, l.fromCol, l.fromRow, l.toCol, l.toRow, color, width);
    } else {
      for (let k = 0; k < n; k++) {
        this.write(this.count++, pts[2 * k], pts[2 * k + 1], pts[2 * k + 2], pts[2 * k + 3], color, width);
      }
    }
    this.slots.set(l.id, [first, n]);
    this.touch(first);
    this.touch(first + n - 1);
  }

  remove(id: number): void {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    this.slots.delete(id);
    const [first, n] = slot;
    for (let i = first; i < first + n; i++) this.u8[i * STRIDE + 19] = 0; // alpha 0: drawn as nothing
    this.holes += n;
    this.touch(first);
    this.touch(first + n - 1);
  }

  /** Drop holes once they are most of the buffer; keeps id order. */
  maybeCompact(): void {
    if (this.holes < 1024 || this.holes * 2 < this.count) return;
    let w = 0;
    const ids = [...this.slots.entries()].sort((a, b) => a[1][0] - b[1][0]);
    for (const [id, [i, n]] of ids) {
      if (i !== w) this.u8.copyWithin(w * STRIDE, i * STRIDE, (i + n) * STRIDE);
      this.slots.set(id, [w, n]);
      w += n;
    }
    this.count = w;
    this.holes = 0;
    this.realloc = true;
  }

  upload(gl: WebGL2RenderingContext): void {
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    if (this.realloc) {
      gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.u8, 0, this.count * STRIDE);
      this.realloc = false;
    } else if (this.dirtyHi >= this.dirtyLo) {
      const lo = this.dirtyLo * STRIDE;
      gl.bufferSubData(gl.ARRAY_BUFFER, lo, this.u8, lo, (this.dirtyHi + 1) * STRIDE - lo);
    }
    this.dirtyLo = Infinity;
    this.dirtyHi = -1;
  }

  private write(i: number, x0: number, y0: number, x1: number, y1: number, rgb: number, width: number): void {
    const f = i * FLOATS;
    this.f32[f] = x0;
    this.f32[f + 1] = y0;
    this.f32[f + 2] = x1;
    this.f32[f + 3] = y1;
    const b = i * STRIDE + 16;
    const color = displayColor(rgb);
    this.u8[b] = (color >> 16) & 255;
    this.u8[b + 1] = (color >> 8) & 255;
    this.u8[b + 2] = color & 255;
    this.u8[b + 3] = width;
  }

  private touch(i: number): void {
    if (i < this.dirtyLo) this.dirtyLo = i;
    if (i > this.dirtyHi) this.dirtyHi = i;
  }

  private grow(): void {
    const next = new ArrayBuffer(this.data.byteLength * 2);
    new Uint8Array(next).set(this.u8);
    this.data = next;
    this.f32 = new Float32Array(next);
    this.u8 = new Uint8Array(next);
    this.realloc = true;
  }
}

export class GlLines {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uTarget: WebGLUniformLocation | null;
  private readonly uOrigin: WebGLUniformLocation | null;
  private readonly uCell: WebGLUniformLocation | null;
  private readonly uHalf: WebGLUniformLocation | null;
  private readonly normal: InstanceList;
  private readonly edge: InstanceList;
  private lost = false;
  private readonly canvas: OffscreenCanvas | HTMLCanvasElement;
  private bitmap: ImageBitmap | null = null;

  /** Returns null when WebGL2 isn't available, so the caller can fall back to Canvas 2D. */
  static create(allowSoftware = false): GlLines | null {
    try {
      const canvas: OffscreenCanvas | HTMLCanvasElement =
        typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        // Only needed for the HTMLCanvasElement fallback, which is blitted long after drawing.
        preserveDrawingBuffer: !(canvas instanceof OffscreenCanvasClass()),
      }) as WebGL2RenderingContext | null;
      if (!gl || (!allowSoftware && isSoftware(gl))) return null;
      return new GlLines(canvas, gl);
    } catch {
      return null;
    }
  }

  private constructor(canvas: OffscreenCanvas | HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.program = link(gl, VS, FS);
    this.uTarget = gl.getUniformLocation(this.program, 'targetSize');
    this.uOrigin = gl.getUniformLocation(this.program, 'origin');
    this.uCell = gl.getUniformLocation(this.program, 'cellPx');
    this.uHalf = gl.getUniformLocation(this.program, 'halfWidth');
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.normal = new InstanceList(gl, quad);
    this.edge = new InstanceList(gl, quad);
    (canvas as HTMLCanvasElement).addEventListener('webglcontextlost', (e: Event) => {
      e.preventDefault();
      this.lost = true;
    });
  }

  /** The latest drawn picture, for drawImage. */
  get image(): CanvasImageSource {
    return this.bitmap ?? (this.canvas as CanvasImageSource);
  }


  /** True once the GPU context is gone; the renderer then switches to Canvas 2D. */
  get isLost(): boolean {
    return this.lost || this.gl.isContextLost();
  }

  /** Replace all lines. `lines` must be sorted by id. */
  reset(lines: Iterable<LineView>): void {
    this.normal.clear();
    this.edge.clear();
    for (const l of lines) this.add(l);
  }

  add(l: LineView): void {
    (l.edge ? this.edge : this.normal).add(l);
  }

  remove(l: LineView): void {
    (l.edge ? this.edge : this.normal).remove(l.id);
  }

  /**
   * Draw every line into a `width` x `height` pixel picture. Cell (0,0)'s
   * top-left corner lands at `origin` (pixels) and each cell is `cellPx`
   * pixels wide. Outside the grid rectangle is filled with `stage`.
   */
  draw(o: {
    width: number;
    height: number;
    origin: [number, number];
    cellPx: number;
    rows: number;
    cols: number;
    lineWidth: number;
    background: string;
    stage: string;
  }): void {
    const gl = this.gl;
    if (this.isLost) return;
    const w = Math.max(1, Math.round(o.width));
    const h = Math.max(1, Math.round(o.height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.normal.maybeCompact();
    this.edge.maybeCompact();
    gl.viewport(0, 0, w, h);
    const [sr, sg, sb] = parseHex(o.stage);
    gl.clearColor(sr, sg, sb, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // The grid itself, via a scissored clear (GL's y axis points up).
    const gx0 = Math.round(o.origin[0]);
    const gy0 = Math.round(o.origin[1]);
    const gx1 = Math.round(o.origin[0] + o.cols * o.cellPx);
    const gy1 = Math.round(o.origin[1] + o.rows * o.cellPx);
    const cx0 = clampInt(gx0, 0, w);
    const cx1 = clampInt(gx1, 0, w);
    const cy0 = clampInt(gy0, 0, h);
    const cy1 = clampInt(gy1, 0, h);
    if (cx1 > cx0 && cy1 > cy0) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(cx0, h - cy1, cx1 - cx0, cy1 - cy0);
      const [r, g, b] = parseHex(o.background);
      gl.clearColor(r, g, b, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
    }
    gl.useProgram(this.program);
    gl.uniform2f(this.uTarget, w, h);
    gl.uniform2f(this.uOrigin, o.origin[0], o.origin[1]);
    gl.uniform1f(this.uCell, o.cellPx);
    gl.uniform1f(this.uHalf, o.lineWidth / 2);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const list of [this.normal, this.edge]) {
      if (list.count === 0) continue;
      list.upload(gl);
      gl.bindVertexArray(list.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.count);
    }
    gl.bindVertexArray(null);
    if ('transferToImageBitmap' in this.canvas) {
      this.bitmap?.close();
      this.bitmap = this.canvas.transferToImageBitmap();
    }
  }
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function OffscreenCanvasClass(): new (w: number, h: number) => object {
  return typeof OffscreenCanvas !== 'undefined' ? OffscreenCanvas : class {};
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader compile failed');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program link failed');
  return p;
}

/**
 * Software WebGL (SwiftShader, llvmpipe) runs the shaders on the CPU and is far
 * slower than the Canvas 2D path for this many lines.
 */
function isSoftware(gl: WebGL2RenderingContext): boolean {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return /swiftshader|llvmpipe|software|basic render/i.test(name);
}

function parseHex(css: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(css);
  const v = m ? parseInt(m[1], 16) : 0xffffff;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
