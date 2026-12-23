/**
 * Client-side Foot/Leg Tracker powered by MediaPipe Pose Landmarker (lazy-loaded on demand),
 * paired with a lightweight 64x48 close-up motion centroid fallback when the camera is framed
 * too tightly on a foot alone for full-body Pose landmarks to fire.
 *
 * Normalized Foot Pose shape emitted to the renderer & pipeline:
 *   {
 *     knee:  { x, y },  // Upper shin / ankle-entry direction
 *     ankle: { x, y },  // Ankle joint
 *     heel:  { x, y },  // Back of heel
 *     toe:   { x, y },  // Forefoot / big-toe tip
 *     source: 'pose' | 'motion' | 'sim'
 *   }
 */

const MEDIAPIPE_ESM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';
const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// MediaPipe Pose landmark indices for lower limbs
const LEFT_FOOT = { knee: 25, ankle: 27, heel: 29, toe: 31 };
const RIGHT_FOOT = { knee: 26, ankle: 28, heel: 30, toe: 32 };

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

class FootPoseSmoother {
  constructor() {
    this.keys = ['knee', 'ankle', 'heel', 'toe'];
    this.filters = {};
    for (const k of this.keys) {
      this.filters[k] = {
        x: new OneEuroFilter(1.7, 0.04),
        y: new OneEuroFilter(1.7, 0.04),
      };
    }
  }

  smooth(foot, timestampMs) {
    const tSec = timestampMs * 0.001;
    const out = { source: foot.source };
    for (const k of this.keys) {
      out[k] = {
        x: this.filters[k].x.filter(foot[k].x, tSec),
        y: this.filters[k].y.filter(foot[k].y, tSec),
      };
    }
    return out;
  }

  reset() {
    for (const k of this.keys) {
      this.filters[k].x.reset();
      this.filters[k].y.reset();
    }
  }
}

/**
 * Tiny 64x48 close-up motion tracker used as a resilient fallback when PoseLandmarker
 * cannot see enough of the body (e.g., phone positioned closely facing only a leg/foot).
 */
class CloseUpMotionFootFallback {
  constructor() {
    this.w = 64;
    this.h = 48;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prevLuma = null;
    this.lastCentroid = null;
    this.lastMotionTime = 0;
  }

  detect(video, now) {
    this.ctx.drawImage(video, 0, 0, this.w, this.h);
    const data = this.ctx.getImageData(0, 0, this.w, this.h).data;
    const count = this.w * this.h;
    const currLuma = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
      const p = i * 4;
      currLuma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    if (!this.prevLuma) {
      this.prevLuma = currLuma;
      return null;
    }

    let sumW = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = this.w;
    let maxX = 0;
    let minY = this.h;
    let maxY = 0;

    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const idx = y * this.w + x;
        const diff = Math.abs(currLuma[idx] - this.prevLuma[idx]);
        if (diff > 18) {
          const weight = diff - 16;
          sumW += weight;
          sumX += x * weight;
          sumY += y * weight;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    this.prevLuma = currLuma;

    if (sumW > 260) {
      const cx = sumX / sumW / this.w;
      const cy = sumY / sumW / this.h;
      const span = Math.max(0.14, Math.min(0.32, Math.hypot((maxX - minX) / this.w, (maxY - minY) / this.h) * 0.72));
      this.lastCentroid = { cx, cy, span };
      this.lastMotionTime = now;
    }

    if (!this.lastCentroid || now - this.lastMotionTime > 700) {
      return null;
    }

    const { cx, cy, span } = this.lastCentroid;
    // Construct an anatomical foot entering from top/side toward the motion centroid
    return {
      knee: { x: cx, y: cy - span * 1.9 },
      ankle: { x: cx, y: cy - span * 0.78 },
      heel: { x: cx - span * 0.24, y: cy - span * 0.32 },
      toe: { x: cx + span * 0.14, y: cy + span * 0.45 },
      source: 'motion',
    };
  }

  reset() {
    this.prevLuma = null;
    this.lastCentroid = null;
    this.lastMotionTime = 0;
  }
}

export class FootTracker {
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
    this.minDetectIntervalMs = 30;

    this.smoother = new FootPoseSmoother();
    this.motionFallback = new CloseUpMotionFootFallback();

    this.prevFootCenters = { left: null, right: null };
    this.footVelocities = { left: 0, right: 0 };

    this.lastFeet = [];
    this.lastValidFootTime = 0;
    this.lastPoseHitTime = 0;
    this.dropoutGraceMs = 240;
  }

  _setStatus(status, detail = '') {
    this.status = status;
    this.onStatusChange(status, detail);
  }

  async ensureInitialized() {
    if (this.status === 'ready' && this.landmarker) return true;
    if (this.initPromise) return this.initPromise;

    this._setStatus('loading', 'Chargement du modèle IA jambe/pied…');

    this.initPromise = (async () => {
      try {
        const visionMod = await import(MEDIAPIPE_ESM_URL);
        const { FilesetResolver, PoseLandmarker } = visionMod;
        const wasmFileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

        const baseOptions = {
          modelAssetPath: POSE_MODEL_URL,
          delegate: 'GPU',
        };

        try {
          this.landmarker = await PoseLandmarker.createFromOptions(wasmFileset, {
            baseOptions,
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.35,
            minPosePresenceConfidence: 0.35,
            minTrackingConfidence: 0.35,
          });
        } catch {
          this.landmarker = await PoseLandmarker.createFromOptions(wasmFileset, {
            baseOptions: { ...baseOptions, delegate: 'CPU' },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.35,
            minPosePresenceConfidence: 0.35,
            minTrackingConfidence: 0.35,
          });
        }

        this._setStatus('ready', 'Suivi IA pied actif');
        return true;
      } catch (err) {
        console.error('FootTracker initialization failed:', err);
        this._setStatus(
          'error',
          'Modèle IA pied indisponible (repli suivi mouvement actif).'
        );
        this.initPromise = null;
        return false;
      }
    })();

    return this.initPromise;
  }

  _extractFoot(landmarks, map) {
    const knee = landmarks[map.knee];
    const ankle = landmarks[map.ankle];
    const heel = landmarks[map.heel];
    const toe = landmarks[map.toe];
    if (!ankle || !heel || !toe) return null;

    const vis = Math.min(
      ankle.visibility ?? 1,
      Math.max(heel.visibility ?? 0, toe.visibility ?? 0)
    );
    if (vis < 0.38) return null;

    // Reject landmarks completely outside viewport
    if (
      (ankle.x < -0.15 || ankle.x > 1.15 || ankle.y < -0.15 || ankle.y > 1.15) &&
      (toe.x < -0.15 || toe.x > 1.15 || toe.y < -0.15 || toe.y > 1.15)
    ) {
      return null;
    }

    return {
      knee: knee
        ? { x: knee.x, y: knee.y }
        : { x: ankle.x, y: ankle.y - 0.25 },
      ankle: { x: ankle.x, y: ankle.y },
      heel: { x: heel.x, y: heel.y },
      toe: { x: toe.x, y: toe.y },
      visibility: vis,
      source: 'pose',
    };
  }

  /**
   * Pick the active (moving) foot when both feet are visible in frame so the overlay
   * targets the stroking foot rather than the stationary leg.
   */
  _pickActiveFoot(left, right) {
    const updateVel = (side, foot) => {
      if (!foot) {
        this.footVelocities[side] *= 0.8;
        return;
      }
      const prev = this.prevFootCenters[side];
      const curr = foot.toe;
      if (prev) {
        const speed = Math.hypot(curr.x - prev.x, curr.y - prev.y);
        this.footVelocities[side] = this.footVelocities[side] * 0.78 + speed * 0.22;
      }
      this.prevFootCenters[side] = { x: curr.x, y: curr.y };
    };

    updateVel('left', left);
    updateVel('right', right);

    if (left && !right) return left;
    if (right && !left) return right;
    if (!left && !right) return null;

    // Prefer the foot with higher recent motion; fall back to higher visibility
    if (Math.abs(this.footVelocities.left - this.footVelocities.right) > 0.0025) {
      return this.footVelocities.left >= this.footVelocities.right ? left : right;
    }
    return left.visibility >= right.visibility ? left : right;
  }

  /**
   * Detect active foot pose on the current HTMLVideoElement frame.
   * Falls back seamlessly to close-up motion tracking if Pose doesn't see full body.
   */
  detectVideo(video, now) {
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      return this.lastFeet;
    }

    if (
      video.currentTime === this.lastVideoTime ||
      now - this.lastDetectTimestamp < this.minDetectIntervalMs
    ) {
      return this._getWithGrace(now);
    }

    this.lastVideoTime = video.currentTime;
    this.lastDetectTimestamp = now;

    let detectedFoot = null;

    if (this.status === 'ready' && this.landmarker) {
      try {
        const result = this.landmarker.detectForVideo(video, now);
        const pose = result?.landmarks?.[0];
        if (pose && pose.length >= 33) {
          const left = this._extractFoot(pose, LEFT_FOOT);
          const right = this._extractFoot(pose, RIGHT_FOOT);
          detectedFoot = this._pickActiveFoot(left, right);
          if (detectedFoot) {
            this.lastPoseHitTime = now;
          }
        }
      } catch (err) {
        console.warn('Foot pose detection tick error:', err);
      }
    }

    // Close-up fallback: if Pose has not detected a foot recently, track moving foot centroid
    if (!detectedFoot && now - this.lastPoseHitTime > 320) {
      detectedFoot = this.motionFallback.detect(video, now);
    }

    if (detectedFoot) {
      this.lastFeet = [this.smoother.smooth(detectedFoot, now)];
      this.lastValidFootTime = now;
      return this.lastFeet;
    }

    return this._getWithGrace(now);
  }

  _getWithGrace(now) {
    if (this.lastFeet.length > 0 && now - this.lastValidFootTime <= this.dropoutGraceMs) {
      return this.lastFeet;
    }
    if (this.lastFeet.length > 0) {
      this.lastFeet = [];
      this.smoother.reset();
    }
    return [];
  }

  reset() {
    this.lastFeet = [];
    this.lastVideoTime = -1;
    this.prevFootCenters = { left: null, right: null };
    this.footVelocities = { left: 0, right: 0 };
    this.smoother.reset();
    this.motionFallback.reset();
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
 * Estimate pixels-per-centimeter scale from a foot pose.
 * Uses anatomical heel-to-toe length ≈ 24.0 cm (or ankle-to-toe fallback ≈ 18.0 cm).
 */
export function estimateFootPixelsPerCm(foot, width, height) {
  if (!foot || !foot.heel || !foot.toe) return width * 0.03;
  const dx = (foot.toe.x - foot.heel.x) * width;
  const dy = (foot.toe.y - foot.heel.y) * height;
  const footLenPx = Math.hypot(dx, dy);
  const pxPerCm = footLenPx / 24.0;
  return Math.max(7, Math.min(55, pxPerCm));
}
