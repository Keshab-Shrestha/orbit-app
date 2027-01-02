// The planet of the memory orb, and the small WebGL and camera helpers that both orbs use.
// Real Earth texture, bundled locally (blue marble, via three-globe example assets).
import earthTextureUrl from "./earth-blue-marble.jpg";
export function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

// React Compiler treats any `use*` call inside a component as a hook, so WebGL's
// useProgram is called from outside the component.
export function bindProgram(gl: WebGLRenderingContext, program: WebGLProgram | null): void {
  gl.useProgram(program);
}

export function createProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

/** Name lookups wait for the GPU process in WebKit, so each program resolves its names once. */
export function programLocations(gl: WebGLRenderingContext, program: WebGLProgram, uniforms: readonly string[], attributes: readonly string[]) {
  return {
    u: Object.fromEntries(uniforms.map((name) => [name, gl.getUniformLocation(program, name)])),
    a: Object.fromEntries(attributes.map((name) => [name, gl.getAttribLocation(program, name)])),
  };
}

export function perspectiveMatrix(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

export function orbitViewMatrix(theta: number, phi: number, dist: number): Float32Array {
  const cx = dist * Math.cos(phi) * Math.sin(theta);
  const cy = dist * Math.sin(phi);
  const cz = dist * Math.cos(phi) * Math.cos(theta);
  const zLen = Math.hypot(cx, cy, cz) || 1;
  const zx = cx / zLen, zy = cy / zLen, zz = cz / zLen;
  let xx = zz, xy = 0, xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * cx + xy * cy + xz * cz),
    -(yx * cx + yy * cy + yz * cz),
    -(zx * cx + zy * cy + zz * cz),
    1,
  ]);
}

export interface PlanetFrame {
  readonly projection: Float32Array;
  readonly view: Float32Array;
  readonly distance: number;
  /** The strength of the color, from 0 to 1. */
  readonly ink: number;
  readonly dark: boolean;
  readonly seconds: number;
}
export interface Planet {
  readonly draw: (frame: PlanetFrame) => void;
  readonly dispose: () => void;
}

/** The liquid core behind the notes. Null when the GPU does not accept the shader. */
export function createPlanet(gl: WebGLRenderingContext, shader: string): Planet | null {
  const program = createProgram(
    gl,
    `attribute vec2 aQuad;
     uniform mat4 uProj;
     uniform float uDist;
     varying vec2 vUv;
     void main() {
       vUv = aQuad;
       vec4 mv = vec4(aQuad * 2.75, -uDist, 1.0);
       gl_Position = uProj * mv;
     }`,
    shader,
  );
  if (!program) return null;
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const { u, a } = programLocations(gl, program, ["uProj", "uInk", "uDist", "uDark", "uTime", "uView", "uEarth", "uHasEarth"], ["aQuad"]);
  const corner = a.aQuad!;
  const earthTexture = gl.createTexture();
  let hasEarth = false;
  const earthImage = new Image();
  earthImage.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, earthTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, earthImage);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    hasEarth = true;
  };
  earthImage.src = earthTextureUrl;
  return {
    draw: ({ projection, view, distance, ink, dark, seconds }) => {
      bindProgram(gl, program);
      gl.uniformMatrix4fv(u.uProj!, false, projection);
      gl.uniformMatrix4fv(u.uView!, false, view);
      gl.uniform1f(u.uInk!, ink);
      gl.uniform1f(u.uDist!, distance);
      gl.uniform1f(u.uDark!, dark ? 1 : 0);
      gl.uniform1f(u.uTime!, seconds);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, earthTexture);
      gl.uniform1i(u.uEarth!, 0);
      gl.uniform1f(u.uHasEarth!, hasEarth ? 1 : 0);
      if (corner < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(corner);
    },
    dispose: () => {
      gl.deleteBuffer(quad);
      gl.deleteProgram(program);
    },
  };
}
