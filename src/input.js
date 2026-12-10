// 入力：左手（仮想スティック / WASD）と右手（カメラ / 手）
export class Input {
  constructor(el, { onDown, onMove, onUp }) {
    this.el = el;
    this.move = { x: 0, y: 0 };
    this.keys = new Set();
    this.joy = null;      // { id, x0, y0, x, y }
    this.action = null;   // { id, x, y }
    this.handlers = { onDown, onMove, onUp };
    this.base = document.getElementById('stick-base');
    this.knob = document.getElementById('stick-knob');

    el.addEventListener('pointerdown', (e) => this.down(e));
    window.addEventListener('pointermove', (e) => this.moveEv(e));
    window.addEventListener('pointerup', (e) => this.up(e));
    window.addEventListener('pointercancel', (e) => this.up(e));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  down(e) {
    e.preventDefault();
    const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    // 移動スティックの範囲：横画面は左3割、縦画面は左下（両方の親指が画面の下にあるため）
    const W = window.innerWidth, H = window.innerHeight;
    const inJoy = W >= H ? e.clientX < W * 0.3 : (e.clientX < W * 0.5 && e.clientY > H * 0.5);
    if (touch && inJoy && !this.joy) {
      this.joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
      this.base.classList.remove('hidden');
      this.base.style.left = e.clientX + 'px'; this.base.style.top = e.clientY + 'px';
      this.knob.style.transform = '';
      return;
    }
    if (this.action) return;
    this.action = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.handlers.onDown(e.clientX, e.clientY, { cameraOnly: e.button === 2 || e.button === 1, touch });
  }

  moveEv(e) {
    if (this.joy && e.pointerId === this.joy.id) {
      this.joy.x = e.clientX; this.joy.y = e.clientY;
      let dx = this.joy.x - this.joy.x0, dy = this.joy.y - this.joy.y0;
      const d = Math.hypot(dx, dy), R = 50;
      if (d > R) { dx *= R / d; dy *= R / d; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      return;
    }
    if (this.action && e.pointerId === this.action.id) {
      const dx = e.clientX - this.action.x, dy = e.clientY - this.action.y;
      this.action.x = e.clientX; this.action.y = e.clientY;
      this.handlers.onMove(dx, dy);
    }
  }

  up(e) {
    if (this.joy && e.pointerId === this.joy.id) {
      this.joy = null;
      this.base.classList.add('hidden');
      return;
    }
    if (this.action && e.pointerId === this.action.id) {
      this.action = null;
      this.handlers.onUp();
    }
  }

  // 移動入力（-1..1）。y は前方向が正
  read() {
    let x = 0, y = 0;
    if (this.joy) {
      const dx = this.joy.x - this.joy.x0, dy = this.joy.y - this.joy.y0;
      const d = Math.hypot(dx, dy), R = 50;
      if (d > 8) { const k = Math.min(1, d / R) / d; x = dx * k; y = -dy * k; }
    }
    const K = this.keys;
    if (K.has('KeyW') || K.has('ArrowUp')) y += 1;
    if (K.has('KeyS') || K.has('ArrowDown')) y -= 1;
    if (K.has('KeyD') || K.has('ArrowRight')) x += 1;
    if (K.has('KeyA') || K.has('ArrowLeft')) x -= 1;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    this.move.x = x; this.move.y = y;
    return this.move;
  }
}
