#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec3 aInstPos;   // x, y, fxType
layout(location = 2) in vec2 aInstFlags; // frameIdx (uint8), alpha (uint8)
layout(location = 3) in vec4 aTintCore;  // bomb effect core rgb, a = tinted
layout(location = 4) in vec3 aTintRim;   // bomb effect rim rgb

uniform mat3 uCamera;
uniform vec4 uFxUV[FX_TYPE_COUNT];    // vTop, vSpan, uFrameSpan, 0
uniform vec4 uFxWorld[FX_TYPE_COUNT]; // worldW, worldH, 0, 0

out vec2  vAtlasUV;
flat out float vAlpha;
flat out vec4 vTintCore;
flat out vec3 vTintRim;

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
  int type = int(aInstPos.z + 0.5);
  float frameIdx = floor(aInstFlags.x + 0.5);
  float alpha = aInstFlags.y / 255.0;

  vec4 uv = uFxUV[type];
  vec4 world = uFxWorld[type];

  vec2 center = vec2(aInstPos.x + 0.5, aInstPos.y + 0.5);
  vec2 worldPos = center + (aPos - 0.5) * vec2(world.x, world.y);

  worldPos = globeWiden(worldPos, center);
  vec3 clip = uCamera * vec3(worldPos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);

  float u = (frameIdx + aPos.x) * uv.z;
  float v = uv.x + aPos.y * uv.y;
  vAtlasUV = vec2(u, v);
  vAlpha = alpha;
  vTintCore = aTintCore;
  vTintRim = aTintRim;
}
