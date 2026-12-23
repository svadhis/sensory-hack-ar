/**
 * Procedural 640x480 demo video source supporting both anatomical modes:
 *   - limbMode === 'arm' : Forearm stroked by a 5-fingered hand (emits 21-point hand landmarks)
 *   - limbMode === 'leg' : Lower leg/shin stroked by a bare foot (emits knee/ankle/heel/toe pose)
 *
 * Also supports clean background snapshots (limb-only, without the stroking effector) for
 * realistic Invisibility Cloak and displaced Virtual Hand/Foot verification without a webcam.
 */

export class DemoVideoSource {
  constructor(width = 640, height = 480) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d');

    this.bgCanvas = document.createElement('canvas');
    this.bgCanvas.width = width;
    this.bgCanvas.height = height;
    this.bgCtx = this.bgCanvas.getContext('2d');

    this.facingMode = 'environment';
    this.limbMode = 'arm'; // 'arm' | 'leg'
    this.lastHandLandmarks = [];
    this.lastFootPoses = [];
  }

  toggleFacing() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    return this.facingMode;
  }

  setLimbMode(limbMode) {
    this.limbMode = limbMode === 'leg' ? 'leg' : 'arm';
  }

  getSyntheticDetections(effectorType = 'hand') {
    return effectorType === 'foot' ? this.lastFootPoses : this.lastHandLandmarks;
  }

  renderCleanBackground(now) {
    this._drawStaticScene(this.bgCtx, now, false);
    return this.bgCanvas;
  }

  update(now) {
    const ctx = this.ctx;
    this._drawStaticScene(ctx, now, true);

    if (this.limbMode === 'leg') {
      this._drawStrokingFoot(ctx, now);
      this.lastHandLandmarks = [];
    } else {
      this._drawStrokingHand(ctx, now);
      this.lastFootPoses = [];
    }

    return this.canvas;
  }

  _drawStrokingHand(ctx, now) {
    const w = this.width;
    const h = this.height;
    const t = now * 0.001;

    const sweep = Math.sin(t * 1.9);
    const tipCenterX = w * 0.5 + sweep * 110;
    const tipCenterY = h * 0.54 + Math.sin(t * 3.8) * 10 - sweep * 9;
    const angle = 0.16 * sweep;

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const toWorld = (lx, ly) => ({
      x: tipCenterX + lx * cosA - ly * sinA,
      y: tipCenterY + lx * sinA + ly * cosA,
    });

    const curl = Math.sin(t * 3.8) * 4;

    const localPts = [
      [0, -148],
      [-28, -124], [-44, -96], [-52, -68], [-46, -42 + curl * 0.4],
      [-26, -86], [-28, -52], [-26, -24], [-23, -2 + curl * 0.6],
      [-7, -89], [-7, -50], [-6, -18], [-5, 6 + curl],
      [12, -85], [13, -50], [14, -22], [14, 0 + curl * 0.8],
      [29, -76], [32, -48], [33, -26], [33, -10 + curl * 0.5],
    ];

    const worldPts = localPts.map(([lx, ly]) => toWorld(lx, ly));
    this.lastHandLandmarks = [
      worldPts.map((pt) => ({
        x: pt.x / w,
        y: pt.y / h,
        z: 0,
      })),
    ];

    ctx.save();
    const ripple = ctx.createRadialGradient(
      worldPts[12].x, worldPts[12].y, 4,
      worldPts[12].x, worldPts[12].y, 44
    );
    ripple.addColorStop(0, 'rgba(232, 93, 42, 0.36)');
    ripple.addColorStop(1, 'rgba(232, 93, 42, 0)');
    ctx.fillStyle = ripple;
    ctx.beginPath();
    ctx.arc(worldPts[12].x, worldPts[12].y, 44, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(worldPts[9].x + 10, worldPts[12].y + 8, 42, 22, angle, 0, Math.PI * 2);
    ctx.fill();

    const skinGrad = ctx.createLinearGradient(
      worldPts[0].x, worldPts[0].y - 40,
      worldPts[12].x, worldPts[12].y + 10
    );
    skinGrad.addColorStop(0, '#b57e5f');
    skinGrad.addColorStop(0.55, '#d6a587');
    skinGrad.addColorStop(1, '#e7bda1');

    ctx.strokeStyle = skinGrad;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const wristDirX = worldPts[0].x - worldPts[9].x;
    const wristDirY = worldPts[0].y - worldPts[9].y;
    ctx.lineWidth = 48;
    ctx.beginPath();
    ctx.moveTo(worldPts[0].x + wristDirX * 1.4, worldPts[0].y + wristDirY * 1.4);
    ctx.lineTo(worldPts[0].x, worldPts[0].y);
    ctx.stroke();

    ctx.fillStyle = skinGrad;
    ctx.beginPath();
    ctx.moveTo(worldPts[0].x, worldPts[0].y);
    ctx.lineTo(worldPts[1].x, worldPts[1].y);
    ctx.lineTo(worldPts[2].x, worldPts[2].y);
    ctx.lineTo(worldPts[5].x, worldPts[5].y);
    ctx.lineTo(worldPts[9].x, worldPts[9].y);
    ctx.lineTo(worldPts[13].x, worldPts[13].y);
    ctx.lineTo(worldPts[17].x, worldPts[17].y);
    ctx.closePath();
    ctx.fill();

    const fingerChains = [
      { pts: [1, 2, 3, 4], width: 15 },
      { pts: [5, 6, 7, 8], width: 14 },
      { pts: [9, 10, 11, 12], width: 15 },
      { pts: [13, 14, 15, 16], width: 14 },
      { pts: [17, 18, 19, 20], width: 12 },
    ];

    ctx.strokeStyle = skinGrad;
    for (const chain of fingerChains) {
      ctx.lineWidth = chain.width;
      ctx.beginPath();
      const first = worldPts[chain.pts[0]];
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < chain.pts.length; i++) {
        const pt = worldPts[chain.pts[i]];
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    ctx.fillStyle = '#f2f0eb';
    ctx.beginPath();
    ctx.arc(worldPts[12].x, worldPts[12].y - 2, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawStrokingFoot(ctx, now) {
    const w = this.width;
    const h = this.height;
    const t = now * 0.001;

    const sweep = Math.sin(t * 1.65);
    const centerX = w * 0.5 + sweep * 95;
    const centerY = h * 0.54 + Math.sin(t * 3.3) * 9 - sweep * 8;
    const angle = 0.14 * sweep;

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const toWorld = (lx, ly) => ({
      x: centerX + lx * cosA - ly * sinA,
      y: centerY + lx * sinA + ly * cosA,
    });

    // Anatomical foot keypoints entering from top toward the stationary leg
    const knee = toWorld(-14, -240);
    const ankle = toWorld(-8, -124);
    const heel = toWorld(-24, -104);
    const toe = toWorld(8, 12);

    this.lastFootPoses = [
      {
        knee: { x: knee.x / w, y: knee.y / h },
        ankle: { x: ankle.x / w, y: ankle.y / h },
        heel: { x: heel.x / w, y: heel.y / h },
        toe: { x: toe.x / w, y: toe.y / h },
        source: 'sim',
      },
    ];

    const footLen = Math.hypot(toe.x - heel.x, toe.y - heel.y);
    const fx = (toe.x - heel.x) / footLen;
    const fy = (toe.y - heel.y) / footLen;
    const nx = -fy;
    const ny = fx;
    const footWidth = footLen * 0.39;
    const ball = { x: heel.x + fx * footLen * 0.72, y: heel.y + fy * footLen * 0.72 };
    const arch = { x: heel.x + fx * footLen * 0.42, y: heel.y + fy * footLen * 0.42 };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Tactile contact ripple
    const ripple = ctx.createRadialGradient(toe.x, toe.y, 4, toe.x, toe.y, 46);
    ripple.addColorStop(0, 'rgba(232, 93, 42, 0.36)');
    ripple.addColorStop(1, 'rgba(232, 93, 42, 0)');
    ctx.fillStyle = ripple;
    ctx.beginPath();
    ctx.arc(toe.x, toe.y, 46, 0, Math.PI * 2);
    ctx.fill();

    // Soft cast shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.beginPath();
    ctx.ellipse(ball.x + 10, ball.y + 12, 46, 24, angle, 0, Math.PI * 2);
    ctx.fill();

    const skinGrad = ctx.createLinearGradient(ankle.x, ankle.y - 40, toe.x, toe.y + 10);
    skinGrad.addColorStop(0, '#b0795a');
    skinGrad.addColorStop(0.55, '#d4a384');
    skinGrad.addColorStop(1, '#e6bca0');

    // Lower shin & ankle stem
    ctx.strokeStyle = skinGrad;
    ctx.lineWidth = footWidth * 0.82;
    ctx.beginPath();
    ctx.moveTo(knee.x, knee.y);
    ctx.lineTo(ankle.x, ankle.y);
    ctx.lineTo(heel.x, heel.y);
    ctx.stroke();

    // Foot sole/instep body
    const hw = footWidth * 0.44;
    const bw = footWidth * 0.56;
    ctx.fillStyle = skinGrad;
    ctx.beginPath();
    ctx.moveTo(heel.x - nx * hw, heel.y - ny * hw);
    ctx.quadraticCurveTo(arch.x - nx * hw * 0.82, arch.y - ny * hw * 0.82, ball.x - nx * bw, ball.y - ny * bw);
    ctx.lineTo(ball.x + nx * bw, ball.y + ny * bw);
    ctx.quadraticCurveTo(arch.x + nx * hw * 0.96, arch.y + ny * hw * 0.96, heel.x + nx * hw, heel.y + ny * hw);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(heel.x, heel.y, hw, 0, Math.PI * 2);
    ctx.fill();

    // 5 toes
    const toeSpecs = [
      { lat: -0.44, fwd: 1.04, r: 0.145 },
      { lat: -0.20, fwd: 1.02, r: 0.115 },
      { lat:  0.03, fwd: 0.97, r: 0.105 },
      { lat:  0.24, fwd: 0.90, r: 0.095 },
      { lat:  0.42, fwd: 0.81, r: 0.085 },
    ];
    ctx.strokeStyle = skinGrad;
    for (const ts of toeSpecs) {
      const bx = ball.x + nx * footWidth * ts.lat;
      const by = ball.y + ny * footWidth * ts.lat;
      const tx = heel.x + fx * footLen * ts.fwd + nx * footWidth * ts.lat * 1.05;
      const ty = heel.y + fy * footLen * ts.fwd + ny * footWidth * ts.lat * 1.05;
      ctx.lineWidth = footWidth * ts.r * 2.05;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }

    // Optical tip dot on big toe
    ctx.fillStyle = '#f2f0eb';
    ctx.beginPath();
    ctx.arc(toe.x - nx * footWidth * 0.44, toe.y - ny * footWidth * 0.44, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawStaticScene(ctx, now, showTimestamp) {
    const w = this.width;
    const h = this.height;
    const t = now * 0.001;

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.48, 30, w * 0.5, h * 0.5, w * 0.72);
    if (this.facingMode === 'environment') {
      bg.addColorStop(0, '#2a2724');
      bg.addColorStop(1, '#141312');
    } else {
      bg.addColorStop(0, '#232830');
      bg.addColorStop(1, '#101318');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const m = 28;
    const L = 18;
    ctx.moveTo(m, m + L); ctx.lineTo(m, m); ctx.lineTo(m + L, m);
    ctx.moveTo(w - m - L, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + L);
    ctx.moveTo(m, h - m - L); ctx.lineTo(m, h - m); ctx.lineTo(m + L, h - m);
    ctx.moveTo(w - m - L, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - L);
    ctx.stroke();

    if (showTimestamp) {
      ctx.fillStyle = 'rgba(242, 240, 235, 0.52)';
      ctx.font = '500 12px "DM Mono", monospace';
      ctx.textAlign = 'center';
      const label = this.limbMode === 'leg' ? 'SIM JAMBE' : 'SIM BRAS';
      ctx.fillText(`${label} · T ${(t % 100).toFixed(2)}s`, w * 0.5, 92);
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // Stationary limb (forearm OR lower leg/calf) across center
    ctx.save();
    ctx.translate(w * 0.5, h * 0.58);
    ctx.rotate(-0.07);

    const isLeg = this.limbMode === 'leg';
    const halfH = isLeg ? 72 : 56;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    this._drawLimbPath(ctx, 4, 15, isLeg);
    ctx.fill();

    const skinGrad = ctx.createLinearGradient(0, -halfH, 0, halfH);
    skinGrad.addColorStop(0, '#d8a686');
    skinGrad.addColorStop(0.45, '#c89271');
    skinGrad.addColorStop(1, '#9e6c50');
    ctx.fillStyle = skinGrad;
    this._drawLimbPath(ctx, 0, 0, isLeg);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 232, 214, 0.25)';
    ctx.lineWidth = isLeg ? 5 : 4;
    ctx.beginPath();
    ctx.moveTo(-210, isLeg ? -26 : -18);
    ctx.quadraticCurveTo(0, isLeg ? -32 : -24, 210, isLeg ? -16 : -12);
    ctx.stroke();
    ctx.restore();
  }

  _drawLimbPath(ctx, ox, oy, isLeg) {
    if (isLeg) {
      // Broader calf tapering gently toward ankle
      ctx.beginPath();
      ctx.moveTo(-290 + ox, -68 + oy);
      ctx.quadraticCurveTo(-40 + ox, -64 + oy, 265 + ox, -40 + oy);
      ctx.arc(265 + ox, 0 + oy, 40, -Math.PI / 2, Math.PI / 2);
      ctx.quadraticCurveTo(-40 + ox, 70 + oy, -290 + ox, 72 + oy);
      ctx.closePath();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(-280 + ox, -52 + oy);
    ctx.quadraticCurveTo(0 + ox, -44 + oy, 260 + ox, -34 + oy);
    ctx.arc(260 + ox, 0 + oy, 34, -Math.PI / 2, Math.PI / 2);
    ctx.quadraticCurveTo(0 + ox, 46 + oy, -280 + ox, 54 + oy);
    ctx.closePath();
  }
}
