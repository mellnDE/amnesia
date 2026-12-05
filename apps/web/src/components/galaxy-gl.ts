import type { Galaxy } from './galaxy';

/** What the dust needs per frame: rotation time and the view, all in CSS pixels. */
export interface DustFrame {
  t: number;
  /** Centre of the galaxy on screen and zoom. */
  cx: number;
  cy: number;
  k: number;
  unit: number;
  /** Halo radius and point scale at the current zoom. */
  halo: number;
  zoom: number;
}

export interface DustLook {
  dark: boolean;
  /** Colour per tone as [r, g, b] in 0…1. */
  tones: [number, number, number][];
}

export interface DustRenderer {
  resize(w: number, h: number, dpr: number): void;
  setLook(look: DustLook): void;
  draw(f: DustFrame): void;
  /** Swaps the stars and clouds (and the speeds of the form) in the running renderer. */
  setStars(dust: Galaxy['dust'], nebula: Galaxy['nebula'], speeds: { core: number; disk: number }): void;
  dispose(): void;
}

const VERTEX = `
attribute vec4 a_star;   // r, theta, size, alpha
attribute float a_tone;
uniform float u_t, u_unit, u_k, u_tilt, u_skew, u_coreR, u_coreSpeed, u_diskSpeed, u_halo, u_zoom, u_dpr, u_dark, u_cloud, u_maxPoint;
uniform vec2 u_center, u_size;
uniform vec3 u_tones[4];
varying vec3 v_color;
varying float v_haloA, v_haloR, v_pointA, v_pointHalf, v_cloud, v_spark, v_px, v_dark, v_hot;
void main() {
  float r = a_star.x;
  float a = a_star.y + (r < u_coreR ? u_coreSpeed : u_diskSpeed) * u_t;
  vec2 p = vec2(cos(a) * r * u_unit, sin(a) * r * u_unit * u_tilt);
  p = vec2(p.x * cos(u_skew) - p.y * sin(u_skew), p.x * sin(u_skew) + p.y * cos(u_skew));
  vec2 s = u_center + p * u_k;
  gl_Position = vec4(s.x / u_size.x * 2.0 - 1.0, 1.0 - s.y / u_size.y * 2.0, 0.0, 1.0);
  int tone = int(a_tone + 0.5);
  v_color = tone == 0 ? u_tones[0] : tone == 1 ? u_tones[1] : tone == 2 ? u_tones[2] : u_tones[3];
  v_cloud = u_cloud;
  // Passed on as a varying: a uniform in both shaders would need the same precision there (link error otherwise).
  v_dark = u_dark;
  v_spark = 0.0;
  if (u_cloud > 0.5) {
    // A cloud of the light look: its size is a share of the galaxy radius; capped by the GPU, fading when capped.
    float want = a_star.z * u_unit * u_k * 2.0 * u_dpr;
    float size = min(want, u_maxPoint);
    gl_PointSize = size;
    v_px = size / u_dpr;
    v_haloR = 1.0;
    v_haloA = a_star.w * 0.08 * (size / want);
    v_pointA = 0.0;
    v_pointHalf = -1.0;
    return;
  }
  float halo = u_halo * (r < 0.13 ? 1.4 : 1.0);
  float point = a_star.z * u_zoom * (u_dark > 0.5 ? 1.0 : 1.15);
  float size = max(halo * 2.0, point + 1.0);
  // In the light, half of the bright stars twinkle with four rays.
  if (u_dark < 0.5 && a_star.w > 0.85 && fract(a_star.y * 7.13) > 0.5) {
    float beat = 0.5 + 0.5 * sin(u_t * 1.7 + a_star.y * 13.0);
    v_spark = 0.3 + 0.7 * beat * beat * beat;
    size = max(size, 28.0 * u_zoom);
  }
  gl_PointSize = size * u_dpr;
  v_px = size;
  v_pointHalf = point * 0.5 / size;
  v_haloR = halo * 2.0 / size;
  v_haloA = a_star.w * (u_dark > 0.5 ? 0.26 : 0.62);
  v_pointA = min(1.0, a_star.w * (u_dark > 0.5 ? 1.25 : 1.7));
  v_hot = 0.0;
  if (u_dark < 0.5) {
    // In the light the dense core would add up to a dark blot: towards the centre the glow turns white-hot (the
    // sharp points keep their colour, like the white points in the glow of the dark core).
    v_hot = 1.0 - smoothstep(0.0, u_coreR * 1.8, r);
    v_haloA *= 1.0 - v_hot * 0.3;
  }
}`;

const FRAGMENT = `
precision mediump float;
varying vec3 v_color;
varying float v_haloA, v_haloR, v_pointA, v_pointHalf, v_cloud, v_spark, v_px, v_dark, v_hot;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  // Soft round glow, a sharp square point on top. The 2D gradient (tone → transparent black) fades colour and
  // alpha together, so its light falls off with the square of the distance; clouds fall off softer.
  float d = length(c) * 2.0 / v_haloR;
  float f = max(0.0, 1.0 - d);
  float halo = v_haloA * (v_cloud > 0.5 ? exp(-3.5 * d * d) * f : f * f);
  // On a light page light cannot add up: the clouds are a lighter pastel of their colour instead.
  vec3 haloColor = v_dark > 0.5 ? v_color : v_cloud > 0.5 ? mix(v_color, vec3(1.0), 0.45) : mix(v_color, vec3(1.0, 0.97, 0.88), v_hot * 0.85);
  float point = max(abs(c.x), abs(c.y)) <= v_pointHalf ? v_pointA : 0.0;
  vec3 pointColor = v_color;
  if (v_dark < 0.5 && v_cloud < 0.5) {
    // In the light the stars pop like in the dark: a deeper point with a white-hot centre in its tighter glow.
    pointColor = mix(v_color, vec3(0.0), 0.22);
    float m = max(abs(c.x), abs(c.y));
    if (v_pointA > 0.9 && m <= v_pointHalf * 0.5) pointColor = mix(v_color, vec3(1.0), 0.75);
  }
  vec3 rgb = pointColor * point + haloColor * halo * (1.0 - point);
  float a = point + (1.0 - point) * halo;
  if (v_spark > 0.0) {
    // Four rays, about a pixel thick, fading towards their ends.
    float along = max(0.0, 1.0 - abs(c.x) * 2.0);
    float across = max(0.0, 1.0 - abs(c.y) * 2.0);
    float rays = exp(-abs(c.y) * v_px * 1.4) * along * along + exp(-abs(c.x) * v_px * 1.4) * across * across;
    float s = min(1.0, rays * v_spark * 0.9);
    rgb = mix(v_color, vec3(1.0), 0.25) * s + rgb * (1.0 - s);
    a = s + a * (1.0 - s);
  }
  if (a <= 0.002) discard;
  gl_FragColor = vec4(rgb, a);
}`;

/**
 * The dust of the galaxy (three thousand stars with glow) on the GPU: one draw call per frame (two in the light,
 * where soft clouds go first and some stars twinkle), the rotation is computed in the vertex shader. Returns null without WebGL; the caller then draws the dust itself.
 */
export function createDustRenderer(canvas: HTMLCanvasElement, dust: Galaxy['dust'], nebula: Galaxy['nebula'], speeds: { coreR: number; core: number; disk: number }, tilt: number, skew: number): DustRenderer | null {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
  // A lost context cannot compile anything (the caller then takes a fresh canvas once it is restored).
  if (!gl || gl.isContextLost()) return null;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  let program: WebGLProgram;
  try {
    program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link');
  } catch {
    return null;
  }
  gl.useProgram(program);

  const upload = (stars: Galaxy['dust']) => {
    const data = new Float32Array(stars.length * 5);
    stars.forEach((d, i) => data.set([d.r, d.theta, d.size, d.alpha, d.tone], i * 5));
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };
  let buffer = upload(dust);
  let clouds = upload(nebula);
  const aStar = gl.getAttribLocation(program, 'a_star');
  const aTone = gl.getAttribLocation(program, 'a_tone');
  gl.enableVertexAttribArray(aStar);
  gl.enableVertexAttribArray(aTone);
  const use = (b: WebGLBuffer | null) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.vertexAttribPointer(aStar, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(aTone, 1, gl.FLOAT, false, 20, 16);
  };

  const u = (name: string) => gl.getUniformLocation(program, name);
  const loc = {
    t: u('u_t'),
    unit: u('u_unit'),
    k: u('u_k'),
    halo: u('u_halo'),
    zoom: u('u_zoom'),
    dpr: u('u_dpr'),
    dark: u('u_dark'),
    center: u('u_center'),
    size: u('u_size'),
    tones: u('u_tones'),
    cloud: u('u_cloud'),
  };
  const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
  gl.uniform1f(u('u_maxPoint'), range?.[1] ?? 64);
  /** Clouds only in the light look: the dark one glows from the added-up dust alone. */
  let light = false;
  gl.uniform1f(u('u_tilt'), tilt);
  gl.uniform1f(u('u_skew'), skew);
  gl.uniform1f(u('u_coreR'), speeds.coreR);
  const setSpeeds = (sp: { core: number; disk: number }) => {
    gl.uniform1f(u('u_coreSpeed'), sp.core);
    gl.uniform1f(u('u_diskSpeed'), sp.disk);
  };
  setSpeeds(speeds);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  let w = 1;
  let h = 1;

  return {
    resize(width, height, dpr) {
      w = width;
      h = height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(loc.dpr, dpr);
    },
    setLook(look) {
      light = !look.dark;
      gl.uniform1f(loc.dark, look.dark ? 1 : 0);
      gl.uniform3fv(loc.tones, look.tones.flat());
      // Premultiplied colours: added up in the dark (glowing arms), layered normally in the light.
      if (look.dark) gl.blendFunc(gl.ONE, gl.ONE);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    },
    draw(f) {
      gl.uniform1f(loc.t, f.t);
      gl.uniform1f(loc.unit, f.unit);
      gl.uniform1f(loc.k, f.k);
      gl.uniform1f(loc.halo, f.halo);
      gl.uniform1f(loc.zoom, f.zoom);
      gl.uniform2f(loc.center, f.cx, f.cy);
      gl.uniform2f(loc.size, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (light && nebula.length) {
        use(clouds);
        gl.uniform1f(loc.cloud, 1);
        gl.drawArrays(gl.POINTS, 0, nebula.length);
      }
      use(buffer);
      gl.uniform1f(loc.cloud, 0);
      gl.drawArrays(gl.POINTS, 0, dust.length);
    },
    setStars(nextDust, nextNebula, nextSpeeds) {
      gl.deleteBuffer(buffer);
      gl.deleteBuffer(clouds);
      dust = nextDust;
      nebula = nextNebula;
      buffer = upload(dust);
      clouds = upload(nebula);
      setSpeeds(nextSpeeds);
    },
    dispose() {
      // Only the GPU objects: the canvas lives on (the low performance switch, StrictMode and new props set it
      // up again), and a context lost on purpose would stay lost for it – the dust would fall back to the slow 2D
      // path for good. The browser frees the context with the canvas.
      gl.deleteBuffer(buffer);
      gl.deleteBuffer(clouds);
      gl.deleteProgram(program);
    },
  };
}
