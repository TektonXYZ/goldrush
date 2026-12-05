// Dirt kicked up behind the field: soft camera-facing puffs that billow, drift back and fade. One instanced draw
// call; the CPU keeps the pool and uploads ages + positions every frame.
import * as THREE from "three";

const N = 900;

export class Dust {
  readonly mesh: THREE.Mesh;
  private pos = new Float32Array(N * 3);
  private vel = new Float32Array(N * 3);
  private info = new Float32Array(N * 4); // age 0..1, size, rotation, alpha
  private life = new Float32Array(N);
  private grow = new Float32Array(N);
  private next = 0;
  private aPos: THREE.InstancedBufferAttribute;
  private aInfo: THREE.InstancedBufferAttribute;
  private seed = 1;
  readonly uniforms = {
    uSun: { value: new THREE.Color(1, 0.85, 0.65) },
    uAmb: { value: new THREE.Color(0.45, 0.42, 0.4) },
    uColor: { value: new THREE.Color(0.62, 0.47, 0.33) },
  };

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    const q = new THREE.PlaneGeometry(1, 1);
    g.index = q.index;
    g.setAttribute("position", q.attributes.position);
    g.setAttribute("uv", q.attributes.uv);
    this.aPos = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aInfo = new THREE.InstancedBufferAttribute(this.info, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aPos", this.aPos);
    g.setAttribute("aInfo", this.aInfo);
    g.instanceCount = N;
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec3 aPos;
        attribute vec4 aInfo;
        varying vec2 vUv;
        varying vec4 vInfo;
        void main() {
          vUv = uv;
          vInfo = aInfo;
          vec3 right = vec3( viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0] );
          vec3 up = vec3( viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1] );
          float c = cos( aInfo.z ), s = sin( aInfo.z );
          vec2 q = vec2( c * position.x - s * position.y, s * position.x + c * position.y ) * aInfo.y;
          vec3 wp = ( modelMatrix * vec4( aPos, 1.0 ) ).xyz + right * q.x + up * q.y;
          gl_Position = aInfo.w <= 0.0 ? vec4( 2.0, 2.0, 2.0, 1.0 ) : projectionMatrix * viewMatrix * vec4( wp, 1.0 );
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun, uAmb, uColor;
        varying vec2 vUv;
        varying vec4 vInfo;
        float h( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
        float n2( vec2 p ) {
          vec2 i = floor( p ), f = fract( p );
          f = f * f * ( 3.0 - 2.0 * f );
          return mix( mix( h( i ), h( i + vec2( 1, 0 ) ), f.x ), mix( h( i + vec2( 0, 1 ) ), h( i + vec2( 1, 1 ) ), f.x ), f.y );
        }
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = dot( p, p );
          if ( r > 1.0 ) discard;
          float billow = n2( vUv * 4.0 + vInfo.z * 3.0 ) * 0.6 + n2( vUv * 9.0 - vInfo.z ) * 0.4;
          float a = exp( -r * 3.2 ) * ( 1.0 - r ) * ( 0.45 + 0.55 * billow );
          float age = vInfo.x;
          a *= smoothstep( 0.0, 0.12, age ) * ( 1.0 - smoothstep( 0.45, 1.0, age ) ) * vInfo.w;
          // sunlit tops, shaded undersides
          float lit = 0.55 + 0.5 * vUv.y;
          vec3 col = uColor * ( uAmb + uSun * lit * 0.6 );
          gl_FragColor = vec4( col, a * 0.32 );
        }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.name = "race_dust";
  }

  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  clear() {
    this.info.fill(0);
    this.aInfo.needsUpdate = true;
  }

  /** a puff behind a horse at (x, z) local, running along (fx, fz) at `speed` m/s */
  emit(x: number, z: number, fx: number, fz: number, speed: number, big = 1) {
    const i = this.next;
    this.next = (this.next + 1) % N;
    const side = (this.rnd() - 0.5) * 0.7;
    this.pos[i * 3] = x - fx * 0.8 - fz * side;
    this.pos[i * 3 + 1] = 0.3 + this.rnd() * 0.4;
    this.pos[i * 3 + 2] = z - fz * 0.8 + fx * side;
    const back = 0.12 * speed * (0.5 + this.rnd());
    this.vel[i * 3] = -fx * back + (this.rnd() - 0.5) * 1.2;
    this.vel[i * 3 + 1] = 0.5 + this.rnd() * 1.1;
    this.vel[i * 3 + 2] = -fz * back + (this.rnd() - 0.5) * 1.2;
    this.life[i] = 1.4 + this.rnd() * 1.4;
    this.grow[i] = (1.6 + this.rnd() * 2.2) * big;
    this.info[i * 4] = 0.0001;
    this.info[i * 4 + 1] = 0.4 * big;
    this.info[i * 4 + 2] = this.rnd() * 6.28;
    this.info[i * 4 + 3] = 0.6 + this.rnd() * 0.4;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const drag = Math.exp(-dt * 1.6);
    for (let i = 0; i < N; i++) {
      const k = i * 4;
      if (this.info[k + 3] <= 0) continue;
      const age = this.info[k] + dt / this.life[i];
      if (age >= 1) {
        this.info[k + 3] = 0;
        continue;
      }
      this.info[k] = age;
      this.info[k + 1] += this.grow[i] * dt;
      this.info[k + 2] += dt * 0.25;
      for (let a = 0; a < 3; a++) {
        this.vel[i * 3 + a] *= drag;
        this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt;
      }
      this.vel[i * 3 + 1] -= dt * 0.15;
    }
    this.aPos.needsUpdate = true;
    this.aInfo.needsUpdate = true;
  }
}
