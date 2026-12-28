import { audioAvailable, sfxDestination, sharedAudioContext } from "@/lib/audio";
import { isSoundMuted, noise, rand } from "@/lib/uiSound";

/** A short paper slap and a quieter reflection in the room. Arguments are measured in half-table extents. */
export function paperImpact(x: number, depth: number, onFelt: boolean): void {
  if (!audioAvailable() || isSoundMuted()) return;
  const ctx = sharedAudioContext();
  if (ctx.state !== "running") return;

  // StereoPanner avoids per-card HRTF convolver allocation and WebKit audio-thread spikes.
  let output: AudioNode = sfxDestination();
  let panner: StereoPannerNode | null = null;
  if (typeof ctx.createStereoPanner === "function") {
    panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-0.85, Math.min(0.85, x * 0.72));
    panner.connect(output);
    output = panner;
  }

  const attenuation = 1 / Math.max(0.85, 1 + Math.max(0, depth) * 0.25);
  const start = ctx.currentTime;
  let maxEnd = 0.22;
  // A card sliding to a seat makes a softer, longer scrape than a discard hitting a stack.
  if (onFelt) {
    const gain = rand(0.045, 0.075) * attenuation;
    noise(ctx, start, { output, dur: 0.14, hp: 450, lp: rand(2100, 3200), gain });
    noise(ctx, start + 0.024, { output, dur: 0.09, hp: 150, lp: 740, gain: gain * 0.7 });
  } else {
    const cutoff = rand(2900, 4700);
    const gain = rand(0.1, 0.16) * attenuation;
    noise(ctx, start, { output, dur: 0.062, hp: 130, lp: 920, gain });
    noise(ctx, start + 0.009, { output, dur: 0.085, hp: 970, lp: cutoff, gain: gain * 0.55 });
    noise(ctx, start + 0.043, { output, dur: 0.16, hp: 350, lp: cutoff * 0.55, gain: gain * 0.14 });
    maxEnd = 0.26;
  }

  if (panner) {
    const node = panner;
    window.setTimeout(() => {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }, Math.ceil((maxEnd + 0.06) * 1000));
  }
}
