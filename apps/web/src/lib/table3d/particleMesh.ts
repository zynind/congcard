import {
  BufferAttribute,
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  ShaderMaterial
} from "three";
import { PARTICLE_CAPACITY, PARTICLE_STRIDE, seedBurst, type ParticleOrigin } from "./particles";
import type { BurstOptions } from "./types";

// Position, tumble and fade follow from the birth time alone, so the buffers change only on a burst.
const VERTEX = /* glsl */ `
attribute vec4 aStart;
attribute vec4 aVelocity;
attribute vec4 aChip;
attribute vec3 aTint;
uniform float uTime;
varying vec3 vTint;
varying float vAlpha;
void main() {
  float age = uTime - aStart.w;
  float life = aVelocity.w;
  if (age < 0.0 || age > life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float glide = (1.0 - exp(-3.2 * age)) / 3.2;
  vec3 center = aStart.xyz + vec3(aVelocity.xy * glide, aVelocity.z * age - 420.0 * age * age);
  float air = smoothstep(0.0, 14.0, center.z);
  center.z = max(center.z, 1.5);
  float turn = aChip.z + aChip.y * glide * 2.0;
  float tip = turn * 1.7 * air;
  float cTip = cos(tip);
  float cTurn = cos(turn);
  float sTurn = sin(turn);
  vec2 flat_ = position.xy * vec2(aChip.x, aChip.x * 0.66);
  vec3 bent = vec3(flat_.x, flat_.y * cTip, flat_.y * sin(tip));
  vec3 spun = vec3(bent.x * cTurn - bent.y * sTurn, bent.x * sTurn + bent.y * cTurn, bent.z);
  vTint = aTint * (0.62 + 0.38 * abs(cTip));
  vAlpha = 1.0 - smoothstep(0.62, 1.0, age / life);
  gl_Position = projectionMatrix * viewMatrix * vec4(center + spun, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vTint;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(vTint, vAlpha);
  #include <colorspace_fragment>
}
`;

/** Paper chips: one ring buffer, one draw call, no work between bursts. */
export class ParticleMesh {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly rows = new InstancedInterleavedBuffer(new Float32Array(PARTICLE_CAPACITY * PARTICLE_STRIDE), PARTICLE_STRIDE);
  private readonly tints = new InstancedBufferAttribute(new Float32Array(PARTICLE_CAPACITY * 3), 3);
  private readonly scratch = new Float32Array(PARTICLE_CAPACITY * PARTICLE_STRIDE);
  private readonly color = new Color();
  private head = 0;
  private activeCount = 0;
  private aliveUntil = -1;

  constructor() {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3)
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute("aStart", new InterleavedBufferAttribute(this.rows, 4, 0));
    geometry.setAttribute("aVelocity", new InterleavedBufferAttribute(this.rows, 4, 4));
    geometry.setAttribute("aChip", new InterleavedBufferAttribute(this.rows, 4, 8));
    geometry.setAttribute("aTint", this.tints);
    geometry.instanceCount = 0;
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { uTime: { value: 0 } }
      })
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
  }

  burst(origin: ParticleOrigin, options: BurstOptions, seconds: number, random: () => number): void {
    const count = seedBurst(this.scratch, origin, options, seconds, random);
    if (count === 0) return;
    const rows = this.rows.array as Float32Array;
    const startHead = this.head;
    for (let index = 0; index < count; index += 1) {
      const from = index * PARTICLE_STRIDE;
      const to = this.head * PARTICLE_STRIDE;
      for (let field = 0; field < PARTICLE_STRIDE; field += 1) rows[to + field] = this.scratch[from + field]!;
      this.color.set(options.colors[this.scratch[from + 11]!] ?? "#ffffff");
      this.tints.setXYZ(this.head, this.color.r, this.color.g, this.color.b);
      this.aliveUntil = Math.max(this.aliveUntil, this.scratch[from + 3]! + this.scratch[from + 7]!);
      this.head = (this.head + 1) % PARTICLE_CAPACITY;
    }
    this.activeCount = Math.min(PARTICLE_CAPACITY, this.activeCount + count);
    this.mesh.geometry.instanceCount = this.activeCount;
    this.rows.clearUpdateRanges();
    this.tints.clearUpdateRanges();
    const firstChunk = Math.min(count, PARTICLE_CAPACITY - startHead);
    this.rows.addUpdateRange(startHead * PARTICLE_STRIDE, firstChunk * PARTICLE_STRIDE);
    this.tints.addUpdateRange(startHead * 3, firstChunk * 3);
    if (firstChunk < count) {
      const wrapChunk = count - firstChunk;
      this.rows.addUpdateRange(0, wrapChunk * PARTICLE_STRIDE);
      this.tints.addUpdateRange(0, wrapChunk * 3);
    }
    this.rows.needsUpdate = true;
    this.tints.needsUpdate = true;
  }

  /** Draws one chip even when none is alive, for a frame nobody sees. */
  rehearse(): void {
    this.mesh.visible = true;
    this.mesh.geometry.instanceCount = Math.max(1, this.activeCount);
  }

  /** Returns true while chips are still moving. */
  update(seconds: number): boolean {
    const alive = seconds < this.aliveUntil;
    this.mesh.visible = alive;
    if (!alive && this.activeCount > 0) {
      this.activeCount = 0;
      this.head = 0;
      this.mesh.geometry.instanceCount = 0;
    }
    this.mesh.material.uniforms.uTime!.value = seconds;
    return alive;
  }

  clear(): void {
    this.aliveUntil = -1;
    this.activeCount = 0;
    this.head = 0;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
