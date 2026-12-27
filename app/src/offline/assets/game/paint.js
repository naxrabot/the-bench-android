// The Bench — GPU spray paint (v2).
// Every paintable surface keeps its paint on the graphics chip as a real film:
//   paint RT : premultiplied colour + coverage (how much of the wall the paint hides)
//   film  RT : R = thickness (÷8), G = wet paint (dries over time), B = metallic share (÷8)
// Spraying = a soft grainy mist body + visible droplets + fine atomised dust + spits, with drips
// that run when wet paint pools. The wall's own bumps show through the coat (satin sheen + wet gloss).
import * as THREE from 'three';

export const PAINT_TILE = 512;               // undo is tracked per 512-texel tile
const MM = 1 / 1000;

// Cap physics. R = spray radius in mm at the reference distance; p = edge hardness;
// build = how fast the centre covers (per second at full pressure); grain = mist graininess;
// drops / dust = visible droplets / fine mist dots (per 1000 texel² per second); dsize = droplet size (texels);
// over / overAmt = overspray reach / haze; spit = blobs when you start; drip = how easily it runs; flat = chisel cap
export const CAP_PHYS = {
  sskinny:  { R: 26,  p: 7.5, build: 46,  grain: .18, drops: 30, dsize: .6,  dust: 320, over: 1.55, overAmt: .05, spit: .10, drip: 1.3 },
  skinny:   { R: 36,  p: 6.5, build: 40,  grain: .22, drops: 30, dsize: .7,  dust: 300, over: 1.6,  overAmt: .07, spit: .15, drip: 1.2 },
  stock:    { R: 58,  p: 3.2, build: 18,  grain: .35, drops: 28, dsize: .85, dust: 280, over: 1.5,  overAmt: .10, spit: .25, drip: 1.05 },
  soft:     { R: 74,  p: 1.9, build: 12,  grain: .30, drops: 16, dsize: .8,  dust: 240, over: 2.2,  overAmt: .18, spit: .20, drip: .95 },
  nyfat:    { R: 96,  p: 3.6, build: 15,  grain: .45, drops: 22, dsize: 1.1, dust: 300, over: 1.7,  overAmt: .10, spit: .40, drip: 1.0 },
  rusto:    { R: 116, p: 2.6, build: 11,  grain: .50, drops: 20, dsize: 1.2, dust: 280, over: 2.2,  overAmt: .20, spit: .50, drip: .95 },
  superfat: { R: 170, p: 3.0, build: 10,  grain: .50, drops: 16, dsize: 1.2, dust: 240, over: 1.9,  overAmt: .14, spit: .55, drip: .9 },
  astro:    { R: 240, p: 2.8, build: 8.5, grain: .55, drops: 13, dsize: 1.25, dust: 200, over: 1.85, overAmt: .15, spit: .60, drip: .85 },
  trans:    { R: 100, p: 3.2, build: 22,  grain: .40, drops: 20, dsize: .9,  dust: 260, over: 1.5,  overAmt: .08, spit: .25, drip: 1.0, flat: .2 },
};

// ---------------------------------------------------------------- shaders
const V_SPLAT = `
precision highp float;
in vec2 position; in vec4 iA; in vec4 iB;          // iA: x y rx ry (texels, y down) · iB: angle alpha seed kind
uniform vec2 uSize;
out vec2 vLocal; out float vAlpha; out vec2 vSeed; flat out float vKind;
void main(){
  float k=iB.w, ext=(k==1.||k==3.)?1.25:(k==2.?1.35:1.6);
  vec2 c=position*ext; float ca=cos(iB.x), sa=sin(iB.x);
  vec2 off=vec2(c.x*iA.z,c.y*iA.w); off=vec2(off.x*ca-off.y*sa, off.x*sa+off.y*ca);
  vec2 p=iA.xy+off;
  vLocal=c; vAlpha=iB.y; vSeed=vec2(iB.z, fract(iB.z*7.13)*311.); vKind=k;
  gl_Position=vec4(p.x/uSize.x*2.-1., 1.-p.y/uSize.y*2., 0., 1.);
}`;
const F_SPLAT = `
precision highp float;
in vec2 vLocal; in float vAlpha; in vec2 vSeed; flat in float vKind;
uniform vec3 uColor; uniform float uP, uGrain, uFilm, uWet, uMetal; uniform sampler2D uNoise;
out vec4 o;
void main(){
  float r=length(vLocal), a;
  if(vKind==1.||vKind==3.){                                   // droplet / drip: small crisp dot
    float px=fwidth(r)*1.2; a=vAlpha*(1.-smoothstep(1.-px,1.+px,r));
  } else {                                                    // mist body: bell profile broken up by grain
    float ext=vKind==2.?1.35:1.6;
    float prof=exp(-pow(r,uP)*1.25)*(1.-smoothstep(ext*.72,ext,r));
    if(vKind==2.) prof=exp(-r*r*1.6)*(1.-smoothstep(.95,1.35,r));
    vec2 g=gl_FragCoord.xy*.62+vSeed*97.;
    float nr=texture(uNoise,g/256.).r*.62+texture(uNoise,g/97.+.3).g*.38;
    float nf=texture(uNoise,(gl_FragCoord.xy+.5)/256.).b*.7+texture(uNoise,gl_FragCoord.xy/512.+.37).a*.3;
    float n=mix(nr,nf,.55), grain=vKind==2.?.9:uGrain;
    a=vAlpha*prof*mix(1., smoothstep(.2,.95,n)*1.9, grain);
  }
  a=clamp(a,0.,1.);
  if(uFilm>.5){                                               // film: thickness ÷8, wetness, metallic ÷8
    float th=a*(vKind==1.?.12:(vKind==3.?2.2:1.));
    o=vec4(th*.125, a*uWet*(vKind==1.?.3:(vKind==3.?1.6:1.)), th*uMetal*.125, 0.);
  } else o=vec4(uColor*a, a);
}`;
const V_QUAD = `precision highp float; in vec2 position; out vec2 vUv; uniform vec4 uRect;
void main(){ vUv=position*.5+.5; gl_Position=vec4(position,0.,1.); }`;
// copy a region of one texture into the current target (used for undo snapshots)
const F_COPY = `precision highp float; in vec2 vUv; uniform sampler2D uSrc; uniform vec4 uSrcRect; out vec4 o;
void main(){ o=texture(uSrc, uSrcRect.xy+vUv*uSrcRect.zw); }`;
// paint → plain 8-bit colour (un-premultiplied), for saving / eyedropper
const F_UNPRE = `precision highp float; in vec2 vUv; uniform sampler2D uSrc; uniform vec4 uSrcRect; out vec4 o;
void main(){ vec4 p=texture(uSrc, uSrcRect.xy+vUv*uSrcRect.zw); vec3 c=p.a>0.0001?p.rgb/p.a:vec3(0.);
  c=mix(c*12.92, 1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055, step(.0031308,c));   // linear → sRGB
  o=vec4(clamp(c,0.,1.), clamp(p.a,0.,1.)); }`;
// 8-bit saved image → premultiplied paint (or → film thickness)
const F_LOAD = `precision highp float; in vec2 vUv; uniform sampler2D uSrc; uniform float uFilm; out vec4 o;
void main(){ vec4 s=texture(uSrc,vUv); vec3 c=s.rgb;
  c=mix(c/12.92, pow((c+.055)/1.055,vec3(2.4)), step(.04045,c));                  // sRGB → linear
  if(uFilm>.5) o=vec4(s.a*.15,0.,0.,0.); else o=vec4(c*s.a, s.a); }`;
const F_DRY = `precision highp float; in vec2 vUv; uniform float uAmt; out vec4 o; void main(){ o=vec4(0., uAmt, 0., 0.); }`;
const F_CLEAR = `precision highp float; out vec4 o; void main(){ o=vec4(0.); }`;

function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283 * v); }

export class PaintGPU {
  constructor(renderer) {
    this.r = renderer;
    const ext = renderer.extensions;
    this.floatOK = !!(ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'));
    if (this.floatOK) { ext.get('EXT_color_buffer_float'); ext.get('EXT_float_blend'); }
    this.paintType = this.floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    // splats
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.splatGeo = g; this.makeBuf(4096);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);   // drawn off-screen into paint, never culled
    const n = new Uint8Array(256 * 256 * 4); for (let i = 0; i < n.length; i++) n[i] = Math.random() * 255;
    this.noise = new THREE.DataTexture(n, 256, 256, THREE.RGBAFormat); this.noise.wrapS = this.noise.wrapT = THREE.RepeatWrapping;
    this.noise.magFilter = this.noise.minFilter = THREE.LinearFilter; this.noise.needsUpdate = true;
    const su = () => ({ uSize: { value: new THREE.Vector2() }, uColor: { value: new THREE.Color() }, uP: { value: 3 }, uGrain: { value: .4 },
      uFilm: { value: 0 }, uWet: { value: 1 }, uMetal: { value: 0 }, uNoise: { value: this.noise } });
    const raw = (vs, fs, uniforms, blend) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, uniforms,
      depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide, ...blend });
    this.mPaint = raw(V_SPLAT, F_SPLAT, su(), { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
    this.mFilm = raw(V_SPLAT, F_SPLAT, su(), { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
    this.mFilm.uniforms.uFilm.value = 1;
    this.splatMesh = new THREE.Mesh(g, this.mPaint); this.splatMesh.frustumCulled = false;
    this.splatScene = new THREE.Scene(); this.splatScene.add(this.splatMesh);
    // full-screen helpers
    const qg = new THREE.BufferGeometry(); qg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), 2));
    const nob = { blending: THREE.NoBlending, transparent: false };
    this.mCopy = raw(V_QUAD, F_COPY, { uSrc: { value: null }, uSrcRect: { value: new THREE.Vector4(0, 0, 1, 1) } }, nob);
    this.mUnpre = raw(V_QUAD, F_UNPRE, { uSrc: { value: null }, uSrcRect: { value: new THREE.Vector4(0, 0, 1, 1) } }, nob);
    this.mLoad = raw(V_QUAD, F_LOAD, { uSrc: { value: null }, uFilm: { value: 0 } }, nob);
    this.mClear = raw(V_QUAD, F_CLEAR, {}, nob);
    this.mDry = raw(V_QUAD, F_DRY, { uAmt: { value: 0 } }, { blending: THREE.CustomBlending, blendEquation: THREE.ReverseSubtractEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    qg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    this.quad = new THREE.Mesh(qg, this.mCopy); this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad);
    this.surfaces = new Set(); this.drips = []; this.pool = []; this.dripsOn = true; this.dryAcc = 0;
    this.fx = 1; this.poolMax = 24;              // set by the Quality setting
  }

  makeBuf(n) {   // instance buffer for splats (a new GL buffer when it has to grow)
    this.cap = n; this.ibuf = new THREE.InstancedInterleavedBuffer(new Float32Array(n * 8), 8); this.ibuf.setUsage(THREE.DynamicDrawUsage);
    this.splatGeo.setAttribute('iA', new THREE.InterleavedBufferAttribute(this.ibuf, 4, 0)); this.splatGeo.setAttribute('iB', new THREE.InterleavedBufferAttribute(this.ibuf, 4, 4));
  }
  // ---------------------------------------------------------------- surfaces
  rt(w, h, type) {
    const t = new THREE.WebGLRenderTarget(w, h, { type, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false });
    t.texture.colorSpace = THREE.NoColorSpace; return t;
  }
  // gives S: S.cw, S.ch, S.paintRT, S.filmRT, S.material (put it on the mesh that shows the paint)
  attach(S, w, h, { bump = null, gloss = 0, maps = null } = {}) {
    S.cw = w; S.ch = h; S.paintRT = this.rt(w, h, this.paintType); S.filmRT = this.rt(w, h, THREE.UnsignedByteType);
    S.batch = []; S.bb = null; S.wetGrid = new Float32Array(Math.ceil(w / 4) * Math.ceil(h / 4)); S.wgW = Math.ceil(w / 4);
    S.tcols = Math.ceil(w / PAINT_TILE); S.trows = Math.ceil(h / PAINT_TILE); S.painted = false;
    S.material = this.displayMaterial(S, bump, gloss, maps);
    this.clear(S, true); this.surfaces.add(S); return S;
  }
  detach(S) { if (!S.paintRT) return; S.paintRT.dispose(); S.filmRT.dispose(); S.material.dispose(); this.surfaces.delete(S); this.drips = this.drips.filter(d => d.S !== S); }
  displayMaterial(S, bump, gloss, maps) {
    const m = new THREE.MeshPhongMaterial({ map: S.paintRT.texture, transparent: true, depthWrite: false, shininess: 26, specular: new THREE.Color(.32, .32, .32),
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    if (maps) { m.normalMap = maps.normal; m.aoMap = maps.orm; m.aoMapIntensity = 1; }   // baked by scenefx.js: the paint follows the wall's relief
    else if (bump) { const b = bump.clone(); b.colorSpace = THREE.NoColorSpace; b.repeat.set(1, 1); b.offset.set(0, 0); b.needsUpdate = true;
      m.bumpMap = b; m.bumpScale = 2.2; m.aoMap = b; m.aoMapIntensity = .85; }
    const filmTex = S.filmRT.texture, size = new THREE.Vector2(S.cw, S.ch);
    m.onBeforeCompile = sh => {
      sh.uniforms.tFilm = { value: filmTex }; sh.uniforms.tNoise = { value: this.noise }; sh.uniforms.uTexSize = { value: size }; sh.uniforms.uGloss = { value: gloss };
      sh.fragmentShader = 'uniform sampler2D tFilm, tNoise; uniform vec2 uTexSize; uniform float uGloss;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', `
          vec4 P = texture2D( map, vMapUv );
          float cov = clamp( P.a, 0., 1. );
          vec3 pc = P.rgb / max( P.a, 1e-4 );
          pc = max( pc, vec3( .006 ) );          // real black paint still reflects a little — the wall's shape stays readable
          diffuseColor = vec4( pc, cov );
          vec4 Fm = texture2D( tFilm, vMapUv );`)
        .replace('#include <specularmap_fragment>', `
          float wet = clamp( Fm.g * 1.6, 0., 1. );
          // wet paint = small sharp glints, not a broad grey film (that made fresh black look lighter than dry black)
          float specularStrength = ( .12 + wet * .22 + uGloss ) * cov;`)
        .replace('#include <lights_phong_fragment>', `
          #include <lights_phong_fragment>
          material.specularShininess = mix( 22.0, 160.0, wet * cov );`)
        .replace('#include <opaque_fragment>', `
          float met = clamp( Fm.b / max( Fm.r, 1e-3 ), 0., 1. ) * cov;
          if( met > .01 ){ float fl = smoothstep( .82, .98, texture2D( tNoise, vMapUv * uTexSize / 256. * 1.7 ).g );
            outgoingLight = mix( outgoingLight, outgoingLight * .85 + vec3( fl * .35 + .05 ), met ); }
          #include <opaque_fragment>`);
    };
    m.customProgramCacheKey = () => 'benchpaint' + (maps ? 'n' : bump ? 'b' : '');
    return m;
  }

  // ---------------------------------------------------------------- low-level passes
  withTarget(target, x, y, w, h, fn) {
    const r = this.r, prevT = r.getRenderTarget(), prevAuto = r.autoClear;
    target.viewport.set(x, y, w, h); target.scissor.set(x, y, w, h); target.scissorTest = true;
    r.autoClear = false; r.setRenderTarget(target); fn(); r.setRenderTarget(prevT); r.autoClear = prevAuto;
    target.viewport.set(0, 0, target.width, target.height); target.scissorTest = false;
  }
  quadPass(mat, target, x, y, w, h) { this.quad.material = mat; this.withTarget(target, x, y, w, h, () => this.r.render(this.quadScene, this.cam)); }
  clear(S, quiet) {
    for (const t of [S.paintRT, S.filmRT]) this.quadPass(this.mClear, t, 0, 0, S.cw, S.ch);
    S.wetGrid.fill(0); S.painted = false; this.drips = this.drips.filter(d => d.S !== S); S.batch.length = 0; S.bb = null;
  }

  // ---------------------------------------------------------------- undo snapshots (per 512 tile, 8-bit)
  tileRect(S, i) { const tx = i % S.tcols, ty = Math.floor(i / S.tcols), x = tx * PAINT_TILE, y = ty * PAINT_TILE;
    return { x, y, w: Math.min(PAINT_TILE, S.cw - x), h: Math.min(PAINT_TILE, S.ch - y) }; }
  takeTile() { return this.pool.pop() || { p: this.rt(PAINT_TILE, PAINT_TILE, THREE.UnsignedByteType), f: this.rt(PAINT_TILE, PAINT_TILE, THREE.UnsignedByteType) }; }
  giveTiles(snaps) { if (!snaps) return; for (const v of snaps.values()) { if (this.pool.length < this.poolMax) this.pool.push(v.buf); else { v.buf.p.dispose(); v.buf.f.dispose(); } } }
  snapshot(S, x0, y0, x1, y1, snaps) {
    if (!snaps) return;
    const a = Math.max(0, Math.floor(x0 / PAINT_TILE)), b = Math.min(S.tcols - 1, Math.floor(x1 / PAINT_TILE)),
      u = Math.max(0, Math.floor(y0 / PAINT_TILE)), v = Math.min(S.trows - 1, Math.floor(y1 / PAINT_TILE));
    for (let ty = u; ty <= v; ty++) for (let tx = a; tx <= b; tx++) {
      const i = ty * S.tcols + tx, key = S.key + ':' + i; if (snaps.has(key)) continue;
      const R = this.tileRect(S, i), buf = this.takeTile(), gy = S.ch - R.y - R.h;   // GL rows run bottom-up
      for (const [src, dst] of [[S.paintRT, buf.p], [S.filmRT, buf.f]]) {
        this.mCopy.uniforms.uSrc.value = src.texture; this.mCopy.uniforms.uSrcRect.value.set(R.x / S.cw, gy / S.ch, R.w / S.cw, R.h / S.ch);
        this.quadPass(this.mCopy, dst, 0, 0, R.w, R.h);
      }
      snaps.set(key, { S, i, buf });
    }
  }
  restore(snaps) {
    for (const { S, i, buf } of snaps.values()) {
      if (!this.surfaces.has(S)) continue;
      const R = this.tileRect(S, i), gy = S.ch - R.y - R.h;
      for (const [src, dst] of [[buf.p, S.paintRT], [buf.f, S.filmRT]]) {
        this.mCopy.uniforms.uSrc.value = src.texture; this.mCopy.uniforms.uSrcRect.value.set(0, 0, R.w / PAINT_TILE, R.h / PAINT_TILE);
        this.quadPass(this.mCopy, dst, R.x, gy, R.w, R.h);
      }
    }
  }
  snapshotAll(S, snaps) { this.snapshot(S, 0, 0, S.cw - 1, S.ch - 1, snaps); }
  // copy the CURRENT state of the same tiles another snapshot covers (used for redo)
  snapshotLike(snaps) {
    const out = new Map();
    for (const { S, i } of snaps.values()) { if (!this.surfaces.has(S)) continue; const R = this.tileRect(S, i); this.snapshot(S, R.x, R.y, R.x + R.w - 1, R.y + R.h - 1, out); }
    return out;
  }

  // ---------------------------------------------------------------- read / write as ordinary images
  // the paint as a normal (un-premultiplied, sRGB) 8-bit canvas — for saving, posting, the eyedropper
  readCanvas(S, x = 0, y = 0, w = S.cw, h = S.ch) {
    const tmp = this.rt(w, h, THREE.UnsignedByteType), gy = S.ch - y - h;
    this.mUnpre.uniforms.uSrc.value = S.paintRT.texture; this.mUnpre.uniforms.uSrcRect.value.set(x / S.cw, gy / S.ch, w / S.cw, h / S.ch);
    this.quadPass(this.mUnpre, tmp, 0, 0, w, h);
    const px = new Uint8Array(w * h * 4); this.r.readRenderTargetPixels(tmp, 0, 0, w, h, px); tmp.dispose();
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), img = g.createImageData(w, h), row = w * 4;
    for (let j = 0; j < h; j++) img.data.set(px.subarray((h - 1 - j) * row, (h - j) * row), j * row);   // flip: GL is bottom-up
    g.putImageData(img, 0, 0); return c;
  }
  // draw a saved image (canvas / ImageBitmap) back in as paint
  load(S, image) {
    // through a canvas: ImageBitmaps ignore the vertical flip on some browsers (iPad Safari)
    const cv = document.createElement('canvas'); cv.width = S.cw; cv.height = S.ch; cv.getContext('2d').drawImage(image, 0, 0, S.cw, S.ch);
    const tex = new THREE.Texture(cv); tex.colorSpace = THREE.NoColorSpace; tex.flipY = true; tex.premultiplyAlpha = false; tex.needsUpdate = true;
    this.mLoad.uniforms.uSrc.value = tex;
    this.mLoad.uniforms.uFilm.value = 0; this.quadPass(this.mLoad, S.paintRT, 0, 0, S.cw, S.ch);
    this.mLoad.uniforms.uFilm.value = 1; this.quadPass(this.mLoad, S.filmRT, 0, 0, S.cw, S.ch);
    tex.dispose(); S.painted = true;
  }

  // ---------------------------------------------------------------- spraying
  // o: { cap (CAP_PHYS + size), color THREE.Color (linear), metallic, pressure 0..1+, distance 0..1, size, tilt {t,az}, px }
  radius(o) { return o.cap.R * MM * o.px * (o.size || 1) * (.55 + o.distance * 1.05) * (.86 + .14 * Math.min(1, o.pressure)); }
  beginStroke(st) { st.spitDone = false; st.nDrips = 0; }
  // spray for dt seconds while the nozzle glides from (x0,y0) to (x1,y1) on S (texels, y down)
  emit(S, x0, y0, x1, y1, dt, o, st) {
    const c = o.cap, P = Math.max(.02, o.pressure), D = .55 + o.distance * 1.05, R = this.radius(o);
    const far = Math.max(0, o.distance - .35) / .65, near = Math.max(0, .35 - o.distance) / .35;
    const out = [];
    if (!st.spitDone) { st.spitDone = true;                       // a cap often spits a few heavy blobs when you first press
      if (Math.random() < c.spit * (1.2 - P * .4)) { const n = 2 + (Math.random() * 6 | 0);
        for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * R * .7, d = (1.4 + Math.random() * 2.2) * c.dsize;
          out.push(x1 + Math.cos(a) * r, y1 + Math.sin(a) * r, d, d, 0, .95, Math.random(), 1); } } }
    const build = c.build * 2.1 * Math.pow(P, 1.65) / (D * D) * 1.15;
    o.grain = c.grain * Math.max(.15, 1.25 - .9 * Math.min(1.25, P));      // high pressure atomises evenly → fewer gaps
    const hz = R > 60 ? 150 : 240, n = Math.max(1, Math.round(dt * hz)), aBody = 1 - Math.exp(-build / hz);
    let rx = R, ry = R, ang = 0, ox = 0, oy = 0;
    if (c.flat && c.flat < 1) { ry = R * c.flat; ang = -.35; }
    if (o.tilt && o.tilt.t > .05) { const m = Math.min(1, o.tilt.t); ang = o.tilt.az; rx = R * (1 + m * .7); ox = Math.cos(ang) * R * .25 * m; oy = Math.sin(ang) * R * .25 * m; }
    const aO = 1 - Math.exp(-build * c.overAmt * (1 + far) / hz);
    for (let i = 0; i < n; i++) {
      const f = (i + 1) / n, x = x0 + (x1 - x0) * f + ox, y = y0 + (y1 - y0) * f + oy;
      out.push(x, y, rx, ry, ang, aBody, Math.random(), 0);
      out.push(x, y, rx * c.over, ry * c.over, ang, aO, Math.random(), 2);
      this.addWet(S, x, y, R, aBody * (1 + near * .8), o, st);
    }
    const area = Math.PI * R * R / 1000;
    // visible droplets
    let cnt = Math.min(3000, this.fx * c.drops * area * dt * (.35 + .65 * Math.min(1, P)) * (1 + far * .6)), k = Math.floor(cnt) + (Math.random() < cnt % 1 ? 1 : 0);
    const dScale = c.dsize * (1.3 - .3 * Math.min(1, P)) * (1 - far * .25), dAlpha = .85 * (1 - far * .45), ca = Math.cos(ang), sa = Math.sin(ang);
    while (k-- > 0) {
      const f = Math.random(), bx = x0 + (x1 - x0) * f + ox, by = y0 + (y1 - y0) * f + oy; let px, py;
      if (Math.random() < .72) { let r; do { r = Math.sqrt(Math.random()) * 1.7; } while (Math.random() > Math.exp(-Math.pow(r, c.p) * 1.25));
        const a = Math.random() * 6.283; px = Math.cos(a) * r; py = Math.sin(a) * r; }
      else { const a = Math.random() * 6.283, r = Math.abs(gauss()) * c.over * .62; px = Math.cos(a) * r; py = Math.sin(a) * r; }
      const rr = Math.hypot(px, py); px *= rx; py *= ry; if (ang) [px, py] = [px * ca - py * sa, px * sa + py * ca];
      const d = Math.max(.45, dScale * Math.exp(gauss() * .4) * (rr > 1.2 ? .75 : 1));
      out.push(bx + px, by + py, d, d, 0, dAlpha * (.45 + .45 * Math.random()) * (rr < .8 ? .45 : 1), Math.random(), 1);
    }
    // fine atomised dust — the fuzzy dotted fringe of real spray
    let dust = Math.min(6000, this.fx * c.dust * 3.2 * area * dt * (.3 + .7 * Math.min(1, P)) * (1 + far * .9)), m = Math.floor(dust) + (Math.random() < dust % 1 ? 1 : 0);
    const dsz = (.85 + .3 * (1 - Math.min(1, P))) * (1 - far * .15), dal = .32 * (1 - far * .3) / Math.sqrt(this.fx);   // fewer dots → each a touch stronger
    while (m-- > 0) {
      const f = Math.random(), bx = x0 + (x1 - x0) * f + ox, by = y0 + (y1 - y0) * f + oy;
      let r; do { r = .55 + Math.random() * (c.over * .9); } while (Math.random() > Math.exp(-Math.pow(Math.max(0, r - .7) / (c.over * .38), 2)));
      const a = Math.random() * 6.283; let px = Math.cos(a) * r * rx, py = Math.sin(a) * r * ry; if (ang) [px, py] = [px * ca - py * sa, px * sa + py * ca];
      out.push(bx + px, by + py, Math.max(.4, dsz * Math.exp(gauss() * .35)), 0, 0, dal * (.4 + .6 * Math.random()), Math.random(), 1);
    }
    for (let i = 3; i < out.length; i += 8) if (out[i] === 0) out[i] = out[i - 1];   // round dust
    const sp = Math.hypot(x1 - x0, y1 - y0) / Math.max(dt, 1e-3); st.v = st.v == null ? sp : st.v + (sp - st.v) * Math.min(1, dt * 8);
    st.age = (st.age || 0) + dt;
    this.queue(S, out, o, R * c.over * 1.4);
    // spray near a corner carries onto the neighbouring wall, unfolded across the seam
    if (S.nb && this.mapTo) {
      const reach = R * c.over * 1.5;
      if (x1 < reach || y1 < reach || x1 > S.cw - reach || y1 > S.ch - reach)
        for (const S2 of S.nb) { const mp = this.mapTo(S, x1, y1, S2), dx = mp.x - x1, dy = mp.y - y1;
          if (mp.x < -reach || mp.y < -reach || mp.x > S2.cw + reach || mp.y > S2.ch + reach) continue;
          const moved = out.slice(); for (let i = 0; i < moved.length; i += 8) { moved[i] += dx; moved[i + 1] += dy; }
          this.queue(S2, moved, o, R * c.over * 1.4); }
    }
  }
  queue(S, arr, o, pad) {
    if (!arr.length) return;
    if (S.batch.length && (S.bColor !== o.color || S.bMetal !== (o.metallic || 0) || S.bCap !== o.cap)) this.flushSurface(S);
    S.bColor = o.color; S.bMetal = o.metallic || 0; S.bCap = o.cap; S.bGrain = o.grain;
    for (let i = 0; i < arr.length; i += 8) {
      const x = arr[i], y = arr[i + 1], r = Math.max(arr[i + 2], arr[i + 3]) * 1.7;
      if (x + r < 0 || y + r < 0 || x - r > S.cw || y - r > S.ch) continue;
      for (let k = 0; k < 8; k++) S.batch.push(arr[i + k]);
      if (!S.bb) S.bb = [x - r, y - r, x + r, y + r]; else { const b = S.bb; if (x - r < b[0]) b[0] = x - r; if (y - r < b[1]) b[1] = y - r; if (x + r > b[2]) b[2] = x + r; if (y + r > b[3]) b[3] = y + r; }
    }
    S.painted = true; S.wetUntil = performance.now() + (S.dryTime || 10) * 1000 * 1.1;
    if (S.batch.length > 320000) this.flushSurface(S);         // keep each draw a sensible size
  }
  // draw everything queued (call once a frame)
  flush(snaps) { let any = false; for (const S of this.surfaces) if (S.batch.length) { this.flushSurface(S, snaps); any = true; } return any; }
  flushSurface(S, snaps) {
    if (!S.batch.length) return;
    const snapTo = snaps || this.curSnaps;
    if (S.bb) this.snapshot(S, S.bb[0], S.bb[1], S.bb[2], S.bb[3], snapTo);
    const n = S.batch.length / 8;
    if (n > this.cap) this.makeBuf(Math.ceil(n * 1.5));
    this.ibuf.array.set(S.batch); this.ibuf.needsUpdate = true; this.splatGeo.instanceCount = n;
    const cap = S.bCap || { p: 3, grain: .4 };
    for (const [mat, target] of [[this.mPaint, S.paintRT], [this.mFilm, S.filmRT]]) {
      const u = mat.uniforms; u.uSize.value.set(S.cw, S.ch); u.uColor.value.copy(S.bColor || new THREE.Color(0, 0, 0)); u.uP.value = cap.p; u.uGrain.value = S.bGrain ?? cap.grain;
      u.uWet.value = S.bWet || 1; u.uMetal.value = S.bMetal || 0;
      this.splatMesh.material = mat; this.withTarget(target, 0, 0, S.cw, S.ch, () => this.r.render(this.splatScene, this.cam));
    }
    S.batch.length = 0; S.bb = null; S.bWet = 1;
  }

  // ---------------------------------------------------------------- wet paint, drips, drying
  addWet(S, x, y, R, a, o, st) {
    if (!this.dripsOn) return;
    const g = S.wetGrid, gw = S.wgW, cx = x / 4 | 0, cy = y / 4 | 0, rr = Math.max(1, R * .3 / 4 | 0);
    const th = 2.4 / ((o.cap.drip || 1) * (S.dripMul || 1));
    for (let j = -rr; j <= rr; j++) for (let i = -rr; i <= rr; i++) {
      const X = cx + i, Y = cy + j; if (X < 0 || Y < 0 || X >= gw || Y * gw >= g.length) continue;
      const k = Y * gw + X; g[k] += a * (1 - Math.hypot(i, j) / (rr + 1));
      if (g[k] > th && this.drips.length < 40 && Math.random() < .12 && st.v != null && st.v < R * 1.6 && (st.age || 0) > .25) {   // only when the can lingers
        st.nDrips = (st.nDrips || 0) + 1; if (st.nDrips > 7) { g[k] = th * .5; continue; }
        const vol = (g[k] - th) * 2 + .8; g[k] = th * .3;
        const fx = (Math.random() * 2 - 1) * .62, edge = Math.sqrt(1 - fx * fx) * .82, sz = Math.pow(o.cap.R / 100, .35);
        const k2 = o.px / 1000 * 2.5;                              // mm → texels (≥ readable on screen)
        this.drips.push({ S, x: x + fx * R, y: y + edge * R, v: 0, age: 0, vol: (vol * 1.4 + 2.5 + Math.random() * 3) * sz,
          w: Math.max(1.1, (1.5 + Math.random() * 1.6) * sz * k2), k: o.px / 1000, color: o.color, metallic: o.metallic || 0, cap: o.cap, snaps: st.snaps, wob: Math.random() * 6 });
        if (this.onDrip) this.onDrip();
      }
    }
  }
  update(dt) {
    let changed = this.drips.length > 0;
    // cool the wet grids
    const kc = Math.exp(-dt / 1.2);
    for (const S of this.surfaces) { const g = S.wetGrid; if (!S.painted) continue; for (let i = 0; i < g.length; i++) if (g[i]) g[i] = g[i] * kc < .01 ? 0 : g[i] * kc; }
    // drips run down
    if (this.drips.length) {
      const keep = [];
      for (const d of this.drips) {
        d.age += dt; const S = d.S, k = d.k * 1000 / 1000;          // texels per mm
        const visc = Math.exp(-d.age / ((S.dryTime || 10) * .6));
        const target = (30 + d.vol * 14) * (S.dripMul || 1) * visc * k;  // mm/s → texels/s
        d.v += (target - d.v) * Math.min(1, dt * 3);
        const dy = d.v * dt, y0 = d.y; d.y += dy; d.x += Math.sin(d.y * .045 / k + d.wob) * dy * .035;
        const w = d.w * (.7 + .3 * Math.min(1, d.vol / 4)), arr = [];
        for (let y = y0; y < d.y; y += Math.max(.5, w * .5)) arr.push(d.x, y, w, w * 1.05, 0, .92, Math.random(), 3);
        d.vol -= (dy / k) * (w / (k * 2.5)) * .009;
        const alive = d.vol > .25 && (d.age < .5 || d.v > 1.5 * k) && d.y < S.ch - 2;
        if (!alive) arr.push(d.x, d.y + w * .4, w * 1.45, w * 1.75, 0, .95, Math.random(), 3);   // the bead at the end
        if (arr.length) { const o = { color: d.color, metallic: d.metallic, cap: { p: 2, grain: 0, R: 1 } };
          if (S.batch.length && (S.bColor !== d.color || S.bCap !== o.cap)) this.flushSurface(S);
          S.bWet = 1.6; this.queue(S, arr, o, w * 2); this.flushSurface(S, d.snaps); }
        if (alive) keep.push(d);
      }
      this.drips = keep;
    }
    // drying: wet sheen fades (porous walls dry faster)
    this.dryAcc += dt;
    if (this.dryAcc >= .2) {
      const now = performance.now();
      for (const S of this.surfaces) if (S.painted && now < (S.wetUntil || 0)) { this.mDry.uniforms.uAmt.value = this.dryAcc / (S.dryTime || 10); this.quadPass(this.mDry, S.filmRT, 0, 0, S.cw, S.ch); changed = true; }
      this.dryAcc = 0;
    }
    return changed;
  }
  get busy() { return this.drips.length > 0; }
}
