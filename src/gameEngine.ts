/**
 * Live game state. Horizontal position is a pure function of the audio clock;
 * only vertical motion is simulated, in fixed steps that catch up to that clock.
 *
 * In practice mode an attempt can begin at a checkpoint: a copy of the whole
 * player state at the end of one physics step, and that step's song time. The
 * music is started from that same time, so the two are in step from the start.
 */

import { followCamera } from './camera.ts';
import type { Camera } from './camera.ts';
import type { Level } from './levelGenerator.ts';
import { PHYSICS_DT, createPlayer, stepPlayer } from './physics.ts';
import type { Gravity, Mode, PlayerState } from './physics.ts';
import { positionAt } from './timeline.ts';

/** From the moment of death to the first sample of the next attempt. */
export const RESTART_DELAY = 0.4;
/** The first part of RESTART_DELAY, in which the crash holds perfectly still. */
export const HIT_STOP = 0.04;
/** Run-up before the very first note, so the level doesn't open mid-stride. */
const LEAD_IN = 0.6;
/** Song time between automatic checkpoints. */
export const AUTO_CHECKPOINT_SECONDS = 4;
/** An automatic checkpoint must leave this long before the player has to do anything. */
const SAFE_SECONDS = 0.5;
/** Corners of the wave's zigzag that are remembered; the oldest go first. */
const MAX_CORNERS = 32;

/** The music and the clock it plays on. `currentTime` is in seconds. */
export interface MusicPlayer {
  readonly currentTime: number;
  /** Starts the track at `when` on the same clock, from `from` seconds into it. */
  play(when: number, from: number): void;
  stop(): void;
}

export type GameStatus = 'running' | 'dead' | 'complete';

/** Something that happened to the player, and where the player was. */
export interface Moment {
  /** Song time. */
  time: number;
  x: number;
  y: number;
}

/** A touchdown; `y` is the height of the surface, which is overhead when gravity pulls up. */
export interface Landing extends Moment {
  gravity: Gravity;
}

/** The latest pad or orb the player used; `index` is its place in the level's list. */
export interface Launch extends Moment {
  kind: 'pad' | 'orb';
  index: number;
}

/** A place to restart from in practice mode. */
export interface Checkpoint extends Moment {
  /** Physics step that ends at `time`. */
  step: number;
  player: Readonly<PlayerState>;
  launch: Launch | null;
  corners: readonly Moment[];
  camera: Readonly<Camera>;
}

export interface GameView {
  status: GameStatus;
  practice: boolean;
  /** Oldest first; the last one is where the next attempt starts. Empty outside practice mode. */
  checkpoints: readonly Checkpoint[];
  level: Level;
  /** Seconds into the song; negative during the lead-in. */
  songTime: number;
  mode: Mode;
  x: number;
  y: number;
  /** How far the view has moved up, in blocks. */
  cameraY: number;
  /** Blocks per second. */
  vy: number;
  gravity: Gravity;
  /** When gravity last turned over, or null if it hasn't. */
  flippedAt: number | null;
  rotation: number;
  grounded: boolean;
  /** Whether jump is held, which is what fires the ship's engine. */
  held: boolean;
  /** The latest landing; null before the first one. */
  landing: Landing | null;
  /** Null before the first pad or orb. */
  launch: Launch | null;
  /** Orbs with an index below this are spent. */
  orbsUsed: number;
  /** Where the wave has turned, oldest first, from one portal to the next. */
  corners: readonly Moment[];
  /** 0..1 */
  progress: number;
  attempt: number;
  /** Seconds since the player died, or 0. */
  sinceDeath: number;
}

export class GameEngine {
  private readonly level: Level;
  private readonly music: MusicPlayer;

  private status: GameStatus = 'running';
  /** Clock time at which the song's own time is 0, even if it is played from later on. */
  private startTime = 0;
  /** While dead: clock time of the death, and of the next attempt's first sample. */
  private diedAt = 0;
  private resumeAt = 0;
  private attempt = 1;

  private practice = false;
  private autoCheckpoints = false;
  private checkpoints: Checkpoint[] = [];
  /** Song time from which an automatic checkpoint is wanted. */
  private autoDueAt = AUTO_CHECKPOINT_SECONDS;

  private player: PlayerState = createPlayer();
  private camera: Camera = { y: 0, vy: 0 };
  /** y, rotation and camera one step earlier, for drawing between steps. */
  private previousY = 0;
  private previousRotation = 0;
  private previousCameraY = 0;
  private flippedAt: number | null = null;
  private landing: Landing | null = null;
  private launch: Launch | null = null;
  private corners: Moment[] = [];
  /** Steps simulated so far; step n ends at song time n * PHYSICS_DT. */
  private step = 0;
  /** Song time frozen at death or completion. */
  private endedAt = 0;

  private held = false;
  /** Set by a press, so a tap shorter than one frame still counts. */
  private tapped = false;

  constructor(level: Level, music: MusicPlayer) {
    this.level = level;
    this.music = music;
  }

  start(): void {
    this.attempt = 1;
    this.held = false;
    this.beginFromTop();
  }

  stop(): void {
    this.music.stop();
  }

  setJumpHeld(held: boolean): void {
    if (held && !this.held) {
      this.tapped = true;
      // A release and press between two frames is still a new press.
      this.player.held = false;
    }
    this.held = held;
  }

  /**
   * Can be switched on at any point of a run. Switching it off starts a new attempt
   * from the top, since what follows a checkpoint doesn't count as a real run.
   */
  setPractice(on: boolean): void {
    if (on === this.practice) return;
    this.practice = on;
    if (on || this.status === 'complete') return;
    this.attempt++;
    this.beginFromTop();
  }

  setAutoCheckpoints(on: boolean): void {
    this.autoCheckpoints = on;
  }

  /** Saves the current moment, in mid-air too. Returns whether it could. */
  placeCheckpoint(): boolean {
    if (!this.practice || this.status !== 'running' || this.step <= 0) return false;
    const { player, step } = this;
    const time = step * PHYSICS_DT;
    this.checkpoints.push({
      time, step, x: player.x, y: player.y,
      player: { ...player }, launch: this.launch, corners: [...this.corners], camera: { ...this.camera },
    });
    this.autoDueAt = time + AUTO_CHECKPOINT_SECONDS;
    return true;
  }

  /** Forgets the newest checkpoint. Returns whether there was one. */
  removeCheckpoint(): boolean {
    if (!this.checkpoints.pop()) return false;
    // Wait a while, or an automatic one would take its place at once.
    this.autoDueAt = this.step * PHYSICS_DT + AUTO_CHECKPOINT_SECONDS;
    // The next attempt was already queued from the one that is gone.
    if (this.status === 'dead') this.queueAttempt();
    return true;
  }

  /** Call once per rendered frame. */
  update(): void {
    if (this.status === 'dead' && this.music.currentTime >= this.resumeAt) {
      this.attempt++;
      const checkpoint = this.checkpoints.at(-1);
      if (checkpoint) this.restore(checkpoint);
      else this.resetPlayer(0);
    }
    if (this.status !== 'running') return;

    const songTime = this.music.currentTime - this.startTime;
    const jump = this.held || this.tapped;
    this.tapped = false;

    // Simulate to the first step at or past the clock; view() interpolates back.
    while (this.step * PHYSICS_DT < songTime) {
      this.step++;
      const stepTime = this.step * PHYSICS_DT;
      this.advance(stepTime, jump);

      if (this.player.dead) {
        this.die(stepTime);
        return;
      }
      if (stepTime >= this.level.duration) {
        this.status = 'complete';
        this.endedAt = this.level.duration;
        return;
      }
    }

    if (this.practice && this.autoCheckpoints && this.step * PHYSICS_DT >= this.autoDueAt) {
      if (isSafeSpot(this.player, this.step, this.level)) this.placeCheckpoint();
    }
  }

  /** Simulates one step and notes what happened in it. */
  private advance(time: number, held: boolean): void {
    const { player, level } = this;
    const { mode, vy, gravity, padsUsed, orbsUsed } = player;
    this.previousY = player.y;
    this.previousRotation = player.rotation;
    this.previousCameraY = this.camera.y;
    const from = { time: time - PHYSICS_DT, x: player.x, y: player.y };
    stepPlayer(player, positionAt(level.timeline, time), held, level);

    followCamera(this.camera, player, PHYSICS_DT);

    if (player.gravity !== gravity) this.flippedAt = time;
    if (player.landed) {
      const surface = player.gravity > 0 ? player.y : player.y + 1;
      this.landing = { time, x: player.x, y: surface, gravity: player.gravity };
    }
    if (player.padsUsed > padsUsed) {
      this.launch = { time, x: player.x, y: player.y, kind: 'pad', index: player.padsUsed - 1 };
    }
    if (player.orbsUsed > orbsUsed) {
      this.launch = { time, x: player.x, y: player.y, kind: 'orb', index: player.orbsUsed - 1 };
    }
    if (mode !== 'wave') {
      if (player.mode === 'wave') this.corners = [from];
    } else if (player.mode !== 'wave' || Math.sign(player.vy) !== Math.sign(vy)) {
      this.corners.push(from);
      if (this.corners.length > MAX_CORNERS) this.corners.shift();
    }
  }

  view(): GameView {
    const now = this.music.currentTime;
    const running = this.status === 'running';
    const songTime = running ? now - this.startTime : this.endedAt;
    const behind = running ? this.step - songTime / PHYSICS_DT : 0;
    const blend = 1 - Math.min(1, Math.max(0, behind));
    return {
      status: this.status,
      practice: this.practice,
      checkpoints: this.checkpoints,
      level: this.level,
      songTime,
      mode: this.player.mode,
      x: positionAt(this.level.timeline, songTime),
      y: this.previousY + (this.player.y - this.previousY) * blend,
      cameraY: this.previousCameraY + (this.camera.y - this.previousCameraY) * blend,
      vy: this.player.vy,
      gravity: this.player.gravity,
      flippedAt: this.flippedAt,
      rotation: this.previousRotation + (this.player.rotation - this.previousRotation) * blend,
      grounded: this.player.grounded,
      held: this.player.held,
      landing: this.landing,
      launch: this.launch,
      orbsUsed: this.player.orbsUsed,
      corners: this.corners,
      progress: Math.min(1, Math.max(0, songTime / this.level.duration)),
      attempt: this.attempt,
      sinceDeath: this.status === 'dead' ? now - this.diedAt : 0,
    };
  }

  private die(songTime: number): void {
    this.status = 'dead';
    this.endedAt = songTime;
    this.diedAt = this.music.currentTime;
    this.queueAttempt();
  }

  /**
   * Schedules the next attempt on the audio clock now, so the music and the level
   * restart on exactly the same sample whatever the frame rate is doing.
   */
  private queueAttempt(): void {
    const from = this.checkpoints.at(-1)?.time ?? 0;
    this.resumeAt = this.music.currentTime + RESTART_DELAY;
    this.startTime = this.resumeAt - from;
    this.music.stop();
    this.music.play(this.resumeAt, from);
  }

  /** Starts over without any checkpoints, with a run-up before the music. */
  private beginFromTop(): void {
    this.checkpoints = [];
    this.startTime = this.music.currentTime + LEAD_IN;
    this.resetPlayer(-LEAD_IN);
    this.music.stop();
    this.music.play(this.startTime, 0);
  }

  private restore({ time, step, player, launch, corners, camera }: Checkpoint): void {
    this.resetPlayer(time);
    this.player = { ...player };
    this.previousY = player.y;
    this.previousRotation = player.rotation;
    this.launch = launch;
    this.corners = [...corners];
    this.camera = { ...camera };
    this.previousCameraY = camera.y;
    this.step = step;
  }

  private resetPlayer(fromSongTime: number): void {
    this.status = 'running';
    this.tapped = false;
    this.player = createPlayer(positionAt(this.level.timeline, fromSongTime));
    this.previousY = 0;
    this.previousRotation = 0;
    this.camera = { y: 0, vy: 0 };
    this.previousCameraY = 0;
    this.flippedAt = null;
    this.landing = null;
    this.launch = null;
    this.corners = [];
    this.step = Math.floor(fromSongTime / PHYSICS_DT);
    this.autoDueAt = Math.max(0, fromSongTime) + AUTO_CHECKPOINT_SECONDS;
  }
}

/** Whether the player is on a surface with nothing to jump over or turn away from just ahead. */
function isSafeSpot(player: PlayerState, step: number, level: Level): boolean {
  if (!player.grounded) return false; // Ships and waves never are.
  const scout = { ...player };
  const last = step + Math.round(SAFE_SECONDS / PHYSICS_DT);
  for (let i = step + 1; i <= last; i++) {
    stepPlayer(scout, positionAt(level.timeline, i * PHYSICS_DT), false, level);
    if (scout.dead) return false;
  }
  return true;
}
