#version 300 es
// The World map on an orthographic globe, ray-cast per pixel (no mesh): the
// map is an equirectangular projection, so wrapped by latitude and
// longitude it is the real Earth, every country its true shape. uRot turns
// it freely. Same algebra as GlobeMath.screenToLatLon, so what is drawn
// under a pixel is exactly the tile the game picks there.
precision highp float;

uniform sampler2D uMapTex;  // the whole map, pre-rendered (row 0 = south)
uniform highp usampler2D uSeam; // per map row: frame tiles at left, right
uniform vec2 uMapSize;      // tiles
uniform mat3 uRot;          // view -> world (rotᵀ)
uniform vec3 uMapConst;     // LON0, LAT_TOP, LAT_SPAN (degrees)
uniform vec2 uPoleFrame;    // frame rows along the top and bottom edges
uniform float uRadius;      // device px
uniform vec2 uCenterPx;     // device px from the top-left
uniform vec2 uViewport;     // device px
uniform sampler2D uDetailTex; // the visible area, sharper
uniform vec4 uDetailRect;   // its map area in tiles: x0, y0, w, h
uniform float uDetailOn;

out vec4 outColor;

const vec3 ATMOSPHERE = vec3(0.36, 0.62, 1.0);
const vec3 SUN = normalize(vec3(-0.55, 0.55, 0.65));

// The map at uv (x in [0,1) or the seam-continuous [-0.5,0.5)), from the
// sharp close-up texture where it covers, else the whole-map one.
vec3 sampleMap(vec2 uv, float v, vec2 gx, vec2 gy) {
  vec3 col = textureGrad(uMapTex, uv, gx, gy).rgb;
  if (uDetailOn > 0.5) {
    vec2 tile = vec2(fract(uv.x) * uMapSize.x, v * uMapSize.y);
    vec2 d = (tile - uDetailRect.xy) / uDetailRect.zw;
    // Feathered at its edge so the switch doesn't show.
    vec2 edge = min(d, 1.0 - d) / 0.03;
    float wgt = clamp(min(edge.x, edge.y), 0.0, 1.0);
    vec2 scaleUv = uMapSize / uDetailRect.zw;
    vec3 sharp = textureGrad(uDetailTex, vec2(d.x, 1.0 - d.y),
                             gx * scaleUv, gy * scaleUv).rgb;
    col = mix(col, sharp, wgt);
  }
  return col;
}


// --- Deep space behind the globe ------------------------------------------
// A sky all the way round (azimuth x elevation), seen through a camera that
// orbits with the globe: turning the globe east turns the sky the same way,
// and a full lap of the world is exactly one lap of the sky, so nothing
// jumps where the map wraps. Stars sit on a grid of cells whose count round
// the sky is a whole number (hashed modulo that), the Milky Way and nebulae
// use 3D noise on the view direction, and the galaxies have fixed places.
// Real star colours, a steep brightness falloff, dark dust lanes. Only
// computed off the disk.

const float TAU = 6.28318530718;
// Vertical field of view of the sky camera, radians.
const float SKY_FOV = 1.0;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
             u.y);
}

float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x);
  float b = mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x);
  float c = mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x);
  float d = mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise3(p);
    p = p.yzx * 2.03 + vec3(17.1, 3.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float wrapPi(float a) {
  return a - TAU * floor((a + 3.14159265) / TAU);
}

// Blackbody-ish tint: 0 = cool red-orange (M), 1 = hot blue-white (O/B).
vec3 starTint(float k) {
  vec3 cool = vec3(1.0, 0.72, 0.52);
  vec3 sun = vec3(1.0, 0.96, 0.9);
  vec3 hot = vec3(0.72, 0.82, 1.0);
  return k < 0.55 ? mix(cool, sun, k / 0.55) : mix(sun, hot, (k - 0.55) / 0.45);
}

// One layer of stars: `n` cells round the sky, `chance` of a star in each.
// `sky` is (azimuth, elevation) in radians, `pxAng` radians per pixel.
vec3 starLayer(vec2 sky, float n, float chance, float seed, float bright,
               float pxAng) {
  // Cells narrow towards the sky's poles: thin them out to match, and
  // measure distances on the sky, not on the grid.
  float ce = max(cos(sky.y), 0.05);
  chance *= ce;
  vec2 g = sky / TAU * n;
  vec2 id = floor(g);
  vec2 key = vec2(mod(id.x, n), id.y);
  if (hash12(key + seed) > chance) return vec3(0.0);
  vec2 at = id + hash22(key + seed * 1.37) * 0.8 + 0.1;
  vec2 d = (g - at) * (TAU / n) / pxAng; // pixels
  d.x *= ce;
  // Most stars are faint; a rare few are bright (a steep power law).
  float m = pow(hash12(key + seed * 2.91), 9.0);
  float lum = bright * (0.08 + 2.2 * m);
  float sigma = 0.55 + 1.1 * m;
  float core = exp(-dot(d, d) / (sigma * sigma));
  // The brightest get a faint diffraction cross and a soft bloom.
  float spikes = m > 0.35 ? (exp(-abs(d.x) * 1.6) * exp(-abs(d.y) * 0.12) +
                             exp(-abs(d.y) * 1.6) * exp(-abs(d.x) * 0.12)) *
                                0.18 * m
                          : 0.0;
  float bloom = exp(-length(d) / (2.5 + 5.0 * m)) * 0.12 * m;
  float twinkle = 0.85 + 0.15 * hash12(key + seed * 5.3);
  return starTint(hash12(key + seed * 7.7)) * lum * twinkle *
         (core + spikes + bloom);
}

// A distant galaxy, `q` pixels from its centre: `size` px across, tilted by
// `incl`, turned by `ang`; spiral arms when `arms` > 0, else elliptical.
vec3 galaxy(vec2 q, vec2 seed, float size, float ang, float incl, float arms,
            vec3 tint) {
  if (dot(q, q) > size * size * 4.0) return vec3(0.0);
  float ca = cos(ang);
  float sa = sin(ang);
  q = mat2(ca, -sa, sa, ca) * q;
  q.y /= incl;
  float rr = length(q) / size;
  float disk = exp(-rr * 4.2);
  float bulge = exp(-rr * rr * 60.0) * 1.6;
  float spiral = 1.0;
  if (arms > 0.0) {
    float th = atan(q.y, q.x);
    float w = th * 2.0 - log(rr + 0.02) * 3.4;
    spiral = 0.45 + 0.55 * pow(0.5 + 0.5 * cos(w), 3.0);
    // Dust along the inner edge of the arms, knots of young blue stars.
    spiral *= 1.0 - 0.35 * smoothstep(0.6, 1.0, 0.5 + 0.5 * cos(w + 0.9)) *
                        smoothstep(0.05, 0.3, rr);
    spiral += 0.6 * pow(vnoise(q * 0.9 + seed), 6.0) * smoothstep(0.08, 0.4, rr);
  }
  vec3 core = vec3(1.0, 0.88, 0.7);
  return mix(tint, core, exp(-rr * 6.0)) * (disk * spiral + bulge) * 0.42;
}

// A galaxy at sky position (az, el), radians; size in radians.
vec3 skyGalaxy(vec2 sky, float pxAng, float az, float el, float size,
               float ang, float incl, float arms, vec3 tint) {
  vec2 q = vec2(wrapPi(sky.x - az) * cos(el), sky.y - el) / pxAng;
  return galaxy(q, vec2(az, el) * 97.0, size / pxAng, ang, incl, arms, tint);
}

vec3 spaceBackground(vec2 frag) {
  float pxAng = SKY_FOV / uViewport.y;
  // The sky camera turns with the globe (the same rotation), so turning the
  // world any way turns the stars behind it smoothly, round and over.
  vec3 ray = normalize(vec3((frag.x - uViewport.x * 0.5) * pxAng,
                            -(frag.y - uViewport.y * 0.5) * pxAng, -1.0));
  vec3 dir = uRot * ray;
  vec2 sky = vec2(atan(dir.x, dir.z), asin(clamp(dir.y, -1.0, 1.0)));

  // Base: near-black with the faintest blue, darker towards the corners.
  vec2 sv = frag / uViewport - 0.5;
  vec3 col = mix(vec3(0.010, 0.014, 0.028), vec3(0.003, 0.004, 0.009),
                 clamp(length(sv) * 1.3, 0.0, 1.0));

  // The Milky Way: a band winding once round the sky, warmer and brighter
  // towards its core, broken up by dark dust lanes.
  float across = sky.y - 0.32 * sin(sky.x + 1.1);
  float width = 0.2 + 0.06 * sin(sky.x * 2.0);
  float band = exp(-across * across / (width * width));
  float glow = fbm3(dir * 3.0);
  float fine = fbm3(dir * 10.0 + 3.7);
  float dust = smoothstep(0.42, 0.78, fbm3(dir * 6.0 + vec3(5.2, 1.3, 2.9))) *
               exp(-across * across / (width * width * 0.25));
  float coreD = wrapPi(sky.x - 2.4);
  float coreGlow = exp(-coreD * coreD * 1.5);
  float mw = band * (0.35 + 0.65 * glow) * (0.6 + 0.4 * fine);
  mw *= 1.0 - 0.85 * dust;
  vec3 mwCol = mix(vec3(0.55, 0.62, 0.85), vec3(1.0, 0.86, 0.66),
                   coreGlow * band);
  col += mwCol * mw * (0.13 + 0.16 * coreGlow);

  // Faint emission nebulae: hydrogen red and oxygen teal, very low key.
  float neb = fbm3(dir * 2.2 + vec3(11.3, 4.1, 7.7));
  float neb2 = fbm3(dir * 3.1 + vec3(2.7, 19.4, 5.5));
  col += vec3(0.75, 0.16, 0.22) * smoothstep(0.55, 0.85, neb) * 0.035 *
         (0.4 + band);
  col += vec3(0.12, 0.55, 0.6) * smoothstep(0.6, 0.9, neb2) * 0.022;

  // Stars: sparse bright ones, a denser faint field, and the Milky Way's
  // crowd of tiny ones (more of them inside the band, fewer in its dust).
  // Cell counts round the sky are whole numbers: the sky wraps seamlessly.
  float crowd = band * (1.0 - 0.8 * dust);
  col += starLayer(sky, 120.0, 0.55, 1.0, 1.0, pxAng);
  col += starLayer(sky, 320.0, 0.45, 7.0, 0.55, pxAng);
  col += starLayer(sky, 840.0, 0.08 + 0.5 * crowd, 13.0, 0.35, pxAng);
  col += starLayer(sky, 1800.0, 0.6 * crowd, 29.0, 0.22, pxAng);

  // A few distant galaxies, spread round the sky.
  col += skyGalaxy(sky, pxAng, 0.9, 0.3, 0.085, 0.6, 0.36, 1.0,
                   vec3(0.62, 0.72, 1.0));
  col += skyGalaxy(sky, pxAng, -0.85, -0.22, 0.045, -1.1, 0.78, 1.0,
                   vec3(0.7, 0.78, 1.0));
  col += skyGalaxy(sky, pxAng, 2.3, -0.36, 0.022, 0.2, 0.55, 0.0,
                   vec3(1.0, 0.85, 0.7));
  col += skyGalaxy(sky, pxAng, -2.6, 0.12, 0.05, 2.0, 0.42, 1.0,
                   vec3(0.75, 0.8, 1.0));
  col += skyGalaxy(sky, pxAng, 3.05, 0.4, 0.016, 1.0, 0.3, 1.0,
                   vec3(0.75, 0.8, 1.0));

  return col;
}

// Map row v's real columns, as u bounds: past the frame at each end (the
// seam's frame is wide by the poles), with a margin for blurred lookups.
vec2 realColumns(float v) {
  int row = clamp(int(v * uMapSize.y), 0, int(uMapSize.y) - 1);
  uvec2 fr = texelFetch(uSeam, ivec2(0, row), 0).rg;
  return vec2((float(fr.r) + 12.0) / uMapSize.x,
              1.0 - (float(fr.g) + 12.0) / uMapSize.x);
}

// The colour of map row v averaged round the globe (real columns only).
vec3 rowAverage(float v) {
  vec2 cols = realColumns(v);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float u = mix(cols.x, cols.y, (float(i) + 0.5) / 8.0);
    c += textureLod(uMapTex, vec2(u, 1.0 - v), 4.0).rgb;
  }
  return c / 8.0;
}

// The brightest colour along map row v (real columns only): the ice
// sheet, by the south pole.
vec3 rowBrightest(float v) {
  vec2 cols = realColumns(v);
  vec3 best = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float u = mix(cols.x, cols.y, (float(i) + 0.5) / 12.0);
    vec3 c = textureLod(uMapTex, vec2(u, 1.0 - v), 3.0).rgb;
    if (dot(c, vec3(1.0)) > dot(best, vec3(1.0))) best = c;
  }
  return best;
}

// A pole's cap, `k` from its edge (0) to the pole (1), easing the map into
// one colour so no edge or streak shows where every longitude meets.
vec3 poleCap(vec3 col, vec3 capColor, float k) {
  return mix(col, capColor, smoothstep(0.0, 0.8, k));
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uViewport.y - gl_FragCoord.y);
  vec2 p = (frag - uCenterPx) / uRadius;
  p.y = -p.y;
  float r = length(p);

  float aa = max(fwidth(r), 1e-4);
  // No early return off the disk: the texture lookups below take
  // derivatives, which must stay defined for every pixel of a 2x2 quad.
  float coverage = clamp((1.0 - r) / aa + 0.5, 0.0, 1.0);

  // Space behind the globe (no derivatives inside, so it may branch), with
  // the atmosphere glowing just past the rim.
  vec3 back = vec3(0.0);
  if (coverage < 1.0) {
    float halo = r > 1.0 ? pow(clamp(1.0 - (r - 1.0) / 0.12, 0.0, 1.0), 2.0) : 0.0;
    back = spaceBackground(frag) * smoothstep(1.0, 1.06, r) +
           ATMOSPHERE * halo * 0.45;
  }

  float r2 = min(dot(p, p), 1.0);
  vec3 n = vec3(p, sqrt(1.0 - r2));
  vec3 w = uRot * n;
  float latDeg = degrees(asin(clamp(w.y, -1.0, 1.0)));
  float lonDeg = degrees(atan(w.x, w.z));

  // u wraps at the map's seam; pick whichever of two parameterisations is
  // continuous here so mip selection doesn't draw a line along the seam.
  float lonN = (lonDeg - uMapConst.x) / 360.0;
  float u1 = fract(lonN);
  float u2 = fract(lonN + 0.5) - 0.5;
  // Each derivative picks the continuous one itself, so pixels of one quad
  // that chose differently (with fine derivatives) still agree on them.
  float u1x = dFdx(u1);
  float u2x = dFdx(u2);
  float u1y = dFdy(u1);
  float u2y = dFdy(u2);
  float dux = abs(u1x) <= abs(u2x) ? u1x : u2x;
  float duy = abs(u1y) <= abs(u2y) ? u1y : u2y;
  float u = abs(u1x) + abs(u1y) <= abs(u2x) + abs(u2y) + 1e-6 ? u1 : u2;
  float vRaw = (uMapConst.y - latDeg) / uMapConst.z;

  // By the poles the map's edge rows are impassable frame, and past the
  // bottom edge (85.6°S) there is no map at all: each pole gets a cap in
  // the average colour of the real rows just inside, faded in from a few
  // rows before the frame so no edge or streak shows where every longitude
  // (and the seam's wide frame) meets.
  float vTop = (uPoleFrame.x + 1.0) / uMapSize.y;
  float vBottom = 1.0 - (uPoleFrame.y + 1.0) / uMapSize.y;
  float v = clamp(vRaw, vTop, vBottom);
  float edgeRows = 8.0 / uMapSize.y;
  float vPoleS = (uMapConst.y + 90.0) / uMapConst.z;
  float vPoleN = (uMapConst.y - 90.0) / uMapConst.z;
  // 0 a few rows inside the frame, 1 at the pole.
  float capN = 1.0 - smoothstep(vPoleN, vTop + edgeRows, vRaw);
  float capS = smoothstep(vBottom - edgeRows, vPoleS, vRaw);
  vec2 uv = vec2(u, 1.0 - v);

  // The map's ends meet at the Bering Strait behind a few columns of
  // impassable frame. Across that gap, cross-fade the map on one side into
  // the other (each mirrored into it) so the seam disappears.
  float tx = fract(uv.x) * uMapSize.x;
  int row = clamp(int(v * uMapSize.y), 0, int(uMapSize.y) - 1);
  uvec2 frame = texelFetch(uSeam, ivec2(0, row), 0).rg;
  // Zoomed out, a texture lookup averages several tiles: keep its whole
  // footprint clear of the frame.
  float footprint = max((abs(dux) + abs(duy)) * uMapSize.x, 1.0);
  // (The art's outermost real columns are a little light: start inside them.)
  float leftEdge = float(frame.r) + 4.0 + min(footprint, 64.0);
  float rightEdge = uMapSize.x - float(frame.g) - 4.0 - min(footprint, 64.0);

  vec2 gx = vec2(dux, dFdx(uv.y));
  vec2 gy = vec2(duy, dFdy(uv.y));
  vec3 col;
  if (tx < leftEdge || tx > rightEdge) {
    float gap = uMapSize.x - rightEdge + leftEdge;
    float s = tx > rightEdge ? tx - rightEdge : tx + uMapSize.x - rightEdge;
    float f = smoothstep(0.0, 1.0, clamp(s / gap, 0.0, 1.0));
    // Each side's real map mirrored into the gap, cross-faded: the water
    // keeps its texture instead of turning into a flat strip.
    vec3 west = sampleMap(vec2((rightEdge - s) / uMapSize.x, uv.y), v, gx, gy);
    vec3 east =
        sampleMap(vec2((leftEdge + gap - s) / uMapSize.x, uv.y), v, gx, gy);
    col = mix(west, east, f);
  } else {
    col = sampleMap(uv, v, gx, gy);
  }
  // North: the Arctic Ocean's average colour. South: the middle of the
  // Antarctic ice sheet.
  if (capN > 0.0) col = poleCap(col, rowAverage(vTop + edgeRows), capN);
  if (capS > 0.0) col = poleCap(col, rowBrightest(vBottom - edgeRows), capS);

  // Light: a sun from the upper left, a dark side that never goes black, and
  // the atmosphere glowing along the rim.
  float diffuse = 0.38 + 0.62 * max(dot(n, SUN), 0.0);
  vec3 lit = col * diffuse;
  float rim = pow(1.0 - n.z, 3.0);
  lit += ATMOSPHERE * rim * 0.55;

  outColor = vec4(mix(back, lit, coverage), 1.0);
}
