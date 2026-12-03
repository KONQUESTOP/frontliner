// Draws the nukes' 3D arcs over the globe (GlobeArcs builds the triangles
// in device pixels each frame; there are only ever a few hundred).

import { createProgram } from "../gl/utils/GlUtils";
import { FLOATS_PER_VERTEX } from "./GlobeArcs";

const VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aShape;
layout(location = 2) in vec4 aColor;
uniform vec2 uViewport;
out vec2 vShape;
out vec4 vColor;
void main() {
  vShape = aShape;
  vColor = aColor;
  vec2 clip = aPos / uViewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vShape;
in vec4 vColor;
out vec4 outColor;
void main() {
  // Soft everywhere: brightest along a line's middle or a dot's centre.
  float d2 = min(dot(vShape, vShape), 1.0);
  float f = (1.0 - d2) * (1.0 - d2);
  float a = vColor.a * f;
  outColor = vec4(vColor.rgb * a, a);
}`;

export class GlobeArcPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buf: WebGLBuffer;
  private readonly uViewport: WebGLUniformLocation | null;
  private capacity = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, "GlobeArcPass");
    this.uViewport = gl.getUniformLocation(this.program, "uViewport");
    this.vao = gl.createVertexArray()!;
    this.buf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    const stride = FLOATS_PER_VERTEX * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Draws `count` vertices of `data` over the bound framebuffer. */
  draw(
    data: Float32Array,
    count: number,
    viewportW: number,
    viewportH: number,
  ): void {
    if (count === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform2f(this.uViewport, viewportW, viewportH);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    const floats = count * FLOATS_PER_VERTEX;
    if (floats > this.capacity) {
      this.capacity = data.length;
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, floats);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.enable(gl.BLEND);
    // Premultiplied: low-alpha glows add light, solid parts cover.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.buf);
  }
}
