import { audioAvailable, sfxDestination, sharedAudioContext, unlockAudio } from "./audio";
import { safeGet, safeSet } from "./storage";

const STORAGE_KEY = "congcard:sound-muted";
const muteListeners = new Set<() => void>();

export function isSoundMuted(): boolean {
  if (typeof window === "undefined") return true;
  return safeGet(STORAGE_KEY) === "1";
}

export function setSoundMuted(muted: boolean): void {
  if (typeof window === "undefined") return;
  safeSet(STORAGE_KEY, muted ? "1" : "0");
  for (const listener of muteListeners) {
    listener();
  }
}

export function onSoundMuteChange(listener: () => void): () => void {
  muteListeners.add(listener);
  return () => {
    muteListeners.delete(listener);
  };
}

export function unlockSound(): void {
  if (typeof window === "undefined" || isSoundMuted()) return;
  unlockAudio();
}

export const rand = (min: number, max: number) => min + Math.random() * (max - min);
export const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;

export interface ToneOptions {
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  detune?: number;
  sweepTo?: number;
  lp?: number;
  attack?: number;
  trackCancel?: Set<() => void>;
}

/** Musical tone with attack/decay envelope, optional detune, and lowpass shaping for harmonic waveforms. */
export function tone(ctx: AudioContext, start: number, opts: ToneOptions): void {
  const { freq, dur, type = "sine", gain = 0.25, detune = 0, sweepTo, lp = 6000, attack = 0.008, trackCancel } = opts;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (sweepTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), start + dur);
  if (detune) osc.detune.value = detune;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

  // Pure sine waves have no overtones; skip allocating a BiquadFilterNode when well below cutoff.
  const maxFreq = sweepTo ? Math.max(freq, sweepTo) : freq;
  if (type === "sine" && maxFreq < lp * 0.85) {
    osc.connect(g);
  } else {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = lp;
    osc.connect(filter);
    filter.connect(g);
  }
  g.connect(sfxDestination());
  osc.start(start);
  osc.stop(start + dur + 0.03);

  if (trackCancel) {
    const cancel = () => {
      osc.stop();
      osc.disconnect();
      g.disconnect();
    };
    trackCancel.add(cancel);
    osc.addEventListener?.("ended", () => trackCancel.delete(cancel), { once: true });
  }
}

const noiseBufferCache = new WeakMap<AudioContext, AudioBuffer>();

function sharedNoiseBuffer(ctx: AudioContext): AudioBuffer {
  let buf = noiseBufferCache.get(ctx);
  if (buf) return buf;
  const frames = Math.max(1, Math.floor(ctx.sampleRate));
  buf = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
  noiseBufferCache.set(ctx, buf);
  return buf;
}

/** Short percussive noise burst (clap/snare-like). */
export function noise(ctx: AudioContext, start: number, opts: { dur: number; gain?: number; lp?: number; hp?: number; output?: AudioNode }): void {
  const { dur, gain = 0.3, lp = 6000, hp = 200 } = opts;
  const buf = sharedNoiseBuffer(ctx);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = dur > 1;
  const hpF = ctx.createBiquadFilter();
  hpF.type = "highpass";
  hpF.frequency.value = hp;
  const lpF = ctx.createBiquadFilter();
  lpF.type = "lowpass";
  lpF.frequency.value = lp;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(gain, start + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  src.connect(hpF);
  hpF.connect(lpF);
  lpF.connect(g);
  g.connect(opts.output ?? sfxDestination());
  const maxOffset = Math.max(0, buf.duration - Math.min(dur, buf.duration));
  src.start(start, maxOffset > 0 ? Math.random() * maxOffset : 0, dur + 0.02);
}

export function renderUiSound(name: "uiHover" | "uiClick", ctx: AudioContext, t: number): void {
  if (name === "uiHover") {
    const root = pick([1480, 1568, 1660, 1760]);
    tone(ctx, t, { freq: root, dur: 0.06, type: "sine", gain: rand(0.045, 0.07), lp: 7000, attack: 0.003 });
    tone(ctx, t + 0.008, { freq: root * 1.5, dur: 0.05, type: "triangle", gain: rand(0.02, 0.035), lp: 8000 });
    return;
  }
  noise(ctx, t, { dur: 0.025, gain: rand(0.18, 0.24), hp: 3200, lp: 9000 });
  const root = pick([880, 988, 1046, 1175]);
  tone(ctx, t + 0.005, { freq: root, dur: 0.09, type: "triangle", gain: rand(0.14, 0.18), lp: 5500, attack: 0.003 });
  tone(ctx, t + 0.012, { freq: root * 2, dur: 0.16, type: "sine", gain: rand(0.06, 0.09), lp: 7500 });
}

export function playUiSound(name: "uiHover" | "uiClick"): void {
  if (typeof window === "undefined" || isSoundMuted() || !audioAvailable()) return;
  const ctx = sharedAudioContext();
  unlockAudio();
  renderUiSound(name, ctx, ctx.currentTime + 0.005);
}
