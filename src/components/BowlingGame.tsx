"use client";

import { useEffect, useRef, useState } from "react";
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
type Pattern = "solid" | "swirl" | "stripes" | "speckle" | "two-tone";

const COLORS: { name: string; value: string }[] = [
  { name: "Crimson", value: "#c1121f" },
  { name: "Royal", value: "#1d4ed8" },
  { name: "Purple", value: "#7c3aed" },
  { name: "Teal", value: "#0d9488" },
  { name: "Green", value: "#16a34a" },
  { name: "Orange", value: "#ea580c" },
  { name: "Pink", value: "#ec4899" },
  { name: "Gold", value: "#d97706" },
  { name: "Black", value: "#1f2937" },
  { name: "White", value: "#e5e7eb" },
];
const PATTERNS: { name: string; value: Pattern }[] = [
  { name: "Solid", value: "solid" },
  { name: "Swirl", value: "swirl" },
  { name: "Stripes", value: "stripes" },
  { name: "Speckle", value: "speckle" },
  { name: "Two-Tone", value: "two-tone" },
];

// ---- Lane geometry (feet) ------------------------------------------------

const LANE_HALF = 1.73; // lane is 41.5" wide
const HEAD_PIN_Y = 60;
const BALL_R = 0.354;
const PIN_R = 0.2;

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
  fallAngle: number; // direction it topples, radians (screen-ish)
  fallAmount: number; // 0 upright -> 1 fully down
  spinRate: number;
}

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number; // + curves right, - curves left
  gutter: boolean;
  rot: number;
}

type Phase = "aim" | "rolling" | "message" | "over";

interface UiState {
  rolls: number[][];
  current: number;
  message: string | null;
  over: boolean;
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

export default function BowlingGame() {
  const [screen, setScreen] = useState<"setup" | "game">("setup");
  const [playerCount, setPlayerCount] = useState<1 | 2>(1);
  const [balls, setBalls] = useState<[BallStyle, BallStyle]>([
    { color: "#c1121f", pattern: "swirl" },
    { color: "#1d4ed8", pattern: "stripes" },
  ]);
  const [ui, setUi] = useState<UiState>({
    rolls: [[], []],
    current: 0,
    message: null,
    over: false,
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
    pins: freshPins(),
    ball: null as Ball | null,
    aimX: 0,
    standingBefore: 10,
    rollTime: 0,
    settleTime: 0,
    pendingFreshRack: true,
    touch: null as { points: { x: number; y: number; t: number }[] } | null,
    spinPreview: 0,
  });

  function syncUi(message: string | null) {
    setUi({
      rolls: g.current.rolls.map((r) => [...r]),
      current: g.current.current,
      message,
      over: g.current.phase === "over",
    });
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
    s.aimX = 0;
    s.touch = null;
    s.spinPreview = 0;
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
    const ballNum = nt ? nt.ball - 1 : 0; // ball just thrown within frame
    let msg: string;
    if (knocked === 10 && s.standingBefore === 10) msg = "STRIKE!";
    else if (knocked === s.standingBefore && s.standingBefore < 10)
      msg = "SPARE!";
    else if (knocked === 0) msg = s.ball?.gutter ? "Gutter ball" : "Miss";
    else msg = `${knocked} pin${knocked === 1 ? "" : "s"}`;
    void ballNum;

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
      s.aimX = 0;
      s.spinPreview = 0;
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
      // Spin hooks the ball, more as it gets down the lane and slows.
      const hook = smoothstep(18, 48, ball.y);
      ball.vx += ball.spin * 8.5 * hook * dt;
      ball.spin *= Math.exp(-0.22 * dt);
      ball.vx *= Math.exp(-0.12 * dt);
    }
    ball.vy = Math.max(0, ball.vy - 0.55 * dt);
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    ball.rot += (ball.vy * dt) / BALL_R;

    if (!ball.gutter && Math.abs(ball.x) > LANE_HALF + 0.04 && ball.y < 62) {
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

  // ---- Input: swipe to throw, twirl to spin --------------------------------

  function turningOf(points: { x: number; y: number; t: number }[]) {
    // Total signed turning angle of the finger path. Clockwise on screen
    // (y down) accumulates positive, and curves the ball right.
    const pts: { x: number; y: number }[] = [];
    for (const p of points) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 6) pts.push(p);
    }
    let total = 0;
    for (let i = 2; i < pts.length; i++) {
      const a1 = Math.atan2(pts[i - 1].y - pts[i - 2].y, pts[i - 1].x - pts[i - 2].x);
      const a2 = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
      let d = a2 - a1;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      total += d;
    }
    return total;
  }

  function spinFromTurning(turning: number) {
    const turns = turning / (Math.PI * 2);
    return clamp(Math.sign(turns) * Math.sqrt(Math.abs(turns)) * 1.15, -1.6, 1.6);
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    if (s.phase !== "aim") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    // Touch position sets where the ball starts on the lane.
    const laneHalfPx = Math.min(rect.width * 0.44, rect.height * 0.3);
    s.aimX = clamp(((x - rect.width / 2) / laneHalfPx) * LANE_HALF, -1.35, 1.35);
    s.touch = { points: [{ x, y, t: performance.now() }] };
    s.spinPreview = 0;
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    if (!s.touch || s.phase !== "aim") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const now = performance.now();
    s.touch.points.push({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      t: now,
    });
    const beforeFlick = s.touch.points.filter((p) => p.t < now - 90);
    s.spinPreview = spinFromTurning(turningOf(beforeFlick));
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = g.current;
    if (!s.touch || s.phase !== "aim") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const now = performance.now();
    const points = s.touch.points;
    points.push({ x: e.clientX - rect.left, y: e.clientY - rect.top, t: now });
    s.touch = null;

    // Flick velocity from the last ~110ms of movement.
    const recent = points.filter((p) => p.t >= now - 110);
    const first = recent[0] ?? points[0];
    const last = points[points.length - 1];
    const dt = Math.max(16, last.t - first.t) / 1000;
    const vxPx = (last.x - first.x) / dt;
    const vyPx = (last.y - first.y) / dt;

    // Needs a real upward flick; anything else cancels the throw.
    if (vyPx > -rect.height * 0.55) {
      s.spinPreview = 0;
      return;
    }

    const turning = turningOf(points.filter((p) => p.t < now - 110));
    const spin = spinFromTurning(turning);
    const speedNorm = Math.hypot(vxPx, vyPx) / rect.height; // heights/sec
    const vy = clamp(11 + speedNorm * 9.5, 12, 30);
    const angle = clamp(vxPx / Math.abs(vyPx), -0.5, 0.5);
    const vx = angle * vy * 0.5;

    s.standingBefore = s.pins.filter((p) => p.standing).length;
    s.ball = {
      x: s.aimX,
      y: 0,
      vx,
      vy,
      spin,
      gutter: false,
      rot: 0,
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
      draw(ctx, canvas);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  function draw(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) {
    const s = g.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = w / 2;
    const foulY = h * 0.93;
    const headY = h * 0.13;
    const laneHalfPx = Math.min(w * 0.44, h * 0.3);
    const pxPerFt = laneHalfPx / LANE_HALF;
    const C = 26;
    const scale = (yFt: number) => C / (yFt + C);
    const projY = (yFt: number) => {
      const t = yFt / (yFt + C) / (HEAD_PIN_Y / (HEAD_PIN_Y + C));
      return foulY - t * (foulY - headY);
    };
    const projX = (xFt: number, yFt: number) =>
      cx + xFt * pxPerFt * scale(yFt);

    // Background / masking unit.
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#030712";
    ctx.fillRect(0, 0, w, headY - 26);

    // Lane surface (approach through pin deck).
    const lanePoly = (halfFt: number, y0: number, y1: number) => {
      ctx.beginPath();
      ctx.moveTo(projX(-halfFt, y0), projY(y0));
      ctx.lineTo(projX(halfFt, y0), projY(y0));
      ctx.lineTo(projX(halfFt, y1), projY(y1));
      ctx.lineTo(projX(-halfFt, y1), projY(y1));
      ctx.closePath();
    };
    // Gutters.
    ctx.fillStyle = "#1f2937";
    lanePoly(LANE_HALF + 0.72, -4, 64);
    ctx.fill();
    // Wood.
    const wood = ctx.createLinearGradient(0, headY, 0, foulY);
    wood.addColorStop(0, "#b07a3f");
    wood.addColorStop(0.5, "#d29a55");
    wood.addColorStop(1, "#e3b06a");
    ctx.fillStyle = wood;
    lanePoly(LANE_HALF, -4, 64);
    ctx.fill();
    // Boards.
    ctx.strokeStyle = "rgba(120,72,20,0.35)";
    ctx.lineWidth = 1;
    for (let i = -5; i <= 5; i++) {
      const x = (i / 5) * LANE_HALF;
      ctx.beginPath();
      ctx.moveTo(projX(x, -4), projY(-4));
      ctx.lineTo(projX(x, 64), projY(64));
      ctx.stroke();
    }
    // Foul line.
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(projX(-LANE_HALF, 0), projY(0));
    ctx.lineTo(projX(LANE_HALF, 0), projY(0));
    ctx.stroke();
    // Arrows.
    ctx.fillStyle = "rgba(90,50,10,0.7)";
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

    // Pins, far to near.
    const pinsSorted = [...s.pins].sort((a, b) => b.y - a.y);
    for (const pin of pinsSorted) {
      if (!pin.standing && pin.fallAmount >= 1 && s.phase === "aim") continue;
      drawPin(ctx, projX(pin.x, pin.y), projY(pin.y), pxPerFt * scale(pin.y), pin);
    }

    // Ball.
    const style = s.balls[s.current];
    if (s.phase === "aim") {
      const bx = projX(s.aimX, 0);
      const by = projY(0);
      drawBall(ctx, bx, by, BALL_R * pxPerFt, style, 0);
      if (Math.abs(s.spinPreview) > 0.08) {
        drawSpinArrow(ctx, bx, by, BALL_R * pxPerFt + 16, s.spinPreview);
      }
    } else if (s.ball) {
      const b = s.ball;
      const r = BALL_R * pxPerFt * scale(b.y);
      drawBall(ctx, projX(b.x, b.y), projY(b.y), r, style, b.rot);
    }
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
      // Topple toward fall direction, squashing as it goes down.
      ctx.rotate(Math.sin(pin.fallAngle) * pin.fallAmount * 1.25);
      ctx.scale(1, 1 - pin.fallAmount * 0.45);
      ctx.globalAlpha = 1 - pin.fallAmount * 0.25;
    }
    // Shadow.
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(0, 1, pw * 0.55, pw * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
    // Body silhouette.
    ctx.beginPath();
    ctx.moveTo(-pw * 0.5, 0);
    ctx.bezierCurveTo(-pw * 0.52, -ph * 0.35, -pw * 0.2, -ph * 0.52, -pw * 0.17, -ph * 0.68);
    ctx.bezierCurveTo(-pw * 0.3, -ph * 0.82, -pw * 0.26, -ph, 0, -ph);
    ctx.bezierCurveTo(pw * 0.26, -ph, pw * 0.3, -ph * 0.82, pw * 0.17, -ph * 0.68);
    ctx.bezierCurveTo(pw * 0.2, -ph * 0.52, pw * 0.52, -ph * 0.35, pw * 0.5, 0);
    ctx.closePath();
    const grad = ctx.createLinearGradient(-pw / 2, 0, pw / 2, 0);
    grad.addColorStop(0, "#d1d5db");
    grad.addColorStop(0.45, "#ffffff");
    grad.addColorStop(1, "#c7ccd4");
    ctx.fillStyle = grad;
    ctx.fill();
    // Red neck stripes.
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(-pw / 2, -ph * 0.78, pw, ph * 0.055);
    ctx.fillRect(-pw / 2, -ph * 0.7, pw, ph * 0.055);
    ctx.restore();
    ctx.restore();
  }

  function drawBall(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    style: BallStyle,
    rot: number
  ) {
    // Shadow.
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
    ctx.rotate(rot * 0.6);
    const light = style.color === "#e5e7eb" ? "#1f2937" : "#ffffff";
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
      // Deterministic speckle so it doesn't shimmer between frames.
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

    // Gloss.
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

  function drawSpinArrow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    spin: number
  ) {
    const dir = Math.sign(spin);
    const sweep = clamp(Math.abs(spin), 0, 1.6) * 1.9;
    ctx.save();
    ctx.strokeStyle = "#00EAD6";
    ctx.fillStyle = "#00EAD6";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    const start = -Math.PI / 2;
    const end = start + dir * sweep;
    ctx.beginPath();
    ctx.arc(x, y, r, start, end, dir < 0);
    ctx.stroke();
    // Arrowhead.
    const ax = x + Math.cos(end) * r;
    const ay = y + Math.sin(end) * r;
    const tangent = end + dir * (Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(ax + Math.cos(tangent) * 11, ay + Math.sin(tangent) * 11);
    ctx.lineTo(ax + Math.cos(tangent + 2.5) * 9, ay + Math.sin(tangent + 2.5) * 9);
    ctx.lineTo(ax + Math.cos(tangent - 2.5) * 9, ay + Math.sin(tangent - 2.5) * 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---- Screens ----------------------------------------------------------------

  if (screen === "setup") {
    return (
      <main className="min-h-dvh bg-neutral-950 text-white flex flex-col items-center px-5 py-8 overflow-y-auto">
        <h1 className="text-4xl font-extrabold tracking-tight">Bowling</h1>
        <p className="mt-2 text-neutral-400 text-center max-w-sm">
          Swipe up to throw. Twirl your finger first, Pokémon Go style, and
          the ball curves with the spin.
        </p>

        <div className="mt-7 flex rounded-full bg-neutral-800 p-1">
          {([1, 2] as const).map((n) => (
            <button
              key={n}
              onClick={() => setPlayerCount(n)}
              className={`px-6 py-2.5 rounded-full font-semibold transition-colors ${
                playerCount === n
                  ? "bg-accent text-neutral-950"
                  : "text-neutral-300"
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
                className="rounded-2xl bg-neutral-900 border border-neutral-800 p-4"
              >
                <div className="flex items-center gap-4">
                  <BallPreview style={balls[p]} size={64} />
                  <h2 className="text-lg font-bold">Player {p + 1}&apos;s ball</h2>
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
                          ? "border-accent scale-110"
                          : "border-neutral-700"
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
                          ? "bg-accent text-neutral-950"
                          : "bg-neutral-800 text-neutral-300"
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
          className="mt-8 px-12 py-4 rounded-full bg-active text-white text-xl font-extrabold active:scale-95 transition-transform"
        >
          Start Bowling
        </button>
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
    <main className="h-dvh bg-neutral-950 text-white flex flex-col overflow-hidden select-none">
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
          <div className="absolute inset-x-0 top-[30%] text-center pointer-events-none">
            <span className="text-3xl font-extrabold drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
              {ui.message}
            </span>
          </div>
        )}
        {!ui.message && !ui.over && (
          <div className="absolute inset-x-0 bottom-3 text-center pointer-events-none">
            <span className="text-sm text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
              {playerCount === 2 ? `Player ${ui.current + 1} — ` : ""}
              swipe up to throw, twirl first to curve it
            </span>
          </div>
        )}
        {ui.over && (
          <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <h2 className="text-4xl font-extrabold">{winner}</h2>
            <p className="text-lg text-neutral-200">
              {playerCount === 2
                ? `Player 1: ${totals[0]} · Player 2: ${totals[1]}`
                : "Ten frames done."}
            </p>
            <button
              onClick={startGame}
              className="mt-2 px-10 py-3.5 rounded-full bg-active text-white text-lg font-extrabold active:scale-95 transition-transform"
            >
              Play Again
            </button>
            <button
              onClick={() => setScreen("setup")}
              className="px-8 py-2.5 rounded-full bg-neutral-800 text-neutral-200 font-semibold active:scale-95 transition-transform"
            >
              Change Setup
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

function BallPreview({ style, size }: { style: BallStyle; size: number }) {
  const light = style.color === "#e5e7eb" ? "#1f2937" : "#ffffff";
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
    <div className="bg-neutral-900 border-b border-neutral-800 px-2 py-2">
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
                  className="w-4 h-4 rounded-full border border-white/40"
                  style={{ backgroundColor: balls[p].color }}
                />
                <span className="text-[10px] font-bold mt-0.5">P{p + 1}</span>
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
                          ? "border-accent bg-neutral-800"
                          : "border-neutral-700/70 bg-neutral-800/50"
                      }`}
                    >
                      <div className="flex justify-center gap-[2px] text-[10px] leading-3 font-semibold text-neutral-300 min-h-3">
                        {marks.map((m, i) => (
                          <span key={i} className="w-3">
                            {m || " "}
                          </span>
                        ))}
                      </div>
                      <div className="text-[13px] leading-4 font-extrabold min-h-4">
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
