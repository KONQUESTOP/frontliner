#version 300 es
precision highp float;

// Tints the blurred aura with the glow color and the breathing intensity
// (alpha * pulse), premultiplied for an additive composite over the map.
uniform sampler2D uTex;
uniform vec3 uGlowColor;
uniform float uIntensity; // glow alpha * pulse (0 = invisible)
// 0 = aura fills the whole territory; 1 = a band centred on its border (the
// blurred mask is ~0.5 on the border, 1 deep inside, 0 far outside).
uniform float uEdge;
in vec2 vUV;
out vec4 fragColor;

void main() {
  float g = texture(uTex, vUV).r;
  float band = clamp(4.0 * g * (1.0 - g), 0.0, 1.0);
  float a = clamp(mix(g, band, uEdge) * uIntensity, 0.0, 1.0);
  fragColor = vec4(uGlowColor * a, a); // premultiplied
}
