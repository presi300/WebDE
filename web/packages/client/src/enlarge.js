// Enlarges pictures on the GPU with AMD's FidelityFX Super Resolution 1
// (FSR 1), in WebGL: sharper than the browser's own enlarging, and nearly as
// quick. For games and films; the network worker decides which those are.
//
// Two steps. The first (EASU) blends the 12 nearest pixels, along the edge it
// finds there rather than across it. The second (RCAS) sharpens, as far as
// the pixels around allow without overshooting.
//
// The shaders are rewritten from AMD's ffx_fsr1.h:
//   Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the "Software"),
//   to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense,
//   and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in
//   all copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
//   FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.

/** How much the second step sharpens, 0 to 1. Games that use FSR 1 sharpen
 * more; here it would bring out the video compression's traces too. */
const SHARPNESS = 0.4;

// One triangle that covers everything.
const EVERYWHERE = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
}`;

const EASU = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 from, to; // sizes
out vec4 colour;

vec4 at(ivec2 p) { return texelFetch(picture, clamp(p, ivec2(0), ivec2(from) - 1), 0); }
float luma(vec4 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

// One of the four middle pixels (c) with those around it: above, left,
// right, below. Adds to the edge's direction, and how much of an edge it is.
void edge(inout vec2 dir, inout float len, float w, float a, float b, float c, float d, float e) {
  vec2 change = vec2(d - b, e - a);
  vec2 most = vec2(max(abs(d - c), abs(c - b)), max(abs(e - c), abs(c - a)));
  dir += change * w;
  vec2 l = clamp(abs(change) / max(most, vec2(1e-5)), 0.0, 1.0);
  len += dot(l * l, vec2(w));
}

// One pixel's share, by a curve stretched along the edge.
void tap(inout vec4 sum, inout float weights, vec2 off, vec2 dir, vec2 stretch, float lobe, float end, vec4 c) {
  vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * stretch;
  float d2 = min(dot(v, v), end);
  float b = 0.4 * d2 - 1.0, a = lobe * d2 - 1.0;
  float w = (1.5625 * b * b - 0.5625) * a * a;
  sum += c * w;
  weights += w;
}

void main() {
  // (The canvas's rows go from the bottom up, the picture's from the top down.)
  vec2 p = vec2(gl_FragCoord.x, to.y - gl_FragCoord.y) * from / to - 0.5;
  ivec2 i = ivec2(floor(p));
  p -= floor(p);
  // The pixels around, named as AMD does:
  //     b c
  //   e f g h
  //   i j k l
  //     n o
  vec4 b = at(i + ivec2(0, -1)), c = at(i + ivec2(1, -1));
  vec4 e = at(i + ivec2(-1, 0)), f = at(i), g = at(i + ivec2(1, 0)), h = at(i + ivec2(2, 0));
  vec4 I = at(i + ivec2(-1, 1)), j = at(i + ivec2(0, 1)), k = at(i + ivec2(1, 1)), l = at(i + ivec2(2, 1));
  vec4 n = at(i + ivec2(0, 2)), o = at(i + ivec2(1, 2));
  float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(f), gL = luma(g), hL = luma(h);
  float iL = luma(I), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(o);

  vec2 dir = vec2(0);
  float len = 0.0;
  edge(dir, len, (1.0 - p.x) * (1.0 - p.y), bL, eL, fL, gL, jL);
  edge(dir, len, p.x * (1.0 - p.y), cL, fL, gL, hL, kL);
  edge(dir, len, (1.0 - p.x) * p.y, fL, iL, jL, kL, nL);
  edge(dir, len, p.x * p.y, gL, jL, kL, lL, oL);

  float d2 = dot(dir, dir);
  dir = d2 < 1.0 / 32768.0 ? vec2(1, 0) : dir * inversesqrt(d2);
  len *= 0.5;
  len *= len;
  float diagonal = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  vec2 stretch = vec2(1.0 + (diagonal - 1.0) * len, 1.0 - 0.5 * len);
  float lobe = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len, end = 1.0 / lobe;

  vec4 sum = vec4(0);
  float weights = 0.0;
#define TAP(x, y, c) tap(sum, weights, vec2(x, y) - p, dir, stretch, lobe, end, c)
  TAP(0, -1, b); TAP(1, -1, c);
  TAP(-1, 0, e); TAP(0, 0, f); TAP(1, 0, g); TAP(2, 0, h);
  TAP(-1, 1, I); TAP(0, 1, j); TAP(1, 1, k); TAP(2, 1, l);
  TAP(0, 2, n); TAP(1, 2, o);
  // Not beyond the four nearest: no halos.
  colour = clamp(sum / weights, min(min(f, g), min(j, k)), max(max(f, g), max(j, k)));
}`;

const RCAS = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 to;
uniform float sharpness;
out vec4 colour;

vec4 at(ivec2 p) { return texelFetch(picture, clamp(p, ivec2(0), ivec2(to) - 1), 0); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 e = at(p);
  vec3 b = at(p + ivec2(0, -1)).rgb, d = at(p + ivec2(-1, 0)).rgb, f = at(p + ivec2(1, 0)).rgb, h = at(p + ivec2(0, 1)).rgb;
  vec3 least = min(min(b, d), min(f, h)), most = max(max(b, d), max(f, h));
  // The most it can take from its neighbours and stay between black and white.
  vec3 low = least / (4.0 * most + 1e-5), high = (1.0 - most) / (4.0 * least - 4.0 - 1e-5);
  vec3 lobes = max(-low, high);
  float lobe = max(-0.1875, min(max(lobes.r, max(lobes.g, lobes.b)), 0.0)) * sharpness;
  // (Colours are multiplied by their opacity: never more than it.)
  colour = vec4(clamp((lobe * (b + d + f + h) + e.rgb) / (4.0 * lobe + 1.0), 0.0, e.a), e.a);
}`;

function program(gl, shader, names) {
  const p = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, EVERYWHERE], [gl.FRAGMENT_SHADER, shader]]) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`enlarging: ${gl.getProgramInfoLog(p)}`);
  return { p, at: Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])) };
}

function texture(gl) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  // (Read pixel by pixel; the default filter wants smaller copies of it.)
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  return t;
}

/** Something that enlarges pictures, one after another, or null if this
 * browser has no GPU for it. One is enough for a page: browsers allow only
 * some 16 WebGL canvases. `software`: do without a GPU (for tests; not every
 * browser says no by itself, so see how long it takes). */
export function createEnlarger({ software = false } = {}) {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, failIfMajorPerformanceCaveat: !software });
  if (!gl) return null;
  const first = program(gl, EASU, ['from', 'to']), second = program(gl, RCAS, ['to', 'sharpness']);
  const picture = texture(gl), between = texture(gl), buffer = gl.createFramebuffer();
  const largest = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  return {
    /** A canvas with `from` (a canvas) enlarged to w × h, good until the
     * caller is done with this event; null if the GPU can't. */
    draw(from, w, h) {
      if (gl.isContextLost() || Math.max(w, h) > largest) return null;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
        gl.bindTexture(gl.TEXTURE_2D, between);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, between, 0);
      }
      gl.bindTexture(gl.TEXTURE_2D, picture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.useProgram(first.p);
      gl.uniform2f(first.at.from, from.width, from.height);
      gl.uniform2f(first.at.to, w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindTexture(gl.TEXTURE_2D, between);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(second.p);
      gl.uniform2f(second.at.to, w, h);
      gl.uniform1f(second.at.sharpness, SHARPNESS);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return canvas;
    },
    /** Wait until the GPU has drawn it. */
    finish() {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    },
  };
}
