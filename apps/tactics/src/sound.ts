/**
 * Lightweight procedural Web Audio synthesizer for Skyline Tactics: zero external
 * audio assets, crisp tactile feedback for rig actions, pushes, splashes,
 * topples, and round outcomes. Gracefully no-ops in headless/unsupported contexts.
 */

const MUTE_KEY = "pixelworld.tactics.mute";

class SoundEngine {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private muted: boolean;

  constructor() {
    let m = false;
    try {
      m = localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      // storage unavailable
    }
    this.muted = m;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  toggle(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? "1" : "0");
    } catch {
      // ignore
    }
    if (!this.muted) this.select();
    return this.muted;
  }

  private ac(): AudioContext | null {
    if (this.muted || typeof window === "undefined") return null;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.ctx ??= new Ctor();
      if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
      return this.ctx;
    } catch {
      return null;
    }
  }

  private noiseBuf(ctx: AudioContext): AudioBuffer {
    if (this.noise && this.noise.sampleRate === ctx.sampleRate) return this.noise;
    const len = Math.floor(ctx.sampleRate * 0.6);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return (this.noise = buf);
  }

  private tone(freq: number, endFreq: number, ms: number, gain: number, type: OscillatorType = "triangle", delay = 0): void {
    const ctx = this.ac();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const dur = ms / 1000;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.012, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private burst(ms: number, gain: number, freq: number, q = 1, endFreq?: number, delay = 0): void {
    const ctx = this.ac();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const dur = ms / 1000;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(freq, t0);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + dur);
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.015, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  select(): void {
    this.tone(420, 620, 65, 0.08, "triangle");
  }

  cancel(): void {
    this.tone(360, 220, 70, 0.06, "triangle");
  }

  move(leap = false): void {
    if (leap) {
      this.tone(180, 440, 180, 0.08, "sine");
      this.tone(240, 120, 120, 0.07, "triangle", 0.16);
    } else {
      this.tone(170, 230, 65, 0.05, "triangle");
    }
  }

  strike(kind: "melee" | "shot" | "lob" | "hoist" | "evacuate" | "charge", douses = false): void {
    if (kind === "evacuate") {
      this.tone(520, 520, 100, 0.08, "sine");
      this.tone(780, 780, 150, 0.08, "sine", 0.08);
      return;
    }
    if (kind === "hoist") {
      this.tone(220, 540, 240, 0.07, "sawtooth");
      return;
    }
    if (douses) {
      this.burst(220, 0.14, 1600, 1.2, 600);
      this.tone(320, 180, 140, 0.05, "sine");
      return;
    }
    if (kind === "lob") {
      this.tone(480, 210, 220, 0.08, "sine");
      this.burst(180, 0.14, 420, 0.8, 120, 0.14);
      return;
    }
    if (kind === "shot") {
      this.tone(640, 220, 110, 0.08, "square");
      this.burst(90, 0.1, 1400, 1.5, 500);
      return;
    }
    // melee or charge
    this.tone(160, 55, 140, 0.14, "sawtooth");
    this.burst(110, 0.16, 480, 0.9, 140);
  }

  push(): void {
    this.burst(95, 0.1, 700, 1.2, 260);
  }

  bump(): void {
    this.tone(240, 95, 95, 0.12, "square");
    this.burst(80, 0.14, 900, 1.8, 300);
  }

  hit(): void {
    this.tone(190, 70, 120, 0.11, "sawtooth");
    this.burst(90, 0.12, 620, 1.1, 180);
  }

  drown(): void {
    this.tone(340, 110, 160, 0.08, "sine");
    this.burst(260, 0.16, 1200, 0.9, 320, 0.05);
  }

  fall(): void {
    this.tone(460, 130, 190, 0.08, "sine");
  }

  collapse(topple = false): void {
    this.tone(110, 32, topple ? 480 : 320, topple ? 0.18 : 0.14, "sawtooth");
    this.burst(topple ? 520 : 340, topple ? 0.22 : 0.16, 280, 0.7, 70);
  }

  arrive(): void {
    this.tone(540, 130, 260, 0.09, "triangle");
    this.burst(140, 0.12, 500, 1, 160, 0.2);
  }

  blocked(): void {
    this.tone(320, 480, 110, 0.09, "triangle");
  }

  outcome(held: boolean): void {
    if (held) {
      this.tone(440, 440, 120, 0.09, "triangle", 0);
      this.tone(554, 554, 120, 0.09, "triangle", 0.1);
      this.tone(659, 659, 240, 0.1, "triangle", 0.2);
    } else {
      this.tone(330, 311, 160, 0.08, "triangle", 0);
      this.tone(294, 220, 280, 0.09, "triangle", 0.15);
    }
  }
}

export const sound = new SoundEngine();
