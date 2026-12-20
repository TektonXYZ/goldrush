// Tutorial waypoint: a tall soft beam of safety-yellow light you can see from across the valley, a big
// bobbing arrow pointing down at the spot, a pulsing ring on the ground and a floating label that keeps a
// readable size at any distance.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { canvasTexture, paintLabel } from "./signs";

export interface Waypoint {
  group: THREE.Group;
  set(pos: THREE.Vector3 | null, label?: string): void;
  update(t: number, camPos: THREE.Vector3): void;
}

export function createWaypoint(): Waypoint {
  const group = new THREE.Group();
  group.name = "waypoint";
  group.visible = false;
  const t = { value: 0 };
  const color = new THREE.Color("#f2b705").multiplyScalar(2.2);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uT: t, uColor: { value: color } },
    vertexShader: /* glsl */ `
      varying float vH;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vH = position.y / 160.0;
        vec4 wp = modelMatrix * vec4( position, 1.0 );
        vN = normalize( mat3( modelMatrix ) * normal );
        vV = normalize( cameraPosition - wp.xyz );
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uT;
      uniform vec3 uColor;
      varying float vH;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float facing = abs( dot( normalize( vN.xz ), normalize( vV.xz ) ) );
        float core = pow( facing, 2.5 );
        float fade = pow( 1.0 - vH, 1.6 ) * smoothstep( 0.0, 0.02, vH );
        float pulse = 0.8 + 0.2 * sin( uT * 2.4 - vH * 30.0 );
        float a = core * fade * pulse * 0.55;
        gl_FragColor = vec4( uColor * a, a );
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 160, 24, 1, true).translate(0, 80, 0), beamMat);
  beam.frustumCulled = false;
  beam.renderOrder = 20;
  const ringMat = new THREE.ShaderMaterial({
    uniforms: { uT: t, uColor: { value: color } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }",
    fragmentShader: /* glsl */ `
      uniform float uT;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float r = length( vUv - 0.5 ) * 2.0;
        float wave = fract( uT * 0.6 );
        float ring = smoothstep( 0.08, 0.0, abs( r - wave ) ) * ( 1.0 - wave );
        float base = smoothstep( 0.35, 0.0, abs( r - 0.3 ) ) * 0.35;
        float a = ( ring + base ) * smoothstep( 1.0, 0.85, r );
        gl_FragColor = vec4( uColor * a, a );
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(6, 6).rotateX(-Math.PI / 2).translate(0, 0.06, 0), ringMat);
  ring.renderOrder = 20;
  const labelMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false, sizeAttenuation: false });
  const label = new THREE.Sprite(labelMat);
  label.center.set(0.5, 0);
  label.position.set(0, 5.5, 0);
  label.renderOrder = 30;
  // the arrow: tip at the origin pointing down, ~1.5 m tall at scale 1, drawn over everything like the label
  const head = new THREE.ConeGeometry(0.5, 0.75, 24).rotateX(Math.PI).translate(0, 0.375, 0);
  const shaft = new THREE.CylinderGeometry(0.19, 0.19, 0.8, 16).translate(0, 1.15, 0);
  const arrow = new THREE.Mesh(
    mergeGeometries([head.toNonIndexed(), shaft.toNonIndexed()])!,
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffd23f").multiplyScalar(2.4), depthTest: false, transparent: true, fog: false }),
  );
  head.dispose();
  shaft.dispose();
  arrow.renderOrder = 29;
  group.add(beam, ring, arrow, label);
  let lastText = "";
  return {
    group,
    set(pos, text) {
      if (!pos) {
        group.visible = false;
        return;
      }
      group.visible = true;
      group.position.copy(pos);
      const s = (text ?? "").trim();
      label.visible = s.length > 0;
      if (s && s !== lastText) {
        lastText = s;
        labelMat.map?.dispose();
        const tex = canvasTexture(paintLabel(s));
        tex.flipY = true;
        labelMat.map = tex;
        labelMat.needsUpdate = true;
      }
    },
    update(time, camPos) {
      t.value = time;
      if (!group.visible) return;
      // constant on-screen size, slightly bigger far away
      const d = camPos.distanceTo(group.position);
      const k = 0.085 * (1 + Math.min(1, d / 250) * 0.3);
      label.scale.set(k * (1024 / 192) * 0.5, k * 0.5, 1);
      label.position.y = THREE.MathUtils.clamp(d * 0.04, 3.2, 14);
      // the arrow grows with distance so it still reads from across the valley, and bobs over the spot
      const ka = THREE.MathUtils.clamp(d / 22, 1, 4);
      arrow.scale.setScalar(ka);
      arrow.position.y = 0.9 + ka * 0.3 + Math.sin(time * 2.4) * 0.3 * ka;
      arrow.rotation.y = time * 1.2;
      label.position.y = Math.max(label.position.y, arrow.position.y + 2.1 * ka);
    },
  };
}
