export const originalOrbShader = `precision highp float;
       uniform float uDark;
       uniform float uTime;
       uniform float uDist;
       uniform mat4 uView;
       uniform float uInk;
       varying vec2 vUv;

       // Fold pigments in object space so dragging exposes the other side of the same flow.
       vec3 marble(vec3 p, float t) {
         p.xy = mat2(0.8, -0.6, 0.6, 0.8) * p.xy;
         p += 0.43 * sin(2.7 * p.yzx + vec3(t, -0.72*t, 0.45*t));
         p += 0.22 * sin(4.4 * p.zxy + vec3(1.1, 2.3, 0.4) - t * 0.6);
         p += 0.078 * cos(8.5 * p.yzx + t * 0.7);
         p += 0.022 * sin(17.0 * p.zxy - t * 0.3);
         float vein = 6.3 * p.y + 3.1 * p.x + 1.8 * sin(p.z * 3.2 + t);
         float band = 0.5 + 0.5 * sin(vein);
         float tint = smoothstep(-0.65, 0.95, p.x + 0.45 * sin(vein * 0.57));
         vec3 deep = mix(vec3(0.006,0.045,0.15), vec3(0.045,0.030,0.21), tint);
         vec3 dye = mix(vec3(0.02,0.80,0.94), vec3(0.54,0.43,1.0), tint);
         vec3 body = mix(deep, mix(vec3(0.03,0.27,0.66), vec3(0.19,0.17,0.74), tint), band * 0.76);
         body = mix(body, dye, smoothstep(0.50, 1.0, band));
         // Thin pearl seams follow the broad pigment folds.
         float seam = pow(max(0.0, cos(vein - 0.64)), 48.0);
         float silk = pow(0.5 + 0.5 * sin(vein * 3.0 + p.z), 9.0);
         return body + (0.61 * seam + 0.19 * silk) * mix(dye, vec3(1.0), 0.69);
       }

       void main() {
         vec2 plane = vUv * 2.75;
         float r = length(plane) / 2.08;
         float hue = smoothstep(-0.65, 0.65, vUv.x - vUv.y * 0.38);
         vec3 glow = mix(vec3(0.025,0.69,0.99),vec3(0.44,0.32,1.0),hue);
         float haze = 0.27 * smoothstep(0.0, 0.4, uInk) * exp(-abs(r - 0.92) * 6.0) * (1.0 - smoothstep(1.07, 1.31, r));
         gl_FragColor = vec4(glow * haze, haze);

         // Intersect the perspective ray with a smaller sphere inside the particle shell.
         vec3 ray = normalize(vec3(plane, -uDist));
         float radius = 1.79;
         float disc = radius * radius - uDist * uDist * dot(ray.xy, ray.xy);
         if (disc <= 0.0) return;
         float depth = sqrt(disc);
         vec3 normal = (vec3(0.0, 0.0, uDist) + ray * (-uDist * ray.z - depth)) / radius;
         vec3 local = normal * mat3(uView);
         vec3 ink = marble(local, uTime * 0.18);
         // On a light page the deep pigment turns to pale glass, so the notes stay readable.
         ink = mix(mix(vec3(0.74,0.86,1.0), ink, 0.42), ink, uDark);
         float rim = 1.0 - clamp(depth / radius, 0.0, 1.0);
         vec3 reflection = reflect(ray, normal);
         float highlight = max(0.0, dot(reflection, normalize(vec3(-0.65,0.68,0.31))));
         vec3 light = ink * (0.72 + 0.22 * normal.y) + glow * rim * rim * 0.82;
         light += vec3(0.77,0.94,1.0) * (0.18 * pow(highlight, 8.0) + 0.62 * pow(highlight, 100.0));
         float opacity = smoothstep(0.0, 0.10, disc) * uInk * mix(0.87, 1.0, uDark);
         gl_FragColor = mix(gl_FragColor, vec4(light, 1.0), opacity);
       }`;

// A closed set of edits to the shipped shader. No prompt text reaches the compiler.
export const orbEdits = [
  ["uTime * 0.18", "uTime * 0.09"],
  ["0.61 * seam + 0.19 * silk", "0.40 * seam + 0.11 * silk"],
  ["0.54,0.43,1.0", "0.40,0.46,0.90"],
] as const;
export const quietOrbShader = orbEdits.reduce<string>(
  (source, [from, to]) => source.replace(from, to),
  originalOrbShader,
);
export const compatible = orbEdits.every(([from]) => originalOrbShader.split(from).length === 2);
