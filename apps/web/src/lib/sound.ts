import { CHAOS_BUST_RESULT_SETTLE_MS, CHAOS_BUST_VFX_MS, type UiEvent } from "./events";
import { audioAvailable, getSfxVolume, onSfxVolumeChange, sfxDestination, sharedAudioContext, unlockAudio } from "./audio";
import { duckMusic } from "./music";
import { safeGet, safeSet } from "./storage";

export type SoundName =
  | "turn"
  | "turnAlert"
  | "oneWindow"
  | "oneCalled"
  | "catch"
  | "wild"
  | "stack"
  | "matchChain"
  | "batchFinale"
  | "drawTick"
  | "dealTick"
  | "shuffle"
  | "shuffleSettle"
  | "flipSweep"
  | "flipImpact"
  | "flipLight"
  | "flipDark"
  | "opening"
  | "dealComplete"
  | "penalty"
  | "skip"
  | "reverse"
  | "chaosBust"
  | "win"
  | "lose"
  | "jumpIn"
  | "uiHover"
  | "uiClick"
  | "memeFlashbang"
  | "memeThrowup"
  | "memeSteal"
  | "memeFavor"
  | "memeFavorOpen"
  | "memePeek"
  | "memeVote"
  | "memeChaos"
  | "memeTimeskip"
  | "memeMirror"
  | "memePandemic"
  | "memeMagnet"
  | "memeJackpot"
  | "memeRoulette"
  | "memeNuke"
  | "memeNukeDeath"
  | "memeMime"
  | "memeStealExecute"
  | "memeFavorExecute"
  | "memeNukeCountdown"
  | "chaosThrowupCharge"
  | "chaosThrowupImpact"
  | "chaosThrowupCard"
  | "chaosStealCharge"
  | "chaosStealLock"
  | "chaosStealImpact"
  | "chaosFavorCharge"
  | "chaosFavorOpen"
  | "chaosFavorImpact"
  | "chaosPeekPrelude"
  | "chaosPeekReveal"
  | "chaosPeekClose"
  | "chaosTimeCharge"
  | "chaosTimeStep"
  | "chaosTimeReturn"
  | "chaosFlashbangCharge"
  | "chaosFlashbangImpact"
  | "chaosFlashbangSwap"
  | "chaosNukeArm"
  | "chaosNukeCountdownBed"
  | "chaosNukeDetonate"
  | "chaosNukeFinal";

const STORAGE_KEY = "congcard:sound-muted";
export const TURN_ALERT_SOUND: SoundName = "turnAlert";

const SOUND_CLIPS: Partial<Record<SoundName, string>> = {
  memeThrowup: "/audio/gag-cat.mp3",
  memeSteal: "/audio/muehehehe-cat-initiate.mp3",
  memeStealExecute: "/audio/muehehehe-cat-execute.mp3",
  memeFlashbang: "/audio/flashbang-cat-sfx-merged.mp3",
  memeFavor: "/audio/awowo-cat-initiate.mp3",
  memeFavorOpen: "/audio/awowo-cat-open.mp3",
  memeFavorExecute: "/audio/awowo-cat-execute.mp3",
  memePeek: "/audio/acumalaka-frog.mp3",
  memeTimeskip: "/audio/timeskip-cat.mp3",
  memeNuke: "/audio/nuke-cat-initiate.mp3",
  memeNukeCountdown: "/audio/nuke-cat-countdown.mp3"
};

const CLIP_GAIN: Partial<Record<SoundName, number>> = {
  memeSteal: 1.12,
  memeNuke: 1.12
};

const CLIP_PLAYBACK_RATE: Partial<Record<SoundName, number>> = {
  memeFlashbang: 1.08
};

const DUCK_EVENT_TYPES = new Set<UiEvent["type"]>([
  "penalty",
  "drawResult",
  "skip",
  "reverse",
  "colorChange",
  "stack",
  "deflect",
  "handSwap",
  "handRotate",
  "jumpIn",
  "calledOne",
  "chaosBust",
  "roundWon",
  "roundLost"
]);

const DRAMATIC_CHAOS_KINDS = new Set(["throwup", "steal", "favor", "peek", "timeskip", "flashbang", "nuke"]);

type ActiveClip = {
  audio: HTMLAudioElement;
  baseVolume: number;
};

const activeClips = new Set<ActiveClip>();

function effectiveClipVolume(baseVolume: number): number {
  return isSoundMuted() ? 0 : Math.min(1, baseVolume * getSfxVolume());
}

function syncActiveClipVolumes(): void {
  for (const clip of activeClips) {
    clip.audio.volume = effectiveClipVolume(clip.baseVolume);
  }
}

onSfxVolumeChange(syncActiveClipVolumes);

function playClip(name: SoundName, startsInMs: number, level: number): boolean {
  const src = SOUND_CLIPS[name];
  if (!src || typeof Audio === "undefined") return false;

  const audio = new Audio(src);
  const clipGain = CLIP_GAIN[name] ?? 1;
  const clip: ActiveClip = {
    audio,
    baseVolume: Math.min(1, (0.58 + (Math.max(1, level) - 1) * 0.06) * clipGain)
  };
  audio.volume = effectiveClipVolume(clip.baseVolume);
  audio.playbackRate = CLIP_PLAYBACK_RATE[name] ?? 1;
  audio.preservesPitch = true;
  activeClips.add(clip);
  const cleanup = () => activeClips.delete(clip);
  audio.addEventListener("ended", cleanup, { once: true });
  audio.addEventListener("error", cleanup, { once: true });
  const play = () => {
    void audio.play().catch(cleanup);
  };

  if (startsInMs > 0) {
    window.setTimeout(play, startsInMs);
  } else {
    play();
  }
  return true;
}

export function isSoundMuted(): boolean {
  if (typeof window === "undefined") return true;
  return safeGet(STORAGE_KEY) === "1";
}

export function setSoundMuted(muted: boolean): void {
  if (typeof window === "undefined") return;
  safeSet(STORAGE_KEY, muted ? "1" : "0");
  syncActiveClipVolumes();
}

export function unlockSound(): void {
  if (typeof window === "undefined" || isSoundMuted()) return;
  unlockAudio();
}

// Bell-style idle-turn alert. Playback still needs a prior user gesture.
export function playTurnAlert(): void {
  if (typeof window === "undefined" || isSoundMuted() || !audioAvailable()) return;
  const ctx = sharedAudioContext();
  unlockAudio();
  const t0 = ctx.currentTime + 0.005;
  render(TURN_ALERT_SOUND, ctx, t0, 1);
}

export function soundForEvent(event: UiEvent): SoundName | null {
  switch (event.type) {
    case "yourTurn": return "turn";
    case "penalty": return "penalty";
    case "drawResult": return "penalty";
    case "skip": return "skip";
    case "reverse": return "reverse";
    case "chaosBust": return "chaosBust";
    case "colorChange": return "wild";
    case "stack": return "stack";
    case "matchChain": return "matchChain";
    case "calledOne": return "oneCalled";
    case "catchWindow": return event.self ? "oneWindow" : "catch";
    case "roundWon": return "win";
    case "roundLost": return "lose";
    case "jumpIn": return "jumpIn";
    case "deflect": return "reverse";
    case "handSwap":
    case "handRotate": return "chaosFlashbangSwap";
    default: return null;
  }
}
export function playUiEventSounds(events: UiEvent[], clockOffset = 0): void {
  const serverNow = Date.now() + clockOffset;
  const bustEvent = events.find((event): event is Extract<UiEvent, { type: "chaosBust" }> => event.type === "chaosBust");
  const roundResultStartsAt = bustEvent
    ? Math.max(bustEvent.resolvesAt ?? 0, (bustEvent.startsAt ?? serverNow) + CHAOS_BUST_VFX_MS) + CHAOS_BUST_RESULT_SETTLE_MS
    : undefined;

  for (const event of events) {
    if (event.type === "chaos") {
      const startsInMs = event.startsAt ? Math.max(0, event.startsAt - serverNow) : 0;
      playChaosEventSounds(event, startsInMs);
      if (event.phase !== "chooseTarget" && event.phase !== "chooseCard") {
        const duration = event.startsAt && event.resolvesAt
          ? Math.max(1_200, event.resolvesAt - event.startsAt + 180)
          : event.kind === "nuke" ? 2_200 : 1_200;
        duckMusic(startsInMs, duration, event.kind === "timeskip" ? 0.24 : 0.3);
      }
      continue;
    }
    const sound = soundForEvent(event);
    if (!sound) continue;
    const serverStart = (event.type === "roundWon" || event.type === "roundLost") && roundResultStartsAt
      ? roundResultStartsAt
      : event.type === "catchWindow"
        ? event.opensAt
        : event.startsAt;
    const startsInMs = serverStart ? Math.max(0, serverStart - serverNow) : 0;
    const level = event.type === "stack" || event.type === "matchChain"
      ? event.level
      : event.type === "skip" || event.type === "reverse" || event.type === "colorChange"
        ? event.level ?? 1
        : event.type === "chaosBust"
          ? Math.min(8, Math.max(1, event.count - 24))
          : 1;
    playSoundAt(sound, startsInMs, level);
    if (DUCK_EVENT_TYPES.has(event.type)) {
      duckMusic(
        startsInMs,
        event.type === "chaosBust" ? CHAOS_BUST_VFX_MS : event.type === "roundWon" || event.type === "roundLost" ? 1_600 : event.type === "jumpIn" ? 520 : 760
      );
    }
  }
}

export interface ChaosSoundCue {
  sound: SoundName;
  offsetMs: number;
  level: number;
}

export function chaosSoundTimeline(event: Extract<UiEvent, { type: "chaos" }>): ChaosSoundCue[] {
  const cues: ChaosSoundCue[] = [];
  const at = (sound: SoundName, offsetMs = 0, level = 1) => cues.push({ sound, offsetMs, level });
  if (event.kind === "throwup" && event.phase === "sequence") {
    at("opening");
    at("chaosThrowupCharge");
    at("memeThrowup", 650);
    at("chaosThrowupImpact", 880);
    for (let index = 0; index < Math.min(24, event.amount ?? 0); index += 1) {
      at("chaosThrowupCard", 1_100 + index * 90, Math.min(8, index + 1));
    }
    return cues;
  }

  if (event.kind === "steal") {
    if (event.phase === "opening") {
      if (event.targetIds?.length) {
        at("chaosStealLock");
      } else {
        at("opening");
        at("chaosStealCharge");
        at("memeSteal", 650);
      }
    } else if (event.phase === "sequence") {
      at("chaosStealImpact");
      at("memeStealExecute", 120);
    }
    return cues;
  }

  if (event.kind === "favor") {
    if (event.phase === "opening") {
      if (event.targetIds?.length) {
        at("chaosFavorOpen");
        at("memeFavorOpen", 150);
      } else {
        at("opening");
        at("chaosFavorCharge");
        at("memeFavor", 650);
      }
    } else if (event.phase === "sequence") {
      at("chaosFavorImpact");
      at("memeFavorExecute", 120);
    }
    return cues;
  }

  if (event.kind === "peek") {
    if (event.phase === "opening") {
      at("opening");
      at("chaosPeekPrelude");
    } else if (event.phase === "reveal") {
      at("chaosPeekReveal");
      at("memePeek");
      at("chaosPeekClose", 4_100);
    }
    return cues;
  }

  if (event.kind === "timeskip") {
    if (event.phase === "opening") {
      at("batchFinale");
      at("chaosTimeCharge");
      at("memeTimeskip", 650);
    } else if (event.phase === "autoplay") {
      for (let index = 0; index < (event.targetIds?.length ?? 0); index += 1) {
        at("chaosTimeStep", index * 1_000, Math.min(8, index + 1));
      }
    } else if (event.phase === "sequence") {
      at("chaosTimeReturn");
    }
    return cues;
  }

  if (event.kind === "flashbang" && event.phase === "sequence") {
    at("opening");
    at("chaosFlashbangCharge");
    at("memeFlashbang", 400);
    at("chaosFlashbangImpact", 400);
    at("chaosFlashbangSwap", 4_050);
    return cues;
  }

  if (event.kind === "nuke") {
    if (event.phase === "opening") {
      at("batchFinale");
      at("chaosNukeArm");
      at("memeNuke");
    } else if (event.phase === "countdown") {
      at("memeNukeCountdown");
      at("chaosNukeCountdownBed");
    } else if (event.phase === "detonating") {
      at("memeNukeDeath");
      at("chaosNukeDetonate");
      at("chaosNukeFinal", 1_900);
    }
    return cues;
  }

  return cues;
}

function playChaosEventSounds(event: Extract<UiEvent, { type: "chaos" }>, startsInMs: number): void {
  const at = (sound: SoundName, offsetMs = 0, level = 1) => playSoundAt(sound, startsInMs + offsetMs, level);

  const dramaticTimeline = chaosSoundTimeline(event);
  if (dramaticTimeline.length > 0 || DRAMATIC_CHAOS_KINDS.has(event.kind)) {
    for (const cue of dramaticTimeline) {
      at(cue.sound, cue.offsetMs, cue.level);
    }
    return;
  }

  at(event.kind === "nuke" ? "batchFinale" : "opening");
}

function playSoundAt(name: SoundName, startsInMs: number, level = 1): void {
  if (typeof window === "undefined" || isSoundMuted() || !audioAvailable()) return;
  if (playClip(name, startsInMs, level)) return;
  const ctx = sharedAudioContext();
  unlockAudio();
  const t = ctx.currentTime + Math.max(0.005, startsInMs / 1000);
  render(name, ctx, t, level);
}
export function playSound(name: SoundName, level = 1): void {
  if (typeof window === "undefined" || isSoundMuted() || !audioAvailable()) return;
  if (playClip(name, 0, level)) return;
  const ctx = sharedAudioContext();
  unlockAudio();
  const t0 = ctx.currentTime + 0.005;
  render(name, ctx, t0, level);
}

function pitchedLevel(level: number): { level: number; ratio: number } {
  const capped = Math.min(8, Math.max(1, Math.round(level)));
  return { level: capped, ratio: 2 ** (((capped - 1) * 2) / 12) };
}

function dest(): AudioNode {
  return sfxDestination();
}

/** A musical "tone" with attack/decay envelope, optional detune layer, and lowpass shaping. */
function tone(
  ctx: AudioContext,
  start: number,
  opts: {
    freq: number;
    dur: number;
    type?: OscillatorType;
    gain?: number;
    detune?: number;
    sweepTo?: number;
    lp?: number;
    attack?: number;
  }
): void {
  const { freq, dur, type = "sine", gain = 0.25, detune = 0, sweepTo, lp = 6000, attack = 0.008 } = opts;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = lp;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (sweepTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), start + dur);
  if (detune) osc.detune.value = detune;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(filter);
  filter.connect(g);
  g.connect(dest());
  osc.start(start);
  osc.stop(start + dur + 0.03);
}

const noiseBufferCache = new WeakMap<AudioContext, AudioBuffer>();

function sharedNoiseBuffer(ctx: AudioContext): AudioBuffer {
  let buf = noiseBufferCache.get(ctx);
  if (buf) return buf;
  const frames = Math.max(1, Math.floor(ctx.sampleRate));
  buf = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frames; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBufferCache.set(ctx, buf);
  return buf;
}

/** Short percussive noise burst (clap/snare-like). */
function noise(
  ctx: AudioContext,
  start: number,
  opts: { dur: number; gain?: number; lp?: number; hp?: number }
): void {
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
  g.connect(dest());
  const maxOffset = Math.max(0, buf.duration - Math.min(dur, buf.duration));
  src.start(start, maxOffset > 0 ? Math.random() * maxOffset : 0, dur + 0.02);
}

function echoTone(
  ctx: AudioContext,
  start: number,
  opts: Parameters<typeof tone>[2],
  repeats = 3,
  delay = 0.11,
  decay = 0.52
): void {
  for (let index = 0; index < repeats; index += 1) {
    tone(ctx, start + index * delay, {
      ...opts,
      gain: (opts.gain ?? 0.25) * decay ** index
    });
  }
}

// Small helpers for tasteful per-event variation. We keep musical intent intact
// (same chord shape, same envelope feel) and only nudge cents/timing/volume so
// repeated triggers don't feel like a soundboard.
const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];

// Declarative synth steps for deterministic cues (preserves exact tone/noise/echo parameters).
type ToneStep = readonly ["t", number, number, number, OscillatorType, number, number?, number?, number?, number?];
type NoiseStep = readonly ["n", number, number, number, number, number];
type EchoStep = readonly ["e", number, number, number, OscillatorType, number, number, number, number, number, number?];
type SoundStep = ToneStep | NoiseStep | EchoStep;

const STATIC_RECIPES: Partial<Record<SoundName, readonly SoundStep[]>> = {
  turnAlert: [
    ["t", 0, 988, 0.16, "triangle", 0.24, 7200, undefined, 0.004],
    ["t", 0.12, 1318, 0.18, "triangle", 0.26, 7600, undefined, 0.004],
    ["t", 0.28, 1760, 0.46, "sine", 0.16, 8200, undefined, 0.006],
    ["t", 0.28, 880, 0.42, "triangle", 0.09, 5200, undefined, 0.006],
    ["n", 0.04, 0.06, 0.08, 3200, 9500]
  ],
  oneWindow: [
    ["t", 0, 880, 0.09, "triangle", 0.22],
    ["t", 0.07, 1108, 0.09, "triangle", 0.22],
    ["t", 0.14, 1318, 0.16, "triangle", 0.26],
    ["t", 0.14, 1318, 0.16, "sine", 0.12, undefined, undefined, undefined, 8]
  ],
  oneCalled: [
    ["t", 0, 523, 0.08, "square", 0.18, 2400],
    ["t", 0.06, 784, 0.12, "square", 0.2, 2800],
    ["t", 0.16, 1046, 0.28, "triangle", 0.22, 5000],
    ["t", 0.16, 2093, 0.28, "sine", 0.07]
  ],
  shuffleSettle: [
    ["n", 0, 0.12, 0.22, 180, 2200],
    ["t", 0, 150, 0.2, "triangle", 0.2, 1500, 95],
    ["t", 0.05, 659, 0.28, "sine", 0.1, 5600]
  ],
  flipSweep: [
    ["n", 0, 0.24, 0.14, 900, 7600],
    ["n", 0.07, 0.16, 0.07, 1600, 8600]
  ],
  opening: [
    ["t", 0, 392, 0.12, "triangle", 0.16, 4400],
    ["t", 0.1, 587, 0.24, "sine", 0.18, 6200],
    ["n", 0.08, 0.06, 0.09, 2200, 8200]
  ],
  dealComplete: [
    ["t", 0, 523, 0.3, "triangle", 0.14, 6000],
    ["t", 0.07, 659, 0.3, "triangle", 0.14, 6000],
    ["t", 0.14, 784, 0.3, "triangle", 0.14, 6000],
    ["t", 0.14, 1046, 0.42, "sine", 0.1, 7600]
  ],
  jumpIn: [
    ["n", 0, 0.03, 0.12, 3000, 9000],
    ["t", 0.002, 740, 0.07, "triangle", 0.14, 5600],
    ["t", 0.03, 988, 0.09, "square", 0.18, 3600, 740],
    ["t", 0.08, 1480, 0.14, "sine", 0.07, 8200]
  ],
  lose: [
    ["t", 0, 392, 0.2, "triangle", 0.15, 3200],
    ["t", 0.13, 330, 0.24, "triangle", 0.13, 2800],
    ["t", 0.28, 247, 0.42, "sine", 0.15, 2100, 220],
    ["n", 0.12, 0.16, 0.06, 280, 1200]
  ],
  chaosFlashbangCharge: [
    ["t", 0, 86, 0.4, "sine", 0.1, 480, 220, 0.012],
    ["t", 0.02, 340, 0.37, "sawtooth", 0.052, 3200, 2180, 0.01],
    ["n", 0.1, 0.28, 0.04, 1200, 8400]
  ],
  chaosFlashbangImpact: [
    ["n", 0, 0.34, 0.14, 60, 8500],
    ["t", 0, 72, 0.82, "sine", 0.14, 260, 31, 0.003],
    ["e", 0.08, 2900, 0.22, "sine", 0.035, 7800, 4, 0.19, 0.46]
  ],
  chaosFlashbangSwap: [
    ["n", 0, 0.28, 0.07, 420, 6800],
    ["t", 0, 392, 0.36, "triangle", 0.045, 5800, undefined, 0.004],
    ["t", 0.045, 523, 0.36, "triangle", 0.045, 5800, undefined, 0.004],
    ["t", 0.09, 659, 0.36, "triangle", 0.045, 5800, undefined, 0.004],
    ["t", 0.135, 988, 0.36, "triangle", 0.045, 5800, undefined, 0.004]
  ],
  chaosNukeArm: [
    ["t", 0, 38, 3.05, "sine", 0.075, 180, 56, 0.08],
    ["t", 0.12, 92, 2.8, "sawtooth", 0.035, 1100, 410, 0.08],
    ["t", 0.35, 520, 0.12, "square", 0.035, 2900, undefined, 0.003],
    ["t", 1.05, 610, 0.12, "square", 0.035, 2900, undefined, 0.003],
    ["t", 1.68, 700, 0.12, "square", 0.035, 2900, undefined, 0.003],
    ["t", 2.2, 790, 0.12, "square", 0.035, 2900, undefined, 0.003]
  ],
  chaosNukeCountdownBed: [
    ["t", 0, 34, 39.9, "sine", 0.022, 150, 46, 0.3],
    ["t", 30, 58, 9.8, "sawtooth", 0.02, 420, 128, 0.18]
  ],
  chaosNukeDetonate: [
    ["n", 0, 0.58, 0.18, 45, 9000],
    ["t", 0, 54, 1.5, "sine", 0.18, 190, 24, 0.002],
    ["t", 0.04, 180, 0.72, "sawtooth", 0.055, 780, 42, 0.003]
  ],
  chaosNukeFinal: [
    ["n", 0, 0.26, 0.12, 90, 4200],
    ["t", 0, 82, 0.78, "sine", 0.16, 230, 28, 0.003],
    ["e", 0.08, 740, 0.16, "triangle", 0.045, 4800, 3, 0.14, 0.42]
  ],
  chaosThrowupCharge: [
    ["t", 0, 170, 0.72, "sawtooth", 0.12, 1100, 52, 0.018],
    ["t", 0.08, 82, 0.92, "sine", 0.16, 260, 34, 0.025],
    ["n", 0.2, 0.5, 0.08, 90, 720]
  ],
  chaosThrowupImpact: [
    ["n", 0, 0.38, 0.22, 55, 1800],
    ["t", 0, 96, 0.55, "sine", 0.2, 300, 35, 0.004],
    ["t", 0.03, 240, 0.32, "square", 0.08, 950, 72, 0.004]
  ],
  chaosStealCharge: [
    ["t", 0, 58, 2.8, "sine", 0.11, 220, 42, 0.05],
    ["t", 0.15, 130, 2.45, "sawtooth", 0.075, 1700, 620, 0.04],
    ["e", 0.42, 1460, 0.18, "triangle", 0.07, 6200, 4, 0.24, 0.55, -8]
  ],
  chaosStealLock: [
    ["n", 0, 0.12, 0.14, 1800, 9000],
    ["e", 0.02, 1180, 0.14, "square", 0.11, 4200, 3, 0.12, 0.5],
    ["t", 0.22, 380, 0.48, "sawtooth", 0.08, 1400, 105]
  ],
  chaosStealImpact: [
    ["n", 0, 0.11, 0.18, 900, 9200],
    ["n", 0.065, 0.11, 0.15, 1600, 9200],
    ["n", 0.13, 0.11, 0.12, 2300, 9200],
    ["t", 0.04, 118, 0.7, "sine", 0.18, 320, 38, 0.004],
    ["e", 0.22, 780, 0.22, "triangle", 0.08, 4600, 4, 0.16, 0.48]
  ],
  chaosFavorCharge: [
    ["t", 0, 220, 0.52, "sine", 0.07, 5200, 275, 0.02],
    ["t", 0.13, 330, 0.52, "sine", 0.07, 5200, 412.5, 0.02],
    ["t", 0.26, 440, 0.52, "sine", 0.07, 5200, 550, 0.02],
    ["t", 0.39, 660, 0.52, "sine", 0.07, 5200, 825, 0.02],
    ["t", 0.08, 72, 1.45, "sine", 0.11, 260, 48, 0.025]
  ],
  chaosFavorOpen: [
    ["e", 0, 523, 0.3, "triangle", 0.07, 7200, 2, 0.16, 0.42],
    ["e", 0.08, 659, 0.3, "triangle", 0.07, 7200, 2, 0.16, 0.42],
    ["e", 0.16, 784, 0.3, "triangle", 0.07, 7200, 2, 0.16, 0.42],
    ["e", 0.24, 1046, 0.3, "triangle", 0.07, 7200, 2, 0.16, 0.42],
    ["e", 0.32, 1318, 0.3, "triangle", 0.07, 7200, 2, 0.16, 0.42],
    ["t", 0.35, 64, 1.1, "sine", 0.09, 240, 46, 0.02]
  ],
  chaosFavorImpact: [
    ["n", 0, 0.18, 0.13, 300, 5200],
    ["t", 0, 392, 0.62, "triangle", 0.075, 6500, undefined, 0.006],
    ["t", 0.045, 523, 0.62, "sine", 0.075, 6500, undefined, 0.006],
    ["t", 0.09, 659, 0.62, "sine", 0.075, 6500, undefined, 0.006],
    ["t", 0.135, 988, 0.62, "sine", 0.075, 6500, undefined, 0.006],
    ["t", 0, 92, 0.64, "sine", 0.15, 320, 46, 0.004]
  ],
  chaosPeekPrelude: [
    ["t", 0, 72, 0.62, "sine", 0.13, 900, 360, 0.025],
    ["n", 0.04, 0.52, 0.09, 260, 4200],
    ["e", 0.26, 1760, 0.13, "sine", 0.055, 8200, 3, 0.11, 0.5]
  ],
  chaosPeekReveal: [
    ["n", 0, 0.16, 0.18, 1300, 10500],
    ["t", 0, 54, 1.15, "sine", 0.17, 240, 29, 0.004],
    ["e", 0.18, 880, 0.3, "triangle", 0.06, 7600, 3, 0.17, 0.45],
    ["e", 0.26, 1175, 0.3, "triangle", 0.06, 7600, 3, 0.17, 0.45],
    ["e", 0.34, 1568, 0.3, "triangle", 0.06, 7600, 3, 0.17, 0.45]
  ],
  chaosPeekClose: [
    ["n", 0, 0.09, 0.2, 1800, 10000],
    ["t", 0, 980, 0.35, "sawtooth", 0.08, 2600, 120, 0.002],
    ["t", 0.04, 74, 0.5, "sine", 0.14, 250, 34, 0.004]
  ],
  chaosTimeReturn: [
    ["n", 0, 0.34, 0.18, 250, 7600],
    ["t", 0, 1400, 0.5, "sawtooth", 0.08, 3200, 96, 0.004],
    ["t", 0.18, 392, 0.48, "triangle", 0.075, 6200],
    ["t", 0.235, 523, 0.48, "triangle", 0.075, 6200],
    ["t", 0.29, 659, 0.48, "triangle", 0.075, 6200],
    ["t", 0.345, 784, 0.48, "triangle", 0.075, 6200],
    ["t", 0.16, 62, 0.75, "sine", 0.17, 240, 31, 0.004]
  ],
  memeFlashbang: [
    ["n", 0, 0.35, 0.5, 200, 12000],
    ["n", 0.08, 0.2, 0.3, 2000, 8000],
    ["t", 0, 2000, 0.25, "sawtooth", 0.1, 3000, 300],
    ["t", 0.02, 3500, 0.15, "square", 0.06, 4000, 500, undefined, -20]
  ],
  memeThrowup: [
    ["t", 0, 200, 0.2, "square", 0.12, 1200, 80],
    ["t", 0.1, 180, 0.2, "square", 0.12, 1200, 80],
    ["t", 0.2, 160, 0.2, "square", 0.12, 1200, 80],
    ["t", 0.3, 140, 0.2, "square", 0.12, 1200, 80],
    ["n", 0.15, 0.25, 0.18, 100, 800]
  ],
  memeSteal: [
    ["t", 0, 400, 0.08, "square", 0.14, 2000],
    ["t", 0.07, 500, 0.08, "square", 0.16, 2200],
    ["t", 0.14, 600, 0.08, "square", 0.18, 2400],
    ["t", 0.21, 800, 0.14, "triangle", 0.12, 5000],
    ["n", 0.05, 0.04, 0.08, 3000, 9000],
    ["n", 0.18, 0.04, 0.08, 3000, 9000]
  ],
  memeFavor: [
    ["t", 0, 500, 0.18, "triangle", 0.12, 4000, 750],
    ["t", 0.12, 750, 0.16, "sine", 0.1, 3000, 400],
    ["t", 0.22, 600, 0.18, "triangle", 0.12, 4000, 900],
    ["t", 0.34, 900, 0.16, "sine", 0.1, 3000, 480],
    ["t", 0.4, 700, 0.25, "sine", 0.08, 3500, 400]
  ],
  memePeek: [
    ["n", 0, 0.06, 0.15, 1500, 7000],
    ["t", 0.01, 260, 0.12, "square", 0.16, 1800],
    ["t", 0.08, 320, 0.1, "square", 0.14, 2000],
    ["t", 0.16, 220, 0.2, "triangle", 0.08, 1500],
    ["t", 0.2, 180, 0.25, "sine", 0.06, 1200]
  ],
  memeVote: [
    ["t", 0, 400, 0.05, "square", 0.08, 3000],
    ["t", 0.06, 480, 0.05, "square", 0.08, 3000],
    ["t", 0.12, 560, 0.05, "square", 0.08, 3000],
    ["t", 0.18, 640, 0.05, "square", 0.08, 3000],
    ["t", 0.24, 720, 0.05, "square", 0.08, 3000],
    ["t", 0.35, 600, 0.18, "triangle", 0.14, 4000]
  ],
  memeTimeskip: [
    ["t", 0, 600, 0.06, "triangle", 0.1, 4000],
    ["t", 0.08, 500, 0.06, "triangle", 0.1, 4000],
    ["t", 0.16, 400, 0.06, "triangle", 0.1, 4000],
    ["t", 0.24, 300, 0.06, "triangle", 0.1, 4000],
    ["t", 0.4, 1200, 0.15, "sine", 0.08, 5000]
  ],
  memeMirror: [
    ["t", 0, 300, 0.06, "sine", 0.1, 3000],
    ["t", 0.05, 300, 0.06, "sine", 0.08, 3000, undefined, undefined, -10],
    ["t", 0.1, 300, 0.06, "sine", 0.06, 3000, undefined, undefined, 10],
    ["t", 0.2, 600, 0.12, "triangle", 0.1, 4000],
    ["n", 0.15, 0.08, 0.06, 3000, 10000]
  ],
  memePandemic: [
    ["n", 0, 0.2, 0.15, 200, 3000],
    ["t", 0, 250, 0.1, "square", 0.08, 1500],
    ["t", 0.15, 220, 0.1, "square", 0.08, 1500],
    ["t", 0.3, 190, 0.1, "square", 0.08, 1500]
  ],
  memeMagnet: [
    ["t", 0, 150, 0.3, "sawtooth", 0.08, 2000, 600],
    ["t", 0.15, 200, 0.2, "sine", 0.06, 3000, 500],
    ["t", 0.35, 800, 0.08, "triangle", 0.12, 4000]
  ],
  memeJackpot: [
    ["t", 0, 300, 0.05, "square", 0.1, 3500],
    ["t", 0.07, 380, 0.05, "square", 0.1, 3500],
    ["t", 0.14, 460, 0.05, "square", 0.1, 3500],
    ["t", 0.21, 540, 0.05, "square", 0.1, 3500],
    ["t", 0.28, 620, 0.05, "square", 0.1, 3500],
    ["t", 0.35, 700, 0.05, "square", 0.1, 3500],
    ["t", 0.5, 900, 0.2, "sine", 0.14, 5000]
  ],
  memeRoulette: [
    ["t", 0, 200, 0.04, "square", 0.06, 2000],
    ["t", 0.06, 320, 0.04, "square", 0.06, 2000],
    ["t", 0.12, 440, 0.04, "square", 0.06, 2000],
    ["t", 0.18, 560, 0.04, "square", 0.06, 2000],
    ["t", 0.24, 300, 0.12, "triangle", 0.1, 3000]
  ],
  memeNuke: [
    ["n", 0, 0.4, 0.35, 50, 12000],
    ["t", 0, 40, 0.5, "sine", 0.2, 200],
    ["t", 0.1, 60, 0.3, "sawtooth", 0.08, 500],
    ["t", 0.4, 2000, 0.1, "sine", 0.06, 8000]
  ],
  memeNukeDeath: [
    ["t", 0, 988, 0.12, "square", 0.16, 2600, undefined, 0.002],
    ["t", 0.075, 740, 0.12, "square", 0.146, 2600, undefined, 0.002],
    ["t", 0.15, 554, 0.12, "square", 0.132, 2600, undefined, 0.002],
    ["t", 0.225, 415, 0.12, "square", 0.118, 2600, undefined, 0.002],
    ["t", 0.3, 311, 0.12, "square", 0.104, 2600, undefined, 0.002],
    ["t", 0.375, 233, 0.12, "square", 0.09, 2600, undefined, 0.002],
    ["n", 0.34, 0.12, 0.08, 800, 3200],
    ["t", 0.42, 123, 0.28, "square", 0.12, 1400, 82, 0.003]
  ],
  memeMime: [
    ["t", 0, 500, 0.1, "triangle", 0.06, 3000],
    ["t", 0.1, 550, 0.1, "triangle", 0.05, 3000],
    ["t", 0.2, 600, 0.15, "sine", 0.08, 4000],
    ["n", 0.18, 0.06, 0.05, 2000, 6000]
  ]
};

function playRecipe(ctx: AudioContext, t: number, steps: readonly SoundStep[]): void {
  for (const step of steps) {
    if (step[0] === "t") {
      tone(ctx, t + step[1], {
        freq: step[2],
        dur: step[3],
        type: step[4],
        gain: step[5],
        ...(step[6] !== undefined ? { lp: step[6] } : {}),
        ...(step[7] !== undefined ? { sweepTo: step[7] } : {}),
        ...(step[8] !== undefined ? { attack: step[8] } : {}),
        ...(step[9] !== undefined ? { detune: step[9] } : {})
      });
    } else if (step[0] === "n") {
      noise(ctx, t + step[1], { dur: step[2], gain: step[3], hp: step[4], lp: step[5] });
    } else {
      echoTone(
        ctx,
        t + step[1],
        {
          freq: step[2],
          dur: step[3],
          type: step[4],
          gain: step[5],
          lp: step[6],
          ...(step[10] !== undefined ? { detune: step[10] } : {})
        },
        step[7],
        step[8],
        step[9]
      );
    }
  }
}

function render(name: SoundName, ctx: AudioContext, t: number, level = 1): void {
  const recipe = STATIC_RECIPES[name];
  if (recipe) {
    playRecipe(ctx, t, recipe);
    return;
  }

  switch (name) {
    case "turn": {
      const motifs: Array<[number, number]> = [[523.25, 659.25], [587.33, 739.99], [493.88, 622.25]];
      const [a, b] = pick(motifs);
      const cents = rand(-6, 6);
      const vol = rand(0.2, 0.26);
      tone(ctx, t, { freq: a, dur: 0.18, type: "sine", gain: vol, lp: 4000, detune: cents });
      tone(ctx, t + rand(0.07, 0.09), { freq: b, dur: 0.22, type: "sine", gain: vol, lp: 4000, detune: cents });
      tone(ctx, t + 0.08, { freq: b * 2, dur: 0.22, type: "sine", gain: rand(0.05, 0.08), lp: 6000 });
      if (Math.random() < 0.5) {
        tone(ctx, t + rand(0.1, 0.16), { freq: b * 3, dur: 0.14, type: "triangle", gain: 0.04, lp: 7000 });
      }
      break;
    }
    case "catch": {
      const crack = Math.random() < 0.5;
      noise(ctx, t, { dur: rand(0.07, 0.11), gain: rand(0.36, 0.48), hp: crack ? 1600 : 900, lp: crack ? 8000 : 5500 });
      tone(ctx, t + 0.02, { freq: rand(400, 500), dur: 0.18, type: "sawtooth", gain: rand(0.2, 0.26), sweepTo: rand(150, 210), lp: 1800 });
      tone(ctx, t + rand(0.16, 0.2), { freq: rand(200, 240), dur: 0.18, type: "square", gain: rand(0.14, 0.18), lp: 1400 });
      if (Math.random() < 0.4) {
        tone(ctx, t + 0.32, { freq: rand(700, 900), dur: 0.07, type: "triangle", gain: 0.1, lp: 3500 });
      }
      break;
    }
    case "wild": {
      const transpose = pitchedLevel(level).ratio;
      const scale = pick([[392, 523, 659, 784], [440, 554, 659, 880], [349, 466, 587, 698], [493, 622, 740, 988]]).slice();
      if (Math.random() < 0.35) scale.reverse();
      const step = rand(0.045, 0.06);
      scale.forEach((f, i) => {
        tone(ctx, t + i * step, { freq: f * transpose * (1 + rand(-0.003, 0.003)), dur: 0.16, type: "sine", gain: rand(0.15, 0.2), lp: 5000 });
      });
      const tail = scale[scale.length - 1] * transpose * (Math.random() < 0.5 ? 2 : 3);
      tone(ctx, t + 0.2, { freq: tail, dur: rand(0.34, 0.46), type: "triangle", gain: rand(0.06, 0.1), lp: 6000 });
      break;
    }
    case "stack": {
      const { level: pitchLevel, ratio } = pitchedLevel(level);
      const root = 392 * ratio;
      const gain = 0.15 + pitchLevel * 0.025;
      tone(ctx, t, { freq: root, dur: 0.09, type: "square", gain, lp: 2600 });
      tone(ctx, t + 0.06, { freq: root * 1.5, dur: 0.11, type: "triangle", gain: gain + 0.02, lp: 4200 });
      tone(ctx, t + 0.13, { freq: root * 2, dur: 0.16, type: "sine", gain: gain * 0.75, lp: 6000 });
      noise(ctx, t + 0.015, { dur: 0.06, gain: 0.12 + pitchLevel * 0.025, hp: 1500 + pitchLevel * 250, lp: 8000 });
      break;
    }
    case "drawTick": {
      const { level: pitchLevel, ratio } = pitchedLevel(level);
      const root = 523 * ratio;
      tone(ctx, t, { freq: root, dur: 0.055, type: "triangle", gain: 0.12 + pitchLevel * 0.018, lp: 5200 });
      tone(ctx, t + 0.04, { freq: root * 1.5, dur: 0.08, type: "sine", gain: 0.07 + pitchLevel * 0.012, lp: 6500 });
      noise(ctx, t, { dur: 0.035, gain: 0.045 + pitchLevel * 0.01, hp: 2600, lp: 9000 });
      break;
    }
    case "dealTick": {
      const { level: pitchLevel, ratio } = pitchedLevel(level);
      tone(ctx, t, { freq: 392 * ratio, dur: 0.065, type: "triangle", gain: 0.1 + pitchLevel * 0.012, lp: 4600 });
      noise(ctx, t, { dur: 0.028, gain: 0.04, hp: 1800, lp: 7200 });
      break;
    }
    case "shuffle": {
      for (let index = 0; index < 12; index += 1) {
        noise(ctx, t + index * 0.12, { dur: 0.085, gain: 0.12 + index * 0.006, hp: 700 + index * 110, lp: 6200 });
        tone(ctx, t + index * 0.12, { freq: 170 + index * 28, dur: 0.075, type: "triangle", gain: 0.06, lp: 2100 });
      }
      break;
    }
    case "flipImpact": {
      const { ratio } = pitchedLevel(level);
      noise(ctx, t, { dur: 0.1, gain: 0.2, hp: 180, lp: 3600 });
      tone(ctx, t, { freq: 146.83 * ratio, dur: 0.24, type: "sine", gain: 0.14, lp: 1500 });
      break;
    }
    case "flipLight":
    case "flipDark": {
      const { ratio } = pitchedLevel(level);
      const isLight = name === "flipLight";
      const notes = isLight ? [293.66, 329.63, 369.99, 392, 440, 587.33] : [440, 392, 349.23, 329.63, 293.66, 220];
      notes.forEach((freq, index) => {
        tone(ctx, t + index * (isLight ? 0.07 : 0.075), {
          freq: freq * ratio,
          dur: (isLight ? 0.22 : 0.23) + index * (isLight ? 0.018 : 0.02),
          type: "triangle",
          gain: 0.09,
          lp: isLight ? 7600 : 3000,
          attack: 0.004
        });
      });
      tone(ctx, t + (isLight ? 0.35 : 0.37), {
        freq: (isLight ? 1174.66 : 146.83) * ratio,
        dur: isLight ? 0.38 : 0.42,
        type: "sine",
        gain: 0.065,
        lp: isLight ? 8600 : 1900,
        attack: 0.005
      });
      break;
    }
    case "matchChain": {
      const { level: pitchLevel, ratio } = pitchedLevel(level);
      const root = 440 * ratio;
      const gain = 0.13 + pitchLevel * 0.025;
      tone(ctx, t, { freq: root, dur: 0.07, type: "triangle", gain, lp: 4200 });
      tone(ctx, t + 0.055, { freq: root * 1.5, dur: 0.09, type: "square", gain: gain * 0.78, lp: 3000 });
      tone(ctx, t + 0.12, { freq: root * 2, dur: 0.13, type: "sine", gain: gain * 0.6, lp: 6200 });
      noise(ctx, t + 0.01, { dur: 0.045, gain: 0.08 + pitchLevel * 0.015, hp: 2200 + pitchLevel * 260, lp: 8500 });
      break;
    }
    case "batchFinale": {
      const { level: size, ratio } = pitchedLevel(level);
      const root = 523.25 * ratio;
      const grand = 0.18 + size * 0.02;
      const run = [root * 0.5, root * 0.63, root * 0.75, root];
      run.forEach((freq, i) => {
        tone(ctx, t + i * 0.05, { freq, dur: 0.12, type: "triangle", gain: 0.14 + i * 0.02, lp: 6000, attack: 0.004 });
      });
      const chordStart = t + run.length * 0.05;
      [root, root * 1.25, root * 1.5, root * 2].forEach((freq, i) => {
        tone(ctx, chordStart, { freq, dur: 0.55 + i * 0.05, type: "triangle", gain: grand * (1 - i * 0.12), lp: 7500, detune: rand(-5, 5), attack: 0.006 });
      });
      if (size >= 3) {
        tone(ctx, chordStart, { freq: root * 0.5, dur: 0.6, type: "sine", gain: grand * 0.5, lp: 3000 });
      }
      tone(ctx, chordStart + 0.06, { freq: root * 3, dur: 0.5, type: "sine", gain: 0.07 + size * 0.008, lp: 9000 });
      tone(ctx, chordStart + 0.12, { freq: root * 4, dur: 0.4, type: "sine", gain: 0.05, lp: 9500 });
      noise(ctx, t, { dur: 0.1, gain: 0.08, hp: 3000, lp: 9000 });
      noise(ctx, chordStart, { dur: 0.22, gain: 0.1 + size * 0.01, hp: 2400, lp: 9500 });
      break;
    }
    case "chaosBust": {
      const intensity = Math.min(8, Math.max(1, Math.round(level)));
      const impact = t + 1.08;
      tone(ctx, t, { freq: 64, dur: 1.08, type: "sawtooth", gain: 0.12, sweepTo: 760, lp: 2400, attack: 0.025 });
      tone(ctx, t + 0.04, { freq: 122, dur: 1.02, type: "triangle", gain: 0.09, sweepTo: 1_680, lp: 5200, attack: 0.018 });
      tone(ctx, t + 0.28, { freq: 246, dur: 0.72, type: "square", gain: 0.045, sweepTo: 2_260, lp: 6100, attack: 0.012 });
      noise(ctx, t + 0.46, { dur: 0.58, gain: 0.055, hp: 900, lp: 8_800 });
      [0.2, 0.46, 0.7, 0.9].forEach((offset, index) => {
        tone(ctx, t + offset, { freq: 420 + index * 210, dur: 0.09, type: "square", gain: 0.05 + index * 0.006, lp: 4_600, attack: 0.002 });
      });
      noise(ctx, impact, { dur: 0.82, gain: 0.5 + intensity * 0.012, hp: 28, lp: 8_600 });
      noise(ctx, impact + 0.005, { dur: 0.2, gain: 0.4, hp: 2_200, lp: 11_500 });
      tone(ctx, impact, { freq: 98 + intensity * 2, dur: 1.54, type: "sine", gain: 0.38, sweepTo: 24, lp: 340, attack: 0.003 });
      tone(ctx, impact, { freq: 210, dur: 0.88, type: "sawtooth", gain: 0.2, sweepTo: 38, lp: 1_100, attack: 0.003 });
      noise(ctx, impact + 0.62, { dur: 0.54, gain: 0.3, hp: 38, lp: 2_200 });
      tone(ctx, impact + 0.62, { freq: 74, dur: 1.06, type: "sine", gain: 0.26, sweepTo: 28, lp: 280, attack: 0.004 });
      noise(ctx, impact + 1.34, { dur: 0.46, gain: 0.19, hp: 55, lp: 1_600 });
      tone(ctx, impact + 1.34, { freq: 52, dur: 1.82, type: "sine", gain: 0.13, sweepTo: 20, lp: 190, attack: 0.018 });
      [1568, 1318, 988, 784].forEach((freq, index) => {
        tone(ctx, impact + 0.92 + index * 0.11, {
          freq,
          dur: 0.3 + index * 0.08,
          type: index % 2 === 0 ? "triangle" : "sine",
          gain: 0.075 - index * 0.009,
          lp: 7200,
          detune: index % 2 === 0 ? 7 : -7,
          attack: 0.004
        });
      });
      break;
    }
    case "penalty": {
      const deep = Math.random() < 0.5;
      noise(ctx, t, { dur: rand(0.16, 0.22), gain: rand(0.45, 0.55), hp: 50, lp: deep ? 700 : 950 });
      const root = deep ? rand(95, 115) : rand(120, 140);
      tone(ctx, t, { freq: root, dur: 0.28, type: "sawtooth", gain: rand(0.28, 0.34), sweepTo: root * 0.5, lp: 700 });
      tone(ctx, t + rand(0.04, 0.07), { freq: root * 0.66, dur: 0.32, type: "square", gain: rand(0.16, 0.2), lp: 600 });
      if (Math.random() < 0.35) {
        tone(ctx, t + 0.02, { freq: rand(180, 240), dur: 0.18, type: "square", gain: 0.08, lp: 1800, detune: 14 });
      }
      break;
    }
    case "skip": {
      const root = 660 * pitchedLevel(level).ratio;
      noise(ctx, t, { dur: 0.06, gain: 0.38, hp: 2500, lp: 9000 });
      tone(ctx, t + 0.01, { freq: root, dur: 0.1, type: "square", gain: 0.18, sweepTo: root / 3, lp: 2200 });
      break;
    }
    case "reverse": {
      const { ratio } = pitchedLevel(level);
      const high = 880 * ratio;
      const low = 330 * ratio;
      tone(ctx, t, { freq: high, dur: 0.18, type: "triangle", gain: 0.18, sweepTo: low, lp: 3500 });
      tone(ctx, t + 0.16, { freq: low, dur: 0.22, type: "triangle", gain: 0.2, sweepTo: high * 1.125, lp: 4500 });
      noise(ctx, t + 0.04, { dur: 0.18, gain: 0.12, hp: 600, lp: 3500 });
      break;
    }
    case "win": {
      const root = pick([523.25, 587.33, 659.25]);
      noise(ctx, t + 0.02, { dur: 0.12, gain: 0.1, hp: 3200, lp: 9000 });
      [root, root * 1.25, root * 1.5, root * 2].forEach((freq, index) => {
        tone(ctx, t + index * 0.08, { freq, dur: 0.28 + index * 0.04, type: "triangle", gain: 0.16, lp: 7000, detune: rand(-4, 4) });
      });
      tone(ctx, t + 0.2, { freq: root * 3, dur: 0.45, type: "sine", gain: 0.07, lp: 8500 });
      noise(ctx, t + 0.34, { dur: 0.16, gain: 0.08, hp: 2600, lp: 8500 });
      break;
    }
    case "uiHover": {
      const root = pick([1480, 1568, 1660, 1760]);
      tone(ctx, t, { freq: root, dur: 0.06, type: "sine", gain: rand(0.045, 0.07), lp: 7000, attack: 0.003 });
      tone(ctx, t + 0.008, { freq: root * 1.5, dur: 0.05, type: "triangle", gain: rand(0.02, 0.035), lp: 8000 });
      break;
    }
    case "uiClick": {
      noise(ctx, t, { dur: 0.025, gain: rand(0.18, 0.24), hp: 3200, lp: 9000 });
      const root = pick([880, 988, 1046, 1175]);
      tone(ctx, t + 0.005, { freq: root, dur: 0.09, type: "triangle", gain: rand(0.14, 0.18), lp: 5500, attack: 0.003 });
      tone(ctx, t + 0.012, { freq: root * 2, dur: 0.16, type: "sine", gain: rand(0.06, 0.09), lp: 7500 });
      break;
    }
    case "chaosThrowupCard": {
      const { ratio } = pitchedLevel(level);
      tone(ctx, t, { freq: 150 * ratio, dur: 0.09, type: "triangle", gain: 0.075, sweepTo: 82 * ratio, lp: 1300, attack: 0.002 });
      noise(ctx, t, { dur: 0.055, gain: 0.055, hp: 240, lp: 1800 });
      break;
    }
    case "chaosTimeCharge": {
      for (let index = 0; index < 12; index += 1) {
        tone(ctx, t + index * (0.18 - index * 0.008), { freq: 420 + index * 32, dur: 0.055, type: "square", gain: 0.052 + index * 0.002, lp: 3400 });
      }
      tone(ctx, t, { freq: 48, dur: 4.2, type: "sine", gain: 0.1, sweepTo: 96, lp: 260, attack: 0.06 });
      tone(ctx, t + 0.25, { freq: 180, dur: 3.6, type: "sawtooth", gain: 0.055, sweepTo: 1180, lp: 2200, attack: 0.05 });
      break;
    }
    case "chaosTimeStep": {
      const { ratio } = pitchedLevel(level);
      noise(ctx, t, { dur: 0.12, gain: 0.15, hp: 900, lp: 8800 });
      tone(ctx, t, { freq: 110 * ratio, dur: 0.45, type: "sine", gain: 0.15, sweepTo: 46 * ratio, lp: 420, attack: 0.004 });
      echoTone(ctx, t + 0.04, { freq: 920 * ratio, dur: 0.13, type: "triangle", gain: 0.07, lp: 6500 }, 3, 0.1, 0.45);
      break;
    }
    case "memeChaos": {
      for (let i = 0; i < 8; i += 1) {
        tone(ctx, t + i * 0.04, { freq: 300 + Math.random() * 400, dur: 0.04, type: "sawtooth", gain: 0.06, lp: 5000 });
      }
      noise(ctx, t, { dur: 0.35, gain: 0.2, hp: 500, lp: 9000 });
      tone(ctx, t + 0.3, { freq: 800, dur: 0.12, type: "sine", gain: 0.1, sweepTo: 200, lp: 3000 });
      break;
    }
  }
}
