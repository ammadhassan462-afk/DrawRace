const MIN_POINT_DISTANCE_PX = 18;
const MIN_POINT_DISTANCE_SQ = MIN_POINT_DISTANCE_PX * MIN_POINT_DISTANCE_PX;
const MIN_TRACK_POINTS = 12;
const MIN_BOUNDING_SPAN_PX = 40;
const MAX_DPR = 1.5;

const GRID_MINOR_STEP = 32;
const GRID_MAJOR_EVERY = 4;

const COLORS = {
  bg: '#071222',
  gridMinor: 'rgba(0, 196, 255, 0.08)',
  gridMajor: 'rgba(0, 196, 255, 0.18)',
  strokeGlow: 'rgba(0, 240, 255, 0.45)',
  strokeOuter: '#00d8ff',
  strokeCore: '#e6ffff',
  closePreview: 'rgba(0, 240, 255, 0.45)',
  startDot: '#39ff9e',
  invalidGlow: 'rgba(255, 90, 120, 0.45)',
  invalidStroke: '#ff5a78',
};

export class DrawPad {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onChange?: (state: { pointCount: number, isClosed: boolean, isValid: boolean, reason: string }) => void }} [options]
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = options.onChange || null;

    this.points = [];
    this.isDrawing = false;
    this.isClosed = false;
    this.activePointerId = null;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onResize = this.resize.bind(this);

    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
    window.addEventListener('resize', this._onResize);

    this.resize();
    this._emitChange();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
    const cssHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;

    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  clear() {
    this.points = [];
    this.isDrawing = false;
    this.isClosed = false;
    this.activePointerId = null;
    this.render();
    this._emitChange();
  }

  /**
   * Validate that the drawn path is a closed loop with at least 12 filtered points
   * and a non-degenerate footprint.
   */
  validate() {
    const pointCount = this.points.length;

    if (pointCount === 0) {
      return { pointCount, isClosed: false, isValid: false, reason: '' };
    }

    if (pointCount < MIN_TRACK_POINTS) {
      const remaining = MIN_TRACK_POINTS - pointCount;
      const msg = this.isClosed
        ? `Track too short — draw a larger loop (${pointCount}/${MIN_TRACK_POINTS} pts)`
        : `Keep drawing… (${remaining} more pts)`;
      return { pointCount, isClosed: this.isClosed, isValid: false, reason: msg };
    }

    if (!this.isClosed) {
      return {
        pointCount,
        isClosed: false,
        isValid: false,
        reason: 'Release to auto-close loop',
      };
    }

    const bounds = this._computeBounds();
    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;
    if (Math.max(spanX, spanY) < MIN_BOUNDING_SPAN_PX || Math.min(spanX, spanY) < 16) {
      return {
        pointCount,
        isClosed: true,
        isValid: false,
        reason: 'Loop is too flat — draw a wider closed circuit',
      };
    }

    return {
      pointCount,
      isClosed: true,
      isValid: true,
      reason: `Track ready (${pointCount} pts)`,
    };
  }

  /**
   * Map 2D canvas points into centered XZ world coordinates scaled to `worldSize × worldSize`,
   * preserving the drawn aspect ratio.
   * @param {number} [worldSize=300]
   * @returns {Array<{ x: number, z: number }>}
   */
  getNormalizedPoints(worldSize = 300) {
    if (this.points.length === 0) return [];

    const bounds = this._computeBounds();
    const centerX = (bounds.minX + bounds.maxX) * 0.5;
    const centerY = (bounds.minY + bounds.maxY) * 0.5;
    const maxSpan = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1);
    const scale = worldSize / maxSpan;

    return this.points.map((pt) => ({
      x: Number(((pt.x - centerX) * scale).toFixed(3)),
      z: Number(((pt.y - centerY) * scale).toFixed(3)),
    }));
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    window.removeEventListener('resize', this._onResize);
  }

  _getCanvasPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  _handlePointerDown(event) {
    if (this.isDrawing && this.activePointerId !== event.pointerId) return;

    event.preventDefault();
    this.activePointerId = event.pointerId;
    if (this.canvas.setPointerCapture) {
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture
      }
    }

    const pt = this._getCanvasPoint(event);
    this.points = [pt];
    this.isDrawing = true;
    this.isClosed = false;

    this.render();
    this._emitChange();
  }

  _handlePointerMove(event) {
    if (!this.isDrawing || event.pointerId !== this.activePointerId) return;

    event.preventDefault();
    const pt = this._getCanvasPoint(event);
    const prev = this.points[this.points.length - 1];
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;

    if (dx * dx + dy * dy < MIN_POINT_DISTANCE_SQ) return;

    this.points.push(pt);
    this.render();
    this._emitChange();
  }

  _handlePointerUp(event) {
    if (!this.isDrawing || event.pointerId !== this.activePointerId) return;

    event.preventDefault();
    this.isDrawing = false;
    this.activePointerId = null;

    if (this.points.length >= 3) {
      // Drop the final point if it landed right on top of the start point to avoid a kink
      const first = this.points[0];
      const last = this.points[this.points.length - 1];
      const dx = last.x - first.x;
      const dy = last.y - first.y;
      if (this.points.length > MIN_TRACK_POINTS && dx * dx + dy * dy < MIN_POINT_DISTANCE_SQ) {
        this.points.pop();
      }
      this.isClosed = true;
    } else {
      this.isClosed = false;
    }

    this.render();
    this._emitChange();
  }

  _computeBounds() {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < this.points.length; i += 1) {
      const p = this.points[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    return { minX, maxX, minY, maxY };
  }

  _emitChange() {
    if (this.onChange) {
      this.onChange(this.validate());
    }
  }

  render() {
    const ctx = this.ctx;
    const { width, height } = this;

    // 1. Blueprint background
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, height);

    // 2. Blueprint grid (minor + major lines)
    this._drawGrid(ctx, width, height);

    if (this.points.length === 0) return;

    const status = this.validate();
    const isShortClosed = this.isClosed && !status.isValid;

    // 3. Dashed closing guide while actively drawing a long-enough stroke
    if (this.isDrawing && this.points.length >= MIN_TRACK_POINTS) {
      const first = this.points[0];
      const last = this.points[this.points.length - 1];
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([8, 8]);
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(first.x, first.y);
      ctx.strokeStyle = COLORS.closePreview;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // 4. Smooth glowing neon stroke
    this._drawTrackStroke(ctx, isShortClosed);

    // 5. Start-point indicator
    const start = this.points[0];
    ctx.save();
    ctx.beginPath();
    ctx.arc(start.x, start.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = isShortClosed ? COLORS.invalidStroke : COLORS.startDot;
    ctx.shadowColor = isShortClosed ? COLORS.invalidGlow : COLORS.startDot;
    ctx.shadowBlur = 12;
    ctx.fill();
    ctx.restore();
  }

  _drawGrid(ctx, width, height) {
    ctx.save();
    ctx.lineWidth = 1;

    // Minor grid lines
    ctx.beginPath();
    for (let x = 0, i = 0; x <= width; x += GRID_MINOR_STEP, i += 1) {
      if (i % GRID_MAJOR_EVERY === 0) continue;
      const px = x + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
    }
    for (let y = 0, i = 0; y <= height; y += GRID_MINOR_STEP, i += 1) {
      if (i % GRID_MAJOR_EVERY === 0) continue;
      const py = y + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.strokeStyle = COLORS.gridMinor;
    ctx.stroke();

    // Major grid lines
    const majorStep = GRID_MINOR_STEP * GRID_MAJOR_EVERY;
    ctx.beginPath();
    for (let x = 0; x <= width; x += majorStep) {
      const px = x + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
    }
    for (let y = 0; y <= height; y += majorStep) {
      const py = y + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.stroke();

    ctx.restore();
  }

  _buildSmoothPath(ctx) {
    const pts = this.points;
    const count = pts.length;
    ctx.beginPath();

    if (count === 1) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
      return;
    }

    if (count === 2) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      return;
    }

    if (this.isClosed) {
      const startMidX = (pts[count - 1].x + pts[0].x) * 0.5;
      const startMidY = (pts[count - 1].y + pts[0].y) * 0.5;
      ctx.moveTo(startMidX, startMidY);
      for (let i = 0; i < count; i += 1) {
        const curr = pts[i];
        const next = pts[(i + 1) % count];
        const midX = (curr.x + next.x) * 0.5;
        const midY = (curr.y + next.y) * 0.5;
        ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
      }
      ctx.closePath();
    } else {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < count - 1; i += 1) {
        const curr = pts[i];
        const next = pts[i + 1];
        const midX = (curr.x + next.x) * 0.5;
        const midY = (curr.y + next.y) * 0.5;
        ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
      }
      const last = pts[count - 1];
      ctx.lineTo(last.x, last.y);
    }
  }

  _drawTrackStroke(ctx, isInvalid) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Outer neon glow pass
    this._buildSmoothPath(ctx);
    ctx.strokeStyle = isInvalid ? COLORS.invalidStroke : COLORS.strokeOuter;
    ctx.lineWidth = 10;
    ctx.shadowColor = isInvalid ? COLORS.invalidGlow : COLORS.strokeGlow;
    ctx.shadowBlur = 18;
    ctx.stroke();

    // Bright inner core pass
    this._buildSmoothPath(ctx);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = isInvalid ? '#ffd6de' : COLORS.strokeCore;
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.restore();
  }
}
