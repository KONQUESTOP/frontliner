#version 300 es
precision highp float;

uniform sampler2D uAtlas;

in vec2  vAtlasUV;
flat in float vAlpha;
flat in vec4 vTintCore; // bomb effect: core rgb, a > 0.5 = recolour
flat in vec3 vTintRim;  // bomb effect: rim rgb

out vec4 fragColor;

void main() {
  vec4 texel = texture(uAtlas, vAtlasUV);
  if (texel.a < 0.01) discard;
  vec3 rgb = texel.rgb;
  if (vTintCore.a > 0.5) {
    // Recolour the fire by brightness: dark -> dim rim, mid -> rim, bright ->
    // core, hottest -> white. Grey pixels (smoke) keep their colour.
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec3 c = lum < 0.5
      ? mix(vTintRim * 0.3, vTintRim, lum * 2.0)
      : mix(vTintRim, vTintCore.rgb, (lum - 0.5) * 2.0);
    c = mix(c, vec3(1.0), smoothstep(0.88, 1.0, lum));
    float sat = max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b));
    rgb = mix(rgb, c, clamp(sat * 2.5, 0.0, 1.0));
  }
  fragColor = vec4(rgb, texel.a * vAlpha);
}
