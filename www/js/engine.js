// WebGL2-композитор: слои -> эффекты -> смешивание. Текстуры в premultiplied alpha.
import { evalProp, fullMatrix } from './core.js';

const VS = `#version 300 es
layout(location=0) in vec2 p; uniform mat3 m; out vec2 uv;
void main(){ uv=p; vec3 q=m*vec3(p,1.); gl_Position=vec4(q.xy,0.,1.); }`;
const FULL = `#version 300 es
layout(location=0) in vec2 p; out vec2 uv;
void main(){ uv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;
const H = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D t;
vec3 un(vec4 c){ return c.a>0. ? c.rgb/c.a : vec3(0.); }
const vec3 LUMA=vec3(.2126,.7152,.0722);
`;
const FS = {
  source: H + `uniform sampler2D mask; uniform float hasMask, weight;
    void main(){ vec4 c=texture(t,uv); if(hasMask>.5) c*=texture(mask,uv).a; o=c*weight; }`,
  copy: H + `uniform float k; void main(){ o=texture(t,uv)*k; }`,
  blur: H + `uniform vec2 d;
    void main(){ vec4 s=vec4(0.); float w=0.;
      for(int i=-12;i<=12;i++){ float x=float(i)/12.; float g=exp(-x*x*3.); s+=texture(t,uv+d*x)*g; w+=g; }
      o=s/w; }`,
  bright: H + `uniform float th;
    void main(){ vec4 c=texture(t,uv); float l=dot(un(c),LUMA); o=c*smoothstep(th-.1,th+.1,l); }`,
  add: H + `uniform sampler2D t2; uniform float k;
    void main(){ vec4 a=texture(t,uv), b=texture(t2,uv)*k; o=vec4(a.rgb+b.rgb, clamp(a.a+b.a*(1.-a.a),0.,1.)); }`,
  rgbsplit: H + `uniform vec2 d;
    void main(){ vec4 r=texture(t,uv-d), g=texture(t,uv), b=texture(t,uv+d); o=vec4(r.r,g.g,b.b,max(g.a,max(r.a,b.a))); }`,
  chroma_ab: H + `uniform float k;
    void main(){ vec2 v=uv-.5; vec2 d=v*dot(v,v)*k; vec4 s=vec4(0.); 
      vec4 r=texture(t,uv-d), g=texture(t,uv), b=texture(t,uv+d); o=vec4(r.r,g.g,b.b,max(g.a,max(r.a,b.a))); }`,
  color: H + `uniform float exposure,brightness,contrast,saturation,temperature,tint,hue;
    void main(){ vec4 s=texture(t,uv); vec3 c=un(s)*exp2(exposure);
      c+=brightness; c=(c-.5)*contrast+.5;
      c*=vec3(1.+.3*temperature, 1.+.3*tint, 1.-.3*temperature);
      c=mix(vec3(dot(c,LUMA)),c,saturation);
      float a=radians(hue); vec3 k=vec3(.57735);
      c=c*cos(a)+cross(k,c)*sin(a)+k*dot(k,c)*(1.-cos(a));
      o=vec4(clamp(c,0.,1.)*s.a, s.a); }`,
  curves: H + `uniform sampler2D lut; uniform float k;
    float f(float v,int ch){ float x=(v*255.+.5)/256.; return texture(lut,vec2(x,.5))[ch]; }
    void main(){ vec4 s=texture(t,uv); vec3 c=clamp(un(s),0.,1.);
      vec3 r=vec3(f(c.r,0),f(c.g,1),f(c.b,2)); o=vec4(mix(c,r,k)*s.a, s.a); }`,
  chromakey: H + `uniform vec3 key; uniform float similarity,smoothness,spill;
    vec2 cc(vec3 c){ return vec2(-.1146*c.r-.3854*c.g+.5*c.b, .5*c.r-.4542*c.g-.0458*c.b); }
    void main(){ vec4 s=texture(t,uv); vec3 c=un(s); float d=distance(cc(c),cc(key));
      float a=smoothstep(similarity*.5, similarity*.5+smoothness, d);
      float sp=(1.-smoothstep(similarity*.5, similarity*.5+smoothness+spill*.3, d))*spill;
      c=mix(c, vec3(dot(c,LUMA)), sp); o=vec4(c*s.a*a, s.a*a); }`,
  blend: H + `uniform sampler2D base; uniform float opacity; uniform int mode;
    void main(){ vec4 s=texture(t,uv)*opacity, b=texture(base,uv); vec3 cs=un(s), cb=un(b), m=cs;
      if(mode==1) m=cb*cs; else if(mode==2) m=cb+cs-cb*cs; else if(mode==3) m=min(cb+cs,1.);
      else if(mode==4) m=mix(2.*cb*cs, 1.-2.*(1.-cb)*(1.-cs), step(.5,cb));
      else if(mode==5) m=abs(cb-cs);
      o=vec4(s.rgb*(1.-b.a)+b.rgb*(1.-s.a)+s.a*b.a*m, s.a+b.a*(1.-s.a)); }`,
};
export const BLENDS = ['normal', 'multiply', 'screen', 'add', 'overlay', 'difference'];
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

// Монотонная кубическая интерполяция точек кривой -> 256 значений
export function curveTable(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0]), n = p.length;
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d[i] = (p[i + 1][1] - p[i][1]) / Math.max(1e-6, p[i + 1][0] - p[i][0]);
  for (let i = 0; i < n; i++) m[i] = i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 / (1 / d[i - 1] + 1 / d[i]);
  return Array.from({ length: 256 }, (_, j) => {
    const x = j / 255;
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0;
    while (x > p[i + 1][0]) i++;
    const h = p[i + 1][0] - p[i][0], u = (x - p[i][0]) / h, u2 = u * u, u3 = u2 * u;
    const y = (2 * u3 - 3 * u2 + 1) * p[i][1] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * p[i + 1][1] + (u3 - u2) * h * m[i + 1];
    return Math.min(1, Math.max(0, y));
  });
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('WebGL2 не поддерживается этим устройством');
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.init(); this.onRestore?.(); });
    this.init();
  }
  init() {
    const gl = this.gl;
    this.programs = {}; this.fbos = {}; this.textures = new Map(); this.rasters = new Map(); this.w = 0;
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  program(name) {
    if (this.programs[name]) return this.programs[name];
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, name === 'source' ? VS : FULL], [gl.FRAGMENT_SHADER, FS[name]]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    return this.programs[name] = { p, loc: {} };
  }
  texture() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  upload(key, source, version) {
    const gl = this.gl;
    let e = this.textures.get(key);
    if (!e) this.textures.set(key, e = { tex: this.texture(), version: null });
    if (e.version !== version || version === null) {
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      e.version = version;
    }
    return e.tex;
  }
  resize(w, h) {
    if (this.w === w && this.h === h) return;
    const gl = this.gl;
    for (const f of Object.values(this.fbos)) { gl.deleteFramebuffer(f.fb); gl.deleteTexture(f.tex); }
    this.fbos = {}; this.w = this.canvas.width = w; this.h = this.canvas.height = h;
  }
  fbo(name) {
    if (this.fbos[name]) return this.fbos[name];
    const gl = this.gl, tex = this.texture(), fb = gl.createFramebuffer();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.w, this.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return this.fbos[name] = { fb, tex, name };
  }
  target(f, clear = true) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f && f.fb); gl.viewport(0, 0, this.w, this.h);
    if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  }
  draw(name, textures, uniforms = {}) {
    const gl = this.gl, pr = this.program(name);
    gl.useProgram(pr.p);
    const loc = n => pr.loc[n] !== undefined ? pr.loc[n] : (pr.loc[n] = gl.getUniformLocation(pr.p, n));
    Object.entries(textures).forEach(([n, tex], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc(n), i); });
    gl.activeTexture(gl.TEXTURE0);
    for (const [n, v] of Object.entries(uniforms)) {
      if (n === 'mode') gl.uniform1i(loc(n), v);
      else if (n === 'm') gl.uniformMatrix3fv(loc(n), false, v);
      else if (typeof v === 'number') gl.uniform1f(loc(n), v);
      else if (v.length === 2) gl.uniform2fv(loc(n), v);
      else gl.uniform3fv(loc(n), v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // Растр текста/фигуры в canvas (кэшируется по содержимому)
  raster(layer, t, pixelScale) {
    const res = Math.min(3, Math.max(0.25, Math.ceil(pixelScale * 4) / 4));
    let key, paint;
    if (layer.type === 'text') {
      const s = layer.text, reveal = Math.round(s.content.length * evalProp(layer.props.reveal, t) / 100);
      key = JSON.stringify([s, reveal, res, document.fonts.size]);
      paint = c => {
        const x = c.getContext('2d'), font = `${s.bold ? '700' : '400'} ${s.size}px ${/^f_/.test(s.font) ? `"${s.font}"` : s.font}`;
        const lines = s.content.split('\n'), pad = s.strokeWidth + s.size * 0.3, lh = s.size * 1.2;
        x.font = font;
        const w = Math.ceil(Math.max(1, ...lines.map(l => x.measureText(l).width)) + pad * 2), h = Math.ceil(lines.length * lh + pad * 2);
        const k = Math.min(res, 4096 / Math.max(w, h));
        c.width = Math.ceil(w * k); c.height = Math.ceil(h * k); c.lw = w; c.lh = h;
        x.scale(k, k); x.font = font; x.textBaseline = 'middle'; x.textAlign = 'left'; x.lineJoin = 'round';
        let left = reveal;
        lines.forEach((line, i) => {
          const full = x.measureText(line).width, sx = s.align === 'left' ? pad : s.align === 'right' ? w - pad - full : (w - full) / 2;
          const part = line.slice(0, Math.max(0, left)); left -= line.length + 1;
          const y = pad + lh * (i + 0.5);
          if (s.strokeWidth > 0) { x.strokeStyle = s.stroke; x.lineWidth = s.strokeWidth * 2; x.strokeText(part, sx, y); }
          x.fillStyle = s.color; x.fillText(part, sx, y);
        });
      };
    } else {
      const s = layer.shape;
      key = JSON.stringify([s, res]);
      paint = c => {
        const w = s.w + s.strokeWidth, h = s.h + s.strokeWidth, k = Math.min(res, 4096 / Math.max(w, h));
        c.width = Math.ceil(w * k); c.height = Math.ceil(h * k); c.lw = w; c.lh = h;
        const x = c.getContext('2d'); x.scale(k, k); x.translate(w / 2, h / 2);
        x.beginPath();
        if (s.kind === 'ellipse') x.ellipse(0, 0, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
        else if (s.kind === 'rect') x.roundRect(-s.w / 2, -s.h / 2, s.w, s.h, Math.min(s.radius, s.w / 2, s.h / 2));
        else {
          const n = s.kind === 'triangle' ? 3 : 10;
          for (let i = 0; i < n; i++) {
            const a = -Math.PI / 2 + i * Math.PI * 2 / n, r = s.kind === 'star' && i % 2 ? 0.45 : 1;
            x.lineTo(Math.cos(a) * s.w / 2 * r, Math.sin(a) * s.h / 2 * r);
          }
          x.closePath();
        }
        x.fillStyle = s.color; x.fill();
        if (s.strokeWidth > 0) { x.strokeStyle = s.stroke; x.lineWidth = s.strokeWidth; x.stroke(); }
      };
    }
    let e = this.rasters.get(layer.id);
    if (!e) this.rasters.set(layer.id, e = { canvas: document.createElement('canvas'), key: null });
    if (e.key !== key) { paint(e.canvas); e.key = key; }
    return e;
  }

  // Маски в координатах слоя (0..w, 0..h -> центр), рисуются в alpha
  maskTexture(layer, t, w, h) {
    const masks = layer.masks.filter(m => m.type !== 'path' || m.points.length >= 3);
    if (!masks.length) return null;
    const k = Math.min(1, 1024 / Math.max(w, h));
    const vals = masks.map(m => Object.fromEntries(Object.entries(m.props).map(([n, p]) => [n, evalProp(p, t)])));
    const key = JSON.stringify([w, h, masks.map((m, i) => [m.type, m.invert, m.curved, m.points, vals[i]])]);
    let e = this.rasters.get('mask:' + layer.id);
    if (!e) this.rasters.set('mask:' + layer.id, e = { canvas: document.createElement('canvas'), key: null });
    if (e.key !== key) {
      const c = e.canvas; c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      const x = c.getContext('2d'), tmp = document.createElement('canvas'); tmp.width = c.width; tmp.height = c.height;
      const y = tmp.getContext('2d');
      masks.forEach((m, i) => {
        const v = vals[i];
        y.setTransform(1, 0, 0, 1, 0, 0); y.globalCompositeOperation = 'source-over'; y.clearRect(0, 0, tmp.width, tmp.height);
        y.filter = v.feather > 0 ? `blur(${v.feather * k}px)` : 'none';
        y.setTransform(k, 0, 0, k, tmp.width / 2, tmp.height / 2);
        y.translate(v.x, v.y); y.rotate(v.rotation * Math.PI / 180); y.scale(v.scale / 100, v.scale / 100);
        y.beginPath();
        if (m.type === 'rect') y.rect(-w / 4, -h / 4, w / 2, h / 2);
        else if (m.type === 'ellipse') y.ellipse(0, 0, w / 4, h / 4, 0, 0, Math.PI * 2);
        else {
          const p = m.points, n = p.length;
          if (!m.curved) p.forEach((q, j) => j ? y.lineTo(q.x, q.y) : y.moveTo(q.x, q.y));
          else { // гладкая замкнутая Bezier-кривая через точки
            y.moveTo(p[0].x, p[0].y);
            for (let j = 0; j < n; j++) {
              const a = p[(j - 1 + n) % n], b = p[j], d = p[(j + 1) % n], f = p[(j + 2) % n];
              y.bezierCurveTo(b.x + (d.x - a.x) / 6, b.y + (d.y - a.y) / 6, d.x - (f.x - b.x) / 6, d.y - (f.y - b.y) / 6, d.x, d.y);
            }
          }
          y.closePath();
        }
        y.fillStyle = '#fff'; y.fill();
        if (m.invert) { y.setTransform(1, 0, 0, 1, 0, 0); y.filter = 'none'; y.globalCompositeOperation = 'source-out'; y.fillRect(0, 0, tmp.width, tmp.height); }
        x.globalCompositeOperation = i ? 'destination-in' : 'source-over'; // несколько масок пересекаются
        x.drawImage(tmp, 0, 0);
      });
      e.key = key;
    }
    return this.upload('mask:' + layer.id, e.canvas, e.key);
  }

  gauss(input, radius, outName) {
    const h = this.fbo('blurH'), out = this.fbo(outName);
    // два прохода на больших радиусах, чтобы не было «лесенки»
    const passes = radius > 24 ? 2 : 1, r = radius / Math.sqrt(passes);
    let src = input;
    for (let i = 0; i < passes; i++) {
      this.target(h); this.draw('blur', { t: src }, { d: [r / this.w, 0] });
      this.target(out); this.draw('blur', { t: h.tex }, { d: [0, r / this.h] });
      src = out.tex;
    }
    return out;
  }

  // Применить эффекты к FBO, вернуть итоговый FBO
  effects(layer, t, input, px) {
    let cur = input;
    const other = () => this.fbo(cur.name === 'fxA' ? 'fxB' : 'fxA');
    for (const fx of layer.effects) {
      if (!fx.on) continue;
      const v = Object.fromEntries(Object.entries(fx.params).map(([n, p]) => [n, evalProp(p, t)]));
      const out = other();
      if (fx.type === 'blur') {
        if (v.radius <= 0) continue;
        const b = this.gauss(cur.tex, v.radius * px, 'blurOut');
        this.target(out); this.draw('copy', { t: b.tex }, { k: 1 });
      } else if (fx.type === 'glow') {
        const br = this.fbo('bright');
        this.target(br); this.draw('bright', { t: cur.tex }, { th: v.threshold });
        const b = this.gauss(br.tex, v.radius * px, 'blurOut');
        this.target(out); this.draw('add', { t: cur.tex, t2: b.tex }, { k: v.intensity });
      } else {
        this.target(out);
        if (fx.type === 'rgbsplit') { const a = v.angle * Math.PI / 180; this.draw('rgbsplit', { t: cur.tex }, { d: [Math.cos(a) * v.amount * px / this.w, Math.sin(a) * v.amount * px / this.h] }); }
        else if (fx.type === 'chroma_ab') this.draw('chroma_ab', { t: cur.tex }, { k: v.amount / 250 });
        else if (fx.type === 'color') this.draw('color', { t: cur.tex }, v);
        else if (fx.type === 'chromakey') this.draw('chromakey', { t: cur.tex }, { key: hex(fx.color), ...v });
        else if (fx.type === 'curves') {
          const key = JSON.stringify(fx.curves);
          let lut = this.textures.get('lut:' + fx.id);
          if (lut?.version !== key) {
            const m = curveTable(fx.curves.m), ch = ['r', 'g', 'b'].map(c => curveTable(fx.curves[c]));
            const data = new Uint8ClampedArray(1024);
            for (let i = 0; i < 256; i++) { for (let c = 0; c < 3; c++) data[i * 4 + c] = ch[c][Math.round(m[i] * 255)] * 255; data[i * 4 + 3] = 255; }
            this.upload('lut:' + fx.id, new ImageData(data, 256, 1), key);
            lut = this.textures.get('lut:' + fx.id);
          }
          this.draw('curves', { t: cur.tex, lut: lut.tex }, { k: v.mix });
        }
      }
      cur = out;
    }
    return cur;
  }

  // Размер слоя в пикселях проекта и его источник
  content(project, layer, t, sources) {
    if (layer.type === 'text' || layer.type === 'shape') {
      const s = evalProp(layer.props.scale, t - layer.start) / 100;
      const r = this.raster(layer, t - layer.start, s * this.w / project.width);
      return { el: r.canvas, w: r.canvas.lw, h: r.canvas.lh, version: r.key };
    }
    const src = sources(layer);
    if (!src) return null;
    const sw = src.el.videoWidth || src.el.width, sh = src.el.videoHeight || src.el.height;
    if (!sw) return null;
    const meta = project.assets[layer.asset] || { w: sw, h: sh };
    const fit = Math.min(project.width / meta.w, project.height / meta.h);
    return { el: src.el, w: meta.w * fit, h: meta.h * fit, version: src.version };
  }

  visible(layer, time) { return !layer.hidden && time >= layer.start - 1e-6 && time < layer.start + layer.duration - 1e-6; }

  render(project, time, sources) {
    if (this.lost) return;
    const gl = this.gl, px = this.w / project.width;
    let acc = this.fbo('accA'), next = this.fbo('accB');
    this.target(acc, false);
    gl.clearColor(...hex(project.bg), 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);
    for (const layer of project.layers) {
      if (!this.visible(layer, time) || layer.type === 'audio' || layer.type === 'null') continue;
      const t = time - layer.start, opacity = evalProp(layer.props.opacity, t) / 100;
      if (layer.type === 'adjust') {
        const copy = this.fbo('adj');
        this.target(copy); this.draw('copy', { t: acc.tex }, { k: 1 });
        const out = this.effects(layer, t, copy, px);
        // смешиваем обработанный кадр с исходным по прозрачности слоя
        this.target(next); this.draw('copy', { t: acc.tex }, { k: 1 - opacity });
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        this.draw('copy', { t: out.tex }, { k: opacity });
        gl.disable(gl.BLEND);
        [acc, next] = [next, acc];
        continue;
      }
      if (opacity <= 0) continue;
      const c = this.content(project, layer, time, sources);
      if (!c) continue;
      const tex = this.upload('layer:' + layer.id, c.el, c.version);
      const mask = this.maskTexture(layer, t, c.w, c.h);
      const matrix = tm => {
        const m = fullMatrix(project, layer, tm), sx = 2 / project.width, sy = -2 / project.height;
        // unit quad -> локальные пиксели -> проект -> clip
        const a = m[0] * c.w, b = m[1] * c.w, cc = m[2] * c.h, d = m[3] * c.h;
        const e = m[4] - (a + cc) / 2, f = m[5] - (b + d) / 2;
        return new Float32Array([a * sx, b * sy, 0, cc * sx, d * sy, 0, e * sx, f * sy, 1]);
      };
      const first = matrix(time);
      let matrices = [first];
      if (layer.motionBlur) {
        const shutter = 0.5 / project.fps, a = matrix(time - shutter), b = matrix(time + shutter);
        const move = Math.max(...a.map((v, i) => Math.abs(v - b[i]))) * this.w / 2;
        if (move > 0.5) {
          const n = Math.min(32, Math.max(6, Math.ceil(move / 4)));
          matrices = Array.from({ length: n }, (_, i) => matrix(time + shutter * (2 * i / (n - 1) - 1)));
        }
      }
      const base = this.fbo('layer');
      this.target(base);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      for (const m of matrices) this.draw('source', { t: tex, mask: mask || tex }, { m, hasMask: mask ? 1 : 0, weight: 1 / matrices.length });
      gl.disable(gl.BLEND);
      const out = this.effects(layer, t, base, px);
      this.target(next);
      this.draw('blend', { t: out.tex, base: acc.tex }, { opacity, mode: Math.max(0, BLENDS.indexOf(layer.blend)) });
      [acc, next] = [next, acc];
    }
    this.target(null);
    // FBO и экран имеют одинаковую ориентацию
    this.draw('copy', { t: acc.tex }, { k: 1 });
  }

  // Удалить ресурсы исчезнувших слоёв
  prune(project) {
    const ids = new Set(project.layers.map(l => l.id)), fx = new Set(project.layers.flatMap(l => l.effects.map(e => e.id)));
    for (const [k, e] of this.textures) {
      const [kind, id] = k.split(':');
      if (!(kind === 'lut' ? fx : ids).has(id)) { this.gl.deleteTexture(e.tex); this.textures.delete(k); }
    }
    for (const k of this.rasters.keys()) if (!ids.has(k.replace('mask:', ''))) this.rasters.delete(k);
  }
  dispose() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
