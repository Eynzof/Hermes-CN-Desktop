import { clamp, mix, smooth, rng } from "./galaxy-math";
import * as shaders from "./galaxy-shaders";
import { materials } from "./galaxy-materials";
import type { Point, RGB } from "./galaxy-types";

export interface Disk {
  x: number;
  y: number;
  k: number;
  axes: Float32Array;
  day: number;
  count: number;
  fade: number;
  mag: number;
  cache: boolean;
}
export interface World extends Point {
  r: number;
  opacity: number;
}
export interface Star extends World {
  star: true;
  seed: number;
  hue: RGB;
}
export interface Planet extends World {
  star: false;
  sun: RGB;
  tilt: number;
  opening: number;
  material: number;
  rotation: number;
  rings: number;
}
export interface Frame {
  w: number;
  h: number;
  dpr: number;
  time: number;
  white: boolean;
  shift: [number, number];
  bodies: (Star | Planet)[];
  disk: Disk;
}
type Data = Float32Array<ArrayBuffer>;
type PathPoint = Point & { alpha?: number };
interface Geometry {
  vao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  n: number;
}
interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

// Hold the cleanup list outside the renderer so a partially failed compilation,
// framebuffer setup or texture upload is just as disposable as a complete frame.
class Resources {
  private release: (() => void)[] = [];
  constructor(readonly gl: WebGL2RenderingContext) {}
  keep<T>(resource: T | null, remove: (handle: T) => void): T {
    if (resource === null) throw Error("星图资源不足");
    this.release.push(() => remove(resource));
    return resource;
  }
  texture(unit: number) {
    const gl = this.gl;
    const tex = this.keep(gl.createTexture(), (t) => gl.deleteTexture(t));
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    return tex;
  }
  program(vertex: string, fragment: string): Program {
    const gl = this.gl;
    const program = this.keep(gl.createProgram(), (p) => gl.deleteProgram(p));
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw Error("无法创建着色器");
      try {
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(shader) ?? "着色器编译失败");
        gl.attachShader(program, shader);
      } finally {
        gl.deleteShader(shader);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program) ?? "着色器链接失败");
    const uniforms: Program["uniforms"] = {};
    gl.useProgram(program);
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(program, i)!.name;
      uniforms[name] = gl.getUniformLocation(program, name);
      const j = ["gas", "granule", "stone"].indexOf(name);
      if (j !== -1) gl.uniform1i(uniforms[name], j);
    }
    return { program, uniforms };
  }
  geometry(arr: Data, dynamic = false): Geometry {
    const gl = this.gl;
    const vao = this.keep(gl.createVertexArray(), (v) => gl.deleteVertexArray(v));
    const buf = this.keep(gl.createBuffer(), (b) => gl.deleteBuffer(b));
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, arr, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
    }
    gl.bindVertexArray(null);
    return { vao, buf, n: arr.length / 8 };
  }
  dispose() {
    const gl = this.gl;
    if (!gl.isContextLost()) {
      gl.useProgram(null);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
    for (const release of this.release.reverse()) release();
    this.release = [];
  }
}
// Seamless fractional Brownian motion used only to modulate the data-derived gas opacity.
function turbulence() {
  const size = 512,
    pixels = new Uint8Array(size * size * 4),
    rnd = rng(750481);
  const buf = new Float32Array(size * size);
  for (let channel = 0; channel < 2; channel++) {
    buf.fill(0);
    for (let grid = 8, amp = 0.425; grid <= 512; grid *= 2, amp *= 0.75) {
      const values = Float32Array.from({ length: grid * grid }, () => rnd() - 0.5);
      for (let y = 0, i = 0; y < size; y++) {
        const gy = (y * grid) / size,
          j = gy | 0,
          row = j * grid,
          row2 = ((j + 1) % grid) * grid;
        const v = smooth(gy - j);
        for (let x = 0; x < size; x++, i++) {
          const gx = (x * grid) / size,
            l = gx | 0,
            r = (l + 1) % grid,
            u = smooth(gx - l);
          buf[i] +=
            amp *
            mix(mix(values[row + l], values[row + r], u), mix(values[row2 + l], values[row2 + r], u), v);
        }
      }
    }
    for (let i = 0; i < buf.length; i++) pixels[i * 4 + channel] = 255 * clamp(0.5 + buf[i]);
  }
  for (let i = 0; i < buf.length; i++) {
    pixels[i * 4 + 2] = rnd() * 256;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

class DensityField {
  private readonly mass;
  private readonly cloud;
  private readonly plot;
  private readonly field;
  private readonly stars;
  private readonly mask;
  private bandwidth = 1;
  private count = -1;
  private readonly gl;
  constructor(resources: Resources) {
    const gl = (this.gl = resources.gl);
    this.mass = resources.program(shaders.depositVertex, shaders.depositFrag);
    this.cloud = resources.program(shaders.cloudVertex, shaders.cloudFrag);
    this.plot = resources.program(shaders.plotVertex, shaders.plotFrag);
    this.stars = resources.geometry(new Float32Array(0));
    this.mask = resources.keep(gl.createBuffer(), (b) => gl.deleteBuffer(b));
    this.field = resources.keep(gl.createFramebuffer(), (f) => gl.deleteFramebuffer(f));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.field);
    for (const [i, size] of [
      [4, 640],
      [5, 512],
    ]) {
      const texture = resources.texture(i);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        size,
        size,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        i === 4 ? null : turbulence(),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (i === 4) {
        for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
          gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error("星图缓冲区不可用");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.cloud.program);
    gl.uniform1i(this.cloud.uniforms.density, 4);
    gl.uniform1i(this.cloud.uniforms.grain, 5);
  }

  load(catalogue: Data) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stars.buf);
    gl.bufferData(gl.ARRAY_BUFFER, catalogue, gl.STATIC_DRAW);
    this.stars.n = catalogue.length / 8;
    this.count = -1;
    this.bandwidth = 44 * Math.min(2.45, Math.pow(10000 / Math.max(1, this.stars.n), 0.205));
  }
  filter(mask: Uint8Array<ArrayBuffer> | null) {
    const gl = this.gl;
    gl.bindVertexArray(this.stars.vao);
    if (mask) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.mask);
      gl.bufferData(gl.ARRAY_BUFFER, mask, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, 0, 0);
    } else {
      // The default disabled attribute is zero (full brightness).
      gl.disableVertexAttribArray(2);
    }
    gl.bindVertexArray(null);
    this.count = -1;
  }
  draw(o: Disk, w: number, h: number, dpr: number, time: number, daylight: number) {
    const gl = this.gl;
    if (!o || o.fade < 0.001) return;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    if (this.count !== o.count) {
      const start = this.count >= 0 && this.count < o.count ? this.count : 0;
      this.count = o.count;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.field);
      gl.viewport(0, 0, 640, 640);
      if (!start) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.mass.program);
      gl.uniform1f(this.mass.uniforms.bandwidth, this.bandwidth);
      gl.bindVertexArray(this.stars.vao);
      gl.drawArrays(gl.POINTS, start, o.count - start);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE4);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    const activate = (p: Program) => {
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.vp, w, h);
      gl.uniform2f(p.uniforms.anchor, o.x, o.y);
      gl.uniformMatrix3fv(p.uniforms.axes, false, o.axes);
      gl.uniform1f(p.uniforms.radius, o.k);
      gl.uniform1f(p.uniforms.lightMode, daylight);
      gl.uniform1f(p.uniforms.fade, o.fade);
    };
    if (o.count > 1) {
      const p = this.cloud;
      gl.bindVertexArray(null);
      activate(p);
      gl.uniform1f(
        p.uniforms.strength,
        smooth(Math.min(1, o.count / 62)) *
          Math.min(2.85, Math.pow(10000 / Math.max(1, this.stars.n), 0.254)),
      );
      gl.blendFunc(daylight ? gl.ZERO : gl.ONE, daylight ? gl.ONE_MINUS_SRC_COLOR : gl.ONE);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    const p = this.plot;
    gl.blendFunc(daylight ? gl.SRC_ALPHA : gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    activate(p);
    gl.uniform1f(p.uniforms.pixelRatio, dpr);
    gl.uniform1f(p.uniforms.magnify, o.mag);
    gl.uniform1f(p.uniforms.day, o.day);
    gl.uniform1f(p.uniforms.clock, time);
    gl.bindVertexArray(this.stars.vao);
    gl.drawArrays(gl.POINTS, 0, o.count);
    gl.bindVertexArray(null);
  }
}
function makeSky(count: number, bright: boolean) {
  const random = rng(bright ? 23891 : 1783),
    a = [];
  for (let i = 0; i < count; i++) {
    const t = random(),
      x = random(),
      y = random();
    const size = bright ? 6 + Math.pow(t, 3) * 21 : 0.52 + 1.87 * Math.pow(t, 4);
    const level =
      (bright ? 0.37 + 0.64 * t : (0.13 + Math.pow(t, 4) * 0.57) * (0.5 + 0.92 * random())) *
      (i < count * 0.47 ? 1 : 0.74);
    const tint = random(),
      color = tint < 0.17 ? [1, 0.79, 0.57] : tint < 0.42 ? [0.51, 0.747, 1] : [0.863, 0.902, 1];
    a.push(x, y, random(), size, ...color, level);
  }
  return new Float32Array(a);
}

export class GalaxyRenderer {
  private readonly bg;
  private readonly halo;
  private readonly star;
  private readonly planet;
  private readonly ring;
  private readonly line;
  private readonly particle;
  private readonly cache;
  private readonly galaxy;
  private readonly far;
  private readonly near;
  private readonly dotGeo;
  private readonly lineGeo;
  private readonly dots = new Float32Array(150000);
  private readonly strokes = new Float32Array(350000);
  private lineCount = 0;
  private dotCount = 0;
  private lastKey: string | null = null;
  private readonly gl;
  private disposed = false;
  readonly software: boolean;
  static create(gl: WebGL2RenderingContext) {
    const resources = new Resources(gl);
    try {
      return new GalaxyRenderer(resources);
    } catch (error) {
      resources.dispose();
      throw error;
    }
  }
  private constructor(private resources: Resources) {
    const gl = (this.gl = resources.gl);
    const quad = (fragment: string) => resources.program(shaders.quadVertex, fragment);
    this.bg = quad(shaders.background);
    this.halo = quad(shaders.starHalo);
    this.star = quad(shaders.starDisk);
    this.planet = quad(shaders.planet);
    this.ring = quad(shaders.ring);
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    this.software =
      !!debug &&
      /SwiftShader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
    this.galaxy = new DensityField(resources);
    this.cache = quad(
      shaders.shared +
        "uniform sampler2D photo; void main(){color=texelFetch(photo,ivec2(gl_FragCoord.xy),0);}",
    );
    gl.useProgram(this.cache.program);
    gl.uniform1i(this.cache.uniforms.photo, 6);
    resources.texture(6);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    this.line = resources.program(shaders.lineVertex, shaders.lineFrag);
    this.particle = resources.program(shaders.pointVertex, shaders.pointFrag);
    this.far = resources.geometry(makeSky(5800, false));
    this.near = resources.geometry(makeSky(92, true));
    this.dotGeo = resources.geometry(this.dots, true);
    this.lineGeo = resources.geometry(this.strokes, true);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.resources.dispose();
  }
  load(catalogue: Data) {
    this.lastKey = null;
    this.galaxy.load(catalogue);
  }
  filter(mask: Uint8Array<ArrayBuffer> | null) {
    this.lastKey = null;
    this.galaxy.filter(mask);
  }
  async prepare() {
    const gl = this.gl;
    const images = await Promise.all(
      materials.map(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image;
      }),
    );
    if (this.disposed || gl.isContextLost()) return;
    for (const [index, img] of images.entries()) {
      this.resources.texture(index);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    if (gl.getError() !== gl.NO_ERROR) throw Error("无法上传星图材质");
  }
  reset() {
    this.lineCount = 0;
    this.dotCount = 0;
  }
  dot(x: number, y: number, z: number, d: number, c: RGB, a: number, bloom = false) {
    if (a < 0.001 || this.dotCount >= this.dots.length) return;
    const p = this.dots;
    let i = this.dotCount;
    p[i++] = x;
    p[i++] = y;
    p[i++] = z;
    p[i++] = d;
    p[i++] = c[0];
    p[i++] = c[1];
    p[i++] = c[2];
    p[i++] = Math.min(0.999, a) + (bloom ? 1 : 0);
    this.dotCount = i;
  }
  path(points: PathPoint[], c: RGB, width: number, a: number) {
    const p = this.strokes;
    let i = this.lineCount;
    if (i + points.length * 16 + 16 >= p.length || points.length < 2) return;
    if (i > 0) {
      p.copyWithin(i, i - 8, i);
      i += 16;
    }
    const base = i;
    for (let j = 0; j < points.length; j++) {
      let u = points[j - 1] || points[j],
        v = points[j + 1] || points[j],
        o = points[j];
      const dx = v.x - u.x,
        dy = v.y - u.y,
        scale = width / (Math.sqrt(dx * dx + dy * dy) || 1);
      for (let side = -1; side <= 1; side += 2) {
        p[i++] = o.x + side * dy * scale;
        p[i++] = o.y - side * dx * scale;
        p[i++] = o.z;
        p[i++] = side;
        p[i++] = c[0];
        p[i++] = c[1];
        p[i++] = c[2];
        p[i++] = (o.alpha ?? 1) * a;
      }
    }
    if (base) p.copyWithin(base - 8, base, base + 8);
    this.lineCount = i;
  }
  render({ w, h, dpr, time, white, shift, bodies, disk }: Frame) {
    const gl = this.gl,
      day = +white;
    const use = (p: Program) => {
      gl.useProgram(p.program);
      gl.uniform2f(p.uniforms.vp, w, h);
      if (p.uniforms.time) gl.uniform1f(p.uniforms.time, time);
      if (p.uniforms.lightMode) gl.uniform1f(p.uniforms.lightMode, day);
    };
    function draw(p: Program, o: World, span: number) {
      gl.uniform4f(p.uniforms.center, o.x, o.y, o.z, o.r);
      gl.uniform1f(p.uniforms.span, span);
      if (p.uniforms.fade) gl.uniform1f(p.uniforms.fade, o.opacity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function blend(add = false) {
      if (add && !day) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    function upload(geo: Geometry, array: Data | null, n: number, mode: number) {
      gl.bindVertexArray(geo.vao);
      if (array) {
        gl.bindBuffer(gl.ARRAY_BUFFER, geo.buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, array, 0, n);
      }
      gl.drawArrays(mode, 0, n ? n / 8 : geo.n);
    }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const key = disk.cache
      ? [w, h, dpr, day, disk.x, disk.y, disk.k, disk.count, disk.day, ...disk.axes].join("|")
      : null;
    const cached = key && key === this.lastKey;
    if (cached) {
      use(this.cache);
      draw(this.cache, { x: w / 2, y: h / 2, z: 0, opacity: 1, r: Math.max(w, h) * 0.5 }, 1);
    } else {
      use(this.bg);
      gl.uniform1f(this.bg.uniforms.macro, disk.fade);
      gl.uniform2f(this.bg.uniforms.shift, shift[0] * 0.36, shift[1] * 0.36);
      draw(this.bg, { x: w / 2, y: h / 2, z: 0, opacity: 1, r: w * 0.5 }, 1);
      if (h > w) {
        // Portrait fallback. Cover the full canvas, crop horizontally.
        draw(this.bg, { x: w / 2, y: h / 2, z: 0, opacity: 1, r: h * 0.5 }, 1);
      }
    }
    gl.enable(gl.BLEND);
    blend(true);
    const pp = this.particle;
    const points = (geo: Geometry, sky: number) => {
      use(pp);
      gl.uniform2f(pp.uniforms.drift, ...shift);
      gl.uniform1f(pp.uniforms.clock, time);
      gl.uniform1f(pp.uniforms.skyMix, disk.fade);
      gl.uniform1f(pp.uniforms.white, day);
      gl.uniform1f(pp.uniforms.sky, sky);
      gl.uniform1f(pp.uniforms.dpr, dpr);
      upload(geo, sky ? null : this.dots, sky ? 0 : this.dotCount, gl.POINTS);
    };
    if (!cached) {
      if (!day && disk.fade < 1) {
        points(this.far, 1);
        points(this.near, 2);
      }
      this.galaxy.draw(disk, w, h, dpr, time, day);
      if (key) {
        // Reuse the expensive optical field while only the citation overlays change.
        gl.activeTexture(gl.TEXTURE6);
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, 0);
        this.lastKey = key;
      } else this.lastKey = null;
    }
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    if (this.lineCount) {
      blend();
      use(this.line);
      upload(this.lineGeo, this.strokes, this.lineCount, gl.TRIANGLE_STRIP);
    }
    blend(true);
    if (this.dotCount) points(this.dotGeo, 0);
    gl.bindVertexArray(null);
    use(this.halo);
    if (day) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
    else gl.blendFunc(gl.ONE, gl.ONE);
    for (const o of bodies)
      if (o.star) {
        gl.uniform1f(this.halo.uniforms.seed, o.seed);
        gl.uniform3f(this.halo.uniforms.hue, ...o.hue);
        draw(this.halo, o, 6);
      }
    blend();
    gl.depthMask(true);
    use(this.star);
    for (const o of bodies)
      if (o.star) {
        gl.uniform1f(this.star.uniforms.seed, o.seed);
        gl.uniform3f(this.star.uniforms.hue, ...o.hue);
        draw(this.star, o, 1.04);
      }
    for (const p of [this.planet, this.ring]) {
      use(p);
      for (const o of bodies)
        if (!o.star && (p === this.planet || o.rings)) {
          gl.uniform3f(p.uniforms.sun, ...o.sun);
          gl.uniform1f(p.uniforms.tilt, o.tilt);
          gl.uniform1f(p.uniforms.opening, o.opening);
          gl.uniform1i(p.uniforms.rings, o.rings);
          if (p === this.planet) {
            gl.uniform1i(p.uniforms.kind, o.material);
            gl.uniform1f(p.uniforms.rotation, o.rotation);
          }
          draw(p, o, p === this.ring ? 2.22 : 1.15);
        }
    }
  }
}
