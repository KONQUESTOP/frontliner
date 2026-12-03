// Draws the globe: one fullscreen quad whose fragment shader ray-casts an
// orthographic sphere and samples the whole map, pre-rendered by GPURenderer
// into a texture (see GPURenderer.renderGlobeFrame); then the nukes' arcs
// above it (GlobeArcs).

import fullscreenVertSrc from "../gl/shaders/shared/fullscreen.vert.glsl?raw";
import { createFullscreenQuad, createProgram } from "../gl/utils/GlUtils";
import type { NukeTrajectoryData, UnitState } from "../types";
import { GlobeArcPass } from "./GlobeArcPass";
import {
  ArcGeometry,
  buildFlightArcs,
  buildPreviewArc,
  NukeTracker,
} from "./GlobeArcs";
import { type GlobeView, LAT_SPAN, LAT_TOP, LON0, type Rot } from "./GlobeMath";
import type {
  GlobeDetail,
  GlobePassFactory,
  GlobePassLike,
  GlobeRenderState,
} from "./GlobeTypes";
import globeFragSrc from "./shaders/globe.frag.glsl?raw";

export class GlobePass implements GlobePassLike {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly uRot: WebGLUniformLocation | null;
  private readonly uRadius: WebGLUniformLocation | null;
  private readonly uCenterPx: WebGLUniformLocation | null;
  private readonly uViewport: WebGLUniformLocation | null;
  private readonly uDetailRect: WebGLUniformLocation | null;
  private readonly uDetailOn: WebGLUniformLocation | null;
  private readonly seamTex: WebGLTexture;
  private readonly arcPass: GlobeArcPass;
  private readonly tracker: NukeTracker;
  private readonly arcs = new ArcGeometry();
  private trajectory: NukeTrajectoryData | null = null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly mapW: number,
    private readonly mapH: number,
    /** seamWidths(): [left, right] frame tiles per row. */
    seam: Uint8Array,
    /** poleFrameRows(): frame rows along the top and bottom edges. */
    poleFrame: { top: number; bottom: number },
  ) {
    this.program = createProgram(
      gl,
      fullscreenVertSrc,
      globeFragSrc,
      "GlobePass",
    );
    this.vao = createFullscreenQuad(gl);
    const u = (name: string) => gl.getUniformLocation(this.program, name);
    this.uRot = u("uRot");
    this.uRadius = u("uRadius");
    this.uCenterPx = u("uCenterPx");
    this.uViewport = u("uViewport");
    this.uDetailRect = u("uDetailRect");
    this.uDetailOn = u("uDetailOn");
    gl.useProgram(this.program);
    gl.uniform1i(u("uMapTex"), 0);
    gl.uniform1i(u("uSeam"), 1);
    gl.uniform1i(u("uDetailTex"), 2);
    gl.uniform2f(u("uMapSize"), mapW, mapH);
    gl.uniform3f(u("uMapConst"), LON0, LAT_TOP, LAT_SPAN);
    gl.uniform2f(u("uPoleFrame"), poleFrame.top, poleFrame.bottom);

    // One texel per map row: R = left frame width, G = right (in tiles).
    this.seamTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.seamTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8UI,
      1,
      mapH,
      0,
      gl.RG_INTEGER,
      gl.UNSIGNED_BYTE,
      seam,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.arcPass = new GlobeArcPass(gl);
    this.tracker = new NukeTracker(mapW, mapH);
  }

  updateUnits(units: ReadonlyMap<number, UnitState>, gameTick: number): void {
    this.tracker.update(units, performance.now(), gameTick);
  }

  setRelations(localPlayerID: number, friendly: ReadonlySet<number>): void {
    this.tracker.setRelations(localPlayerID, friendly);
  }

  setNukeTrajectory(data: NukeTrajectoryData | null): void {
    this.trajectory = data;
  }

  draw(
    mapTex: WebGLTexture,
    s: GlobeRenderState,
    viewportW: number,
    viewportH: number,
    detail: GlobeDetail | null,
  ): void {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);
    // GLSL reads it column-major: uploaded as is it is rotᵀ (view -> world).
    gl.uniformMatrix3fv(this.uRot, false, s.rot as number[]);
    gl.uniform1f(this.uRadius, Math.max(1, s.radius));
    gl.uniform2f(this.uCenterPx, s.cx, s.cy);
    gl.uniform2f(this.uViewport, viewportW, viewportH);
    gl.uniform1f(this.uDetailOn, detail === null ? 0 : 1);
    if (detail !== null) gl.uniform4fv(this.uDetailRect, detail.rect);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mapTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.seamTex);
    // Unit 2 always holds a texture: the map again when there's no detail.
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, detail?.tex ?? mapTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    this.drawArcs(s, viewportW, viewportH);
  }

  private drawArcs(s: GlobeRenderState, vw: number, vh: number): void {
    if (this.tracker.size === 0 && this.trajectory === null) return;
    const view: GlobeView = {
      rot: s.rot as Rot,
      radius: Math.max(1, s.radius),
      cx: s.cx,
      cy: s.cy,
      mapW: this.mapW,
      mapH: this.mapH,
    };
    this.arcs.reset();
    buildFlightArcs(
      this.arcs,
      view,
      this.tracker.arcs(performance.now()),
      s.pixelRatio,
    );
    if (this.trajectory !== null) {
      buildPreviewArc(this.arcs, view, this.trajectory, s.pixelRatio);
    }
    this.arcPass.draw(this.arcs.data, this.arcs.count, vw, vh);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteTexture(this.seamTex);
    this.arcPass.dispose();
  }
}

/** A GlobePassFactory for a map of this size and frame (seamWidths()). */
export function globePassFactory(
  mapW: number,
  mapH: number,
  seam: Uint8Array,
  poleFrame: { top: number; bottom: number },
): GlobePassFactory {
  return (gl) => new GlobePass(gl, mapW, mapH, seam, poleFrame);
}
