// Tutorial waypoint for tunnels: a bobbing glowing arrow pointing down at the spot, with a label (drawn on top
// so it reads through rock), a soft glow and a pulsing ring on the floor below it.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** a fat 3D arrow, tip at the origin pointing down (-Y), 0.62 m tall */
function arrowGeometry(): THREE.BufferGeometry {
  const head = new THREE.ConeGeometry(0.2, 0.3, 20).rotateX(Math.PI).translate(0, 0.15, 0);
  const shaft = new THREE.CylinderGeometry(0.075, 0.075, 0.34, 16).translate(0, 0.45, 0);
  const g = mergeGeometries([head.toNonIndexed(), shaft.toNonIndexed()])!;
  head.dispose();
  shaft.dispose();
  return g;
}
import { FONT_COND } from "./kit";

export class Waypoint {
  readonly group = new THREE.Group();
  private diamond: THREE.Mesh;
  private glow: THREE.Sprite;
  private ring: THREE.Mesh;
  private label: THREE.Sprite;
  private labelTex: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;
  private text = "";
  private pos = new THREE.Vector3();
  private floorY = 0;
  private t = 0;
  private lastDist = -1;
  active = false;

  constructor() {
    const col = new THREE.Color(1.0, 0.78, 0.1);
    this.diamond = new THREE.Mesh(arrowGeometry(), new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(3), depthTest: false, transparent: true, fog: false }));
    this.diamond.renderOrder = 30;
    const gc = document.createElement("canvas");
    gc.width = gc.height = 128;
    const g = gc.getContext("2d")!;
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, "rgba(255,210,80,0.9)");
    grd.addColorStop(0.3, "rgba(255,180,40,0.35)");
    grd.addColorStop(1, "rgba(255,160,20,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    const gt = new THREE.CanvasTexture(gc);
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: gt, color: 0xffffff, blending: THREE.AdditiveBlending, depthTest: false, transparent: true, fog: false }));
    this.glow.scale.setScalar(1.1);
    this.glow.renderOrder = 29;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.68, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(2.5), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.ring.renderOrder = 5;
    this.canvas = document.createElement("canvas");
    this.canvas.width = 512;
    this.canvas.height = 128;
    this.labelTex = new THREE.CanvasTexture(this.canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.labelTex, depthTest: false, transparent: true, fog: false }));
    this.label.scale.set(1.6, 0.4, 1);
    this.label.renderOrder = 31;
    this.group.add(this.diamond, this.glow, this.ring, this.label);
    this.group.visible = false;
  }

  set(pos: THREE.Vector3 | null, label: string | undefined, floorY: number) {
    this.active = !!pos;
    this.group.visible = !!pos;
    if (!pos) return;
    this.pos.copy(pos);
    this.floorY = floorY;
    this.text = label ?? "";
    this.lastDist = -1;
  }

  private draw(dist: number) {
    const g = this.canvas.getContext("2d")!;
    g.clearRect(0, 0, 512, 128);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `700 50px ${FONT_COND}`;
    g.lineWidth = 8;
    g.strokeStyle = "rgba(0,0,0,0.8)";
    const s = this.text ? `${this.text.toUpperCase()}  ·  ${Math.round(dist)} m` : `${Math.round(dist)} m`;
    g.strokeText(s, 256, 64);
    g.fillStyle = "#ffd23a";
    g.fillText(s, 256, 64);
    this.labelTex.needsUpdate = true;
  }

  update(dt: number, cam: THREE.Vector3, visible: boolean) {
    if (!this.active) return;
    this.group.visible = visible;
    if (!visible) return;
    this.t += dt;
    const bob = Math.sin(this.t * 2.2) * 0.08;
    const dist = cam.distanceTo(this.pos);
    const k = THREE.MathUtils.clamp(dist / 12, 0.6, 2.4);
    this.diamond.position.set(this.pos.x, this.pos.y + 0.55 + bob, this.pos.z);
    this.diamond.rotation.y += dt * 1.6;
    this.diamond.scale.setScalar(k);
    this.glow.position.copy(this.diamond.position).setY(this.diamond.position.y + 0.31 * k);
    this.glow.scale.setScalar(1.1 * k);
    this.label.position.set(this.pos.x, this.pos.y + 0.75 + bob + 0.62 * k, this.pos.z);
    this.label.scale.set(1.6 * k, 0.4 * k, 1);
    const pulse = (this.t * 0.8) % 1;
    this.ring.position.set(this.pos.x, this.floorY + 0.03, this.pos.z);
    this.ring.scale.setScalar(0.6 + pulse * 1.2);
    (this.ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - pulse);
    const rd = Math.round(dist);
    if (rd !== this.lastDist) {
      this.lastDist = rd;
      this.draw(dist);
    }
  }
}
