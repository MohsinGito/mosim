import type { EffectDef } from "./types";

/**
 * Puts the clip inside a phone or tablet: the picture shrinks into the screen and a bezel with
 * round corners (and a phone's camera dot) is drawn around it; outside the device is see-through.
 */
export const deviceFrame: EffectDef = {
  id: "device-frame",
  name: "Device frame",
  blurb: "Show it on a phone or tablet",
  group: "key",
  params: [
    { id: "device", name: "Tablet", min: 0, max: 1, default: 0, step: 1 },
    { id: "bezel", name: "Bezel", min: 0.01, max: 0.12, default: 0.04, step: 0.005, percent: true },
    { id: "corner", name: "Corners", min: 0, max: 0.25, default: 0.1, step: 0.01, percent: true },
    { id: "light", name: "Light body", min: 0, max: 1, default: 0, step: 1 },
  ],
  uv: [
    "let t = vec2f(p0.y * min(1.0, 1.0 / aspect), p0.y * min(1.0, aspect)); let q = (base - t) / (vec2f(1.0) - 2.0 * t); uv = uvr.xy + q * uvr.zw;",
    "vec2 t = vec2(p0.y * min(1.0, 1.0 / aspect), p0.y * min(1.0, aspect)); vec2 q = (base - t) / (vec2(1.0) - 2.0 * t); uv = uvr.xy + q * uvr.zw;",
  ],
  color: [
    "let k = vec2f(aspect, 1.0); let p = (base - vec2f(0.5)) * k; let hb = k * 0.5; let s = min(aspect, 1.0); let r = p0.z * s; let qd = abs(p) - hb + vec2f(r); let d = length(max(qd, vec2f(0.0))) + min(max(qd.x, qd.y), 0.0) - r; let th = p0.y * s; let ih = hb - vec2f(th); let ir = max(r - th, 0.0); let qi = abs(p) - ih + vec2f(ir); let di = length(max(qi, vec2f(0.0))) + min(max(qi.x, qi.y), 0.0) - ir; let body = select(vec3f(0.07, 0.07, 0.08), vec3f(0.88, 0.88, 0.9), p1.x > 0.5); let rim = 1.0 - smoothstep(0.0, th * 0.35, -d); var col = mix(body, body + vec3f(0.12), rim * 0.6); let cam = length(p - vec2f(0.0, -hb.y + th * 0.5)) - th * 0.22; if (p0.x < 0.5) { col = mix(vec3f(0.02), col, smoothstep(0.0, 0.002, cam)); } let screen = 1.0 - smoothstep(-0.0015, 0.0015, di); let inside = 1.0 - smoothstep(-0.0015, 0.0015, d); c = vec4f(mix(col, c.rgb, screen), mix(inside, c.a, screen));",
    "vec2 k = vec2(aspect, 1.0); vec2 p = (base - 0.5) * k; vec2 half_ = k * 0.5; float s = min(aspect, 1.0); float r = p0.z * s; vec2 qd = abs(p) - half_ + vec2(r); float d = length(max(qd, vec2(0.0))) + min(max(qd.x, qd.y), 0.0) - r; float th = p0.y * s; vec2 ih = half_ - vec2(th); float ir = max(r - th, 0.0); vec2 qi = abs(p) - ih + vec2(ir); float di = length(max(qi, vec2(0.0))) + min(max(qi.x, qi.y), 0.0) - ir; vec3 body = p1.x > 0.5 ? vec3(0.88, 0.88, 0.9) : vec3(0.07, 0.07, 0.08); float rim = 1.0 - smoothstep(0.0, th * 0.35, -d); vec3 col = mix(body, body + vec3(0.12), rim * 0.6); float cam = length(p - vec2(0.0, -half_.y + th * 0.5)) - th * 0.22; if (p0.x < 0.5) { col = mix(vec3(0.02), col, smoothstep(0.0, 0.002, cam)); } float screen = 1.0 - smoothstep(-0.0015, 0.0015, di); float inside = 1.0 - smoothstep(-0.0015, 0.0015, d); c = vec4(mix(col, c.rgb, screen), mix(inside, c.a, screen));",
  ],
};
