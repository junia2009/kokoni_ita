// 音：こする音、パチパチ、炎、波。すべて WebAudio で合成する（素材ファイルなし）
export class Sound {
  constructor() { this.ctx = null; }

  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noise = buf;
    // ブラウンノイズ（波・炎の低音）
    const bbuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const bd = bbuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; bd[i] = last * 3.5; }
    this.brown = bbuf;

    this.master = ctx.createGain(); this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    // こする音
    this.rubGain = ctx.createGain(); this.rubGain.gain.value = 0;
    this.rubFilter = ctx.createBiquadFilter(); this.rubFilter.type = 'bandpass'; this.rubFilter.Q.value = 1.2;
    this.loop(this.noise, this.rubFilter); this.rubFilter.connect(this.rubGain); this.rubGain.connect(this.master);

    // 炎のゴォー
    this.fireGain = ctx.createGain(); this.fireGain.gain.value = 0;
    const ff = ctx.createBiquadFilter(); ff.type = 'lowpass'; ff.frequency.value = 520;
    this.loop(this.brown, ff); ff.connect(this.fireGain); this.fireGain.connect(this.master);

    // 波
    this.waveGain = ctx.createGain(); this.waveGain.gain.value = 0.05;
    const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 380;
    this.loop(this.brown, wf); wf.connect(this.waveGain); this.waveGain.connect(this.master);
    this.t = 0;
  }

  loop(buf, dest) {
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.loop = true;
    s.loopStart = Math.random(); s.start(0, Math.random() * 1.5);
    s.connect(dest);
    return s;
  }

  crackle(strength = 1) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1200 + Math.random() * 3500;
    const g = ctx.createGain();
    const dur = 0.004 + Math.random() * 0.025;
    const v = (0.08 + Math.random() * 0.25) * strength;
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t, Math.random() * 1.5, dur + 0.02);
  }

  // 着火の「ぼっ」
  whoomp() {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.brown;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(200, t); f.frequency.exponentialRampToValueAtTime(1400, t + 0.12); f.frequency.exponentialRampToValueAtTime(300, t + 0.7);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t, Math.random(), 1.0);
    for (let i = 0; i < 6; i++) setTimeout(() => this.crackle(1.2), 30 + Math.random() * 400);
  }

  // ジュッ
  hiss(v = 0.3) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t, Math.random(), 0.7);
  }

  // 熱いものに触れたときの短い反射音
  ouch() {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(520, t); o.frequency.exponentialRampToValueAtTime(260, t + 0.15);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.2);
    this.hiss(0.15);
  }

  update(dt, { rubPower, rubSpeed, heat, fire }) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    this.t += dt;
    const rg = Math.min(1, rubPower / 25) * 0.45;
    this.rubGain.gain.setTargetAtTime(rg, t, 0.03);
    this.rubFilter.frequency.setTargetAtTime(250 + Math.min(rubSpeed, 6) * 380, t, 0.03);
    this.fireGain.gain.setTargetAtTime(Math.min(0.55, fire * 0.035), t, 0.3);
    this.waveGain.gain.setTargetAtTime(0.04 + 0.035 * (0.5 + 0.5 * Math.sin(this.t * 0.55)), t, 0.5);
    // パチパチ：熱が溜まるほど、燃えるほど増える
    const rate = heat * 9 + fire * 1.4;
    let n = rate * dt;
    while (n > 0) { if (Math.random() < n) this.crackle(Math.min(1, 0.4 + heat)); n -= 1; }
  }
}
