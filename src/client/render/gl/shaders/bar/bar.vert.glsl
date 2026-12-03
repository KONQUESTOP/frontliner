#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;        // unit quad [0,1]x[0,1]
layout(location = 1) in vec3 aInstData;   // x, y, progress

uniform mat3 uCamera;
uniform vec2 uBarSize;     // (width, height) in world tiles
uniform vec2 uBarOffset;   // offset from unit center in tiles
uniform float uSolid;      // 1.0 = veterancy pip mode (aInstData.z is a stack slot)
uniform float uPipStride;  // vertical spacing between stacked pips, in tiles

out vec2 vLocalPos;        // [0, barWidth] x [0, barHeight]
flat out float vProgress;

// On the 3D globe's map texture (uCamera[0][2] = 1 / map height; always 0
// for the flat map), widen around the anchor by 1/cos(latitude): the globe
// narrows the map east-west towards the poles, and this keeps the shape.
vec2 globeWiden(vec2 p, vec2 anchor) {
  float invH = uCamera[0][2];
  if (invH == 0.0) return p;
  float lat = radians(90.2 - 175.8 * anchor.y * invH);
  return vec2(anchor.x + (p.x - anchor.x) / max(cos(lat), 0.2), p.y);
}

void main() {
  float worldX = aInstData.x;
  float worldY = aInstData.y;
  vProgress = aInstData.z;

  vec2 center = vec2(worldX + 0.5, worldY + 0.5);
  vec2 offset = uBarOffset;
  // In pip mode each instance is one stacked rank bar; raise it by its slot.
  offset.y -= uSolid * aInstData.z * uPipStride;
  vec2 barOrigin = center + offset;
  vec2 worldPos = barOrigin + aPos * uBarSize;

  worldPos = globeWiden(worldPos, center);
  vec3 clip = uCamera * vec3(worldPos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);

  vLocalPos = aPos * uBarSize;
}
