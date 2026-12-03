// Types shared by the globe module and the renderer. The renderer imports
// these with `import type` only, so the globe code stays in its own lazy
// chunk and the 2D game never loads it.

import type { NukeTrajectoryData, UnitState } from "../types";

/** What the renderer needs each frame to draw the globe (device pixels). */
export interface GlobeRenderState {
  /** World -> view rotation, row-major (GlobeMath.Rot). */
  rot: readonly number[];
  /** Globe radius, device pixels. */
  radius: number;
  /** Globe centre, device pixels from the canvas's top-left. */
  cx: number;
  cy: number;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
  /**
   * The map area (tiles) visible on screen, for the sharp close-up texture;
   * null when the whole globe shows. x may run past the map's edges on one
   * side (unwrapped around the centre), or span the whole width when a pole
   * is in view; the renderer clamps it.
   */
  detail: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface GlobePassLike {
  /**
   * Draws the globe onto the bound framebuffer (the screen), sampling the
   * whole map pre-rendered into `mapTex`.
   */
  draw(
    mapTex: WebGLTexture,
    state: GlobeRenderState,
    viewportW: number,
    viewportH: number,
    detail: GlobeDetail | null,
  ): void;
  /**
   * The units, each simulation tick: nukes in flight get a 3D arc above
   * the globe (and the renderer leaves them out of the flat map texture).
   */
  updateUnits(units: ReadonlyMap<number, UnitState>, gameTick: number): void;
  /** The local player and their allies, to colour the arcs. */
  setRelations(localPlayerID: number, friendly: ReadonlySet<number>): void;
  /** The aimed nuke's path while one is being placed, or null. */
  setNukeTrajectory(data: NukeTrajectoryData | null): void;
  dispose(): void;
}

/** A sharper texture of just the visible part of the map. */
export interface GlobeDetail {
  tex: WebGLTexture;
  /** The map area it holds, in tiles: x0, y0, width, height. */
  rect: Float32Array;
}

export type GlobePassFactory = (gl: WebGL2RenderingContext) => GlobePassLike;
