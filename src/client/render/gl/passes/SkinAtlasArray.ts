/**
 * SkinAtlasArray — fixed-size TEXTURE_2D_ARRAY of territory skin PNGs.
 *
 * The player set is locked at game start, so the unique skin URL count is
 * known up front. The atlas allocates exactly that many `SKIN_DIM × SKIN_DIM`
 * layers once and never resizes. Each layer is filled in asynchronously as
 * its PNG decodes; `onLayerReady(url, layer)` fires per layer so callers can
 * patch their per-player layer table.
 *
 * If `urls` is empty the atlas binds a 1×1×1 placeholder so the shader's
 * `uSkinAtlas` sampler still has something to read from (the shader's
 * skinLayer table will be all zeros, so it never actually samples).
 *
 * Sampler wrap is CLAMP_TO_EDGE. A player's skin is drawn in one of two modes
 * (the G byte of the renderer's per-player skin table):
 *  - SKIN_MODE_STAMP (catalog skins): 1 image px = 1 tile, a single stamp
 *    centered at the anchor; UVs outside [0,1] are transparent.
 *  - SKIN_MODE_TILED (dev battle-pass test skins): the image is a seamless
 *    texture repeated over the whole territory at SKIN_PX_PER_TILE image px
 *    per tile, sampled from the continuous world position. The shader wraps
 *    with fract() and passes the unwrapped gradients (textureGrad), so the
 *    mip level stays continuous across the wrap and there is no seam.
 *  - SKIN_MODE_MOLTEN (the legendary): tiled, plus the molten treatment.
 */

/** Per-side dimension for every atlas layer. Larger images are downscaled. */
const SKIN_DIM = 1024;

/** Skin table mode: one 1 px = 1 tile stamp around the spawn (catalog skins). */
export const SKIN_MODE_STAMP = 0;
/** Skin table mode: seamless repeat over the whole territory (test skins). */
export const SKIN_MODE_TILED = 1;
/**
 * Skin table mode: tiled, drawn as molten rock (the legendary skin): the
 * plates turn to dark basalt tinted with the player's colour, and the lava
 * veins flicker like embers (territory.frag.glsl).
 */
export const SKIN_MODE_MOLTEN = 2;

export class SkinAtlasArray {
  private gl: WebGL2RenderingContext;
  private tex: WebGLTexture;
  /** url → layer index. Layers are assigned in iteration order at construction. */
  private layers = new Map<string, number>();
  private onLayerReady: (url: string, layer: number) => void;
  private disposed = false;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  /**
   * @param urls Unique skin URLs needed for this game. If empty, the atlas is
   *   a 1×1×1 placeholder. Order determines layer assignment.
   */
  constructor(
    gl: WebGL2RenderingContext,
    urls: readonly string[],
    onLayerReady: (url: string, layer: number) => void,
  ) {
    this.gl = gl;
    this.onLayerReady = onLayerReady;

    if (urls.length === 0) {
      this.tex = this.makeTex(1, 1, 1);
      return;
    }

    this.tex = this.makeTex(SKIN_DIM, SKIN_DIM, urls.length);
    urls.forEach((url, layer) => {
      this.layers.set(url, layer);
      this.load(url, layer);
    });
  }

  get texture(): WebGLTexture {
    return this.tex;
  }

  /** Layer index for a URL, or -1 if this URL wasn't registered at construction. */
  getLayer(url: string): number {
    return this.layers.get(url) ?? -1;
  }

  private load(url: string, layer: number): void {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (this.disposed) return;
      if (this.uploadImage(img, layer)) this.onLayerReady(url, layer);
    };
    img.onerror = () => {
      console.warn("Skin image failed to load:", url);
    };
    img.src = url;
  }

  /**
   * Draw image centered in a SKIN_DIM×SKIN_DIM canvas, downscale if larger,
   * keep native size if smaller. The shader samples cell-center as the spawn
   * anchor (UV 0.5), so centering keeps the image aligned with the spawn tile.
   */
  private uploadImage(img: HTMLImageElement, layer: number): boolean {
    if (!this.ctx) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = this.canvas.height = SKIN_DIM;
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: false });
      if (!this.ctx) return ((this.canvas = null), false);
    }
    this.ctx.clearRect(0, 0, SKIN_DIM, SKIN_DIM);
    const scale = Math.min(
      1,
      SKIN_DIM / img.naturalWidth,
      SKIN_DIM / img.naturalHeight,
    );
    const drawW = (img.naturalWidth * scale) | 0;
    const drawH = (img.naturalHeight * scale) | 0;
    const offX = ((SKIN_DIM - drawW) / 2) | 0;
    const offY = ((SKIN_DIM - drawH) / 2) | 0;
    this.ctx.drawImage(img, offX, offY, drawW, drawH);

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      layer,
      SKIN_DIM,
      SKIN_DIM,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.canvas!,
    );
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    return true;
  }

  private makeTex(w: number, h: number, layerCount: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(
      gl.TEXTURE_2D_ARRAY,
      mipLevels(w, h),
      gl.RGBA8,
      w,
      h,
      layerCount,
    );
    gl.texParameteri(
      gl.TEXTURE_2D_ARRAY,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  dispose(): void {
    this.disposed = true;
    this.gl.deleteTexture(this.tex);
    this.layers.clear();
    this.canvas = this.ctx = null;
  }
}

function mipLevels(w: number, h: number): number {
  return Math.floor(Math.log2(Math.max(w, h))) + 1;
}
