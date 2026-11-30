import * as THREE from './vendor/three.module.js';

// ============================================================================
// FLEETING WORLD — Real-Time 3D Sculptural Couture Runway Model & 5 3D Garments
// ============================================================================
// Shared couture tailoring geometry & PBR fabric shaders used BOTH on the
// continuously walking central 3D model AND as standalone 3D suspended garments
// encapsulated inside the thick beveled optical crystal specimen blocks.

export const OUTFIT_SPECS = [
  // Look 01: Warm Camel-Sand Oversized Double-Faced Wool Coat + Wide Trousers (rich contrast against sunlit limestone)
  {
    name: 'sand-coat',
    coatColor: '#BFA68A',
    coatSheen: '#F4EAE0',
    coatRough: 0.84,
    trouserColor: '#9E876C',
    trouserWidth: 1.38,
    silhouette: 'oversized-coat',
    hasBelt: false,
    hasSleeves: true,
    sleeveWidth: 1.48,
  },
  // Look 02: Luminous Pearl-Ivory Raw-Silk Asymmetric Draped Cape + Warm Taupe Wide Trousers
  {
    name: 'ivory-silk',
    coatColor: '#EFECE5',
    coatSheen: '#FFFFFF',
    coatRough: 0.30,
    trouserColor: '#846E58',
    trouserWidth: 1.44,
    silhouette: 'silk-cape',
    hasBelt: false,
    hasSleeves: false,
  },
  // Look 03: Obsidian Matte Belted Tailored Overcoat + Slim Charcoal Trousers
  {
    name: 'obsidian-overcoat',
    coatColor: '#1E1F22',
    coatSheen: '#5A5E68',
    coatRough: 0.78,
    trouserColor: '#191A1D',
    trouserWidth: 1.16,
    silhouette: 'tailored-belted',
    hasBelt: true,
    beltColor: '#151618',
    hasSleeves: true,
    sleeveWidth: 1.38,
  },
  // Look 04: Deep Bordeaux / Oxblood Sculpted Belted Trench + Obsidian Trousers
  {
    name: 'bordeaux-trench',
    coatColor: '#5A1C26',
    coatSheen: '#AA525E',
    coatRough: 0.70,
    trouserColor: '#1B1A1C',
    trouserWidth: 1.18,
    silhouette: 'flared-trench',
    hasBelt: true,
    beltColor: '#43141B',
    hasSleeves: true,
    sleeveWidth: 1.40,
  },
  // Look 05: Platinum-Mist Monochrome Architectural Cocoon Coat + Slate Trousers
  {
    name: 'platinum-cocoon',
    coatColor: '#B3B5B8',
    coatSheen: '#F2F4F6',
    coatRough: 0.76,
    trouserColor: '#46494E',
    trouserWidth: 1.36,
    silhouette: 'architectural-cape-coat',
    hasBelt: false,
    hasSleeves: true,
    sleeveWidth: 1.44,
  },
];

function createLathe(points, segments = 36) {
  const vecs = points.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  const geo = new THREE.LatheGeometry(vecs, segments);
  geo.computeVertexNormals();
  return geo;
}

// Tapered sculptural limb segment with strictly OUTWARD normals (ordered bottom -len -> top 0)
function createLimbGeo(topR, midR, botR, len, segments = 28) {
  const pts = [
    [0.002, -len - 0.016],
    [botR * 0.72, -len - 0.008],
    [botR, -len],
    [midR, -len * 0.48],
    [topR, 0.0],
    [topR * 0.76, 0.012],
    [0.002, 0.020],
  ];
  return createLathe(pts, segments);
}

// Couture fabric PBR shader with real-time cloth hem sway + horizontal pass-through silk dissolve
function createCoutureFabricMaterial(opts, morphUniforms) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(opts.color),
    roughness: opts.roughness ?? 0.76,
    metalness: opts.metalness ?? 0.02,
    sheen: opts.sheen ?? 0.65,
    sheenRoughness: opts.sheenRoughness ?? 0.55,
    sheenColor: new THREE.Color(opts.sheenColor ?? '#ffffff'),
    clearcoat: opts.clearcoat ?? 0.0,
    side: opts.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1.0,
  });

  mat.userData.swayAmp = opts.swayAmp ?? 0.0;
  mat.userData.swayStartY = opts.swayStartY ?? 0.55;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = morphUniforms.uTime;
    shader.uniforms.uStride = morphUniforms.uStride;
    shader.uniforms.uReveal = morphUniforms.uReveal;
    shader.uniforms.uFadeOut = morphUniforms.uFadeOut;
    shader.uniforms.uMorphDir = morphUniforms.uMorphDir;
    shader.uniforms.uPassGlow = morphUniforms.uPassGlow || { value: 0 };
    shader.uniforms.uSwayAmp = { value: mat.userData.swayAmp };
    shader.uniforms.uSwayStartY = { value: mat.userData.swayStartY };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uStride;
        uniform float uSwayAmp;
        uniform float uSwayStartY;
        varying vec3 vWorldPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        if (uSwayAmp > 0.0001) {
          float hang = clamp((uSwayStartY - transformed.y) / 1.35, 0.0, 1.0);
          float hang2 = hang * hang;
          float wave1 = sin(uStride + transformed.x * 3.8) * 0.65;
          float wave2 = cos(uStride * 2.0 + transformed.z * 4.2 + uTime * 1.1) * 0.35;
          transformed.z -= hang2 * uSwayAmp * (0.55 + 0.45 * abs(wave1));
          transformed.x += hang2 * uSwayAmp * (wave1 * 0.55 + wave2 * 0.25);
        }`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        vec4 worldPosTmp = modelMatrix * mvPosition;
        vWorldPos = worldPosTmp.xyz;
        mvPosition = viewMatrix * worldPosTmp;
        gl_Position = projectionMatrix * mvPosition;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uReveal;
        uniform float uFadeOut;
        uniform float uMorphDir;
        uniform float uPassGlow;
        uniform float uTime;
        varying vec3 vWorldPos;

        float fwHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float fwNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(fwHash(i), fwHash(i + vec2(1.0, 0.0)), u.x),
            mix(fwHash(i + vec2(0.0, 1.0)), fwHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`
      )
      .replace(
        '#include <dithering_fragment>',
        `// Horizontal pass-through silk-wave morph synced with the floating 3D garment slicing across her front
        float xNorm = clamp(0.5 - (vWorldPos.x * uMorphDir) / 1.05, 0.0, 1.0);
        float silkN = fwNoise(vec2(vWorldPos.x * 3.0, vWorldPos.y * 3.4 - uTime * 1.1)) * 0.16;
        float scan = xNorm * 0.84 + silkN;

        float revEdge = uReveal * 1.18;
        if (uReveal < 0.999 && scan > revEdge) discard;

        float outEdge = uFadeOut * 1.18 - 0.04;
        if (uFadeOut > 0.001 && scan < outEdge) discard;

        float glintIn = (uReveal > 0.01 && uReveal < 0.99)
          ? exp(-pow((scan - revEdge) * 14.0, 2.0)) * 0.36
          : 0.0;
        float glintOut = (uFadeOut > 0.01 && uFadeOut < 0.99)
          ? exp(-pow((scan - outEdge) * 14.0, 2.0)) * 0.32
          : 0.0;

        float weave = (fwHash(floor(vWorldPos.xy * 180.0)) - 0.5) * 0.016;
        gl_FragColor.rgb += weave + vec3(0.99, 0.96, 0.91) * (glintIn + glintOut + uPassGlow * 0.16);

        #include <dithering_fragment>`
      );
  };

  mat.customProgramCacheKey = () => `fw-couture-${opts.color}-${opts.swayAmp ?? 0}-${opts.transparent ? 1 : 0}`;
  return mat;
}

function createCoatShell(profilePoints, openHalfAngle = 0.22, segments = 44) {
  const vecs = profilePoints.map(([r, y]) => new THREE.Vector2(Math.max(0.004, r), y));
  const startAngle = openHalfAngle;
  const sweep = Math.PI * 2 - openHalfAngle * 2;
  const geo = new THREE.LatheGeometry(vecs, segments, startAngle, sweep);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, pos.getX(i) * 1.14);
    pos.setZ(i, pos.getZ(i) * 0.82);
  }
  geo.computeVertexNormals();
  return geo;
}

// Sculpted shoulder-draping asymmetric raw-silk poncho (Look 02 — zero NaN, smooth shoulder fall)
function createSilkCapeGeo() {
  const geo = new THREE.CylinderGeometry(1.0, 1.0, 1.26, 56, 34, true);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = Math.max(0.0, Math.min(1.0, (0.63 - y) / 1.26));
    const angle = Math.atan2(x, z);

    let rProfile;
    if (t < 0.16) {
      const k = t / 0.16;
      const easeOut = 1.0 - Math.pow(1.0 - k, 2.6);
      rProfile = 0.088 + (0.335 - 0.088) * easeOut;
    } else {
      const k = (t - 0.16) / 0.84;
      rProfile = 0.335 + 0.045 * Math.sin(k * Math.PI * 0.72) + k * 0.025;
    }

    const foldAmp = Math.max(0.0, (t - 0.10) / 0.90);
    const drapeFolds =
      Math.sin(angle * 5.0 + t * 2.0) * 0.024 * foldAmp +
      Math.cos(angle * 8.0 - t * 2.4) * 0.011 * foldAmp;

    const rX = (rProfile + drapeFolds) * 1.12;
    const rZ = (rProfile + drapeFolds * 0.7) * 0.76;
    const hemDip = Math.sin(angle - 0.7) * 0.21 * t * t;
    pos.setXYZ(i, x * rX, y - hemDip, z * rZ);
  }
  geo.computeVertexNormals();
  return geo;
}

function createLapels(mat, yTop, scale = 1.0) {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(0.11 * scale, -0.05 * scale);
  shape.lineTo(0.14 * scale, -0.34 * scale);
  shape.lineTo(0.03 * scale, -0.52 * scale);
  shape.lineTo(-0.02 * scale, -0.46 * scale);
  shape.lineTo(0.04 * scale, -0.14 * scale);
  shape.closePath();

  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.004,
    bevelSegments: 2,
  });

  const left = new THREE.Mesh(extrude, mat);
  left.position.set(0.025, yTop, 0.155);
  left.rotation.set(-0.14, 0.34, 0.06);
  left.castShadow = true;

  const right = new THREE.Mesh(extrude, mat);
  right.scale.x = -1;
  right.position.set(-0.025, yTop, 0.155);
  right.rotation.set(-0.14, -0.34, -0.06);
  right.castShadow = true;

  g.add(left, right);
  return g;
}

// Shared helper to construct the upper couture garment silhouette (coat / silk cape / belted trench)
function buildTorsoGarmentParts(spec, coatMat, trouserMat, beltMat, parent, register) {
  if (spec.silhouette === 'oversized-coat' || spec.silhouette === 'architectural-cape-coat') {
    const coatGeo = createCoatShell(
      [
        [0.36, -0.84],
        [0.34, -0.45],
        [0.31, -0.05],
        [0.29, 0.34],
        [0.28, 0.64],
        [0.14, 0.77],
        [0.105, 0.78],
      ],
      0.26,
      44
    );
    register(new THREE.Mesh(coatGeo, coatMat), parent);

    const lapels = createLapels(coatMat, 0.73, 1.15);
    parent.add(lapels);
    lapels.traverse((c) => {
      if (c.isMesh) register(c, null);
    });

    const innerGeo = createCoatShell(
      [
        [0.17, -0.10],
        [0.155, 0.14],
        [0.185, 0.44],
        [0.18, 0.66],
        [0.09, 0.74],
      ],
      0,
      32
    );
    register(new THREE.Mesh(innerGeo, trouserMat), parent);

    if (spec.silhouette === 'architectural-cape-coat') {
      const capeletGeo = createCoatShell(
        [
          [0.39, 0.24],
          [0.35, 0.48],
          [0.27, 0.68],
          [0.13, 0.77],
        ],
        0.35,
        40
      );
      register(new THREE.Mesh(capeletGeo, coatMat), parent);
    }
  } else if (spec.silhouette === 'silk-cape') {
    const capeGeo = createSilkCapeGeo();
    const capeMesh = new THREE.Mesh(capeGeo, coatMat);
    capeMesh.position.set(0, 0.16, 0);
    register(capeMesh, parent);

    const collarGeo = createLathe(
      [
        [0.086, 0.72],
        [0.074, 0.78],
        [0.076, 0.82],
      ],
      32
    );
    register(new THREE.Mesh(collarGeo, coatMat), parent);
  } else if (spec.silhouette === 'tailored-belted' || spec.silhouette === 'flared-trench') {
    const isFlared = spec.silhouette === 'flared-trench';
    const coatGeo = createCoatShell(
      [
        [isFlared ? 0.44 : 0.31, -0.96],
        [isFlared ? 0.36 : 0.28, -0.52],
        [0.24, -0.12],
        [0.165, 0.16],
        [0.225, 0.46],
        [0.255, 0.68],
        [0.12, 0.78],
      ],
      0.16,
      44
    );
    register(new THREE.Mesh(coatGeo, coatMat), parent);

    const lapels = createLapels(coatMat, 0.74, 1.0);
    parent.add(lapels);
    lapels.traverse((c) => {
      if (c.isMesh) register(c, null);
    });

    if (spec.hasBelt && beltMat) {
      const beltGeo = new THREE.TorusGeometry(0.188, 0.022, 12, 40);
      beltGeo.scale(1.13, 0.83, 1.0);
      const beltMesh = new THREE.Mesh(beltGeo, beltMat);
      beltMesh.rotation.x = Math.PI * 0.5;
      beltMesh.position.set(0, 0.16, 0);
      register(beltMesh, parent);

      const sashGeo = new THREE.BoxGeometry(0.056, 0.54, 0.012, 2, 12, 1);
      sashGeo.translate(0, -0.27, 0);
      const sashMesh = new THREE.Mesh(sashGeo, beltMat);
      sashMesh.position.set(-0.07, 0.15, 0.168);
      sashMesh.rotation.z = -0.06;
      register(sashMesh, parent);
    }
  }
}

// ============================================================================
// Export 1: Standalone 3D Sculpted Garment for Crystal Specimen Blocks
// ============================================================================
// Exact same 3D couture silhouette & fabric materiality as the walking model —
// suspended weightlessly inside each thick beveled optical acrylic block!

export function createStandaloneGarment(lookIndex) {
  const spec = OUTFIT_SPECS[lookIndex % OUTFIT_SPECS.length];
  const group = new THREE.Group();

  const uniforms = {
    uTime: { value: 0 },
    uStride: { value: 0 },
    uReveal: { value: 1 },
    uFadeOut: { value: 0 },
    uMorphDir: { value: 1 },
    uPassGlow: { value: 0 },
  };

  const coatMat = createCoutureFabricMaterial(
    {
      color: spec.coatColor,
      roughness: spec.coatRough,
      sheen: spec.silhouette === 'silk-cape' ? 0.96 : 0.68,
      sheenRoughness: spec.silhouette === 'silk-cape' ? 0.24 : 0.58,
      sheenColor: spec.coatSheen,
      clearcoat: spec.silhouette === 'silk-cape' ? 0.18 : 0.0,
      doubleSide: true,
      swayAmp: spec.silhouette === 'silk-cape' ? 0.14 : 0.09,
      swayStartY: 0.55,
      transparent: true,
      opacity: 1.0,
    },
    uniforms
  );

  const trouserMat = createCoutureFabricMaterial(
    {
      color: spec.trouserColor,
      roughness: 0.82,
      sheen: 0.35,
      sheenColor: '#EAE4DC',
      doubleSide: true,
      swayAmp: 0.03,
      swayStartY: 0.0,
      transparent: true,
      opacity: 1.0,
    },
    uniforms
  );

  const beltMat = spec.hasBelt
    ? createCoutureFabricMaterial(
        {
          color: spec.beltColor,
          roughness: 0.66,
          sheen: 0.45,
          sheenColor: spec.coatSheen,
          doubleSide: true,
          swayAmp: 0.08,
          swayStartY: 0.25,
          transparent: true,
          opacity: 1.0,
        },
        uniforms
      )
    : null;

  const materials = [coatMat, trouserMat];
  if (beltMat) materials.push(beltMat);

  // Inner garment container centered around y=0 (spans roughly y = -0.98 .. +0.86)
  const rig = new THREE.Group();
  rig.position.set(0, 0.12, 0);
  group.add(rig);

  const register = (mesh, parent) => {
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    if (parent) parent.add(mesh);
    return mesh;
  };

  // 1. Torso coat / draped silk cape / belted trench
  buildTorsoGarmentParts(spec, coatMat, trouserMat, beltMat, rig, register);

  // 2. Sculpted poised empty-hanger sleeves (slightly graceful outward silhouette)
  if (spec.hasSleeves) {
    const sw = spec.sleeveWidth || 1.38;
    for (const s of [1, -1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(s * 0.245, 0.67, -0.01);
      shoulder.rotation.set(0.05, 0, s * 0.075);
      rig.add(shoulder);

      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.068 * sw, 22, 18), coatMat);
      cap.scale.set(0.95, 0.68, 0.90);
      cap.position.set(0, -0.018, 0);
      register(cap, shoulder);

      const upper = new THREE.Mesh(createLimbGeo(0.068 * sw, 0.063 * sw, 0.061 * sw, 0.52, 24), coatMat);
      register(upper, shoulder);

      const elbow = new THREE.Group();
      elbow.position.set(0, -0.50, 0);
      elbow.rotation.x = -0.14;
      shoulder.add(elbow);

      const eCap = new THREE.Mesh(new THREE.SphereGeometry(0.062 * sw, 20, 16), coatMat);
      register(eCap, elbow);

      const fore = new THREE.Mesh(createLimbGeo(0.061 * sw, 0.058 * sw, 0.060 * sw, 0.43, 24), coatMat);
      fore.position.set(0, 0.02, 0);
      register(fore, elbow);
    }
  }

  // 3. Sculpted tailored trouser legs peeking cleanly beneath coat/cape hem (stride silhouette!)
  const tw = spec.trouserWidth || 1.25;
  const waist = new THREE.Mesh(
    createCoatShell(
      [
        [0.215, -0.34],
        [0.21, -0.18],
        [0.185, -0.04],
        [0.155, 0.04],
      ],
      0,
      32
    ),
    trouserMat
  );
  register(waist, rig);

  for (const s of [1, -1]) {
    const leg = new THREE.Group();
    leg.position.set(s * 0.11, -0.26, 0);
    // Subtle suspended runway stride angle
    leg.rotation.set(s > 0 ? -0.10 : 0.08, 0, -s * 0.03);
    rig.add(leg);

    const thigh = new THREE.Mesh(createLimbGeo(0.11 * tw, 0.094 * tw, 0.084 * tw, 0.78, 24), trouserMat);
    register(thigh, leg);

    const calf = new THREE.Mesh(createLimbGeo(0.084 * tw, 0.080 * tw, 0.078 * tw, 0.46, 24), trouserMat);
    calf.position.set(0, -0.76, 0);
    register(calf, leg);
  }

  return {
    group,
    rig,
    uniforms,
    materials,
    setOpacity(alpha) {
      for (const m of materials) {
        m.opacity = alpha;
      }
    },
  };
}

// ============================================================================
// Export 2: Articulated Real-Time 3D Couture Runway Model
// ============================================================================

export class RunwayModel {
  constructor() {
    this.root = new THREE.Group();
    this.stridePhase = 0;
    this.speedMultiplier = 1.0;

    this.skinMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#EFE9E0'),
      roughness: 0.42,
      metalness: 0.0,
      clearcoat: 0.10,
      clearcoatRoughness: 0.45,
      sheen: 0.25,
      sheenColor: new THREE.Color('#FFFBF5'),
    });

    this.hairMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#1B1918'),
      roughness: 0.32,
      metalness: 0.04,
      clearcoat: 0.24,
      clearcoatRoughness: 0.34,
    });

    this.bootMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#1A1918'),
      roughness: 0.34,
      metalness: 0.06,
      clearcoat: 0.30,
      clearcoatRoughness: 0.30,
    });

    this.outfits = [];
    this.activeLook = 0;
    this.prevLook = 0;
    this.morphProgress = 1;

    this._buildBody();
    this._buildOutfits();
    this._activateLookImmediate(0);
  }

  _buildBody() {
    this.pelvis = new THREE.Group();
    this.pelvis.position.set(0, 1.735, 0);
    this.root.add(this.pelvis);

    const hipGeo = createLathe(
      [
        [0.01, -0.14],
        [0.14, -0.1],
        [0.195, 0.0],
        [0.175, 0.12],
        [0.145, 0.22],
      ],
      32
    );
    hipGeo.scale(1.12, 1.0, 0.84);
    const hipMesh = new THREE.Mesh(hipGeo, this.skinMat);
    hipMesh.castShadow = true;
    hipMesh.receiveShadow = true;
    this.pelvis.add(hipMesh);

    this.torso = new THREE.Group();
    this.torso.position.set(0, 0.22, 0);
    this.pelvis.add(this.torso);

    const torsoGeo = createLathe(
      [
        [0.142, 0.0],
        [0.132, 0.14],
        [0.172, 0.34],
        [0.192, 0.50],
        [0.215, 0.66],
        [0.105, 0.76],
        [0.064, 0.81],
      ],
      36
    );
    torsoGeo.scale(1.15, 1.0, 0.78);
    const torsoMesh = new THREE.Mesh(torsoGeo, this.skinMat);
    torsoMesh.castShadow = true;
    torsoMesh.receiveShadow = true;
    this.torso.add(torsoMesh);

    this.headGroup = new THREE.Group();
    this.headGroup.position.set(0, 0.77, 0.01);
    this.torso.add(this.headGroup);

    const neckGeo = createLathe(
      [
        [0.072, -0.02],
        [0.056, 0.05],
        [0.053, 0.11],
        [0.058, 0.145],
      ],
      32
    );
    const neckMesh = new THREE.Mesh(neckGeo, this.skinMat);
    neckMesh.castShadow = true;
    this.headGroup.add(neckMesh);

    const headGeo = createLathe(
      [
        [0.004, 0.115],
        [0.056, 0.148],
        [0.092, 0.22],
        [0.102, 0.30],
        [0.095, 0.37],
        [0.064, 0.42],
        [0.004, 0.445],
      ],
      36
    );
    headGeo.scale(0.92, 1.0, 1.08);
    const headMesh = new THREE.Mesh(headGeo, this.skinMat);
    headMesh.position.set(0, 0.0, 0.014);
    headMesh.castShadow = true;
    this.headGroup.add(headMesh);

    const hairCapGeo = createLathe(
      [
        [0.004, 0.20],
        [0.090, 0.23],
        [0.105, 0.31],
        [0.098, 0.38],
        [0.068, 0.43],
        [0.004, 0.452],
      ],
      36
    );
    hairCapGeo.scale(0.95, 1.0, 1.09);
    const hairCap = new THREE.Mesh(hairCapGeo, this.hairMat);
    hairCap.position.set(0, 0.004, -0.004);
    hairCap.castShadow = true;
    this.headGroup.add(hairCap);

    const bunGeo = new THREE.SphereGeometry(0.056, 24, 20);
    bunGeo.scale(0.95, 0.85, 1.08);
    const bunMesh = new THREE.Mesh(bunGeo, this.hairMat);
    bunMesh.position.set(0, 0.21, -0.105);
    bunMesh.castShadow = true;
    this.headGroup.add(bunMesh);

    this.arms = {};
    for (const side of ['L', 'R']) {
      const s = side === 'L' ? 1 : -1;
      const shoulder = new THREE.Group();
      shoulder.position.set(s * 0.245, 0.67, -0.01);
      this.torso.add(shoulder);

      const upperMesh = new THREE.Mesh(createLimbGeo(0.054, 0.044, 0.038, 0.50), this.skinMat);
      upperMesh.castShadow = true;
      shoulder.add(upperMesh);

      const elbow = new THREE.Group();
      elbow.position.set(0, -0.50, 0);
      shoulder.add(elbow);

      const foreMesh = new THREE.Mesh(createLimbGeo(0.038, 0.031, 0.024, 0.46), this.skinMat);
      foreMesh.castShadow = true;
      elbow.add(foreMesh);

      const handGeo = new THREE.SphereGeometry(0.028, 16, 14);
      handGeo.scale(0.75, 2.35, 0.52);
      const handMesh = new THREE.Mesh(handGeo, this.skinMat);
      handMesh.position.set(0, -0.52, 0.006);
      handMesh.castShadow = true;
      elbow.add(handMesh);

      this.arms[side] = { shoulder, elbow };
    }

    this.legs = {};
    for (const side of ['L', 'R']) {
      const s = side === 'L' ? 1 : -1;
      const hip = new THREE.Group();
      hip.position.set(s * 0.115, -0.05, 0);
      this.pelvis.add(hip);

      const thighMesh = new THREE.Mesh(createLimbGeo(0.095, 0.076, 0.058, 0.78), this.skinMat);
      thighMesh.castShadow = true;
      hip.add(thighMesh);

      const knee = new THREE.Group();
      knee.position.set(0, -0.78, 0);
      hip.add(knee);

      const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.056, 20, 16), this.skinMat);
      kneeCap.castShadow = true;
      knee.add(kneeCap);

      const calfMesh = new THREE.Mesh(createLimbGeo(0.056, 0.052, 0.036, 0.76), this.skinMat);
      calfMesh.castShadow = true;
      knee.add(calfMesh);

      const ankle = new THREE.Group();
      ankle.position.set(0, -0.74, 0);
      knee.add(ankle);

      const bootShaft = new THREE.Mesh(createLimbGeo(0.048, 0.045, 0.047, 0.18, 24), this.bootMat);
      bootShaft.position.set(0, 0.09, 0);
      bootShaft.castShadow = true;
      ankle.add(bootShaft);

      const vampGeo = new THREE.SphereGeometry(0.052, 22, 16);
      vampGeo.scale(0.84, 0.62, 2.35);
      vampGeo.translate(0, -0.098, 0.068);
      const footMesh = new THREE.Mesh(vampGeo, this.bootMat);
      footMesh.castShadow = true;
      ankle.add(footMesh);

      const heelGeo = new THREE.CylinderGeometry(0.014, 0.008, 0.09, 14);
      const heelMesh = new THREE.Mesh(heelGeo, this.bootMat);
      heelMesh.position.set(0, -0.112, -0.032);
      heelMesh.castShadow = true;
      ankle.add(heelMesh);

      this.legs[side] = { hip, knee, ankle };
    }
  }

  _buildOutfits() {
    OUTFIT_SPECS.forEach((spec) => {
      const uniforms = {
        uTime: { value: 0 },
        uStride: { value: 0 },
        uReveal: { value: 1 },
        uFadeOut: { value: 0 },
        uMorphDir: { value: 1 },
        uPassGlow: { value: 0 },
      };

      const coatMat = createCoutureFabricMaterial(
        {
          color: spec.coatColor,
          roughness: spec.coatRough,
          sheen: spec.silhouette === 'silk-cape' ? 0.92 : 0.62,
          sheenRoughness: spec.silhouette === 'silk-cape' ? 0.28 : 0.65,
          sheenColor: spec.coatSheen,
          clearcoat: spec.silhouette === 'silk-cape' ? 0.14 : 0.0,
          doubleSide: true,
          swayAmp: spec.silhouette === 'silk-cape' ? 0.16 : 0.12,
          swayStartY: 0.55,
        },
        uniforms
      );

      const trouserMat = createCoutureFabricMaterial(
        {
          color: spec.trouserColor,
          roughness: 0.82,
          sheen: 0.35,
          sheenColor: '#EAE4DC',
          doubleSide: false,
          swayAmp: 0.0,
        },
        uniforms
      );

      const beltMat = spec.hasBelt
        ? createCoutureFabricMaterial(
            {
              color: spec.beltColor,
              roughness: 0.68,
              sheen: 0.45,
              sheenColor: spec.coatSheen,
              doubleSide: true,
              swayAmp: 0.14,
              swayStartY: 0.25,
            },
            uniforms
          )
        : null;

      const meshes = [];
      const register = (mesh, parent) => {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (parent) parent.add(mesh);
        meshes.push(mesh);
        return mesh;
      };

      buildTorsoGarmentParts(spec, coatMat, trouserMat, beltMat, this.torso, register);

      if (spec.hasSleeves) {
        const sw = spec.sleeveWidth || 1.38;
        for (const side of ['L', 'R']) {
          const shoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.068 * sw, 22, 18), coatMat);
          shoulderCap.scale.set(0.95, 0.68, 0.90);
          shoulderCap.position.set(0, -0.018, 0);
          register(shoulderCap, this.arms[side].shoulder);

          const upperSleeve = new THREE.Mesh(
            createLimbGeo(0.068 * sw, 0.063 * sw, 0.061 * sw, 0.53, 28),
            coatMat
          );
          register(upperSleeve, this.arms[side].shoulder);

          const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.063 * sw, 22, 18), coatMat);
          register(elbowCap, this.arms[side].elbow);

          const foreSleeve = new THREE.Mesh(
            createLimbGeo(0.062 * sw, 0.059 * sw, 0.061 * sw, 0.44, 28),
            coatMat
          );
          foreSleeve.position.set(0, 0.02, 0);
          register(foreSleeve, this.arms[side].elbow);
        }
      }

      const tw = spec.trouserWidth || 1.25;
      const waistTrouser = new THREE.Mesh(
        createCoatShell(
          [
            [0.22, -0.14],
            [0.215, 0.02],
            [0.19, 0.16],
            [0.16, 0.24],
          ],
          0,
          36
        ),
        trouserMat
      );
      register(waistTrouser, this.pelvis);

      for (const side of ['L', 'R']) {
        const thighPant = new THREE.Mesh(
          createLimbGeo(0.112 * tw, 0.095 * tw, 0.084 * tw, 0.80, 28),
          trouserMat
        );
        register(thighPant, this.legs[side].hip);

        const kneePant = new THREE.Mesh(new THREE.SphereGeometry(0.083 * tw, 22, 18), trouserMat);
        register(kneePant, this.legs[side].knee);

        const calfPant = new THREE.Mesh(
          createLimbGeo(0.084 * tw, 0.080 * tw, 0.078 * tw, 0.77, 28),
          trouserMat
        );
        register(calfPant, this.legs[side].knee);
      }

      this.outfits.push({ spec, uniforms, meshes });
    });
  }

  _activateLookImmediate(index) {
    this.activeLook = index;
    this.prevLook = index;
    this.morphProgress = 1;
    this.outfits.forEach((o, i) => {
      const on = i === index;
      o.uniforms.uReveal.value = on ? 1 : 0;
      o.uniforms.uFadeOut.value = on ? 0 : 1;
      o.meshes.forEach((m) => (m.visible = on));
    });
  }

  morphToLook(nextIndex, direction = 1) {
    if (nextIndex === this.activeLook) return;
    if (this.prevLook !== this.activeLook) {
      this.outfits[this.prevLook].meshes.forEach((m) => (m.visible = false));
    }
    this.prevLook = this.activeLook;
    this.activeLook = nextIndex;
    this.morphProgress = 0;

    const dir = direction >= 0 ? 1 : -1;
    const prev = this.outfits[this.prevLook];
    const next = this.outfits[this.activeLook];
    prev.uniforms.uMorphDir.value = dir;
    prev.uniforms.uReveal.value = 1;
    prev.uniforms.uFadeOut.value = 0;
    prev.meshes.forEach((m) => (m.visible = true));

    next.uniforms.uMorphDir.value = dir;
    next.uniforms.uReveal.value = 0;
    next.uniforms.uFadeOut.value = 0;
    next.meshes.forEach((m) => (m.visible = true));
  }

  update(dt, time, scrollBoost = 0) {
    const targetSpeed = 1.0 + Math.min(0.65, Math.abs(scrollBoost) * 0.25);
    this.speedMultiplier += (targetSpeed - this.speedMultiplier) * (1 - Math.exp(-5 * dt));

    const omega = 3.35 * this.speedMultiplier;
    this.stridePhase += dt * omega;
    const p = this.stridePhase;

    const sinP = Math.sin(p);
    const doubleSin = Math.sin(p * 2.0);
    const doubleCos = Math.cos(p * 2.0);

    this.pelvis.position.y = 1.735 + Math.abs(sinP) * 0.042;
    this.pelvis.position.x = sinP * 0.045;
    this.pelvis.rotation.y = sinP * 0.14;
    this.pelvis.rotation.z = -sinP * 0.072;

    this.torso.rotation.y = -sinP * 0.11;
    this.torso.rotation.z = sinP * 0.062;
    this.torso.rotation.x = 0.025 + doubleCos * 0.012;

    this.headGroup.rotation.y = -sinP * 0.025;
    this.headGroup.rotation.z = -sinP * 0.012;
    this.headGroup.rotation.x = -0.02 + doubleSin * 0.008;

    const animateLeg = (leg, phase, sideSign) => {
      const s = Math.sin(phase);
      const c = Math.cos(phase);
      const hipPitch = -s * 0.34 - 0.03;
      const hipRoll = -sideSign * (0.045 + Math.max(0, s) * 0.045);
      leg.hip.rotation.set(hipPitch, 0, hipRoll);
      const kneeBend = Math.max(0.03, (-c * 0.5 + 0.5) * 0.54 * (0.45 + 0.55 * Math.max(0, -s + 0.35)));
      leg.knee.rotation.x = kneeBend;
      leg.ankle.rotation.x = Math.max(-0.22, -kneeBend * 0.42 + s * 0.12);
    };

    animateLeg(this.legs.L, p, 1);
    animateLeg(this.legs.R, p + Math.PI, -1);

    const animateArm = (arm, phase, sideSign) => {
      const s = Math.sin(phase);
      const c = Math.cos(phase);
      arm.shoulder.rotation.x = s * 0.21 + 0.04;
      arm.shoulder.rotation.z = sideSign * (0.055 + Math.max(0, -s) * 0.025);
      arm.elbow.rotation.x = -0.14 - Math.max(0, -c) * 0.14;
    };

    animateArm(this.arms.L, p + Math.PI, 1);
    animateArm(this.arms.R, p, -1);

    if (this.morphProgress < 1) {
      this.morphProgress = Math.min(1, this.morphProgress + dt / 0.78);
      const ease = this.morphProgress < 0.5
        ? 4 * this.morphProgress * this.morphProgress * this.morphProgress
        : 1 - Math.pow(-2 * this.morphProgress + 2, 3) / 2;

      this.outfits[this.activeLook].uniforms.uReveal.value = ease;
      this.outfits[this.prevLook].uniforms.uFadeOut.value = ease;

      if (this.morphProgress >= 1) {
        this.outfits[this.prevLook].meshes.forEach((m) => (m.visible = false));
      }
    }

    for (let i = 0; i < this.outfits.length; i++) {
      const u = this.outfits[i].uniforms;
      u.uTime.value = time;
      u.uStride.value = this.stridePhase;
    }

    return omega * 0.52;
  }
}
