/**
 * Client-side Hand Landmarker powered by MediaPipe Tasks Vision (lazy-loaded on demand).
 * Includes a lightweight One-Euro filter per landmark to prevent jitter during skin-on-skin contact
 * while keeping tracking latency minimal.
 */

const MEDIAPIPE_ESM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';
const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

class LowPassFilter {
  constructor() {
    this.initialized = false;
    this.hatXPrev = 0;
  }

  filter(x, alpha) {
    if (!this.initialized) {
      this.initialized = true;
      this.hatXPrev = x;
      return x;
    }
    const hatX = alpha * x + (1 - alpha) * this.hatXPrev;
    this.hatXPrev = hatX;
    return hatX;
  }

  reset() {
    this.initialized = false;
  }
}

class OneEuroFilter {
  constructor(minCutoff = 1.6, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xFilter = new LowPassFilter();
    this.dxFilter = new LowPassFilter();
    this.lastTime = null;
  }

  _alpha(cutoff, dt) {
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / Math.max(dt, 1e-4));
  }

  filter(value, timestampSec) {
    if (this.lastTime === null) {
      this.lastTime = timestampSec;
      return this.xFilter.filter(value, 1.0);
    }
    const dt = Math.max(1 / 120, Math.min(0.2, timestampSec - this.lastTime));
    this.lastTime = timestampSec;

    const prevX = this.xFilter.initialized ? this.xFilter.hatXPrev : value;
    const dx = (value - prevX) / dt;
    const edX = this.dxFilter.filter(dx, this._alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edX);
    return this.xFilter.filter(value, this._alpha(cutoff, dt));
  }

  reset() {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTime = null;
  }
}

class HandLandmarkSmoother {
  constructor() {
    this.filters = Array.from({ length: 21 }, () => ({
      x: new OneEuroFilter(1.8, 0.045),
      y: new OneEuroFilter(1.8, 0.045),
      z: new OneEuroFilter(1.2, 0.02),
    }));
  }

  smooth(landmarks, timestampMs) {
    const tSec = timestampMs * 0.001;
    return landmarks.map((pt, i) => ({
      x: this.filters[i].x.filter(pt.x, tSec),
      y: this.filters[i].y.filter(pt.y, tSec),
      z: this.filters[i].z.filter(pt.z ?? 0, tSec),
    }));
  }

  reset() {
    for (const f of this.filters) {
      f.x.reset();
      f.y.reset();
      f.z.reset();
    }
  }
}

export class HandTracker {
  /**
   * @param {(status: 'idle' | 'loading' | 'ready' | 'error', detail?: string) => void} [onStatusChange]
   */
  constructor(onStatusChange = () => {}) {
    this.onStatusChange = onStatusChange;
    this.status = 'idle';
    this.landmarker = null;
    this.initPromise = null;

    this.lastVideoTime = -1;
    this.lastDetectTimestamp = 0;
    this.minDetectIntervalMs = 28; // ~35 Hz cap to keep mid-range Android thermals steady

    this.smoothers = [new HandLandmarkSmoother(), new HandLandmarkSmoother()];
    this.lastHands = [];
    this.lastValidHandTime = 0;
    this.dropoutGraceMs = 180; // Hold smoothed hand briefly across skin-on-skin occlusion glitches
  }

  _setStatus(status, detail = '') {
    this.status = status;
    this.onStatusChange(status, detail);
  }

  async ensureInitialized() {
    if (this.status === 'ready' && this.landmarker) return true;
    if (this.initPromise) return this.initPromise;

    this._setStatus('loading', 'Chargement du modèle IA mains…');

    this.initPromise = (async () => {
      try {
        const visionMod = await import(MEDIAPIPE_ESM_URL);
        const { FilesetResolver, HandLandmarker } = visionMod;
        const wasmFileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

        const baseOptions = {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        };

        try {
          this.landmarker = await HandLandmarker.createFromOptions(wasmFileset, {
            baseOptions,
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.45,
            minHandPresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
        } catch {
          // Graceful fallback to CPU delegate if Android WebGL delegate fails
          this.landmarker = await HandLandmarker.createFromOptions(wasmFileset, {
            baseOptions: { ...baseOptions, delegate: 'CPU' },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.45,
            minHandPresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
        }

        this._setStatus('ready', 'Suivi IA actif');
        return true;
      } catch (err) {
        console.error('HandTracker initialization failed:', err);
        this._setStatus(
          'error',
          'Modèle IA indisponible (vérifiez la connexion ou utilisez la gomme par mouvement).'
        );
        this.initPromise = null;
        return false;
      }
    })();

    return this.initPromise;
  }

  /**
   * Detect hands on the current HTMLVideoElement frame.
   * Returns an array of smoothed 21-point normalized hand landmark arrays.
   *
   * @param {HTMLVideoElement} video
   * @param {number} now - performance.now()
   * @returns {Array<Array<{x: number, y: number, z: number}>>}
   */
  detectVideo(video, now) {
    if (this.status !== 'ready' || !this.landmarker) {
      return [];
    }
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      return this.lastHands;
    }

    // Avoid redundant inference on identical video frames or above thermal rate cap
    if (
      video.currentTime === this.lastVideoTime ||
      now - this.lastDetectTimestamp < this.minDetectIntervalMs
    ) {
      return this._getWithGrace(now);
    }

    this.lastVideoTime = video.currentTime;
    this.lastDetectTimestamp = now;

    try {
      const result = this.landmarker.detectForVideo(video, now);
      const rawHands = result?.landmarks || [];

      if (rawHands.length > 0) {
        this.lastHands = rawHands.slice(0, 2).map((hand, idx) =>
          this.smoothers[idx].smooth(hand, now)
        );
        this.lastValidHandTime = now;
        return this.lastHands;
      }
    } catch (err) {
      console.warn('Hand detection tick error:', err);
    }

    return this._getWithGrace(now);
  }

  _getWithGrace(now) {
    if (this.lastHands.length > 0 && now - this.lastValidHandTime <= this.dropoutGraceMs) {
      return this.lastHands;
    }
    if (this.lastHands.length > 0) {
      this.lastHands = [];
      this.smoothers.forEach((s) => s.reset());
    }
    return [];
  }

  reset() {
    this.lastHands = [];
    this.lastVideoTime = -1;
    this.smoothers.forEach((s) => s.reset());
  }

  dispose() {
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.reset();
  }
}

/**
 * Estimate pixels-per-centimeter scale from a 21-point hand landmark array.
 * Uses anatomical palm width between Index MCP (5) and Pinky MCP (17) ≈ 8.0 cm.
 *
 * @param {Array<{x: number, y: number}>} hand
 * @param {number} width
 * @param {number} height
 */
export function estimatePixelsPerCm(hand, width, height) {
  if (!hand || hand.length < 18) return width * 0.045;
  const dx = (hand[5].x - hand[17].x) * width;
  const dy = (hand[5].y - hand[17].y) * height;
  const palmPx = Math.hypot(dx, dy);
  const pxPerCm = palmPx / 8.0;
  return Math.max(10, Math.min(72, pxPerCm));
}
