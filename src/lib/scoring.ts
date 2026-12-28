// Standard tenpin scoring. A player's game is just their list of rolls
// (pins knocked down per ball); everything else derives from that.

/** Split rolls into 10 frames. Frames 1-9 hold 1-2 rolls, frame 10 up to 3. */
export function frameRolls(rolls: number[]): number[][] {
  const frames: number[][] = [];
  let i = 0;
  for (let f = 0; f < 9; f++) {
    if (i >= rolls.length) {
      frames.push([]);
      continue;
    }
    if (rolls[i] === 10) {
      frames.push([10]);
      i += 1;
    } else {
      frames.push(rolls.slice(i, i + 2));
      i += 2;
    }
  }
  frames.push(rolls.slice(i, i + 3));
  return frames;
}

/** Cumulative score after each frame, or null where not yet determined. */
export function cumulativeScores(rolls: number[]): (number | null)[] {
  const out: (number | null)[] = [];
  let total = 0;
  let i = 0;
  for (let f = 0; f < 10; f++) {
    if (i >= rolls.length) {
      out.push(null);
      continue;
    }
    if (f < 9 && rolls[i] === 10) {
      // Strike: needs the next two balls.
      if (i + 2 >= rolls.length) {
        out.push(null);
        i += 1;
        continue;
      }
      total += 10 + rolls[i + 1] + rolls[i + 2];
      i += 1;
    } else if (f < 9 && rolls[i] + (rolls[i + 1] ?? -1) === 10) {
      // Spare: needs the next ball.
      if (i + 2 >= rolls.length) {
        out.push(null);
        i += 2;
        continue;
      }
      total += 10 + rolls[i + 2];
      i += 2;
    } else if (f < 9) {
      if (i + 1 >= rolls.length) {
        out.push(null);
        i += 1;
        continue;
      }
      total += rolls[i] + rolls[i + 1];
      i += 2;
    } else {
      // Tenth frame: sum of its balls once the frame is complete.
      const tenth = rolls.slice(i);
      if (!isTenthComplete(tenth)) {
        out.push(null);
        continue;
      }
      total += tenth.reduce((a, b) => a + b, 0);
    }
    out.push(total);
  }
  return out;
}

function isTenthComplete(tenth: number[]): boolean {
  if (tenth.length < 2) return false;
  if (tenth[0] === 10 || tenth[0] + tenth[1] === 10) return tenth.length >= 3;
  return tenth.length >= 2;
}

export function isGameComplete(rolls: number[]): boolean {
  const frames = frameRolls(rolls);
  for (let f = 0; f < 9; f++) {
    const fr = frames[f];
    if (fr.length === 0) return false;
    if (fr[0] !== 10 && fr.length < 2) return false;
  }
  return isTenthComplete(frames[9]);
}

/** How many frames the player has fully finished (0-10). */
export function framesCompleted(rolls: number[]): number {
  const frames = frameRolls(rolls);
  let done = 0;
  for (let f = 0; f < 9; f++) {
    const fr = frames[f];
    if (fr.length === 1 && fr[0] === 10) done++;
    else if (fr.length === 2) done++;
    else break;
  }
  if (done === 9 && isTenthComplete(frames[9])) done = 10;
  return done;
}

export interface NextThrow {
  frame: number; // 1-10
  ball: number; // 1-3 within the frame
  /** True when a fresh rack of 10 pins should be set for this throw. */
  freshRack: boolean;
}

/**
 * What the next throw for this player looks like, or null if their game
 * is complete. When freshRack is false the pins left standing from the
 * previous ball stay where they are.
 */
export function nextThrow(rolls: number[]): NextThrow | null {
  const frames = frameRolls(rolls);
  for (let f = 0; f < 9; f++) {
    const fr = frames[f];
    if (fr.length === 0) return { frame: f + 1, ball: 1, freshRack: true };
    if (fr[0] !== 10 && fr.length === 1)
      return { frame: f + 1, ball: 2, freshRack: false };
  }
  const t = frames[9];
  if (t.length === 0) return { frame: 10, ball: 1, freshRack: true };
  if (t.length === 1) {
    // After a strike the rack resets; otherwise shoot at what's left.
    return { frame: 10, ball: 2, freshRack: t[0] === 10 };
  }
  if (t.length === 2) {
    if (t[0] === 10) {
      // Strike, then ball 2: ball 3 gets a fresh rack only if ball 2
      // was also a strike; otherwise it shoots at ball 2's leftovers.
      return { frame: 10, ball: 3, freshRack: t[1] === 10 };
    }
    if (t[0] + t[1] === 10) return { frame: 10, ball: 3, freshRack: true };
    return null; // open tenth frame, game over
  }
  return null;
}

/** Scoreboard marks for one frame, e.g. ["", "X"], ["7", "/"], ["X","X","9"]. */
export function frameMarks(rolls: number[], frameIndex: number): string[] {
  const frames = frameRolls(rolls);
  const fr = frames[frameIndex];
  const mark = (n: number) => (n === 0 ? "–" : String(n));
  if (frameIndex < 9) {
    if (fr.length === 0) return ["", ""];
    if (fr[0] === 10) return ["", "X"];
    if (fr.length === 1) return [mark(fr[0]), ""];
    return [mark(fr[0]), fr[0] + fr[1] === 10 ? "/" : mark(fr[1])];
  }
  // Tenth frame marks.
  const out: string[] = ["", "", ""];
  if (fr.length >= 1) out[0] = fr[0] === 10 ? "X" : mark(fr[0]);
  if (fr.length >= 2) {
    if (fr[1] === 10) out[1] = "X";
    else if (fr[0] !== 10 && fr[0] + fr[1] === 10) out[1] = "/";
    else out[1] = mark(fr[1]);
  }
  if (fr.length >= 3) {
    if (fr[2] === 10) out[2] = "X";
    else if (fr[0] === 10 && fr[1] !== 10 && fr[1] + fr[2] === 10) out[2] = "/";
    else out[2] = mark(fr[2]);
  }
  return out;
}
