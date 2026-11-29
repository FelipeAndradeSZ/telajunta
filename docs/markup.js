const pointerLife = 1000;
const strokeLife = 4500;
const sendInterval = 42;
const colors = ['#b7aaff', '#ff9fc4', '#84e4b0', '#ffcb79', '#91d8ff', '#f0adff'];

export class Markup {
  constructor(ui) {
    this.ui = ui;
    this.canvas = ui['markup-canvas'];
    this.context = this.canvas.getContext('2d');
    this.cursors = new Map();
    this.lines = [];
    this.lastSent = -sendInterval;

    ui['allow-marks'].addEventListener('click', () => this.room?.sendCommand({
      type: 'mark-permission', token: this.room.presenter?.token, enabled: !this.session,
    }));
    for (const tool of ['pointer', 'draw']) ui[`mark-${tool}`].addEventListener('click', () => this.select(this.tool === tool ? null : tool));
    this.canvas.addEventListener('pointerdown', (event) => this.pointerDown(event));
    this.canvas.addEventListener('pointermove', (event) => this.pointerMove(event));
    this.canvas.addEventListener('pointerup', (event) => {
      if (event.pointerId === this.stroke?.id) {
        this.pointerMove(event);
        this.stroke = null;
      }
    });
    this.canvas.addEventListener('lostpointercapture', (event) => {
      if (event.pointerId === this.stroke?.id) this.stroke = null;
    });
    ui.screen.addEventListener('resize', () => this.schedulePaint());
    if (window.ResizeObserver) {
      this.observer = new ResizeObserver(() => this.schedulePaint());
      this.observer.observe(this.canvas);
    } else window.addEventListener('resize', () => this.schedulePaint());
  }

  sync(room, hasVideo) {
    this.room = room;
    const ready = Boolean(this.context && hasVideo && room?.marksAvailable && room.presenter);
    const session = ready ? room.markSession : null;
    if (session !== this.session) {
      this.session = session;
      this.select(null);
      this.cursors.clear();
      this.lines = [];
      this.schedulePaint();
    }
    const mayAllow = ready && room.presenter.id === room.id;
    this.ui['markup-tools'].hidden = !mayAllow && !session;
    this.ui['allow-marks'].hidden = !mayAllow;
    this.ui['allow-marks'].textContent = session ? 'Bloquear anotações' : 'Liberar anotações';
    this.ui['mark-pointer'].hidden = !session;
    this.ui['mark-draw'].hidden = !session;
    this.canvas.hidden = !session;
  }

  select(tool) {
    if (tool && !this.session) return;
    this.tool = tool;
    this.stroke = null;
    this.pending = null;
    clearTimeout(this.sendTimer);
    this.sendTimer = null;
    this.canvas.dataset.tool = tool || '';
    this.ui.screen.controls = !tool;
    for (const name of ['pointer', 'draw']) this.ui[`mark-${name}`].setAttribute('aria-pressed', String(name === tool));
  }

  imageBox() {
    const { videoWidth, videoHeight } = this.ui.screen;
    const { clientWidth, clientHeight } = this.canvas;
    if (!videoWidth || !videoHeight || !clientWidth || !clientHeight) return null;
    const scale = Math.min(clientWidth / videoWidth, clientHeight / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    return { x: (clientWidth - width) / 2, y: (clientHeight - height) / 2, width, height };
  }

  point(event, clamp = false) {
    const box = this.imageBox();
    if (!box) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left - box.x) / box.width;
    const y = (event.clientY - rect.top - box.y) / box.height;
    if (clamp) return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
    return x >= 0 && y >= 0 && x <= 1 && y <= 1 ? { x, y } : null;
  }

  pointerDown(event) {
    if (!event.isPrimary || event.button !== 0 || !this.tool) return;
    const point = this.point(event);
    if (!point) return;
    if (this.tool === 'draw') {
      this.stroke = { id: event.pointerId, last: point };
      this.canvas.setPointerCapture(event.pointerId);
    }
    this.queue(point);
  }

  pointerMove(event) {
    if (!event.isPrimary || !this.tool) return;
    if (this.tool === 'draw' && this.stroke?.id !== event.pointerId) return;
    const point = this.point(event, this.tool === 'draw');
    if (point) this.queue(point);
  }

  queue(point) {
    this.pending = { point, stroke: this.stroke, tool: this.tool };
    if (this.sendTimer) return;
    const wait = sendInterval - (performance.now() - this.lastSent);
    if (wait <= 0) this.flush();
    else this.sendTimer = setTimeout(() => this.flush(), wait);
  }

  flush() {
    this.sendTimer = null;
    const pending = this.pending;
    this.pending = null;
    if (!pending || !this.session) return;
    const { point, stroke, tool } = pending;
    const mark = { type: 'mark', tool, session: this.session, ...point };
    if (stroke) {
      mark.fromX = stroke.last.x;
      mark.fromY = stroke.last.y;
      stroke.last = point;
    }
    this.lastSent = performance.now();
    this.room.sendCommand(mark);
    this.receive({ ...mark, by: this.room.id });
  }

  receive(mark) {
    if (!this.session || mark.session !== this.session) return;
    const person = this.room.people.find(({ id }) => id === mark.by);
    if (!person) return;
    let hash = 0;
    for (const character of person.id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    const color = colors[hash % colors.length];
    const expires = performance.now() + (mark.tool === 'draw' ? strokeLife : pointerLife);
    const entry = { ...mark, color, expires, name: person.id === this.room.id ? 'Você' : person.name };
    if (mark.tool === 'draw') {
      this.lines.push(entry);
      if (this.lines.length > 640) this.lines.shift();
    } else {
      this.cursors.set(mark.by, entry);
    }
    this.schedulePaint();
  }

  schedulePaint() {
    if (this.frame == null && this.context) this.frame = requestAnimationFrame(() => this.paint());
  }

  paint() {
    this.frame = null;
    clearTimeout(this.expireTimer);
    const now = performance.now();
    this.lines = this.lines.filter(({ expires }) => expires > now);
    for (const [id, { expires }] of this.cursors) {
      if (expires <= now) this.cursors.delete(id);
    }

    const canvas = this.canvas;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const width = Math.round(canvas.clientWidth * dpr);
    const height = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const ctx = this.context;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    const box = this.imageBox();
    if (!box || !this.session) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.width, box.height);
    ctx.clip();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const paths = new Map();
    for (const line of this.lines) {
      if (!paths.has(line.color)) paths.set(line.color, new Path2D());
      const path = paths.get(line.color);
      path.moveTo(box.x + line.fromX * box.width, box.y + line.fromY * box.height);
      path.lineTo(box.x + line.x * box.width + .01, box.y + line.y * box.height);
    }
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#171125';
    for (const path of paths.values()) ctx.stroke(path);
    ctx.lineWidth = 3;
    for (const [color, path] of paths) {
      ctx.strokeStyle = color;
      ctx.stroke(path);
    }
    for (const cursor of this.cursors.values()) this.paintCursor(ctx, box, cursor);
    ctx.restore();

    const expiry = Math.min(...this.lines.map(({ expires }) => expires), ...Array.from(this.cursors.values(), ({ expires }) => expires));
    if (Number.isFinite(expiry)) this.expireTimer = setTimeout(() => this.schedulePaint(), Math.max(1, expiry - now));
  }

  paintCursor(ctx, box, cursor) {
    const x = box.x + cursor.x * box.width;
    const y = box.y + cursor.y * box.height;
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fillStyle = cursor.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#171125';
    ctx.stroke();
    ctx.font = '600 12px system-ui';
    const width = ctx.measureText(cursor.name).width + 12;
    const left = Math.max(box.x, Math.min(x + 10, box.x + box.width - width));
    const top = Math.max(box.y, Math.min(y + 9, box.y + box.height - 20));
    ctx.fillStyle = '#171125';
    ctx.fillRect(left, top, width, 20);
    ctx.fillStyle = cursor.color;
    ctx.fillText(cursor.name, left + 6, top + 14);
  }
}
