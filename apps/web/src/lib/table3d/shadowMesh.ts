import {
  BufferAttribute,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial
} from "three";

// Spectators can see ten fans of seven cards, two stacks and the table.
const CAPACITY = 10 * 7 + 3;

const VERTEX = /* glsl */ `
attribute vec4 aBox;
attribute vec4 aPose;
attribute vec2 aSoft;
varying vec2 vPoint;
varying vec4 vShape;
varying float vAlpha;
void main() {
  vec2 reach = aBox.zw + aSoft.x;
  vec2 point = position.xy * 2.0 * reach;
  vPoint = point;
  vShape = vec4(aBox.zw, aPose.w, aSoft.x);
  vAlpha = aSoft.y;
  vec2 turned = vec2(point.x * aPose.y - point.y * aPose.z, point.x * aPose.z + point.y * aPose.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(aBox.xy + turned, aPose.x, 1.0);
}
`;

// A negative radius marks an ellipse, everything else is a rounded box.
const FRAGMENT = /* glsl */ `
varying vec2 vPoint;
varying vec4 vShape;
varying float vAlpha;
void main() {
  float edge;
  if (vShape.z < 0.0) {
    edge = (length(vPoint / vShape.xy) - 1.0) * min(vShape.x, vShape.y);
  } else {
    vec2 q = abs(vPoint) - vShape.xy + vShape.z;
    edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - vShape.z;
  }
  float cover = 1.0 - smoothstep(-vShape.w, vShape.w, edge);
  gl_FragColor = vec4(0.0, 0.0, 0.0, cover * cover * vAlpha);
}
`;

/** Soft contact shadows as one batch of flat quads. */
export class ShadowMesh {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly box = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
  private readonly pose = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
  private readonly soft = new InstancedBufferAttribute(new Float32Array(CAPACITY * 2), 2);
  private used = 0;

  constructor() {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3)
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [name, attribute] of [["aBox", this.box], ["aPose", this.pose], ["aSoft", this.soft]] as const) {
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
    }
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false })
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  begin(): void {
    this.used = 0;
  }

  add(
    x: number,
    y: number,
    z: number,
    halfWidth: number,
    halfHeight: number,
    radius: number,
    angle: number,
    blur: number,
    alpha: number
  ): void {
    if (this.used >= CAPACITY || alpha <= 0.004) return;
    this.box.setXYZW(this.used, x, y, halfWidth, halfHeight);
    this.pose.setXYZW(this.used, z, Math.cos(angle), Math.sin(angle), radius);
    this.soft.setXY(this.used, blur, alpha);
    this.used += 1;
  }

  commit(): void {
    this.mesh.geometry.instanceCount = this.used;
    this.mesh.visible = this.used > 0;
    if (this.used === 0) return;
    this.box.clearUpdateRanges();
    this.box.addUpdateRange(0, this.used * 4);
    this.box.needsUpdate = true;
    this.pose.clearUpdateRanges();
    this.pose.addUpdateRange(0, this.used * 4);
    this.pose.needsUpdate = true;
    this.soft.clearUpdateRanges();
    this.soft.addUpdateRange(0, this.used * 2);
    this.soft.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
