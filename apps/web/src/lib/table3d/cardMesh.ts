import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  ShaderMaterial,
  Vector2,
  Vector3
} from "three";
import { cellOrigin } from "./atlasCells";
import type { CardAtlas } from "./cardAtlas";
import { buildOutline } from "./outline";

// Allow ten seven-card fans, both piles and an entire deal in transit.
export const CARD_CAPACITY = 192;

const FRONT = 0;
const BACK = 1;
const EDGE = 2;

const VERTEX = /* glsl */ `
attribute float aPart;
attribute vec4 aCells;
attribute vec2 aLook;
uniform vec2 uCellSize;
uniform vec3 uLamp;
varying vec2 vUv;
varying vec4 vLight;
void main() {
  vec4 world = instanceMatrix * vec4(position, 1.0);
  // A bevel has both lateral and vertical normals. Discard the unequal instance
  // scales before rotating its normal, otherwise the rim goes black on thin stock.
  mat3 rotation = mat3(normalize(instanceMatrix[0].xyz), normalize(instanceMatrix[1].xyz), normalize(instanceMatrix[2].xyz));
  vec3 n = normalize(rotation * normal);
  vec3 toLamp = normalize(uLamp - world.xyz);
  vec3 toEye = normalize(cameraPosition - world.xyz);
  float lit = max(dot(n, toLamp), 0.0);
  float fresnel = 0.035 + 0.965 * pow(1.0 - max(0.0, dot(n, toEye)), 5.0);
  float gloss = pow(max(dot(n, normalize(toLamp + toEye)), 0.0), 32.0);
  float light = aPart > 1.5 ? (0.38 + 0.58 * lit) * aLook.y : 0.59 + 0.51 * lit;
  vUv = (aPart < 0.5 ? aCells.xy : aCells.zw) + uv * uCellSize;
  vLight = vec4(aPart, light, fresnel * (gloss * 1.25 + 0.13) + 0.04 * gloss, aLook.x);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uAtlas;
uniform vec3 uEdge;
uniform float uDim;
uniform vec2 uCellSize;
varying vec2 vUv;
varying vec4 vLight;
void main() {
  vec3 base = vLight.x > 1.5 ? uEdge : texture2D(uAtlas, vUv).rgb;
  // Fade the woven finish before the threads get smaller than a pixel.
  vec2 thread = vUv / uCellSize * vec2(34.0, 48.0);
  vec2 fade = 1.0 - smoothstep(vec2(0.24), vec2(0.5), fwidth(thread));
  vec2 linen = sin(6.283185 * thread) * fade;
  float grain = vLight.x > 1.5 ? 0.0 : (linen.x + linen.y) * 0.024;
  gl_FragColor = vec4((base * (min(vLight.y, 1.0) + grain) + vLight.z) * uDim, vLight.w);
  #include <colorspace_fragment>
}
`;

/** Unit card: 1 wide, 1.4 high, 1 thick; the instance matrix sets the real size. */
function createCardGeometry(): BufferGeometry {
  const outline = buildOutline({ cx: 0, cy: 0, halfWidth: 0.5, halfHeight: 0.7, radiusX: 0.085, radiusY: 0.085 }, 7);
  const count = outline.count;
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const part: number[] = [];
  const index: number[] = [];

  const bevel = 0.003;
  const face = (z: number, id: number) => {
    const base = position.length / 3;
    const facing = Math.sign(z);
    for (let point = 0; point <= count; point += 1) {
      const x = point === count ? 0 : outline.points[point * 2]! - bevel * outline.normals[point * 2]!;
      const y = point === count ? 0 : outline.points[point * 2 + 1]! - bevel * outline.normals[point * 2 + 1]!;
      position.push(x, y, z);
      normal.push(0, 0, facing);
      uv.push(0.5 + x * facing, 0.5 - y / 1.4);
      part.push(id);
    }
    for (let point = 0; point < count; point += 1) {
      const next = (point + 1) % count;
      if (facing > 0) index.push(base + count, base + point, base + next);
      else index.push(base + count, base + next, base + point);
    }
  };
  face(0.5, FRONT);
  face(-0.5, BACK);

  // Four rings share the chamfer and the cut paper edge in the same instanced draw.
  const profile = [[0.5, bevel, 1], [0.26, 0, 0], [-0.26, 0, 0], [-0.5, bevel, -1]] as const;
  const base = position.length / 3;
  for (let point = 0; point < count; point++) {
    const nx = outline.normals[point * 2]!;
    const ny = outline.normals[point * 2 + 1]!;
    for (const [z, inset, up] of profile) {
      position.push(outline.points[point * 2]! - nx * inset, outline.points[point * 2 + 1]! - ny * inset, z);
      normal.push(nx, ny, up);
      uv.push(0, 0);
      part.push(EDGE);
    }
    for (let j = 0; j < profile.length - 1; j++) {
      const a = base + point * profile.length + j;
      const b = base + ((point + 1) % count) * profile.length + j;
      index.push(a + 1, b + 1, a, b + 1, b, a);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute("aPart", new BufferAttribute(new Float32Array(part), 1));
  geometry.setIndex(index);
  return geometry;
}

export interface CardPlacement {
  x: number;
  y: number;
  z: number;
  size: number;
  thickness: number;
  spin: number;
  pitch: number;
  dirX: number;
  dirY: number;
  flip: number;
  front: number;
  back: number;
  alpha: number;
  edgeTone: number;
}

const Z_AXIS = new Vector3(0, 0, 1);
const Y_AXIS = new Vector3(0, 1, 0);

/** Every card on the table in one draw call. */
export class CardMesh {
  readonly mesh: InstancedMesh<BufferGeometry, ShaderMaterial>;
  private readonly cells: InstancedBufferAttribute;
  private readonly look: InstancedBufferAttribute;
  private readonly cellUv: Float32Array;
  private readonly matrix = new Matrix4();
  private readonly position = new Vector3();
  private readonly scale = new Vector3();
  private readonly axis = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly step = new Quaternion();
  private used = 0;

  constructor(atlas: CardAtlas, lamp: Vector3) {
    const geometry = createCardGeometry();
    this.cells = new InstancedBufferAttribute(new Float32Array(CARD_CAPACITY * 4), 4);
    this.look = new InstancedBufferAttribute(new Float32Array(CARD_CAPACITY * 2), 2);
    this.cells.setUsage(DynamicDrawUsage);
    this.look.setUsage(DynamicDrawUsage);
    geometry.setAttribute("aCells", this.cells);
    geometry.setAttribute("aLook", this.look);

    const { layout } = atlas;
    this.cellUv = new Float32Array(layout.capacity * 2);
    for (let cell = 0; cell < layout.capacity; cell += 1) {
      const origin = cellOrigin(layout, cell);
      this.cellUv[cell * 2] = origin.x / layout.size;
      this.cellUv[cell * 2 + 1] = origin.y / layout.size;
    }

    const material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      uniforms: {
        uAtlas: { value: atlas.texture },
        uCellSize: { value: new Vector2(layout.cellWidth / layout.size, layout.cellHeight / layout.size) },
        uLamp: { value: lamp },
        uEdge: { value: new Color("#e6dfd1") },
        uDim: { value: 1 }
      }
    });
    this.mesh = new InstancedMesh(geometry, material, CARD_CAPACITY);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.renderOrder = 2;
  }

  set dim(value: number) {
    this.mesh.material.uniforms.uDim!.value = value;
  }

  begin(): void {
    this.used = 0;
  }

  add(card: CardPlacement): void {
    if (this.used >= CARD_CAPACITY) return;
    this.rotation.setFromAxisAngle(this.axis.set(card.dirY, -card.dirX, 0), card.pitch);
    this.rotation.multiply(this.step.setFromAxisAngle(Z_AXIS, card.spin));
    if (card.flip !== 0) this.rotation.multiply(this.step.setFromAxisAngle(Y_AXIS, card.flip));
    this.matrix.compose(
      this.position.set(card.x, card.y, card.z),
      this.rotation,
      this.scale.set(card.size, card.size, card.thickness)
    );
    const slot = this.used;
    this.mesh.setMatrixAt(slot, this.matrix);
    this.cells.setXYZW(
      slot,
      this.cellUv[card.front * 2]!,
      this.cellUv[card.front * 2 + 1]!,
      this.cellUv[card.back * 2]!,
      this.cellUv[card.back * 2 + 1]!
    );
    this.look.setXY(slot, card.alpha, card.edgeTone);
    this.used += 1;
  }

  commit(): void {
    this.mesh.count = this.used;
    this.mesh.visible = this.used > 0;
    if (this.used === 0) return;
    this.mesh.computeBoundingSphere();
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.instanceMatrix.addUpdateRange(0, this.used * 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.cells.clearUpdateRanges();
    this.cells.addUpdateRange(0, this.used * 4);
    this.cells.needsUpdate = true;
    this.look.clearUpdateRanges();
    this.look.addUpdateRange(0, this.used * 2);
    this.look.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
