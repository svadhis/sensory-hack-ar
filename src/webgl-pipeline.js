/**
 * Modular WebGL2 visual processing pipeline for sensory attenuation experiments (V2: Levels 1, 2 & 3).
 *
 * Fixed processing order for full combinability:
 *   1. Source capture -> Dynamic Timestamp Ring Buffer (1.1 Temporal Delay) storing { tex, timestamp, hands }
 *   2. Frame Hold Latch -> Hold FBO + latched hands (2.2 Stroboscope / Frame Drop)
 *   3. Motion Energy Accumulator (inter-frame |t - t-1| for 3.2 Motion Eraser)
 *   4. Invisibility Cloak Pass (3.2 Bras invisible: YCbCr Background Diff + Motion Eraser OR AI Hand Mask,
 *      plus auto-erasing the true hand when 3.1 Virtual Hand is spatially offset & background is captured)
 *   5. Virtual Hand Compositor Pass (3.1 Main tierce: Gant sombre, Cyber/Robot, or GPU Flou/Anonyme)
 *   6. Motion Echo Pass (2.1 Bras fantôme: framerate-normalized ping-pong persistence)
 *   7. Final Display Pass (1.2 Miroir H/V, Rotation 180° + 1.3 Zoom, Offset X/Y + Aspect Cover Fit)
 */

import { VirtualHandRenderer } from './virtual-hand.js';

const MAX_RING_SLOTS = 56; // Covers 800ms at 60 FPS with safety margin

const FULLSCREEN_VERT_SRC = `#version 300 es
out vec2 vUv;
void main() {
  vec2 pos = vec2(
    float((gl_VertexID & 1) << 2) - 1.0,
    float((gl_VertexID & 2) << 1) - 1.0
  );
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const COPY_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uSource;
out vec4 fragColor;
void main() {
  fragColor = texture(uSource, vUv);
}
`;

const MOTION_MASK_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uCurrent;
uniform sampler2D uPrevFrame;
uniform sampler2D uPrevMotion;
uniform vec2 uTexelSize;
uniform float uDecay;
uniform float uSensitivity;
out vec4 fragColor;

void main() {
  // 5-tap spatial blur on inter-frame difference to reduce sensor noise on mobile cameras
  vec3 c0 = texture(uCurrent, vUv).rgb;
  vec3 p0 = texture(uPrevFrame, vUv).rgb;
  float diff = length(c0 - p0);

  vec2 d = uTexelSize * 2.5;
  diff += length(texture(uCurrent, vUv + vec2(d.x, 0.0)).rgb - texture(uPrevFrame, vUv + vec2(d.x, 0.0)).rgb);
  diff += length(texture(uCurrent, vUv - vec2(d.x, 0.0)).rgb - texture(uPrevFrame, vUv - vec2(d.x, 0.0)).rgb);
  diff += length(texture(uCurrent, vUv + vec2(0.0, d.y)).rgb - texture(uPrevFrame, vUv + vec2(0.0, d.y)).rgb);
  diff += length(texture(uCurrent, vUv - vec2(0.0, d.y)).rgb - texture(uPrevFrame, vUv - vec2(0.0, d.y)).rgb);
  diff *= 0.2;

  float low = mix(0.14, 0.035, uSensitivity);
  float high = low + 0.09;
  float instMotion = smoothstep(low, high, diff);

  // Dilated decay from previous motion mask for smooth coverage of moving fingers
  float prev = texture(uPrevMotion, vUv).r;
  vec2 dm = uTexelSize * 3.0;
  float prevDilate = max(prev, max(
    max(texture(uPrevMotion, vUv + vec2(dm.x, 0.0)).r, texture(uPrevMotion, vUv - vec2(dm.x, 0.0)).r),
    max(texture(uPrevMotion, vUv + vec2(0.0, dm.y)).r, texture(uPrevMotion, vUv - vec2(0.0, dm.y)).r)
  ));

  float energy = max(instMotion, prevDilate * uDecay);
  fragColor = vec4(energy, energy, energy, 1.0);
}
`;

const CLOAK_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uCurrent;
uniform sampler2D uBackground;
uniform sampler2D uMotionMask;
uniform sampler2D uHandMask;
uniform vec2 uTexelSize;
uniform float uUseMotionMode; // 1.0 = YCbCr diff + motion eraser, 0.0 = AI hand mask
uniform float uCloakActive;   // 1.0 = user enabled Invisibility Cloak
uniform float uAutoEraseHand; // 1.0 = auto-erase original hand under offset Virtual Hand
uniform float uSensitivity;   // 0.15 .. 0.90
out vec4 fragColor;

vec3 rgbToYCbCr(vec3 c) {
  float y  =  0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  return vec3(y, cb, cr);
}

void main() {
  vec4 curr = texture(uCurrent, vUv);
  vec4 bg = texture(uBackground, vUv);

  float eraseAlpha = 0.0;

  if (uCloakActive > 0.5) {
    if (uUseMotionMode > 0.5) {
      // YCbCr difference with higher chrominance weight to tolerate cast shadows
      vec3 yccCurr = rgbToYCbCr(curr.rgb);
      vec3 yccBg = rgbToYCbCr(bg.rgb);
      float dy = abs(yccCurr.x - yccBg.x);
      float dc = length(yccCurr.yz - yccBg.yz);
      float bgDist = dy * 0.72 + dc * 2.4;

      // Soften with local neighbors for clean feathering
      vec2 d = uTexelSize * 2.0;
      float motion = texture(uMotionMask, vUv).r;
      motion = max(motion, texture(uMotionMask, vUv + vec2(d.x, 0.0)).r * 0.85);
      motion = max(motion, texture(uMotionMask, vUv - vec2(d.x, 0.0)).r * 0.85);
      motion = max(motion, texture(uMotionMask, vUv + vec2(0.0, d.y)).r * 0.85);
      motion = max(motion, texture(uMotionMask, vUv - vec2(0.0, d.y)).r * 0.85);

      float thresh = mix(0.32, 0.075, uSensitivity);
      float diffMask = smoothstep(thresh, thresh + 0.11, bgDist);

      // Fuse static background difference with temporal motion mask (handles skin-on-skin)
      eraseAlpha = clamp(max(diffMask, motion * 1.05), 0.0, 1.0);
    } else {
      // AI hand silhouette mask + gentle shadow boost in hand perimeter
      float aiMask = texture(uHandMask, vUv).r;
      float boosted = smoothstep(0.08, 0.62, aiMask);
      eraseAlpha = boosted;
    }
  }

  if (uAutoEraseHand > 0.5) {
    float autoMask = smoothstep(0.08, 0.58, texture(uHandMask, vUv).r);
    eraseAlpha = max(eraseAlpha, autoMask);
  }

  fragColor = mix(curr, bg, eraseAlpha);
}
`;

const VIRTUAL_HAND_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uBase;
uniform sampler2D uOrigSource;
uniform sampler2D uOverlay;
uniform sampler2D uDisplacedMask;
uniform vec2 uTexelSize;
uniform vec2 uOffsetUv;
uniform float uStyleMode; // 0.0 = overlay (glove/cyber), 1.0 = GPU frosted blur (Flou/Anonyme)
out vec4 fragColor;

void main() {
  vec4 base = texture(uBase, vUv);

  if (uStyleMode > 0.5) {
    // Style 3: Flou/Anonyme — frosted Gaussian blur + subtle cool anonymizing desaturation
    float mask = smoothstep(0.06, 0.65, texture(uDisplacedMask, vUv).r);
    if (mask <= 0.004) {
      fragColor = base;
      return;
    }

    vec2 sampleCenter = clamp(vUv - uOffsetUv, vec2(0.002), vec2(0.998));
    vec2 r1 = uTexelSize * 5.0;
    vec2 r2 = uTexelSize * 11.0;

    vec3 acc = texture(uOrigSource, sampleCenter).rgb * 0.16;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( r1.x,  0.0), 0.0, 1.0)).rgb * 0.09;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2(-r1.x,  0.0), 0.0, 1.0)).rgb * 0.09;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( 0.0,  r1.y), 0.0, 1.0)).rgb * 0.09;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( 0.0, -r1.y), 0.0, 1.0)).rgb * 0.09;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( r1.x,  r1.y), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2(-r1.x,  r1.y), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( r1.x, -r1.y), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2(-r1.x, -r1.y), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( r2.x,  0.0), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2(-r2.x,  0.0), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( 0.0,  r2.y), 0.0, 1.0)).rgb * 0.06;
    acc += texture(uOrigSource, clamp(sampleCenter + vec2( 0.0, -r2.y), 0.0, 1.0)).rgb * 0.06;

    // Slight cool frosted desaturation so the hand no longer reads as your own skin tone
    float luma = dot(acc, vec3(0.299, 0.587, 0.114));
    vec3 frosted = mix(acc, vec3(luma) * vec3(0.92, 0.96, 1.03), 0.62);
    frosted = mix(frosted, vec3(0.86, 0.89, 0.93), 0.12);

    fragColor = vec4(mix(base.rgb, frosted, mask), 1.0);
    return;
  }

  // Styles 1 & 2: Gant sombre & Cyber/Robot RGBA overlay
  vec4 ov = texture(uOverlay, vUv);
  fragColor = vec4(mix(base.rgb, ov.rgb, ov.a), 1.0);
}
`;

const ECHO_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uCurrent;
uniform sampler2D uPrevEcho;
uniform float uPersistence;
out vec4 fragColor;
void main() {
  vec4 curr = texture(uCurrent, vUv);
  vec4 prev = texture(uPrevEcho, vUv);
  fragColor = mix(curr, prev, uPersistence);
}
`;

const DISPLAY_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uSource;
uniform float uCanvasAspect;
uniform float uSourceAspect;
uniform float uZoom;
uniform vec2 uOffset;
uniform float uMirrorH;
uniform float uMirrorV;
uniform float uRotate180;
out vec4 fragColor;

void main() {
  vec2 p = vUv - 0.5;

  // 1. Pan offset in viewport coordinates (+X right, +Y down)
  p -= vec2(uOffset.x, -uOffset.y);

  // 2. Optical zoom around viewport center
  p /= max(uZoom, 1.0);

  // 3. Rotation 180 deg
  if (uRotate180 > 0.5) {
    p = -p;
  }

  // 4. Mirror H / V
  if (uMirrorH > 0.5) {
    p.x = -p.x;
  }
  if (uMirrorV > 0.5) {
    p.y = -p.y;
  }

  // 5. Aspect-preserving cover fit
  if (uCanvasAspect > uSourceAspect) {
    p.y *= uSourceAspect / uCanvasAspect;
  } else {
    p.x *= uCanvasAspect / uSourceAspect;
  }

  vec2 uv = p + 0.5;

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    fragColor = vec4(0.043, 0.047, 0.055, 1.0);
    return;
  }

  fragColor = texture(uSource, uv);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${info}`);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${info}`);
  }
  return program;
}

function createTexture(gl, width, height) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (width > 0 && height > 0) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function createFramebufferTarget(gl, width, height) {
  const tex = createTexture(gl, width, height);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex };
}

function deleteTarget(gl, target) {
  if (!target) return;
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.tex);
}

export class WebGLPipeline {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      throw new Error('WebGL2 non supporté par ce navigateur.');
    }

    this.gl = gl;
    this.sourceWidth = 0;
    this.sourceHeight = 0;
    this.vao = gl.createVertexArray();
    this.handRenderer = new VirtualHandRenderer();

    // Compile shader programs
    this.copyProgram = createProgram(gl, FULLSCREEN_VERT_SRC, COPY_FRAG_SRC);
    this.motionMaskProgram = createProgram(gl, FULLSCREEN_VERT_SRC, MOTION_MASK_FRAG_SRC);
    this.cloakProgram = createProgram(gl, FULLSCREEN_VERT_SRC, CLOAK_FRAG_SRC);
    this.virtualHandProgram = createProgram(gl, FULLSCREEN_VERT_SRC, VIRTUAL_HAND_FRAG_SRC);
    this.echoProgram = createProgram(gl, FULLSCREEN_VERT_SRC, ECHO_FRAG_SRC);
    this.displayProgram = createProgram(gl, FULLSCREEN_VERT_SRC, DISPLAY_FRAG_SRC);

    // Uniform locations
    this.copyLocs = {
      uSource: gl.getUniformLocation(this.copyProgram, 'uSource'),
    };
    this.motionMaskLocs = {
      uCurrent: gl.getUniformLocation(this.motionMaskProgram, 'uCurrent'),
      uPrevFrame: gl.getUniformLocation(this.motionMaskProgram, 'uPrevFrame'),
      uPrevMotion: gl.getUniformLocation(this.motionMaskProgram, 'uPrevMotion'),
      uTexelSize: gl.getUniformLocation(this.motionMaskProgram, 'uTexelSize'),
      uDecay: gl.getUniformLocation(this.motionMaskProgram, 'uDecay'),
      uSensitivity: gl.getUniformLocation(this.motionMaskProgram, 'uSensitivity'),
    };
    this.cloakLocs = {
      uCurrent: gl.getUniformLocation(this.cloakProgram, 'uCurrent'),
      uBackground: gl.getUniformLocation(this.cloakProgram, 'uBackground'),
      uMotionMask: gl.getUniformLocation(this.cloakProgram, 'uMotionMask'),
      uHandMask: gl.getUniformLocation(this.cloakProgram, 'uHandMask'),
      uTexelSize: gl.getUniformLocation(this.cloakProgram, 'uTexelSize'),
      uUseMotionMode: gl.getUniformLocation(this.cloakProgram, 'uUseMotionMode'),
      uCloakActive: gl.getUniformLocation(this.cloakProgram, 'uCloakActive'),
      uAutoEraseHand: gl.getUniformLocation(this.cloakProgram, 'uAutoEraseHand'),
      uSensitivity: gl.getUniformLocation(this.cloakProgram, 'uSensitivity'),
    };
    this.virtualHandLocs = {
      uBase: gl.getUniformLocation(this.virtualHandProgram, 'uBase'),
      uOrigSource: gl.getUniformLocation(this.virtualHandProgram, 'uOrigSource'),
      uOverlay: gl.getUniformLocation(this.virtualHandProgram, 'uOverlay'),
      uDisplacedMask: gl.getUniformLocation(this.virtualHandProgram, 'uDisplacedMask'),
      uTexelSize: gl.getUniformLocation(this.virtualHandProgram, 'uTexelSize'),
      uOffsetUv: gl.getUniformLocation(this.virtualHandProgram, 'uOffsetUv'),
      uStyleMode: gl.getUniformLocation(this.virtualHandProgram, 'uStyleMode'),
    };
    this.echoLocs = {
      uCurrent: gl.getUniformLocation(this.echoProgram, 'uCurrent'),
      uPrevEcho: gl.getUniformLocation(this.echoProgram, 'uPrevEcho'),
      uPersistence: gl.getUniformLocation(this.echoProgram, 'uPersistence'),
    };
    this.displayLocs = {
      uSource: gl.getUniformLocation(this.displayProgram, 'uSource'),
      uCanvasAspect: gl.getUniformLocation(this.displayProgram, 'uCanvasAspect'),
      uSourceAspect: gl.getUniformLocation(this.displayProgram, 'uSourceAspect'),
      uZoom: gl.getUniformLocation(this.displayProgram, 'uZoom'),
      uOffset: gl.getUniformLocation(this.displayProgram, 'uOffset'),
      uMirrorH: gl.getUniformLocation(this.displayProgram, 'uMirrorH'),
      uMirrorV: gl.getUniformLocation(this.displayProgram, 'uMirrorV'),
      uRotate180: gl.getUniformLocation(this.displayProgram, 'uRotate180'),
    };

    // Ring buffer state (each slot holds { tex, timestamp, hands })
    this.ringSlots = [];
    this.estimatedFps = 30;
    this.lastRenderTime = 0;

    // Strobe hold FBO + latched hands
    this.holdTarget = null;
    this.holdHands = [];
    this.holdInitialized = false;
    this.lastStrobeLatchTime = 0;

    // Level 3 GPU resources
    this.backgroundTex = null;
    this.hasBackground = false;
    this.prevFrameTarget = null;
    this.prevFrameInitialized = false;
    this.motionTargets = [null, null];
    this.motionReadIndex = 0;
    this.cloakTarget = null;
    this.virtualHandTarget = null;
    this.realHandMaskTex = null;
    this.displacedHandMaskTex = null;
    this.handOverlayTex = null;

    // Echo ping-pong FBOs
    this.echoTargets = [null, null];
    this.echoReadIndex = 0;
    this.echoInitialized = false;

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }

  resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const displayWidth = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const displayHeight = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayWidth || this.canvas.height !== displayHeight) {
      this.canvas.width = displayWidth;
      this.canvas.height = displayHeight;
    }
  }

  resetBuffers(width, height) {
    const gl = this.gl;

    for (const slot of this.ringSlots) {
      gl.deleteTexture(slot.tex);
    }
    this.ringSlots = [];

    deleteTarget(gl, this.holdTarget);
    deleteTarget(gl, this.prevFrameTarget);
    deleteTarget(gl, this.motionTargets[0]);
    deleteTarget(gl, this.motionTargets[1]);
    deleteTarget(gl, this.cloakTarget);
    deleteTarget(gl, this.virtualHandTarget);
    deleteTarget(gl, this.echoTargets[0]);
    deleteTarget(gl, this.echoTargets[1]);

    if (this.backgroundTex) gl.deleteTexture(this.backgroundTex);
    if (this.realHandMaskTex) gl.deleteTexture(this.realHandMaskTex);
    if (this.displacedHandMaskTex) gl.deleteTexture(this.displacedHandMaskTex);
    if (this.handOverlayTex) gl.deleteTexture(this.handOverlayTex);

    this.holdTarget = null;
    this.prevFrameTarget = null;
    this.motionTargets = [null, null];
    this.cloakTarget = null;
    this.virtualHandTarget = null;
    this.echoTargets = [null, null];
    this.backgroundTex = null;
    this.realHandMaskTex = null;
    this.displacedHandMaskTex = null;
    this.handOverlayTex = null;

    this.sourceWidth = width;
    this.sourceHeight = height;
    this.hasBackground = false;
    this.holdInitialized = false;
    this.holdHands = [];
    this.lastStrobeLatchTime = 0;
    this.prevFrameInitialized = false;
    this.motionReadIndex = 0;
    this.echoInitialized = false;
    this.echoReadIndex = 0;

    if (width > 0 && height > 0) {
      this.holdTarget = createFramebufferTarget(gl, width, height);
      this.prevFrameTarget = createFramebufferTarget(gl, width, height);
      this.motionTargets[0] = createFramebufferTarget(gl, width, height);
      this.motionTargets[1] = createFramebufferTarget(gl, width, height);
      this.cloakTarget = createFramebufferTarget(gl, width, height);
      this.virtualHandTarget = createFramebufferTarget(gl, width, height);
      this.echoTargets[0] = createFramebufferTarget(gl, width, height);
      this.echoTargets[1] = createFramebufferTarget(gl, width, height);

      const maskW = Math.max(80, Math.round(width / 4));
      const maskH = Math.max(60, Math.round(height / 4));
      this.backgroundTex = createTexture(gl, width, height);
      this.realHandMaskTex = createTexture(gl, maskW, maskH);
      this.displacedHandMaskTex = createTexture(gl, maskW, maskH);
      this.handOverlayTex = createTexture(gl, width, height);

      // Clear motion targets to black
      for (const target of this.motionTargets) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  /**
   * Capture a reference background frame (e.g. desk + stationary forearm) for Invisibility Cloak
   * and displaced Virtual Hand auto-erase.
   *
   * @param {HTMLVideoElement | HTMLCanvasElement} source
   * @param {number} width
   * @param {number} height
   */
  captureBackground(source, width, height) {
    if (width <= 0 || height <= 0) return false;
    if (width !== this.sourceWidth || height !== this.sourceHeight) {
      this.resetBuffers(width, height);
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.backgroundTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.hasBackground = true;
    return true;
  }

  clearBackground() {
    this.hasBackground = false;
  }

  _uploadCanvasToTexture(canvas, tex) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  _captureFrameToRing(source, now, effectiveDelayMs, detections, effectorType) {
    const gl = this.gl;

    const desiredCapacity =
      effectiveDelayMs <= 0
        ? 1
        : Math.min(
            MAX_RING_SLOTS,
            Math.max(4, Math.ceil(((effectiveDelayMs + 160) / 1000) * Math.max(30, this.estimatedFps)))
          );

    if (desiredCapacity === 1 && this.ringSlots.length > 4) {
      while (this.ringSlots.length > 1) {
        const removed = this.ringSlots.pop();
        gl.deleteTexture(removed.tex);
      }
    }

    let slot;
    if (this.ringSlots.length < desiredCapacity) {
      slot = {
        tex: createTexture(gl, this.sourceWidth, this.sourceHeight),
        timestamp: now,
        detections,
        effectorType,
      };
      this.ringSlots.push(slot);
    } else {
      let oldest = this.ringSlots[0];
      for (let i = 1; i < this.ringSlots.length; i++) {
        if (this.ringSlots[i].timestamp < oldest.timestamp) {
          oldest = this.ringSlots[i];
        }
      }
      slot = oldest;
      slot.timestamp = now;
      slot.detections = detections;
      slot.effectorType = effectorType;
    }

    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  _selectDelayedSlot(now, effectiveDelayMs) {
    if (this.ringSlots.length === 0) return null;
    if (effectiveDelayMs <= 0 || this.ringSlots.length === 1) {
      let newest = this.ringSlots[0];
      for (let i = 1; i < this.ringSlots.length; i++) {
        if (this.ringSlots[i].timestamp > newest.timestamp) {
          newest = this.ringSlots[i];
        }
      }
      return newest;
    }

    const targetTime = now - effectiveDelayMs;
    let best = this.ringSlots[0];
    let bestDiff = Math.abs(best.timestamp - targetTime);

    for (let i = 1; i < this.ringSlots.length; i++) {
      const diff = Math.abs(this.ringSlots[i].timestamp - targetTime);
      if (diff < bestDiff) {
        best = this.ringSlots[i];
        bestDiff = diff;
      }
    }
    return best;
  }

  _copyTextureToFbo(sourceTex, targetFbo) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
    gl.useProgram(this.copyProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(this.copyLocs.uSource, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Execute one full frame of the modular filter pipeline.
   *
   * @param {HTMLVideoElement | HTMLCanvasElement} source
   * @param {number} srcWidth
   * @param {number} srcHeight
   * @param {number} now
   * @param {object} state
   * @param {Array} liveDetections - Hand landmark arrays OR Foot pose objects
   * @param {'hand' | 'foot'} effectorType
   */
  render(source, srcWidth, srcHeight, now, state, liveDetections = [], effectorType = 'hand') {
    if (srcWidth <= 0 || srcHeight <= 0) return;

    this.resizeCanvas();

    if (srcWidth !== this.sourceWidth || srcHeight !== this.sourceHeight) {
      this.resetBuffers(srcWidth, srcHeight);
    }

    const rawDt = this.lastRenderTime > 0 ? now - this.lastRenderTime : 33.33;
    const dt = Math.min(100, Math.max(8, rawDt));
    this.lastRenderTime = now;
    const instFps = 1000 / dt;
    this.estimatedFps = this.estimatedFps * 0.9 + instFps * 0.1;

    const gl = this.gl;
    const texelX = 1.0 / this.sourceWidth;
    const texelY = 1.0 / this.sourceHeight;

    // 1. Capture live frame + detections into dynamic Delay Ring Buffer (1.1)
    const effectiveDelayMs = state.delay.enabled ? state.delay.ms : 0;
    this._captureFrameToRing(source, now, effectiveDelayMs, liveDetections, effectorType);
    const delayedSlot = this._selectDelayedSlot(now, effectiveDelayMs);
    if (!delayedSlot) return;

    let currentTex = delayedSlot.tex;
    let activeDetections =
      delayedSlot.effectorType === effectorType ? delayedSlot.detections || [] : [];

    // 2. Stroboscope / Frame Drop (2.2) — latches frame & detections together
    if (state.strobe.enabled) {
      const intervalMs = 1000 / Math.max(2, Math.min(30, state.strobe.fps));
      if (
        !this.holdInitialized ||
        this.holdEffectorType !== effectorType ||
        now - this.lastStrobeLatchTime >= intervalMs
      ) {
        this._copyTextureToFbo(currentTex, this.holdTarget.fbo);
        this.holdHands = activeDetections;
        this.holdEffectorType = effectorType;
        this.holdInitialized = true;
        this.lastStrobeLatchTime = now;
      }
      currentTex = this.holdTarget.tex;
      activeDetections = this.holdHands;
    } else {
      this.holdInitialized = false;
    }

    const preLevel3Tex = currentTex;

    // 3. Motion energy accumulator for 3.2 "Gomme par mouvement"
    const cloakActive = state.cloak.enabled && this.hasBackground;
    const useMotionMode = state.cloak.motionMode;
    const motionSensitivity = state.cloak.sensitivity / 100;

    if (cloakActive && useMotionMode) {
      if (!this.prevFrameInitialized) {
        this._copyTextureToFbo(currentTex, this.prevFrameTarget.fbo);
        this.prevFrameInitialized = true;
      } else {
        const writeIdx = 1 - this.motionReadIndex;
        const prevMotionTex = this.motionTargets[this.motionReadIndex].tex;
        const destMotionFbo = this.motionTargets[writeIdx].fbo;
        const motionDecay = Math.pow(0.84, dt / 33.333);

        gl.bindFramebuffer(gl.FRAMEBUFFER, destMotionFbo);
        gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
        gl.useProgram(this.motionMaskProgram);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentTex);
        gl.uniform1i(this.motionMaskLocs.uCurrent, 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.prevFrameTarget.tex);
        gl.uniform1i(this.motionMaskLocs.uPrevFrame, 1);

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, prevMotionTex);
        gl.uniform1i(this.motionMaskLocs.uPrevMotion, 2);

        gl.uniform2f(this.motionMaskLocs.uTexelSize, texelX, texelY);
        gl.uniform1f(this.motionMaskLocs.uDecay, motionDecay);
        gl.uniform1f(this.motionMaskLocs.uSensitivity, motionSensitivity);

        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        this.motionReadIndex = writeIdx;
        this._copyTextureToFbo(currentTex, this.prevFrameTarget.fbo);
      }
    } else {
      this.prevFrameInitialized = false;
    }

    // 4. Level 3.2 Invisibility Cloak (+ Auto-Erase under offset Virtual Hand/Foot)
    const handEnabled = state.hand.enabled;
    const hasOffsetEffector = handEnabled && Math.abs(state.hand.offsetCm) > 0.05;
    const autoEraseRealEffector =
      hasOffsetEffector && this.hasBackground && activeDetections.length > 0;
    const needsRealMask = (cloakActive && !useMotionMode) || autoEraseRealEffector;

    if (needsRealMask) {
      const expansion = 0.85 + motionSensitivity * 0.55;
      const maskCanvas = this.handRenderer.renderMask(
        activeDetections,
        this.sourceWidth,
        this.sourceHeight,
        'real',
        0,
        0,
        cloakActive && !useMotionMode ? expansion : 1.05,
        effectorType
      );
      this._uploadCanvasToTexture(maskCanvas, this.realHandMaskTex);
    }

    if (cloakActive || autoEraseRealEffector) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloakTarget.fbo);
      gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
      gl.useProgram(this.cloakProgram);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, currentTex);
      gl.uniform1i(this.cloakLocs.uCurrent, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.backgroundTex);
      gl.uniform1i(this.cloakLocs.uBackground, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.motionTargets[this.motionReadIndex].tex);
      gl.uniform1i(this.cloakLocs.uMotionMask, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.realHandMaskTex);
      gl.uniform1i(this.cloakLocs.uHandMask, 3);

      gl.uniform2f(this.cloakLocs.uTexelSize, texelX, texelY);
      gl.uniform1f(this.cloakLocs.uUseMotionMode, useMotionMode ? 1.0 : 0.0);
      gl.uniform1f(this.cloakLocs.uCloakActive, cloakActive ? 1.0 : 0.0);
      gl.uniform1f(this.cloakLocs.uAutoEraseHand, autoEraseRealEffector ? 1.0 : 0.0);
      gl.uniform1f(this.cloakLocs.uSensitivity, motionSensitivity);

      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      currentTex = this.cloakTarget.tex;
    }

    // 5. Level 3.1 Virtual Effector Overlay (Hand OR Foot: Dark / Cyber / Frosted Blur)
    if (handEnabled && activeDetections.length > 0) {
      const offsetInfo = this.handRenderer.computeOffset(
        activeDetections,
        this.sourceWidth,
        this.sourceHeight,
        state.hand.offsetCm,
        effectorType
      );

      const isBlurStyle = state.hand.style === 'blur';
      if (isBlurStyle) {
        const dispMask = this.handRenderer.renderMask(
          activeDetections,
          this.sourceWidth,
          this.sourceHeight,
          'displaced',
          offsetInfo.offsetPxX,
          offsetInfo.offsetPxY,
          1.05,
          effectorType
        );
        this._uploadCanvasToTexture(dispMask, this.displacedHandMaskTex);
      } else {
        const overlayCanvas = this.handRenderer.renderOverlay(
          activeDetections,
          this.sourceWidth,
          this.sourceHeight,
          state.hand.style,
          offsetInfo.offsetPxX,
          offsetInfo.offsetPxY,
          effectorType
        );
        this._uploadCanvasToTexture(overlayCanvas, this.handOverlayTex);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.virtualHandTarget.fbo);
      gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
      gl.useProgram(this.virtualHandProgram);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, currentTex);
      gl.uniform1i(this.virtualHandLocs.uBase, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, preLevel3Tex);
      gl.uniform1i(this.virtualHandLocs.uOrigSource, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.handOverlayTex);
      gl.uniform1i(this.virtualHandLocs.uOverlay, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.displacedHandMaskTex);
      gl.uniform1i(this.virtualHandLocs.uDisplacedMask, 3);

      gl.uniform2f(this.virtualHandLocs.uTexelSize, texelX, texelY);
      gl.uniform2f(this.virtualHandLocs.uOffsetUv, offsetInfo.offsetUvX, -offsetInfo.offsetUvY);
      gl.uniform1f(this.virtualHandLocs.uStyleMode, isBlurStyle ? 1.0 : 0.0);

      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      currentTex = this.virtualHandTarget.tex;
    }

    // 6. Motion Echo / Ghost Arm/Leg (2.1) — ping-pong FBO persistence
    const echoIntensity = state.echo.enabled ? state.echo.intensity / 100 : 0;
    if (echoIntensity > 0.005) {
      if (!this.echoInitialized) {
        this._copyTextureToFbo(currentTex, this.echoTargets[this.echoReadIndex].fbo);
        this.echoInitialized = true;
      } else {
        const writeIndex = 1 - this.echoReadIndex;
        const prevTex = this.echoTargets[this.echoReadIndex].tex;
        const destFbo = this.echoTargets[writeIndex].fbo;
        const normalizedPersistence = Math.pow(echoIntensity, dt / 33.333);

        gl.bindFramebuffer(gl.FRAMEBUFFER, destFbo);
        gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
        gl.useProgram(this.echoProgram);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentTex);
        gl.uniform1i(this.echoLocs.uCurrent, 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, prevTex);
        gl.uniform1i(this.echoLocs.uPrevEcho, 1);

        gl.uniform1f(this.echoLocs.uPersistence, normalizedPersistence);

        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        this.echoReadIndex = writeIndex;
      }
      currentTex = this.echoTargets[this.echoReadIndex].tex;
    } else {
      this.echoInitialized = false;
    }

    // 7. Final Display Pass — Mirror/Rotate (1.2) + Zoom/Offset (1.3) + Cover Fit
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.displayProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, currentTex);
    gl.uniform1i(this.displayLocs.uSource, 0);

    gl.uniform1f(this.displayLocs.uCanvasAspect, this.canvas.width / this.canvas.height);
    gl.uniform1f(this.displayLocs.uSourceAspect, this.sourceWidth / this.sourceHeight);
    gl.uniform1f(this.displayLocs.uZoom, state.offset.zoom);
    gl.uniform2f(this.displayLocs.uOffset, state.offset.x / 100, state.offset.y / 100);
    gl.uniform1f(this.displayLocs.uMirrorH, state.mirror.horizontal ? 1.0 : 0.0);
    gl.uniform1f(this.displayLocs.uMirrorV, state.mirror.vertical ? 1.0 : 0.0);
    gl.uniform1f(this.displayLocs.uRotate180, state.mirror.rotate180 ? 1.0 : 0.0);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    this.resetBuffers(0, 0);
    const gl = this.gl;
    gl.deleteProgram(this.copyProgram);
    gl.deleteProgram(this.motionMaskProgram);
    gl.deleteProgram(this.cloakProgram);
    gl.deleteProgram(this.virtualHandProgram);
    gl.deleteProgram(this.echoProgram);
    gl.deleteProgram(this.displayProgram);
    gl.deleteVertexArray(this.vao);
  }
}
