import * as THREE from './vendor/three.module.js';

const CYCLE_MS = 900;
const FRAMES = 52;
export const FOOTSTEP_MS = CYCLE_MS / 2;

// Frame number and shoe-sole coordinates measured on the 512 × 1024 subject.
// The final sample repeats the first so the shadow also crosses the loop cleanly.
const SOLE_SAMPLES = [
  [0, 257, 1002], [3, 256, 996], [7, 256, 988], [10, 255, 981],
  [13, 254, 975], [16, 213, 973], [20, 250, 982], [23, 267, 990],
  [26, 257, 1004], [29, 257, 997], [33, 257, 988], [36, 258, 981],
  [39, 313, 977], [42, 302, 983], [46, 262, 986], [49, 253, 991],
  [52, 257, 1002],
];

function shoePosition(cycle, soles) {
  const frame = cycle * FRAMES;
  if (soles) {
    const row = Math.floor(frame);
    const first = soles[row];
    const next = soles[(row + 1) % FRAMES];
    return {
      x: THREE.MathUtils.lerp(first[0], next[0], frame - row),
      y: THREE.MathUtils.lerp(first[1], next[1], frame - row),
    };
  }
  const next = SOLE_SAMPLES.findIndex(sample => sample[0] > frame);
  const [a, x1, y1] = SOLE_SAMPLES[next - 1];
  const [b, x2, y2] = SOLE_SAMPLES[next];
  const blend = (frame - a) / (b - a);
  return {
    x: THREE.MathUtils.lerp(x1, x2, blend) / 512,
    y: THREE.MathUtils.lerp(y1, y2, blend) / 1024,
  };
}

// Clean single-look tile material with atmospheric depth mist & smooth opacity
// for Scheme C (depth-relay runway where outgoing & incoming white-masked models
// stride naturally along Z instead of mutating in-place on top of each other).
function relayTileMaterial(texture, tileUniform, opacityUniform, mistUniform, mistColorUniform, layout) {
  const grid = new THREE.Vector3(layout.columns, layout.colorRows, layout.matteRows);
  const material = new THREE.SpriteMaterial({
    map: texture, transparent: true, fog: false, toneMapped: false, depthWrite: false,
  });
  material.onBeforeCompile = shader => {
    shader.uniforms.uOutfit = tileUniform;
    shader.uniforms.uOpacity = opacityUniform;
    shader.uniforms.uMist = mistUniform;
    shader.uniforms.uMistColor = mistColorUniform;
    shader.uniforms.uPacking = { value: grid };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <map_pars_fragment>',
        `#include <map_pars_fragment>
        uniform float uOutfit;
        uniform float uOpacity;
        uniform float uMist;
        uniform vec3 uMistColor;
        uniform vec3 uPacking;`
      )
      .replace('#include <map_fragment>', `
        if (uOpacity < 0.004) discard;
        vec2 p = clamp(vec2(vMapUv.x, 1.0 - vMapUv.y), vec2(0.002), vec2(0.998));
        float columns = uPacking.x;
        float colorRows = uPacking.y;
        float totalRows = colorRows + uPacking.z * 0.5;
        vec2 colorCell = vec2(mod(uOutfit, columns), floor(uOutfit / columns));
        vec2 matteCell = vec2(mod(uOutfit, columns * 2.0), floor(uOutfit / (columns * 2.0)));
        vec2 colorUv = (colorCell + p) / vec2(columns, totalRows);
        vec2 matteUv = ((matteCell + p) * 0.5 + vec2(0.0, colorRows)) / vec2(columns, totalRows);
        vec4 color = texture2D(map, vec2(colorUv.x, 1.0 - colorUv.y));
        float matte = texture2D(map, vec2(matteUv.x, 1.0 - matteUv.y)).r;
        #ifdef DECODE_VIDEO_TEXTURE
          color = sRGBTransferEOTF(color);
        #endif
        vec3 misty = mix(color.rgb, uMistColor, clamp(uMist, 0.0, 0.85));
        float finalA = matte * uOpacity;
        if (finalA < 0.004) discard;
        diffuseColor *= vec4(misty, finalA);
      `);
  };
  return material;
}

async function fetchAsset(url, options) {
  const response = await fetch(url, { mode: 'same-origin', ...options });
  if (!response.ok) throw new Error(`走台资源读取失败（HTTP ${response.status}）。`);
  return response;
}

// WebCodecs decodes a small rolling window. After frame 51 the next sample is
// the first IDR with a NEW timestamp; the decoder and display clock never seek.
class StrideDecoder {
  constructor(variant, file, config, onFirstFrame, onError) {
    this.variant = variant;
    this.file = file;
    this.config = config;
    this.pending = [];
    this.current = null;
    this.next = 0;
    this.decoder = new VideoDecoder({
      output: frame => {
        this.pending.push({ number: Math.round(frame.timestamp * FRAMES / (CYCLE_MS * 1000)), frame });
        if (!this.current && this.pending.length === 1) onFirstFrame();
      },
      error: onError,
    });
    this.decoder.configure(config);
  }

  static async load(variant, layout, fileUrl, onFirstFrame, onError) {
    const [w, h] = variant.tile;
    const config = {
      codec: variant.codec, description: new Uint8Array(variant.description),
      codedWidth: w * layout.columns, codedHeight: h * (layout.colorRows + layout.matteRows / 2),
      optimizeForLatency: true,
    };
    if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error(variant.codec);
    const file = await (await fetchAsset(fileUrl)).arrayBuffer();
    return new StrideDecoder(variant, file, config, onFirstFrame, onError);
  }

  update(wanted) {
    if (this.decoder.state !== 'configured') return this.current;
    if (wanted - this.next > 12) {
      // A blocked render thread can skip an entire GOP. Resume at the closest
      // preceding IDR instead of decoding a backlog of obsolete frames.
      this.decoder.reset();
      this.decoder.configure(this.config);
      this.clearPending();
      const phase = wanted % FRAMES;
      const key = this.variant.keyframes.filter(frame => frame <= phase).at(-1);
      this.next = wanted - phase + key;
    }
    while (this.next <= wanted + 10 && this.decoder.decodeQueueSize < 12) {
      const index = this.next % FRAMES;
      const [start, end] = this.variant.samples[index];
      const timestamp = Math.round(this.next * CYCLE_MS * 1000 / FRAMES);
      this.decoder.decode(new EncodedVideoChunk({
        type: this.variant.keyframes.includes(index) ? 'key' : 'delta',
        timestamp, data: new Uint8Array(this.file, start, end - start),
      }));
      this.next++;
    }
    while (this.pending.length && this.pending[0].number <= wanted) {
      this.current?.frame.close();
      this.current = this.pending.shift();
    }
    return this.current;
  }

  clearPending() {
    for (const item of this.pending) item.frame.close();
    this.pending.length = 0;
  }

  close() {
    if (this.decoder.state !== 'closed') this.decoder.close();
    this.clearPending();
    this.current?.frame.close();
    this.current = null;
  }
}

export function createRunwayFilm(figure, useWebGL, showroom, onError, outgoingFigure = null) {
  const poster = new Image();
  poster.src = showroom.poster;
  const fromTileIndex = { value: 0 };
  const tileIndex = { value: 0 };
  const mainOpacity = { value: 1 };
  const mainMist = { value: 0 };
  const outOpacity = { value: 0 };
  const outMist = { value: 0 };
  const mistColor = { value: new THREE.Color('#DDD6CA') };
  const RELAY_MS = 780;
  let relayStartAt = -1;
  let relayDir = 1;
  let manifest, layout, lookTiles, decoder, videoTexture, fallbackTexture;
  let pages = null;
  let requested = 0;
  let wantsPlayback = false;
  let ready = false;
  let startedAt = null;
  let accumulated = 0;
  let frameNumber = 0;
  let currentSample = null;
  let rendered = '';
  let surface = null;
  let rgba = null;
  let mask = null;
  let fallbackLoading;
  let lastFrameAt = 0;
  const posterReady = poster.decode().then(() => {
    if (!useWebGL || currentSample || pages) return;
    const map = new THREE.Texture(poster);
    map.colorSpace = THREE.SRGBColorSpace;
    map.needsUpdate = true;
    figure.material.map = map;
    figure.material.needsUpdate = true;
    figure.visible = true;
  });

  function elapsed(now) {
    return accumulated + (startedAt === null ? 0 : Math.max(0, now - startedAt));
  }

  function play() {
    wantsPlayback = true;
    if (ready && startedAt === null) {
      startedAt = performance.now();
      lastFrameAt = startedAt;
    }
  }

  function pause() {
    wantsPlayback = false;
    accumulated = elapsed(performance.now());
    startedAt = null;
  }

  function activate() {
    if (ready) return;
    ready = true;
    selectLook(requested);
    if (wantsPlayback) play();
  }

  function selectLook(index, direction = 1) {
    if (!showroom.looks[index]) return;
    requested = index;
    if (!lookTiles) return;
    const nextTile = lookTiles[index];
    if (ready && nextTile !== tileIndex.value && outgoingFigure && useWebGL) {
      fromTileIndex.value = tileIndex.value;
      tileIndex.value = nextTile;
      relayDir = direction >= 0 ? 1 : -1;
      relayStartAt = performance.now();
      outgoingFigure.visible = true;
    } else {
      fromTileIndex.value = nextTile;
      tileIndex.value = nextTile;
      relayStartAt = -1;
      mainOpacity.value = 1;
      mainMist.value = 0;
      outOpacity.value = 0;
      outMist.value = 0;
      figure.position.set(0, 0.008, 0);
      if (outgoingFigure) outgoingFigure.visible = false;
    }
    if (ready && document.body.dataset.wornLook !== String(index)) {
      document.body.dataset.wornLook = String(index);
      document.body.dataset.wornLookId = showroom.looks[index].id;
    }
  }

  function makeCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function versionedUrl(filename) {
    const url = new URL(filename, showroom.stride);
    if (url.origin !== location.origin) throw new Error('走台素材需要使用本站的文件地址。');
    if (manifest.revision) url.searchParams.set('v', manifest.revision);
    return url.href;
  }

  function useFallback() {
    if (fallbackLoading) return;
    const count = Math.ceil(FRAMES / manifest.pageFrames);
    fallbackLoading = Promise.all(Array.from({ length: count }, async (_, index) => {
      const img = new Image();
      img.src = versionedUrl(`page-${index}.webp`);
      try {
        await img.decode();
      } catch {
        throw new Error(`无法读取备用走台图集第 ${index + 1} 页。`);
      }
      return img;
    })).then(loaded => {
      // Keep the last picture until every walking phase is available.
      decoder?.close();
      decoder = null;
      currentSample = null;
      pages = loaded;
      rendered = '';
      surface = makeCanvas(...manifest.pageTile);
      rgba = surface.getContext('2d');
      if (useWebGL) {
        fallbackTexture = new THREE.CanvasTexture(surface);
        fallbackTexture.generateMipmaps = false;
        fallbackTexture.minFilter = THREE.LinearFilter;
        fallbackTexture.colorSpace = THREE.SRGBColorSpace;
        figure.material = new THREE.SpriteMaterial({
          map: fallbackTexture, transparent: true, depthWrite: false, fog: false, toneMapped: false,
        });
        figure.visible = true;
      }
      activate();
    }).catch(onError);
  }

  async function start() {
    manifest = await (await fetchAsset(showroom.stride, { cache: 'no-store' })).json();
    if (manifest.frames !== FRAMES || !Array.isArray(manifest.looks) || !manifest.looks.length) {
      throw new Error('走台视频目录缺少完整的双步循环。');
    }
    layout = manifest.layout ?? { columns: 4, colorRows: 2, matteRows: 1 };
    const { columns, colorRows, matteRows } = layout;
    if (![columns, colorRows, matteRows].every(n => Number.isInteger(n) && n > 0) ||
        columns * colorRows < manifest.looks.length || 2 * columns * matteRows < manifest.looks.length) {
      throw new Error('走台图集与商品数量不符。');
    }
    const soles = manifest.soles;
    if (soles != null && (!Array.isArray(soles) || soles.length !== FRAMES ||
      soles.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
        pair.some(v => !Number.isFinite(v) || v < 0 || v > 1)))) {
      throw new Error('走台落脚位置数据无效。');
    }
    lookTiles = showroom.looks.map(look => {
      const tile = manifest.looks.indexOf(look.film);
      if (tile < 0) throw new Error(`走台图集里找不到“${look.name}”的视频。`);
      return tile;
    });
    // The scene can draw the poster while the fallback pages load.
    if (!globalThis.VideoDecoder || !globalThis.EncodedVideoChunk) return useFallback();
    const mobile = innerWidth <= 720 || (navigator.deviceMemory && navigator.deviceMemory <= 4);
    const variant = manifest.variants[mobile ? 'mobile' : 'desktop'];
    try {
      decoder = await StrideDecoder.load(variant, layout, versionedUrl(variant.file), activate, useFallback);
      if (useWebGL) {
        videoTexture = new THREE.VideoFrameTexture();
        videoTexture.colorSpace = THREE.SRGBColorSpace;
      } else {
        surface = makeCanvas(...variant.tile);
        rgba = surface.getContext('2d', { willReadFrequently: true });
        mask = makeCanvas(...variant.tile).getContext('2d', { willReadFrequently: true });
      }
      lastFrameAt = performance.now();
      decoder.update(0);
    } catch {
      useFallback();
    }
  }

  function paintFrame(number) {
    if (!surface || !ready) return;
    const tile = tileIndex.value;
    const cacheKey = tile + '/' + number;
    if (rendered === cacheKey) return;
    const w = surface.width, h = surface.height;
    if (pages) {
      const phase = number % FRAMES;
      const page = pages[Math.floor(phase / manifest.pageFrames)];
      const localPhase = phase % manifest.pageFrames;
      const columns = manifest.pageColumns ?? manifest.looks.length;
      const rowsPerPhase = Math.ceil(manifest.looks.length / columns);
      const x = (tile % columns) * w;
      const y = (localPhase * rowsPerPhase + Math.floor(tile / columns)) * h;
      rgba.clearRect(0, 0, w, h);
      rgba.drawImage(page, x, y, w, h, 0, 0, w, h);
      if (fallbackTexture) fallbackTexture.needsUpdate = true;
    } else if (currentSample) {
      const frame = currentSample.frame;
      const { columns, colorRows } = layout;
      const matteColumns = columns * 2;
      const maskX = (tile % matteColumns) * w / 2;
      const maskY = (colorRows + Math.floor(tile / matteColumns) / 2) * h;
      rgba.drawImage(frame, (tile % columns) * w, Math.floor(tile / columns) * h, w, h, 0, 0, w, h);
      mask.drawImage(frame, maskX, maskY, w / 2, h / 2, 0, 0, w, h);
      const color = rgba.getImageData(0, 0, w, h);
      const coverage = mask.getImageData(0, 0, w, h).data;
      for (let i = 3; i < color.data.length; i += 4) color.data[i] = coverage[i-3];
      rgba.putImageData(color, 0, 0);
    } else return;
    rendered = cacheKey;
  }

  function update(now = performance.now(), time = elapsed(now)) {
    const cycle = (time % CYCLE_MS) / CYCLE_MS;
    frameNumber = Math.floor(time * FRAMES / CYCLE_MS);
    if (decoder && !fallbackLoading) {
      const sample = decoder.update(frameNumber);
      if (sample && currentSample !== sample) {
        currentSample = sample;
        lastFrameAt = now;
        if (useWebGL) {
          if (figure.material.map !== videoTexture) {
            figure.material = relayTileMaterial(
              videoTexture, tileIndex, mainOpacity, mainMist, mistColor, layout
            );
            figure.visible = true;
            if (outgoingFigure) {
              outgoingFigure.material = relayTileMaterial(
                videoTexture, fromTileIndex, outOpacity, outMist, mistColor, layout
              );
              outgoingFigure.visible = false;
            }
          }
          videoTexture.setFrame(sample.frame);
        }
      } else if (wantsPlayback && now - lastFrameAt > 1400) {
        useFallback();
      }
    }
    if (relayStartAt >= 0 && outgoingFigure && useWebGL) {
      const t = Math.min(1, Math.max(0, (now - relayStartAt) / RELAY_MS));
      const easeOut = 1 - Math.pow(1 - t, 3);
      const easeInOut = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

      if (relayDir >= 0) {
        // Forward runway relay (Paris catwalk):
        // Outgoing model strides forward past the camera & gently left into sunlit haze
        outgoingFigure.position.set(
          -0.62 * easeInOut,
          0.008,
          2.05 * easeInOut
        );
        outOpacity.value = 1 - THREE.MathUtils.smoothstep(t, 0.08, 0.72);
        outMist.value = THREE.MathUtils.smoothstep(t, 0.05, 0.75) * 0.52;
        outgoingFigure.renderOrder = 39;

        // Incoming model emerges smoothly from deep backlit runway gallery into center stage
        figure.position.set(
          0.34 * (1 - easeOut),
          0.008,
          -3.45 * (1 - easeOut)
        );
        mainOpacity.value = THREE.MathUtils.smoothstep(t, 0.06, 0.68);
        mainMist.value = (1 - easeOut) * 0.62;
        figure.renderOrder = 36;
      } else {
        // Rewind relay: outgoing glides back into sunlit depth, previous returns smoothly from front
        outgoingFigure.position.set(
          0.42 * easeInOut,
          0.008,
          -2.85 * easeInOut
        );
        outOpacity.value = 1 - THREE.MathUtils.smoothstep(t, 0.08, 0.72);
        outMist.value = THREE.MathUtils.smoothstep(t, 0.05, 0.75) * 0.62;
        outgoingFigure.renderOrder = 34;

        figure.position.set(
          -0.46 * (1 - easeOut),
          0.008,
          1.75 * (1 - easeOut)
        );
        mainOpacity.value = THREE.MathUtils.smoothstep(t, 0.06, 0.68);
        mainMist.value = (1 - easeOut) * 0.45;
        figure.renderOrder = 36;
      }

      if (t >= 1) {
        relayStartAt = -1;
        fromTileIndex.value = tileIndex.value;
        figure.position.set(0, 0.008, 0);
        figure.renderOrder = 36;
        mainOpacity.value = 1;
        mainMist.value = 0;
        outOpacity.value = 0;
        outMist.value = 0;
        outgoingFigure.visible = false;
      }
    }
    if (pages && useWebGL) paintFrame(frameNumber);
    return { phase: (cycle * 2) % 1, elapsed: time / 1000, sole: shoePosition(cycle, manifest?.soles) };
  }

  function frameForCanvas() {
    if (!surface || (!pages && !currentSample)) return poster.complete && poster.naturalWidth ? poster : null;
    paintFrame(currentSample?.number ?? frameNumber);
    return surface;
  }

  function setMistColor(color) {
    mistColor.value.copy(color);
  }

  return { posterReady, start, play, pause, elapsed, selectLook, setMistColor, update, frameForCanvas };
}
