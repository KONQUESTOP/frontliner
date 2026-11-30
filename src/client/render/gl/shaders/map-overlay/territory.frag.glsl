#version 300 es
precision highp float;
precision highp usampler2D;
precision highp sampler2DArray;

uniform usampler2D uTileTex;      // R16UI — tile state per cell
uniform sampler2D  uPalette;      // RGBA32F — player colors
uniform sampler2D  uPatternMeta;  // RGBA32F — 1D buffer, 1 px per owner. R=hasPattern, G=width, B=height, A=scale
uniform usampler2D uPatternData;  // R8UI    — 2D buffer, row per owner, bytes for bitmask
uniform sampler2DArray uSkinAtlas; // RGBA8 — per-skin PNG layer (CLAMP_TO_EDGE, mipmapped)
uniform sampler2DArray uSkinAtlasTiled; // same texture through a REPEAT sampler (tiled skins)
uniform usampler2D uSkinLayer;    // RG8UI — 1D buffer, 1 px per owner. R: 0=no skin, otherwise layer+1; G: skin mode
uniform usampler2D uSkinAnchor;   // RG16UI — 1D buffer, anchor tile (cx, cy) per owner. (0,0) = world origin
uniform int uShowPatterns;
uniform int uIsTeamMode;          // 1 = teams (tint skin by team color), 0 = FFA (raw skin colors)
const float SKIN_DIM = 1024.0;    // atlas cell size in px — must match SkinAtlasArray.SKIN_DIM
// Skin modes (SkinAtlasArray.SKIN_MODE_*): 0 = stamp (1 px = 1 tile around the
// spawn), 1 = tiled (seamless repeat, SKIN_PX_PER_TILE px per tile, smooth),
// 2 = molten (tiled, drawn as the legendary's molten rock).
const uint SKIN_MODE_TILED = 1u;
const uint SKIN_MODE_MOLTEN = 2u;
const float SKIN_PX_PER_TILE = 4.0;

uniform vec2 uMapSize;
uniform int uAltView;
uniform float uStaleNukeBase;
uniform float uStaleNukeVariation;
uniform float uStaleNukeAlpha;
uniform vec3 uStaleNukeColor;
uniform uint uHighlightOwner;      // 0 = no highlight; otherwise smallID of hovered owner
uniform float uHighlightBrighten;  // hover contrast boost strength; 0 = disabled
uniform sampler2D uDefenseCoverageTex; // R8 — 1.0 = tile defended by same-owner post
uniform float uDefenseDarken;      // multiplier applied to fill on defended tiles
uniform sampler2D uBorderTex;      // RGBA8 — border flags; R > 0.25 = border tile
uniform float uSaturation;         // 1 = full color, 0 = grayscale
uniform float uTerritoryAlpha;     // absolute fill opacity; 1 = fully opaque
uniform float uTiledSkinAlpha;     // fill opacity under an opaque tiled skin (never below uTerritoryAlpha)
uniform sampler2D uAffiliation;    // RGBA8 — alt-view relation colors (row 0)
uniform float uAltFillAlpha;       // alt-view translucent fill opacity
uniform float uTime;               // seconds (wrapped), for the molten skin's embers

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Smooth value noise in 0..1.
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

in vec2 vWorldPos;
out vec4 fragColor;

void main() {
  // Screen-space derivatives of the tiled-skin UV, taken before any branch or
  // discard so they're well defined (used by textureGrad below).
  vec2 tiledUV = vWorldPos * (SKIN_PX_PER_TILE / SKIN_DIM);
  vec2 tiledDx = dFdx(tiledUV);
  vec2 tiledDy = dFdy(tiledUV);

  ivec2 tc = ivec2(floor(vWorldPos));
  if (tc.x < 0 || tc.y < 0 || tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y))
    discard;

  uint raw = texelFetch(uTileTex, tc, 0).r;
  uint owner = raw & uint(OWNER_MASK);
  bool fallout = (raw & (1u << FALLOUT_BIT)) != 0u;

  if (owner == 0u && !fallout) discard;

  // --- Stale-nuke ground (any fallout tile, owned or not) ---
  // Renders for owned tiles too so the player's territory color can't bleed
  // through dim/transparent spots in the fallout bloom above.
  if (fallout) {
    vec2 tcMod = mod(vec2(tc), 6.2831853);
    float h = fract(sin(tcMod.x * 12.9898 + tcMod.y * 78.233) * 43758.5453);
    float noise = uStaleNukeBase + h * uStaleNukeVariation;
    fragColor = vec4(uStaleNukeColor + vec3(noise), uStaleNukeAlpha);
    return;
  }

  // Alt-view: translucent fill in the owner's relation color (matches the
  // border color BorderStampPass draws in alt-view).
  if (uAltView != 0) {
    vec3 rel = texelFetch(uAffiliation, ivec2(int(owner), 0), 0).rgb;
    fragColor = vec4(rel, uAltFillAlpha);
    return;
  }

  // --- Territory fill (owned, not fallout) ---
  float u = (float(owner) + 0.5) / float(PALETTE_SIZE);
  vec4 color = texture(uPalette, vec2(u, 0.25));
  float fillAlpha = uTerritoryAlpha;

  // uShowPatterns gates both skins and patterns — they're the same
  // "decorate the territory fill" feature from the user's perspective.
  uvec2 skinEntry =
    uShowPatterns == 1
      ? texelFetch(uSkinLayer, ivec2(int(owner), 0), 0).rg
      : uvec2(0u);
  uint skinLayerPlus1 = skinEntry.r;
  if (skinLayerPlus1 > 0u &&
      (skinEntry.g == SKIN_MODE_TILED || skinEntry.g == SKIN_MODE_MOLTEN)) {
    // Tiled skin: a seamless texture repeated over the whole territory,
    // sampled at the continuous world position (not the tile centre) so it
    // stays smooth when zoomed in. The REPEAT sampler wraps the UV, so bilinear
    // and mip filtering blend across the tile edge; explicit gradients of the
    // continuous UV keep mip selection independent of the branch.
    vec4 skin = textureGrad(
      uSkinAtlasTiled,
      vec3(tiledUV, float(skinLayerPlus1) - 1.0),
      tiledDx,
      tiledDy
    );
    if (skinEntry.g == SKIN_MODE_MOLTEN) {
      // Molten rock. The texture's lava veins are orange-hot (red far above
      // blue), their white-hot cores (#fff3c4) too: red well above half the
      // blue. The plates are dark rock. (The menus' SkinFill.ts runs the
      // same maths; keep the two in step.)
      float lava =
        smoothstep(0.22, 0.62, skin.r - 0.5 * skin.b) * smoothstep(0.25, 0.6, skin.a);
      // Basalt: dark rock tinted with the owner's colour, so the territory
      // still reads as theirs rather than a grey wash.
      vec3 basalt = color.rgb * 0.3 + skin.rgb * 0.32;
      // Embers: slow drifting noise a few plates across makes the veins
      // flare and dim, and lets a faint glow up through the rock.
      float n = vnoise(vWorldPos * 0.11 + vec2(uTime * 0.45, -uTime * 0.32)) * 0.65 +
                vnoise(vWorldPos * 0.31 - vec2(uTime * 0.9, uTime * 0.7)) * 0.35;
      vec3 hot = min(skin.rgb * (0.62 + 0.5 * n), vec3(1.0));
      vec3 ember = vec3(0.55, 0.12, 0.0) * smoothstep(0.55, 0.95, n) * 0.35;
      color.rgb = mix(basalt + ember, hot, lava);
      fillAlpha = max(uTerritoryAlpha, uTiledSkinAlpha);
    } else {
      vec3 skinColor = (uIsTeamMode == 1) ? color.rgb * skin.rgb : skin.rgb;
      color.rgb = mix(color.rgb, skinColor, skin.a);
      // A textured skin reads washed out at the plain fill's opacity: show it
      // more opaque so its detail and colours hold up over bright terrain.
      fillAlpha = mix(uTerritoryAlpha, max(uTerritoryAlpha, uTiledSkinAlpha), skin.a);
    }
  } else if (skinLayerPlus1 > 0u) {
    // Skin overrides pattern entirely (mutually exclusive). The image is a
    // single stamp centered at the player's spawn tile — UVs outside [0,1]
    // are treated as transparent so tiles beyond the image bounds fall back
    // to the regular palette color. (0,0) anchor sentinel = world origin.
    uvec2 anchor = texelFetch(uSkinAnchor, ivec2(int(owner), 0), 0).rg;
    vec2 anchorOffset = (anchor == uvec2(0u)) ? vec2(0.0) : vec2(anchor);

    vec2 skinUV = (vec2(tc) - anchorOffset) / vec2(SKIN_DIM) + vec2(0.5);
    vec4 skin = texture(uSkinAtlas, vec3(skinUV, float(skinLayerPlus1) - 1.0));
    bool inBounds =
      skinUV.x >= 0.0 && skinUV.x <= 1.0 &&
      skinUV.y >= 0.0 && skinUV.y <= 1.0;
    float skinAlpha = inBounds ? skin.a : 0.0;
    // Transparent (or out-of-bounds) pixels fall through to the player color;
    // opaque pixels show the skin (tinted by team color in team games).
    vec3 skinColor = (uIsTeamMode == 1) ? color.rgb * skin.rgb : skin.rgb;
    color.rgb = mix(color.rgb, skinColor, skinAlpha);
  } else if (uShowPatterns == 1) {
    vec4 meta = texelFetch(uPatternMeta, ivec2(int(owner), 0), 0);
    if (meta.r > 0.0) {
      int pWidth = int(meta.g);
      int pHeight = int(meta.b);
      int pScale = int(meta.a);

      int px = tc.x >> pScale;
      int py = tc.y >> pScale;
      int mx = ((px % pWidth) + pWidth) % pWidth;
      int my = ((py % pHeight) + pHeight) % pHeight;
      int bitIndex = my * pWidth + mx;
      int byteIndex = bitIndex >> 3;

      uint patternByte = texelFetch(uPatternData, ivec2(byteIndex, int(owner)), 0).r;
      bool isPrimary = (patternByte & (1u << uint(bitIndex & 7))) == 0u;

      if (!isPrimary) {
        color = texture(uPalette, vec2(u, 0.75));
      }
    }
  }

  // Hover highlight: boost contrast on the hovered player's tiles, pushing
  // channels away from mid-gray. uHighlightBrighten is the strength; 0 disables.
  if (uHighlightOwner != 0u && owner == uHighlightOwner && uHighlightBrighten > 0.0) {
    float contrast = 1.0 + uHighlightBrighten;
    color.rgb = clamp((color.rgb - 0.5) * contrast + 0.5, 0.0, 1.0);
  }

  // Defense bonus: darken the fill on interior tiles defended by a same-owner
  // post. Border tiles are skipped — they get the checkerboard overlay from
  // BorderStampPass instead. Coverage is tested first so the (rarer) defended
  // tiles are the only ones that pay for the extra border fetch (&& short-
  // circuits in GLSL ES 3.00; texelFetch is derivative-free so this is safe).
  if (texelFetch(uDefenseCoverageTex, tc, 0).r > 0.5 &&
      texelFetch(uBorderTex, tc, 0).r <= 0.25) {
    color.rgb *= uDefenseDarken;
  }

  // Adjust how saturated the fill is by blending toward its luminance.
  if (uSaturation != 1.0) {
    float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    color.rgb = mix(vec3(luma), color.rgb, uSaturation);
  }

  color.a = fillAlpha;

  fragColor = color;
}
