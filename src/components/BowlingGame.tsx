"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  cumulativeScores,
  frameMarks,
  framesCompleted,
  isGameComplete,
  nextThrow,
} from "@/lib/scoring";

// ---- Ball customization -------------------------------------------------

export interface BallStyle {
  color: string;
  pattern: Pattern;
}
type Pattern =
  | "solid"
  | "swirl"
  | "stripes"
  | "speckle"
  | "two-tone"
  | "snowflake"
  | "candy-cane";

const COLORS: { name: string; value: string }[] = [
  { name: "Crimson", value: "#c1121f" },
  { name: "Cranberry", value: "#9f1239" },
  { name: "Pine", value: "#14532d" },
  { name: "Green", value: "#16a34a" },
  { name: "Gold", value: "#d97706" },
  { name: "Royal", value: "#1d4ed8" },
  { name: "Purple", value: "#7c3aed" },
  { name: "Teal", value: "#0d9488" },
  { name: "Orange", value: "#ea580c" },
  { name: "Pink", value: "#ec4899" },
  { name: "Black", value: "#1f2937" },
  { name: "White", value: "#e5e7eb" },
];
const PATTERNS: { name: string; value: Pattern }[] = [
  { name: "Solid", value: "solid" },
  { name: "Swirl", value: "swirl" },
  { name: "Stripes", value: "stripes" },
  { name: "Speckle", value: "speckle" },
  { name: "Two-Tone", value: "two-tone" },
  { name: "Snowflake", value: "snowflake" },
  { name: "Candy Cane", value: "candy-cane" },
];

// ---- Lane geometry (feet) ------------------------------------------------

const LANE_HALF = 1.73; // lane is 41.5" wide
const HEAD_PIN_Y = 60;
const BALL_R = 0.354;
const PIN_R = 0.2;
const AIM_Y = -6; // ball waits on the approach, behind the foul line (y=0)
const MAX_AIM_X = 1.35;
const MAX_ANGLE = 0.035; // radians, ~2 degrees
const MAX_TWIRLS = 4; // 4 quick twirls = maximum curve
const HOOK_ACCEL = 1.9; // ft/s^2 at full spin, backend profile below

// Standard pin spots: head pin at (0, 60), 12" spacing.
const PIN_HOME: { x: number; y: number }[] = (() => {
  const spots: { x: number; y: number }[] = [];
  for (let row = 0; row < 4; row++) {
    for (let k = 0; k <= row; k++) {
      spots.push({
        x: (k - row / 2) * 1.0,
        y: HEAD_PIN_Y + row * 0.866,
      });
    }
  }
  return spots;
})();

interface Pin {
  x: number;
  y: number;
  home: number;
  standing: boolean;
  vx: number;
  vy: number;
  fallAngle: number;
  fallAmount: number;
  spinRate: number;
}

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number; // -1..1, + curves right, - curves left
  gutter: boolean;
  rot: number;
  hookRot: number;
}

type Phase = "aim" | "rolling" | "message" | "over";
type AimMode = "position" | "angle";

interface UiState {
  rolls: number[][];
  current: number;
  message: string | null;
  over: boolean;
  mode: AimMode;
}

interface Gesture {
  points: { x: number; y: number; t: number }[];
  startX: number;
  startY: number;
  startT: number;
  startAimX: number;
  startAngle: number;
  onBall: boolean;
  adjustLocked: boolean;
  maxDisp: number;
}

function freshPins(): Pin[] {
  return PIN_HOME.map((p, i) => ({
    x: p.x,
    y: p.y,
    home: i,
    standing: true,
    vx: 0,
    vy: 0,
    fallAngle: 0,
    fallAmount: 0,
    spinRate: 0,
  }));
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Projection: foul line sits high enough to leave a real approach below it,
// so the finger has room to move before letting go.
function geom(w: number, h: number) {
  const cx = w / 2;
  const foulY = h * 0.66;
  const headY = h * 0.145;
  const laneHalfPx = Math.min(w * 0.37, h * 0.27);
  const pxPerFt = laneHalfPx / LANE_HALF;
  const C = 40;
  const scale = (yFt: number) => C / (yFt + C);
  const projY = (yFt: number) => {
    const t = yFt / (yFt + C) / (HEAD_PIN_Y / (HEAD_PIN_Y + C));
    return foulY - t * (foulY - headY);
  };
  const projX = (xFt: number, yFt: number) =>
    cx + xFt * pxPerFt * scale(yFt);
  return { cx, foulY, headY, laneHalfPx, pxPerFt, scale, projX, projY };
}

const LIGHT_COLORS = ["#ef4444", "#fbbf24", "#22c55e", "#38bdf8", "#f8fafc"];

export default function BowlingGame() {
  const [screen, setScreen] = useState<"setup" | "game">("setup");
  const [playerCount, setPlayerCount] = useState<1 | 2>(1);
  const [balls, setBalls] = useState<[BallStyle, BallStyle]>([
    { color: "#c1121f", pattern: "snowflake" },
    { color: "#14532d", pattern: "candy-cane" },
  ]);
  const [ui, setUi] = useState<UiState>({
    rolls: [[], []],
    current: 0,
    message: null,
    over: false,
    mode: "position",
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Authoritative game state in refs (the render loop reads these).
  const g = useRef({
    playerCount: 1 as 1 | 2,
    balls: balls as [BallStyle, BallStyle],
    rolls: [[], []] as number[][],
    current: 0,
    phase: "aim" as Phase,
    mode: "position" as AimMode,
    pins: freshPins(),
    ball: null as Ball | null,
    aimX: 0,
    aimAngle: 0,
    standingBefore: 10,
    rollTime: 0,
    settleTime: 0,
    pendingFreshRack: true,
    touch: null as Gesture | null,
    spinPreview: 0, // -1..1, fraction of max curve
  });

  function syncUi(message: string | null) {
    setUi({
      rolls: g.current.rolls.map((r) => [...r]),
      current: g.current.current,
      message,
      over: g.current.phase === "over",
      mode: g.current.mode,
    });
  }

  function resetAim() {
    const s = g.current;
    s.aimX = 0;
    s.aimAngle = 0;
    s.mode = "position";
    s.touch = null;
    s.spinPreview = 0;
  }

  function startGame() {
    const s = g.current;
    s.playerCount = playerCount;
    s.balls = balls;
    s.rolls = [[], []];
    s.current = 0;
    s.phase = "aim";
    s.pins = freshPins();
    s.ball = null;
    resetAim();
    setScreen("game");
    syncUi(null);
  }

  // ---- Throw resolution ---------------------------------------------------

  function finishThrow() {
    const s = g.current;
    const standing = s.pins.filter((p) => p.standing).length;
    const knocked = s.standingBefore - standing;
    const player = s.current;
    const framesBefore = framesCompleted(s.rolls[player]);
    s.rolls[player] = [...s.rolls[player], knocked];
    const framesAfter = framesCompleted(s.rolls[player]);

    const nt = nextThrow(s.rolls[player]);
    void nt;
    let msg: string;
    if (knocked === 10 && s.standingBefore === 10) msg = "❄ STRIKE! ❄";
    else if (knocked === s.standingBefore && s.standingBefore < 10)
      msg = "❄ SPARE! ❄";
    else if (knocked === 0) msg = s.ball?.gutter ? "Gutter ball" : "Miss";
    else msg = `${knocked} pin${knocked === 1 ? "" : "s"}`;

    const done0 = isGameComplete(s.rolls[0]);
    const done1 = s.playerCount === 1 || isGameComplete(s.rolls[1]);
    if (done0 && done1) {
      s.phase = "over";
      syncUi(msg);
      return;
    }

    // Turn order: finishing a frame hands over in 2 player; mid-frame stays.
    if (s.playerCount === 2 && framesAfter > framesBefore) {
      s.current = player === 0 ? 1 : 0;
      msg += ` — Player ${s.current + 1} up`;
    }
    const next = nextThrow(s.rolls[s.current]);
    s.pendingFreshRack = next ? next.freshRack : true;
    s.phase = "message";
    syncUi(msg);
    window.setTimeout(() => {
      if (s.phase !== "message") return;
      if (s.pendingFreshRack) {
        s.pins = freshPins();
      } else {
        // Clear fallen pins; standing pins stay on their spots.
        s.pins = s.pins.map((p) =>
          p.standing
            ? { ...p, x: PIN_HOME[p.home].x, y: PIN_HOME[p.home].y, vx: 0, vy: 0 }
            : { ...p, vx: 0, vy: 0 }
        );
      }
      s.ball = null;
      resetAim();
      s.phase = "aim";
      syncUi(null);
    }, 1500);
  }

  // ---- Physics --------------------------------------------------------------

  function stepPhysics(dt: number) {
    const s = g.current;
    const ball = s.ball;
    if (!ball) return;
    s.rollTime += dt;

    if (!ball.gutter) {
      // Skid straight on the oil, hook through the backend, then settle
      // into the roll. Spin is -1..1 (4 twirls = 1), so curve amount is
      // directly proportional to how much the finger twirled.
      const profile =
        smoothstep(26, 44, ball.y) * (1 - smoothstep(50, 59, ball.y) * 0.9);
      ball.vx += ball.spin * HOOK_ACCEL * profile * dt;
      ball.vx *= Math.exp(-0.04 * dt);
    }
    ball.vy = Math.max(0, ball.vy - 0.55 * dt);
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    ball.rot += (ball.vy * dt) / BALL_R;
    ball.hookRot += ball.spin * dt * 3.5;

    if (
      !ball.gutter &&
      ball.y > 0 &&
      Math.abs(ball.x) > LANE_HALF + 0.04 &&
      ball.y < 62
    ) {
      ball.gutter = true;
      ball.x = Math.sign(ball.x) * (LANE_HALF + 0.36);
      ball.vx = 0;
      ball.spin = 0;
    }

    // Ball vs pins.
    if (!ball.gutter) {
      for (const pin of s.pins) {
        if (!pin.standing) continue;
        const dx = pin.x - ball.x;
        const dy = pin.y - ball.y;
        const d = Math.hypot(dx, dy);
        if (d < BALL_R + PIN_R && d > 0.0001) {
          const nx = dx / d;
          const ny = dy / d;
          const speed = Math.hypot(ball.vx, ball.vy);
          pin.standing = false;
          pin.vx = nx * Math.max(6, speed * 0.52) + ball.vx * 0.3;
          pin.vy = ny * Math.max(6, speed * 0.52) + ball.vy * 0.3;
          pin.fallAngle = Math.atan2(nx, ny);
          pin.spinRate = (Math.random() - 0.5) * 6;
          ball.vx -= nx * 1.1;
          ball.vy *= 0.95;
        }
      }
    }

    // Flying pins vs standing pins.
    for (const pin of s.pins) {
      if (pin.standing) continue;
      pin.fallAmount = Math.min(1, pin.fallAmount + dt * 5);
      pin.x += pin.vx * dt;
      pin.y += pin.vy * dt;
      const damp = Math.exp(-2.4 * dt);
      pin.vx *= damp;
      pin.vy *= damp;
      pin.fallAngle += pin.spinRate * dt * 0.4;
      const speed = Math.hypot(pin.vx, pin.vy);
      if (speed > 2.2) {
        for (const other of s.pins) {
          if (!other.standing) continue;
          const dx = other.x - pin.x;
          const dy = other.y - pin.y;
          const d = Math.hypot(dx, dy);
          if (d < PIN_R * 2.6 && d > 0.0001) {
            other.standing = false;
            other.vx = (dx / d) * speed * 0.78;
            other.vy = (dy / d) * speed * 0.78;
            other.fallAngle = Math.atan2(dx / d, dy / d);
            other.spinRate = (Math.random() - 0.5) * 6;
            pin.vx *= 0.5;
            pin.vy *= 0.5;
          }
        }
      }
    }

    const ballDone = ball.y > 64.6 || ball.vy < 1.5 || s.rollTime > 7;
    if (ballDone) {
      s.settleTime += dt;
      const pinsMoving = s.pins.some(
        (p) => !p.standing && Math.hypot(p.vx, p.vy) > 1.2
      );
      if (s.settleTime > 0.75 && !pinsMoving) {
        finishThrow();
      }
    }
  }

  // ---- Input: tap ball to switch mode, drag to adjust, twirl + swipe -------

  function turningOf(points: { x: number; y: number; t: number }[]) {
    // Total signed turning angle of the finger path. Clockwise on screen
    // (y down) accumulates positive, and curves the ball right. Per-segment
    // contribution is capped so a direction reversal (dragging back and
    // forth while adjusting) doesn't fake a twirl.
    const pts: { x: number; y: number }[] = [];
    for (const p of points) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 10) pts.push(p);
    }
    let total = 0;
    for (let i = 2; i < pts.length; i++) {
      const a1 = Math.atan2(pts[i - 1].y - pts[i - 2].y, pts[i - 1].x - pts[i - 2].x);
      const a2 = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
      let d = a2 - a1;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      total += clamp(d, -0.9, 0.9);
    }
    return total;
  }

  // Twirl amount -> curve amount. 4 full twirls = maximum (1).
  function spinFromTurning(turning: number) {
    return clamp(turning / (Math.PI * 2) / MAX_TWIRLS, -1, 1);
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    if (s.phase !== "aim") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const gm = geom(rect.width, rect.height);
    const bx = gm.projX(s.aimX, AIM_Y);
    const by = gm.projY(AIM_Y);
    const br = BALL_R * gm.pxPerFt * gm.scale(AIM_Y);
    s.touch = {
      points: [{ x, y, t: performance.now() }],
      startX: x,
      startY: y,
      startT: performance.now(),
      startAimX: s.aimX,
      startAngle: s.aimAngle,
      onBall: Math.hypot(x - bx, y - by) < Math.max(br * 1.7, 54),
      adjustLocked: false,
      maxDisp: 0,
    };
    s.spinPreview = 0;
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    const touch = s.touch;
    if (!touch || s.phase !== "aim") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const now = performance.now();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    touch.points.push({ x, y, t: now });
    const dx = x - touch.startX;
    const dy = y - touch.startY;
    touch.maxDisp = Math.max(touch.maxDisp, Math.hypot(dx, dy));

    const turning = turningOf(touch.points);
    s.spinPreview = spinFromTurning(
      turningOf(touch.points.filter((p) => p.t < now - 90))
    );

    if (!touch.adjustLocked) {
      if (Math.abs(turning) > Math.PI * 1.1) {
        // It's a twirl, not an adjustment — undo any drift it caused.
        s.aimX = touch.startAimX;
        s.aimAngle = touch.startAngle;
        touch.adjustLocked = true;
      } else if (dy < -70 && Math.abs(dy) > Math.abs(dx) * 1.6) {
        // Upward throw motion — freeze the adjustment where it is.
        touch.adjustLocked = true;
      } else if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy) * 0.6) {
        // Sideways drag adjusts the current mode, Wii Sports style.
        const gm = geom(rect.width, rect.height);
        if (s.mode === "position") {
          const pxPerFtHere = gm.pxPerFt * gm.scale(AIM_Y);
          s.aimX = clamp(
            touch.startAimX + dx / pxPerFtHere,
            -MAX_AIM_X,
            MAX_AIM_X
          );
        } else {
          s.aimAngle = clamp(
            touch.startAngle + dx * 0.00025,
            -MAX_ANGLE,
            MAX_ANGLE
          );
        }
      }
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    const touch = s.touch;
    if (!touch || s.phase !== "aim") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const now = performance.now();
    const points = touch.points;
    points.push({ x: e.clientX - rect.left, y: e.clientY - rect.top, t: now });
    s.touch = null;

    // Tap on the ball alternates Position / Angle mode.
    if (touch.onBall && touch.maxDisp < 14 && now - touch.startT < 350) {
      s.mode = s.mode === "position" ? "angle" : "position";
      s.spinPreview = 0;
      syncUi(null);
      return;
    }

    // Flick velocity from the last ~110ms of movement.
    const recent = points.filter((p) => p.t >= now - 110);
    const first = recent[0] ?? points[0];
    const last = points[points.length - 1];
    const dt = Math.max(16, last.t - first.t) / 1000;
    const vxPx = (last.x - first.x) / dt;
    const vyPx = (last.y - first.y) / dt;

    // Needs a real upward flick; anything else just ends the gesture
    // (an adjustment drag keeps its new position/angle).
    if (vyPx > -rect.height * 0.5) {
      s.spinPreview = 0;
      return;
    }

    const spin = spinFromTurning(
      turningOf(points.filter((p) => p.t < now - 80))
    );
    const speedNorm = Math.hypot(vxPx, vyPx) / rect.height; // heights/sec
    const vy = clamp(13 + speedNorm * 8, 15, 28);

    s.standingBefore = s.pins.filter((p) => p.standing).length;
    s.ball = {
      x: s.aimX,
      y: AIM_Y,
      vx: Math.tan(s.aimAngle) * vy,
      vy,
      spin,
      gutter: false,
      rot: 0,
      hookRot: 0,
    };
    s.rollTime = 0;
    s.settleTime = 0;
    s.spinPreview = 0;
    s.phase = "rolling";
  }

  // ---- Rendering -------------------------------------------------------------

  useEffect(() => {
    if (screen !== "game") return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let lastT = performance.now();

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(wrap.clientWidth * dpr);
      canvas.height = Math.round(wrap.clientHeight * dpr);
      canvas.style.width = `${wrap.clientWidth}px`;
      canvas.style.height = `${wrap.clientHeight}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const frame = (now: number) => {
      const dt = Math.min(0.033, (now - lastT) / 1000);
      lastT = now;
      if (g.current.phase === "rolling") {
        const sub = 3;
        for (let i = 0; i < sub; i++) {
          if (g.current.phase !== "rolling") break;
          stepPhysics(dt / sub);
        }
      }
      draw(ctx, canvas, now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  function draw(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    now: number
  ) {
    const s = g.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { cx, foulY, headY, laneHalfPx, pxPerFt, scale, projX, projY } =
      geom(w, h);
    const tSec = now / 1000;

    // Night-pine backdrop.
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#04150d");
    bg.addColorStop(0.55, "#07271a");
    bg.addColorStop(1, "#0a1f14");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Masking unit above the pins: garland swags, lights, greeting.
    const maskH = Math.max(44, headY - 34);
    ctx.fillStyle = "#052e1b";
    ctx.fillRect(0, 0, w, maskH);
    ctx.fillStyle = "#b8860b";
    ctx.fillRect(0, maskH - 2, w, 2);
    drawGarland(ctx, w, maskH, tSec);
    ctx.fillStyle = "#fbbf24";
    ctx.font = `800 ${Math.min(21, w * 0.052)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MERRY CHRISTMAS", cx, maskH * 0.42);

    // Christmas trees flanking the pin deck.
    drawTree(ctx, cx - laneHalfPx - 40, projY(58), 62, tSec);
    drawTree(ctx, cx + laneHalfPx + 40, projY(58), 62, tSec + 2);

    const lanePoly = (halfFt: number, y0: number, y1: number) => {
      ctx.beginPath();
      ctx.moveTo(projX(-halfFt, y0), projY(y0));
      ctx.lineTo(projX(halfFt, y0), projY(y0));
      ctx.lineTo(projX(halfFt, y1), projY(y1));
      ctx.lineTo(projX(-halfFt, y1), projY(y1));
      ctx.closePath();
    };

    // Snow banks alongside the lane.
    ctx.fillStyle = "rgba(226,240,248,0.92)";
    for (const side of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const yFt = -8 + i * 11;
        const ex = projX(side * (LANE_HALF + 1.55), yFt);
        const ey = projY(yFt);
        const ew = 46 * scale(yFt) + 12;
        ctx.beginPath();
        ctx.ellipse(ex, ey, ew, ew * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Approach: red carpet behind the foul line, room for the finger.
    const carpet = ctx.createLinearGradient(0, foulY, 0, h);
    carpet.addColorStop(0, "#991b1b");
    carpet.addColorStop(1, "#5f0f0f");
    ctx.fillStyle = carpet;
    lanePoly(LANE_HALF + 0.72, -11, 0);
    ctx.fill();
    // Approach dots.
    ctx.fillStyle = "rgba(251,191,36,0.85)";
    for (const dy of [-3, -6]) {
      for (const dx of [-1.05, -0.35, 0.35, 1.05]) {
        ctx.beginPath();
        ctx.arc(projX(dx, dy), projY(dy), 3.2 * scale(dy), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Gutters: deep green with gold trim.
    ctx.fillStyle = "#14532d";
    lanePoly(LANE_HALF + 0.72, 0, 64);
    ctx.fill();

    // Lane wood.
    const wood = ctx.createLinearGradient(0, headY, 0, foulY);
    wood.addColorStop(0, "#a86f36");
    wood.addColorStop(0.5, "#cf9450");
    wood.addColorStop(1, "#e6b26c");
    ctx.fillStyle = wood;
    lanePoly(LANE_HALF, 0, 64);
    ctx.fill();
    // Boards, faintly tinted red/green for the season.
    for (let i = -5; i <= 5; i++) {
      const x = (i / 5) * LANE_HALF;
      ctx.strokeStyle =
        i % 2 === 0 ? "rgba(120,72,20,0.35)" : "rgba(20,83,45,0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(projX(x, 0), projY(0));
      ctx.lineTo(projX(x, 64), projY(64));
      ctx.stroke();
    }
    // Pin deck.
    ctx.fillStyle = "rgba(127,29,29,0.35)";
    lanePoly(LANE_HALF, 57.5, 64);
    ctx.fill();
    // Gold lane arrows.
    ctx.fillStyle = "rgba(180,120,20,0.85)";
    for (const ax of [-1.3, -0.78, -0.26, 0.26, 0.78, 1.3]) {
      const y = 15 + Math.abs(ax) * 2.2;
      const px = projX(ax, y);
      const py = projY(y);
      const sz = 7 * scale(y) + 2;
      ctx.beginPath();
      ctx.moveTo(px, py - sz * 1.8);
      ctx.lineTo(px - sz * 0.5, py + sz);
      ctx.lineTo(px + sz * 0.5, py + sz);
      ctx.closePath();
      ctx.fill();
    }

    // Foul line — the throw begins here. Red bar, gold edges.
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(projX(-LANE_HALF - 0.72, 0), foulY - 2.5, (LANE_HALF + 0.72) * 2 * pxPerFt, 5);
    ctx.fillStyle = "#fbbf24";
    ctx.fillRect(projX(-LANE_HALF - 0.72, 0), foulY - 3.5, (LANE_HALF + 0.72) * 2 * pxPerFt, 1.4);
    ctx.fillRect(projX(-LANE_HALF - 0.72, 0), foulY + 2.1, (LANE_HALF + 0.72) * 2 * pxPerFt, 1.4);

    // String lights down both sides of the lane.
    let li = 0;
    for (const side of [-1, 1]) {
      for (let yFt = -9; yFt <= 62; yFt += 4.2) {
        const lx = projX(side * (LANE_HALF + 0.95), yFt);
        const ly = projY(yFt) - 4 * scale(yFt);
        const r = 3.4 * scale(yFt) + 1.2;
        const tw = 0.65 + 0.35 * Math.sin(tSec * 2.6 + li * 1.7);
        ctx.globalAlpha = 0.28 * tw;
        ctx.fillStyle = LIGHT_COLORS[li % LIGHT_COLORS.length];
        ctx.beginPath();
        ctx.arc(lx, ly, r * 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = tw;
        ctx.beginPath();
        ctx.arc(lx, ly, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        li++;
      }
    }

    // Angle-mode aim line (Wii Sports style dotted guide).
    if (s.phase === "aim" && s.mode === "angle") {
      const tan = Math.tan(s.aimAngle);
      for (let yFt = AIM_Y + 2; yFt <= 52; yFt += 3.4) {
        const xFt = s.aimX + tan * (yFt - AIM_Y);
        const px = projX(xFt, yFt);
        const py = projY(yFt);
        const r = 4.2 * scale(yFt) + 1.4;
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(220,38,38,0.9)";
        ctx.beginPath();
        ctx.arc(px, py, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
      // Arrowhead at the end of the guide.
      const endY = 55;
      const ex = projX(s.aimX + tan * (endY - AIM_Y), endY);
      const ey = projY(endY);
      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.moveTo(ex, ey - 13);
      ctx.lineTo(ex - 8, ey + 5);
      ctx.lineTo(ex + 8, ey + 5);
      ctx.closePath();
      ctx.fill();
    }

    // Pins, far to near.
    const pinsSorted = [...s.pins].sort((a, b) => b.y - a.y);
    for (const pin of pinsSorted) {
      if (!pin.standing && pin.fallAmount >= 1 && s.phase === "aim") continue;
      drawPin(ctx, projX(pin.x, pin.y), projY(pin.y), pxPerFt * scale(pin.y), pin);
    }

    // Ball.
    const style = s.balls[s.current];
    if (s.phase === "aim") {
      const bx = projX(s.aimX, AIM_Y);
      const by = projY(AIM_Y);
      const br = BALL_R * pxPerFt * scale(AIM_Y);

      if (s.mode === "position") {
        // Pulsing chevrons: drag left/right to move the ball.
        const pulse = 4 + Math.sin(tSec * 4) * 3;
        ctx.fillStyle = "#fbbf24";
        for (const side of [-1, 1]) {
          const chevX = bx + side * (br + 16 + pulse);
          ctx.beginPath();
          ctx.moveTo(chevX + side * 9, by);
          ctx.lineTo(chevX - side * 5, by - 11);
          ctx.lineTo(chevX - side * 5, by + 11);
          ctx.closePath();
          ctx.fill();
        }
      }

      drawBall(ctx, bx, by, br, style, 0, 0);

      // Mode label above the ball.
      const label = s.mode === "position" ? "◀ POSITION ▶" : "ANGLE";
      ctx.font = "800 13px system-ui, sans-serif";
      const tw = ctx.measureText(label).width + 22;
      const lx = bx - tw / 2;
      const ly = by - br - 34;
      ctx.fillStyle = s.mode === "position" ? "#991b1b" : "#14532d";
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(lx, ly, tw, 24, 12);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff7e0";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, bx, ly + 12.5);

      if (Math.abs(s.spinPreview) > 0.02) {
        drawSpinMeter(ctx, bx, by, br + 17, s.spinPreview);
      }
    } else if (s.ball) {
      const b = s.ball;
      const r = BALL_R * pxPerFt * scale(b.y);
      drawBall(ctx, projX(b.x, b.y), projY(b.y), r, style, b.rot, b.hookRot);
    }

    // Snowfall over the whole scene.
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 80; i++) {
      const seed = i * 137.5;
      const fx = ((seed * 7.13) % (w + 20)) + Math.sin(tSec * 0.8 + i) * 11;
      const speed = 26 + ((i * 53) % 40);
      const fy = ((seed + tSec * speed) % (h + 12)) - 6;
      ctx.globalAlpha = 0.22 + ((i * 29) % 40) / 100;
      ctx.beginPath();
      ctx.arc(fx, fy, 1 + ((i * 17) % 16) / 9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawGarland(
    ctx: CanvasRenderingContext2D,
    w: number,
    maskH: number,
    tSec: number
  ) {
    const swags = Math.max(3, Math.round(w / 130));
    const swagW = w / swags;
    for (let i = 0; i < swags; i++) {
      const x0 = i * swagW;
      const sag = maskH * 0.34;
      const y0 = 4;
      ctx.strokeStyle = "#166534";
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(x0 + swagW / 2, y0 + sag * 2, x0 + swagW, y0);
      ctx.stroke();
      // Bulbs along the swag.
      for (let k = 1; k <= 5; k++) {
        const u = k / 6;
        const bx = x0 + swagW * u;
        const by = y0 + sag * 2 * 2 * u * (1 - u) + 3;
        const tw = 0.65 + 0.35 * Math.sin(tSec * 3 + i * 2.1 + k * 1.3);
        ctx.globalAlpha = 0.3 * tw;
        ctx.fillStyle = LIGHT_COLORS[(i + k) % LIGHT_COLORS.length];
        ctx.beginPath();
        ctx.arc(bx, by, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = tw;
        ctx.beginPath();
        ctx.arc(bx, by, 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // Holly berries at the joints.
      ctx.fillStyle = "#dc2626";
      for (const [ox, oy] of [[0, 0], [5, 4], [-5, 4]]) {
        ctx.beginPath();
        ctx.arc(x0 + ox, y0 + 3 + oy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawTree(
    ctx: CanvasRenderingContext2D,
    cx: number,
    baseY: number,
    size: number,
    tSec: number
  ) {
    ctx.save();
    ctx.translate(cx, baseY);
    // Trunk + snow mound.
    ctx.fillStyle = "#5b3a1e";
    ctx.fillRect(-4, -8, 8, 10);
    ctx.fillStyle = "rgba(226,240,248,0.95)";
    ctx.beginPath();
    ctx.ellipse(0, 3, size * 0.42, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    // Layered boughs.
    const layers: [number, number, number][] = [
      [size * 0.52, -size * 0.18, -size * 0.78],
      [size * 0.42, -size * 0.55, -size * 1.14],
      [size * 0.3, -size * 0.92, -size * 1.48],
    ];
    for (const [halfW, yBase, yTop] of layers) {
      const grad = ctx.createLinearGradient(0, yTop, 0, yBase);
      grad.addColorStop(0, "#1d7a44");
      grad.addColorStop(1, "#0e4d29");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-halfW, yBase);
      ctx.quadraticCurveTo(-halfW * 0.4, (yBase + yTop) / 2, 0, yTop);
      ctx.quadraticCurveTo(halfW * 0.4, (yBase + yTop) / 2, halfW, yBase);
      ctx.quadraticCurveTo(0, yBase + 7, -halfW, yBase);
      ctx.closePath();
      ctx.fill();
      // Snow dusting.
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.beginPath();
      ctx.ellipse(0, yBase - 2, halfW * 0.72, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Ornaments.
    const orns: [number, number][] = [
      [-0.3, -0.42], [0.22, -0.5], [-0.12, -0.72], [0.3, -0.86],
      [-0.26, -0.98], [0.1, -1.08], [-0.08, -1.28], [0.16, -0.3],
    ];
    orns.forEach(([ox, oy], i) => {
      const tw = 0.7 + 0.3 * Math.sin(tSec * 2.4 + i * 1.9);
      ctx.globalAlpha = tw;
      ctx.fillStyle = LIGHT_COLORS[i % LIGHT_COLORS.length];
      ctx.beginPath();
      ctx.arc(ox * size, oy * size, 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    });
    // Gold star.
    ctx.fillStyle = "#fbbf24";
    const sy = -size * 1.56;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 8 : 3.4;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = Math.cos(a) * r;
      const py = sy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawPin(
    ctx: CanvasRenderingContext2D,
    x: number,
    baseY: number,
    pxPerFtAt: number,
    pin: Pin
  ) {
    const pw = 0.42 * pxPerFtAt;
    const ph = 1.28 * pxPerFtAt;
    ctx.save();
    ctx.translate(x, baseY);
    if (!pin.standing) {
      ctx.rotate(Math.sin(pin.fallAngle) * pin.fallAmount * 1.25);
      ctx.scale(1, 1 - pin.fallAmount * 0.45);
      ctx.globalAlpha = 1 - pin.fallAmount * 0.25;
    }
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(0, 1, pw * 0.55, pw * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-pw * 0.5, 0);
    ctx.bezierCurveTo(-pw * 0.52, -ph * 0.35, -pw * 0.2, -ph * 0.52, -pw * 0.17, -ph * 0.68);
    ctx.bezierCurveTo(-pw * 0.3, -ph * 0.82, -pw * 0.26, -ph, 0, -ph);
    ctx.bezierCurveTo(pw * 0.26, -ph, pw * 0.3, -ph * 0.82, pw * 0.17, -ph * 0.68);
    ctx.bezierCurveTo(pw * 0.2, -ph * 0.52, pw * 0.52, -ph * 0.35, pw * 0.5, 0);
    ctx.closePath();
    const grad = ctx.createLinearGradient(-pw / 2, 0, pw / 2, 0);
    grad.addColorStop(0, "#d8e2ea");
    grad.addColorStop(0.45, "#ffffff");
    grad.addColorStop(1, "#c3cfda");
    ctx.fillStyle = grad;
    ctx.fill();
    // Christmas neck stripes: one red, one green.
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(-pw / 2, -ph * 0.79, pw, ph * 0.06);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(-pw / 2, -ph * 0.705, pw, ph * 0.06);
    ctx.restore();
    ctx.restore();
  }

  function drawBall(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    style: BallStyle,
    rot: number,
    hookRot: number
  ) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(x, y + r * 0.82, r * 0.92, r * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = style.color;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot * 0.6 + hookRot);
    const light = style.color === "#e5e7eb" ? "#14532d" : "#ffffff";
    if (style.pattern === "swirl") {
      ctx.strokeStyle = light;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = r * 0.34;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, r * (0.35 + i * 0.3), i * 2.1, i * 2.1 + 3.6);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    } else if (style.pattern === "stripes") {
      ctx.fillStyle = light;
      ctx.globalAlpha = 0.6;
      for (let i = -2; i <= 2; i++) {
        ctx.fillRect(-r, i * r * 0.42 - r * 0.1, r * 2, r * 0.2);
      }
      ctx.globalAlpha = 1;
    } else if (style.pattern === "speckle") {
      ctx.fillStyle = light;
      ctx.globalAlpha = 0.75;
      let seed = 42;
      const rand = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      for (let i = 0; i < 46; i++) {
        const a = rand() * Math.PI * 2;
        const d = Math.sqrt(rand()) * r * 0.92;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * d, Math.sin(a) * d, r * (0.05 + rand() * 0.07), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (style.pattern === "two-tone") {
      ctx.fillStyle = light;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(0, -r, r, r * 2);
      ctx.globalAlpha = 1;
    } else if (style.pattern === "snowflake") {
      ctx.strokeStyle = light;
      ctx.globalAlpha = 0.92;
      ctx.lineCap = "round";
      const flakes: [number, number, number][] = [
        [-0.42, -0.38, 0.3], [0.38, -0.46, 0.24], [0.02, 0.05, 0.38],
        [-0.5, 0.42, 0.24], [0.52, 0.36, 0.3], [0.55, -0.05, 0.18],
        [-0.62, -0.02, 0.18],
      ];
      for (const [fx, fy, fs] of flakes) {
        const cxp = fx * r;
        const cyp = fy * r;
        const fr = fs * r;
        ctx.lineWidth = Math.max(1.2, fr * 0.14);
        for (let k = 0; k < 6; k++) {
          const a = (k * Math.PI) / 3;
          const ex = cxp + Math.cos(a) * fr;
          const ey = cyp + Math.sin(a) * fr;
          ctx.beginPath();
          ctx.moveTo(cxp, cyp);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          // Branch ticks near the tip.
          const bx = cxp + Math.cos(a) * fr * 0.62;
          const by = cyp + Math.sin(a) * fr * 0.62;
          for (const da of [-0.7, 0.7]) {
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(
              bx + Math.cos(a + da) * fr * 0.34,
              by + Math.sin(a + da) * fr * 0.34
            );
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    } else if (style.pattern === "candy-cane") {
      ctx.save();
      ctx.rotate(0.65);
      ctx.fillStyle = light;
      ctx.globalAlpha = 0.88;
      for (let i = -4; i <= 4; i++) {
        ctx.fillRect(-r * 1.5, i * r * 0.46 - r * 0.11, r * 3, r * 0.22);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }
    // Finger holes.
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    for (const [hx, hy] of [
      [-0.18, -0.3],
      [0.16, -0.34],
      [0.02, 0.02],
    ]) {
      ctx.beginPath();
      ctx.arc(hx * r, hy * r, r * 0.13, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const gloss = ctx.createRadialGradient(
      x - r * 0.35, y - r * 0.4, r * 0.1,
      x, y, r * 1.15
    );
    gloss.addColorStop(0, "rgba(255,255,255,0.5)");
    gloss.addColorStop(0.45, "rgba(255,255,255,0.08)");
    gloss.addColorStop(1, "rgba(0,0,0,0.28)");
    ctx.fillStyle = gloss;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  // Spin meter: arc fills toward max as twirls accumulate (4 = full).
  function drawSpinMeter(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    spin: number
  ) {
    const dir = Math.sign(spin);
    const frac = Math.abs(spin);
    const maxSweep = Math.PI * 1.5; // 270 degrees at max curve
    const start = -Math.PI / 2;
    ctx.save();
    ctx.lineCap = "round";
    // Track.
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x, y, r, start, start + dir * maxSweep, dir < 0);
    ctx.stroke();
    // Fill: gold warming to red as it nears max.
    ctx.strokeStyle = frac >= 0.99 ? "#ef4444" : "#fbbf24";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(x, y, r, start, start + dir * maxSweep * frac, dir < 0);
    ctx.stroke();
    // One tick per twirl.
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 2.5;
    for (let k = 1; k <= MAX_TWIRLS; k++) {
      const a = start + dir * maxSweep * (k / MAX_TWIRLS);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * (r - 6), y + Math.sin(a) * (r - 6));
      ctx.lineTo(x + Math.cos(a) * (r + 6), y + Math.sin(a) * (r + 6));
      ctx.stroke();
    }
    // Arrowhead at the fill tip.
    const end = start + dir * maxSweep * frac;
    const ax = x + Math.cos(end) * r;
    const ay = y + Math.sin(end) * r;
    const tangent = end + dir * (Math.PI / 2);
    ctx.fillStyle = frac >= 0.99 ? "#ef4444" : "#fbbf24";
    ctx.beginPath();
    ctx.moveTo(ax + Math.cos(tangent) * 12, ay + Math.sin(tangent) * 12);
    ctx.lineTo(ax + Math.cos(tangent + 2.5) * 10, ay + Math.sin(tangent + 2.5) * 10);
    ctx.lineTo(ax + Math.cos(tangent - 2.5) * 10, ay + Math.sin(tangent - 2.5) * 10);
    ctx.closePath();
    ctx.fill();
    if (frac >= 0.99) {
      ctx.fillStyle = "#ef4444";
      ctx.font = "900 15px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("MAX CURVE", x, y - r - 16);
    }
    ctx.restore();
  }

  // ---- Screens ----------------------------------------------------------------

  const setupSnow = useMemo(
    () =>
      Array.from({ length: 55 }, (_, i) => ({
        left: `${(i * 37.7) % 100}%`,
        size: 2 + ((i * 13) % 4),
        duration: `${7 + ((i * 29) % 8)}s`,
        delay: `${-((i * 17) % 10)}s`,
        opacity: 0.35 + ((i * 11) % 50) / 100,
      })),
    []
  );

  if (screen === "setup") {
    return (
      <main className="relative min-h-dvh text-white flex flex-col items-center px-5 py-8 overflow-y-auto bg-gradient-to-b from-[#04150d] via-[#07271a] to-[#2b0a0a]">
        {setupSnow.map((f, i) => (
          <span
            key={i}
            className="snowfall-dot"
            style={{
              left: f.left,
              width: f.size,
              height: f.size,
              opacity: f.opacity,
              animationDuration: f.duration,
              animationDelay: f.delay,
            }}
          />
        ))}
        <GarlandLights />
        <h1 className="mt-4 text-4xl font-extrabold tracking-tight text-center">
          <span className="text-red-500">Christmas</span>{" "}
          <span className="text-amber-300">Bowling</span>
        </h1>
        <p className="mt-3 text-emerald-100/85 text-center max-w-sm leading-relaxed">
          Tap the ball to switch between <b>position</b> and <b>angle</b>,
          drag ◀ ▶ to adjust. Twirl your finger to curve it — 4 quick twirls
          is max curve — then swipe up to throw.
        </p>

        <div className="mt-7 flex rounded-full bg-black/45 border border-amber-500/40 p-1">
          {([1, 2] as const).map((n) => (
            <button
              key={n}
              onClick={() => setPlayerCount(n)}
              className={`px-6 py-2.5 rounded-full font-semibold transition-colors ${
                playerCount === n
                  ? "bg-red-700 text-white"
                  : "text-emerald-100/80"
              }`}
            >
              {n} Player{n === 2 ? "s" : ""}
            </button>
          ))}
        </div>

        <div className="mt-7 w-full max-w-md flex flex-col gap-6">
          {([0, 1] as const)
            .filter((p) => p < playerCount)
            .map((p) => (
              <section
                key={p}
                className="rounded-2xl bg-emerald-950/75 border border-amber-500/30 p-4 shadow-[0_0_24px_rgba(0,0,0,0.45)]"
              >
                <div className="flex items-center gap-4">
                  <BallPreview style={balls[p]} size={64} />
                  <h2 className="text-lg font-bold text-amber-100">
                    Player {p + 1}&apos;s ball
                  </h2>
                </div>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  {COLORS.map((c) => (
                    <button
                      key={c.value}
                      aria-label={c.name}
                      onClick={() =>
                        setBalls((prev) => {
                          const next = [...prev] as [BallStyle, BallStyle];
                          next[p] = { ...next[p], color: c.value };
                          return next;
                        })
                      }
                      className={`w-10 h-10 rounded-full border-2 ${
                        balls[p].color === c.value
                          ? "border-amber-300 scale-110"
                          : "border-white/25"
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {PATTERNS.map((pat) => (
                    <button
                      key={pat.value}
                      onClick={() =>
                        setBalls((prev) => {
                          const next = [...prev] as [BallStyle, BallStyle];
                          next[p] = { ...next[p], pattern: pat.value };
                          return next;
                        })
                      }
                      className={`px-3.5 py-1.5 rounded-full text-sm font-medium ${
                        balls[p].pattern === pat.value
                          ? "bg-amber-400 text-emerald-950"
                          : "bg-black/40 text-emerald-100/85"
                      }`}
                    >
                      {pat.name}
                    </button>
                  ))}
                </div>
              </section>
            ))}
        </div>

        <button
          onClick={startGame}
          className="mt-8 px-12 py-4 rounded-full bg-red-700 ring-2 ring-amber-400/70 text-white text-xl font-extrabold active:scale-95 transition-transform shadow-[0_6px_24px_rgba(220,38,38,0.45)]"
        >
          ❄ Start Bowling ❄
        </button>
        <p className="mt-5 text-emerald-100/60 text-sm">Merry Christmas!</p>
      </main>
    );
  }

  const totals = [0, 1].map((p) => {
    const cum = cumulativeScores(ui.rolls[p]);
    for (let i = 9; i >= 0; i--) if (cum[i] !== null) return cum[i] as number;
    return 0;
  });
  const winner =
    playerCount === 2
      ? totals[0] === totals[1]
        ? "It's a tie!"
        : `Player ${totals[0] > totals[1] ? 1 : 2} wins!`
      : `Final score: ${totals[0]}`;

  return (
    <main className="h-dvh bg-[#04150d] text-white flex flex-col overflow-hidden select-none">
      <Scoreboard
        rolls={ui.rolls}
        current={ui.current}
        playerCount={playerCount}
        balls={balls}
      />
      <div ref={wrapRef} className="relative flex-1 min-h-0">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            g.current.touch = null;
            g.current.spinPreview = 0;
          }}
        />
        {ui.message && !ui.over && (
          <div className="absolute inset-x-0 top-[30%] text-center pointer-events-none px-4">
            <span className="text-3xl font-extrabold text-amber-300 drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]">
              {ui.message}
            </span>
          </div>
        )}
        {!ui.message && !ui.over && (
          <div className="absolute inset-x-0 bottom-3 flex justify-center pointer-events-none px-3">
            <span className="rounded-full bg-black/60 backdrop-blur px-4 py-2 text-[13px] text-center text-emerald-50 shadow-lg">
              {playerCount === 2 ? `Player ${ui.current + 1} · ` : ""}
              <b className="text-amber-300">
                {ui.mode === "position" ? "POSITION" : "ANGLE"}
              </b>{" "}
              {ui.mode === "position"
                ? "drag ◀ ▶ to move · tap ball for angle"
                : "drag ◀ ▶ to aim · tap ball for position"}
              {" · twirl + swipe up to throw"}
            </span>
          </div>
        )}
        {ui.over && (
          <div className="absolute inset-0 bg-emerald-950/85 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <GarlandLights />
            <h2 className="text-4xl font-extrabold text-amber-300">{winner}</h2>
            <p className="text-lg text-emerald-50">
              {playerCount === 2
                ? `Player 1: ${totals[0]} · Player 2: ${totals[1]}`
                : "Ten frames done."}
            </p>
            <p className="text-emerald-100/70">❄ Merry Christmas! ❄</p>
            <button
              onClick={startGame}
              className="mt-2 px-10 py-3.5 rounded-full bg-red-700 ring-2 ring-amber-400/70 text-white text-lg font-extrabold active:scale-95 transition-transform"
            >
              Play Again
            </button>
            <button
              onClick={() => setScreen("setup")}
              className="px-8 py-2.5 rounded-full bg-emerald-900 text-emerald-50 font-semibold active:scale-95 transition-transform"
            >
              Change Setup
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

function GarlandLights() {
  const bulbs = Array.from({ length: 18 }, (_, i) => i);
  return (
    <div className="relative w-full max-w-md h-8 pointer-events-none" aria-hidden>
      <svg className="absolute inset-0 w-full h-full" viewBox="0 0 360 32" preserveAspectRatio="none">
        <path
          d="M0 2 Q 60 30 120 6 Q 180 32 240 6 Q 300 30 360 2"
          fill="none"
          stroke="#166534"
          strokeWidth="3"
        />
      </svg>
      {bulbs.map((i) => {
        const u = i / (bulbs.length - 1);
        const sag = Math.sin(u * Math.PI * 3) * 9 + 9;
        const color = LIGHT_COLORS[i % LIGHT_COLORS.length];
        return (
          <span
            key={i}
            className="absolute w-2.5 h-2.5 rounded-full"
            style={{
              left: `${u * 100}%`,
              top: sag,
              backgroundColor: color,
              boxShadow: `0 0 10px 3px ${color}`,
              transform: "translateX(-50%)",
            }}
          />
        );
      })}
    </div>
  );
}

function BallPreview({ style, size }: { style: BallStyle; size: number }) {
  const light = style.color === "#e5e7eb" ? "#14532d" : "#ffffff";
  const id = `${style.color}-${style.pattern}`.replace(/[^a-z0-9]/gi, "");
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <defs>
        <clipPath id={`clip-${id}`}>
          <circle cx="50" cy="50" r="48" />
        </clipPath>
        <radialGradient id={`gloss-${id}`} cx="35%" cy="30%" r="80%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.55)" />
          <stop offset="45%" stopColor="rgba(255,255,255,0.08)" />
          <stop offset="100%" stopColor="rgba(0,0,0,0.3)" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#clip-${id})`}>
        <rect width="100" height="100" fill={style.color} />
        {style.pattern === "swirl" && (
          <g fill="none" stroke={light} strokeWidth="13" opacity="0.55">
            <path d="M50 50 m-16 0 a16 16 0 1 1 16 16" />
            <path d="M50 50 m-32 0 a32 32 0 1 0 32 -32" />
          </g>
        )}
        {style.pattern === "stripes" && (
          <g fill={light} opacity="0.6">
            {[18, 39, 60, 81].map((y) => (
              <rect key={y} x="0" y={y} width="100" height="9" />
            ))}
          </g>
        )}
        {style.pattern === "speckle" && (
          <g fill={light} opacity="0.75">
            {[
              [28, 30], [55, 22], [74, 38], [38, 52], [64, 62], [26, 70],
              [48, 80], [78, 74], [70, 52], [44, 36],
            ].map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={3.5 + (i % 3)} />
            ))}
          </g>
        )}
        {style.pattern === "two-tone" && (
          <rect x="50" width="50" height="100" fill={light} opacity="0.85" />
        )}
        {style.pattern === "snowflake" && (
          <g fill={light} opacity="0.95" fontSize="30" textAnchor="middle">
            <text x="32" y="40">❄</text>
            <text x="68" y="34">❄</text>
            <text x="50" y="72">❄</text>
            <text x="24" y="78" fontSize="20">❄</text>
            <text x="78" y="76" fontSize="20">❄</text>
          </g>
        )}
        {style.pattern === "candy-cane" && (
          <g fill={light} opacity="0.88" transform="rotate(35 50 50)">
            {[-30, -8, 14, 36, 58, 80, 102].map((y) => (
              <rect key={y} x="-40" y={y} width="180" height="11" />
            ))}
          </g>
        )}
        <g fill="rgba(0,0,0,0.75)">
          <circle cx="41" cy="35" r="6" />
          <circle cx="58" cy="33" r="6" />
          <circle cx="51" cy="51" r="6" />
        </g>
        <rect width="100" height="100" fill={`url(#gloss-${id})`} />
      </g>
    </svg>
  );
}

function Scoreboard({
  rolls,
  current,
  playerCount,
  balls,
}: {
  rolls: number[][];
  current: number;
  playerCount: 1 | 2;
  balls: [BallStyle, BallStyle];
}) {
  return (
    <div className="bg-[#052e1b] border-b-2 border-amber-600/60 px-2 py-2">
      {[0, 1]
        .filter((p) => p < playerCount)
        .map((p) => {
          const cum = cumulativeScores(rolls[p]);
          const activeFrame = framesCompleted(rolls[p]);
          return (
            <div
              key={p}
              className={`flex items-stretch gap-1.5 ${p > 0 ? "mt-1.5" : ""} ${
                current === p ? "" : "opacity-60"
              }`}
            >
              <div className="flex flex-col items-center justify-center w-9 shrink-0">
                <span
                  className="w-4 h-4 rounded-full border border-amber-200/60"
                  style={{ backgroundColor: balls[p].color }}
                />
                <span className="text-[10px] font-bold mt-0.5 text-amber-100">
                  P{p + 1}
                </span>
              </div>
              <div className="flex flex-1 gap-[3px]">
                {Array.from({ length: 10 }, (_, f) => {
                  const marks = frameMarks(rolls[p], f);
                  const isActive = current === p && activeFrame === f;
                  return (
                    <div
                      key={f}
                      className={`flex-1 rounded-md border px-[2px] py-[3px] text-center ${
                        f === 9 ? "flex-[1.45]" : ""
                      } ${
                        isActive
                          ? "border-red-500 bg-red-950/70"
                          : "border-emerald-800 bg-white/5"
                      }`}
                    >
                      <div className="flex justify-center gap-[2px] text-[10px] leading-3 font-semibold text-emerald-100/85 min-h-3">
                        {marks.map((m, i) => (
                          <span key={i} className="w-3">
                            {m || " "}
                          </span>
                        ))}
                      </div>
                      <div className="text-[13px] leading-4 font-extrabold min-h-4 text-amber-100">
                        {cum[f] ?? ""}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
    </div>
  );
}
