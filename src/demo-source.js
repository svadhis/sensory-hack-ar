/**
 * Procedural 640x480 demo video source simulating an overhead camera view of a forearm
 * being stroked by a hand, plus subtle orientation markers to verify Mirror/Rotation/Delay/Echo/Strobe.
 */

export class DemoVideoSource {
  constructor(width = 640, height = 480) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d');
    this.facingMode = 'environment';
  }

  /**
   * Toggle simulated camera perspective (changes subtle surface lighting & orientation tag).
   */
  toggleFacing() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    return this.facingMode;
  }

  /**
   * Render one procedural frame at time `now` (ms).
   * @param {number} now
   */
  update(now) {
    const ctx = this.ctx;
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

    // Subtle tabletop calibration markers (useful to observe Mirror/Offset/Zoom)
    ctx.save();
    ctx.strokeStyle = 'rgba(242, 240, 235, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    // Corner brackets
    const m = 28;
    const L = 18;
    ctx.moveTo(m, m + L); ctx.lineTo(m, m); ctx.lineTo(m + L, m);
    ctx.moveTo(w - m - L, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + L);
    ctx.moveTo(m, h - m - L); ctx.lineTo(m, h - m); ctx.lineTo(m + L, h - m);
    ctx.moveTo(w - m - L, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - L);
    ctx.stroke();

    // Directional text marker centered in portrait-safe crop (flips cleanly on Mirror/Rotate)
    ctx.fillStyle = 'rgba(242, 240, 235, 0.52)';
    ctx.font = '500 12px "DM Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`SIM · T ${(t % 100).toFixed(2)}s`, w * 0.5, 92);
    ctx.textAlign = 'left';
    ctx.restore();

    // Stationary forearm silhouette across center
    ctx.save();
    ctx.translate(w * 0.5, h * 0.55);
    ctx.rotate(-0.08);

    // Drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    this._drawForearmPath(ctx, 4, 14);
    ctx.fill();

    // Skin gradient
    const armGrad = ctx.createLinearGradient(0, -56, 0, 56);
    armGrad.addColorStop(0, '#d8a686');
    armGrad.addColorStop(0.45, '#c89271');
    armGrad.addColorStop(1, '#9e6c50');
    ctx.fillStyle = armGrad;
    this._drawForearmPath(ctx, 0, 0);
    ctx.fill();

    // Subtle anatomical highlight
    ctx.strokeStyle = 'rgba(255, 232, 214, 0.25)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-210, -18);
    ctx.quadraticCurveTo(0, -24, 210, -12);
    ctx.stroke();
    ctx.restore();

    // Moving stroking hand/fingertips sweeping smoothly back and forth along the forearm
    const sweep = Math.sin(t * 2.1);
    const fingerX = w * 0.5 + sweep * 155;
    const fingerY = h * 0.53 + Math.sin(t * 4.2) * 14 - sweep * 12;

    // Contact ripple on skin
    ctx.save();
    const ripple = ctx.createRadialGradient(fingerX, fingerY, 4, fingerX, fingerY, 44);
    ripple.addColorStop(0, 'rgba(232, 93, 42, 0.42)');
    ripple.addColorStop(1, 'rgba(232, 93, 42, 0)');
    ctx.fillStyle = ripple;
    ctx.beginPath();
    ctx.arc(fingerX, fingerY, 44, 0, Math.PI * 2);
    ctx.fill();

    // Stylized stroking fingers entering from top
    ctx.translate(fingerX, fingerY);
    ctx.rotate(0.18 * sweep);

    // Soft cast shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(6, 12, 30, 18, 0, 0, Math.PI * 2);
    ctx.fill();

    // Three fingertips + palm stem
    const fingerGrad = ctx.createLinearGradient(0, -135, 0, 14);
    fingerGrad.addColorStop(0, '#b98263');
    fingerGrad.addColorStop(0.65, '#ddb092');
    fingerGrad.addColorStop(1, '#e8bfa3');
    ctx.fillStyle = fingerGrad;

    const offsets = [-15, 0, 15];
    for (const ox of offsets) {
      ctx.beginPath();
      ctx.roundRect(ox - 7, -110, 14, 120, 7);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.roundRect(-24, -170, 48, 86, 20);
    ctx.fill();

    // High-contrast optical tip dot so Delay / Echo / Strobe motion is crystal clear
    ctx.fillStyle = '#f2f0eb';
    ctx.beginPath();
    ctx.arc(0, -2, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return this.canvas;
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
