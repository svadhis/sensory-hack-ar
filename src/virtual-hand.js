/**
 * Offscreen 2D anatomical virtual effector (Hand OR Foot) & soft silhouette mask renderer.
 *
 * Supports two effector modes:
 *   - 'hand': 21-point MediaPipe Hand Landmarks -> Gant sombre, Cyber/Robot, Flou/Anonyme + AI mask
 *   - 'foot': Pose Foot Landmarks ({ knee, ankle, heel, toe }) -> Chaussette sombre, Cyber/Robot,
 *             Flou/Anonyme + AI foot/shin mask
 *
 * Produces:
 *   1. `overlayCanvas`: Stylized foreign hand/foot RGBA layer for 'glove' and 'cyber'
 *   2. `realMaskCanvas` (1/4 res): Soft-feathered mask at TRUE coordinates (Invisibility Cloak & auto-erase)
 *   3. `displacedMaskCanvas` (1/4 res): Soft-feathered mask at OFFSET coordinates (GPU Flou/Anonyme)
 */

import { estimatePixelsPerCm } from './hand-tracker.js';
import { estimateFootPixelsPerCm } from './foot-tracker.js';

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
    this.maskWidth = 0;
    this.maskHeight = 0;

    this.overlayCanvas = document.createElement('canvas');
    this.overlayCtx = this.overlayCanvas.getContext('2d');

    this.realMaskCanvas = document.createElement('canvas');
    this.realMaskCtx = this.realMaskCanvas.getContext('2d');

    this.displacedMaskCanvas = document.createElement('canvas');
    this.displacedMaskCtx = this.displacedMaskCanvas.getContext('2d');

    this.smoothedPxPerCm = 22;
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

  _projectFoot(foot, width, height, offsetPxX = 0, offsetPxY = 0) {
    const p = (pt) => ({
      x: pt.x * width + offsetPxX,
      y: pt.y * height + offsetPxY,
    });
    const knee = p(foot.knee);
    const ankle = p(foot.ankle);
    const heel = p(foot.heel);
    const toe = p(foot.toe);

    const footLen = Math.max(
      20,
      Math.hypot(toe.x - heel.x, toe.y - heel.y)
    );

    // Axis along heel -> toe
    const fx = (toe.x - heel.x) / footLen;
    const fy = (toe.y - heel.y) / footLen;
    // Perpendicular axis (width of foot)
    const nx = -fy;
    const ny = fx;

    // Shin entry axis (ankle -> knee)
    const sxRaw = knee.x - ankle.x;
    const syRaw = knee.y - ankle.y;
    const sLen = Math.max(1, Math.hypot(sxRaw, syRaw));
    const sx = sxRaw / sLen;
    const sy = syRaw / sLen;

    // Derived anatomical keypoints for toes & ball of foot
    const ball = {
      x: heel.x + fx * footLen * 0.72,
      y: heel.y + fy * footLen * 0.72,
    };
    const arch = {
      x: heel.x + fx * footLen * 0.42,
      y: heel.y + fy * footLen * 0.42,
    };
    const footWidth = footLen * 0.38;

    // 5 toe tips arrayed across the forefoot
    const toeOffsets = [
      { lat: -0.44, fwd: 1.04, r: 0.145 }, // Big toe
      { lat: -0.20, fwd: 1.02, r: 0.115 }, // 2nd toe
      { lat:  0.03, fwd: 0.97, r: 0.105 }, // 3rd toe
      { lat:  0.24, fwd: 0.90, r: 0.095 }, // 4th toe
      { lat:  0.42, fwd: 0.81, r: 0.085 }, // Little toe
    ];
    const toes = toeOffsets.map((t) => ({
      base: {
        x: ball.x + nx * footWidth * t.lat,
        y: ball.y + ny * footWidth * t.lat,
      },
      tip: {
        x: heel.x + fx * footLen * t.fwd + nx * footWidth * t.lat * 1.05,
        y: heel.y + fy * footLen * t.fwd + ny * footWidth * t.lat * 1.05,
      },
      radius: footWidth * t.r,
    }));

    return { knee, ankle, heel, toe, arch, ball, footLen, footWidth, fx, fy, nx, ny, sx, sy, toes };
  }

  /**
   * Compute spatial offset in normalized UV space and pixel space for either Hand or Foot.
   */
  computeOffset(detections, width, height, offsetCm, effectorType = 'hand') {
    if (!detections || detections.length === 0 || Math.abs(offsetCm) < 0.05) {
      return { offsetPxX: 0, offsetPxY: 0, offsetUvX: 0, offsetUvY: 0 };
    }
    const instPxPerCm =
      effectorType === 'foot'
        ? estimateFootPixelsPerCm(detections[0], width, height)
        : estimatePixelsPerCm(detections[0], width, height);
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
   * Render soft-feathered effector silhouette mask (Hand OR Foot) onto quarter-res canvas.
   */
  renderMask(
    detections,
    width,
    height,
    target = 'real',
    offsetPxX = 0,
    offsetPxY = 0,
    expansion = 1.0,
    effectorType = 'hand'
  ) {
    this._ensureSize(width, height);
    const mw = this.maskWidth;
    const mh = this.maskHeight;
    const scaleX = mw / Math.max(1, width);
    const scaleY = mh / Math.max(1, height);
    const ctx = target === 'real' ? this.realMaskCtx : this.displacedMaskCtx;
    ctx.clearRect(0, 0, mw, mh);

    if (!detections || detections.length === 0) {
      return target === 'real' ? this.realMaskCanvas : this.displacedMaskCanvas;
    }

    ctx.save();
    ctx.filter = `blur(${Math.max(2, Math.round(2.5 * expansion))}px)`;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (effectorType === 'foot') {
      for (const foot of detections) {
        this._drawFootMask(
          ctx,
          foot,
          mw,
          mh,
          offsetPxX * scaleX,
          offsetPxY * scaleY,
          expansion,
          target === 'real'
        );
      }
    } else {
      for (const hand of detections) {
        this._drawHandMask(
          ctx,
          hand,
          mw,
          mh,
          offsetPxX * scaleX,
          offsetPxY * scaleY,
          expansion,
          target === 'real'
        );
      }
    }

    ctx.restore();
    return target === 'real' ? this.realMaskCanvas : this.displacedMaskCanvas;
  }

  _drawHandMask(ctx, hand, mw, mh, ox, oy, pad, extendLimb) {
    const { pts, palmPx } = this._projectHand(hand, mw, mh, ox, oy);

    const wristVecX = pts[0].x - pts[9].x;
    const wristVecY = pts[0].y - pts[9].y;
    const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
    const extScale = extendLimb ? 2.4 : 1.15;
    const armEndX = pts[0].x + (wristVecX / wristLen) * palmPx * extScale;
    const armEndY = pts[0].y + (wristVecY / wristLen) * palmPx * extScale;

    ctx.lineWidth = palmPx * 0.92 * pad;
    ctx.beginPath();
    ctx.moveTo(armEndX, armEndY);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();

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

  _drawFootMask(ctx, foot, mw, mh, ox, oy, pad, extendLimb) {
    const f = this._projectFoot(foot, mw, mh, ox, oy);
    const shinExt = extendLimb ? f.footLen * 1.35 : f.footLen * 0.55;
    const shinEndX = f.ankle.x + f.sx * shinExt;
    const shinEndY = f.ankle.y + f.sy * shinExt;

    // Lower shin & ankle
    ctx.lineWidth = f.footWidth * 1.12 * pad;
    ctx.beginPath();
    ctx.moveTo(shinEndX, shinEndY);
    ctx.lineTo(f.ankle.x, f.ankle.y);
    ctx.lineTo(f.heel.x, f.heel.y);
    ctx.stroke();

    // Foot sole / instep body
    ctx.lineWidth = f.footWidth * 1.24 * pad;
    ctx.beginPath();
    ctx.moveTo(f.heel.x, f.heel.y);
    ctx.lineTo(f.ball.x, f.ball.y);
    ctx.stroke();

    // Forefoot & toes
    for (const t of f.toes) {
      ctx.lineWidth = t.radius * 2.55 * pad;
      ctx.beginPath();
      ctx.moveTo(t.base.x, t.base.y);
      ctx.lineTo(t.tip.x, t.tip.y);
      ctx.stroke();
    }
  }

  /**
   * Render stylized virtual effector overlay ('glove' or 'cyber') for Hand OR Foot.
   */
  renderOverlay(
    detections,
    width,
    height,
    style,
    offsetPxX = 0,
    offsetPxY = 0,
    effectorType = 'hand'
  ) {
    this._ensureSize(width, height);
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, width, height);

    if (!detections || detections.length === 0 || style === 'blur') {
      return this.overlayCanvas;
    }

    if (effectorType === 'foot') {
      for (const foot of detections) {
        const f = this._projectFoot(foot, width, height, offsetPxX, offsetPxY);
        if (style === 'glove') {
          this._drawDarkFootSock(ctx, f);
        } else if (style === 'cyber') {
          this._drawCyberFoot(ctx, f);
        }
      }
      return this.overlayCanvas;
    }

    for (const hand of detections) {
      const { pts, palmPx } = this._projectHand(hand, width, height, offsetPxX, offsetPxY);
      if (style === 'glove') {
        this._drawDarkGlove(ctx, pts, palmPx);
      } else if (style === 'cyber') {
        this._drawCyberHand(ctx, pts, palmPx);
      }
    }

    return this.overlayCanvas;
  }

  /* ========================================================================
     HAND AVATARS (3.1 Main tierce)
     ======================================================================== */

  _drawDarkGlove(ctx, pts, palmPx) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const wristVecX = pts[0].x - pts[9].x;
    const wristVecY = pts[0].y - pts[9].y;
    const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
    const cuffX = pts[0].x + (wristVecX / wristLen) * palmPx * 0.85;
    const cuffY = pts[0].y + (wristVecY / wristLen) * palmPx * 0.85;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = palmPx * 0.28;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 8;

    const gloveGrad = ctx.createLinearGradient(cuffX, cuffY, pts[12].x, pts[12].y);
    gloveGrad.addColorStop(0, '#13161b');
    gloveGrad.addColorStop(0.55, '#1e222a');
    gloveGrad.addColorStop(1, '#2b303a');

    ctx.strokeStyle = gloveGrad;
    ctx.lineWidth = palmPx * 0.82;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();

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

    ctx.strokeStyle = 'rgba(8, 10, 14, 0.55)';
    ctx.lineWidth = Math.max(1.2, palmPx * 0.03);
    for (const jointIdx of [3, 6, 7, 10, 11, 14, 15, 18, 19]) {
      const j = pts[jointIdx];
      ctx.beginPath();
      ctx.arc(j.x, j.y, palmPx * 0.075, 0, Math.PI * 2);
      ctx.stroke();
    }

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

  _drawCyberHand(ctx, pts, palmPx) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const wristVecX = pts[0].x - pts[9].x;
    const wristVecY = pts[0].y - pts[9].y;
    const wristLen = Math.max(1, Math.hypot(wristVecX, wristVecY));
    const cuffX = pts[0].x + (wristVecX / wristLen) * palmPx * 0.72;
    const cuffY = pts[0].y + (wristVecY / wristLen) * palmPx * 0.72;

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

    ctx.strokeStyle = 'rgba(232, 93, 42, 0.65)';
    ctx.lineWidth = Math.max(1.4, palmPx * 0.032);
    for (const mcpIdx of [2, 5, 9, 13, 17]) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[mcpIdx].x, pts[mcpIdx].y);
      ctx.stroke();
    }

    for (const chain of FINGER_CHAINS) {
      const baseW = palmPx * chain.widthScale * 0.92;
      for (let i = 0; i < chain.indices.length - 1; i++) {
        const a = pts[chain.indices[i]];
        const b = pts[chain.indices[i + 1]];
        const segW = baseW * (1 - i * 0.14);

        ctx.strokeStyle = '#181c23';
        ctx.lineWidth = segW;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        ctx.strokeStyle = '#6c7789';
        ctx.lineWidth = segW * 0.5;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(242, 240, 235, 0.45)';
        ctx.lineWidth = Math.max(1, segW * 0.12);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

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

  /* ========================================================================
     FOOT AVATARS (3.1 Pied tierce)
     ======================================================================== */

  /**
   * Style 1 (Foot): "Chaussette / Botte sombre" — Matte obsidian neoprene anatomical foot
   * covering lower shin, ankle, heel, instep, and 5 tactile toe contours.
   */
  _drawDarkFootSock(ctx, f) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const cuffX = f.ankle.x + f.sx * f.footLen * 0.58;
    const cuffY = f.ankle.y + f.sy * f.footLen * 0.58;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = f.footWidth * 0.32;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 9;

    const sockGrad = ctx.createLinearGradient(cuffX, cuffY, f.toe.x, f.toe.y);
    sockGrad.addColorStop(0, '#12151a');
    sockGrad.addColorStop(0.55, '#1f232c');
    sockGrad.addColorStop(1, '#2c323e');

    // Shin cuff to ankle & heel
    ctx.strokeStyle = sockGrad;
    ctx.lineWidth = f.footWidth * 0.78;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(f.ankle.x, f.ankle.y);
    ctx.lineTo(f.heel.x, f.heel.y);
    ctx.stroke();

    // Foot body contour (heel -> arch -> ball)
    const hw = f.footWidth * 0.42;
    const bw = f.footWidth * 0.56;
    ctx.fillStyle = sockGrad;
    ctx.beginPath();
    ctx.moveTo(f.heel.x - f.nx * hw, f.heel.y - f.ny * hw);
    ctx.quadraticCurveTo(
      f.arch.x - f.nx * (hw * 0.82),
      f.arch.y - f.ny * (hw * 0.82),
      f.ball.x - f.nx * bw,
      f.ball.y - f.ny * bw
    );
    ctx.lineTo(f.ball.x + f.nx * bw, f.ball.y + f.ny * bw);
    ctx.quadraticCurveTo(
      f.arch.x + f.nx * (hw * 0.98),
      f.arch.y + f.ny * (hw * 0.98),
      f.heel.x + f.nx * hw,
      f.heel.y + f.ny * hw
    );
    ctx.closePath();
    ctx.fill();

    // Heel cap & ball rounding
    ctx.beginPath();
    ctx.arc(f.heel.x, f.heel.y, hw, 0, Math.PI * 2);
    ctx.fill();

    // Five articulated toes
    for (const t of f.toes) {
      ctx.strokeStyle = sockGrad;
      ctx.lineWidth = t.radius * 2.05;
      ctx.beginPath();
      ctx.moveTo(t.base.x, t.base.y);
      ctx.lineTo(t.tip.x, t.tip.y);
      ctx.stroke();
    }
    ctx.restore();

    // Subtle matte dorsal tendon highlight
    ctx.strokeStyle = 'rgba(215, 224, 240, 0.14)';
    ctx.lineWidth = Math.max(1.8, f.footWidth * 0.05);
    ctx.beginPath();
    ctx.moveTo(f.ankle.x, f.ankle.y);
    ctx.lineTo(f.ball.x, f.ball.y);
    ctx.stroke();

    // Neoprene seam line across midfoot & ankle cuff trim
    const bandX = f.ankle.x + f.sx * f.footLen * 0.28;
    const bandY = f.ankle.y + f.sy * f.footLen * 0.28;
    const perpSx = -f.sy * f.footWidth * 0.36;
    const perpSy = f.sx * f.footWidth * 0.36;
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.22)';
    ctx.lineWidth = Math.max(2, f.footWidth * 0.055);
    ctx.beginPath();
    ctx.moveTo(bandX - perpSx, bandY - perpSy);
    ctx.lineTo(bandX + perpSx, bandY + perpSy);
    ctx.stroke();

    // Subtle toe-crease arcs
    ctx.strokeStyle = 'rgba(8, 10, 14, 0.55)';
    ctx.lineWidth = Math.max(1.2, f.footWidth * 0.032);
    for (const t of f.toes) {
      ctx.beginPath();
      ctx.arc(t.base.x, t.base.y, t.radius * 0.8, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Style 2 (Foot): "Cyber/Robot" — Articulated bionic foot & ankle prosthesis with brushed
   * titanium chassis, hydraulic Achilles & metatarsal tendons, and optical amber servos.
   */
  _drawCyberFoot(ctx, f) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const cuffX = f.ankle.x + f.sx * f.footLen * 0.62;
    const cuffY = f.ankle.y + f.sy * f.footLen * 0.62;

    // 1. Tibial prosthetic pylon
    ctx.strokeStyle = '#1b2028';
    ctx.lineWidth = f.footWidth * 0.56;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(f.ankle.x, f.ankle.y);
    ctx.stroke();

    ctx.strokeStyle = '#6c7789';
    ctx.lineWidth = f.footWidth * 0.24;
    ctx.beginPath();
    ctx.moveTo(cuffX, cuffY);
    ctx.lineTo(f.ankle.x, f.ankle.y);
    ctx.stroke();

    // 2. Metallic midfoot chassis shell
    const chassisGrad = ctx.createLinearGradient(
      f.heel.x - f.nx * f.footWidth * 0.5,
      f.heel.y - f.ny * f.footWidth * 0.5,
      f.ball.x + f.nx * f.footWidth * 0.5,
      f.ball.y + f.ny * f.footWidth * 0.5
    );
    chassisGrad.addColorStop(0, '#3a4250');
    chassisGrad.addColorStop(0.5, '#191d25');
    chassisGrad.addColorStop(1, '#313948');

    const hw = f.footWidth * 0.36;
    const bw = f.footWidth * 0.5;
    ctx.fillStyle = chassisGrad;
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.42)';
    ctx.lineWidth = Math.max(1.5, f.footWidth * 0.032);
    ctx.beginPath();
    ctx.moveTo(f.heel.x - f.nx * hw, f.heel.y - f.ny * hw);
    ctx.lineTo(f.ball.x - f.nx * bw, f.ball.y - f.ny * bw);
    ctx.lineTo(f.ball.x + f.nx * bw, f.ball.y + f.ny * bw);
    ctx.lineTo(f.heel.x + f.nx * hw, f.heel.y + f.ny * hw);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 3. Hydraulic Achilles + metatarsal optical tendons
    ctx.strokeStyle = 'rgba(232, 93, 42, 0.72)';
    ctx.lineWidth = Math.max(1.5, f.footWidth * 0.038);
    ctx.beginPath();
    ctx.moveTo(f.ankle.x, f.ankle.y);
    ctx.lineTo(f.heel.x, f.heel.y);
    ctx.stroke();

    for (const t of f.toes) {
      ctx.beginPath();
      ctx.moveTo(f.ankle.x, f.ankle.y);
      ctx.lineTo(t.base.x, t.base.y);
      ctx.stroke();
    }

    // 4. Mechanical articulated toes
    for (const t of f.toes) {
      ctx.strokeStyle = '#181c23';
      ctx.lineWidth = t.radius * 1.7;
      ctx.beginPath();
      ctx.moveTo(t.base.x, t.base.y);
      ctx.lineTo(t.tip.x, t.tip.y);
      ctx.stroke();

      ctx.strokeStyle = '#6c7789';
      ctx.lineWidth = t.radius * 0.85;
      ctx.beginPath();
      ctx.moveTo(t.base.x, t.base.y);
      ctx.lineTo(t.tip.x, t.tip.y);
      ctx.stroke();

      // Toe tip sensor ring
      const r = t.radius * 0.78;
      ctx.fillStyle = '#0f1217';
      ctx.beginPath();
      ctx.arc(t.tip.x, t.tip.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ff8b5e';
      ctx.lineWidth = Math.max(1.4, f.footWidth * 0.028);
      ctx.stroke();

      ctx.fillStyle = '#ffe7dc';
      ctx.beginPath();
      ctx.arc(t.tip.x, t.tip.y, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Primary Ankle & Heel rotary servos
    for (const [pt, scale] of [[f.ankle, 0.22], [f.heel, 0.14]]) {
      const r = f.footWidth * scale;
      ctx.fillStyle = '#0f1217';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#e85d2a';
      ctx.lineWidth = Math.max(1.8, f.footWidth * 0.04);
      ctx.stroke();
      ctx.fillStyle = '#e85d2a';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
