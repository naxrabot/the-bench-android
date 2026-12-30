// The Bench — scene rendering kit: procedural noise, GPU-baked normal / roughness / ambient-occlusion maps,
// a studio environment for metal reflections, soft directional shadows, and helpers for detailed meshes.
import * as THREE from 'three';

/* ---------------------------------------------------------------- CPU noise (terrain, rocks, scatter) */
export function makeNoise(seed = 1) {
  let s = seed; const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const perm = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = rand() * (i + 1) | 0; [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const p = new Uint8Array(512); for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10), lerp = (a, b, t) => a + (b - a) * t;
  const n2 = (x, y) => { const X = Math.floor(x), Y = Math.floor(y), u = fade(x - X), v = fade(y - Y), h = (i, j) => p[p[(X + i) & 255] + ((Y + j) & 255)] / 255;
    return lerp(lerp(h(0, 0), h(1, 0), u), lerp(h(0, 1), h(1, 1), u), v); };
  const n3 = (x, y, z) => { const Z = Math.floor(z), w = fade(z - Z); return lerp(n2(x + Z * 37.7, y + Z * 17.3), n2(x + (Z + 1) * 37.7, y + (Z + 1) * 17.3), w); };
  const fbm = (x, y, o = 4) => { let a = .5, f = 1, t = 0, n = 0; for (let i = 0; i < o; i++) { t += a * n2(x * f, y * f); n += a; a *= .5; f *= 2.03; } return t / n; };
  return { n2, n3, fbm, rand };
}

/* ---------------------------------------------------------------- GLSL noise shared by the bakers */
const NOISE = `
float hash2(vec2 p, vec2 per){ p = mod(p, per); return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p, vec2 per){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash2(i, per), hash2(i+vec2(1,0), per), f.x), mix(hash2(i+vec2(0,1), per), hash2(i+vec2(1,1), per), f.x), f.y); }
float fbm(vec2 p, vec2 per){ float a = .5, t = 0.; for(int i = 0; i < 5; i++){ t += a * vnoise(p, per); p *= 2.; per *= 2.; a *= .5; } return t / .96875; }`;

/* ---------------------------------------------------------------- the kit */
export class SceneFX {
  constructor(renderer) {
    this.r = renderer; this.rts = []; this.cache = new Map(); this.maxSize = 2048;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); this.scene = new THREE.Scene();
    this.mat = new THREE.ShaderMaterial({
      uniforms: { tH: { value: null }, uUseTex: { value: 1 }, uRes: { value: new THREE.Vector2() }, uCells: { value: new THREE.Vector2(8, 8) }, uMode: { value: 0 },
        uTexAmt: { value: 1 }, uNoise: { value: .1 }, uFine: { value: .05 }, uStrength: { value: 1 }, uAo: { value: 1 }, uAoR: { value: 4 },
        uRough: { value: .85 }, uRoughVar: { value: .2 }, uRoughH: { value: 0 }, uMetal: { value: 1 },
        tN: { value: null }, tA: { value: null }, uBase: { value: 0 }, uTile: { value: new THREE.Vector2(1, 1) }, uOff: { value: new THREE.Vector2() }, uBaseR: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: `precision highp float; varying vec2 vUv;
        uniform sampler2D tH; uniform float uUseTex, uTexAmt, uNoise, uFine, uStrength, uAo, uAoR, uRough, uRoughVar, uRoughH, uMetal; uniform int uMode; uniform vec2 uRes, uCells, uTile, uOff; uniform sampler2D tN, tA; uniform float uBase, uBaseR;
        ${NOISE}
        // the surface's height at a point: the painted height picture + coarse and fine procedural grain
        float H(vec2 uv){
          float h = .5;
          if(uUseTex > .5){ vec3 c = texture2D(tH, uv).rgb; h = dot(c, vec3(.299, .587, .114)); }
          return h * uTexAmt + (fbm(uv * uCells, uCells) - .5) * uNoise + (fbm(uv * uCells * 8. + 3.7, uCells * 8.) - .5) * uFine;
        }
        // where a scanned material is given, it supplies the relief; the height picture adds cracks and the like on top.
        // Bluish areas of the height picture (blue well above red) are "not this material" - e.g. a concrete footing.
        float baseMask(vec2 uv){ if(uBase < .5) return 0.; if(uUseTex < .5) return 1.; vec3 c = texture2D(tH, uv).rgb; return 1. - clamp((c.b - c.r) * 5., 0., 1.); }
        void main(){
          vec2 px = 1. / uRes, buv = vUv * uTile + uOff; float bm = baseMask(vUv);
          if(uMode == 0){                                   // tangent-space normal map
            float l = H(vUv - vec2(px.x, 0.)), r = H(vUv + vec2(px.x, 0.)), d = H(vUv - vec2(0., px.y)), u = H(vUv + vec2(0., px.y));
            vec3 n = normalize(vec3((l - r) * uStrength, (d - u) * uStrength, 1.));
            if(bm > 0.){ vec3 b = texture2D(tN, buv).xyz * 2. - 1.; n = normalize(vec3(n.xy + b.xy * bm, mix(1., b.z, bm) * n.z)); }
            gl_FragColor = vec4(n * .5 + .5, 1.);
          } else {                                          // R = ambient occlusion, G = roughness, B = metalness
            float h = H(vUv), acc = 0.;
            for(int i = 0; i < 8; i++){ float a = float(i) * .7853982; vec2 o = vec2(cos(a), sin(a)) * px * uAoR;
              acc += max(0., H(vUv + o) - h) + .5 * max(0., H(vUv + o * 2.5) - h); }
            float ao = clamp(1. - acc * uAo * .35, 0., 1.);
            float rough = clamp(uRough + (fbm(vUv * uCells * 2. + 9.1, uCells * 2.) - .5) * uRoughVar + (h - .5) * uRoughH, .05, 1.);
            if(bm > 0.){ vec3 arm = texture2D(tA, buv).rgb; ao *= mix(1., arm.r, bm); rough = mix(rough, clamp(arm.g * uBaseR + (rough - uRough) * .5, .05, 1.), bm); }
            gl_FragColor = vec4(ao, rough, uMetal, 1.);
          }
        }` });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.scene.add(this.quad);
    this.env = this.makeEnv();
  }

  // Bake a normal map and an AO/roughness/metal map from a height picture (or from noise alone).
  //  sizeM  real size of one copy of the texture, in metres      depth  how deep the relief is, in metres
  //  cell   size of the coarse noise features, in metres         noise/fine  how much procedural grain to add
  derive(src, { sizeM = [1, 1], res = null, depth = .003, tex = 1, noise = .08, fine = .05, cell = .3, rough = .85, roughVar = .2, roughH = 0, ao = 1, metal = 0, key = null, repeat = null, base = null } = {}) {
    const id = key || (src ? src.uuid : null); if (id && this.cache.has(id)) return this.cache.get(id);
    const img = src && src.image; let w = res ? res[0] : img ? img.width : 512, h = res ? res[1] : img ? img.height : 512;
    const k = Math.min(1, this.maxSize / Math.max(w, h)); w = Math.max(4, Math.round(w * k)); h = Math.max(4, Math.round(h * k));
    const wrap = src ? src.wrapS : THREE.RepeatWrapping, wrapT = src ? src.wrapT : THREE.RepeatWrapping;
    const mk = () => { const rt = new THREE.WebGLRenderTarget(w, h, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: wrap, wrapT, depthBuffer: false });
      rt.texture.colorSpace = THREE.NoColorSpace; rt.texture.anisotropy = 4; if (src) { rt.texture.repeat.copy(src.repeat); rt.texture.offset.copy(src.offset); } if (repeat) rt.texture.repeat.set(repeat[0], repeat[1]); this.rts.push(rt); return rt; };
    const nRT = mk(), oRT = mk(), u = this.mat.uniforms, ppm = w / sizeM[0];
    u.tH.value = src; u.uUseTex.value = src ? 1 : 0; u.uRes.value.set(w, h);
    u.uCells.value.set(Math.max(1, Math.round(sizeM[0] / cell)), Math.max(1, Math.round(sizeM[1] / cell)));
    u.uTexAmt.value = tex; u.uNoise.value = noise; u.uFine.value = fine; u.uStrength.value = depth * ppm * .5; u.uAo.value = ao * Math.max(1, depth * ppm * .6); u.uAoR.value = Math.max(2, ppm * .012);
    u.uBase.value = base ? 1 : 0; u.uBaseR.value = base?.rough ?? 1; if (base) { u.tN.value = base.n; u.tA.value = base.a; u.uTile.value.set(sizeM[0] / base.tile, sizeM[1] / base.tile); u.uOff.value.set((base.origin?.[0] || 0) / base.tile, (base.origin?.[1] || 0) / base.tile); }
    u.uRough.value = rough; u.uRoughVar.value = roughVar; u.uRoughH.value = roughH; u.uMetal.value = 1;
    const prev = this.r.getRenderTarget();
    u.uMode.value = 0; this.r.setRenderTarget(nRT); this.r.render(this.scene, this.cam);
    u.uMode.value = 1; this.r.setRenderTarget(oRT); this.r.render(this.scene, this.cam);
    this.r.setRenderTarget(prev); u.tH.value = null; u.tN.value = null; u.tA.value = null;
    const out = { normal: nRT.texture, orm: oRT.texture, metal }; if (id) this.cache.set(id, out); return out;
  }
  apply(m, maps) {
    m.normalMap = maps.normal; const orm = maps.orm;
    m.aoMap = orm; m.roughnessMap = orm; m.roughness = 1; m.metalnessMap = orm; m.metalness = maps.metal; m.needsUpdate = true;
  }
  disposeMaps() { for (const rt of this.rts) rt.dispose(); this.rts.length = 0; this.cache.clear(); }

  // A small studio-style surround so metal has something to reflect: bright overhead, pale horizon, dark floor.
  makeEnv() {
    const sc = new THREE.Scene(), g = new THREE.SphereGeometry(20, 32, 16), col = [], p = g.attributes.position, c = new THREE.Color();
    for (let i = 0; i < p.count; i++) { const t = p.getY(i) / 20;
      if (t > 0) c.setRGB(.42 + t * .55, .44 + t * .55, .47 + t * .55); else c.setRGB(.42 + t * .34, .40 + t * .34, .38 + t * .34); col.push(c.r, c.g, c.b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    sc.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 3.9, 3.6) });
    for (const [x, y, z, w, d] of [[-6, 12, 4, 8, 2], [7, 11, -3, 6, 2], [0, 9, 12, 10, 1.5]]) { const b = new THREE.Mesh(new THREE.BoxGeometry(w, .3, d), lamp); b.position.set(x, y, z); b.lookAt(0, 0, 0); sc.add(b); }
    const pm = new THREE.PMREMGenerator(this.r), rt = pm.fromScene(sc, .03); pm.dispose();
    sc.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    return rt.texture;
  }

  // Finish a freshly built spot: bake maps for every material that lacks them, switch on shadows, aim the sun.
  finish(root, { shadow = 2048, env = 1, sun = null, box = null } = {}) {
    const seen = new Set(); let key = null; const size = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(o => {
      if (o.isDirectionalLight && !key) key = o;
      if (!o.isMesh || Array.isArray(o.material)) return;
      const m = o.material, hint = m.userData.pbr || {};
      o.receiveShadow = !m.isMeshBasicMaterial;
      o.castShadow = !m.isMeshBasicMaterial && !hint.noShadow && (!m.transparent || m.alphaTest > 0) && !o.userData.noShadow;
      if (!m.isMeshStandardMaterial || seen.has(m)) return; seen.add(m);
      if (hint.metal !== undefined && !m.normalMap) m.metalness = hint.metal;
      if (hint.rough !== undefined && !m.roughnessMap) m.roughness = hint.rough;
      if (m.metalness > .05 || hint.env) { m.envMap = this.env; m.envMapIntensity = (hint.env ?? 1) * env; }
      if (m.normalMap || hint.plain || m.userData.weathered) return;
      if (!o.geometry.attributes.uv) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      o.geometry.boundingBox.getSize(size).multiply(o.getWorldScale(new THREE.Vector3()));
      const dims = [size.x, size.y, size.z].sort((a, b) => b - a), opts = { rough: m.roughness, metal: m.metalness, ...hint };
      if (m.map && m.map.image) {                               // relief from the surface's own picture
        const rp = m.map.repeat, sizeM = hint.sizeM || [Math.max(.05, dims[0] / rp.x), Math.max(.05, dims[1] / rp.y)];
        this.apply(m, this.derive(m.map, { depth: .003, noise: .05, fine: .04, ...opts, sizeM }));
      } else {                                                   // plain colour: shared tileable grain
        const tile = hint.tile || 1.2, rp = [Math.max(1, Math.round(dims[0] / tile)), Math.max(1, Math.round(dims[1] / tile))];
        const k = `grain:${opts.rough}:${opts.metal}:${opts.depth ?? .0015}:${opts.cell ?? .12}:${opts.roughVar ?? .25}:${rp}`;
        this.apply(m, this.derive(null, { res: [256, 256], sizeM: [tile, tile], depth: .0015, cell: .12, noise: .5, fine: .3, roughVar: .25, ...opts, key: k, repeat: rp }));
      }
    });
    // the sun: one soft shadow-casting directional light, its shadow box fitted to the spot
    const light = key || sun; if (sun) { sun.visible = !key; sun.castShadow = false; }
    this.r.shadowMap.enabled = shadow > 0; this.r.shadowMap.type = THREE.PCFShadowMap; this.r.shadowMap.autoUpdate = false; this.r.shadowMap.needsUpdate = true;
    if (!light || !shadow) return;
    const b = box || new THREE.Box3().setFromObject(root), ctr = b.getCenter(new THREE.Vector3()), dir = light.position.clone().normalize(), par = light.parent;
    const far = b.getSize(size).length();
    par.add(light.target); light.target.position.copy(ctr); light.position.copy(ctr).addScaledVector(dir, far); light.updateMatrixWorld(true); light.target.updateMatrixWorld(true);
    light.castShadow = true; const s = light.shadow, cam = s.camera;
    s.mapSize.set(shadow, shadow); s.radius = 3.5; s.bias = -.0004; s.normalBias = .03;
    cam.position.copy(light.getWorldPosition(new THREE.Vector3())); cam.lookAt(light.target.getWorldPosition(new THREE.Vector3())); cam.updateMatrixWorld(true);
    const inv = cam.matrixWorld.clone().invert(), lb = new THREE.Box3(), v = new THREE.Vector3();
    for (let i = 0; i < 8; i++) lb.expandByPoint(v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(inv));
    cam.left = lb.min.x; cam.right = lb.max.x; cam.bottom = lb.min.y; cam.top = lb.max.y; cam.near = Math.max(.1, -lb.max.z - 1); cam.far = -lb.min.z + 1; cam.updateProjectionMatrix();
  }
}

/* ---------------------------------------------------------------- weathering for models that have no texture coordinates:
   3-D procedural noise in the model's own space drives grime, roughness and fine surface relief */
// scan: a scanned material ({d, n, a, m} - detail colour stored as ratio x .5, normal, AO/rough/metal, tile size in metres) laid on from
// three sides, so models with no usable texture layout still get real chips, scratches and roughness.
export function weather(m, { scale = 1, grime = .35, bump = .5, tint = '#3a2a1e', scan = null, scanColor = 1, scanMask = false, scanBump = 1, scanScale = 1, keepBake = false } = {}) {
  if (!keepBake) m.userData.weathered = true; const tc = new THREE.Color(tint);
  m.onBeforeCompile = sh => {
    sh.uniforms.uWScale = { value: scale }; sh.uniforms.uWGrime = { value: grime }; sh.uniforms.uWBump = { value: bump }; sh.uniforms.uWTint = { value: tc };
    if (scan) { sh.uniforms.tSD = { value: scan.d }; sh.uniforms.tSN = { value: scan.n }; sh.uniforms.tSA = { value: scan.a }; sh.uniforms.uSTile = { value: scanScale / scan.m }; sh.uniforms.uSCol = { value: scanColor }; sh.uniforms.uSMask = { value: scanMask ? 1 : 0 }; sh.uniforms.uSBump = { value: scanBump }; }
    sh.vertexShader = 'varying vec3 vObjPos; varying vec3 vObjNrm; varying mat3 vNM;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vObjPos = position; vObjNrm = normal; vNM = normalMatrix;');
    sh.fragmentShader = `varying vec3 vObjPos; varying vec3 vObjNrm; varying mat3 vNM; uniform float uWScale, uWGrime, uWBump; uniform vec3 uWTint;
      ${scan ? 'uniform sampler2D tSD, tSN, tSA; uniform float uSTile, uSCol, uSMask, uSBump; vec3 wSP, wSW, wSA; float wSM;' : ''}
      float wh(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      float wn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
        return mix(mix(mix(wh(i), wh(i+vec3(1,0,0)), f.x), mix(wh(i+vec3(0,1,0)), wh(i+vec3(1,1,0)), f.x), f.y),
                   mix(mix(wh(i+vec3(0,0,1)), wh(i+vec3(1,0,1)), f.x), mix(wh(i+vec3(0,1,1)), wh(i+vec3(1,1,1)), f.x), f.y), f.z); }
      float wfbm(vec3 p){ float a = .5, t = 0.; for(int i = 0; i < 4; i++){ t += a * wn(p); p *= 2.1; a *= .5; } return t; }
      float wGrimeV, wFineV;\n` + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 wp = vObjPos * uWScale;
        ${scan ? `wSP = vObjPos * uSTile; wSW = pow(abs(normalize(vObjNrm)), vec3(4.)); wSW /= (wSW.x + wSW.y + wSW.z);
        wSM = uSMask > .5 ? smoothstep(.22, .5, dot(diffuseColor.rgb, vec3(.333))) : 1.;
        vec3 wSD = texture2D(tSD, wSP.zy).rgb * wSW.x + texture2D(tSD, wSP.xz).rgb * wSW.y + texture2D(tSD, wSP.xy).rgb * wSW.z;
        wSA = texture2D(tSA, wSP.zy).rgb * wSW.x + texture2D(tSA, wSP.xz).rgb * wSW.y + texture2D(tSA, wSP.xy).rgb * wSW.z;
        diffuseColor.rgb *= mix(vec3(1.), min(wSD * 2., vec3(2.2)), uSCol * wSM) * mix(1., wSA.r, .6 * wSM);` : ''}
        wGrimeV = smoothstep(.45, .8, wfbm(wp * vec3(1.6, .5, 1.6)));            // streaky: stretched down the surface
        wFineV = wfbm(wp * 22.);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * uWTint * 2.2, wGrimeV * uWGrime);
        diffuseColor.rgb *= .9 + .2 * wfbm(wp * 3.);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        ${scan ? 'roughnessFactor = mix(roughnessFactor, clamp(wSA.g, .05, 1.), .75 * wSM);' : ''}
        roughnessFactor = clamp(roughnessFactor + (wFineV - .5) * .35 + wGrimeV * uWGrime * .5, .05, 1.);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { float hh = wFineV * uWBump * .0025; vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition); float hx = dFdx(hh), hy = dFdy(hh);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx); float det = dot(sx, r1);
          normal = normalize(abs(det) * normal - sign(det) * (hx * r1 + hy * r2)); }
        ${scan ? `{ vec3 a = texture2D(tSN, wSP.zy).xyz * 2. - 1., b = texture2D(tSN, wSP.xz).xyz * 2. - 1., c = texture2D(tSN, wSP.xy).xyz * 2. - 1.;
          vec3 dl = wSW.x * vec3(0., a.y, a.x) + wSW.y * vec3(b.x, 0., b.y) + wSW.z * vec3(c.x, c.y, 0.);
          normal = normalize(normal + (vNM * dl) / length(vNM[0]) * uSBump * wSM * (gl_FrontFacing ? 1. : -1.)); }   // the normal matrix carries the model's scale: divide it out` : ''}`);
  };
  m.customProgramCacheKey = () => 'benchweather' + (scan ? 'S' : '');
  return m;
}

/* ---------------------------------------------------------------- detailed-mesh helpers */
// a box with rounded edges (bevelled all round), centred on the origin
export function rbox(w, h, d, r = .01, seg = 3) {
  r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4); const x = w / 2 - r, y = h / 2 - r, s = new THREE.Shape();
  s.moveTo(-x, -h / 2 + r); s.lineTo(-x, y); s.lineTo(x, y); s.lineTo(x, -y); s.lineTo(-x, -y);
  const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: seg, curveSegments: 4 });
  g.translate(0, 0, -(d - 2 * r) / 2); return g;
}
// a profile swept along X (rails, beams, kerbs): pts = [[z, y], …] closed outline
export function sweepX(pts, len, { bevel = 0 } = {}) {
  const s = new THREE.Shape(); pts.forEach(([a, b], i) => i ? s.lineTo(a, b) : s.moveTo(a, b)); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2 });
  g.rotateY(Math.PI / 2); g.translate(-len / 2, 0, 0); return g;       // shape x → -z … after the turn: profile lies in Z/Y, length along X
}
// a lumpy rock
export function rock(r, noise, seed = 0, detail = 3) {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const n = noise.fbm(v.x / r * 1.3 + seed, v.y / r * 1.3 + v.z / r * 1.7 + seed * 2, 3);
    v.multiplyScalar(.7 + n * .6); v.y *= .7; p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals(); return g;
}
