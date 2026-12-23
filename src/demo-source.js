/**
 * Procedural 640x480 demo video source simulating an overhead camera view of a forearm
 * being stroked by a 5-fingered hand, plus synchronized 21-point MediaPipe landmarks
 * and clean background snapshot support for testing Level 1, 2, and 3 effects without a webcam.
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
    this.lastLandmarks = [];
  }

  /**
   * Toggle simulated camera perspective (changes subtle surface lighting).
   */
  toggleFacing() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    return this.facingMode;
  }

  /**
   * Return the latest 21-point MediaPipe-format hand landmarks for the simulated hand.
   */
  getSyntheticHands() {
    return this.lastLandmarks;
  }

  /**
   * Render a clean background frame (desk + stationary forearm, WITHOUT the stroking hand)
   * so "Capturer le fond" works realistically in simulation mode.
   */
  renderCleanBackground(now) {
    this._drawStaticScene(this.bgCtx, now, false);
    return this.bgCanvas;
  }

  /**
   * Render one procedural frame at time `now` (ms) and update synthetic 21-point hand landmarks.
   * @param {number} now
   */
  update(now) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const t = now * 0.001;

    this._drawStaticScene(ctx, now, true);

    // Smooth periodic stroking trajectory along the stationary forearm
    const sweep = Math.sin(t * 1.9);
    const tipCenterX = w * 0.5 + sweep * 110;
    const tipCenterY = h * 0.54 + Math.sin(t * 3.8) * 10 - sweep * 9;
    const angle = 0.16 * sweep;

    // Build anatomically proportional 21 MediaPipe landmarks in local hand coords
    // (hand entering from top, fingertips pointing downward onto the forearm)
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const toWorld = (lx, ly) => ({
      x: tipCenterX + lx * cosA - ly * sinA,
      y: tipCenterY + lx * sinA + ly * cosA,
    });

    // Subtle finger curl wave during the stroke
    const curl = Math.sin(t * 3.8) * 4;

    const localPts = [
      // 0: Wrist
      [0, -148],
      // 1-4: Thumb (CMC, MCP, IP, TIP)
      [-28, -124],
      [-44, -96],
      [-52, -68],
      [-46, -42 + curl * 0.4],
      // 5-8: Index (MCP, PIP, DIP, TIP)
      [-26, -86],
      [-28, -52],
      [-26, -24],
      [-23, -2 + curl * 0.6],
      // 9-12: Middle (MCP, PIP, DIP, TIP)
      [-7, -89],
      [-7, -50],
      [-6, -18],
      [-5, 6 + curl],
      // 13-16: Ring (MCP, PIP, DIP, TIP)
      [12, -85],
      [13, -50],
      [14, -22],
      [14, 0 + curl * 0.8],
      // 17-20: Pinky (MCP, PIP, DIP, TIP)
      [29, -76],
      [32, -48],
      [33, -26],
      [33, -10 + curl * 0.5],
    ];

    const worldPts = localPts.map(([lx, ly]) => toWorld(lx, ly));
    this.lastLandmarks = [
      worldPts.map((pt) => ({
        x: pt.x / w,
        y: pt.y / h,
        z: 0,
      })),
    ];

    // Soft tactile contact ripple on forearm
    ctx.save();
    const ripple = ctx.createRadialGradient(
      worldPts[12].x,
      worldPts[12].y,
      4,
      worldPts[12].x,
      worldPts[12].y,
      44
    );
    ripple.addColorStop(0, 'rgba(232, 93, 42, 0.36)');
    ripple.addColorStop(1, 'rgba(232, 93, 42, 0)');
    ctx.fillStyle = ripple;
    ctx.beginPath();
    ctx.arc(worldPts[12].x, worldPts[12].y, 44, 0, Math.PI * 2);
    ctx.fill();

    // Cast shadow beneath stroking hand
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(worldPts[9].x + 10, worldPts[12].y + 8, 42, 22, angle, 0, Math.PI * 2);
    ctx.fill();

    // Draw natural skin-toned stroking hand matching the 21 landmarks
    const skinGrad = ctx.createLinearGradient(
      worldPts[0].x,
      worldPts[0].y - 40,
      worldPts[12].x,
      worldPts[12].y + 10
    );
    skinGrad.addColorStop(0, '#b57e5f');
    skinGrad.addColorStop(0.55, '#d6a587');
    skinGrad.addColorStop(1, '#e7bda1');

    // Wrist & forearm entry stem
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

    // Palm polygon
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

    // Five articulated fingers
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

    // Optical tip dot on middle fingertip to make temporal delay / echo crystal clear
    ctx.fillStyle = '#f2f0eb';
    ctx.beginPath();
    ctx.arc(worldPts[12].x, worldPts[12].y - 2, 3.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
    return this.canvas;
  }

  _drawStaticScene(ctx, now, showTimestamp) {
    const w = this.width;
    const h = this.height;
    const t = now * 0.001;

    // Warm dark desk surface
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

    // Subtle tabletop calibration brackets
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
      ctx.fillText(`SIM · T ${(t % 100).toFixed(2)}s`, w * 0.5, 92);
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // Stationary forearm silhouette across center
    ctx.save();
    ctx.translate(w * 0.5, h * 0.56);
    ctx.rotate(-0.08);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    this._drawForearmPath(ctx, 4, 14);
    ctx.fill();

    const armGrad = ctx.createLinearGradient(0, -56, 0, 56);
    armGrad.addColorStop(0, '#d8a686');
    armGrad.addColorStop(0.45, '#c89271');
    armGrad.addColorStop(1, '#9e6c50');
    ctx.fillStyle = armGrad;
    this._drawForearmPath(ctx, 0, 0);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 232, 214, 0.25)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-210, -18);
    ctx.quadraticCurveTo(0, -24, 210, -12);
    ctx.stroke();
    ctx.restore();
  }

  _drawForearmPath(ctx, ox, oy) {
    ctx.beginPath();
    ctx.moveTo(-280 + ox, -52 + oy);
    ctx.quadraticCurveTo(0 + ox, -44 + oy, 260 + ox, -34 + oy);
    ctx.arc(260 + ox, 0 + oy, 34, -Math.PI / 2, Math.PI / 2);
    ctx.quadraticCurveTo(0 + ox, 46 + oy, -280 + ox, 54 + oy);
    ctx.closePath();
  }
}
