import * as THREE from './vendor/three.module.js';
import { createRunwayFilm, FOOTSTEP_MS } from './runway-film.js?v=scheme-c-1';

import { loadShowroom, showLoadError } from './showroom.js';

const showroom = await loadShowroom().catch(error => {
  showLoadError(error);
  throw error;
});
const LOOKS = showroom.looks;
const LOOK_COUNT = LOOKS.length;
const ORBIT_SLOTS = Math.min(5, LOOK_COUNT);
const REAR_APEX_U = 0.46;
const FRONT_PASS_U = REAR_APEX_U + 1 / 3;
const ACTIVE_REST_U = 0.86;
const PASS_OFFSET = (ACTIVE_REST_U - FRONT_PASS_U) * ORBIT_SLOTS;
const ORBIT_CHASE_RATE = 3.6;
const STEPS_PER_LOOK = 10;
// The orbit crosses the body when its remaining travel equals PASS_OFFSET.
const PASS_LEAD_MS = -Math.log(PASS_OFFSET) * 1000 / ORBIT_CHASE_RATE;
// Frame 0 and the midpoint of the film are the two planted-foot poses.
const SOLE_MARGIN = 0.02;

const canvas = document.getElementById('webglStage');
const masthead = document.getElementById('masthead');
const mastheadTitle = document.getElementById('mastheadTitle');
const enterBtn = document.getElementById('enterBtn');
const portalInner = document.getElementById('portalInner');
const backBtn = document.getElementById('backToLanding');
const homeShell = document.getElementById('homeShell');
const rail = document.getElementById('rail');
const autoplayToggle = document.getElementById('autoplayToggle');
const railTicks = LOOKS.map((look, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'rail-tick';
  button.dataset.index = String(index);
  button.dataset.lookId = look.id;
  button.setAttribute('aria-label', `造型 ${index + 1}，${look.name}`);
  button.title = look.name;
  const line = document.createElement('span');
  line.className = 'rail-line';
  button.append(line);
  return button;
});
rail.replaceChildren(...railTicks);
rail.hidden = LOOK_COUNT === 1;
rail.classList.toggle('rail--many', LOOK_COUNT > 12);
document.body.dataset.lookId = LOOKS[0].id;
const homeImages = homeShell.querySelectorAll('.home-frame img');
const nextLook = LOOKS[1] ?? LOOKS[0];
homeImages[0].src = showroom.poster;
homeImages[0].alt = `模特身穿${LOOKS[0].name}走上 T 台`;
homeImages[1].src = nextLook.piece;
homeImages[1].alt = nextLook.name;
homeImages[2].src = LOOKS[0].piece;
homeImages[2].alt = LOOKS[0].name + '的服装细节';
const cursorEl = document.getElementById('cursor');
const cursorRing = document.getElementById('cursorRing');
const cursorDot = document.getElementById('cursorDot');

// ============================================================================
// Custom GLSL Shaders:
// 1) Volumetric Architectural Sunbeam Column (Soft Slit Core + Floating Dust Shimmer)
// 2) Radiant Elliptical Floor Sunlight Pool + Soft Garment Shadow
// 3) Sunlit Editorial Garment Cutout
// ============================================================================

const LIGHT_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BEAM_FRAG = `
  precision highp float;
  varying vec2 vUv;

  uniform float uTime;
  uniform float uPhase;
  uniform float uOpacity;
  uniform float uHover;
  uniform float uViewportHeight;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    if (uOpacity < 0.004) discard;

    // Horizontal profile: crisp architectural skylight slit core + soft volumetric daylight halo
    float nx = (vUv.x - 0.5) * 2.0; // -1..+1
    float focusTight = 1.0 + uHover * 0.28;
    float outerShaft = exp(-nx * nx * 4.4 * focusTight);
    float slitCore = exp(-nx * nx * 24.0 * focusTight) * 0.42;

    // Vertical profile: bright near skylight top, gently softens near floor contact (y=0)
    float botFade = smoothstep(0.0, 0.14, vUv.y);
    float topFade = 1.0 - smoothstep(0.82, 1.0, vUv.y);

    // Subtle organic drifting sunlit atmospheric shimmer inside the beam
    float drift1 = noise(vec2(vUv.x * 4.5 + uPhase, vUv.y * 2.8 - uTime * 0.18));
    float drift2 = noise(vec2(vUv.x * 11.0 - uTime * 0.08, vUv.y * 7.5 - uTime * 0.26));
    float shimmer = 0.84 + drift1 * 0.22 + drift2 * 0.12;

    float intensity = (outerShaft * 0.62 + slitCore) * botFade * topFade * shimmer;
    float screenY = 1.0 - gl_FragCoord.y / uViewportHeight;
    float belowTitle = smoothstep(0.135, 0.34, screenY);
    float alpha = clamp(intensity * (0.58 + uHover * 0.28) * uOpacity * belowTitle, 0.0, 0.85);
    if (alpha < 0.003) discard;

    // Pure luminous warm Parisian afternoon daylight
    vec3 sunCol = mix(vec3(0.99, 0.975, 0.935), vec3(1.0, 0.995, 0.975), slitCore * 2.0);
    gl_FragColor = vec4(sunCol, alpha);
    #include <colorspace_fragment>
  }
`;

// Luminous elliptical sunlight pool projected onto honed travertine runway floor + soft inner shadow
const POOL_FRAG = `
  precision highp float;
  varying vec2 vUv;

  uniform float uPoolOpacity;
  uniform float uShadowOpacity;
  uniform float uHover;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r2 = dot(p, p);

    // Crisp sunlit gallery floor pool (soft architectural skylight projection on limestone!)
    float lightDisk = exp(-r2 * 3.1) * (0.64 + uHover * 0.24) * uPoolOpacity;
    float lightRim = exp(-pow((sqrt(r2) - 0.56) * 6.5, 2.0)) * 0.14 * uPoolOpacity;

    // Delicate dark contact shadow of the floating garment nestled gently off-center inside the sun pool
    vec2 sp = p - vec2(-0.14, 0.06);
    float shadow = exp(-dot(sp, sp) * 7.5) * 0.24 * uShadowOpacity;

    float outA = clamp(max(lightDisk + lightRim, shadow), 0.0, 0.88);
    if (outA < 0.004) discard;

    vec3 sunPoolCol = vec3(1.0, 0.99, 0.96);
    vec3 shadowCol = vec3(0.18, 0.16, 0.14);
    float shadowMix = clamp(shadow / max(lightDisk + shadow, 0.001), 0.0, 0.65);
    vec3 col = mix(sunPoolCol, shadowCol, shadowMix);

    gl_FragColor = vec4(col, outA);
    #include <colorspace_fragment>
  }
`;

const GARMENT_VERT = `
  varying vec2 vUv;
  uniform float uVelocity;
  uniform float uHover;
  uniform float uTime;
  uniform float uPhase;
  uniform float uPassZone;

  void main() {
    vUv = uv;
    vec3 pos = position;

    float nx = (uv.x - 0.5) * 2.0;
    float ny = (uv.y - 0.5) * 2.0;

    float vel = clamp(uVelocity, -2.0, 2.0);
    pos.z += vel * 0.055 * nx * (0.45 + 0.55 * (1.0 - abs(ny)));
    pos.z += sin(uTime * 1.1 + uPhase + uv.y * 2.6) * 0.012 * (1.0 - uPassZone * 0.5);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const GARMENT_FRAG = `
  precision highp float;
  varying vec2 vUv;

  uniform sampler2D uMap;
  uniform float uBokeh;
  uniform float uHover;
  uniform float uMistAmount;
  uniform vec3 uMistColor;
  uniform float uOpacity;
  uniform float uPassZone;
  uniform float uTime;

  vec4 sampleGarmentBokeh(sampler2D tex, vec2 uv, float radius) {
    if (radius < 0.0007) {
      return texture2D(tex, uv);
    }
    vec4 center = texture2D(tex, uv);
    vec3 accRGB = center.rgb * center.a * 2.0;
    float accA = center.a * 2.0;
    float weight = 2.0;

    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.78539816;
      vec2 off = vec2(cos(a), sin(a)) * radius;
      vec4 s = texture2D(tex, clamp(uv + off, 0.002, 0.998));
      accRGB += s.rgb * s.a;
      accA += s.a;
      weight += 1.0;
    }
    float outA = accA / weight;
    vec3 outRGB = outA > 0.004 ? (accRGB / max(accA, 0.004)) : center.rgb;
    return vec4(outRGB, outA);
  }

  void main() {
    vec2 uv = (vUv - 0.5) / (1.0 + uHover * 0.045) + 0.5;
    if (uv.x < 0.005 || uv.x > 0.995 || uv.y < 0.005 || uv.y > 0.995) discard;

    vec4 texel = sampleGarmentBokeh(uMap, uv, uBokeh);
    if (texel.a < 0.04) discard;

    vec3 col = texel.rgb;

    float topSun = smoothstep(0.35, 1.0, vUv.y) * (0.06 + uHover * 0.08);
    col += vec3(1.0, 0.98, 0.93) * topSun * (1.0 - uPassZone);

    col = mix(col, uMistColor, clamp(uMistAmount * 0.78, 0.0, 0.85));

    float finalAlpha = texel.a * uOpacity;
    if (finalAlpha < 0.02) discard;

    gl_FragColor = vec4(col, finalAlpha);
    #include <colorspace_fragment>
  }
`;

// ============================================================================
// Three.js Renderer, Studio Environment, Lighting & Travertine Gallery Runway
// ============================================================================

function createRenderer() {
  const options = { alpha: true, antialias: true, powerPreference: 'high-performance' };
  try {
    const context = canvas.getContext('webgl2', options);
    if (!context) return null;
    const renderer = new THREE.WebGLRenderer({ ...options, canvas, context });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    return renderer;
  } catch (error) {
    console.warn('无法初始化展台，切换到二维走秀。', error);
    return null;
  }
}

const renderer = createRenderer();
let flatContext = null;
if (!renderer) {
  const flatCanvas = canvas.cloneNode(false);
  canvas.replaceWith(flatCanvas);
  flatContext = flatCanvas.getContext('2d');
}

const scene = new THREE.Scene();
const fogColor = new THREE.Color('#DDD6CA');
scene.fog = new THREE.FogExp2(fogColor, 0.038);

// Gently deepen HTML gallery backdrop by ~8% so the luminous sunlit columns & floor sun-pools pop with museum chiaroscuro!
document.documentElement.style.setProperty('--bg-top', '#e4ddd2');
document.documentElement.style.setProperty('--bg-mid', '#dbd3c7');
document.documentElement.style.setProperty('--bg-bottom', '#cfc6b8');

function buildStudioEnvironment() {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#DDD6CA');

  const skyPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color('#FFFFFF').multiplyScalar(2.2), side: THREE.DoubleSide })
  );
  skyPanel.position.set(0, 8, 0);
  skyPanel.rotation.x = Math.PI * 0.5;
  envScene.add(skyPanel);

  const bounceFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshBasicMaterial({ color: '#C8BFB2', side: THREE.DoubleSide })
  );
  bounceFloor.position.set(0, -6, 0);
  bounceFloor.rotation.x = -Math.PI * 0.5;
  envScene.add(bounceFloor);

  const darkStripMat = new THREE.MeshBasicMaterial({ color: '#302C28', side: THREE.DoubleSide });
  for (const x of [-9, 9]) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 14), darkStripMat);
    strip.position.set(x, 1, -2);
    strip.rotation.y = x < 0 ? Math.PI * 0.42 : -Math.PI * 0.42;
    envScene.add(strip);
  }

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt.texture;
}

if (renderer) scene.environment = buildStudioEnvironment();
scene.environmentIntensity = 0.60;

const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 70);
camera.position.set(0, 1.56, 7.35);
camera.lookAt(0, 1.62, -0.5);

const hemiLight = new THREE.HemisphereLight('#FFFBF4', '#BFB6A8', 1.02);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight('#FFF6E8', 2.25);
keyLight.position.set(4.5, 9.8, 5.2);
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight('#F9ECDA', 1.35);
rimLight.position.set(-4.6, 5.4, -5.6);
scene.add(rimLight);

const fillLight = new THREE.DirectionalLight('#E8EDF4', 0.48);
fillLight.position.set(-3.2, 2.0, 6.2);
scene.add(fillLight);

// --- Infinite Seamless Honed-Travertine Runway Floor (calm museum stone shadow to let sun-pools shine!) ---
const runwayUniforms = { uScrollZ: { value: 0 } };

const runwayMat = new THREE.MeshStandardMaterial({
  color: new THREE.Color('#DDD5C8'),
  roughness: 0.48,
  metalness: 0.04,
  transparent: true,
});

runwayMat.onBeforeCompile = (shader) => {
  shader.uniforms.uScrollZ = runwayUniforms.uScrollZ;
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
      varying vec3 vFloorPos;`
    )
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vFloorPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
    );

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      uniform float uScrollZ;
      varying vec3 vFloorPos;

      float stoneHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float stoneNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(stoneHash(i), stoneHash(i + vec2(1.0, 0.0)), u.x),
          mix(stoneHash(i + vec2(0.0, 1.0)), stoneHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }`
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec2 sp = vec2(vFloorPos.x, vFloorPos.z - uScrollZ);
      float grain = stoneNoise(sp * 3.8) * 0.024 + stoneNoise(sp * 14.0) * 0.011;

      float seamZ = abs(fract(sp.y * 0.36) - 0.5);
      float lineZ = 1.0 - smoothstep(0.0, 0.008, seamZ);
      float runwayBand = 1.0 - smoothstep(2.45, 2.55, abs(vFloorPos.x));
      float sideEdge = 1.0 - smoothstep(0.0, 0.020, abs(abs(vFloorPos.x) - 2.5));

      // Center catwalk warm skylight strip
      float catwalkSheen = exp(-vFloorPos.x * vFloorPos.x * 0.28) * 0.048;
      float distFade = 1.0 - smoothstep(4.0, 16.5, -vFloorPos.z);
      float sideFade = 1.0 - smoothstep(9.0, 21.0, abs(vFloorPos.x));

      diffuseColor.rgb += (grain - 0.016 + catwalkSheen) * distFade;
      diffuseColor.rgb -= vec3(0.046) * (lineZ * runwayBand * 0.58 + sideEdge * 0.62) * distFade;
      diffuseColor.a = distFade * sideFade;`
    )
    .replace(
      '#include <colorspace_fragment>',
      `#include <colorspace_fragment>
      // Honed travertine has broken horizontal sediment bands and sparse pores.
      // Apply the last few display tones after the bright gallery is lit.
      float bend = stoneNoise(sp * vec2(0.63, 0.37)) * 0.36;
      float sediment = stoneNoise(vec2(sp.x * 1.4, (sp.y + bend) * 9.5));
      float pores = smoothstep(0.74, 0.96, stoneNoise(sp * vec2(24., 48.)));
      float stoneDetail = (sediment - 0.5) * 0.028 - pores * 0.018;
      stoneDetail -= (lineZ * 0.016 + sideEdge * 0.012) * runwayBand;
      gl_FragColor.rgb += stoneDetail * distFade * vec3(1.0, 0.96, 0.89);`
    );
};

const runwayFloor = new THREE.Mesh(new THREE.PlaneGeometry(54, 62), runwayMat);
runwayFloor.rotation.x = -Math.PI * 0.5;
runwayFloor.position.set(0, 0, -10);
runwayFloor.renderOrder = 1;
scene.add(runwayFloor);

// The central contact shadow tightens briefly at each footfall.
const modelPool = new THREE.Mesh(
  new THREE.PlaneGeometry(2.6, 2.8),
  new THREE.ShaderMaterial({
    vertexShader: LIGHT_VERT,
    fragmentShader: `
      precision highp float;
      varying vec2 vUv;
      uniform float uPulse;
      uniform float uVeil;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r2 = dot(p, p);
        float glow = exp(-r2 * (2.5 - uVeil * 0.65)) * (0.36 + uVeil * 0.44);
        vec2 footprint = p * vec2(2.2 + uPulse * 0.22, 2.6);
        float shadow = exp(-dot(footprint, footprint) * 4.0) * (0.28 + uPulse * 0.09) * (1.0 - uVeil * 0.55);
        float a = clamp(max(glow, shadow), 0.0, 0.85) * (0.95 + uPulse * 0.05);
        if (a < 0.003) discard;
        vec3 col = mix(vec3(1.0, 0.99, 0.95), vec3(0.14, 0.12, 0.10), clamp(shadow / max(glow + shadow, 0.001), 0.0, 0.65));
        gl_FragColor = vec4(col, a);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    uniforms: { uPulse: { value: 0 }, uVeil: { value: 0 } },
  })
);
modelPool.rotation.x = -Math.PI * 0.5;
modelPool.position.set(0, 0.006, 0);
modelPool.renderOrder = 2;
scene.add(modelPool);

// === SCHEME A: Architectural Skylight Light-Veil Occlusion Curtain ===
// Sweeps cleanly across the walking model right as the passing garment crosses
// center (u = FRONT_PASS_U), enveloping shoulders/neck in pure museum daylight
// so the cross-silhouette outfit change happens invisibly inside the light core.
const passVeilMat = new THREE.ShaderMaterial({
  vertexShader: LIGHT_VERT,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;

    uniform float uVeil;
    uniform float uSweepX;
    uniform float uTime;
    uniform float uViewportHeight;

    float vHash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }
    float vNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(vHash(i), vHash(i + vec2(1.0, 0.0)), u.x),
        mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    void main() {
      if (uVeil < 0.004) discard;

      // Sweeping horizontal coordinate centered on the passing garment's shaft
      float nx = (vUv.x - 0.5 - uSweepX) * 2.0;

      // Wide luminous core covers full shoulder width + feathered architectural halo
      float widthTight = mix(4.6, 2.35, uVeil);
      float coreShaft = exp(-nx * nx * widthTight);
      float innerSlit = exp(-nx * nx * 8.5) * 0.55;
      float softHalo = exp(-nx * nx * 1.15) * 0.34;

      // Vertical architectural fade: melts cleanly into travertine floor & below masthead title
      float botFade = smoothstep(0.0, 0.09, vUv.y);
      float topFade = 1.0 - smoothstep(0.80, 1.0, vUv.y);
      float screenY = 1.0 - gl_FragCoord.y / max(uViewportHeight, 1.0);
      float belowTitle = smoothstep(0.14, 0.27, screenY);

      // Subtle floating sunlit dust shimmer
      float n1 = vNoise(vec2(vUv.x * 5.0, vUv.y * 3.2 - uTime * 0.35));
      float n2 = vNoise(vec2(vUv.x * 13.0 + uTime * 0.12, vUv.y * 8.5 - uTime * 0.48));
      float shimmer = 0.90 + n1 * 0.14 + n2 * 0.07;

      // Peak luminous occlusion right over shoulders/neck/torso (~0.97 alpha at apex)
      float shape = (coreShaft * 0.92 + innerSlit + softHalo) * botFade * topFade * belowTitle * shimmer;
      float peakCurve = pow(clamp(uVeil, 0.0, 1.0), 0.72);
      float alpha = clamp(shape * peakCurve * 1.18, 0.0, 0.985);
      if (alpha < 0.003) discard;

      // Pure warm Parisian alabaster-ivory gallery sunlight matching the travertine space
      vec3 edgeCol = vec3(0.96, 0.94, 0.90);
      vec3 coreCol = vec3(1.0, 0.994, 0.978);
      vec3 col = mix(edgeCol, coreCol, clamp(coreShaft + innerSlit * 0.6, 0.0, 1.0));

      gl_FragColor = vec4(col, alpha);
      #include <colorspace_fragment>
    }
  `,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  uniforms: {
    uVeil: { value: 0 },
    uSweepX: { value: 0 },
    uTime: { value: 0 },
    uViewportHeight: { value: 1 },
  },
});

const passVeilGeo = new THREE.PlaneGeometry(4.2, 6.4);
passVeilGeo.translate(0, 3.2, 0);
const passVeilMesh = new THREE.Mesh(passVeilGeo, passVeilMat);
passVeilMesh.position.set(0, 0.0, 0.42);
passVeilMesh.rotation.z = -0.055; // Subtle gallery skylight angle matching the columns
passVeilMesh.renderOrder = 48;
passVeilMesh.visible = false;
scene.add(passVeilMesh);

// ============================================================================
// Continuous runway footage, filmed head to toe and matted as one subject.
// ============================================================================

const figure = new THREE.Sprite(new THREE.SpriteMaterial({
  transparent: true,
  depthWrite: false,
  fog: false,
  toneMapped: false,
}));
figure.center.set(0.5, SOLE_MARGIN);
figure.position.set(0, 0.008, 0);
figure.scale.set(1.76, 3.52, 1);
figure.renderOrder = 36;
figure.visible = false;
scene.add(figure);

// Scheme C: second sprite for the outgoing runway model walking past the camera
// while the incoming model strides forward out of the backlit gallery depth.
const outgoingFigure = new THREE.Sprite(new THREE.SpriteMaterial({
  transparent: true,
  depthWrite: false,
  fog: false,
  toneMapped: false,
}));
outgoingFigure.center.set(0.5, SOLE_MARGIN);
outgoingFigure.position.set(0, 0.008, 0);
outgoingFigure.scale.set(1.76, 3.52, 1);
outgoingFigure.renderOrder = 39;
outgoingFigure.visible = false;
scene.add(outgoingFigure);

const film = createRunwayFilm(figure, Boolean(renderer), showroom, showLoadError, outgoingFigure);
const projected = new THREE.Vector3();
const flatProjection = { x: 0, y: 0, unit: 1 };
const shoePoint = new THREE.Vector3();

function positionContactShadow(sole) {
  // The screen-aligned figure has depth only through perspective. Intersect
  // the sightline through the shoe with the floor to place its contact shadow.
  shoePoint.set(
    (sole.x - figure.center.x) * figure.scale.x,
    (1 - sole.y - figure.center.y) * figure.scale.y,
    0
  ).applyQuaternion(camera.quaternion).add(figure.position);
  const floorFraction = (camera.position.y - 0.006) / (camera.position.y - shoePoint.y);
  modelPool.position.lerpVectors(camera.position, shoePoint, floorFraction);
}

// Project the same sprite and meshes for the 2D renderer, including camera parallax.
function projectFlatPoint(point) {
  const { width, height } = flatContext.canvas;
  projected.copy(point).applyMatrix4(camera.matrixWorldInverse);
  flatProjection.unit = height * camera.projectionMatrix.elements[5] / (-2 * projected.z);
  projected.applyMatrix4(camera.projectionMatrix);
  flatProjection.x = (projected.x + 1) * width / 2;
  flatProjection.y = (1 - projected.y) * height / 2;
  return flatProjection;
}

function makeFlatBeam() {
  const tile = document.createElement('canvas');
  tile.width = 64;
  tile.height = 192;
  const ctx = tile.getContext('2d');
  const shaft = ctx.createLinearGradient(0, 0, tile.width, 0);
  shaft.addColorStop(0, 'rgba(255, 251, 241, 0)');
  shaft.addColorStop(0.5, 'rgba(255, 251, 241, .40)');
  shaft.addColorStop(1, 'rgba(255, 251, 241, 0)');
  ctx.fillStyle = shaft;
  ctx.fillRect(0, 0, tile.width, tile.height);
  ctx.globalCompositeOperation = 'destination-in';
  const ends = ctx.createLinearGradient(0, 0, 0, tile.height);
  ends.addColorStop(0, 'transparent');
  ends.addColorStop(0.30, 'black');
  ends.addColorStop(0.92, 'black');
  ends.addColorStop(1, 'transparent');
  ctx.fillStyle = ends;
  ctx.fillRect(0, 0, tile.width, tile.height);
  return tile;
}

const flatBeam = flatContext && makeFlatBeam();

function drawFlatLight(item) {
  if (!item.beamGroup.visible) return;
  const ctx = flatContext;
  const { x, y, unit } = projectFlatPoint(item.poolMesh.position);
  const radius = unit * item.beamGroup.scale.x * 0.82;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = item.poolMat.uniforms.uPoolOpacity.value;
  ctx.save();
  ctx.scale(radius * 1.15, radius * 0.16);
  const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  pool.addColorStop(0, 'rgba(255, 249, 232, .60)');
  pool.addColorStop(1, 'rgba(255, 249, 232, 0)');
  ctx.fillStyle = pool;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
  ctx.globalAlpha = item.beamMat.uniforms.uOpacity.value;
  ctx.rotate(-item.beamGroup.rotation.z);
  const beamHeight = Math.max(1, y - ctx.canvas.height * 0.135);
  ctx.drawImage(flatBeam, -radius, -beamHeight, radius * 2, beamHeight);
  ctx.restore();
}

const flatDrawOrder = [];
const flatFloorPoint = new THREE.Vector3();

function drawFlatStoneFloor() {
  const ctx = flatContext;
  const rowLength = 1 / 0.36;
  const scroll = runwayUniforms.uScrollZ.value;
  const firstRow = Math.floor((-14 - scroll) / rowLength);
  const lastRow = Math.floor((4.8 - scroll) / rowLength);
  for (let row = firstRow; row <= lastRow; row++) {
    const z = row * rowLength + scroll;
    const depth = THREE.MathUtils.smoothstep(z, -14, -2);
    ctx.strokeStyle = `rgba(108, 96, 76, ${0.07 * depth})`;
    ctx.lineWidth = Math.max(0.6, ctx.canvas.height / 900);
    ctx.beginPath();
    let point = projectFlatPoint(flatFloorPoint.set(-2.5, 0, z));
    ctx.moveTo(point.x, point.y);
    point = projectFlatPoint(flatFloorPoint.set(2.5, 0, z));
    ctx.lineTo(point.x, point.y);
    ctx.stroke();

    ctx.strokeStyle = `rgba(147, 128, 99, ${0.06 * depth})`;
    ctx.beginPath();
    for (let mark = 0; mark < 9; mark++) {
      const seed = row * 17 + mark * 2.72;
      const x = Math.sin(seed * 9.72) * 5.6;
      const zMark = z + (Math.cos(seed * 1.61) + 1) * rowLength * 0.49;
      if (zMark > 5.5) continue;
      point = projectFlatPoint(flatFloorPoint.set(x, 0, zMark));
      ctx.moveTo(point.x, point.y);
      point = projectFlatPoint(flatFloorPoint.set(x + 0.07 + 0.13 * Math.cos(seed), 0, zMark + Math.sin(seed) * 0.018));
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
  }
}

function drawFlatGarments(inFront) {
  const ctx = flatContext;
  for (const item of flatDrawOrder) {
    if (!item.group.visible || (item.garmentMesh.renderOrder > figure.renderOrder) !== inFront) continue;
    drawFlatLight(item);
    const material = item.garmentMat.uniforms;
    const image = material.uMap.value?.image;
    if (!image) continue;
    const { x, y, unit } = projectFlatPoint(item.garmentMesh.getWorldPosition(projected));
    const w = unit * 1.12 * item.group.scale.x * Math.cos(item.group.rotation.y);
    const h = unit * 1.5 * item.group.scale.y;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-item.group.rotation.z);
    ctx.globalAlpha = material.uOpacity.value * (1 - material.uMistAmount.value * 0.68);
    ctx.drawImage(image, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
}

function drawFlatRunway(contact, sole) {
  const ctx = flatContext;
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  camera.updateMatrixWorld();
  scene.updateMatrixWorld();
  const { x, y, unit } = projectFlatPoint(figure.position);
  const displayWidth = figure.scale.x * unit;
  const displayHeight = figure.scale.y * unit;
  const left = x - figure.center.x * displayWidth;
  const top = y - (1 - figure.center.y) * displayHeight;
  flatDrawOrder.sort((a, b) => a.group.position.z - b.group.position.z);
  ctx.clearRect(0, 0, width, height);
  drawFlatStoneFloor();
  drawFlatGarments(false);
  ctx.save();
  ctx.translate(
    left + sole.x * displayWidth,
    top + sole.y * displayHeight
  );
  ctx.scale(displayWidth * (0.27 - contact * 0.025), displayHeight * 0.014);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shadow.addColorStop(0, `rgba(47, 39, 32, ${0.23 + 0.05 * contact})`);
  shadow.addColorStop(1, 'rgba(47, 39, 32, 0)');
  ctx.fillStyle = shadow;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
  const frame = film.frameForCanvas();
  if (frame) ctx.drawImage(frame, left, top, displayWidth, displayHeight);
  drawFlatGarments(true);
}

const textureLoader = new THREE.TextureLoader();

async function loadPieceTexture(look) {
  let texture;
  try {
    texture = await textureLoader.loadAsync(look.piece);
  } catch {
    throw new Error(`无法读取“${look.name}”的商品图。`);
  }
  texture.colorSpace = THREE.SRGBColorSpace;
  if (renderer) texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

const sunColumns = [];
const beamViewportHeight = { value: 1 };
const hitTargets = [];
const pieceTextures = [];
const pieceHalfWidths = [];
const hoverVals = new Array(ORBIT_SLOTS).fill(0);

function measurePieceHalfWidth(texture, ctx) {
  if (!texture || !ctx) return 0.56;
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(texture.image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let extent = 0;
  for (let n = 0; n < width * height; n++) {
    if (pixels[n * 4 + 3] > 16) extent = Math.max(extent, Math.abs(n % width + 0.5 - width / 2));
  }
  return 1.12 * (extent + 1) / width;
}

async function buildSunbeamColumns() {
  const textures = await Promise.all(LOOKS.map(loadPieceTexture));
  pieceTextures.push(...textures);
  const swatch = document.createElement('canvas');
  swatch.width = 64;
  swatch.height = 85;
  const swatchContext = swatch.getContext('2d', { willReadFrequently: true });
  pieceHalfWidths.push(...textures.map(texture => measurePieceHalfWidth(texture, swatchContext)));

  const garmentGeo = new THREE.PlaneGeometry(1.12, 1.50, 20, 24);
  // Tall volumetric light column stretching from floor (y=0) straight up into sunlit gallery ceiling (y=6.8)
  const beamGeo = new THREE.PlaneGeometry(1.68, 6.8);
  beamGeo.translate(0, 3.4, 0);
  const poolGeo = new THREE.PlaneGeometry(2.35, 2.35);

  const hitGeo = new THREE.BoxGeometry(1.12, 1.60, 0.24);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });

  for (let idx = 0; idx < ORBIT_SLOTS; idx++) {
    const group = new THREE.Group();

    // 1. Real High-Fashion Editorial Garment Floating Inside the Light Column
    const garmentMat = new THREE.ShaderMaterial({
      vertexShader: GARMENT_VERT,
      fragmentShader: GARMENT_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uMap: { value: textures[idx] },
        uBokeh: { value: 0 },
        uHover: { value: 0 },
        uVelocity: { value: 0 },
        uTime: { value: 0 },
        uPhase: { value: idx * 1.2566 },
        uPassZone: { value: 0 },
        uMistAmount: { value: 0 },
        uMistColor: { value: fogColor.clone() },
        uOpacity: { value: 1 },
      },
    });
    const garmentMesh = new THREE.Mesh(garmentGeo, garmentMat);
    garmentMesh.position.set(0, -0.02, 0);
    group.add(garmentMesh);

    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.userData.cardIndex = idx;
    group.add(hitMesh);
    hitTargets.push(hitMesh);

    scene.add(group);

    // 2. Vertical Volumetric Architectural Sunbeam Column (world-aligned vertical from y=0 -> ceiling!)
    const beamMat = new THREE.ShaderMaterial({
      vertexShader: LIGHT_VERT,
      fragmentShader: BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: idx * 1.7 },
        uViewportHeight: beamViewportHeight,
        uOpacity: { value: 1 },
        uHover: { value: 0 },
      },
    });

    // Crossed twin volumetric light planes so the column reads cleanly from every camera parallax angle!
    const beamGroup = new THREE.Group();
    const beamA = new THREE.Mesh(beamGeo, beamMat);
    const beamB = new THREE.Mesh(beamGeo, beamMat);
    beamB.rotation.y = Math.PI * 0.5;
    beamGroup.add(beamA, beamB);
    scene.add(beamGroup);

    // 3. Radiant Elliptical Floor Sunlight Pool directly beneath the sunbeam!
    const poolMat = new THREE.ShaderMaterial({
      vertexShader: LIGHT_VERT,
      fragmentShader: POOL_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uPoolOpacity: { value: 1 },
        uShadowOpacity: { value: 1 },
        uHover: { value: 0 },
      },
    });
    const poolMesh = new THREE.Mesh(poolGeo, poolMat);
    poolMesh.rotation.x = -Math.PI * 0.5;
    poolMesh.position.y = 0.008;
    poolMesh.renderOrder = 3;
    scene.add(poolMesh);

    sunColumns[idx] = {
      group,
      garmentMesh,
      garmentMat,
      beamGroup,
      beamA,
      beamB,
      beamMat,
      poolMesh,
      poolMat,
      hitMesh,
    };
  }
  if (flatContext) flatDrawOrder.push(...sunColumns);
}

// ============================================================================
// Interaction & Helical Pass-Through State
// ============================================================================

const state = {
  ready: false,
  inHome: false,
  entering: false,

  helixPos: 0,
  helixMotion: 0,
  wornStep: 0,
  helixTarget: 0,
  helixVel: 0,
  lastScrollTime: 0,
  snapLocked: true,

  pointerVisible: false,
  rawX: window.innerWidth * 0.5,
  rawY: window.innerHeight * 0.5,
  ringX: window.innerWidth * 0.5,
  ringY: window.innerHeight * 0.5,
  ndcX: 0,
  ndcY: 0,
  smoothNdcX: 0,
  smoothNdcY: 0,
  hoveredCard: -1,
  hoveringUI: false,

  isDragging: false,
  lastDragX: 0,
  lastDragY: 0,
  dragDistance: 0,

  magX: 0,
  magY: 0,
  magTargetX: 0,
  magTargetY: 0,

  intro: 0,
  introStart: 0,

  time: 0,
  lastFrame: performance.now(),
};

const raycaster = new THREE.Raycaster();
const pointerVec = new THREE.Vector2();
const targetFogColor = new THREE.Color(LOOKS[0].fogHex);

function easeOutExpo(t) {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

function mod(n, m) {
  return ((n % m) + m) % m;
}

function updateRail(activeIndex) {
  railTicks.forEach((tick, i) => {
    tick.classList.toggle('is-active', i === activeIndex);
    if (i === activeIndex) tick.setAttribute('aria-current', 'true');
    else tick.removeAttribute('aria-current');
  });
  if (rail.classList.contains('rail--many')) {
    railTicks[activeIndex].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let autoplayEnabled;
let nextFootfall = null;

function setAutoplay(enabled) {
  autoplayEnabled = enabled && LOOK_COUNT > 1;
  nextFootfall = null;
  autoplayToggle.setAttribute('aria-pressed', String(autoplayEnabled));
  autoplayToggle.title = autoplayEnabled ? '暂停自动换装' : '开启自动换装';
}

setAutoplay(!reducedMotion.matches);
autoplayToggle.addEventListener('click', () => setAutoplay(!autoplayEnabled));
reducedMotion.addEventListener('change', () => setAutoplay(!reducedMotion.matches));

function advanceAutoplay(walkTime, frameSeconds) {
  if (!autoplayEnabled || state.intro < 1 || state.entering || state.isDragging || !state.snapLocked) return;
  if (nextFootfall === null) {
    // Give manual navigation time to settle before starting a fresh count.
    if (state.wornStep !== state.helixTarget || Math.abs(state.helixMotion - state.helixTarget) > 0.02) return;
    nextFootfall = (Math.ceil(walkTime / FOOTSTEP_MS) + STEPS_PER_LOOK) * FOOTSTEP_MS;
  }
  const approachStart = nextFootfall - PASS_LEAD_MS;
  if (walkTime < approachStart) return frameSeconds;
  state.helixTarget += 1;
  // After a long frame, advance once and give the next outfit its full dwell.
  const currentBeat = Math.ceil(walkTime / FOOTSTEP_MS) * FOOTSTEP_MS;
  nextFootfall = Math.max(nextFootfall, currentBeat) + STEPS_PER_LOOK * FOOTSTEP_MS;
  // Start inside this frame so a slow display still crosses on the filmed footfall.
  return (walkTime - approachStart) / 1000;
}

function windThroughFront(cardIndex) {
  if (!state.ready || state.inHome || state.entering) return;
  nextFootfall = null;
  const curMod = mod(state.helixTarget, LOOK_COUNT);
  const desiredMod = mod(cardIndex, LOOK_COUNT);
  let diff = desiredMod - curMod;
  if (diff > LOOK_COUNT * 0.5) diff -= LOOK_COUNT;
  if (diff < -LOOK_COUNT * 0.5) diff += LOOK_COUNT;
  state.helixTarget += diff;
  state.snapLocked = true;
}

function enterHome(e) {
  if (e) e.preventDefault();
  if (state.inHome || state.entering) return;
  state.entering = true;
  document.body.classList.add('is-entering');
  window.setTimeout(() => {
    state.inHome = true;
    state.entering = false;
    document.body.classList.add('is-home');
    homeShell.setAttribute('aria-hidden', 'false');
    syncPlayback();
  }, 360);
}

function returnToLanding() {
  if (!state.inHome) return;
  state.inHome = false;
  homeShell.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('is-home');
  syncPlayback();
  window.setTimeout(() => {
    document.body.classList.remove('is-entering');
  }, 220);
}

enterBtn.addEventListener('click', enterHome);
backBtn.addEventListener('click', returnToLanding);

function isUIElement(el) {
  return Boolean(el && el.closest('a, button'));
}

function scrollOrbit(delta) {
  nextFootfall = null;
  state.helixTarget += delta;
  state.snapLocked = false;
  state.lastScrollTime = performance.now();
}

window.addEventListener(
  'wheel',
  (e) => {
    if (!state.ready || state.inHome || state.entering || e.ctrlKey) return;
    if (rail.classList.contains('rail--many') && rail.contains(e.target)) return;
    e.preventDefault();
    const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const normDelta = e.deltaMode === 1 ? rawDelta * 28 : e.deltaMode === 2 ? rawDelta * 240 : rawDelta;
    // A 145px wheel movement reliably advances one look even on gentle flicks.
    scrollOrbit(normDelta / 145);
  },
  { passive: false }
);

window.addEventListener('pointermove', (e) => {
  const w = Math.max(window.innerWidth, 1);
  const h = Math.max(window.innerHeight, 1);

  if (!state.pointerVisible && e.pointerType === 'mouse') {
    state.pointerVisible = true;
    state.ringX = e.clientX;
    state.ringY = e.clientY;
    cursorEl.classList.add('is-visible');
  }

  state.rawX = e.clientX;
  state.rawY = e.clientY;
  state.ndcX = (e.clientX / w) * 2 - 1;
  state.ndcY = -((e.clientY / h) * 2 - 1);

  if (state.inHome && state.pointerVisible) {
    // The runway is asleep here; the home controls still have a responsive pointer.
    const position = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
    state.ringX = e.clientX;
    state.ringY = e.clientY;
    cursorDot.style.transform = position;
    cursorRing.style.transform = `${position} scale(${state.hoveringUI ? 1.5 : 1})`;
  }

  if (state.isDragging && e.isPrimary && !state.inHome) {
    const dx = e.clientX - state.lastDragX;
    const dy = e.clientY - state.lastDragY;
    state.dragDistance += Math.hypot(dx, dy);
    scrollOrbit(-dx * 0.0036 + dy * 0.0028);
    state.lastDragX = e.clientX;
    state.lastDragY = e.clientY;
  }

  if (!state.inHome) {
    const rect = enterBtn.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);
    const radius = Math.max(rect.width * 0.9, 120);
    if (dist < radius) {
      const pull = (1 - dist / radius) * 0.3;
      state.magTargetX = dx * pull;
      state.magTargetY = dy * pull;
    } else {
      state.magTargetX = 0;
      state.magTargetY = 0;
    }
  }
});

window.addEventListener('pointerdown', (e) => {
  if (!state.ready || state.inHome || state.entering || !e.isPrimary || isUIElement(e.target)) return;
  nextFootfall = null;
  state.isDragging = true;
  state.lastDragX = e.clientX;
  state.lastDragY = e.clientY;
  state.dragDistance = 0;
});

window.addEventListener('pointerup', (e) => {
  if (!e.isPrimary || !state.isDragging) return;
  const wasClick = state.dragDistance < 8;
  state.isDragging = false;

  if (wasClick && !state.inHome) {
    const x = e.clientX / window.innerWidth * 2 - 1;
    const y = 1 - e.clientY / window.innerHeight * 2;
    const index = pickGarment(x, y);
    if (index >= 0) windThroughFront(index);
  }
});

window.addEventListener('pointercancel', () => {
  state.isDragging = false;
});

document.addEventListener('pointerleave', () => {
  state.pointerVisible = false;
  cursorEl.classList.remove('is-visible');
  state.magTargetX = 0;
  state.magTargetY = 0;
  state.isDragging = false;
});

[enterBtn, backBtn, autoplayToggle, ...railTicks].forEach((el) => {
  el.addEventListener('pointerenter', () => {
    state.hoveringUI = true;
    cursorEl.classList.add('is-hover');
  });
  el.addEventListener('pointerleave', () => {
    state.hoveringUI = false;
    cursorEl.classList.remove('is-hover');
  });
});

railTicks.forEach((tick) => {
  tick.addEventListener('click', () => {
    windThroughFront(Number(tick.dataset.index));
  });
});

window.addEventListener('keydown', (e) => {
  if (state.inHome) {
    if (e.key === 'Escape') returnToLanding();
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
    e.preventDefault();
    windThroughFront(Math.round(state.helixTarget) + 1);
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
    e.preventDefault();
    windThroughFront(Math.round(state.helixTarget) - 1);
  } else if (e.key === 'Enter' && !isUIElement(e.target)) {
    enterHome();
  }
});

function resizeStage() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  const density = Math.min(window.devicePixelRatio || 1, 2);
  beamViewportHeight.value = Math.floor(window.innerHeight * density);
  passVeilMat.uniforms.uViewportHeight.value = beamViewportHeight.value;
  if (renderer) {
    renderer.setPixelRatio(density);
    renderer.setSize(window.innerWidth, window.innerHeight);
  } else if (flatContext) {
    flatContext.canvas.width = Math.round(window.innerWidth * density);
    flatContext.canvas.height = Math.round(window.innerHeight * density);
  }
}
window.addEventListener('resize', resizeStage);
resizeStage();

// ============================================================================
// Pure-Air 3.0*PI Helical Runway + Moving Sunbeam Column Choreography
// ============================================================================

function updateOrbit(now, dt, travelSeconds) {
  if (!state.isDragging && !state.snapLocked && now - state.lastScrollTime > 440) {
    state.helixTarget = Math.round(state.helixTarget);
    state.snapLocked = true;
  }
  if (LOOK_COUNT === 1) state.helixTarget = 0;
  const previous = state.helixMotion;
  const chaseRate = state.isDragging ? 12.5 : ORBIT_CHASE_RATE;
  state.helixMotion += (state.helixTarget - previous) * (1 - Math.exp(-chaseRate * travelSeconds));
  const velocity = (state.helixMotion - previous) / Math.max(dt, 0.008);
  state.helixVel += (velocity - state.helixVel) * (1 - Math.exp(-8 * dt));

  // Sample the exact overlap once, even when a fling crosses it between paints.
  // The underlying inertia keeps advancing; the next paint catches up to it.
  const nextStep = Math.floor(state.helixMotion + PASS_OFFSET);
  let morphDir = 1;
  if (nextStep > state.wornStep) {
    state.wornStep++;
    state.helixPos = state.wornStep - PASS_OFFSET;
    morphDir = 1;
  } else if (nextStep < state.wornStep) {
    state.helixPos = state.wornStep - PASS_OFFSET;
    state.wornStep--;
    morphDir = -1;
  } else {
    state.helixPos = state.helixMotion;
    return;
  }
  updateFeaturedLook(morphDir);
}

// The pass just crossed determines the outfit, fog color and selected rail entry.
function updateFeaturedLook(direction = 1) {
  const lookIndex = mod(state.wornStep, LOOK_COUNT);
  film.selectLook(lookIndex, direction);
  targetFogColor.set(LOOKS[lookIndex].fogHex);
  document.body.dataset.look = String(lookIndex);
  document.body.dataset.lookId = LOOKS[lookIndex].id;
  updateRail(lookIndex);
}

function pickGarment(x, y) {
  pointerVec.set(x, y);
  raycaster.setFromCamera(pointerVec, camera);
  const hits = raycaster.intersectObjects(hitTargets, false);
  const hit = hits.find(({ object }) => object.parent.visible);
  return hit ? hit.object.userData.cardIndex : -1;
}

function updateSunbeamHelix(dt) {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const compact = Math.min(1, Math.max(0.56, aspect / 1.48));
  const rearWidth = Math.min(1, aspect / 1.55);
  const portrait = 1 - THREE.MathUtils.smoothstep(aspect, 0.63, 1.14);
  projected.copy(figure.position).applyMatrix4(camera.matrixWorldInverse);
  const walkerX = projected.x / -projected.z;
  const walkerHalfWidth = figure.scale.x * (0.34 - portrait * 0.033) / -projected.z;

  let peakPassZone = 0;
  let peakPassX = 0;

  for (let i = 0; i < ORBIT_SLOTS; i++) {
    const item = sunColumns[i];
    if (!item) continue;
    // Keep the original five positions. Change a slot's garment only across the
    // invisible seam, after it leaves the foreground and before it re-enters.
    const travel = (state.helixPos - i) / ORBIT_SLOTS + ACTIVE_REST_U;
    const lap = Math.floor(travel);
    const u = travel - lap;
    const lookIndex = mod(i + lap * ORBIT_SLOTS, LOOK_COUNT);
    item.hitMesh.userData.cardIndex = lookIndex;
    item.garmentMat.uniforms.uMap.value = pieceTextures[lookIndex];
    item.garmentMesh.visible = Boolean(pieceTextures[lookIndex]);

    let dPass = Math.abs(u - FRONT_PASS_U);
    if (dPass > 0.5) dPass = 1.0 - dPass;
    const passZone = Math.exp(-Math.pow(dPass / 0.044, 2.0));

    const canHover = u > 0.14 && u < 0.92 && passZone < 0.12;
    const targetHover = state.hoveredCard === lookIndex && !state.hoveringUI && canHover ? 1 : 0;
    hoverVals[i] += (targetHover - hoverVals[i]) * (1 - Math.exp(-10 * dt));
    const hv = hoverVals[i];

    // --- Exact 3.0*PI Conical Runway Helix ---
    const baseZ = THREE.MathUtils.lerp(-10.2, 4.1, u);
    const theta = (u - REAR_APEX_U) * 3.0 * Math.PI + Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    const funnel = THREE.MathUtils.lerp(1.55, 3.16, Math.pow(u, 0.95)) * compact;
    const backTuck = Math.exp(-Math.pow((u - REAR_APEX_U) * 9.5, 2.0));
    const radiusX = funnel * (1.0 - backTuck * 0.65);

    // Spread the three rear hangers in perspective. The front pass and both
    // near positions keep their original radius and settling points.
    const farLeft = Math.exp(-Math.pow((u - 0.06) / 0.10, 2));
    const farRight = Math.exp(-Math.pow((u - 0.26) / 0.09, 2));
    const rearOffset = (0.75 * farRight - 6.05 * farLeft - 2.07 * backTuck) * rearWidth;
    const rearParallax = state.smoothNdcX * Math.max(0, -baseZ - 0.5) * 0.10 * rearWidth;
    const rearMask = 1 - THREE.MathUtils.smoothstep(u, 0.52, 0.63);
    const z = THREE.MathUtils.lerp(baseZ, 0.28, passZone) + hv * 0.26;
    const desktopX = sinT * radiusX + (rearOffset - rearParallax) * rearMask;
    // On a phone the shallow side aisles fit garments above and below each
    // other; preserve the same helix angle, depth and physical center pass.
    const side = THREE.MathUtils.clamp(0.79 * Math.tanh(2.6 * sinT) - 0.73 * backTuck * rearMask, -0.81, 0.81);
    const halfViewWidth = (camera.position.z - z) / camera.projectionMatrix.elements[0];
    const x = THREE.MathUtils.lerp(desktopX, side * halfViewWidth, portrait);

    const floatY = Math.sin(state.time * 0.92 + i * 1.4) * 0.055;
    const verticalSpread = (1.26 * farLeft + 1.17 * farRight - 1.05 * backTuck) * rearMask;
    const baseY = THREE.MathUtils.lerp(2.45, 1.34, u) + cosT * 0.22 + floatY + portrait * verticalSpread;
    // The product's opaque upper edge lands below the walker's jaw.
    const y = THREE.MathUtils.lerp(baseY, 1.53, passZone) + hv * 0.12;

    item.group.position.set(x, y, z);
    if (passZone > peakPassZone) {
      peakPassZone = passZone;
      peakPassX = x;
    }

    const orbitYaw = -Math.atan2(x, Math.max(2.6, 8.6 - z)) * 0.65 - sinT * 0.28 * (1 - hv * 0.45);
    const yaw = orbitYaw * (1.0 - passZone * 0.92);
    const pitch = (THREE.MathUtils.lerp(0.08, -0.04, u) + cosT * 0.025) * (1.0 - passZone);
    const roll = (-sinT * 0.05 - Math.max(-0.12, Math.min(0.12, state.helixVel * 0.06))) * (1.0 - passZone * 0.85);
    item.group.rotation.set(pitch, yaw, roll);

    const orbitScale = THREE.MathUtils.lerp(0.80, 0.96, u) * (compact * 0.25 + 0.75) * (1 - 0.33 * portrait);
    // The flat lay spans collar to hem. Only the part passing the body needs
    // to grow to the worn size; keep the five display positions at their scale.
    const overlap = THREE.MathUtils.smoothstep(passZone, 0.10, 1);
    const s = THREE.MathUtils.lerp(orbitScale * (1.0 + hv * 0.06), 1.72, overlap);
    item.group.scale.set(s, s, s);

    const farBlur = Math.max(0, (0.24 - u) / 0.24) * 0.015;
    const nearBlur = Math.max(0, (u - 0.88) / 0.12) * 0.022;
    const bokeh = (farBlur + nearBlur) * (1 - hv * 0.7) * (1 - passZone);

    const fadeIn = THREE.MathUtils.smoothstep(u, 0.008, 0.068);
    const fadeOut = 1.0 - THREE.MathUtils.smoothstep(u, 0.89, 0.985);
    // A rear garment disappears as its silhouette goes behind the walker.
    // Prevent floating scraps at her hands without fading the front change.
    projected.copy(item.group.position).applyMatrix4(camera.matrixWorldInverse);
    const garmentHalfWidth = pieceHalfWidths[lookIndex] * s * (1 + hv * 0.045) / -projected.z;
    const projectedGap = Math.abs(projected.x / -projected.z - walkerX) - walkerHalfWidth - garmentHalfWidth;
    const bodyClearance = THREE.MathUtils.smoothstep(projectedGap, 0, 0.028 - portrait * 0.015);
    const rearDepth = THREE.MathUtils.smoothstep(-z, 0.45, 1.6);
    const backVisibility = THREE.MathUtils.lerp(1, bodyClearance, rearDepth);
    const baseOpacity = fadeIn * fadeOut * (1.0 - backTuck * 0.15) * backVisibility;
    const mistAmt = Math.max(0, (-z - 1.8) / 11.5) * 0.68 * (1 - passZone);

    // === SIGNATURE MAGIC: Sunbeam Column Sweeps & Diffuses -> Pure Garment Passes Through -> Fresh Sunbeam Pours Down at u=0.86! ===
    const beamVis = 1.0 - THREE.MathUtils.smoothstep(passZone, 0.14, 0.62);
    const beamOpacity = baseOpacity * beamVis * (1.0 - mistAmt * 0.45);

    // Sunbeam stands strictly vertical (with ultra-subtle 4° architectural sunlight slant!) right around (x, z)
    item.beamGroup.position.set(x, 0.0, z);
    item.beamGroup.rotation.z = -0.065; // Architectural skylight afternoon angle!
    const beamSpread = (1.0 + (1.0 - beamVis) * 0.45) * orbitScale;
    item.beamGroup.scale.set(beamSpread, 1.0, beamSpread);
    item.beamGroup.visible = beamOpacity > 0.008;

    const depthLayer = Math.round(z * 4);
    const baseOrder = figure.renderOrder + (z < 0 ? Math.min(-3, depthLayer) : depthLayer);
    item.beamA.renderOrder = baseOrder;
    item.beamB.renderOrder = baseOrder;
    item.garmentMesh.renderOrder = baseOrder + 2;

    item.beamMat.uniforms.uTime.value = state.time;
    item.beamMat.uniforms.uOpacity.value = beamOpacity;
    item.beamMat.uniforms.uHover.value = hv;

    // Radiant floor sunlight pool + soft garment contact shadow directly at base of sunbeam!
    const poolOpacity = baseOpacity * beamVis * (1.0 - mistAmt * 0.75);
    item.poolMesh.visible = poolOpacity > 0.008;
    item.poolMesh.position.set(x, 0.008, z);
    const poolScale = (0.92 + hv * 0.12) * orbitScale;
    item.poolMesh.scale.set(poolScale, poolScale * 0.76, 1);
    item.poolMat.uniforms.uPoolOpacity.value = poolOpacity;
    item.poolMat.uniforms.uShadowOpacity.value = poolOpacity * Math.max(0, 1.0 - (y - 0.8) / 2.6);
    item.poolMat.uniforms.uHover.value = hv;

    item.group.visible = baseOpacity > 0.01;
    item.garmentMat.uniforms.uBokeh.value = bokeh;
    item.garmentMat.uniforms.uHover.value = hv;
    item.garmentMat.uniforms.uVelocity.value = state.helixVel;
    item.garmentMat.uniforms.uTime.value = state.time;
    item.garmentMat.uniforms.uPassZone.value = passZone;
    item.garmentMat.uniforms.uMistAmount.value = mistAmt;
    // Scheme C: keep the floating garment light & airy during center cross so the
    // two relaying runway models read cleanly in full 3D depth without clutter.
    const relayPassFade = 1.0 - THREE.MathUtils.smoothstep(passZone, 0.32, 0.92) * 0.55;
    item.garmentMat.uniforms.uMistColor.value.copy(scene.fog.color);
    item.garmentMat.uniforms.uOpacity.value = baseOpacity * relayPassFade;
  }

  // Scheme C uses pure 3D runway depth relay instead of an opaque light curtain.
  passVeilMesh.visible = false;
  modelPool.material.uniforms.uVeil.value = 0;
  film.setMistColor(scene.fog.color);
}

// ============================================================================
// Main 60/120fps Render Loop
// ============================================================================

let frameRequest = null;
let pausedAt = null;

function pauseRunway() {
  if (!state.ready || pausedAt !== null) return;
  nextFootfall = null;
  film.pause();
  pausedAt = state.lastFrame;
  if (frameRequest !== null) cancelAnimationFrame(frameRequest);
  frameRequest = null;
}

function syncPlayback() {
  if (!state.ready) return;
  if (document.hidden || state.inHome) {
    pauseRunway();
    return;
  }
  if (pausedAt !== null) {
    const now = performance.now();
    const pauseDuration = now - pausedAt;
    state.introStart += pauseDuration;
    state.lastScrollTime += pauseDuration;
    state.lastFrame = now;
    pausedAt = null;
  }
  film.play();
  if (frameRequest === null) frameRequest = requestAnimationFrame(tick);
}

document.addEventListener('visibilitychange', syncPlayback);
window.addEventListener('pagehide', pauseRunway);
window.addEventListener('pageshow', syncPlayback);

function tick(timestamp) {
  frameRequest = null;
  if (document.hidden || state.inHome) {
    pauseRunway();
    return;
  }
  const now = Math.max(timestamp, state.lastFrame);
  const frameSeconds = (now - state.lastFrame) / 1000;
  const dt = Math.min(frameSeconds, 0.05);
  state.lastFrame = now;
  state.time += dt;

  const dampFast = 1 - Math.exp(-12 * dt);
  const dampSilk = 1 - Math.exp(-5.2 * dt);

  if (state.ready && state.intro < 1) {
    state.intro = easeOutExpo(Math.min(1, (now - state.introStart) / 1650));
  }

  scene.fog.color.lerp(targetFogColor, 1 - Math.exp(-3.2 * dt));

  state.smoothNdcX += (state.ndcX - state.smoothNdcX) * dampSilk;
  state.smoothNdcY += (state.ndcY - state.smoothNdcY) * dampSilk;

  const camZ = THREE.MathUtils.lerp(8.7, 7.35, state.intro);
  const horizontalParallax = THREE.MathUtils.lerp(0.16, 0.88, THREE.MathUtils.smoothstep(camera.aspect, 0.63, 1.14));
  camera.position.set(
    state.smoothNdcX * horizontalParallax,
    1.56 + state.smoothNdcY * 0.26,
    camZ
  );
  camera.lookAt(0, 1.62, -0.5);
  camera.updateMatrixWorld();

  const walkTime = film.elapsed(now);
  const travelSeconds = advanceAutoplay(walkTime, frameSeconds) ?? dt;
  updateOrbit(now, dt, travelSeconds);
  const walk = film.update(now, walkTime);
  const distanceToFootfall = Math.min(walk.phase, 1 - walk.phase);
  const contact = Math.exp(-Math.pow(distanceToFootfall * 6.5, 2));
  modelPool.material.uniforms.uPulse.value = contact;
  if (renderer) positionContactShadow(walk.sole);
  // Each 0.45-second step advances the floor about 0.37 world units.
  runwayUniforms.uScrollZ.value = walk.elapsed * 0.825 - Math.sin(walk.phase * Math.PI * 2) * 0.012;

  if (state.ready && !state.inHome && !state.hoveringUI && hitTargets.length > 0) {
    const hitIdx = pickGarment(state.ndcX, state.ndcY);
    state.hoveredCard = hitIdx;
    cursorEl.classList.toggle('is-card', hitIdx >= 0);
  } else {
    state.hoveredCard = -1;
    cursorEl.classList.remove('is-card');
  }

  if (sunColumns.length > 0) {
    updateSunbeamHelix(dt);
  }

  const mhX = state.smoothNdcX * -Math.min(20, window.innerWidth * 0.018);
  const mhY = state.smoothNdcY * 6;
  masthead.style.transform = `translate3d(${mhX.toFixed(2)}px, ${mhY.toFixed(2)}px, 0)`;
  const extraTrack = Math.min(0.045, Math.abs(state.helixVel) * 0.025);
  mastheadTitle.style.setProperty('--motion-tracking', `${extraTrack.toFixed(4)}em`);

  state.magX += (state.magTargetX - state.magX) * dampFast;
  state.magY += (state.magTargetY - state.magY) * dampFast;
  enterBtn.style.transform = `translate3d(${state.magX.toFixed(2)}px, ${state.magY.toFixed(2)}px, 0)`;
  portalInner.style.transform = `translate3d(${(state.magX * 0.35).toFixed(2)}px, ${(state.magY * 0.35).toFixed(2)}px, 0)`;

  if (state.pointerVisible) {
    const prevRX = state.ringX;
    const prevRY = state.ringY;
    state.ringX += (state.rawX - state.ringX) * dampFast;
    state.ringY += (state.rawY - state.ringY) * dampFast;

    const rvx = state.ringX - prevRX;
    const rvy = state.ringY - prevRY;
    const rSpeed = Math.min(Math.hypot(rvx, rvy), 26);
    const angle = Math.atan2(rvy, rvx);
    const stretch = state.hoveringUI ? 0 : rSpeed * 0.011;
    const baseS = state.hoveringUI ? 1.5 : state.hoveredCard >= 0 ? 1.24 : 1.0;

    cursorDot.style.transform = `translate3d(${state.rawX.toFixed(1)}px, ${state.rawY.toFixed(1)}px, 0)`;
    cursorRing.style.transform = `translate3d(${state.ringX.toFixed(1)}px, ${state.ringY.toFixed(1)}px, 0) rotate(${angle.toFixed(3)}rad) scale(${(baseS * (1 + stretch)).toFixed(3)}, ${(baseS * (1 - stretch * 0.55)).toFixed(3)})`;
  }

  if (renderer) renderer.render(scene, camera);
  else if (flatContext) drawFlatRunway(contact, walk.sole);
  frameRequest = requestAnimationFrame(tick);
}

// ============================================================================
// Boot
// ============================================================================

async function init() {
  await Promise.all([
    film.start(),
    film.posterReady,
    buildSunbeamColumns(),
  ]);
  state.introStart = performance.now();
  state.lastFrame = state.introStart;
  state.ready = true;
  autoplayToggle.hidden = LOOK_COUNT === 1;
  updateRail(0);
  document.body.classList.remove('is-loading');
  document.body.classList.add('is-ready');
  syncPlayback();
}

init().catch(showLoadError);
