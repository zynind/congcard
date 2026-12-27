import {
  BackSide, MeshDepthMaterial, PMREMGenerator, WebGLRenderTarget,
  type Camera, type Material, type Mesh, type MeshStandardMaterial, type Scene, type Texture, type WebGLRenderer
} from "three";

/**
 * three.js compiles the shaders of two passes only when it draws them, which freezes the page:
 * the one that turns the room's picture into reflections, and the shadow map. This compiles the
 * same programs in the background. The renderer shares them until the returned function is called,
 * so call it after both passes have been drawn once.
 */
export async function compilePasses(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: Camera,
  probe: Texture | null,
  casters: readonly Mesh[]
): Promise<() => void> {
  const pending: Promise<unknown>[] = [];

  const seen = new Set<Material>();
  const rehearsal = new PMREMGenerator(new Proxy(renderer, {
    get(target, key) {
      if (key !== "render") return Reflect.get(target, key);
      return (box: Mesh, view: Camera) => {
        const material = box.material as Material;
        if (seen.has(material)) return;
        seen.add(material);
        pending.push(target.compileAsync(box, view));
      };
    }
  }));
  if (probe) rehearsal.fromEquirectangular(probe).dispose();

  // Programs drawn into a texture differ from those drawn on the page.
  const offscreen = new WebGLRenderTarget(1, 1);
  const depths = casters.map((caster) => {
    const drawn = caster.material as Material;
    // The material WebGLShadowMap derives from a front-sided caster.
    const depth = new MeshDepthMaterial({ side: BackSide, map: (drawn as MeshStandardMaterial).map ?? null });
    caster.material = depth;
    renderer.setRenderTarget(offscreen);
    pending.push(renderer.compileAsync(caster, camera, scene));
    renderer.setRenderTarget(null);
    caster.material = drawn;
    return depth;
  });
  offscreen.dispose();

  await Promise.all(pending);
  return () => {
    rehearsal.dispose();
    for (const depth of depths) depth.dispose();
  };
}
