#version 300 es
precision highp float;
precision highp usampler2D;

// The legendary (lava) border: a subtle molten glow on a band just inside the
// territory border, plus two bright lights that travel around that border on
// opposite sides, each dragging a cooling comet trail behind it.
// Each light burns on two bands: the thin one hugging the border (the glow's)
// and a deeper one from a coarser mip, so a head reads as a blob of light
// spilling a little into the territory, not a hairline.
//
// Clipped to the legendary player's own tiles (exact, per tile), so nothing is
// drawn over neighbours or their labels. The band comes from the blurred
// ownership mask (~0.5 on the border, 1 deep inside), sampled at a mip level
// picked from the zoom so it stays a few screen pixels wide when zoomed out.
// The mask has one channel per owner class (extract.frag.glsl,
// OWNER_CLASSES); each player reads its own class's channel, so a border
// shared with another legendary player of a different class still burns.
//
// The lights are a function of the angle around the player's centre (its name
// location): brightness peaks at theta = uPhase and uPhase + PI. Behind each
// head the brightness falls off slowly (the trail), ahead of it sharply.
// OWNER_MASK is injected.

uniform sampler2D uTex;           // blurred ownership mask (mipmapped)
uniform usampler2D uTileTex;      // R16UI tile state (owner in low bits)
uniform usampler2D uHighlightSet; // R8UI, 1px per owner: class + 1 (1-4), 0 = not
uniform sampler2D uCentres;       // RGBA32F, 1px per owner: x, y, -, valid
uniform vec2 uMapSize;
uniform vec3 uGlowColor;
uniform float uIntensity;  // base glow alpha * breathing pulse
uniform float uLod;        // mask mip level (0 zoomed in, higher zoomed out)
uniform float uWideLod;    // coarser mip: the deeper band the light heads fill
uniform float uPhase;      // angle of the first light head (radians)
uniform float uHeadWidth;  // angular half-width of a light head (radians)
uniform float uTrailLength; // angular e-folding length of the trail (radians)
uniform float uLightAlpha; // peak opacity of a light head
uniform float uNear;       // 1 zoomed in, 0 zoomed out: caps the heat and glow
in vec2 vUV;
out vec4 fragColor;

const float PI = 3.14159265;

// Cooling lava: deep red (cold, faint) -> red -> orange -> yellow -> white-hot.
vec3 lava(float t) {
  vec3 c = mix(vec3(0.42, 0.02, 0.0), vec3(0.86, 0.10, 0.0), smoothstep(0.0, 0.25, t));
  c = mix(c, vec3(1.0, 0.42, 0.03), smoothstep(0.2, 0.5, t));
  c = mix(c, vec3(1.0, 0.80, 0.22), smoothstep(0.5, 0.8, t));
  return mix(c, vec3(1.0, 0.97, 0.82), smoothstep(0.82, 1.0, t));
}

void main() {
  vec2 tile = vUV * uMapSize;
  ivec2 tc = ivec2(floor(tile));
  if (tc.x < 0 || tc.y < 0 || tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y))
    discard;

  // Lights off (low effects, uLightAlpha 0): only the calm border glow. A
  // uniform branch, so every fragment takes the same side. The blurred mask
  // is read first: where no class is mid-band (every channel empty, or deep
  // inside: e = 0), nothing can be drawn, so most of the screen is dropped on
  // one fetch, before the tile and set lookups.
  bool glowOnly = uLightAlpha <= 0.0;
  vec4 m = textureLod(uTex, vUV, uLod);
  if (glowOnly) {
    vec4 flat_ = vec4(lessThanEqual(m, vec4(0.0))) +
                 vec4(greaterThanEqual(m, vec4(0.985)));
    if (all(greaterThan(flat_, vec4(0.0)))) discard;
  }

  uint owner = texelFetch(uTileTex, tc, 0).r & uint(OWNER_MASK);
  if (owner == 0u) discard;
  uint cls = texelFetch(uHighlightSet, ivec2(int(owner), 0), 0).r;
  if (cls == 0u) discard;
  vec4 sel = vec4(equal(uvec4(cls - 1u), uvec4(0u, 1u, 2u, 3u)));

  // 1 on the border, falling to 0 a few tiles (or, zoomed out, a few screen
  // pixels) inside it. A territory too small to have an interior is all band.
  // (The outermost owned tile reads ~0.65, so it maps to ~1.)
  float g = dot(m, sel);
  float e = 1.0 - smoothstep(0.6, 0.985, g);

  // Subtle molten glow along the whole border.
  float glowA = clamp(e * uIntensity, 0.0, 1.0);

  // Lights off: none of the lights' extra fetches and maths.
  if (glowOnly) {
    if (e <= 0.0) discard;
    fragColor = vec4(uGlowColor * glowA, glowA);
    return;
  }

  float gw = dot(textureLod(uTex, vUV, uWideLod), sel);
  float ew = 1.0 - smoothstep(0.55, 0.99, gw);
  if (e <= 0.0 && ew <= 0.0) discard;

  // Angle around the territory's centre. Without a centre yet (the first
  // ticks after spawning), sweep diagonal bands instead so the lights still
  // move.
  vec4 c = texelFetch(uCentres, ivec2(int(owner), 0), 0);
  float theta = c.w > 0.5 ? atan(tile.y - c.y, tile.x - c.x)
                          : (tile.x + tile.y) * 0.05;
  // Two heads PI apart: the distance behind the head that last passed this
  // point, and ahead to the one coming next.
  float behind = mod(uPhase - theta, PI);
  float ahead = PI - behind;
  float hb = behind / uHeadWidth;
  float ha = ahead / (0.45 * uHeadWidth);
  float head = exp(-hb * hb) + exp(-ha * ha);
  float trail = exp(-behind / uTrailLength);
  float heat = clamp(head + 0.85 * trail, 0.0, 1.0);

  // The hot head spreads into the deep band; the trail hugs the border with
  // only a faint halo, and cools (redder) as it fades.
  float h = clamp(head, 0.0, 1.0);
  float band = clamp(max(e, ew * mix(0.55, 1.0, h)), 0.0, 1.0);
  float lightA = clamp(heat * band * uLightAlpha, 0.0, 1.0);
  // Zoomed out the heads stay orange (never white-hot) so they don't bloom.
  vec3 light = lava(heat * mix(0.6, 1.0, max(e, h)) * mix(0.72, 1.0, uNear));

  // Premultiplied over, with a little extra colour on the light (rgb above
  // alpha reads as additive) so the heads burn over any skin.
  vec3 rgb = uGlowColor * glowA * (1.0 - lightA) +
             light * lightA * mix(1.0, 1.2 + 0.6 * h, uNear);
  float a = glowA + lightA - glowA * lightA;
  fragColor = vec4(rgb, a);
}
