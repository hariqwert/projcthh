/**
 * Subway Surfers: Grand Rail World Tour — Authentic 3D Mobile-First Engine
 * Features:
 * - Signature Subway Surfers Curved-World GPU Vertex Shader (horizon droop + sweeping S-turns)
 * - Vibrant daylight/stylized PBR lighting, fluffy sky clouds & crisp shadow grounding
 * - 5 Multi-part Graffiti & Express Trains (Classic Graffiti Metro, Mumbai EMU, Shinkansen Bullet,
 *   Street-Art Freight Boxcar, and Striped Boarding Ramp Car)
 * - 4 Architectural Stations & Scenic Biomes (Mumbai Heritage, Tokyo Shinkansen, Alpine Glacier, Cairo Oasis)
 * - Stylized Chunky Runner Crew + Mustachioed Inspector + Bounding 3D Guard Dog
 * - True 60 FPS mobile pooling, InstancedMesh coins & particles, zero-lag swipe buffer, Web Audio SFX
 */
(function (global) {
  'use strict';

  const THREE = global.THREE;
  if (!THREE) {
    console.error('[SubwayEngine] THREE.js is required before loading subway-engine.js');
    return;
  }

  // =========================================================================
  // 1. CONSTANTS, CURVED-WORLD UNIFORMS, BIOMES & CREW
  // =========================================================================
  const LANE_WIDTH = 3.15;
  const LANES = [-LANE_WIDTH, 0, LANE_WIDTH];
  const GRAVITY = -32;
  const JUMP_VEL = 15.5;
  const SUPER_JUMP_VEL = 20.8;
  const FAST_FALL_VEL = -24;
  const TRAIN_HEIGHT = 3.6;
  const TRAIN_WIDTH = 2.68;
  const SEGMENT_LEN = 34;
  const VISIBLE_SEGMENTS = 7;
  const STATION_INTERVAL = 620;

  // Shared Curved-World Shader Uniforms (Signature Subway Surfers Horizon Bend!)
  const WORLD_CURVE = {
    uCurveX: { value: 0.00055 },
    uCurveY: { value: -0.00135 }
  };

  function applyWorldCurve(mat) {
    if (!mat || mat.userData._curved) return mat;
    mat.userData._curved = true;
    const prevCompile = mat.onBeforeCompile;
    mat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uCurveX = WORLD_CURVE.uCurveX;
      shader.uniforms.uCurveY = WORLD_CURVE.uCurveY;
      shader.vertexShader =
        'uniform float uCurveX;\nuniform float uCurveY;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        vec4 worldPosCurve = modelMatrix * mvPosition;
        float distZ = max(0.0, -worldPosCurve.z - 4.0);
        float d2 = distZ * distZ;
        worldPosCurve.x += d2 * uCurveX;
        worldPosCurve.y += d2 * uCurveY;
        mvPosition = viewMatrix * worldPosCurve;
        gl_Position = projectionMatrix * mvPosition;
        `
      );
    };
    mat.customProgramCacheKey = function () {
      return 'subway_curved_world_v2';
    };
    return mat;
  }

  const BIOMES = [
    {
      id: 'mumbai',
      name: 'Subway Yard · Mumbai',
      stationTitle: 'MUMBAI CENTRAL',
      subtitle: 'EXPRESS YARD · PLATFORMS 1–3',
      skyTop: 0x1e88e5,
      skyMid: 0x56ccf2,
      skyHorizon: 0xfff0c2,
      fogColor: 0xdbeeff,
      fogNear: 64,
      fogFar: 205,
      sunColor: 0xfff5db,
      sunIntensity: 1.55,
      hemiSky: 0xd8f3ff,
      hemiGround: 0x8b6b4a,
      hemiIntensity: 1.05,
      rimColor: 0xfde68a,
      platformColor: 0xd6b98c,
      platformEdge: 0xfacc15,
      canopyColor: 0xc2410c,
      pillarColor: 0xe6ccb2,
      wallColor: 0xb4533c,
      groundColor: 0x6b8e4e,
      accentColor: 0xf59e0b,
      cloudColor: 0xffffff,
      buildingPalette: [0xe8a86b, 0xd87a56, 0xf2c98a, 0x4f86c6, 0x5aa897],
      preferredTrains: ['graffiti', 'mumbai', 'ramp', 'freight']
    },
    {
      id: 'tokyo',
      name: 'Tokyo Shinkansen',
      stationTitle: 'SHINJUKU EXPRESS',
      subtitle: 'SAKURA LINE · TRACK 07',
      skyTop: 0x1e3a8a,
      skyMid: 0x6366f1,
      skyHorizon: 0xfda4af,
      fogColor: 0xd8b4fe,
      fogNear: 60,
      fogFar: 200,
      sunColor: 0xffedd5,
      sunIntensity: 1.45,
      hemiSky: 0xe0e7ff,
      hemiGround: 0x4c1d95,
      hemiIntensity: 0.98,
      rimColor: 0x38bdf8,
      platformColor: 0x64748b,
      platformEdge: 0xfacc15,
      canopyColor: 0x1e293b,
      pillarColor: 0xe2e8f0,
      wallColor: 0x475569,
      groundColor: 0x3f4c6b,
      accentColor: 0x38bdf8,
      cloudColor: 0xffe4e6,
      buildingPalette: [0x334155, 0x3b4d6b, 0x475569, 0x5b4b8a, 0x2c4a6e],
      preferredTrains: ['shinkansen', 'graffiti', 'vande', 'ramp']
    },
    {
      id: 'alpine',
      name: 'Alpine Glacier',
      stationTitle: 'ZERMATT SUMMIT',
      subtitle: 'GLACIER EXPRESS · SNOW LINE',
      skyTop: 0x0284c7,
      skyMid: 0x38bdf8,
      skyHorizon: 0xe0f2fe,
      fogColor: 0xdcf0ff,
      fogNear: 66,
      fogFar: 210,
      sunColor: 0xffffff,
      sunIntensity: 1.5,
      hemiSky: 0xe0f2fe,
      hemiGround: 0x94a3b8,
      hemiIntensity: 1.08,
      rimColor: 0x7dd3fc,
      platformColor: 0xcbd5e1,
      platformEdge: 0xf97316,
      canopyColor: 0x9a3412,
      pillarColor: 0x78350f,
      wallColor: 0x94a3b8,
      groundColor: 0xe8f1f8,
      accentColor: 0x0ea5e9,
      cloudColor: 0xffffff,
      buildingPalette: [0xa16207, 0x92400e, 0x64748b, 0xb45309, 0x475569],
      preferredTrains: ['vande', 'shinkansen', 'ramp', 'graffiti']
    },
    {
      id: 'cairo',
      name: 'Cairo Oasis',
      stationTitle: 'GIZA OASIS DEPOT',
      subtitle: 'GOLDEN DUNES · DESERT RAIL',
      skyTop: 0x0369a1,
      skyMid: 0x38bdf8,
      skyHorizon: 0xfde68a,
      fogColor: 0xf5d491,
      fogNear: 62,
      fogFar: 205,
      sunColor: 0xfff1c1,
      sunIntensity: 1.6,
      hemiSky: 0xfef3c7,
      hemiGround: 0xa16207,
      hemiIntensity: 1.0,
      rimColor: 0xfbbf24,
      platformColor: 0xe2c391,
      platformEdge: 0x0d9488,
      canopyColor: 0xb45309,
      pillarColor: 0xf3dec0,
      wallColor: 0xc99c67,
      groundColor: 0xd9a75c,
      accentColor: 0x14b8a6,
      cloudColor: 0xfffbeb,
      buildingPalette: [0xe6c89c, 0xd4a373, 0xc99c67, 0xbc8a5f, 0xe9d8a6],
      preferredTrains: ['freight', 'graffiti', 'ramp', 'mumbai']
    }
  ];

  const RUNNERS = [
    {
      id: 'jake',
      name: 'Jake',
      role: 'Classic Street Surfer',
      perk: '+15% Magnet Time',
      jacket: 0x2563eb,
      hood: 0xf8fafc,
      pants: 0x1d4ed8,
      shoes: 0xef4444,
      cap: 0xef4444,
      board: 0xfacc15,
      skin: 0xf5c7a3,
      hair: 0xd97706,
      magnetBonus: 1.15,
      scoreBonus: 1.0,
      jumpBonus: 1.0
    },
    {
      id: 'aarav',
      name: 'Aarav',
      role: 'Mumbai Track Sprinter',
      perk: '+10% Score Boost',
      jacket: 0xf97316,
      hood: 0x0f172a,
      pants: 0x1e3a8a,
      shoes: 0xfacc15,
      cap: 0x0ea5e9,
      board: 0xf97316,
      skin: 0xd49b6a,
      hair: 0x1e293b,
      magnetBonus: 1.0,
      scoreBonus: 1.1,
      jumpBonus: 1.0
    },
    {
      id: 'tricky',
      name: 'Tricky',
      role: 'Beanie Parkour Pro',
      perk: '+7% Jump Height',
      jacket: 0xf8fafc,
      hood: 0xec4899,
      pants: 0x0284c7,
      shoes: 0xf43f5e,
      cap: 0xef4444,
      board: 0xec4899,
      skin: 0xf7ceb0,
      hair: 0xfacc15,
      magnetBonus: 1.0,
      scoreBonus: 1.0,
      jumpBonus: 1.07
    },
    {
      id: 'fresh',
      name: 'Fresh',
      role: 'Boombox Hover Ace',
      perk: 'Starts with +2 Boards',
      jacket: 0x10b981,
      hood: 0xfacc15,
      pants: 0x334155,
      shoes: 0x22c55e,
      cap: 0x1e293b,
      board: 0x06b6d4,
      skin: 0x8d5524,
      hair: 0x111827,
      magnetBonus: 1.0,
      scoreBonus: 1.05,
      jumpBonus: 1.0,
      extraBoards: 2
    }
  ];

  // =========================================================================
  // 2. COLOR SPACE HELPER & WEB AUDIO SYNTHESIZER
  // =========================================================================
  function markSRGB(tex) {
    if (!tex) return tex;
    if ('colorSpace' in tex && THREE.SRGBColorSpace) {
      tex.colorSpace = THREE.SRGBColorSpace;
    } else if ('encoding' in tex && THREE.sRGBEncoding) {
      tex.encoding = THREE.sRGBEncoding;
    }
    return tex;
  }

  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.coinStreak = 0;
      this.lastCoinTime = 0;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return;
      }
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
      } catch (_) {}
    }

    setMuted(m) {
      this.muted = !!m;
    }

    playTone(freq, endFreq, duration, type, volume, delay) {
      if (this.muted || !this.ctx) return;
      try {
        const now = this.ctx.currentTime + (delay || 0);
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(freq, now);
        if (endFreq && endFreq !== freq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(volume || 0.12, now + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.02);
      } catch (_) {}
    }

    whistle() {
      // Classic Inspector police whistle chirp on run start!
      this.playTone(2350, 2750, 0.14, 'sine', 0.09, 0);
      this.playTone(2700, 2300, 0.12, 'sine', 0.08, 0.12);
      this.playTone(2450, 2850, 0.18, 'sine', 0.09, 0.24);
    }

    coin() {
      const now = performance.now();
      if (now - this.lastCoinTime < 440) {
        this.coinStreak = Math.min(14, this.coinStreak + 1);
      } else {
        this.coinStreak = 0;
      }
      this.lastCoinTime = now;
      const base = 784 * Math.pow(1.045, this.coinStreak);
      // Cheerful sparkling retro coin arpeggio
      this.playTone(base, base * 1.35, 0.085, 'triangle', 0.14, 0);
      this.playTone(base * 1.5, base * 1.55, 0.075, 'sine', 0.09, 0.025);
      this.playTone(base * 2.0, base * 2.02, 0.065, 'sine', 0.06, 0.05);
    }

    swipe() {
      // Crisp swoosh on lane change
      this.playTone(340, 680, 0.07, 'sine', 0.08, 0);
      this.playTone(680, 240, 0.05, 'triangle', 0.05, 0.03);
    }

    jump(superJump) {
      // Juicy cartoon boing jump sound with upward frequency glide
      this.playTone(superJump ? 260 : 220, superJump ? 840 : 580, superJump ? 0.22 : 0.16, 'triangle', 0.15, 0);
      this.playTone(superJump ? 520 : 440, superJump ? 1100 : 880, superJump ? 0.18 : 0.12, 'sine', 0.08, 0.02);
    }

    roll() {
      // Smooth slide whoosh
      this.playTone(380, 140, 0.11, 'sawtooth', 0.07, 0);
      this.playTone(260, 95, 0.09, 'sine', 0.06, 0.02);
    }

    powerup() {
      // Triumphant 4-note victory flourish
      this.playTone(523.25, 523.25, 0.09, 'triangle', 0.13, 0);
      this.playTone(659.25, 659.25, 0.09, 'triangle', 0.13, 0.06);
      this.playTone(783.99, 783.99, 0.10, 'triangle', 0.13, 0.12);
      this.playTone(1046.50, 1174.66, 0.24, 'sine', 0.15, 0.18);
    }

    hoverboard() {
      // Sci-fi hoverboard ignition pulse
      this.playTone(220, 720, 0.16, 'sawtooth', 0.10, 0);
      this.playTone(620, 1080, 0.22, 'sine', 0.11, 0.04);
      this.playTone(1080, 440, 0.15, 'triangle', 0.07, 0.12);
    }

    shieldBreak() {
      this.playTone(560, 110, 0.26, 'sawtooth', 0.16, 0);
      this.playTone(320, 80, 0.3, 'square', 0.11, 0.04);
    }

    stumble() {
      this.playTone(220, 95, 0.16, 'square', 0.12, 0);
    }

    crash() {
      // Low arcade explosion sound
      this.playTone(180, 40, 0.38, 'sawtooth', 0.18, 0);
      this.playTone(120, 30, 0.44, 'square', 0.14, 0.04);
      this.playTone(65, 25, 0.5, 'sine', 0.16, 0.08);
    }

    stationChime() {
      this.playTone(523.25, 523.25, 0.14, 'sine', 0.085, 0);
      this.playTone(659.25, 659.25, 0.14, 'sine', 0.085, 0.11);
      this.playTone(783.99, 783.99, 0.25, 'sine', 0.095, 0.22);
    }

    trainHorn() {
      this.playTone(246, 224, 0.32, 'sawtooth', 0.045, 0);
      this.playTone(311, 286, 0.32, 'sawtooth', 0.035, 0);
    }
  }

  // =========================================================================
  // 3. VIBRANT SUBWAY SURFERS PROCEDURAL CANVAS TEXTURE FORGE
  // =========================================================================
  function createTextureLibrary(maxAniso) {
    const cache = {};
    const aniso = Math.min(maxAniso || 4, 8);

    function makeCanvasTex(w, h, drawFn, repeatX, repeatY) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      drawFn(ctx, w, h);
      const tex = new THREE.CanvasTexture(c);
      markSRGB(tex);
      tex.anisotropy = aniso;
      if (repeatX || repeatY) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeatX || 1, repeatY || 1);
      }
      tex.needsUpdate = true;
      return tex;
    }

    // Bright Stylized Subway Surfers Gravel Ballast & Warm Wooden Sleepers
    cache.trackBed = makeCanvasTex(512, 512, (ctx, w, h) => {
      // Warm sunlit sand-gravel base (bright like Subway Surfers, never muddy black!)
      ctx.fillStyle = '#9e8f7b';
      ctx.fillRect(0, 0, w, h);

      // Stylized gravel texture dots
      for (let i = 0; i < 4200; i++) {
        const x = (i * 79) % w;
        const y = (i * 131) % h;
        const v = 118 + ((i * 37) % 62);
        ctx.fillStyle = `rgb(${v + 12},${v + 2},${v - 14})`;
        ctx.fillRect(x, y, 3, 3);
      }

      // 3 raised ballast corridors + crisp wooden railway ties
      const laneCenters = [w * 0.2, w * 0.5, w * 0.8];
      laneCenters.forEach((cx) => {
        const grad = ctx.createLinearGradient(cx - 66, 0, cx + 66, 0);
        grad.addColorStop(0, 'rgba(62,50,38,0.45)');
        grad.addColorStop(0.2, 'rgba(138,125,110,0.65)');
        grad.addColorStop(0.5, 'rgba(164,152,138,0.75)');
        grad.addColorStop(0.8, 'rgba(138,125,110,0.65)');
        grad.addColorStop(1, 'rgba(62,50,38,0.45)');
        ctx.fillStyle = grad;
        ctx.fillRect(cx - 66, 0, 132, h);

        for (let y = 0; y < h; y += 32) {
          // Drop shadow under wooden tie
          ctx.fillStyle = 'rgba(30,22,16,0.55)';
          ctx.fillRect(cx - 48, y + 14, 96, 5);
          // Warm timber tie
          ctx.fillStyle = '#6f4e37';
          ctx.fillRect(cx - 48, y + 4, 96, 12);
          ctx.fillStyle = '#8b6346';
          ctx.fillRect(cx - 46, y + 5, 92, 6);
          // Iron rail bolts
          ctx.fillStyle = '#334155';
          ctx.fillRect(cx - 34, y + 7, 7, 6);
          ctx.fillRect(cx + 27, y + 7, 7, 6);
        }
      });
    }, 1, 6);

    // Classic Subway Surfers Red & White Diagonal Barrier Stripes
    cache.barrierRedWhite = makeCanvasTex(256, 128, (ctx, w, h) => {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#ef4444';
      for (let x = -h; x < w + h; x += 52) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 26, 0);
        ctx.lineTo(x + 26 - h * 0.55, h);
        ctx.lineTo(x - h * 0.55, h);
        ctx.closePath();
        ctx.fill();
      }
      // Subtle top/bottom black trim
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, w, 8);
      ctx.fillRect(0, h - 8, w, 8);
    }, 2, 1);

    // Yellow & Black Hazard Ramp Chevrons
    cache.hazard = makeCanvasTex(256, 128, (ctx, w, h) => {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#111827';
      for (let x = -h; x < w + h; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 22, 0);
        ctx.lineTo(x + 22 - h * 0.5, h);
        ctx.lineTo(x - h * 0.5, h);
        ctx.closePath();
        ctx.fill();
      }
    }, 2, 1);

    // Graffiti Brick Wall Texture (Iconic Subway Surfers trackside walls!)
    cache.graffitiWall = makeCanvasTex(512, 256, (ctx, w, h) => {
      // Warm terracotta brick base
      ctx.fillStyle = '#a84a36';
      ctx.fillRect(0, 0, w, h);
      // Mortar brick grid
      ctx.fillStyle = 'rgba(245,230,210,0.22)';
      for (let y = 0; y < h; y += 22) {
        ctx.fillRect(0, y, w, 2);
        const off = (Math.floor(y / 22) % 2) * 24;
        for (let x = off; x < w; x += 48) {
          ctx.fillRect(x, y, 2, 22);
        }
      }
      // Vibrant Wildstyle Spray-Paint Mural
      const colors = ['#22d3ee', '#facc15', '#fb7185', '#4ade80', '#f97316'];
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = colors[i % colors.length];
        ctx.beginPath();
        ctx.arc(65 + i * 76, 125 + (i % 2) * 20 - 10, 38, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#0f172a';
      ctx.font = '900 72px sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeText('SURF!', w * 0.5, 165);
      const grad = ctx.createLinearGradient(0, 80, 0, 175);
      grad.addColorStop(0, '#fef08a');
      grad.addColorStop(0.5, '#f97316');
      grad.addColorStop(1, '#ec4899');
      ctx.fillStyle = grad;
      ctx.fillText('SURF!', w * 0.5, 165);
      // Paint drips
      ctx.fillStyle = '#22d3ee';
      for (let d = 0; d < 7; d++) {
        ctx.fillRect(110 + d * 46, 165, 6, 18 + (d * 13) % 32);
      }
    }, 2, 1);

    // Helper: Paint authentic Subway Surfers Train Side Livery + Wildstyle Graffiti
    function makeTrainSideTex(opts) {
      return makeCanvasTex(512, 256, (ctx, w, h) => {
        // Upper & lower metallic body
        ctx.fillStyle = opts.topColor;
        ctx.fillRect(0, 0, w, h * 0.56);
        ctx.fillStyle = opts.bottomColor;
        ctx.fillRect(0, h * 0.56, w, h * 0.44);

        // Bold Subway Surfers racing stripe
        ctx.fillStyle = opts.stripeColor;
        ctx.fillRect(0, h * 0.50, w, h * 0.11);
        if (opts.stripe2) {
          ctx.fillStyle = opts.stripe2;
          ctx.fillRect(0, h * 0.62, w, h * 0.045);
        }

        // Riveted corrugated metallic panels
        for (let x = 0; x < w; x += 64) {
          ctx.fillStyle = 'rgba(0,0,0,0.14)';
          ctx.fillRect(x, 0, 3, h);
        }

        if (opts.corrugated) {
          for (let x = 8; x < w; x += 14) {
            ctx.fillStyle = 'rgba(0,0,0,0.16)';
            ctx.fillRect(x, 16, 4, h - 32);
            ctx.fillStyle = 'rgba(255,255,255,0.1)';
            ctx.fillRect(x + 4, 16, 3, h - 32);
          }
        } else {
          // Rounded-corner bright subway windows & silver sliding doors
          for (let i = 0; i < 6; i++) {
            const x = 16 + i * 82;
            const isDoor = i === 1 || i === 4;
            if (isDoor) {
              ctx.fillStyle = opts.doorColor || '#e2e8f0';
              ctx.fillRect(x - 4, 28, 62, h - 40);
              ctx.strokeStyle = 'rgba(15,23,42,0.45)';
              ctx.lineWidth = 3;
              ctx.strokeRect(x - 4, 28, 62, h - 40);
            }
            const wg = ctx.createLinearGradient(0, 40, 0, 125);
            wg.addColorStop(0, '#0f172a');
            wg.addColorStop(0.5, opts.windowTint || '#1e40af');
            wg.addColorStop(1, '#38bdf8');
            ctx.fillStyle = wg;
            ctx.fillRect(x + 4, 42, 46, isDoor ? 72 : 66);
            // Glossy cartoon specular slash across window
            ctx.fillStyle = 'rgba(255,255,255,0.34)';
            ctx.beginPath();
            ctx.moveTo(x + 9, 44);
            ctx.lineTo(x + 25, 44);
            ctx.lineTo(x + 12, 104);
            ctx.lineTo(x + 6, 104);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 4;
            ctx.strokeRect(x + 4, 42, 46, isDoor ? 72 : 66);
          }
        }

        // Optional Vibrant Wildstyle Spray-Paint Graffiti Tag on Lower Side!
        if (opts.graffitiWord) {
          ctx.save();
          ctx.translate(w * 0.5, h * 0.78);
          ctx.rotate(-0.04);
          ctx.font = '900 58px sans-serif';
          ctx.textAlign = 'center';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 12;
          ctx.strokeStyle = '#0f172a';
          ctx.strokeText(opts.graffitiWord, 0, 16);
          const gg = ctx.createLinearGradient(0, -34, 0, 22);
          gg.addColorStop(0, opts.graffitiTop || '#fde047');
          gg.addColorStop(0.5, opts.graffitiMid || '#f97316');
          gg.addColorStop(1, opts.graffitiBot || '#ec4899');
          ctx.fillStyle = gg;
          ctx.fillText(opts.graffitiWord, 0, 16);
          // Crisp white cartoon highlight dots
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(-110, -18, 12, 5);
          ctx.fillRect(80, -20, 14, 5);
          ctx.restore();
        } else if (opts.label) {
          ctx.fillStyle = opts.labelColor || '#ffffff';
          ctx.font = '900 22px sans-serif';
          ctx.fillText(opts.label, 22, h * 0.85);
        }

        // Bottom bumper shadow strip
        ctx.fillStyle = 'rgba(15,23,42,0.38)';
        ctx.fillRect(0, h - 14, w, 14);
      });
    }

    // 1. Iconic Subway Surfers Blue/Yellow Wildstyle Graffiti Car
    cache.trainGraffiti = makeTrainSideTex({
      topColor: '#2563eb',
      bottomColor: '#1d4ed8',
      stripeColor: '#facc15',
      stripe2: '#ffffff',
      doorColor: '#93c5fd',
      windowTint: '#0f172a',
      graffitiWord: 'SUBWAY!',
      graffitiTop: '#4ade80',
      graffitiMid: '#facc15',
      graffitiBot: '#f97316'
    });

    // 2. Mumbai Express Cream & Crimson Local EMU
    cache.trainMumbai = makeTrainSideTex({
      topColor: '#fef3c7',
      bottomColor: '#9f1239',
      stripeColor: '#f59e0b',
      stripe2: '#fde047',
      doorColor: '#cbd5e1',
      windowTint: '#1e293b',
      graffitiWord: 'MUMBAI',
      graffitiTop: '#fef08a',
      graffitiMid: '#fb923c',
      graffitiBot: '#f43f5e'
    });

    // 3. Tokyo Shinkansen Bullet Aeroliner
    cache.trainShinkansen = makeTrainSideTex({
      topColor: '#ffffff',
      bottomColor: '#e2e8f0',
      stripeColor: '#0284c7',
      stripe2: '#38bdf8',
      doorColor: '#cbd5e1',
      windowTint: '#0c4a6e',
      label: 'SHINKANSEN · N700S',
      labelColor: '#0369a1'
    });

    // 4. Vande Neo-Rapid Commuter
    cache.trainVande = makeTrainSideTex({
      topColor: '#f1f5f9',
      bottomColor: '#0f172a',
      stripeColor: '#06b6d4',
      stripe2: '#f97316',
      doorColor: '#cbd5e1',
      windowTint: '#082f49',
      label: 'RAPID EXPRESS · 160',
      labelColor: '#38bdf8'
    });

    // 5. Classic Green/Orange Graffiti Freight Boxcar
    cache.trainFreight = makeTrainSideTex({
      topColor: '#15803d',
      bottomColor: '#166534',
      stripeColor: '#facc15',
      corrugated: true,
      graffitiWord: 'FRESH!',
      graffitiTop: '#38bdf8',
      graffitiMid: '#facc15',
      graffitiBot: '#fb7185'
    });

    // Vibrant Cartoon-Realistic City Facade
    cache.facade = makeCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 34) {
        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.fillRect(0, y, w, 4);
      }
      for (let row = 0; row < 14; row++) {
        for (let col = 0; col < 5; col++) {
          const lit = ((row * 7 + col * 11) % 4) === 0;
          ctx.fillStyle = lit ? '#fef08a' : '#2563eb';
          ctx.fillRect(16 + col * 46, 12 + row * 34, 28, 20);
          ctx.fillStyle = 'rgba(255,255,255,0.3)';
          ctx.fillRect(18 + col * 46, 14 + row * 34, 10, 16);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.strokeRect(16 + col * 46, 12 + row * 34, 28, 20);
        }
      }
    }, 1, 2);

    // Embossed Star Coin Texture
    cache.coinFace = makeCanvasTex(128, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w * 0.4, h * 0.35, 6, w * 0.5, h * 0.5, w * 0.5);
      g.addColorStop(0, '#fff7cc');
      g.addColorStop(0.45, '#facc15');
      g.addColorStop(1, '#d97706');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, w * 0.42, 0, Math.PI * 2);
      ctx.stroke();
      // Central 5-point star stamp
      ctx.fillStyle = '#fffbeb';
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 28 : 13;
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const px = w / 2 + Math.cos(a) * r;
        const py = h / 2 + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    });

    // Ground Contact Shadow Blob
    cache.shadow = makeCanvasTex(128, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h / 2, 6, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(15,23,42,0.56)');
      g.addColorStop(0.65, 'rgba(15,23,42,0.24)');
      g.addColorStop(1, 'rgba(15,23,42,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });

    // Vibrant Arcade Station Overhead Board
    cache.makeSign = function (title, subtitle, bgHex, accentHex) {
      return makeCanvasTex(512, 128, (ctx, w, h) => {
        ctx.fillStyle = bgHex || '#0f172a';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = accentHex || '#facc15';
        ctx.lineWidth = 10;
        ctx.strokeRect(6, 6, w - 12, h - 12);
        ctx.fillStyle = accentHex || '#facc15';
        ctx.fillRect(16, 16, 16, h - 32);
        ctx.fillRect(w - 32, 16, 16, h - 32);
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 36px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(title, w / 2, 64);
        ctx.fillStyle = accentHex || '#fde047';
        ctx.font = '800 18px sans-serif';
        ctx.fillText(subtitle, w / 2, 98);
      });
    };

    return cache;
  }

  // =========================================================================
  // 4. PROCEDURAL STUDIO ENVIRONMENT MAP
  // =========================================================================
  function buildStudioEnvironment(renderer) {
    if (!THREE.PMREMGenerator) return null;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envScene = new THREE.Scene();
      envScene.background = new THREE.Color(0x60a5fa);

      const roomGeo = new THREE.BoxGeometry(20, 12, 20);
      const roomMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(roomGeo, roomMat));

      const panel1 = new THREE.Mesh(
        new THREE.PlaneGeometry(14, 8),
        new THREE.MeshBasicMaterial({ color: 0xfffbeb, side: THREE.DoubleSide })
      );
      panel1.position.set(0, 5.8, 0);
      panel1.rotation.x = Math.PI / 2;
      envScene.add(panel1);

      const panel2 = new THREE.Mesh(
        new THREE.PlaneGeometry(10, 6),
        new THREE.MeshBasicMaterial({ color: 0xbae6fd, side: THREE.DoubleSide })
      );
      panel2.position.set(-9.5, 2, 0);
      panel2.rotation.y = Math.PI / 2;
      envScene.add(panel2);

      const panel3 = new THREE.Mesh(
        new THREE.PlaneGeometry(10, 6),
        new THREE.MeshBasicMaterial({ color: 0xfde68a, side: THREE.DoubleSide })
      );
      panel3.position.set(9.5, 2, 0);
      panel3.rotation.y = -Math.PI / 2;
      envScene.add(panel3);

      const rt = pmrem.fromScene(envScene, 0.04);
      pmrem.dispose();
      roomGeo.dispose();
      roomMat.dispose();
      return rt.texture;
    } catch (_) {
      return null;
    }
  }

  // =========================================================================
  // 5. COMPOSITE 3D SUBWAY SURFERS TRAINS (5 MULTI-PART MODELS, CURVED WORLD)
  // =========================================================================
  function buildTrainModel(type, textures, sharedMats) {
    const group = new THREE.Group();
    const isRamp = type === 'ramp';
    const bodyLen = isRamp ? 13.0 : 15.6;
    const bodyH = 2.98;
    const wheelY = 0.44;
    const baseY = 0.6;

    let sideTex = textures.trainGraffiti;
    let noseColor = 0x1d4ed8;
    let roofColor = 0xcbd5e1;
    let accentColor = 0xfacc15;
    let isBullet = false;
    let isFreight = false;

    if (type === 'mumbai') {
      sideTex = textures.trainMumbai;
      noseColor = 0x9f1239;
      roofColor = 0xe2e8f0;
      accentColor = 0xf59e0b;
    } else if (type === 'shinkansen') {
      sideTex = textures.trainShinkansen;
      noseColor = 0xffffff;
      roofColor = 0xf1f5f9;
      accentColor = 0x0284c7;
      isBullet = true;
    } else if (type === 'vande') {
      sideTex = textures.trainVande;
      noseColor = 0x0f172a;
      roofColor = 0xe2e8f0;
      accentColor = 0x06b6d4;
    } else if (type === 'freight') {
      sideTex = textures.trainFreight;
      noseColor = 0x15803d;
      roofColor = 0x166534;
      accentColor = 0xfacc15;
      isFreight = true;
    }

    const sideMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      map: sideTex,
      roughness: isFreight ? 0.62 : 0.3,
      metalness: isFreight ? 0.2 : 0.35
    }));
    const noseMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      color: noseColor,
      roughness: 0.28,
      metalness: 0.42
    }));
    const roofMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      color: roofColor,
      roughness: 0.4,
      metalness: 0.48
    }));
    const accentMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      color: accentColor,
      roughness: 0.3,
      metalness: 0.35
    }));

    // 1. Heavy steel chassis underframe
    const chassis = new THREE.Mesh(
      new THREE.BoxGeometry(TRAIN_WIDTH - 0.14, 0.48, bodyLen - 0.3),
      sharedMats.darkSteel
    );
    chassis.position.set(0, baseY - 0.12, 0);
    group.add(chassis);

    // 2. Main passenger/cargo car hull (subdivided along Z so it bends smoothly on the curved horizon!)
    const bodyMats = [sideMat, sideMat, roofMat, sharedMats.darkSteel, noseMat, noseMat];
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(TRAIN_WIDTH, bodyH, bodyLen, 1, 1, 6),
      bodyMats
    );
    body.position.set(0, baseY + bodyH * 0.5, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // 3. Rounded Subway Surfers roof crown + twin rooftop AC pods
    const roofCrown = new THREE.Mesh(
      new THREE.BoxGeometry(TRAIN_WIDTH - 0.32, 0.26, bodyLen - 0.6, 1, 1, 5),
      roofMat
    );
    roofCrown.position.set(0, baseY + bodyH + 0.09, 0);
    group.add(roofCrown);

    if (!isFreight) {
      for (const zOff of [-3.6, 3.6]) {
        const hvac = new THREE.Mesh(
          new THREE.BoxGeometry(1.62, 0.24, 2.3),
          sharedMats.silverMetal
        );
        hvac.position.set(0, baseY + bodyH + 0.24, zOff);
        group.add(hvac);
      }
    }

    // 4. Front cab face (+Z faces the player!)
    const frontZ = bodyLen * 0.5;
    if (isBullet) {
      const noseGeo = new THREE.CylinderGeometry(0.54, TRAIN_WIDTH * 0.49, 2.6, 10);
      noseGeo.rotateX(Math.PI / 2);
      const noseCone = new THREE.Mesh(noseGeo, noseMat);
      noseCone.scale.set(1.0, 0.78, 1.0);
      noseCone.position.set(0, baseY + 1.15, frontZ + 1.2);
      group.add(noseCone);

      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(TRAIN_WIDTH * 0.74, 0.66, 1.4),
        sharedMats.tintedGlass
      );
      visor.position.set(0, baseY + 2.08, frontZ + 0.38);
      visor.rotation.x = 0.42;
      group.add(visor);
    } else if (!isFreight) {
      // Classic Subway Surfers 2-pane cab windshield + glowing yellow route LED sign!
      for (const wx of [-0.6, 0.6]) {
        const pane = new THREE.Mesh(
          new THREE.BoxGeometry(1.02, 1.05, 0.14),
          sharedMats.tintedGlass
        );
        pane.position.set(wx, baseY + 1.92, frontZ + 0.05);
        group.add(pane);
      }
      const destStrip = new THREE.Mesh(
        new THREE.BoxGeometry(1.65, 0.28, 0.14),
        sharedMats.ledAmber
      );
      destStrip.position.set(0, baseY + 2.68, frontZ + 0.06);
      group.add(destStrip);

      // Bold accent cab stripe across nose
      const noseBand = new THREE.Mesh(
        new THREE.BoxGeometry(TRAIN_WIDTH + 0.04, 0.34, 0.16),
        accentMat
      );
      noseBand.position.set(0, baseY + 1.12, frontZ + 0.04);
      group.add(noseBand);
    }

    // 5. Heavy bumper, coupler & dual bright headlights
    const bumper = new THREE.Mesh(
      new THREE.BoxGeometry(TRAIN_WIDTH + 0.1, 0.36, 0.38),
      sharedMats.darkSteel
    );
    bumper.position.set(0, baseY + 0.24, frontZ + (isBullet ? 2.2 : 0.14));
    group.add(bumper);

    for (const xOff of [-0.82, 0.82]) {
      const lampRing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.24, 0.14, 12),
        sharedMats.silverMetal
      );
      lampRing.rotation.x = Math.PI / 2;
      lampRing.position.set(xOff, baseY + 0.78, frontZ + (isBullet ? 1.82 : 0.06));
      group.add(lampRing);

      const lamp = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 0.18, 10),
        sharedMats.headlight
      );
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(xOff, baseY + 0.78, frontZ + (isBullet ? 1.85 : 0.09));
      group.add(lamp);
    }

    // 6. Bogie wheelsets
    for (const zOff of [-bodyLen * 0.36, -bodyLen * 0.22, bodyLen * 0.22, bodyLen * 0.36]) {
      const axle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.41, 0.41, TRAIN_WIDTH + 0.08, 10),
        sharedMats.darkSteel
      );
      axle.rotation.z = Math.PI / 2;
      axle.position.set(0, wheelY, zOff);
      group.add(axle);
    }

    // 7. Climbable Striped Boarding Ramp (Subway Surfers iconic ramp car!)
    let totalFrontExt = frontZ + (isBullet ? 2.25 : 0.22);
    if (isRamp) {
      const rampLen = 7.6;
      const rampMat = applyWorldCurve(new THREE.MeshStandardMaterial({
        map: textures.hazard,
        roughness: 0.48,
        metalness: 0.22
      }));
      const rampSlope = new THREE.Mesh(
        new THREE.BoxGeometry(TRAIN_WIDTH - 0.14, 0.26, rampLen, 1, 1, 4),
        rampMat
      );
      const angle = Math.atan2(TRAIN_HEIGHT - 0.14, rampLen - 0.35);
      rampSlope.rotation.x = angle;
      rampSlope.position.set(0, TRAIN_HEIGHT * 0.5, frontZ + rampLen * 0.46);
      rampSlope.receiveShadow = true;
      group.add(rampSlope);

      for (const sx of [-1.22, 1.22]) {
        const rail = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.4, rampLen, 1, 1, 4),
          accentMat
        );
        rail.rotation.x = angle;
        rail.position.set(sx, TRAIN_HEIGHT * 0.5 + 0.18, frontZ + rampLen * 0.46);
        group.add(rail);
      }
      totalFrontExt = frontZ + rampLen * 0.92;
    }

    // 8. Grounded contact shadow beneath train
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(TRAIN_WIDTH + 1.15, bodyLen + 3.2, 1, 4),
      sharedMats.contactShadow
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.03, 0);
    group.add(shadowPlane);

    group.userData = {
      type,
      isRamp,
      halfLenBack: bodyLen * 0.5,
      halfLenFront: totalFrontExt,
      rampStartZ: frontZ,
      rampEndZ: totalFrontExt
    };

    return group;
  }

  // =========================================================================
  // 6. STYLIZED SUBWAY SURFERS RUNNER, INSPECTOR & GUARD DOG
  // =========================================================================
  function buildStylizedCharacter(def, sharedMats, isInspector) {
    const root = new THREE.Group();
    const rig = new THREE.Group();
    root.add(rig);

    const jacketMat = new THREE.MeshStandardMaterial({ color: def.jacket, roughness: 0.45, metalness: 0.06 });
    const hoodMat = new THREE.MeshStandardMaterial({ color: def.hood, roughness: 0.52, metalness: 0.05 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: def.pants, roughness: 0.65, metalness: 0.04 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: def.shoes, roughness: 0.32, metalness: 0.18 });
    const soleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.05 });
    const capMat = new THREE.MeshStandardMaterial({ color: def.cap, roughness: 0.4, metalness: 0.12 });
    const skinMat = new THREE.MeshStandardMaterial({ color: def.skin, roughness: 0.58, metalness: 0.02 });
    const hairMat = new THREE.MeshStandardMaterial({ color: def.hair || 0x451a03, roughness: 0.7 });
    const boardMat = new THREE.MeshStandardMaterial({
      color: def.board || 0xfacc15,
      emissive: def.board || 0xfacc15,
      emissiveIntensity: 0.35,
      roughness: 0.22,
      metalness: 0.6
    });

    const hips = new THREE.Group();
    hips.position.y = 0.94;
    rig.add(hips);

    // Stylized Torso (chunkier belly for Inspector, athletic street hoodie for Runner!)
    const torsoW = isInspector ? 0.68 : 0.54;
    const torsoD = isInspector ? 0.46 : 0.34;
    const torso = new THREE.Mesh(new THREE.BoxGeometry(torsoW, 0.62, torsoD), jacketMat);
    torso.position.y = 0.33;
    torso.castShadow = true;
    hips.add(torso);

    // Belt / Hoodie Hem Accent
    const hem = new THREE.Mesh(new THREE.BoxGeometry(torsoW + 0.04, 0.12, torsoD + 0.04), hoodMat);
    hem.position.y = 0.06;
    hips.add(hem);

    if (!isInspector) {
      // Hoodie collar + iconic Subway Surfers backpack + spray can!
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.15, 10), hoodMat);
      collar.position.set(0, 0.64, 0);
      hips.add(collar);

      const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.46, 0.24), hoodMat);
      backpack.position.set(0, 0.36, 0.26);
      backpack.castShadow = true;
      hips.add(backpack);
    } else {
      // Inspector brass badge on chest
      const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.04, 8), sharedMats.ledAmber);
      badge.rotation.x = Math.PI / 2;
      badge.position.set(0.18, 0.44, -torsoD * 0.52);
      hips.add(badge);
    }

    // Jetpack (shown during Jetpack boost)
    const jetpack = new THREE.Group();
    jetpack.visible = false;
    for (const sx of [-0.16, 0.16]) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.56, 10), sharedMats.silverMetal);
      tank.position.set(sx, 0.38, 0.34);
      jetpack.add(tank);
      const nozzle = new THREE.Mesh(
        new THREE.ConeGeometry(0.13, 0.65, 8),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.92 })
      );
      nozzle.rotation.x = Math.PI;
      nozzle.position.set(sx, -0.1, 0.34);
      jetpack.add(nozzle);
    }
    hips.add(jetpack);

    // Stylized Expressive Head (Subway Surfers signature slightly oversized cartoon head!)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.68, 0);
    hips.add(headGroup);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.265, 14, 12), skinMat);
    head.position.y = 0.22;
    head.castShadow = true;
    headGroup.add(head);

    if (isInspector) {
      // Peaked Railway Inspector Hat + Bushy Mustache!
      const hatTop = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.24, 0.16, 12), capMat);
      hatTop.position.set(0, 0.43, 0);
      headGroup.add(hatTop);
      const hatBrim = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.05, 0.26), sharedMats.darkSteel);
      hatBrim.position.set(0, 0.36, -0.2);
      headGroup.add(hatBrim);
      const mustache = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.08), hairMat);
      mustache.position.set(0, 0.14, -0.25);
      headGroup.add(mustache);
    } else {
      // Backwards Street Cap + Hair tuft + Headphones
      const capCrown = new THREE.Mesh(new THREE.SphereGeometry(0.278, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), capMat);
      capCrown.position.y = 0.24;
      headGroup.add(capCrown);

      const capBrim = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.05, 0.26), capMat);
      capBrim.position.set(0, 0.25, 0.24);
      headGroup.add(capBrim);

      const hairTuft = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.12), hairMat);
      hairTuft.position.set(0, 0.28, -0.24);
      headGroup.add(hairTuft);
    }

    // Articulated Limbs with Chunky High-Top Sneakers (White Rubber Soles!)
    function makeLimb(w, len, mat, isLeg) {
      const pivot = new THREE.Group();
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(w, w * 0.85, len, 10), mat);
      seg.position.y = -len * 0.5;
      seg.castShadow = true;
      pivot.add(seg);

      if (isLeg) {
        // Chunky Subway Surfers high-top sneaker
        const sneaker = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, 0.4), shoeMat);
        sneaker.position.set(0, -len - 0.05, -0.07);
        pivot.add(sneaker);
        const sole = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.07, 0.42), soleMat);
        sole.position.set(0, -len - 0.15, -0.07);
        pivot.add(sole);
      } else {
        const hand = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 8), skinMat);
        hand.position.set(0, -len - 0.03, 0);
        pivot.add(hand);
      }
      return pivot;
    }

    const armX = isInspector ? 0.43 : 0.36;
    const leftArm = makeLimb(0.095, 0.5, jacketMat, false);
    leftArm.position.set(-armX, 0.56, 0);
    hips.add(leftArm);

    const rightArm = makeLimb(0.095, 0.5, jacketMat, false);
    rightArm.position.set(armX, 0.56, 0);
    hips.add(rightArm);

    // Spray-Paint Can in right hand (shown in menu showcase!)
    let sprayCan = null;
    if (!isInspector) {
      sprayCan = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.24, 8), sharedMats.ledAmber);
      sprayCan.position.set(0, -0.54, -0.08);
      sprayCan.rotation.x = Math.PI * 0.35;
      rightArm.add(sprayCan);
    }

    const leftLeg = makeLimb(0.115, 0.74, pantsMat, true);
    leftLeg.position.set(-0.16, 0.02, 0);
    hips.add(leftLeg);

    const rightLeg = makeLimb(0.115, 0.74, pantsMat, true);
    rightLeg.position.set(0.16, 0.02, 0);
    hips.add(rightLeg);

    // Hoverboard deck
    const hoverboard = new THREE.Group();
    hoverboard.visible = false;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.12, 2.0), boardMat);
    deck.position.y = 0.18;
    hoverboard.add(deck);
    const tipF = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.12, 12), boardMat);
    tipF.position.set(0, 0.18, -1.0);
    hoverboard.add(tipF);
    const tipB = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.12, 12), boardMat);
    tipB.position.set(0, 0.18, 1.0);
    hoverboard.add(tipB);
    const glowRing = new THREE.Mesh(
      new THREE.RingGeometry(0.48, 0.76, 18),
      new THREE.MeshBasicMaterial({ color: def.board || 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.7 })
    );
    glowRing.rotation.x = -Math.PI / 2;
    glowRing.position.y = 0.06;
    hoverboard.add(glowRing);
    root.add(hoverboard);

    // Grounded Contact Shadow
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      sharedMats.contactShadow
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.04;
    root.add(shadow);

    return {
      root,
      rig,
      hips,
      headGroup,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      sprayCan,
      jetpack,
      hoverboard,
      shadow,
      materials: { jacketMat, hoodMat, pantsMat, shoeMat, capMat, skinMat, hairMat, boardMat }
    };
  }

  // Iconic Subway Surfers Guard Dog!
  function buildGuardDog(sharedMats) {
    const group = new THREE.Group();
    const furMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.78 });
    const collarMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.4 });
    const snoutMat = new THREE.MeshStandardMaterial({ color: 0x451a03, roughness: 0.6 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.38, 0.86), furMat);
    body.position.set(0, 0.44, 0);
    body.castShadow = true;
    group.add(body);

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.22, 0.1, 8), collarMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, 0.52, -0.38);
    group.add(collar);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.38), furMat);
    head.position.set(0, 0.6, -0.54);
    group.add(head);

    const snout = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.18), snoutMat);
    snout.position.set(0, 0.54, -0.76);
    group.add(snout);

    for (const ex of [-0.14, 0.14]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.18, 5), furMat);
      ear.position.set(ex, 0.82, -0.5);
      group.add(ear);
    }

    const legs = [];
    const legPos = [[-0.14, -0.28], [0.14, -0.28], [-0.14, 0.28], [0.14, 0.28]];
    legPos.forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.36, 6), furMat);
      leg.position.set(lx, 0.18, lz);
      group.add(leg);
      legs.push(leg);
    });

    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.32, 6), furMat);
    tail.position.set(0, 0.62, 0.48);
    tail.rotation.x = 0.65;
    group.add(tail);

    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.15), sharedMats.contactShadow);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.04;
    group.add(shadow);

    return { root: group, body, legs, tail };
  }

  function applyRunnerPalette(runnerObj, def) {
    if (!runnerObj || !def) return;
    runnerObj.materials.jacketMat.color.setHex(def.jacket);
    runnerObj.materials.hoodMat.color.setHex(def.hood);
    runnerObj.materials.pantsMat.color.setHex(def.pants);
    runnerObj.materials.shoeMat.color.setHex(def.shoes);
    runnerObj.materials.capMat.color.setHex(def.cap);
    runnerObj.materials.skinMat.color.setHex(def.skin);
    runnerObj.materials.hairMat.color.setHex(def.hair || 0x451a03);
    runnerObj.materials.boardMat.color.setHex(def.board);
    runnerObj.materials.boardMat.emissive.setHex(def.board);
  }

  // =========================================================================
  // 7. ARCHITECTURAL STATIONS, GRAFFITI WALLS, CLOUDS & BIOME SCENERIES
  // =========================================================================
  function buildStationArchGroup(biome, textures, sharedMats) {
    const group = new THREE.Group();
    const spanX = LANE_WIDTH * 3 + 5.2;
    const stationLen = SEGMENT_LEN * 1.55;

    const platMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.platformColor, roughness: 0.72, metalness: 0.05 }));
    const edgeMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.platformEdge, roughness: 0.4, metalness: 0.18 }));
    const canopyMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.canopyColor, roughness: 0.48, metalness: 0.25, side: THREE.DoubleSide }));
    const pillarMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.pillarColor, roughness: 0.55, metalness: 0.18 }));

    for (const side of [-1, 1]) {
      const px = side * (LANE_WIDTH * 1.5 + 3.2);
      const plat = new THREE.Mesh(new THREE.BoxGeometry(4.8, 1.28, stationLen, 1, 1, 8), platMat);
      plat.position.set(px, 0.64, 0);
      plat.receiveShadow = true;
      group.add(plat);

      const edge = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.09, stationLen, 1, 1, 8), edgeMat);
      edge.position.set(px - side * 2.24, 1.3, 0);
      group.add(edge);

      for (let z = -stationLen * 0.42; z <= stationLen * 0.42; z += 11) {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 7.6, 8), pillarMat);
        pillar.position.set(px + side * 0.5, 4.9, z);
        pillar.castShadow = true;
        group.add(pillar);

        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8), sharedMats.headlight);
        lamp.position.set(px - side * 0.7, 6.2, z);
        group.add(lamp);
      }

      for (const bz of [-12, 12]) {
        const bench = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.55, 3.4), sharedMats.darkSteel);
        bench.position.set(px + side * 0.9, 1.54, bz);
        group.add(bench);
      }
    }

    // Grand Arched Station Roof (subdivided along length for smooth horizon curve!)
    const roof = new THREE.Mesh(
      new THREE.CylinderGeometry(spanX * 0.56, spanX * 0.56, stationLen, 14, 8, true, 0, Math.PI),
      canopyMat
    );
    roof.rotation.z = Math.PI / 2;
    roof.rotation.y = Math.PI / 2;
    roof.scale.set(1, 1, 0.52);
    roof.position.set(0, 7.9, 0);
    group.add(roof);

    // Overhead Grand Station Nameplate Gantry
    const signTex = textures.makeSign(biome.stationTitle, biome.subtitle, '#0f172a', '#' + biome.accentColor.toString(16).padStart(6, '0'));
    const signMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      map: signTex,
      roughness: 0.3,
      metalness: 0.15,
      emissive: 0x222222
    }));
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(11.8, 2.4, 0.38), signMat);
    signBoard.position.set(0, 8.7, stationLen * 0.49);
    group.add(signBoard);

    const girder = new THREE.Mesh(new THREE.BoxGeometry(spanX + 2.6, 0.55, 0.55), sharedMats.darkSteel);
    girder.position.set(0, 7.3, stationLen * 0.49);
    group.add(girder);

    return group;
  }

  function buildSceneryChunk(biome, textures, sharedMats, seed) {
    const group = new THREE.Group();
    const groundMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.groundColor, roughness: 0.9 }));
    const wallMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      color: biome.id === 'mumbai' ? 0xffffff : biome.wallColor,
      map: biome.id === 'mumbai' ? textures.graffitiWall : null,
      roughness: 0.78
    }));
    const bushMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.id === 'alpine' ? 0x15803d : 0x22c55e, roughness: 0.78 }));

    for (const side of [-1, 1]) {
      // Wide sunlit ground apron extending out into horizon
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(58, SEGMENT_LEN + 0.6, 1, 6), groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(side * 34, -0.05, 0);
      ground.receiveShadow = true;
      group.add(ground);

      // Iconic Subway Surfers trackside brick/graffiti retaining wall!
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.4, SEGMENT_LEN, 1, 1, 6), wallMat);
      wall.position.set(side * (LANE_WIDTH * 1.5 + 1.35), 1.15, 0);
      wall.receiveShadow = true;
      group.add(wall);

      // Stone coping cap along wall top
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(1.05, 0.24, SEGMENT_LEN, 1, 1, 6),
        applyWorldCurve(new THREE.MeshStandardMaterial({ color: biome.platformColor, roughness: 0.7 }))
      );
      cap.position.set(side * (LANE_WIDTH * 1.5 + 1.35), 2.42, 0);
      group.add(cap);

      // Stylized bright green trackside bushes poking over the brick wall!
      if (biome.id !== 'cairo') {
        for (const bz of [-11, 5]) {
          const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(1.35, 0), bushMat);
          bush.scale.set(1.1, 0.85, 1.3);
          bush.position.set(side * (LANE_WIDTH * 1.5 + 2.5), 2.5, bz);
          group.add(bush);
        }
      }
    }

    // Overhead Signal Bridge / Catenary Gantry Arch (signature depth markers!)
    const gantry = new THREE.Group();
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.36, 7.8, 0.36), sharedMats.darkSteel);
      post.position.set(side * (LANE_WIDTH * 1.5 + 1.35), 3.9, 0);
      gantry.add(post);
    }
    const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(LANE_WIDTH * 3 + 3.2, 0.34, 0.34), sharedMats.darkSteel);
    crossBeam.position.set(0, 7.65, 0);
    gantry.add(crossBeam);

    // Classic railway traffic lights hanging from the gantry
    for (const lx of LANES) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.85, 0.26), sharedMats.darkSteel);
      box.position.set(lx, 7.15, 0.16);
      gantry.add(box);
      const lamp = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 8, 8),
        seed % 2 === 0 ? sharedMats.signalGreen : sharedMats.ledAmber
      );
      lamp.position.set(lx, 7.0, 0.3);
      gantry.add(lamp);
    }
    group.add(gantry);

    // Biome-specific colorful buildings & landmarks on both sides
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const zPos = (i === 0 ? -8.5 : 8.5) + ((seed * 3 + i * 7) % 3 - 1);
        const hRand = 10 + ((seed * 11 + i * 17 + (side > 0 ? 5 : 0)) % 14);
        const wRand = 6.5 + ((seed * 5 + i * 3) % 5);
        const bColor = biome.buildingPalette[(seed + i + (side > 0 ? 2 : 0)) % biome.buildingPalette.length];

        if (biome.id === 'alpine') {
          if (i === 0) {
            const peak = new THREE.Mesh(
              new THREE.ConeGeometry(13 + (seed % 5), 25 + hRand * 0.7, 5),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.88 }))
            );
            peak.position.set(side * 28, 12, zPos);
            group.add(peak);

            const snowCap = new THREE.Mesh(
              new THREE.ConeGeometry(5.8, 10, 5),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65 }))
            );
            snowCap.position.set(side * 28, 20 + hRand * 0.35, zPos);
            group.add(snowCap);
          } else {
            const pine = new THREE.Group();
            const trunk = new THREE.Mesh(
              new THREE.CylinderGeometry(0.28, 0.38, 2.2, 6),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 }))
            );
            trunk.position.y = 1.1;
            pine.add(trunk);
            const foliageMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.78 }));
            for (let t = 0; t < 3; t++) {
              const cone = new THREE.Mesh(new THREE.ConeGeometry(2.2 - t * 0.46, 2.9, 7), foliageMat);
              cone.position.y = 2.7 + t * 1.45;
              pine.add(cone);
            }
            pine.position.set(side * 10.6, 0, zPos);
            group.add(pine);
          }
        } else if (biome.id === 'cairo') {
          const villa = new THREE.Mesh(
            new THREE.BoxGeometry(wRand, hRand * 0.58, 10.5),
            applyWorldCurve(new THREE.MeshStandardMaterial({ color: bColor, roughness: 0.8 }))
          );
          villa.position.set(side * (12 + wRand * 0.4), hRand * 0.29, zPos);
          group.add(villa);

          const palm = new THREE.Group();
          const trunk = new THREE.Mesh(
            new THREE.CylinderGeometry(0.22, 0.34, 5.4, 6),
            applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.88 }))
          );
          trunk.position.y = 2.7;
          trunk.rotation.z = side * -0.15;
          palm.add(trunk);
          const frondMat = applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.7 }));
          for (let f = 0; f < 5; f++) {
            const frond = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.16, 0.7), frondMat);
            const a = (f / 5) * Math.PI * 2;
            frond.position.set(Math.cos(a) * 1.15, 5.3, Math.sin(a) * 1.15);
            frond.rotation.y = -a;
            frond.rotation.z = -0.35;
            palm.add(frond);
          }
          palm.position.set(side * 9.0, 0, zPos + 4);
          group.add(palm);

          if (i === 0 && seed % 2 === 0) {
            const pyramid = new THREE.Mesh(
              new THREE.ConeGeometry(16, 23, 4),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xe6b462, roughness: 0.82 }))
            );
            pyramid.rotation.y = Math.PI / 4;
            pyramid.position.set(side * 34, 11, zPos);
            group.add(pyramid);
          }
        } else if (biome.id === 'tokyo') {
          const towerMat = applyWorldCurve(new THREE.MeshStandardMaterial({
            color: bColor,
            map: textures.facade,
            roughness: 0.42,
            metalness: 0.3
          }));
          const tower = new THREE.Mesh(new THREE.BoxGeometry(wRand + 1.5, hRand + 6, 11), towerMat);
          tower.position.set(side * (12.5 + wRand * 0.45), (hRand + 6) * 0.5, zPos);
          group.add(tower);

          const signCol = (seed + i) % 2 === 0 ? 0x38bdf8 : 0xf43f5e;
          const neon = new THREE.Mesh(
            new THREE.BoxGeometry(0.36, Math.min(8, hRand * 0.6), 1.5),
            applyWorldCurve(new THREE.MeshBasicMaterial({ color: signCol }))
          );
          neon.position.set(side * 8.6, 6.4, zPos);
          group.add(neon);

          if (i === 1) {
            const tree = new THREE.Group();
            const tr = new THREE.Mesh(
              new THREE.CylinderGeometry(0.22, 0.3, 3.6, 6),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.88 }))
            );
            tr.position.y = 1.8;
            tree.add(tr);
            const blossom = new THREE.Mesh(
              new THREE.DodecahedronGeometry(2.3, 0),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.68 }))
            );
            blossom.position.y = 4.4;
            tree.add(blossom);
            tree.position.set(side * 8.8, 0, zPos + 5);
            group.add(tree);
          }
        } else {
          // Classic Vibrant Subway Surfers + Mumbai Colorful Urban Buildings!
          const bMat = applyWorldCurve(new THREE.MeshStandardMaterial({
            color: bColor,
            map: textures.facade,
            roughness: 0.65,
            metalness: 0.06
          }));
          const bldg = new THREE.Mesh(new THREE.BoxGeometry(wRand + 1, hRand + 2, 11.5), bMat);
          bldg.position.set(side * (12.4 + wRand * 0.42), (hRand + 2) * 0.5, zPos);
          group.add(bldg);

          const cornice = new THREE.Mesh(
            new THREE.BoxGeometry(wRand + 1.6, 0.6, 12.1),
            applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xc2410c, roughness: 0.55 }))
          );
          cornice.position.set(side * (12.4 + wRand * 0.42), hRand + 2.25, zPos);
          group.add(cornice);

          if (i === 1) {
            const dome = new THREE.Mesh(
              new THREE.SphereGeometry(2.2, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
              applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.6 }))
            );
            dome.position.set(side * (12.4 + wRand * 0.42), hRand + 2.4, zPos);
            group.add(dome);
          }
        }
      }
    }

    return group;
  }

  // =========================================================================
  // 8. ICONIC SUBWAY SURFERS OBSTACLES & POWER-UPS (CURVED WORLD)
  // =========================================================================
  function buildBarrierModel(kind, textures, sharedMats) {
    const group = new THREE.Group();
    const rwMat = applyWorldCurve(new THREE.MeshStandardMaterial({
      map: textures.barrierRedWhite,
      roughness: 0.4,
      metalness: 0.15
    }));

    if (kind === 'low') {
      // Classic Subway Surfers Red/White Wooden Sawhorse Jump Hurdle!
      for (const sx of [-1.12, 1.12]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.28, 0.44), sharedMats.darkSteel);
        leg.position.set(sx, 0.64, 0);
        group.add(leg);
      }
      const board = new THREE.Mesh(new THREE.BoxGeometry(2.65, 0.68, 0.26), rwMat);
      board.position.set(0, 0.98, 0);
      board.castShadow = true;
      group.add(board);

      for (const sx of [-0.95, 0.95]) {
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), sharedMats.ledAmber);
        beacon.position.set(sx, 1.38, 0);
        group.add(beacon);
      }
    } else if (kind === 'high') {
      // Classic Roll-Under Red/White Clearance Sign Barrier!
      for (const sx of [-1.26, 1.26]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, 3.2, 0.3), sharedMats.darkSteel);
        post.position.set(sx, 1.6, 0);
        group.add(post);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(2.85, 1.22, 0.34), rwMat);
      beam.position.set(0, 2.3, 0);
      beam.castShadow = true;
      group.add(beam);
    } else {
      // Tall Double-Board Track Blocker
      for (const sx of [-1.18, 1.18]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, 2.8, 0.34), sharedMats.darkSteel);
        post.position.set(sx, 1.4, 0);
        group.add(post);
      }
      for (const by of [0.95, 2.05]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.88, 0.32), rwMat);
        panel.position.set(0, by, 0);
        panel.castShadow = true;
        group.add(panel);
      }
    }

    return group;
  }

  function buildPowerupModel(kind, sharedMats) {
    const group = new THREE.Group();
    const colors = {
      magnet: 0xef4444,
      jetpack: 0xf97316,
      sneakers: 0x22c55e,
      multiplier: 0xfacc15
    };
    const col = colors[kind] || 0x38bdf8;
    const mat = applyWorldCurve(new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: 0.42,
      roughness: 0.22,
      metalness: 0.55
    }));

    if (kind === 'magnet') {
      const u = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.15, 8, 16, Math.PI), mat);
      u.rotation.z = Math.PI;
      u.position.y = 0.22;
      group.add(u);
      for (const sx of [-0.45, 0.45]) {
        const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.155, 0.24, 8), sharedMats.silverMetal);
        tip.position.set(sx, 0.34, 0);
        group.add(tip);
      }
    } else if (kind === 'jetpack') {
      for (const sx of [-0.22, 0.22]) {
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.82, 10), mat);
        cyl.position.set(sx, 0, 0);
        group.add(cyl);
        const cap = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.24, 10), sharedMats.silverMetal);
        cap.position.set(sx, 0.52, 0);
        group.add(cap);
      }
    } else if (kind === 'sneakers') {
      for (const sx of [-0.25, 0.25]) {
        const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.28, 0.62), mat);
        shoe.position.set(sx, 0.08, 0);
        group.add(shoe);
        const spring = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.24, 8), sharedMats.silverMetal);
        spring.position.set(sx, -0.18, 0);
        group.add(spring);
      }
    } else {
      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.52, 0), mat);
      group.add(star);
    }

    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.05, 6, 18),
      applyWorldCurve(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.78 }))
    );
    halo.rotation.x = Math.PI * 0.35;
    group.add(halo);

    return group;
  }

  // =========================================================================
  // 9. MAIN SUBWAY SURFERS 3D ENGINE CLASS
  // =========================================================================
  class SubwayWorldEngine {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.cb = callbacks || {};
      this.sound = new SoundEngine();

      this.isSoftwareGl = (() => {
        try {
          const probe = document.createElement('canvas');
          const gl = probe.getContext('webgl2') || probe.getContext('webgl');
          if (!gl) return true;
          const ext = gl.getExtension('WEBGL_debug_renderer_info');
          const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
          const gpu = String(gl.getParameter(param) || '');
          const lose = gl.getExtension('WEBGL_lose_context');
          if (lose) lose.loseContext();
          return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
        } catch (_) {
          return false;
        }
      })();

      this.isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth < 820;
      this.qualityMode = this.isSoftwareGl ? 'smooth' : 'auto';

      this.bestScore = parseInt(localStorage.getItem('grwt_best_score') || '0', 10) || 0;
      this.bankCoins = parseInt(localStorage.getItem('grwt_bank_coins') || '0', 10) || 0;
      this.selectedBiomeIndex = parseInt(localStorage.getItem('grwt_biome_idx') || '0', 10) || 0;
      if (this.selectedBiomeIndex < 0 || this.selectedBiomeIndex >= BIOMES.length) this.selectedBiomeIndex = 0;
      this.autoTour = localStorage.getItem('grwt_auto_tour') !== 'false';
      this.selectedRunnerId = localStorage.getItem('grwt_runner_id') || 'jake';

      this.mode = 'menu';
      this.activeBiomeIndex = this.selectedBiomeIndex;
      this.nextStationDist = STATION_INTERVAL;
      this.distance = 0;
      this.score = 0;
      this.runCoins = 0;
      this.speed = 15;
      this.baseSpeed = 15;
      this.maxSpeed = 26;
      this.hoverboards = 3;

      this.lane = 1;
      this.targetX = 0;
      this.playerX = 0;
      this.playerY = 0;
      this.velY = 0;
      this.grounded = true;
      this.onTrain = false;
      this.rolling = false;
      this.rollTimer = 0;
      this.stumbleTimer = 0;
      this.invulnTimer = 0;
      this.guardOffset = 3.2;
      this.runPhase = 0;
      this.curvePhase = 0;

      this.powers = {
        magnet: 0,
        jetpack: 0,
        sneakers: 0,
        multiplier: 0,
        hoverboard: 0
      };

      this.inputQueue = [];
      this._dummy = new THREE.Object3D();
      this._colA = new THREE.Color();
      this._colB = new THREE.Color();
      this._camShake = 0;
      this._hudAccum = 0;

      this.trackSegments = [];
      this.biomeChunks = [];
      this.stationArches = [];
      this.activeStation = null;
      this.clouds = [];
      this.activeTrains = [];
      this.trainPool = {};
      this.activeBarriers = [];
      this.barrierPool = { low: [], high: [], full: [] };
      this.activePowerups = [];
      this.powerupPool = { magnet: [], jetpack: [], sneakers: [], multiplier: [] };
      this.coins = [];
      this.particles = [];
      this.nextSpawnZ = -48;

      this.frameId = 0;
      this.lastTime = 0;
      this.disposed = false;

      this._initRendererAndScene();
      this._initWorld();
      this._applyBiomeImmediate(this.selectedBiomeIndex);
      this._bindResizeAndContext();
      this._startLoop();
    }

    _initRendererAndScene() {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: !this.isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false
      });

      if ('outputColorSpace' in this.renderer && THREE.SRGBColorSpace) {
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      } else if (THREE.sRGBEncoding) {
        this.renderer.outputEncoding = THREE.sRGBEncoding;
      }
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.15;
      this._applyQualitySettings();

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(BIOMES[0].fogColor);
      this.scene.fog = new THREE.Fog(BIOMES[0].fogColor, BIOMES[0].fogNear, BIOMES[0].fogFar);

      const envTex = buildStudioEnvironment(this.renderer);
      if (envTex) this.scene.environment = envTex;

      this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.2, 260);
      this.camera.position.set(0, 5.8, 9.6);
      this.camera.lookAt(0, 2.2, -16);

      // Vibrant Subway Surfers Daylight 3-Point Rig
      this.hemiLight = new THREE.HemisphereLight(0xd8f3ff, 0x8b6b4a, 1.05);
      this.scene.add(this.hemiLight);

      this.sunLight = new THREE.DirectionalLight(0xfff5db, 1.55);
      this.sunLight.position.set(20, 36, 18);
      this.sunLight.castShadow = !this.isSoftwareGl && !this.isMobile;
      this.sunLight.shadow.mapSize.width = 1024;
      this.sunLight.shadow.mapSize.height = 1024;
      this.sunLight.shadow.camera.near = 4;
      this.sunLight.shadow.camera.far = 95;
      this.sunLight.shadow.camera.left = -22;
      this.sunLight.shadow.camera.right = 22;
      this.sunLight.shadow.camera.top = 24;
      this.sunLight.shadow.camera.bottom = -24;
      this.sunLight.shadow.bias = -0.0005;
      this.scene.add(this.sunLight);

      this.rimLight = new THREE.DirectionalLight(0xfde68a, 0.55);
      this.rimLight.position.set(-16, 14, -26);
      this.scene.add(this.rimLight);

      // Stylized Sky Dome
      this.skyUniforms = {
        topColor: { value: new THREE.Color(BIOMES[0].skyTop) },
        midColor: { value: new THREE.Color(BIOMES[0].skyMid) },
        bottomColor: { value: new THREE.Color(BIOMES[0].skyHorizon) }
      };
      const skyMat = new THREE.ShaderMaterial({
        uniforms: this.skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        vertexShader: `
          varying vec3 vPos;
          void main() {
            vPos = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 topColor;
          uniform vec3 midColor;
          uniform vec3 bottomColor;
          varying vec3 vPos;
          void main() {
            float h = clamp(vPos.y * 1.15, 0.0, 1.0);
            vec3 col = mix(bottomColor, midColor, smoothstep(0.0, 0.25, h));
            col = mix(col, topColor, smoothstep(0.22, 0.82, h));
            gl_FragColor = vec4(col, 1.0);
          }
        `
      });
      this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(220, 20, 14), skyMat);
      this.scene.add(this.skyDome);

      // Sun Orb + Fluffy Stylized Subway Surfers Clouds
      this.sunOrb = new THREE.Mesh(
        new THREE.CircleGeometry(14, 24),
        new THREE.MeshBasicMaterial({ color: 0xfff7cc, fog: false, transparent: true, opacity: 0.92 })
      );
      this.sunOrb.position.set(42, 48, -175);
      this.scene.add(this.sunOrb);

      this.cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, transparent: true, opacity: 0.9 });
      for (let i = 0; i < 8; i++) {
        const cg = new THREE.Group();
        const puffs = [[0, 0, 0, 4.2], [-3.4, -0.6, 0.2, 3.0], [3.5, -0.5, -0.1, 3.2], [0.8, 1.4, 0, 2.8]];
        puffs.forEach(([px, py, pz, r]) => {
          const m = new THREE.Mesh(new THREE.SphereGeometry(r, 8, 6), this.cloudMat);
          m.scale.set(1.25, 0.62, 0.75);
          m.position.set(px, py, pz);
          cg.add(m);
        });
        cg.position.set(-75 + i * 24, 34 + (i % 3) * 7, -145 - (i % 2) * 25);
        this.scene.add(cg);
        this.clouds.push(cg);
      }
    }

    _applyQualitySettings() {
      let maxDpr = 2;
      let shadows = !this.isSoftwareGl;
      if (this.isSoftwareGl) {
        maxDpr = 1;
        shadows = false;
      } else if (this.qualityMode === 'smooth') {
        maxDpr = 1.25;
        shadows = false;
      } else if (this.qualityMode === 'auto') {
        maxDpr = this.isMobile ? 1.65 : 2.0;
        shadows = !this.isMobile;
      } else {
        maxDpr = Math.min(window.devicePixelRatio || 1, 2.0);
        shadows = true;
      }
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.renderer.shadowMap.enabled = shadows;
      if (shadows) this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      if (this.sunLight) this.sunLight.castShadow = shadows;
    }

    setQuality(mode) {
      this.qualityMode = mode || 'auto';
      this._applyQualitySettings();
    }

    _initWorld() {
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy ? this.renderer.capabilities.getMaxAnisotropy() : 4;
      this.textures = createTextureLibrary(maxAniso);

      this.sharedMats = {
        darkSteel: applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.48, metalness: 0.65 })),
        silverMetal: applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.85 })),
        railSteel: applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.2, metalness: 0.92 })),
        tintedGlass: applyWorldCurve(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.85 })),
        headlight: applyWorldCurve(new THREE.MeshBasicMaterial({ color: 0xfffbeb })),
        ledAmber: applyWorldCurve(new THREE.MeshBasicMaterial({ color: 0xfacc15 })),
        signalGreen: applyWorldCurve(new THREE.MeshBasicMaterial({ color: 0x22c55e })),
        contactShadow: applyWorldCurve(new THREE.MeshBasicMaterial({
          map: this.textures.shadow,
          transparent: true,
          depthWrite: false,
          opacity: 0.6
        }))
      };

      // 1. Subdivided Track Bed Segments (subdivided along Z so tracks bend smoothly on curved horizon!)
      const trackBedMat = applyWorldCurve(new THREE.MeshStandardMaterial({
        map: this.textures.trackBed,
        roughness: 0.84,
        metalness: 0.04
      }));
      const railGeo = new THREE.BoxGeometry(0.12, 0.13, SEGMENT_LEN, 1, 1, 8);

      for (let i = 0; i < VISIBLE_SEGMENTS; i++) {
        const seg = new THREE.Group();
        const bed = new THREE.Mesh(new THREE.PlaneGeometry(LANE_WIDTH * 3 + 2.8, SEGMENT_LEN, 1, 8), trackBedMat);
        bed.rotation.x = -Math.PI / 2;
        bed.receiveShadow = true;
        seg.add(bed);

        for (const lx of LANES) {
          for (const rx of [-0.72, 0.72]) {
            const rail = new THREE.Mesh(railGeo, this.sharedMats.railSteel);
            rail.position.set(lx + rx, 0.065, 0);
            seg.add(rail);
          }
        }
        seg.position.z = 22 - i * SEGMENT_LEN;
        this.scene.add(seg);
        this.trackSegments.push(seg);
      }

      // 2. Prebuild Scenery Chunks & Grand Station Arches for ALL 4 Biomes
      this.biomeChunks = BIOMES.map((biome, bIdx) => {
        const chunks = [];
        for (let i = 0; i < VISIBLE_SEGMENTS; i++) {
          const ch = buildSceneryChunk(biome, this.textures, this.sharedMats, bIdx * 17 + i);
          ch.visible = false;
          ch.position.z = 22 - i * SEGMENT_LEN;
          this.scene.add(ch);
          chunks.push(ch);
        }
        return chunks;
      });

      this.stationArches = BIOMES.map((biome) => {
        const st = buildStationArchGroup(biome, this.textures, this.sharedMats);
        st.visible = false;
        this.scene.add(st);
        return st;
      });

      // 3. Pre-warm Object Pools for Trains (6 variants incl. Graffiti Metro!), Barriers & Power-ups
      const trainTypes = ['graffiti', 'mumbai', 'shinkansen', 'vande', 'freight', 'ramp'];
      trainTypes.forEach((t) => {
        this.trainPool[t] = [];
        const count = t === 'ramp' ? 3 : 4;
        for (let i = 0; i < count; i++) {
          const m = buildTrainModel(t, this.textures, this.sharedMats);
          m.visible = false;
          this.scene.add(m);
          this.trainPool[t].push(m);
        }
      });

      ['low', 'high', 'full'].forEach((k) => {
        for (let i = 0; i < 6; i++) {
          const m = buildBarrierModel(k, this.textures, this.sharedMats);
          m.visible = false;
          this.scene.add(m);
          this.barrierPool[k].push(m);
        }
      });

      ['magnet', 'jetpack', 'sneakers', 'multiplier'].forEach((k) => {
        for (let i = 0; i < 3; i++) {
          const m = buildPowerupModel(k, this.sharedMats);
          m.visible = false;
          this.scene.add(m);
          this.powerupPool[k].push(m);
        }
      });

      // 4. Instanced Star-Embossed Gold Coins (140 coins = 1 draw call, curved world!)
      this.maxCoins = 140;
      const coinGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.14, 14);
      coinGeo.rotateX(Math.PI / 2);
      const coinRimMat = applyWorldCurve(new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.25,
        roughness: 0.2,
        metalness: 0.85
      }));
      const coinFaceMat = applyWorldCurve(new THREE.MeshStandardMaterial({
        map: this.textures.coinFace,
        emissive: 0xb45309,
        emissiveIntensity: 0.22,
        roughness: 0.2,
        metalness: 0.78
      }));
      this.coinInstanced = new THREE.InstancedMesh(coinGeo, [coinRimMat, coinFaceMat, coinFaceMat], this.maxCoins);
      this.coinInstanced.frustumCulled = false;
      this.scene.add(this.coinInstanced);

      for (let i = 0; i < this.maxCoins; i++) {
        this.coins.push({ active: false, x: 0, y: -50, z: 50, spinOffset: i * 0.4 });
        this._dummy.position.set(0, -100, 0);
        this._dummy.scale.set(0.001, 0.001, 0.001);
        this._dummy.updateMatrix();
        this.coinInstanced.setMatrixAt(i, this._dummy.matrix);
      }
      this.coinInstanced.instanceMatrix.needsUpdate = true;

      // 5. Instanced Sparkle Burst Particles (64 particles = 1 draw call!)
      this.maxParticles = 64;
      const pGeo = new THREE.OctahedronGeometry(0.18, 0);
      const pMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      this.particleInstanced = new THREE.InstancedMesh(pGeo, pMat, this.maxParticles);
      this.particleInstanced.frustumCulled = false;
      this.scene.add(this.particleInstanced);
      for (let i = 0; i < this.maxParticles; i++) {
        const col = new THREE.Color(0xfacc15);
        this.particles.push({ active: false, x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.4, color: col });
        this._dummy.position.set(0, -100, 0);
        this._dummy.scale.set(0.001, 0.001, 0.001);
        this._dummy.updateMatrix();
        this.particleInstanced.setMatrixAt(i, this._dummy.matrix);
        if (this.particleInstanced.setColorAt) {
          this.particleInstanced.setColorAt(i, col);
        }
      }
      this.particleInstanced.instanceMatrix.needsUpdate = true;
      if (this.particleInstanced.instanceColor) {
        this.particleInstanced.instanceColor.needsUpdate = true;
      }

      // 6. Player Runner, Mustachioed Inspector & Bounding Guard Dog!
      const runnerDef = this.getRunnerDef();
      this.player = buildStylizedCharacter(runnerDef, this.sharedMats, false);
      this.scene.add(this.player.root);

      const inspectorDef = {
        jacket: 0x1e3a8a,
        hood: 0x0f172a,
        pants: 0x1e293b,
        shoes: 0x111827,
        cap: 0x1d4ed8,
        skin: 0xf0be96,
        hair: 0x451a03
      };
      this.guard = buildStylizedCharacter(inspectorDef, this.sharedMats, true);
      this.guard.root.scale.set(1.16, 1.12, 1.16);
      this.guard.root.position.set(0, 0, 4.5);
      this.scene.add(this.guard.root);

      this.dog = buildGuardDog(this.sharedMats);
      this.dog.root.position.set(1.1, 0, 4.0);
      this.scene.add(this.dog.root);
    }

    getRunnerDef() {
      return RUNNERS.find((r) => r.id === this.selectedRunnerId) || RUNNERS[0];
    }

    setRunner(id) {
      const def = RUNNERS.find((r) => r.id === id);
      if (!def) return;
      this.selectedRunnerId = def.id;
      localStorage.setItem('grwt_runner_id', def.id);
      applyRunnerPalette(this.player, def);
    }

    setBiomeSelection(idx, autoTour) {
      if (typeof idx === 'number' && idx >= 0 && idx < BIOMES.length) {
        this.selectedBiomeIndex = idx;
        localStorage.setItem('grwt_biome_idx', String(idx));
      }
      if (typeof autoTour === 'boolean') {
        this.autoTour = autoTour;
        localStorage.setItem('grwt_auto_tour', String(autoTour));
      }
      if (this.mode === 'menu') {
        this._applyBiomeImmediate(this.selectedBiomeIndex);
        this._setupMenuShowcase();
      }
    }

    _applyBiomeImmediate(idx) {
      this.activeBiomeIndex = idx % BIOMES.length;
      const b = BIOMES[this.activeBiomeIndex];

      this.scene.background.setHex(b.fogColor);
      this.scene.fog.color.setHex(b.fogColor);
      this.scene.fog.near = b.fogNear;
      this.scene.fog.far = b.fogFar;

      this.skyUniforms.topColor.value.setHex(b.skyTop);
      this.skyUniforms.midColor.value.setHex(b.skyMid);
      this.skyUniforms.bottomColor.value.setHex(b.skyHorizon);

      this.sunLight.color.setHex(b.sunColor);
      this.sunLight.intensity = b.sunIntensity;
      this.hemiLight.color.setHex(b.hemiSky);
      this.hemiLight.groundColor.setHex(b.hemiGround);
      this.hemiLight.intensity = b.hemiIntensity;
      this.rimLight.color.setHex(b.rimColor);
      this.sunOrb.material.color.setHex(b.sunColor);
      if (this.cloudMat) this.cloudMat.color.setHex(b.cloudColor || 0xffffff);

      for (let bi = 0; bi < this.biomeChunks.length; bi++) {
        const show = bi === this.activeBiomeIndex;
        for (let ci = 0; ci < this.biomeChunks[bi].length; ci++) {
          this.biomeChunks[bi][ci].visible = show;
        }
      }

      this.stationArches.forEach((st, si) => {
        st.visible = si === this.activeBiomeIndex;
        if (si === this.activeBiomeIndex) {
          st.position.set(0, 0, -6);
          this.activeStation = st;
        }
      });
    }

    _setupMenuShowcase() {
      this._clearDynamicWorld();
      const b = BIOMES[this.activeBiomeIndex];
      const leftType = b.preferredTrains[0] || 'graffiti';
      const rightType = b.preferredTrains[1] || 'mumbai';

      this._spawnTrain(0, -11, leftType, 0);
      this._spawnTrain(2, -19, rightType, 0);

      this.player.root.position.set(0, 0, 0);
      this.player.root.rotation.set(0, 0, 0);
      this.player.hoverboard.visible = false;
      this.player.jetpack.visible = false;
      if (this.player.sprayCan) this.player.sprayCan.visible = true;

      this.guard.root.position.set(-1.35, 0, 3.8);
      this.guard.root.visible = true;
      this.dog.root.position.set(1.25, 0, 3.5);
      this.dog.root.visible = true;
    }

    _clearDynamicWorld() {
      for (const item of this.activeTrains) {
        item.mesh.visible = false;
        this.trainPool[item.type].push(item.mesh);
      }
      this.activeTrains.length = 0;

      for (const item of this.activeBarriers) {
        item.mesh.visible = false;
        this.barrierPool[item.kind].push(item.mesh);
      }
      this.activeBarriers.length = 0;

      for (const item of this.activePowerups) {
        item.mesh.visible = false;
        this.powerupPool[item.kind].push(item.mesh);
      }
      this.activePowerups.length = 0;

      for (let i = 0; i < this.coins.length; i++) {
        this.coins[i].active = false;
        this.coins[i].y = -50;
      }
      for (let i = 0; i < this.particles.length; i++) {
        this.particles[i].active = false;
      }
    }

    // =========================================================================
    // 10. RUN LIFECYCLE
    // =========================================================================
    startRun() {
      this.sound.init();
      this._clearDynamicWorld();
      this._applyBiomeImmediate(this.selectedBiomeIndex);

      const runnerDef = this.getRunnerDef();
      this.mode = 'playing';
      this.distance = 0;
      this.score = 0;
      this.runCoins = 0;
      this.speed = this.baseSpeed;
      this.nextStationDist = STATION_INTERVAL;
      this.hoverboards = 3 + (runnerDef.extraBoards || 0);

      this.lane = 1;
      this.targetX = LANES[1];
      this.playerX = 0;
      this.playerY = 0;
      this.velY = 0;
      this.grounded = true;
      this.onTrain = false;
      this.rolling = false;
      this.rollTimer = 0;
      this.stumbleTimer = 0;
      this.invulnTimer = 0;
      this.guardOffset = 2.6; // Starts right on your heels like classic Subway Surfers!
      this.inputQueue.length = 0;

      this.powers.magnet = 0;
      this.powers.jetpack = 0;
      this.powers.sneakers = 0;
      this.powers.multiplier = 0;
      this.powers.hoverboard = 0;

      this.player.hoverboard.visible = false;
      this.player.jetpack.visible = false;
      if (this.player.sprayCan) this.player.sprayCan.visible = false;
      this.player.rig.scale.set(1, 1, 1);

      for (let i = 0; i < VISIBLE_SEGMENTS; i++) {
        const z = 22 - i * SEGMENT_LEN;
        this.trackSegments[i].position.z = z;
        for (let bi = 0; bi < this.biomeChunks.length; bi++) {
          this.biomeChunks[bi][i].position.z = z;
        }
      }

      this.activeStation.position.set(0, 0, -10);
      this.activeStation.visible = true;

      this._spawnCoinLine(1, -18, 7, 2.3, 1.05);
      this.nextSpawnZ = -48;
      for (let i = 0; i < 4; i++) {
        this._spawnPatternWave();
      }

      this.sound.whistle();
      if (this.cb.onStationChange) this.cb.onStationChange(BIOMES[this.activeBiomeIndex]);
      if (this.cb.onStateChange) this.cb.onStateChange('playing');
      this._emitHud();
    }

    pause() {
      if (this.mode !== 'playing') return;
      this.mode = 'paused';
      if (this.cb.onStateChange) this.cb.onStateChange('paused');
    }

    resume() {
      if (this.mode !== 'paused') return;
      this.sound.init();
      this.mode = 'playing';
      this.lastTime = performance.now();
      if (this.cb.onStateChange) this.cb.onStateChange('playing');
    }

    goToMenu() {
      this.mode = 'menu';
      this._applyBiomeImmediate(this.selectedBiomeIndex);
      this._setupMenuShowcase();
      if (this.cb.onStateChange) this.cb.onStateChange('menu');
    }

    // =========================================================================
    // 11. INPUT ACTIONS & PREDICTIVE MOBILE SWIPE BUFFER
    // =========================================================================
    queueAction(action) {
      if (this.mode !== 'playing') return;
      this.sound.init();
      if (action === 'board') {
        this.activateHoverboard();
        return;
      }
      if (!this._tryExecuteAction(action)) {
        this.inputQueue.push({ action, expires: performance.now() + 170 });
      }
    }

    _tryExecuteAction(action) {
      if (action === 'left') {
        if (this.lane > 0) {
          this.lane--;
          this.targetX = LANES[this.lane];
          this.sound.swipe();
        }
        return true;
      }
      if (action === 'right') {
        if (this.lane < 2) {
          this.lane++;
          this.targetX = LANES[this.lane];
          this.sound.swipe();
        }
        return true;
      }
      if (action === 'jump') {
        if (this.powers.jetpack > 0) return true;
        if (this.grounded) {
          const def = this.getRunnerDef();
          const hasSneakers = this.powers.sneakers > 0;
          this.velY = (hasSneakers ? SUPER_JUMP_VEL : JUMP_VEL) * (def.jumpBonus || 1);
          this.grounded = false;
          this.onTrain = false;
          this.rolling = false;
          this.rollTimer = 0;
          this.sound.jump(hasSneakers);
          this._spawnBurst(this.playerX, this.playerY + 0.25, 0, hasSneakers ? 0x22c55e : 0xffffff, 6);
          return true;
        }
        return false;
      }
      if (action === 'roll') {
        if (this.powers.jetpack > 0) return true;
        if (!this.grounded) {
          this.velY = FAST_FALL_VEL;
        }
        this.rolling = true;
        this.rollTimer = 0.62;
        this.sound.roll();
        return true;
      }
      return true;
    }

    activateHoverboard() {
      if (this.mode !== 'playing') return;
      if (this.powers.hoverboard > 0 || this.powers.jetpack > 0) return;
      if (this.hoverboards <= 0) return;
      this.hoverboards--;
      this.powers.hoverboard = 12.0;
      this.player.hoverboard.visible = true;
      this.sound.hoverboard();
      this._spawnBurst(this.playerX, this.playerY + 0.4, 0, this.getRunnerDef().board, 16);
      if (this.cb.onToast) this.cb.onToast('HOVERBOARD ON!');
      this._emitHud();
    }

    // =========================================================================
    // 12. OBSTACLE, TRAIN, COIN & POWERUP SPAWNER
    // =========================================================================
    _spawnTrain(laneIdx, zPos, forcedType, speedVal) {
      const b = BIOMES[this.activeBiomeIndex];
      const type = forcedType || b.preferredTrains[Math.floor(Math.random() * b.preferredTrains.length)];
      const pool = this.trainPool[type];
      if (!pool || pool.length === 0) return null;
      const mesh = pool.pop();
      mesh.position.set(LANES[laneIdx], 0, zPos);
      mesh.visible = true;
      const entry = {
        mesh,
        type,
        lane: laneIdx,
        speed: speedVal || 0,
        honked: false,
        isRamp: mesh.userData.isRamp,
        halfLenBack: mesh.userData.halfLenBack,
        halfLenFront: mesh.userData.halfLenFront,
        rampStartZ: mesh.userData.rampStartZ,
        rampEndZ: mesh.userData.rampEndZ
      };
      this.activeTrains.push(entry);
      return entry;
    }

    _spawnBarrier(laneIdx, zPos, kind) {
      const pool = this.barrierPool[kind];
      if (!pool || pool.length === 0) return null;
      const mesh = pool.pop();
      mesh.position.set(LANES[laneIdx], 0, zPos);
      mesh.visible = true;
      const entry = { mesh, kind, lane: laneIdx };
      this.activeBarriers.push(entry);
      return entry;
    }

    _spawnPowerup(laneIdx, yPos, zPos, kind) {
      const pool = this.powerupPool[kind];
      if (!pool || pool.length === 0) return null;
      const mesh = pool.pop();
      mesh.position.set(LANES[laneIdx], yPos, zPos);
      mesh.visible = true;
      const entry = { mesh, kind, lane: laneIdx, baseY: yPos };
      this.activePowerups.push(entry);
      return entry;
    }

    _spawnCoin(x, y, z) {
      for (let i = 0; i < this.coins.length; i++) {
        if (!this.coins[i].active) {
          this.coins[i].active = true;
          this.coins[i].x = x;
          this.coins[i].y = y;
          this.coins[i].z = z;
          return;
        }
      }
    }

    _spawnCoinLine(laneIdx, startZ, count, spacing, yHeight) {
      const x = LANES[laneIdx];
      for (let i = 0; i < count; i++) {
        this._spawnCoin(x, yHeight, startZ - i * spacing);
      }
    }

    _spawnCoinArc(laneIdx, centerZ, count, spacing, baseY, arcH) {
      const x = LANES[laneIdx];
      const half = (count - 1) * 0.5;
      for (let i = 0; i < count; i++) {
        const t = (i - half) / Math.max(1, half);
        const y = baseY + arcH * (1 - t * t);
        this._spawnCoin(x, y, centerZ - (i - half) * spacing);
      }
    }

    _spawnJetpackSkyCoins(startZ) {
      const lane = Math.floor(Math.random() * 3);
      for (let i = 0; i < 18; i++) {
        const l = i < 6 ? lane : (i < 12 ? (lane + 1) % 3 : (lane + 2) % 3);
        this._spawnCoin(LANES[l], 9.4, startZ - i * 3.0);
      }
    }

    _spawnBurst(x, y, z, hexColor, count) {
      let spawned = 0;
      for (let i = 0; i < this.particles.length && spawned < count; i++) {
        const p = this.particles[i];
        if (!p.active) {
          p.active = true;
          p.x = x;
          p.y = y;
          p.z = z;
          const a = Math.random() * Math.PI * 2;
          const spd = 2.6 + Math.random() * 5.8;
          p.vx = Math.cos(a) * spd;
          p.vy = 2.6 + Math.random() * 6.8;
          p.vz = Math.sin(a) * spd;
          p.life = 0;
          p.maxLife = 0.28 + Math.random() * 0.24;
          p.color.setHex(hexColor);
          spawned++;
        }
      }
    }

    _spawnPatternWave() {
      const z = this.nextSpawnZ;
      const b = BIOMES[this.activeBiomeIndex];
      const roll = Math.random();
      const nonRampTrains = b.preferredTrains.filter((t) => t !== 'ramp');
      const pickTrain = () => nonRampTrains[Math.floor(Math.random() * nonRampTrains.length)] || 'graffiti';

      if (roll < 0.30) {
        // Ramp train on one lane with safe climb, train on second, third lane completely OPEN
        const rampLane = Math.floor(Math.random() * 3);
        const secondLane = (rampLane + 1) % 3;
        // thirdLane is completely open
        this._spawnTrain(rampLane, z - 6, 'ramp', 0);
        this._spawnTrain(rampLane, z - 24, pickTrain(), 0);
        this._spawnCoinLine(rampLane, z - 2, 11, 2.6, TRAIN_HEIGHT + 1.05);
        this._spawnTrain(secondLane, z - 18, pickTrain(), 0);
        const openLane = (rampLane + 2) % 3;
        this._spawnCoinLine(openLane, z - 2, 8, 2.4, 1.05);
        this.nextSpawnZ = z - 52;
      } else if (roll < 0.60) {
        // One train lane, one jumpable hurdle lane, one completely clear runner lane
        const openLane = Math.floor(Math.random() * 3);
        const trainLane = (openLane + 1) % 3;
        const hurdleLane = (openLane + 2) % 3;
        this._spawnTrain(trainLane, z - 10, pickTrain(), 0);
        const bKind = Math.random() < 0.6 ? 'low' : 'high';
        this._spawnBarrier(hurdleLane, z - 6, bKind);
        if (bKind === 'low') {
          this._spawnCoinArc(hurdleLane, z - 6, 5, 2.0, 1.05, 2.2);
        } else {
          this._spawnCoinLine(hurdleLane, z - 1, 6, 2.2, 0.85);
        }
        // openLane is guaranteed safe and filled with coins
        this._spawnCoinLine(openLane, z - 2, 9, 2.2, 1.05);
        this.nextSpawnZ = z - 48;
      } else if (roll < 0.85) {
        // Gentle barrier arrangement: Low barrier, high barrier, and GUARANTEED OPEN third lane
        const lanesOrder = [0, 1, 2].sort(() => Math.random() - 0.5);
        this._spawnBarrier(lanesOrder[0], z, 'low');
        this._spawnCoinArc(lanesOrder[0], z, 5, 2.0, 1.05, 2.1);
        this._spawnBarrier(lanesOrder[1], z - 8, 'high');
        this._spawnCoinLine(lanesOrder[1], z - 8, 5, 2.2, 0.85);
        // Guaranteed open escape path on third lane
        this._spawnCoinLine(lanesOrder[2], z - 4, 8, 2.4, 1.05);
        this.nextSpawnZ = z - 48;
      } else {
        // Single train + wide open field with double coins
        const startLane = Math.random() < 0.5 ? 0 : 2;
        this._spawnTrain(startLane, z - 6, pickTrain(), 0);
        const coinLane = startLane === 0 ? 2 : 0;
        this._spawnCoinLine(coinLane, z - 2, 10, 2.4, 1.05);
        this._spawnCoinLine(1, z - 4, 6, 2.4, 1.05);
        this.nextSpawnZ = z - 48;
      }

      // Generous powerup distribution (45% chance per wave for easy, rewarding gameplay)
      if (Math.random() < 0.45) {
        const kinds = ['magnet', 'sneakers', 'multiplier', 'jetpack', 'hoverboard'];
        const chosen = kinds[Math.floor(Math.random() * kinds.length)];
        const pLane = Math.floor(Math.random() * 3);
        const onRoof = this.activeTrains.some((t) => t.lane === pLane && Math.abs(t.mesh.position.z - (z - 10)) < 12);
        this._spawnPowerup(pLane, onRoof ? TRAIN_HEIGHT + 1.2 : 1.35, z - 10, chosen);
      }
    }

    // =========================================================================
    // 13. COLLISION, STUMBLE & BIOME TRANSITION
    // =========================================================================
    _handleObstacleImpact(isSideBrush) {
      if (this.invulnTimer > 0 || this.powers.jetpack > 0) return;

      if (this.powers.hoverboard > 0) {
        this.powers.hoverboard = 0;
        this.player.hoverboard.visible = false;
        this.invulnTimer = 1.65;
        this._camShake = 0.55;
        this.sound.shieldBreak();
        this._spawnBurst(this.playerX, this.playerY + 1.2, 0, 0x38bdf8, 22);
        this._clearNearbyObstacles(26);
        if (this.cb.onToast) this.cb.onToast('BOARD SAVED YOU!');
        this._emitHud();
        return;
      }

      if (isSideBrush && this.stumbleTimer <= 0) {
        this.stumbleTimer = 4.6;
        this.invulnTimer = 0.45;
        this.guardOffset = 2.05;
        this._camShake = 0.36;
        this.sound.stumble();
        if (this.lane === 0) this.lane = 1;
        else if (this.lane === 2) this.lane = 1;
        this.targetX = LANES[this.lane];
        if (this.cb.onToast) this.cb.onToast('STUMBLED! RUN!');
        return;
      }

      this.mode = 'gameover';
      this._camShake = 0.72;
      this.sound.crash();
      this._spawnBurst(this.playerX, this.playerY + 1.0, 0, 0xef4444, 24);

      const finalScore = Math.floor(this.score);
      const isNewBest = finalScore > this.bestScore;
      if (isNewBest) {
        this.bestScore = finalScore;
        localStorage.setItem('grwt_best_score', String(this.bestScore));
      }
      this.bankCoins += this.runCoins;
      localStorage.setItem('grwt_bank_coins', String(this.bankCoins));

      if (this.cb.onGameOver) {
        this.cb.onGameOver({
          score: finalScore,
          bestScore: this.bestScore,
          coins: this.runCoins,
          bankCoins: this.bankCoins,
          distance: Math.floor(this.distance),
          isNewBest,
          stationName: BIOMES[this.activeBiomeIndex].name
        });
      }
      if (this.cb.onStateChange) this.cb.onStateChange('gameover');
    }

    _clearNearbyObstacles(radiusZ) {
      for (let i = this.activeTrains.length - 1; i >= 0; i--) {
        const t = this.activeTrains[i];
        if (Math.abs(t.mesh.position.z) < radiusZ) {
          t.mesh.visible = false;
          this.trainPool[t.type].push(t.mesh);
          this.activeTrains.splice(i, 1);
        }
      }
      for (let i = this.activeBarriers.length - 1; i >= 0; i--) {
        const b = this.activeBarriers[i];
        if (Math.abs(b.mesh.position.z) < radiusZ) {
          b.mesh.visible = false;
          this.barrierPool[b.kind].push(b.mesh);
          this.activeBarriers.splice(i, 1);
        }
      }
    }

    _triggerNextStationBiome() {
      const nextIdx = (this.activeBiomeIndex + 1) % BIOMES.length;
      const nextBiome = BIOMES[nextIdx];

      this.stationArches.forEach((st, i) => {
        if (i === nextIdx) {
          st.position.set(0, 0, -110);
          st.visible = true;
          this.activeStation = st;
        }
      });

      this.activeBiomeIndex = nextIdx;
      for (let bi = 0; bi < this.biomeChunks.length; bi++) {
        const show = bi === this.activeBiomeIndex;
        for (let ci = 0; ci < this.biomeChunks[bi].length; ci++) {
          this.biomeChunks[bi][ci].visible = show;
          this.biomeChunks[bi][ci].position.z = this.trackSegments[ci].position.z;
        }
      }

      this.sound.stationChime();
      if (this.cb.onStationChange) this.cb.onStationChange(nextBiome);
      if (this.cb.onToast) this.cb.onToast(`WORLD TOUR · ${nextBiome.name.toUpperCase()}`);
    }

    // =========================================================================
    // 14. MAIN SIMULATION & RENDER LOOP
    // =========================================================================
    _stepPlaying(dt, now) {
      const def = this.getRunnerDef();

      const jetBoost = this.powers.jetpack > 0 ? 1.45 : 1.0;
      const targetBaseSpeed = Math.min(this.maxSpeed, this.baseSpeed + this.distance * 0.003);
      this.speed = THREE.MathUtils.damp(this.speed, targetBaseSpeed * jetBoost, 4, dt);

      const moveDist = this.speed * dt;
      this.distance += moveDist;
      const mult = (this.powers.multiplier > 0 ? 2 : 1) * (def.scoreBonus || 1);
      this.score += moveDist * 2.4 * mult;

      // Signature Subway Surfers Gentle Sweeping Track S-Curves!
      this.curvePhase += dt * 0.19;
      WORLD_CURVE.uCurveX.value = Math.sin(this.curvePhase) * 0.0011;
      WORLD_CURVE.uCurveY.value = -0.00135;

      // Smooth biome sky/fog/light color transitions
      const b = BIOMES[this.activeBiomeIndex];
      const lerpAlpha = 1 - Math.exp(-2.2 * dt);
      this._colA.setHex(b.fogColor);
      this.scene.background.lerp(this._colA, lerpAlpha);
      this.scene.fog.color.lerp(this._colA, lerpAlpha);
      this.skyUniforms.topColor.value.lerp(this._colB.setHex(b.skyTop), lerpAlpha);
      this.skyUniforms.midColor.value.lerp(this._colB.setHex(b.skyMid), lerpAlpha);
      this.skyUniforms.bottomColor.value.lerp(this._colB.setHex(b.skyHorizon), lerpAlpha);
      this.sunLight.color.lerp(this._colB.setHex(b.sunColor), lerpAlpha);
      this.hemiLight.color.lerp(this._colB.setHex(b.hemiSky), lerpAlpha);
      this.hemiLight.groundColor.lerp(this._colB.setHex(b.hemiGround), lerpAlpha);
      if (this.cloudMat) this.cloudMat.color.lerp(this._colB.setHex(b.cloudColor || 0xffffff), lerpAlpha);

      // Gentle drifting clouds
      for (let i = 0; i < this.clouds.length; i++) {
        this.clouds[i].position.x += dt * (0.4 + (i % 3) * 0.25);
        if (this.clouds[i].position.x > 110) this.clouds[i].position.x = -110;
      }

      if (this.autoTour && this.distance >= this.nextStationDist) {
        this.nextStationDist += STATION_INTERVAL;
        this._triggerNextStationBiome();
      }

      if (this.inputQueue.length > 0) {
        const next = this.inputQueue[0];
        if (now > next.expires) {
          this.inputQueue.shift();
        } else if (this._tryExecuteAction(next.action)) {
          this.inputQueue.shift();
        }
      }

      if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
      if (this.stumbleTimer > 0) this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
      if (this.rolling) {
        this.rollTimer -= dt;
        if (this.rollTimer <= 0) this.rolling = false;
      }

      for (const key of ['magnet', 'jetpack', 'sneakers', 'multiplier', 'hoverboard']) {
        if (this.powers[key] > 0) {
          this.powers[key] = Math.max(0, this.powers[key] - dt);
          if (this.powers[key] === 0) {
            if (key === 'hoverboard') this.player.hoverboard.visible = false;
            if (key === 'jetpack') {
              this.player.jetpack.visible = false;
              this.invulnTimer = 1.4;
            }
          }
        }
      }

      const prevX = this.playerX;
      this.playerX = THREE.MathUtils.damp(this.playerX, this.targetX, 19, dt);
      const lateralVel = (this.playerX - prevX) / Math.max(0.001, dt);

      let floorY = 0;
      let supportingTrain = null;
      for (let i = 0; i < this.activeTrains.length; i++) {
        const t = this.activeTrains[i];
        const dx = Math.abs(this.playerX - LANES[t.lane]);
        if (dx < TRAIN_WIDTH * 0.48) {
          const tz = t.mesh.position.z;
          const backZ = tz - t.halfLenBack;
          const frontZ = tz + t.halfLenFront;
          if (0 >= backZ - 0.3 && 0 <= frontZ + 0.3) {
            if (t.isRamp && 0 >= tz + t.rampStartZ && 0 <= tz + t.rampEndZ) {
              const frac = 1 - (0 - (tz + t.rampStartZ)) / Math.max(0.1, t.rampEndZ - t.rampStartZ);
              const rampH = THREE.MathUtils.clamp(frac, 0, 1) * TRAIN_HEIGHT;
              if (rampH > floorY) {
                floorY = rampH;
                supportingTrain = t;
              }
            } else if (this.playerY >= TRAIN_HEIGHT - 0.78) {
              floorY = TRAIN_HEIGHT;
              supportingTrain = t;
            }
          }
        }
      }

      if (this.powers.jetpack > 0) {
        this.playerY = THREE.MathUtils.damp(this.playerY, 9.0, 6, dt);
        this.velY = 0;
        this.grounded = false;
        this.onTrain = false;
        if (Math.random() < 0.65) {
          this._spawnBurst(this.playerX, this.playerY + 0.35, 0.5, 0xf97316, 1);
        }
      } else {
        this.velY += GRAVITY * dt;
        this.playerY += this.velY * dt;
        if (this.playerY <= floorY) {
          this.playerY = floorY;
          this.velY = 0;
          this.grounded = true;
          this.onTrain = !!supportingTrain;
        } else {
          this.grounded = false;
          this.onTrain = false;
        }
      }

      for (let i = 0; i < VISIBLE_SEGMENTS; i++) {
        const seg = this.trackSegments[i];
        seg.position.z += moveDist;
        if (seg.position.z > 28) {
          seg.position.z -= VISIBLE_SEGMENTS * SEGMENT_LEN;
        }
        const ch = this.biomeChunks[this.activeBiomeIndex][i];
        ch.position.z = seg.position.z;
      }

      if (this.activeStation && this.activeStation.visible) {
        this.activeStation.position.z += moveDist;
        if (this.activeStation.position.z > 55) {
          this.activeStation.visible = false;
        }
      }

      this.nextSpawnZ += moveDist;
      while (this.nextSpawnZ > -165) {
        this._spawnPatternWave();
      }

      for (let i = this.activeTrains.length - 1; i >= 0; i--) {
        const t = this.activeTrains[i];
        t.mesh.position.z += moveDist + t.speed * dt;
        const tz = t.mesh.position.z;

        if (t.speed > 0 && !t.honked && tz > -42 && tz < -20) {
          t.honked = true;
          this.sound.trainHorn();
        }

        const dx = Math.abs(this.playerX - LANES[t.lane]);
        if (dx < TRAIN_WIDTH * 0.32 && this.powers.jetpack <= 0) {
          const backZ = tz - t.halfLenBack;
          const solidFrontZ = tz + (t.isRamp ? t.rampStartZ : t.halfLenFront);
          if (0 >= backZ + 0.6 && 0 <= solidFrontZ + 0.05 && this.playerY < TRAIN_HEIGHT - 0.95) {
            const isSideBrush = 0 < solidFrontZ - 1.2 && Math.abs(lateralVel) > 4.2;
            this._handleObstacleImpact(isSideBrush);
            if (this.mode !== 'playing') return;
          }
        }

        if (tz > 34) {
          t.mesh.visible = false;
          this.trainPool[t.type].push(t.mesh);
          this.activeTrains.splice(i, 1);
        }
      }

      for (let i = this.activeBarriers.length - 1; i >= 0; i--) {
        const bar = this.activeBarriers[i];
        bar.mesh.position.z += moveDist;
        const bz = bar.mesh.position.z;

        if (Math.abs(bz) < 0.42 && Math.abs(this.playerX - LANES[bar.lane]) < 0.75 && this.powers.jetpack <= 0) {
          let hit = false;
          if (bar.kind === 'low' && this.playerY < 0.60) hit = true;
          else if (bar.kind === 'high' && !this.rolling && this.playerY < 2.2 && this.playerY > 1.2) hit = true;
          else if (bar.kind === 'full' && this.playerY < 2.2) hit = true;

          if (hit) {
            this._handleObstacleImpact(false);
            if (this.mode !== 'playing') return;
          }
        }

        if (bz > 16) {
          bar.mesh.visible = false;
          this.barrierPool[bar.kind].push(bar.mesh);
          this.activeBarriers.splice(i, 1);
        }
      }

      for (let i = this.activePowerups.length - 1; i >= 0; i--) {
        const pw = this.activePowerups[i];
        pw.mesh.position.z += moveDist;
        pw.mesh.rotation.y += dt * 3.0;
        pw.mesh.position.y = pw.baseY + Math.sin(now * 0.005 + i) * 0.22;

        const dz = Math.abs(pw.mesh.position.z);
        const dx = Math.abs(pw.mesh.position.x - this.playerX);
        const dy = Math.abs(pw.mesh.position.y - (this.playerY + 1.0));
        if (dz < 1.4 && dx < 1.35 && dy < 1.65) {
          this._collectPowerup(pw.kind);
          pw.mesh.visible = false;
          this.powerupPool[pw.kind].push(pw.mesh);
          this.activePowerups.splice(i, 1);
          continue;
        }

        if (pw.mesh.position.z > 16) {
          pw.mesh.visible = false;
          this.powerupPool[pw.kind].push(pw.mesh);
          this.activePowerups.splice(i, 1);
        }
      }

      // Instanced Coins
      const hasMagnet = this.powers.magnet > 0;
      const spinAngle = now * 0.0048;
      for (let i = 0; i < this.coins.length; i++) {
        const c = this.coins[i];
        if (!c.active) {
          this._dummy.position.set(0, -100, 0);
          this._dummy.scale.set(0.001, 0.001, 0.001);
          this._dummy.updateMatrix();
          this.coinInstanced.setMatrixAt(i, this._dummy.matrix);
          continue;
        }

        c.z += moveDist;

        if (hasMagnet && c.z > -22 && c.z < 4) {
          c.x = THREE.MathUtils.damp(c.x, this.playerX, 14, dt);
          c.y = THREE.MathUtils.damp(c.y, this.playerY + 1.05, 14, dt);
          c.z = THREE.MathUtils.damp(c.z, 0, 12, dt);
        }

        const dx = Math.abs(c.x - this.playerX);
        const dy = Math.abs(c.y - (this.playerY + 0.95));
        const dz = Math.abs(c.z);
        if (dx < 1.18 && dy < 1.38 && dz < 1.28) {
          c.active = false;
          this.runCoins++;
          this.score += 10 * mult;
          this.sound.coin();
          this._spawnBurst(c.x, c.y, 0, 0xfacc15, 3);
          this._dummy.position.set(0, -100, 0);
          this._dummy.scale.set(0.001, 0.001, 0.001);
          this._dummy.updateMatrix();
          this.coinInstanced.setMatrixAt(i, this._dummy.matrix);
          continue;
        }

        if (c.z > 12) {
          c.active = false;
          this._dummy.position.set(0, -100, 0);
          this._dummy.scale.set(0.001, 0.001, 0.001);
          this._dummy.updateMatrix();
          this.coinInstanced.setMatrixAt(i, this._dummy.matrix);
          continue;
        }

        this._dummy.position.set(c.x, c.y + Math.sin(spinAngle + c.spinOffset) * 0.1, c.z);
        this._dummy.rotation.set(0, spinAngle + c.spinOffset, 0);
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        this.coinInstanced.setMatrixAt(i, this._dummy.matrix);
      }
      this.coinInstanced.instanceMatrix.needsUpdate = true;

      this._animateRunnerAndPursuers(dt, lateralVel, floorY);

      // Authentic Subway Surfers Low-Over-Shoulder Chase Camera
      const targetCamX = this.playerX * 0.65;
      const targetCamY = this.powers.jetpack > 0 ? 12.6 : 5.3 + this.playerY * 0.72;
      const targetCamZ = this.powers.jetpack > 0 ? 11.2 : 9.1;

      if (this._camShake > 0) this._camShake = Math.max(0, this._camShake - dt * 2.2);
      const shakeX = this._camShake > 0 ? (Math.random() - 0.5) * this._camShake * 0.65 : 0;
      const shakeY = this._camShake > 0 ? (Math.random() - 0.5) * this._camShake * 0.5 : 0;

      this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, targetCamX, 9.5, dt) + shakeX;
      this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, targetCamY, 8.5, dt) + shakeY;
      this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, targetCamZ, 6, dt);
      this.camera.lookAt(this.playerX * 0.45, 2.0 + this.playerY * 0.65, -14);

      const targetFov = 61 + Math.min(13, (this.speed - this.baseSpeed) * 0.4) + (this.powers.jetpack > 0 ? 6 : 0);
      if (Math.abs(this.camera.fov - targetFov) > 0.08) {
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 5, dt);
        this.camera.updateProjectionMatrix();
      }

      this._hudAccum += dt;
      if (this._hudAccum >= 0.065) {
        this._hudAccum = 0;
        this._emitHud();
      }
    }

    _collectPowerup(kind) {
      const def = this.getRunnerDef();
      this.sound.powerup();
      this._spawnBurst(this.playerX, this.playerY + 1.1, 0, 0xfacc15, 14);
      if (kind === 'magnet') {
        this.powers.magnet = 11 * (def.magnetBonus || 1);
        if (this.cb.onToast) this.cb.onToast('COIN MAGNET!');
      } else if (kind === 'sneakers') {
        this.powers.sneakers = 11;
        if (this.cb.onToast) this.cb.onToast('SUPER SNEAKERS!');
      } else if (kind === 'multiplier') {
        this.powers.multiplier = 12;
        if (this.cb.onToast) this.cb.onToast('2X MULTIPLIER!');
      } else if (kind === 'jetpack') {
        this.powers.jetpack = 7.5;
        this.player.jetpack.visible = true;
        this.rolling = false;
        this._spawnJetpackSkyCoins(-22);
        if (this.cb.onToast) this.cb.onToast('JETPACK BOOST!');
      }
      this._emitHud();
    }

    _animateRunnerAndPursuers(dt, lateralVel, floorY) {
      const p = this.player;
      p.root.position.set(this.playerX, this.playerY, 0);

      p.shadow.position.y = Math.max(0.04, floorY - this.playerY + 0.04);
      const heightAbove = Math.max(0, this.playerY - floorY);
      const shadowScale = Math.max(0.35, 1 - heightAbove * 0.08);
      p.shadow.scale.set(shadowScale, shadowScale, 1);

      p.rig.visible = this.invulnTimer <= 0 || Math.floor(this.invulnTimer * 18) % 2 === 0;

      const bank = THREE.MathUtils.clamp(-lateralVel * 0.025, -0.35, 0.35);
      p.rig.rotation.z = THREE.MathUtils.damp(p.rig.rotation.z, bank, 14, dt);

      if (this.powers.jetpack > 0) {
        p.rig.rotation.x = THREE.MathUtils.damp(p.rig.rotation.x, -0.6, 10, dt);
        p.rig.rotation.y = THREE.MathUtils.damp(p.rig.rotation.y, 0, 10, dt);
        p.rig.scale.y = THREE.MathUtils.damp(p.rig.scale.y, 1, 12, dt);
        p.leftLeg.rotation.x = 0.25;
        p.rightLeg.rotation.x = 0.45;
        p.leftArm.rotation.x = -0.35;
        p.rightArm.rotation.x = -0.35;
      } else if (this.powers.hoverboard > 0) {
        p.rig.rotation.y = THREE.MathUtils.damp(p.rig.rotation.y, 0.65, 12, dt);
        p.rig.rotation.x = THREE.MathUtils.damp(p.rig.rotation.x, this.rolling ? -0.65 : 0.05, 12, dt);
        p.rig.scale.y = THREE.MathUtils.damp(p.rig.scale.y, this.rolling ? 0.56 : 1, 14, dt);
        p.leftLeg.rotation.x = -0.18;
        p.rightLeg.rotation.x = 0.22;
        p.leftArm.rotation.z = 0.48;
        p.rightArm.rotation.z = -0.48;
        p.hoverboard.position.y = Math.sin(performance.now() * 0.012) * 0.06;
      } else if (this.rolling) {
        p.rig.rotation.y = THREE.MathUtils.damp(p.rig.rotation.y, 0, 14, dt);
        p.rig.scale.y = THREE.MathUtils.damp(p.rig.scale.y, 0.52, 18, dt);
        p.rig.rotation.x = THREE.MathUtils.damp(p.rig.rotation.x, -0.78, 16, dt);
        p.leftArm.rotation.z = 0;
        p.rightArm.rotation.z = 0;
      } else if (!this.grounded) {
        p.rig.rotation.y = THREE.MathUtils.damp(p.rig.rotation.y, 0, 12, dt);
        p.rig.scale.y = THREE.MathUtils.damp(p.rig.scale.y, 1, 14, dt);
        p.rig.rotation.x = THREE.MathUtils.damp(p.rig.rotation.x, -0.16, 10, dt);
        p.leftLeg.rotation.x = -0.68;
        p.rightLeg.rotation.x = 0.58;
        p.leftArm.rotation.x = 0.78;
        p.rightArm.rotation.x = -0.78;
        p.leftArm.rotation.z = 0;
        p.rightArm.rotation.z = 0;
      } else {
        this.runPhase += dt * (this.speed * 0.56);
        const s = Math.sin(this.runPhase);
        p.rig.rotation.y = THREE.MathUtils.damp(p.rig.rotation.y, 0, 14, dt);
        p.rig.scale.y = THREE.MathUtils.damp(p.rig.scale.y, 1, 14, dt);
        p.rig.rotation.x = THREE.MathUtils.damp(p.rig.rotation.x, -0.15, 10, dt);
        p.hips.position.y = 0.94 + Math.abs(s) * 0.11;
        p.leftLeg.rotation.x = s * 0.95;
        p.rightLeg.rotation.x = -s * 0.95;
        p.leftArm.rotation.x = -s * 0.88;
        p.rightArm.rotation.x = s * 0.88;
        p.leftArm.rotation.z = 0;
        p.rightArm.rotation.z = 0;
      }

      // Chasing Inspector + Bounding Guard Dog!
      const targetGuardZ = this.stumbleTimer > 0 ? 2.05 : 8.8;
      this.guardOffset = THREE.MathUtils.damp(this.guardOffset, targetGuardZ, 1.9, dt);
      const showChase = this.guardOffset < 7.8 && this.powers.jetpack <= 0;
      this.guard.root.visible = showChase;
      this.dog.root.visible = showChase;

      if (showChase) {
        this.guard.root.position.x = THREE.MathUtils.damp(this.guard.root.position.x, this.playerX - 0.35, 7, dt);
        this.guard.root.position.y = THREE.MathUtils.damp(this.guard.root.position.y, Math.min(this.playerY, TRAIN_HEIGHT), 7, dt);
        this.guard.root.position.z = this.guardOffset;
        const gs = Math.sin(this.runPhase * 1.05 + 1.1);
        this.guard.leftLeg.rotation.x = gs * 0.85;
        this.guard.rightLeg.rotation.x = -gs * 0.85;
        this.guard.leftArm.rotation.x = -gs * 0.8;
        this.guard.rightArm.rotation.x = gs * 0.8;

        // Guard Dog bounding alongside Inspector!
        this.dog.root.position.x = THREE.MathUtils.damp(this.dog.root.position.x, this.playerX + 0.85, 8.5, dt);
        this.dog.root.position.y = this.guard.root.position.y + Math.abs(Math.sin(this.runPhase * 1.4)) * 0.22;
        this.dog.root.position.z = this.guardOffset - 0.35;
        const ds = Math.sin(this.runPhase * 1.4);
        this.dog.legs[0].rotation.x = ds * 0.8;
        this.dog.legs[1].rotation.x = ds * 0.8;
        this.dog.legs[2].rotation.x = -ds * 0.8;
        this.dog.legs[3].rotation.x = -ds * 0.8;
        this.dog.tail.rotation.z = Math.sin(this.runPhase * 2.5) * 0.45;
      }
    }

    _stepParticles(dt) {
      let any = false;
      for (let i = 0; i < this.particles.length; i++) {
        const pt = this.particles[i];
        if (!pt.active) {
          this._dummy.position.set(0, -100, 0);
          this._dummy.scale.set(0.001, 0.001, 0.001);
          this._dummy.updateMatrix();
          this.particleInstanced.setMatrixAt(i, this._dummy.matrix);
          continue;
        }
        any = true;
        pt.life += dt;
        if (pt.life >= pt.maxLife) {
          pt.active = false;
          this._dummy.position.set(0, -100, 0);
          this._dummy.scale.set(0.001, 0.001, 0.001);
          this._dummy.updateMatrix();
          this.particleInstanced.setMatrixAt(i, this._dummy.matrix);
          continue;
        }
        pt.vy -= 18 * dt;
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.z += pt.vz * dt;
        const sc = 1 - pt.life / pt.maxLife;
        this._dummy.position.set(pt.x, pt.y, pt.z);
        this._dummy.rotation.set(pt.life * 8, pt.life * 6, 0);
        this._dummy.scale.set(sc, sc, sc);
        this._dummy.updateMatrix();
        this.particleInstanced.setMatrixAt(i, this._dummy.matrix);
        if (this.particleInstanced.setColorAt) {
          this.particleInstanced.setColorAt(i, pt.color);
        }
      }
      if (any || this.mode === 'playing') {
        this.particleInstanced.instanceMatrix.needsUpdate = true;
        if (this.particleInstanced.instanceColor) {
          this.particleInstanced.instanceColor.needsUpdate = true;
        }
      }
    }

    _stepMenuCamera(now) {
      const t = now * 0.00055;
      WORLD_CURVE.uCurveX.value = 0.00045;
      WORLD_CURVE.uCurveY.value = -0.0012;

      this.camera.position.set(Math.sin(t) * 2.4, 3.3 + Math.sin(t * 1.4) * 0.25, 6.1);
      this.camera.lookAt(0, 1.8, -8);

      const breathe = Math.sin(now * 0.004);
      this.player.hips.position.y = 0.94 + breathe * 0.035;
      // Shake spray-paint can playfully in idle!
      this.player.rightArm.rotation.x = -0.65 + Math.sin(now * 0.012) * 0.22;
      this.player.leftArm.rotation.x = breathe * 0.1;
      this.player.leftLeg.rotation.x = 0;
      this.player.rightLeg.rotation.x = 0;
      this.player.rig.rotation.set(0, Math.sin(t * 0.8) * 0.24, 0);
      this.player.rig.scale.set(1, 1, 1);

      // Guard dog wagging tail in background
      this.dog.tail.rotation.z = Math.sin(now * 0.014) * 0.5;
    }

    _emitHud() {
      if (!this.cb.onHudUpdate) return;
      const def = this.getRunnerDef();
      this.cb.onHudUpdate({
        score: Math.floor(this.score),
        coins: this.runCoins,
        distance: Math.floor(this.distance),
        speedKmh: Math.round(this.speed * 2.4),
        multiplier: Math.round(((this.powers.multiplier > 0 ? 2 : 1) * (def.scoreBonus || 1)) * 10) / 10,
        hoverboards: this.hoverboards,
        station: BIOMES[this.activeBiomeIndex],
        powers: { ...this.powers }
      });
    }

    _afterDraw(cb) {
      const gl = this.renderer.getContext();
      if (gl && typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (this.disposed) return;
          const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (status === gl.UNSIGNALED) {
            this.frameId = global.setTimeout(poll, 6);
          } else {
            if (sync) gl.deleteSync(sync);
            this.frameId = global.setTimeout(cb, 70);
          }
        };
        this.frameId = global.setTimeout(poll, 6);
      } else {
        this.frameId = global.setTimeout(cb, 80);
      }
    }

    _startLoop() {
      this._setupMenuShowcase();
      this.lastTime = performance.now();

      const tick = () => {
        if (this.disposed) return;
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
        this.lastTime = now;

        if (this.mode === 'playing') {
          this._stepPlaying(dt, now);
          this._stepParticles(dt);
        } else if (this.mode === 'menu') {
          this._stepMenuCamera(now);
        } else if (this.mode === 'gameover') {
          this._stepParticles(dt);
        }

        this.renderer.render(this.scene, this.camera);

        if (this.isSoftwareGl) {
          this._afterDraw(tick);
        } else {
          this.frameId = requestAnimationFrame(tick);
        }
      };

      if (this.isSoftwareGl) {
        this._afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    }

    _bindResizeAndContext() {
      this._onResize = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this._applyQualitySettings();
      };
      window.addEventListener('resize', this._onResize, { passive: true });

      this.canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        if (this.mode === 'playing') this.pause();
        if (this.cb.onContextLost) this.cb.onContextLost();
      });
      this.canvas.addEventListener('webglcontextrestored', () => {
        this._applyQualitySettings();
      });
    }

    dispose() {
      this.disposed = true;
      cancelAnimationFrame(this.frameId);
      clearTimeout(this.frameId);
      window.removeEventListener('resize', this._onResize);
      if (this.renderer) this.renderer.dispose();
    }
  }

  global.SubwayArcade = {
    BIOMES,
    RUNNERS,
    SubwayWorldEngine
  };
})(window);
