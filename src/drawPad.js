import { validateTrackGeometry } from './trackBuilder.js';

const MIN_POINT_DISTANCE_PX = 18;
const MIN_POINT_DISTANCE_SQ = MIN_POINT_DISTANCE_PX * MIN_POINT_DISTANCE_PX;
const MIN_TRACK_POINTS = 12;
const MIN_BOUNDING_SPAN_PX = 40;
const MAX_DPR = 1.5;

const GRID_MINOR_STEP = 32;
const GRID_MAJOR_EVERY = 4;

const COLORS = {
  bg: '#160B36',
  bgEdge: '#0B0620',
  gridMinor: 'rgba(116, 72, 214, 0.24)',
  gridMajor: 'rgba(154, 102, 248, 0.44)',
  checkerDark: 'rgba(14, 7, 36, 0.72)',
  checkerLight: 'rgba(138, 74, 245, 0.28)',
  strokeGlow: '#2563EB',
  strokeOuter: '#38BDF8',
  strokeCore: '#C8FCFF',
  strokeHot: '#FFFFFF',
  closePreview: 'rgba(200, 252, 255, 0.5)',
  startDot: '#FFFFFF',
  invalidGlow: 'rgba(255, 90, 120, 0.55)',
  invalidStroke: '#FF5A78',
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

    const geoCheck = validateTrackGeometry(this.points);
    if (!geoCheck.ok) {
      return {
        pointCount,
        isClosed: true,
        isValid: false,
        reason: geoCheck.reason,
      };
    }

    return {
      pointCount,
      isClosed: true,
      isValid: true,
      profile: geoCheck.profile || null,
      reason: geoCheck.repaired
        ? `Track ready — tight corners smoothed (${pointCount} pts)`
        : `Track ready (${pointCount} pts)`,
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

    // 1. Blueprint background with subtle radial depth vignette
    const grad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.48,
      Math.min(width, height) * 0.12,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.72,
    );
    grad.addColorStop(0, COLORS.bg);
    grad.addColorStop(1, COLORS.bgEdge);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // 2. Blueprint grid (minor + major lines)
    this._drawGrid(ctx, width, height);

    // 3. Subtle angled checkered corner decorations
    this._drawCornerCheckers(ctx, width, height);

    if (this.points.length === 0) return;

    const status = this.validate();
    const isShortClosed = this.isClosed && !status.isValid;

    // 4. Dashed closing guide while actively drawing a long-enough stroke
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

    // 5. Smooth glowing neon stroke
    this._drawTrackStroke(ctx, isShortClosed);

    // 6. Glowing white start-point indicator
    const start = this.points[0];
    ctx.save();
    ctx.beginPath();
    ctx.arc(start.x, start.y, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = isShortClosed ? COLORS.invalidStroke : COLORS.startDot;
    ctx.shadowColor = isShortClosed ? COLORS.invalidGlow : COLORS.strokeGlow;
    ctx.shadowBlur = 16;
    ctx.fill();
    ctx.restore();
  }

  _drawCornerCheckers(ctx, width, height) {
    const cell = Math.max(14, Math.min(22, Math.round(Math.min(width, height) * 0.032)));
    const cols = 4;
    const rows = 5;
    const corners = [
      { x: 0, y: 0, angle: -0.22, sx: 1, sy: 1 },
      { x: width, y: 0, angle: 0.22, sx: -1, sy: 1 },
      { x: 0, y: height, angle: 0.22, sx: 1, sy: -1 },
      { x: width, y: height, angle: -0.22, sx: -1, sy: -1 },
    ];

    for (let c = 0; c < corners.length; c += 1) {
      const corner = corners[c];
      ctx.save();
      ctx.translate(corner.x, corner.y);
      ctx.scale(corner.sx, corner.sy);
      ctx.rotate(corner.angle);

      for (let r = 0; r < rows; r += 1) {
        const rowCols = Math.max(1, cols - Math.floor(r * 0.65));
        for (let col = 0; col < rowCols; col += 1) {
          ctx.fillStyle = (r + col) % 2 === 0 ? COLORS.checkerLight : COLORS.checkerDark;
          ctx.fillRect(col * cell - cell * 0.5, r * cell - cell * 0.5, cell, cell);
        }
      }

      ctx.restore();
    }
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

    // Wide electric-blue neon halo pass
    this._buildSmoothPath(ctx);
    ctx.strokeStyle = isInvalid ? COLORS.invalidStroke : COLORS.strokeOuter;
    ctx.lineWidth = 11;
    ctx.shadowColor = isInvalid ? COLORS.invalidGlow : COLORS.strokeGlow;
    ctx.shadowBlur = 24;
    ctx.stroke();

    // Cyan-white core pass
    this._buildSmoothPath(ctx);
    ctx.shadowBlur = 8;
    ctx.shadowColor = isInvalid ? COLORS.invalidGlow : COLORS.strokeCore;
    ctx.strokeStyle = isInvalid ? '#FFD6DE' : COLORS.strokeCore;
    ctx.lineWidth = 5;
    ctx.stroke();

    // Hot white center filament
    this._buildSmoothPath(ctx);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = isInvalid ? '#FFF0F3' : COLORS.strokeHot;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.restore();
  }
}
