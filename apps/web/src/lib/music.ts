import type { GameSnapshot } from "@congcard/shared";
import { audioAvailable, sharedAudioContext, unlockAudio } from "./audio";
import { safeGet, safeSet } from "./storage";

export type MusicScene = "lobby" | "play" | "flipDark";

interface SynthNote {
  step: number;
  frequency: number;
  durationSteps: number;
  type: OscillatorType;
  gain: number;
  cutoff: number;
}

interface TrackDefinition {
  bpm: number;
  lengthSteps: number;
  notes: readonly SynthNote[];
}

const MUSIC_STORAGE_KEY = "congcard:music-muted";
const MUSIC_VOLUME_KEY = "congcard:music-volume";
const MUSIC_MASTER_GAIN = 0.65;
// Per-note gains in the track tables are authored very low; scale them up here so
// the bed sits clearly under the SFX instead of being inaudible (~6x louder).
const NOTE_GAIN_SCALE = 3.4;
const CROSSFADE_SECONDS = 1.5;
const FLIP_FADE_IN_SECONDS = 0.75;
const LOOKAHEAD_MS = 250;
const SCHEDULE_AHEAD_SECONDS = 2;

const note = (
  step: number,
  frequency: number,
  durationSteps: number,
  type: OscillatorType,
  gain: number,
  cutoff: number
): SynthNote => ({ step, frequency, durationSteps, type, gain, cutoff });

type CanonMelodyNote = readonly [offset: number, frequency: number, durationSteps?: number];

interface CanonBar {
  bass: number;
  chord: readonly [number, number, number];
  melody: readonly CanonMelodyNote[];
}

function canonIntroArpeggio(low: number, middle: number, high: number): readonly CanonMelodyNote[] {
  return [
    [0, low, 2], [2, middle, 2], [4, high, 2], [6, middle, 2],
    [8, low, 2], [10, middle, 2], [12, high, 2], [14, middle, 3]
  ];
}

function buildCanonTrack(
  bpm: number,
  bars: readonly CanonBar[],
  timbre: { bassCutoff: number; chordCutoff: number; melodyCutoff: number; melodyGain: number }
): TrackDefinition {
  const notes = bars.flatMap((bar, barIndex) => {
    const step = barIndex * 16;
    const isClosingBar = barIndex === bars.length - 1;
    const bedDuration = isClosingBar ? 17 : 16;
    const chordNotes = bar.chord.map((frequency, chordIndex) =>
      note(
        step,
        frequency,
        isClosingBar && chordIndex > 0 ? 16 : bedDuration,
        "sine",
        chordIndex === 0 ? 0.009 : 0.008,
        timbre.chordCutoff
      )
    );
    const melodyNotes = bar.melody.map(([offset, frequency, durationSteps = 3]) =>
      note(step + offset, frequency, durationSteps, "triangle", timbre.melodyGain, timbre.melodyCutoff)
    );
    return [note(step, bar.bass, bedDuration, "sine", 0.032, timbre.bassCutoff), ...chordNotes, ...melodyNotes];
  });

  return { bpm, lengthSteps: bars.length * 16, notes };
}

const LIGHT_CANON_BARS: readonly CanonBar[] = [
  { bass: 146.83, chord: [293.66, 369.99, 440], melody: canonIntroArpeggio(369.99, 440, 587.33) },
  { bass: 110, chord: [220, 277.18, 329.63], melody: canonIntroArpeggio(329.63, 440, 554.37) },
  { bass: 123.47, chord: [246.94, 293.66, 369.99], melody: canonIntroArpeggio(369.99, 493.88, 587.33) },
  { bass: 92.5, chord: [185, 220, 277.18], melody: canonIntroArpeggio(369.99, 440, 554.37) },
  { bass: 98, chord: [196, 246.94, 293.66], melody: canonIntroArpeggio(392, 493.88, 587.33) },
  { bass: 146.83, chord: [293.66, 369.99, 440], melody: canonIntroArpeggio(369.99, 440, 587.33) },
  { bass: 98, chord: [196, 246.94, 293.66], melody: canonIntroArpeggio(392, 493.88, 587.33) },
  { bass: 110, chord: [220, 277.18, 329.63], melody: canonIntroArpeggio(329.63, 440, 554.37) }
];

const DARK_CANON_BARS: readonly CanonBar[] = [
  { bass: 146.83, chord: [293.66, 349.23, 440], melody: canonIntroArpeggio(349.23, 440, 587.33) },
  { bass: 110, chord: [220, 261.63, 329.63], melody: canonIntroArpeggio(329.63, 440, 523.25) },
  { bass: 116.54, chord: [233.08, 293.66, 349.23], melody: canonIntroArpeggio(349.23, 466.16, 587.33) },
  { bass: 87.31, chord: [174.61, 220, 261.63], melody: canonIntroArpeggio(349.23, 440, 523.25) },
  { bass: 130.81, chord: [261.63, 329.63, 392], melody: canonIntroArpeggio(392, 523.25, 659.25) },
  { bass: 98, chord: [196, 233.08, 293.66], melody: canonIntroArpeggio(392, 466.16, 587.33) },
  { bass: 116.54, chord: [233.08, 293.66, 349.23], melody: canonIntroArpeggio(349.23, 466.16, 587.33) },
  { bass: 110, chord: [220, 277.18, 329.63], melody: canonIntroArpeggio(329.63, 440, 554.37) }
];

export const MUSIC_TRACKS: Readonly<Record<MusicScene, TrackDefinition>> = {
  lobby: {
    bpm: 70,
    lengthSteps: 64,
    notes: [
      note(0, 130.81, 14, "sine", 0.045, 1800), note(0, 261.63, 14, "triangle", 0.025, 2600),
      note(0, 329.63, 14, "sine", 0.018, 2400), note(0, 392, 14, "sine", 0.016, 2400),
      note(16, 110, 14, "sine", 0.045, 1800), note(16, 220, 14, "triangle", 0.024, 2500),
      note(16, 261.63, 14, "sine", 0.018, 2400), note(16, 329.63, 14, "sine", 0.016, 2400),
      note(32, 87.31, 14, "sine", 0.044, 1700), note(32, 174.61, 14, "triangle", 0.024, 2400),
      note(32, 220, 14, "sine", 0.018, 2300), note(32, 261.63, 14, "sine", 0.016, 2300),
      note(48, 98, 14, "sine", 0.045, 1750), note(48, 196, 14, "triangle", 0.024, 2500),
      note(48, 246.94, 14, "sine", 0.018, 2400), note(48, 293.66, 14, "sine", 0.016, 2400),
      note(8, 392, 2, "sine", 0.02, 3200), note(12, 440, 2, "sine", 0.018, 3200),
      note(24, 329.63, 2, "sine", 0.019, 3200), note(28, 392, 2, "sine", 0.018, 3200),
      note(40, 261.63, 2, "sine", 0.019, 3000), note(44, 329.63, 2, "sine", 0.018, 3100),
      note(56, 293.66, 2, "sine", 0.019, 3100), note(60, 261.63, 3, "sine", 0.018, 3000),
      // Gentle twinkles to lift the welcome mood.
      note(6, 783.99, 2, "sine", 0.012, 5000), note(22, 659.25, 2, "sine", 0.012, 5000),
      note(38, 698.46, 2, "sine", 0.012, 4800), note(54, 587.33, 2, "sine", 0.012, 4800)
    ]
  },
  play: buildCanonTrack(104, LIGHT_CANON_BARS, {
    bassCutoff: 1650,
    chordCutoff: 2600,
    melodyCutoff: 4200,
    melodyGain: 0.02
  }),
  flipDark: buildCanonTrack(100, DARK_CANON_BARS, {
    bassCutoff: 1400,
    chordCutoff: 2100,
    melodyCutoff: 3400,
    melodyGain: 0.019
  })
};

let requestedScene: MusicScene | null = null;
let activeScene: MusicScene | null = null;
let activeBus: GainNode | null = null;
let activeTriangleFilter: BiquadFilterNode | null = null;
let musicMaster: GainNode | null = null;
let schedulerId: number | null = null;
let cycleStartTime = 0;
let noteCursor = 0;
let sortedTrackNotes: readonly SynthNote[] = [];
let unlocked = false;
let suspended = false;
const cleanupTimers = new Set<number>();

const SORTED_TRACK_NOTES: Record<MusicScene, readonly SynthNote[]> = {
  lobby: [...MUSIC_TRACKS.lobby.notes].sort((a, b) => a.step - b.step),
  play: [...MUSIC_TRACKS.play.notes].sort((a, b) => a.step - b.step),
  flipDark: [...MUSIC_TRACKS.flipDark.notes].sort((a, b) => a.step - b.step)
};

const TRACK_MELODY_CUTOFF: Record<MusicScene, number> = {
  lobby: 2500,
  play: 4200,
  flipDark: 3400
};

function clampVolume(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function getMusicVolume(): number {
  const raw = safeGet(MUSIC_VOLUME_KEY);
  if (raw === null) return 1;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? clampVolume(value) : 1;
}

export function setMusicVolume(volume: number): void {
  const value = clampVolume(volume);
  safeSet(MUSIC_VOLUME_KEY, String(value));
  if (musicMaster && audioAvailable()) {
    // Short ramp avoids a click when the user drags the slider.
    musicMaster.gain.setTargetAtTime(MUSIC_MASTER_GAIN * value, sharedAudioContext().currentTime, 0.02);
  }
}

export function isMusicMuted(): boolean {
  if (typeof window === "undefined") return true;
  return safeGet(MUSIC_STORAGE_KEY) === "1";
}

export function setMusicMuted(muted: boolean): void {
  if (typeof window === "undefined") return;
  safeSet(MUSIC_STORAGE_KEY, muted ? "1" : "0");
  if (muted) {
    haltActiveScene();
    return;
  }

  unlockMusic();
  startRequestedScene();
}

export function musicSceneForSnapshot(snapshot: GameSnapshot | null): MusicScene | null {
  if (!snapshot) return null;
  if (snapshot.phase === "lobby") return "lobby";
  if (snapshot.phase !== "dealing" && snapshot.phase !== "playing") return null;
  return snapshot.settings.modeId === "flip" && snapshot.flipSide === "dark" ? "flipDark" : "play";
}

export function duckMusic(startsInMs = 0, durationMs = 700, depth = 0.38): void {
  if (!musicMaster || !audioAvailable() || isMusicMuted()) return;
  const context = sharedAudioContext();
  const startsAt = context.currentTime + Math.max(0, startsInMs) / 1000;
  const baseGain = MUSIC_MASTER_GAIN * getMusicVolume();
  musicMaster.gain.cancelScheduledValues(startsAt);
  musicMaster.gain.setTargetAtTime(Math.max(0.02, baseGain * depth), startsAt, 0.035);
  musicMaster.gain.setTargetAtTime(baseGain, startsAt + durationMs / 1000, 0.16);
}

export function setMusicScene(scene: MusicScene | null): void {
  requestedScene = scene;
  if (!scene) {
    haltActiveScene();
    return;
  }
  startRequestedScene();
}

export function scheduleFlipMusicTransition(
  scene: "play" | "flipDark",
  fadeOutStartDelayMs: number,
  fadeOutEndDelayMs: number,
  fadeInDelayMs: number
): void {
  requestedScene = scene;
  if (!canPlayMusic()) return;
  const context = sharedAudioContext();
  const now = context.currentTime;
  startScene(scene, {
    fadeOutAt: now + Math.max(0, fadeOutStartDelayMs) / 1000,
    fadeOutEndAt: now + Math.max(0, fadeOutEndDelayMs) / 1000,
    fadeInAt: now + Math.max(0, fadeInDelayMs) / 1000
  });
}

export function unlockMusic(): void {
  if (typeof window === "undefined" || !audioAvailable()) return;
  unlocked = true;
  unlockAudio();
  startRequestedScene();
}

export function setMusicSuspended(value: boolean): void {
  suspended = value;
  if (value) {
    haltActiveScene();
  } else {
    startRequestedScene();
  }
}

function canPlayMusic(): boolean {
  return unlocked && !suspended && !isMusicMuted() && audioAvailable() && requestedScene !== null;
}

function startRequestedScene(): void {
  if (!canPlayMusic() || !requestedScene || activeScene === requestedScene) return;
  startScene(requestedScene);
}

function ensureMusicMaster(context: AudioContext): GainNode {
  if (!musicMaster) {
    musicMaster = context.createGain();
    musicMaster.gain.value = MUSIC_MASTER_GAIN * getMusicVolume();
    musicMaster.connect(context.destination);
  }
  return musicMaster;
}

function startScene(
  scene: MusicScene,
  transition?: { fadeOutAt: number; fadeOutEndAt: number; fadeInAt: number }
): void {
  const context = sharedAudioContext();
  const now = context.currentTime;
  const previousBus = activeBus;
  stopScheduler();

  if (previousBus) {
    if (transition) {
      fadeAndDisconnectAt(previousBus, now, transition.fadeOutAt, transition.fadeOutEndAt);
    } else {
      fadeAndDisconnect(previousBus, now);
    }
  }

  const bus = context.createGain();
  bus.gain.setValueAtTime(0.0001, now);
  const sceneStart = transition ? transition.fadeInAt : now + 0.08;
  if (transition) {
    bus.gain.setValueAtTime(0.0001, sceneStart);
    bus.gain.linearRampToValueAtTime(1, sceneStart + FLIP_FADE_IN_SECONDS);
  } else {
    bus.gain.linearRampToValueAtTime(1, now + CROSSFADE_SECONDS);
  }
  bus.connect(ensureMusicMaster(context));

  // One shared lowpass filter for triangle voices instead of 96 filters per cycle.
  const triFilter = context.createBiquadFilter();
  triFilter.type = "lowpass";
  triFilter.frequency.value = TRACK_MELODY_CUTOFF[scene];
  triFilter.connect(bus);

  activeScene = scene;
  activeBus = bus;
  activeTriangleFilter = triFilter;
  sortedTrackNotes = SORTED_TRACK_NOTES[scene];
  cycleStartTime = sceneStart;
  noteCursor = 0;
  scheduleMusic();
  schedulerId = window.setInterval(scheduleMusic, LOOKAHEAD_MS);
}

function haltActiveScene(): void {
  stopScheduler();
  const bus = activeBus;
  const triFilter = activeTriangleFilter;
  activeBus = null;
  activeTriangleFilter = null;
  activeScene = null;
  if (!bus || !audioAvailable()) return;
  fadeAndDisconnect(bus, sharedAudioContext().currentTime, triFilter);
}

function fadeAndDisconnect(bus: GainNode, now: number, auxNode?: AudioNode | null): void {
  fadeAndDisconnectAt(bus, now, now, now + CROSSFADE_SECONDS, auxNode);
}

function fadeAndDisconnectAt(bus: GainNode, now: number, fadeOutAt: number, fadeOutEndAt: number, auxNode?: AudioNode | null): void {
  const fadeStart = Math.max(now, fadeOutAt);
  const fadeEnd = Math.max(fadeStart + 0.05, fadeOutEndAt);
  const currentGain = Math.max(0.0001, bus.gain.value);
  bus.gain.cancelScheduledValues(now);
  bus.gain.setValueAtTime(currentGain, now);
  bus.gain.setValueAtTime(currentGain, fadeStart);
  bus.gain.linearRampToValueAtTime(0.0001, fadeEnd);
  const timer = window.setTimeout(() => {
    auxNode?.disconnect();
    bus.disconnect();
    cleanupTimers.delete(timer);
  }, (fadeEnd - now + 0.1) * 1000);
  cleanupTimers.add(timer);
}

function stopScheduler(): void {
  if (schedulerId !== null) {
    window.clearInterval(schedulerId);
    schedulerId = null;
  }
}

// Schedules only notes inside the 2s lookahead window rather than bursting all
// 96 notes (~288 AudioNodes) synchronously on every loop boundary.
function scheduleMusic(): void {
  if (!activeScene || !activeBus || !activeTriangleFilter || !audioAvailable()) return;
  const context = sharedAudioContext();
  const track = MUSIC_TRACKS[activeScene];
  const notes = sortedTrackNotes;
  if (notes.length === 0) return;

  const secondsPerStep = 60 / track.bpm / 4;
  const cycleDuration = track.lengthSteps * secondsPerStep;
  const horizon = Math.max(context.currentTime, cycleStartTime) + SCHEDULE_AHEAD_SECONDS;

  while (true) {
    const synthNote = notes[noteCursor]!;
    const start = cycleStartTime + synthNote.step * secondsPerStep;
    if (start >= horizon) break;
    scheduleNote(
      context,
      synthNote.type === "triangle" ? activeTriangleFilter : activeBus,
      synthNote,
      start,
      secondsPerStep
    );
    noteCursor += 1;
    if (noteCursor >= notes.length) {
      noteCursor = 0;
      cycleStartTime += cycleDuration;
    }
  }
}

function scheduleNote(
  context: AudioContext,
  destination: AudioNode,
  synthNote: SynthNote,
  start: number,
  secondsPerStep: number
): void {
  const duration = synthNote.durationSteps * secondsPerStep;
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = synthNote.type;
  oscillator.frequency.setValueAtTime(synthNote.frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(synthNote.gain * NOTE_GAIN_SCALE, start + Math.min(0.08, duration * 0.2));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  oscillator.connect(gain);
  gain.connect(destination);
  oscillator.start(start);
  oscillator.stop(start + duration + 0.05);
}
