import { audioAvailable, sfxDestination, sharedAudioContext } from "@/lib/audio";
import { isSoundMuted, noise, rand } from "@/lib/uiSound";

/** A short paper slap and a quieter reflection in the room. The browser
 * listener faces -Z. Arguments are measured in half-table extents. */
export function paperImpact(x: number, depth: number, onFelt: boolean): void {
  if (!audioAvailable() || isSoundMuted()) return;
  const ctx = sharedAudioContext();
  if (ctx.state !== "running" || !ctx.createPanner) return;

  const output = ctx.createPanner();
  output.panningModel = "HRTF";
  output.positionX.value = 1.6 * x;
  output.positionY.value = -0.6;
  output.positionZ.value = -Math.max(0.35, 1.25 + depth);
  output.connect(sfxDestination());

  const start = ctx.currentTime;
  // A card sliding to a seat makes a softer, longer scrape than a discard hitting a stack.
  if (onFelt) {
    const gain = rand(0.045, 0.075);
    noise(ctx, start, { output, dur: 0.14, hp: 450, lp: rand(2100, 3200), gain });
    noise(ctx, start + 0.024, { output, dur: 0.09, hp: 150, lp: 740, gain: gain * 0.7 });
    return;
  }
  const cutoff = rand(2900, 4700);
  const gain = rand(0.1, 0.16);
  noise(ctx, start, { output, dur: 0.062, hp: 130, lp: 920, gain });
  noise(ctx, start + 0.009, { output, dur: 0.085, hp: 970, lp: cutoff, gain: gain * 0.55 });
  noise(ctx, start + 0.043, { output, dur: 0.16, hp: 350, lp: cutoff * 0.55, gain: gain * 0.14 });
}
