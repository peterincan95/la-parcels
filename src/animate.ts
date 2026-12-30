/** The longest step a single frame can take, so a stalled frame doesn't skip the animation. */
const MAX_STEP_MS = 50;

export interface Animation {
  /** Settles when it finishes, and also when it's stopped. */
  done: Promise<void>;
  stop: () => void;
}

/** Calls `onStep` once a frame with a share that goes evenly from 0 to 1 over `duration` ms. */
export function animate(duration: number, onStep: (share: number) => void): Animation {
  let frame = 0;
  let finish = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  if (duration <= 0) {
    onStep(1);
    finish();
  } else {
    let share = 0;
    let last: number | null = null;
    const step = (now: number) => {
      if (last !== null) share = Math.min(1, share + Math.min(now - last, MAX_STEP_MS) / duration);
      last = now;
      if (share < 1) frame = requestAnimationFrame(step);
      onStep(share);
      if (share === 1) finish();
    };
    frame = requestAnimationFrame(step);
  }
  return {
    done,
    stop: () => {
      cancelAnimationFrame(frame);
      finish();
    },
  };
}
