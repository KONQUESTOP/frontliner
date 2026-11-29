/**
 * SmallPlayerGlowPass — a soft, breathing red aura around "small" players'
 * territory. Tile-space bloom (extract mask -> separable blur -> additive
 * composite), so it's camera-independent and cheap; mirrors FalloutBloomPass.
 * A no-op unless the highlight set is non-empty.
 */

import type { RenderSettings } from "../RenderSettings";
import blurFragSrc from "../shaders/shared/blur.frag.glsl?raw";
import fullscreenNoUvVertSrc from "../shaders/shared/fullscreen-no-uv.vert.glsl?raw";
import fullscreenVertSrc from "../shaders/shared/fullscreen.vert.glsl?raw";
import compositeVertSrc from "../shaders/shared/map-quad.vert.glsl?raw";
import compositeFragSrc from "../shaders/small-player-glow/composite.frag.glsl?raw";
import extractFragSrc from "../shaders/small-player-glow/extract.frag.glsl?raw";
import lavaFragSrc from "../shaders/small-player-glow/lava.frag.glsl?raw";
import { getPaletteSize } from "../utils/ColorUtils";
import {
  createFullscreenQuad,
  createMapQuad,
  createProgram,
  createRenderTarget,
  createTexture2D,
  type RenderTarget,
  shaderSrc,
  toScreen,
  toTarget,
} from "../utils/GlUtils";
import { TILE_DEFINES } from "../utils/TileCodec";

const SET_TEX_WIDTH = getPaletteSize(); // 1 px per owner smallID
// Lava mask channels (RGBA): highlighted players are spread over them.
const OWNER_CLASSES = 4;

/**
 * The pass's settings slice. `edge` (0-1, default 0) shifts the aura from a
 * filled glow over the whole territory towards a band centred on its border;
 * `blurPasses` (default 1) widens the aura by repeating the separable blur;
 * `pulseFloor` (0-1, default 0) is the dimmest point of the breathing pulse,
 * so a glow that must always read never fades out completely.
 * `tileScale` (1-4, default 4) is how many map tiles one bloom cell covers:
 * smaller = a finer, narrower aura (the blur kernel is a few cells wide).
 * `inside` (default false) clips the aura to the territory: a band just
 * inside the border, nothing drawn over neighbours.
 * `lights` (the legendary lava border) swaps the composite for the lava
 * shader: the glow is clipped to the highlighted players' own tiles, and two
 * bright lights travel around each one's border, opposite each other, each
 * with a cooling comet trail. It needs the players' centres (`setCentre`).
 * `lightsOn: false` (read each frame) keeps the lava shader's calm border
 * glow and drops the lights, their trails and the per-frame centre uploads.
 */
export type GlowSettings = RenderSettings["smallPlayerGlow"] & {
  edge?: number;
  blurPasses?: number;
  pulseFloor?: number;
  tileScale?: number;
  inside?: boolean;
  /** With `lights`: false turns the lights and trails off (low effects). */
  lightsOn?: boolean;
  lights?: LavaLightSettings;
};

export interface LavaLightSettings {
  speed: number; // light angular speed, radians per second
  headWidth: number; // angular half-width of a light head (radians)
  trailLength: number; // angular fade length of the trail behind it (radians)
  alpha: number; // peak opacity of a light head (0-1)
  minBandPx: number; // the border band never gets thinner than this on screen
  headBandPx: number; // how deep (screen px) a light head reaches inside
}

// Mask mip levels the lava composite may use (2^6: a band ~160 tiles deep).
const LAVA_MAX_LOD = 6;
// Centre easing time constant (ms): name locations move in steps.
const CENTRE_EASE_MS = 600;
const DEFAULT_BLOOM_TILE_SCALE = 4; // bloom buffers run at 1/scale tile resolution
// Zoom (screen px per tile) below which the lava lights are fully toned down,
// and above which they are at full size and heat.
const LAVA_FAR_ZOOM = 1.2;
const LAVA_NEAR_ZOOM = 4;

/** 0 (zoomed out) .. 1 (zoomed in): how close the camera is, for the lava lights. */
export function lavaNearness(zoom: number): number {
  const k = Math.min(
    1,
    Math.max(0, (zoom - LAVA_FAR_ZOOM) / (LAVA_NEAR_ZOOM - LAVA_FAR_ZOOM)),
  );
  return k * k * (3 - 2 * k);
}

/**
 * The mask mip level that puts the lava band `px` screen pixels deep at
 * `zoom`: at mip 0 the band is ~2.5 tiles deep (two blur passes); each mip
 * level doubles it.
 */
function lavaLod(px: number, zoom: number): number {
  return Math.min(LAVA_MAX_LOD, Math.max(0, Math.log2(px / (2.5 * zoom))));
}

export class SmallPlayerGlowPass {
  private gl: WebGL2RenderingContext;
  private settings: GlowSettings;
  private mapW: number;
  private mapH: number;
  private tileTex: WebGLTexture;

  private extractProg: WebGLProgram;
  private blurProg: WebGLProgram;
  private compositeProg: WebGLProgram;

  private uExtractMapSize: WebGLUniformLocation;
  private uBlurDir: WebGLUniformLocation;
  private uCompositeCam: WebGLUniformLocation;
  private uCompositeMapSize: WebGLUniformLocation;
  private uGlowColor: WebGLUniformLocation;
  private uIntensity: WebGLUniformLocation;
  private uEdge: WebGLUniformLocation | null;
  private uInside: WebGLUniformLocation | null;

  // Lava lights (settings.lights only).
  private lights: LavaLightSettings | null;
  private centreTex: WebGLTexture | null = null;
  private uLod: WebGLUniformLocation | null = null;
  private uWideLod: WebGLUniformLocation | null = null;
  private uPhase: WebGLUniformLocation | null = null;
  private uHeadWidth: WebGLUniformLocation | null = null;
  private uTrailLength: WebGLUniformLocation | null = null;
  private uLightAlpha: WebGLUniformLocation | null = null;
  private uNear: WebGLUniformLocation | null = null;
  private mipmapped = false;
  private highlighted: number[] = []; // smallIDs in the current set
  private isHighlighted = new Uint8Array(SET_TEX_WIDTH); // 1 per smallID in it
  // Lava: the set as uploaded, class + 1 per highlighted smallID.
  private classSet = new Uint8Array(SET_TEX_WIDTH);
  // Per smallID: eased centre (x, y) and target (x, y); NaN = none yet.
  private centres = new Map<number, Float32Array>();
  private centrePixel = new Float32Array(4);
  private lightPhase = 0;

  private setTex: WebGLTexture;
  private targetA: RenderTarget;
  private targetB: RenderTarget;
  private mapVao: WebGLVertexArrayObject;
  private quadVao: WebGLVertexArrayObject;

  private active = false;
  private dirty = false; // aura needs rebuilding (set changed)
  private builtBlurPasses = 0; // blur passes the cached aura was built with
  private animTime = 0;
  private lastTime = 0;

  constructor(
    gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    tileTex: WebGLTexture,
    settings: GlowSettings,
  ) {
    this.gl = gl;
    this.settings = settings;
    this.mapW = mapW;
    this.mapH = mapH;
    this.tileTex = tileTex;
    const tileScale = Math.max(
      1,
      Math.min(4, (settings.tileScale ?? DEFAULT_BLOOM_TILE_SCALE) | 0),
    );

    this.extractProg = createProgram(
      gl,
      fullscreenNoUvVertSrc,
      shaderSrc(extractFragSrc, {
        ...TILE_DEFINES,
        TILE_SCALE: tileScale,
        // The lava pass: one mask channel per owner class (see update).
        ...(settings.lights ? { OWNER_CLASSES: 1 } : {}),
      }),
      "SmallPlayerGlowPass.extractProg",
    );
    this.uExtractMapSize = gl.getUniformLocation(this.extractProg, "uMapSize")!;
    gl.useProgram(this.extractProg);
    gl.uniform1i(gl.getUniformLocation(this.extractProg, "uTileTex"), 0);
    gl.uniform1i(gl.getUniformLocation(this.extractProg, "uHighlightSet"), 1);

    this.blurProg = createProgram(
      gl,
      fullscreenVertSrc,
      blurFragSrc,
      "SmallPlayerGlowPass.blurProg",
    );
    this.uBlurDir = gl.getUniformLocation(this.blurProg, "uDir")!;
    gl.useProgram(this.blurProg);
    gl.uniform1i(gl.getUniformLocation(this.blurProg, "uTex"), 0);

    this.lights = settings.lights ?? null;
    this.compositeProg = createProgram(
      gl,
      compositeVertSrc,
      this.lights !== null
        ? shaderSrc(lavaFragSrc, TILE_DEFINES)
        : compositeFragSrc,
      "SmallPlayerGlowPass.compositeProg",
    );
    this.uCompositeCam = gl.getUniformLocation(this.compositeProg, "uCamera")!;
    this.uCompositeMapSize = gl.getUniformLocation(
      this.compositeProg,
      "uMapSize",
    )!;
    this.uGlowColor = gl.getUniformLocation(this.compositeProg, "uGlowColor")!;
    this.uIntensity = gl.getUniformLocation(this.compositeProg, "uIntensity")!;
    // Null in the lava shader, which has neither (it is always "inside").
    this.uEdge = gl.getUniformLocation(this.compositeProg, "uEdge");
    this.uInside = gl.getUniformLocation(this.compositeProg, "uInside");
    gl.useProgram(this.compositeProg);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, "uTex"), 0);
    if (this.lights !== null) {
      const p = this.compositeProg;
      gl.uniform1i(gl.getUniformLocation(p, "uTileTex"), 1);
      gl.uniform1i(gl.getUniformLocation(p, "uHighlightSet"), 2);
      gl.uniform1i(gl.getUniformLocation(p, "uCentres"), 3);
      this.uLod = gl.getUniformLocation(p, "uLod");
      this.uWideLod = gl.getUniformLocation(p, "uWideLod");
      this.uPhase = gl.getUniformLocation(p, "uPhase");
      this.uHeadWidth = gl.getUniformLocation(p, "uHeadWidth");
      this.uTrailLength = gl.getUniformLocation(p, "uTrailLength");
      this.uLightAlpha = gl.getUniformLocation(p, "uLightAlpha");
      this.uNear = gl.getUniformLocation(p, "uNear");
      this.centreTex = createTexture2D(gl, {
        width: SET_TEX_WIDTH,
        height: 1,
        internalFormat: gl.RGBA32F,
        format: gl.RGBA,
        type: gl.FLOAT,
        data: new Float32Array(SET_TEX_WIDTH * 4),
        filter: gl.NEAREST,
      });
    }

    this.setTex = createTexture2D(gl, {
      width: SET_TEX_WIDTH,
      height: 1,
      internalFormat: gl.R8UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_BYTE,
      data: null,
      filter: gl.NEAREST,
    });

    // ceil (not floor) so a partial tile block at the map's right/bottom edge
    // still gets a bloom cell — otherwise an edge player on a map whose size
    // isn't a multiple of the scale gets no glow.
    const bw = Math.max(1, Math.ceil(mapW / tileScale));
    const bh = Math.max(1, Math.ceil(mapH / tileScale));
    this.targetA = createRenderTarget(gl, bw, bh);
    this.targetB = createRenderTarget(gl, bw, bh);
    this.mapVao = createMapQuad(gl, mapW, mapH);
    this.quadVao = createFullscreenQuad(gl);
  }

  /**
   * Push the highlight set (1 byte per owner smallID, non-zero = highlighted),
   * or null to disable.
   */
  update(set: Uint8Array | null): void {
    if (set === null) {
      this.active = false;
      this.highlighted = [];
      this.isHighlighted.fill(0);
      this.centres.clear();
      return;
    }
    let upload = set;
    if (this.lights !== null) {
      const ids: number[] = [];
      const n = Math.min(set.length, SET_TEX_WIDTH);
      this.isHighlighted.fill(0);
      const classes = this.classSet;
      classes.fill(0);
      for (let i = 1; i < n; i++) {
        if (set[i] === 0) continue;
        // Class 1-4 by order in the set: players of different classes get
        // separate mask channels, so a border two of them share still
        // reads as a border (with 4 or fewer legendary players, always).
        classes[i] = (ids.length % OWNER_CLASSES) + 1;
        ids.push(i);
        this.isHighlighted[i] = 1;
      }
      this.highlighted = ids;
      upload = classes;
      // Forget the centres of players who left the set.
      for (const id of this.centres.keys())
        if (this.isHighlighted[id] === 0) this.centres.delete(id);
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.setTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      Math.min(upload.length, SET_TEX_WIDTH),
      1,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      upload,
    );
    this.active = true;
    this.dirty = true;
  }

  /**
   * The centre a highlighted player's lava lights circle (its name location,
   * tile coords; size 0 = none yet). Ignored for other players and without
   * `lights`. The lights ease towards a moved centre instead of jumping.
   */
  setCentre(smallID: number, x: number, y: number, size: number): void {
    if (
      this.lights === null ||
      smallID <= 0 ||
      smallID >= SET_TEX_WIDTH ||
      this.isHighlighted[smallID] === 0
    ) {
      return;
    }
    if (!(size > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    let c = this.centres.get(smallID);
    if (c === undefined) {
      c = new Float32Array([x, y, x, y]); // snap on first sight
      this.centres.set(smallID, c);
    }
    c[2] = x;
    c[3] = y;
  }

  // Ease each highlighted player's centre towards its target and upload it.
  private uploadCentres(dtMs: number): void {
    const gl = this.gl;
    const k = 1 - Math.exp(-dtMs / CENTRE_EASE_MS);
    const px = this.centrePixel;
    gl.bindTexture(gl.TEXTURE_2D, this.centreTex);
    for (const id of this.highlighted) {
      const c = this.centres.get(id);
      if (c === undefined) {
        px.fill(0); // no centre: the shader falls back to diagonal sweeps
      } else {
        c[0] += (c[2] - c[0]) * k;
        c[1] += (c[3] - c[1]) * k;
        px[0] = c[0];
        px[1] = c[1];
        px[2] = 0;
        px[3] = 1;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, id, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
    }
  }

  // One separable-blur axis: sample `src`, write the blurred result into `dst`.
  private blurAxis(
    src: RenderTarget,
    dst: RenderTarget,
    dx: number,
    dy: number,
  ): void {
    const gl = this.gl;
    toTarget(gl, dst, () => {
      gl.uniform2f(this.uBlurDir, dx, dy);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    });
  }

  /**
   * `zoom` (screen pixels per tile) keeps the lava band a few pixels wide when
   * zoomed out; the plain glow ignores it.
   */
  draw(cameraMatrix: Float32Array, zoom = 1): void {
    // Strength is a graphics override read from the live settings slice each
    // frame (not tick-gated), so a slider change is live even while the sim is
    // paused (e.g. the graphics settings modal is open). Clamped to 1 so a
    // value persisted from the old 500% range can't over-brighten.
    const strength = Math.min(1, this.settings.strength);
    if (!this.active || strength <= 0) return;

    const gl = this.gl;
    const s = this.settings;
    const canvas = gl.canvas as HTMLCanvasElement;
    const a = this.targetA;
    const b = this.targetB;

    const now = performance.now();
    // Clamp the delta so a long gap (grace period, or a backgrounded tab
    // pausing rAF) doesn't leap the pulse to a random phase on resume.
    const dt = this.lastTime > 0 ? Math.min(now - this.lastTime, 100) : 0;
    this.animTime += dt * s.pulseSpeed;
    this.lastTime = now;
    const floor = Math.min(1, Math.max(0, s.pulseFloor ?? 0));
    const pulse = floor + (1 - floor) * (0.5 + 0.5 * Math.sin(this.animTime));
    const passes = Math.max(1, Math.min(8, (s.blurPasses ?? 1) | 0));
    // A live blur change (the effects tier) rebuilds the aura.
    if (passes !== this.builtBlurPasses) this.dirty = true;

    // Rebuild the blurred aura only when the set changed (~1/s); its inputs
    // don't move faster than that. The composite below still runs every frame.
    if (this.dirty) {
      gl.disable(gl.BLEND);

      // Extract the small-player mask at sub-tile resolution.
      gl.useProgram(this.extractProg);
      gl.uniform2f(this.uExtractMapSize, this.mapW, this.mapH);
      toTarget(gl, a, () => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.tileTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.setTex);
        gl.bindVertexArray(this.quadVao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      });

      // Separable blur: horizontal A->B, then vertical B->A.
      gl.useProgram(this.blurProg);
      gl.activeTexture(gl.TEXTURE0);
      this.builtBlurPasses = passes;
      for (let i = 0; i < passes; i++) {
        this.blurAxis(a, b, 1 / a.w, 0); // horizontal A->B
        this.blurAxis(b, a, 0, 1 / b.h); // vertical B->A
      }
      if (this.lights !== null) {
        // Mips of the blurred mask: a coarser level puts the border band
        // further inside, which keeps it visible when zoomed out.
        gl.bindTexture(gl.TEXTURE_2D, a.tex);
        gl.generateMipmap(gl.TEXTURE_2D);
        if (!this.mipmapped) {
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            gl.LINEAR_MIPMAP_LINEAR,
          );
          this.mipmapped = true;
        }
      }
      this.dirty = false;
    }

    // Composite the cached aura over the map every frame. Premultiplied-over
    // (not pure additive) so the glow keeps its color over bright terrain
    // instead of washing out to white.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    toScreen(gl, canvas.width, canvas.height, () => {
      gl.useProgram(this.compositeProg);
      gl.uniformMatrix3fv(this.uCompositeCam, false, cameraMatrix);
      gl.uniform2f(this.uCompositeMapSize, this.mapW, this.mapH);
      gl.uniform3fv(this.uGlowColor, s.color);
      // Strength fades the glow linearly: 1 = the aura's full alpha, 0.1 =
      // barely visible.
      gl.uniform1f(this.uIntensity, s.alpha * pulse * strength);
      gl.uniform1f(this.uEdge, Math.min(1, Math.max(0, s.edge ?? 0)));
      gl.uniform1f(this.uInside, s.inside ? 1 : 0);
      if (this.lights !== null) this.bindLights(dt, zoom, strength);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a.tex);
      gl.bindVertexArray(this.mapVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    });
    gl.bindVertexArray(null);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); // restore overlay default
  }

  // Lava-shader uniforms and textures (units 1-3; the caller binds unit 0).
  private bindLights(dt: number, zoom: number, strength: number): void {
    const gl = this.gl;
    const l = this.lights!;
    const z = Math.max(1e-3, zoom);
    if (this.settings.lightsOn === false) {
      // The border glow only: the shader skips everything else on
      // uLightAlpha 0, so the lights' uniforms and centres are left as they
      // are.
      gl.uniform1f(this.uLod, lavaLod(l.minBandPx, z));
      gl.uniform1f(this.uLightAlpha, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.tileTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.setTex);
      // Still bound: WebGL checks every sampler's texture on each draw, even
      // one the shader's branch never reads.
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.centreTex);
      return;
    }
    this.lightPhase = (this.lightPhase + (dt / 1000) * l.speed) % (2 * Math.PI);
    this.uploadCentres(dt);
    // 1 zoomed in (the full white-hot heads), 0 zoomed out: there a head
    // would cover a whole region of the map, so it shrinks towards the
    // border band, dims and stays orange instead of blooming white.
    const near = lavaNearness(z);
    const headPx = l.minBandPx + (l.headBandPx - l.minBandPx) * near;
    gl.uniform1f(this.uLod, lavaLod(l.minBandPx, z));
    gl.uniform1f(this.uWideLod, lavaLod(Math.max(l.minBandPx, headPx), z));
    gl.uniform1f(this.uNear, near);
    gl.uniform1f(this.uPhase, this.lightPhase);
    gl.uniform1f(this.uHeadWidth, Math.max(0.01, l.headWidth));
    gl.uniform1f(this.uTrailLength, Math.max(0.01, l.trailLength));
    gl.uniform1f(
      this.uLightAlpha,
      Math.min(1, l.alpha) * strength * (0.55 + 0.45 * near),
    );
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tileTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.setTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.centreTex);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.extractProg);
    gl.deleteProgram(this.blurProg);
    gl.deleteProgram(this.compositeProg);
    gl.deleteTexture(this.setTex);
    if (this.centreTex !== null) gl.deleteTexture(this.centreTex);
    gl.deleteTexture(this.targetA.tex);
    gl.deleteTexture(this.targetB.tex);
    gl.deleteFramebuffer(this.targetA.fbo);
    gl.deleteFramebuffer(this.targetB.fbo);
    gl.deleteVertexArray(this.mapVao);
    gl.deleteVertexArray(this.quadVao);
    // tileTex owned by GPUResources
  }
}
