const VS = `attribute vec2 p; attribute vec2 uv; attribute vec4 light; attribute vec4 dark;
uniform vec4 m; uniform vec2 o; uniform float flipY; varying vec2 vUv; varying vec4 vLight; varying vec4 vDark;
void main() {
  vUv = vec2(uv.x, flipY > .5 ? 1. - uv.y : uv.y); vLight = light.zyxw; vDark = dark.zyxw;
  gl_Position = vec4(m.x * p.x + m.z * p.y + o.x, m.y * p.x + m.w * p.y + o.y, 0., 1.);
}`;

// Colours arrive premultiplied, packed ARGB (read little-endian as BGRA). Dark alpha 1 = two-colour tint.
const FS = `precision mediump float;
varying vec2 vUv; varying vec4 vLight; varying vec4 vDark;
uniform sampler2D t; uniform vec4 fill; uniform float pma;
void main() {
  vec4 s = texture2D(t, vUv);
  if (pma < .5) s.rgb *= s.a;
  if (fill.a > 0.) { gl_FragColor = vec4(fill.rgb, 1.) * s.a * vLight.a * fill.a; return; }
  gl_FragColor.a = s.a * vLight.a;
  gl_FragColor.rgb = ((s.a - 1.) * vDark.a + 1. - s.rgb) * vDark.rgb + s.rgb * vLight.rgb;
}`;

/** The skeleton program, attributes bound to 0 p, 1 uv, 2 light, 3 dark. */
export function compileProgram(gl: WebGLRenderingContext): WebGLProgram {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Kineto: shader');
    return s;
  };
  const prog = gl.createProgram()!;
  const vs = shader(gl.VERTEX_SHADER, VS), fs = shader(gl.FRAGMENT_SHADER, FS);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  ['p', 'uv', 'light', 'dark'].forEach((n, i) => gl.bindAttribLocation(prog, i, n));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'Kineto: link');
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}
