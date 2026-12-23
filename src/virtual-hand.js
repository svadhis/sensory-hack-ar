/**
 * Offscreen 2D anatomical hand overlay & soft silhouette mask renderer
 * driven by 21-point MediaPipe hand landmarks.
 *
 * Produces:
 *   1. `overlayCanvas`: Stylized foreign hand RGBA layer for 'glove' (Gant sombre) and 'cyber' (Cyber/Robot)
 *   2. `realMaskCanvas`: Soft-feathered mask at TRUE hand coordinates (for Invisibility Cloak & auto-erasing
 *      the original hand when a displaced Virtual Hand is active)
 *   3. `displacedMaskCanvas`: Soft-feathered mask at OFFSET hand coordinates (for 'blur' / Flou/Anonyme shader)
 */

import { estimatePixelsPerCm } from './hand-tracker.js';

const FINGER_CHAINS = [
  { indices: [1, 2, 3, 4], widthScale: 0.25 },   // Thumb
  { indices: [5, 6, 7, 8], widthScale: 0.22 },   // Index
  { indices: [9, 10, 11, 12], widthScale: 0.23 }, // Middle
  { indices: [13, 14, 15, 16], widthScale: 0.22 },// Ring
  { indices: [17, 18, 19, 20], widthScale: 0.19 },// Pinky
];

const PALM_HULL_INDICES = [0, 1, 2, 5, 9, 13, 17];

export class VirtualHandRenderer {
  constructor() {
    this.width = 0;
    this.height = 0;

    this.overlayCanvas = document.createElement('canvas');
    this.overlayCtx = this.overlayCanvas.getContext('2d');

    this.realMaskCanvas = document.createElement('canvas');
    this.realMaskCtx = this.realMaskCanvas.getContext('2d');

    this.displacedMaskCanvas = document.createElement('canvas');
    this.displacedMaskCtx = this.displacedMaskCanvas.getContext('2d');

    this.smoothedPxPerCm = 24;
  }

  _ensureSize(width, height) {
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.overlayCanvas.width = width;
    this.overlayCanvas.height = height;

    // Masks are softly feathered and sampled with GPU gl.LINEAR, so 1/4 res is 16x faster on mobile CPUs
    this.maskWidth = Math.max(80, Math.round(width / 4));
    this.maskHeight = Math.max(60, Math.round(height / 4));
    for (const c of [this.realMaskCanvas, this.displacedMaskCanvas]) {
      c.width = this.maskWidth;
      c.height = this.maskHeight;
    }
  }

  /**
   * Convert normalized hand landmarks into pixel coordinates + measure palm scale.
   */
  _projectHand(hand, width, height, offsetPxX = 0, offsetPxY = 0) {
    const pts = hand.map((pt) => ({
      x: pt.x * width + offsetPxX,
      y: pt.y * height + offsetPxY,
    }));

    const palmPx = Math.max(
      12,
      Math.hypot(pts[5].x - pts[17].x, pts[5].y - pts[17].y)
    );
    return { pts, palmPx };
  }

  /**
   * Compute spatial offset in normalized UV space (for GPU shader) and pixel space.
   * Positive cm shifts along the hand's perpendicular palm axis or horizontal viewport X.
   */
  computeOffset(hands, width, height, offsetCm) {
    if (!hands || hands.length === 0 || Math.abs(offsetCm) < 0.05) {
      return { offsetPxX: 0, offsetPxY: 0, offsetUvX: 0, offsetUvY: 0 };
    }
    const instPxPerCm = estimatePixelsPerCm(hands[0], width, height);
    this.smoothedPxPerCm = this.smoothedPxPerCm * 0.85 + instPxPerCm * 0.15;

    const offsetPxX = offsetCm * this.smoothedPxPerCm;
    return {
      offsetPxX,
      offsetPxY: 0,
      offsetUvX: offsetPxX / Math.max(1, width),
      offsetUvY: 0,
    };
  }

  /**
   * Render soft-feathered hand silhouette mask (plus entering wrist/forearm extension)
   * onto target quarter-resolution canvas. White = hand region to erase/blur.
   */
  renderMask(hands, width, height, target = 'real', offsetPxX = 0, offsetPxY = 0, expansion = 1.0) {
    this._ensureSize(width, height);
    const mw = this.maskWidth;
    const mh = this.maskHeight;
    const scaleX = mw / Math.max(1, width);
    const scaleY = mh / Math.max(1, height);
    const ctx = target === 'real' ? this.realMaskCtx : this.displacedMaskCtx;
    ctx.clearRect(0, 0, mw, mh);

    if (!hands || hands.length === 0) return target === 'real' ? this.realMaskCanvas : this.displacedMaskCanvas;

    ctx.save();
    ctx.filter = `blur(${Math.max(2, Math.round(2.5 * expansion))}px)`;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const hand of hands) {
      const { pts, palmPx } = this._projectHand(
        hand,
        mw,
        mh,
        offsetPxX * scaleX,
        offsetPxY * scaleY
      );
      const pad = expansion;

      // Extend wrist backward along forearm entry vector so the lower wrist/arm is also erased
      const wristVecX = pts[0].x - pts[9].x;
      const wristVecY = pts[0].y - pts[9].y;
      const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
      const extScale = target === 'real' ? 2.4 : 1.15;
      const armEndX = pts[0].x + (wristVecX / wristLen) * palmPx * extScale;
      const armEndY = pts[0].y + (wristVecY / wristLen) * palmPx * extScale;

      ctx.lineWidth = palmPx * 0.92 * pad;
      ctx.beginPath();
      ctx.moveTo(armEndX, armEndY);
      ctx.lineTo(pts[0].x, pts[0].y);
      ctx.stroke();

      // Palm core polygon + thick outline for full coverage
      ctx.beginPath();
      ctx.moveTo(pts[PALM_HULL_INDICES[0]].x, pts[PALM_HULL_INDICES[0]].y);
      for (let i = 1; i < PALM_HULL_INDICES.length; i++) {
        const pt = pts[PALM_HULL_INDICES[i]];
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = palmPx * 0.34 * pad;
      ctx.stroke();

      // Articulated fingers
      for (const chain of FINGER_CHAINS) {
        ctx.lineWidth = palmPx * chain.widthScale * 1.48 * pad;
        ctx.beginPath();
        ctx.moveTo(pts[chain.indices[0]].x, pts[chain.indices[0]].y);
        for (let i = 1; i < chain.indices.length; i++) {
          const pt = pts[chain.indices[i]];
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
      }
    }

    ctx.restore();
    return target === 'real' ? this.realMaskCanvas : this.displacedMaskCanvas;
  }

  /**
   * Render stylized virtual hand overlay ('glove' or 'cyber') at offset coordinates.
   */
  renderOverlay(hands, width, height, style, offsetPxX = 0, offsetPxY = 0) {
    this._ensureSize(width, height);
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, width, height);

    if (!hands || hands.length === 0 || style === 'blur') {
      return this.overlayCanvas;
    }

    for (const hand of hands) {
      const { pts, palmPx } = this._projectHand(hand, width, height, offsetPxX, offsetPxY);
      if (style === 'glove') {
        this._drawDarkGlove(ctx, pts, palmPx);
      } else if (style === 'cyber') {
        this._drawCyberHand(ctx, pts, palmPx);
      }
    }

    return this.overlayCanvas;
  }

  /**
   * Style 1: "Gant sombre" — Matte obsidian/neoprene tactile glove with realistic anatomical contour,
   * soft cast shadow, knuckle creases, and subtle specular sheen.
   */
  _drawDarkGlove(ctx, pts, palmPx) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const wristVecX = pts[0].x - pts[9].x;
    const wristVecY = pts[0].y - pts[9].y;
    const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
    const cuffX = pts[0].x + (wristVecX / wristLen) * palmPx * 0.85;
    const cuffY = pts[0].y + (wristVecY / wristLen) * palmPx * 0.85;

    // 1. Soft ambient contact shadow beneath the glove
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = palmPx * 0.28;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 8;

    // Glove base gradient (deep tactile charcoal/slate)
    const gloveGrad = ctx.createLinearGradient(cuffX, cuffY, pts[12].x, pts[12].y);
    gloveGrad.addColorStop(0, '#13161b');
    gloveGrad.addColorStop(0.55, '#1e222a');
    gloveGrad.addColorStop(1, '#2b303a');

    // Wrist cuff
    ctx.strokeStyle = gloveGrad;
    ctx.lineWidth = palmPx * 0.82;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();

    // Palm hull
    ctx.fillStyle = gloveGrad;
    ctx.beginPath();
    ctx.moveTo(pts[PALM_HULL_INDICES[0]].x, pts[PALM_HULL_INDICES[0]].y);
    for (let i = 1; i < PALM_HULL_INDICES.length; i++) {
      const pt = pts[PALM_HULL_INDICES[i]];
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = palmPx * 0.24;
    ctx.stroke();

    // Tapered phalanges for all 5 fingers
    for (const chain of FINGER_CHAINS) {
      const baseW = palmPx * chain.widthScale * 1.18;
      for (let i = 0; i < chain.indices.length - 1; i++) {
        const a = pts[chain.indices[i]];
        const b = pts[chain.indices[i + 1]];
        const taper = 1 - i * 0.13;
        ctx.lineWidth = baseW * taper;
        ctx.strokeStyle = gloveGrad;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.restore();

    // 2. Subtle matte latex/neoprene dorsal ridge highlights & knuckle folds
    ctx.strokeStyle = 'rgba(215, 224, 240, 0.14)';
    ctx.lineWidth = Math.max(1.5, palmPx * 0.045);
    for (const chain of FINGER_CHAINS) {
      const a = pts[chain.indices[0]];
      const b = pts[chain.indices[chain.indices.length - 1]];
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Knuckle seam arcs (PIP joints)
    ctx.strokeStyle = 'rgba(8, 10, 14, 0.55)';
    ctx.lineWidth = Math.max(1.2, palmPx * 0.03);
    for (const jointIdx of [3, 6, 7, 10, 11, 14, 15, 18, 19]) {
      const j = pts[jointIdx];
      ctx.beginPath();
      ctx.arc(j.x, j.y, palmPx * 0.075, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Cuff trim band
    const perpX = -(wristVecY / wristLen) * palmPx * 0.4;
    const perpY = (wristVecX / wristLen) * palmPx * 0.4;
    const bandX = pts[0].x + (wristVecX / wristLen) * palmPx * 0.25;
    const bandY = pts[0].y + (wristVecY / wristLen) * palmPx * 0.25;
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.22)';
    ctx.lineWidth = Math.max(2, palmPx * 0.05);
    ctx.beginPath();
    ctx.moveTo(bandX - perpX, bandY - perpY);
    ctx.lineTo(bandX + perpX, bandY + perpY);
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Style 2: "Cyber/Robot" — Articulated metallic prosthetic chassis with graphite plates,
   * hydraulic metacarpal linkages, and warm optical vermilion/amber servo rings.
   */
  _drawCyberHand(ctx, pts, palmPx) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const wristVecX = pts[0].x - pts[9].x;
    const wristVecY = pts[0].y - pts[9].y;
    const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
    const cuffX = pts[0].x + (wristVecX / wristLen) * palmPx * 0.72;
    const cuffY = pts[0].y + (wristVecY / wristLen) * palmPx * 0.72;

    // 1. Metallic wrist actuator collar
    ctx.strokeStyle = '#242933';
    ctx.lineWidth = palmPx * 0.62;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(218, 226, 238, 0.35)';
    ctx.lineWidth = Math.max(1.5, palmPx * 0.035);
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();

    // 2. Dorsal chassis plate (hexagonal metallic palm shell)
    const chassisGrad = ctx.createLinearGradient(pts[5].x, pts[5].y, pts[17].x, pts[17].y);
    chassisGrad.addColorStop(0, '#3a4250');
    chassisGrad.addColorStop(0.5, '#1b1f27');
    chassisGrad.addColorStop(1, '#313846');

    ctx.fillStyle = chassisGrad;
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.42)';
    ctx.lineWidth = Math.max(1.5, palmPx * 0.03);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[5].x, pts[5].y);
    ctx.lineTo(pts[9].x, pts[9].y);
    ctx.lineTo(pts[13].x, pts[13].y);
    ctx.lineTo(pts[17].x, pts[17].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Internal hydraulic metacarpal tendons from wrist (0) to MCP joints (5, 9, 13, 17)
    ctx.strokeStyle = 'rgba(232, 93, 42, 0.65)';
    ctx.lineWidth = Math.max(1.4, palmPx * 0.032);
    for (const mcpIdx of [2, 5, 9, 13, 17]) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[mcpIdx].x, pts[mcpIdx].y);
      ctx.stroke();
    }

    // 3. Articulated robotic finger segments
    for (const chain of FINGER_CHAINS) {
      const baseW = palmPx * chain.widthScale * 0.92;
      for (let i = 0; i < chain.indices.length - 1; i++) {
        const a = pts[chain.indices[i]];
        const b = pts[chain.indices[i + 1]];
        const segW = baseW * (1 - i * 0.14);

        // Dark mechanical strut outer casing
        ctx.strokeStyle = '#181c23';
        ctx.lineWidth = segW;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        // Brushed titanium inner plate
        ctx.strokeStyle = '#6c7789';
        ctx.lineWidth = segW * 0.5;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        // Precision center seam
        ctx.strokeStyle = 'rgba(242, 240, 235, 0.45)';
        ctx.lineWidth = Math.max(1, segW * 0.12);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // 4. Servo joint rings (knuckles & phalanges)
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      const isWrist = i === 0;
      const r = isWrist
        ? palmPx * 0.13
        : isTip
          ? palmPx * 0.085
          : palmPx * 0.072;

      ctx.fillStyle = '#0f1217';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = isTip ? '#ff8b5e' : '#e85d2a';
      ctx.lineWidth = Math.max(1.5, palmPx * 0.028);
      ctx.stroke();

      if (isTip || isWrist) {
        ctx.fillStyle = isTip ? '#ffe7dc' : '#e85d2a';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 0.38, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }
}
