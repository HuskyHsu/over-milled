import * as THREE from 'three';

export function createSiliconeMaterial(
  colorArrayTex: THREE.DataArrayTexture,
  heightTex: THREE.DataTexture,
  gridW: number,
  gridH: number
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uColorLayers: { value: colorArrayTex },
      uHeightTex: { value: heightTex },
      uGridSize: { value: new THREE.Vector2(gridW, gridH) },
      uLightDir: { value: new THREE.Vector3(0.55, 0.85, 0.45).normalize() },
      uTime: { value: 0.0 },
      uGoldGlow: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform sampler2D uHeightTex;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vThickness;

      void main() {
        vUv = uv;
        float h = texture(uHeightTex, uv).r;
        vThickness = h;

        // Displace silicone surface outward along cylinder radial normal
        float disp = clamp((h - 0.1) * 0.085, 0.0, 0.38);
        vec3 displaced = position + normal * disp;

        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);

        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp sampler2DArray;

      uniform sampler2DArray uColorLayers;
      uniform sampler2D uHeightTex;
      uniform vec2 uGridSize;
      uniform vec3 uLightDir;
      uniform float uTime;
      uniform float uGoldGlow;

      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vThickness;

      out vec4 fragColor;

      vec3 linearToSrgb(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
      }

      void main() {
        // Compute tangent-space normal perturbation from heightfield on the cylinder
        vec2 texel = 2.0 / uGridSize;
        float hL = texture(uHeightTex, vUv - vec2(texel.x, 0.0)).r;
        float hR = texture(uHeightTex, vUv + vec2(texel.x, 0.0)).r;
        float hD = texture(uHeightTex, vUv - vec2(0.0, texel.y)).r;
        float hU = texture(uHeightTex, vUv + vec2(0.0, texel.y)).r;

        vec3 baseN = normalize(vNormalW);
        vec3 tangentU = vec3(-1.0, 0.0, 0.0);
        vec3 bitangentV = normalize(cross(baseN, tangentU));
        vec3 N = normalize(baseN + tangentU * ((hL - hR) * 0.45) + bitangentV * ((hD - hU) * 0.38));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uLightDir);
        vec3 H = normalize(L + V);

        // Brushed stainless steel roller substrate underneath the silicone
        float brush = sin(vUv.x * 160.0) * 0.010;
        vec3 steelAlbedo = vec3(0.46, 0.50, 0.56) + brush;
        float steelSpec = pow(max(dot(N, H), 0.0), 40.0) * 0.48;
        vec3 steelColor = steelAlbedo * (0.42 + 0.58 * max(dot(N, L), 0.0)) + vec3(steelSpec);

        // Front-to-back Beer-Lambert multi-layer optical accumulation (Layer 7 -> Layer 0)
        vec3 accumColor = vec3(0.0);
        float transmittance = 1.0;
        float layerThickness = max(vThickness, 0.0) / 8.0;
        float siliconePresence = smoothstep(0.025, 0.09, vThickness);

        for (int z = 7; z >= 0; z--) {
          vec4 samplePx = texture(uColorLayers, vec3(vUv, float(z)));
          // uColorLayers uses SRGB8_ALPHA8 so GPU hardware decodes sRGB -> Linear for free
          vec3 albedo = samplePx.rgb;
          float pigmentDensity = samplePx.a;

          // Extinction coefficient sigma_t scales with pigment density (creamy silicone, bare steel only when peeled thin)
          float sigma = mix(1.15, 4.20, pigmentDensity);
          float stepAlpha = (1.0 - exp(-sigma * layerThickness * 1.65)) * siliconePresence;

          accumColor += transmittance * albedo * stepAlpha;
          transmittance *= (1.0 - stepAlpha);
        }

        // Subsurface scattering wrap lighting for gummy silicone look
        float ndotl = dot(N, L);
        float wrapDiff = max(0.0, (ndotl + 0.45) / 1.45);
        float sssBack = pow(max(0.0, dot(V, -L + N * 0.35)), 2.5) * 0.28 * transmittance;

        // Glossy oiled silicone specular highlight
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
        float spec = pow(max(dot(N, H), 0.0), 64.0) * 0.42;

        vec3 siliconeLit = accumColor * (0.48 + 0.66 * wrapDiff) + vec3(sssBack) * accumColor;
        // accumColor is already pre-multiplied by (1 - transmittance), so add steel * transmittance directly
        vec3 finalLinear = siliconeLit + steelColor * clamp(transmittance, 0.0, 1.0);
        finalLinear += vec3(spec) + vec3(fresnel * 0.08);

        if (uGoldGlow > 0.001) {
          float siliconeMask = clamp(1.0 - transmittance * 0.75, 0.0, 1.0);
          float shimmer = 0.5 + 0.5 * sin(vUv.x * 12.0 - uTime * 8.0 + vUv.y * 4.5);
          float rim = pow(1.0 - max(dot(N, V), 0.0), 2.2);
          vec3 goldColor = vec3(1.0, 0.78, 0.18);
          vec3 goldCore = vec3(1.0, 0.92, 0.55);
          float pulse = 0.85 + 0.15 * sin(uTime * 14.0);
          vec3 glowAdd = (goldColor * (0.28 + 0.42 * shimmer) + goldCore * (0.55 * rim)) * uGoldGlow * pulse * siliconeMask;
          finalLinear = mix(finalLinear, finalLinear * vec3(1.12, 1.04, 0.85), uGoldGlow * 0.35 * siliconeMask) + glowAdd;
        }

        fragColor = vec4(linearToSrgb(finalLinear), 1.0);
      }
    `,
  });
}
