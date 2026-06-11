import { Vec, clamp, radToDeg } from './utils.js';

const GESTURE_THRESHOLD = 8;
const ROTATION_THRESHOLD = 0.03;
const SCALE_THRESHOLD = 0.02;
const TAP_TIMEOUT = 250;
const LONG_PRESS_TIMEOUT = 500;
const UNDO_SWIPE_THRESHOLD = 100;

const SCALE_MIN = 0.3;
const SCALE_MAX = 3.0;

export const GestureType = {
  NONE: 'none',
  TAP: 'tap',
  DRAG: 'drag',
  ROTATE: 'rotate',
  PINCH: 'pinch',
  UNDO_SWIPE: 'undo_swipe',
};

export class TouchManager {
  constructor(options = {}) {
    this.canvas = null;
    this.touches = new Map();
    this.currentGesture = GestureType.NONE;
    this.gestureLocked = false;

    this.onTap = options.onTap || (() => {});
    this.onDragStart = options.onDragStart || (() => {});
    this.onDragMove = options.onDragMove || (() => {});
    this.onDragEnd = options.onDragEnd || (() => {});
    this.onRotateStart = options.onRotateStart || (() => {});
    this.onRotateMove = options.onRotateMove || (() => {});
    this.onRotateEnd = options.onRotateEnd || (() => {});
    this.onPinchStart = options.onPinchStart || (() => {});
    this.onPinchMove = options.onPinchMove || (() => {});
    this.onPinchEnd = options.onPinchEnd || (() => {});
    this.onUndo = options.onUndo || (() => {});
    this.getCanvasPoint = options.getCanvasPoint || ((x, y) => ({ x, y }));
    this.hitTest = options.hitTest || (() => null);

    this.initialPinchDistance = 0;
    this.initialPinchAngle = 0;
    this.initialRotation = 0;
    this.initialScale = 1;
    this.gestureStartPos = null;
    this.gestureStartTime = 0;
    this.longPressTimer = null;
    this.dragTarget = null;
    this.undoSwipeStartY = 0;
    this.undoSwipeStartX = 0;

    this._boundTouchStart = this._handleTouchStart.bind(this);
    this._boundTouchMove = this._handleTouchMove.bind(this);
    this._boundTouchEnd = this._handleTouchEnd.bind(this);
    this._boundTouchCancel = this._handleTouchCancel.bind(this);
    this._boundContextMenu = this._handleContextMenu.bind(this);
  }

  attach(canvas) {
    if (this.canvas) {
      this.detach();
    }
    this.canvas = canvas;
    canvas.addEventListener('touchstart', this._boundTouchStart, { passive: false });
    canvas.addEventListener('touchmove', this._boundTouchMove, { passive: false });
    canvas.addEventListener('touchend', this._boundTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', this._boundTouchCancel, { passive: false });
    canvas.addEventListener('contextmenu', this._boundContextMenu);
  }

  detach() {
    if (!this.canvas) return;
    this.canvas.removeEventListener('touchstart', this._boundTouchStart);
    this.canvas.removeEventListener('touchmove', this._boundTouchMove);
    this.canvas.removeEventListener('touchend', this._boundTouchEnd);
    this.canvas.removeEventListener('touchcancel', this._boundTouchCancel);
    this.canvas.removeEventListener('contextmenu', this._boundContextMenu);
    this._clearLongPressTimer();
    this._resetState();
    this.canvas = null;
  }

  _resetState() {
    this.touches.clear();
    this.currentGesture = GestureType.NONE;
    this.gestureLocked = false;
    this.initialPinchDistance = 0;
    this.initialPinchAngle = 0;
    this.initialRotation = 0;
    this.initialScale = 1;
    this.gestureStartPos = null;
    this.gestureStartTime = 0;
    this.dragTarget = null;
    this._clearLongPressTimer();
  }

  _clearLongPressTimer() {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  _handleContextMenu(e) {
    e.preventDefault();
  }

  _getTouchPoint(touch) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      clientX: touch.clientX,
      clientY: touch.clientY,
      x: (touch.clientX - rect.left) * (this.canvas.width / rect.width),
      y: (touch.clientY - rect.top) * (this.canvas.height / rect.height),
    };
  }

  _handleTouchStart(e) {
    e.preventDefault();

    for (const touch of e.changedTouches) {
      const point = this._getTouchPoint(touch);
      this.touches.set(touch.identifier, {
        id: touch.identifier,
        startX: point.x,
        startY: point.y,
        startClientX: point.clientX,
        startClientY: point.clientY,
        lastX: point.x,
        lastY: point.y,
        lastClientX: point.clientX,
        lastClientY: point.clientY,
        startTime: Date.now(),
      });
    }

    const touchCount = this.touches.size;

    if (touchCount === 1) {
      const [touch] = this.touches.values();
      this.gestureStartPos = { x: touch.startX, y: touch.startY };
      this.gestureStartTime = touch.startTime;
      this.undoSwipeStartX = touch.startClientX;
      this.undoSwipeStartY = touch.startClientY;

      this.longPressTimer = setTimeout(() => {
        if (this.currentGesture === GestureType.NONE && this.touches.size === 1) {
          const canvasPoint = this.getCanvasPoint(touch.startX, touch.startY);
          const target = this.hitTest(canvasPoint.x, canvasPoint.y);
          if (target) {
            this.currentGesture = GestureType.DRAG;
            this.gestureLocked = true;
            this.dragTarget = target;
            this.onDragStart({ x: canvasPoint.x, y: canvasPoint.y, target });
          }
        }
      }, LONG_PRESS_TIMEOUT);

    } else if (touchCount === 2) {
      this._clearLongPressTimer();
      const touches = Array.from(this.touches.values());
      const t1 = touches[0];
      const t2 = touches[1];

      const dx = t2.startX - t1.startX;
      const dy = t2.startY - t1.startY;
      this.initialPinchDistance = Math.sqrt(dx * dx + dy * dy);
      this.initialPinchAngle = Math.atan2(dy, dx);
      this.gestureStartPos = {
        x: (t1.startX + t2.startX) / 2,
        y: (t1.startY + t2.startY) / 2,
      };
    }
  }

  _handleTouchMove(e) {
    e.preventDefault();

    for (const touch of e.changedTouches) {
      const existing = this.touches.get(touch.identifier);
      if (existing) {
        const point = this._getTouchPoint(touch);
        existing.lastX = point.x;
        existing.lastY = point.y;
        existing.lastClientX = point.clientX;
        existing.lastClientY = point.clientY;
      }
    }

    const touchCount = this.touches.size;

    if (touchCount === 1) {
      const [touch] = this.touches.values();
      const dx = touch.lastX - touch.startX;
      const dy = touch.lastY - touch.startY;
      const distance = Math.sqrt(dx * dx + dy * dy);

      const clientDx = touch.lastClientX - touch.startClientX;
      const clientDy = touch.lastClientY - touch.startClientY;
      const clientDistance = Math.sqrt(clientDx * clientDx + clientDy * clientDy);

      if (!this.gestureLocked) {
        if (clientDy < -UNDO_SWIPE_THRESHOLD && Math.abs(clientDx) < 60) {
          this.currentGesture = GestureType.UNDO_SWIPE;
          this.gestureLocked = true;
          this._clearLongPressTimer();
          return;
        }

        if (distance > GESTURE_THRESHOLD) {
          this._clearLongPressTimer();
          const canvasPoint = this.getCanvasPoint(touch.startX, touch.startY);
          const target = this.hitTest(canvasPoint.x, canvasPoint.y);
          if (target) {
            this.currentGesture = GestureType.DRAG;
            this.gestureLocked = true;
            this.dragTarget = target;
            this.onDragStart({ x: canvasPoint.x, y: canvasPoint.y, target });
          } else {
            this.currentGesture = GestureType.DRAG;
            this.gestureLocked = true;
            this.dragTarget = null;
            const moveCanvasPoint = this.getCanvasPoint(touch.lastX, touch.lastY);
            this.onDragStart({ x: moveCanvasPoint.x, y: moveCanvasPoint.y, target: null, isPan: true });
          }
        }
      } else if (this.currentGesture === GestureType.DRAG) {
        const canvasPoint = this.getCanvasPoint(touch.lastX, touch.lastY);
        const startCanvasPoint = this.getCanvasPoint(touch.startX, touch.startY);
        this.onDragMove({
          x: canvasPoint.x,
          y: canvasPoint.y,
          dx: canvasPoint.x - startCanvasPoint.x,
          dy: canvasPoint.y - startCanvasPoint.y,
          target: this.dragTarget,
          isPan: !this.dragTarget,
        });
      } else if (this.currentGesture === GestureType.UNDO_SWIPE) {
        const progress = Math.min(1, Math.max(0, (-clientDy - UNDO_SWIPE_THRESHOLD * 0.5) / UNDO_SWIPE_THRESHOLD));
        if (progress >= 0.8 && clientDy < -UNDO_SWIPE_THRESHOLD * 1.5) {
          this.onUndo();
          this.currentGesture = GestureType.NONE;
          this.gestureLocked = false;
        }
      }

    } else if (touchCount === 2) {
      this._clearLongPressTimer();
      const touches = Array.from(this.touches.values());
      const t1 = touches[0];
      const t2 = touches[1];

      const dx = t2.lastX - t1.lastX;
      const dy = t2.lastY - t1.lastY;
      const currentDistance = Math.sqrt(dx * dx + dy * dy);
      const currentAngle = Math.atan2(dy, dx);

      const midPoint = {
        x: (t1.lastX + t2.lastX) / 2,
        y: (t1.lastY + t2.lastY) / 2,
      };

      if (!this.gestureLocked) {
        const scaleDelta = Math.abs(currentDistance / this.initialPinchDistance - 1);
        const rotationDelta = Math.abs(currentAngle - this.initialPinchAngle);

        if (scaleDelta > SCALE_THRESHOLD || rotationDelta > ROTATION_THRESHOLD) {
          this.gestureLocked = true;

          const canvasMid = this.getCanvasPoint(midPoint.x, midPoint.y);
          const canvasPoint1 = this.getCanvasPoint(t1.startX, t1.startY);
          const canvasPoint2 = this.getCanvasPoint(t2.startX, t2.startY);
          const initialCanvasDx = canvasPoint2.x - canvasPoint1.x;
          const initialCanvasDy = canvasPoint2.y - canvasPoint1.y;
          const initialCanvasAngle = Math.atan2(initialCanvasDy, initialCanvasDx);

          const target = this.hitTest(canvasMid.x, canvasMid.y);
          if (target && rotationDelta > scaleDelta * 2) {
            this.currentGesture = GestureType.ROTATE;
            this.dragTarget = target;
            this.initialRotation = initialCanvasAngle;
            this.onRotateStart({ x: canvasMid.x, y: canvasMid.y, target });
          } else {
            this.currentGesture = GestureType.PINCH;
            this.dragTarget = null;
            this.initialScale = 1;
            this.onPinchStart({ x: canvasMid.x, y: canvasMid.y, scale: 1 });
          }
        }
      } else if (this.currentGesture === GestureType.PINCH) {
        const scale = clamp(currentDistance / this.initialPinchDistance, SCALE_MIN / this.initialScale, SCALE_MAX / this.initialScale);
        const canvasMid = this.getCanvasPoint(midPoint.x, midPoint.y);
        this.onPinchMove({
          x: canvasMid.x,
          y: canvasMid.y,
          scale,
          deltaScale: scale - this.initialScale,
        });
      } else if (this.currentGesture === GestureType.ROTATE) {
        const canvasMid = this.getCanvasPoint(midPoint.x, midPoint.y);
        const canvasPoint1 = this.getCanvasPoint(t1.lastX, t1.lastY);
        const canvasPoint2 = this.getCanvasPoint(t2.lastX, t2.lastY);
        const canvasDx = canvasPoint2.x - canvasPoint1.x;
        const canvasDy = canvasPoint2.y - canvasPoint1.y;
        const currentCanvasAngle = Math.atan2(canvasDy, canvasDx);

        const deltaAngle = currentCanvasAngle - this.initialRotation;
        this.initialRotation = currentCanvasAngle;

        this.onRotateMove({
          x: canvasMid.x,
          y: canvasMid.y,
          angle: currentCanvasAngle,
          deltaAngle,
          target: this.dragTarget,
        });
      }
    }
  }

  _handleTouchEnd(e) {
    e.preventDefault();

    const endedTouchIds = [];
    let lastEndedPoint = null;

    for (const touch of e.changedTouches) {
      const existing = this.touches.get(touch.identifier);
      if (existing) {
        const duration = Date.now() - existing.startTime;
        const dx = existing.lastX - existing.startX;
        const dy = existing.lastY - existing.startY;
        const distance = Math.sqrt(dx * dx + dy * dy);

        if (this.currentGesture === GestureType.NONE &&
            distance < GESTURE_THRESHOLD &&
            duration < TAP_TIMEOUT &&
            this.touches.size <= 1) {
          const canvasPoint = this.getCanvasPoint(existing.startX, existing.startY);
          this.onTap({ x: canvasPoint.x, y: canvasPoint.y });
        }

        lastEndedPoint = this._getTouchPoint(touch);
        endedTouchIds.push(touch.identifier);
        this.touches.delete(touch.identifier);
      }
    }

    const remainingTouches = this.touches.size;

    if (this.gestureLocked && remainingTouches === 0) {
      const canvasPoint = lastEndedPoint
        ? this.getCanvasPoint(lastEndedPoint.x, lastEndedPoint.y)
        : { x: 0, y: 0 };

      switch (this.currentGesture) {
        case GestureType.DRAG:
          this.onDragEnd({
            x: canvasPoint.x,
            y: canvasPoint.y,
            target: this.dragTarget,
            cancelled: false,
            isPan: !this.dragTarget,
          });
          break;
        case GestureType.ROTATE:
          this.onRotateEnd({ x: canvasPoint.x, y: canvasPoint.y, target: this.dragTarget, cancelled: false });
          break;
        case GestureType.PINCH:
          this.onPinchEnd({ x: canvasPoint.x, y: canvasPoint.y, cancelled: false });
          break;
      }

      this._resetState();
    } else if (remainingTouches === 0) {
      this._resetState();
    } else if (remainingTouches === 1 && this.gestureLocked) {
      if (this.currentGesture === GestureType.ROTATE || this.currentGesture === GestureType.PINCH) {
        const [remainingTouch] = this.touches.values();
        const canvasPoint = this.getCanvasPoint(remainingTouch.lastX, remainingTouch.lastY);

        if (this.currentGesture === GestureType.ROTATE) {
          this.onRotateEnd({ x: canvasPoint.x, y: canvasPoint.y, target: this.dragTarget, cancelled: false });
        } else if (this.currentGesture === GestureType.PINCH) {
          this.onPinchEnd({ x: canvasPoint.x, y: canvasPoint.y, cancelled: false });
        }

        remainingTouch.startX = remainingTouch.lastX;
        remainingTouch.startY = remainingTouch.lastY;
        remainingTouch.startClientX = remainingTouch.lastClientX;
        remainingTouch.startClientY = remainingTouch.lastClientY;
        remainingTouch.startTime = Date.now();

        this.gestureStartPos = { x: remainingTouch.startX, y: remainingTouch.startY };
        this.gestureStartTime = remainingTouch.startTime;
        this.currentGesture = GestureType.NONE;
        this.gestureLocked = false;
        this.dragTarget = null;
        this.initialPinchDistance = 0;
        this.initialPinchAngle = 0;
        this.initialRotation = 0;
        this.initialScale = 1;
        this._clearLongPressTimer();

        this.longPressTimer = setTimeout(() => {
          if (this.currentGesture === GestureType.NONE && this.touches.size === 1) {
            const canvasPt = this.getCanvasPoint(remainingTouch.startX, remainingTouch.startY);
            const target = this.hitTest(canvasPt.x, canvasPt.y);
            if (target) {
              const isPlaced = true;
              if (isPlaced) {
                this.currentGesture = GestureType.DRAG;
                this.gestureLocked = true;
                this.dragTarget = target;
                this.onDragStart({ x: canvasPt.x, y: canvasPt.y, target });
              }
            } else {
              this.currentGesture = GestureType.DRAG;
              this.gestureLocked = true;
              this.dragTarget = null;
              const moveCanvasPoint = this.getCanvasPoint(remainingTouch.lastX, remainingTouch.lastY);
              this.onDragStart({ x: moveCanvasPoint.x, y: moveCanvasPoint.y, target: null, isPan: true });
            }
          }
        }, LONG_PRESS_TIMEOUT);
      } else if (this.currentGesture === GestureType.DRAG) {
      }
    }
  }

  _handleTouchCancel(e) {
    e.preventDefault();

    if (this.gestureLocked) {
      const lastTouch = this.touches.values().next().value;
      const canvasPoint = lastTouch
        ? this.getCanvasPoint(lastTouch.lastX, lastTouch.lastY)
        : { x: 0, y: 0 };

      switch (this.currentGesture) {
        case GestureType.DRAG:
          this.onDragEnd({
            x: canvasPoint.x,
            y: canvasPoint.y,
            target: this.dragTarget,
            cancelled: true,
            isPan: !this.dragTarget,
          });
          break;
        case GestureType.ROTATE:
          this.onRotateEnd({ x: canvasPoint.x, y: canvasPoint.y, target: this.dragTarget, cancelled: true });
          break;
        case GestureType.PINCH:
          this.onPinchEnd({ x: canvasPoint.x, y: canvasPoint.y, cancelled: true });
          break;
      }
    }

    this._resetState();
  }

  updateOptions(options = {}) {
    if (options.onTap !== undefined) this.onTap = options.onTap;
    if (options.onDragStart !== undefined) this.onDragStart = options.onDragStart;
    if (options.onDragMove !== undefined) this.onDragMove = options.onDragMove;
    if (options.onDragEnd !== undefined) this.onDragEnd = options.onDragEnd;
    if (options.onRotateStart !== undefined) this.onRotateStart = options.onRotateStart;
    if (options.onRotateMove !== undefined) this.onRotateMove = options.onRotateMove;
    if (options.onRotateEnd !== undefined) this.onRotateEnd = options.onRotateEnd;
    if (options.onPinchStart !== undefined) this.onPinchStart = options.onPinchStart;
    if (options.onPinchMove !== undefined) this.onPinchMove = options.onPinchMove;
    if (options.onPinchEnd !== undefined) this.onPinchEnd = options.onPinchEnd;
    if (options.onUndo !== undefined) this.onUndo = options.onUndo;
    if (options.getCanvasPoint !== undefined) this.getCanvasPoint = options.getCanvasPoint;
    if (options.hitTest !== undefined) this.hitTest = options.hitTest;
  }

  getCurrentGesture() {
    return this.currentGesture;
  }

  isGestureActive() {
    return this.gestureLocked;
  }

  isIdle() {
    return !this.gestureLocked && this.touches.size === 0;
  }
}

export { SCALE_MIN, SCALE_MAX };
