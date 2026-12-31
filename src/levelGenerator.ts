/**
 * Turns beat events into a level that can always be finished.
 *
 * The song is divided into parts, each with a game mode and a speed, and the beats of
 * each part into musical phrases. Every phrase gets a set-piece from the library of its
 * mode (cubePieces.ts and flightSections.ts), never the same kind twice in a row. A
 * set-piece plans a route first and builds its obstacles around that.
 *
 * Finally a bot plays the level using the live game's physics, with early, late and
 * uneven timing, and enters every portal in every kind of motion a player could arrive
 * with. A set-piece that fails is replaced by another kind and the level rebuilt.
 */

import { energyAt } from './audioAnalyzer.ts';
import type { AudioAnalysis } from './audioAnalyzer.ts';
import { CubeBuilder, FILL_GAP, MIN_FOOTING, MIN_SPIKE_SECONDS, TIMING_ERROR, cubeFitness, emptyCourse } from './cubePieces.ts';
import type { PlannedJump } from './cubePieces.ts';
import { DIFFICULTY_SETTINGS } from './difficulty.ts';
import type { DifficultySettings } from './difficulty.ts';
import {
  ENTRY_SECONDS, EXIT_SECONDS, buildShipFlight, buildWaveFlight, pathHeight, shipGap, waveClearance, waveGap,
} from './flightSections.ts';
import type { PathPoint } from './flightSections.ts';
import { planParts, timelineOf } from './levelParts.ts';
import type { LevelPart, SpeedMultiplier } from './levelParts.ts';
import { PiecePicker, banKey, splitPhrases } from './phrases.ts';
import type { Bans, Beat, Phrase, SetPiece } from './phrases.ts';
import {
  CEILING,
  GRAVITY,
  JUMP_VELOCITY,
  PHYSICS_DT,
  SHIP_MAX_SPEED,
  T_AIR,
  WAVE_RADIUS,
  clamp,
  createPlayer,
  firstPast,
  modeAt,
  stepPlayer,
} from './physics.ts';
import type { Diamond, Mode, ModeChange, Obstacles, Pillar, PlayerState, Saw, TunnelPoint } from './physics.ts';
import { labelSections } from './songSections.ts';
import type { SongSection } from './songSections.ts';
import { positionAt, speedAt } from './timeline.ts';
import type { Timeline } from './timeline.ts';

/** Run-up before the first obstacle and run-out after the last. */
const INTRO_SECONDS = 1.2;
const OUTRO_SECONDS = 1.1;
/**
 * Free ground after a portal. Falling out of a corridor takes up to half a
 * second, and a button still held then adds a jump.
 */
const PORTAL_CLEAR_AFTER = 1.1;
/** The cube is back on the ground this long before a portal. */
const PORTAL_CLEAR_BEFORE = 0.25;
/** Bass and mid onsets this close together are one beat. */
const MERGE_SECONDS = 0.05;
/** Beats in soft parts are strengthened until the strong ones reach this, within reason. */
const TYPICAL_STRENGTH = 0.7;
const MAX_BOOST = 3;
/** A level opens without pads, orbs and gravity flips. */
const WARM_UP_SECONDS = 8;

/** How the timing error varies from one press to the next, as a share of the largest. */
const TIMING_PATTERNS: readonly (readonly number[])[] = [
  [0], [-1], [1], [1, -1], [-1, 1], [1, 1, -1, -1], [-1, 0, 1], [1, 0, -1],
];
/** How long after a portal a player might take to react, doing the wrong thing. */
const PORTAL_REACTION = 0.25;
/** By this long after a portal, the way it was entered no longer matters. */
const PORTAL_CHECK_SECONDS = 5;

/** The bot changes its mind at most this often, in physics steps (about 50 ms). */
const BOT_STEPS = 12;
/** Seconds the bot looks ahead to allow for the ship's inertia. */
const BOT_LOOKAHEAD = 0.15;

/** A change of mode, speed or both at `x`. */
export interface Portal {
  time: number;
  x: number;
  mode: Mode;
  speed: SpeedMultiplier;
  changesMode: boolean;
  changesSpeed: boolean;
  /** Whether a ceiling begins or ends here. */
  tall: boolean;
}

export interface Level extends Obstacles {
  /** Seconds; the level ends when the song does. */
  duration: number;
  /** Blocks. */
  length: number;
  timeline: Timeline;
  parts: readonly LevelPart[];
  portals: readonly Portal[];
  /** What the level is made of, in order. */
  pieces: readonly SetPiece[];
  /** The song's sections, which decide how the level looks. */
  sections: readonly SongSection[];
  /** The cube route the level was built around; one press at each time (bar pads and flips) clears it. */
  route: readonly PlannedJump[];
  /** The line to fly along in ship and wave parts. */
  flightPath: readonly PathPoint[];
  /** Times of the beats that shaped the level, sorted. */
  beats: readonly number[];
}

/** `chosenParts` can be given to choose the modes and speeds by hand; they are then used as they are. */
export function generateLevel(
  analysis: AudioAnalysis,
  chosenParts?: readonly LevelPart[],
  settings: DifficultySettings = DIFFICULTY_SETTINGS.normal,
): Level {
  const parts = chosenParts ?? planParts(analysis, settings);
  const beats = selectBeats(analysis, parts, settings);
  const timeline = timelineOf(parts, settings.speed);
  const phrases = parts.map((part) => phrasesOf(part, beats, analysis, timeline, settings));
  const bans = new Set<string>();
  for (;;) {
    const level = buildLevel(phrases, parts, analysis, timeline, settings, bans);
    const failure = findFailure(level);
    if (failure === null) return level;

    // Phrases stay the same, so each pass rules out one more of a fixed number of
    // choices. With none left there are no obstacles, so this always terminates.
    const culprit = findCulprit(level, failure);
    if (!culprit) throw new Error('Generated a level that is impossible without any obstacles.');
    bans.add(banKey(culprit.start, culprit.kind));
  }
}

/** The set-piece that is to blame for a death at `failure`. */
function findCulprit({ parts, pieces }: Level, failure: number): SetPiece | undefined {
  const part = parts.findLast(({ start }) => start <= failure) ?? parts[0];
  const suspects = pieces.filter(({ start }) => start >= part.start && start < part.end);
  return suspects.findLast(({ start }) => start <= failure) ?? suspects[0];
}

/**
 * Merges the two bands into one beat list, thinned out in quiet sections. Beats
 * are judged against the others in their part, so a soft verse isn't left empty
 * just because the chorus is much louder.
 */
function selectBeats(
  analysis: AudioAnalysis,
  parts: readonly LevelPart[],
  { minStrength }: DifficultySettings,
): Beat[] {
  const merged: { time: number; bass: number; mid: number }[] = [];
  for (const event of analysis.events) {
    const last = merged[merged.length - 1];
    if (last && event.time - last.time <= MERGE_SECONDS) {
      last[event.band] = Math.max(last[event.band], event.strength);
    } else {
      merged.push({ time: event.time, bass: 0, mid: 0, [event.band]: event.strength } as typeof last);
    }
  }

  return parts
    .flatMap(({ start, end }) => {
      const own = merged.filter(({ time }) => time >= start && time < end);
      const strengths = own.map(({ bass, mid }) => Math.max(bass, mid)).sort((a, b) => a - b);
      const strong = strengths[Math.floor(strengths.length * 0.8)] ?? 1;
      const boost = clamp(TYPICAL_STRENGTH / strong, 1, MAX_BOOST);
      return own.map(({ time, bass, mid }) => ({
        time,
        // A kick clicks a little in the mid band; a snare layered on it hits hard there.
        isBass: 0.7 * bass > mid,
        strength: Math.min(1, Math.max(bass, mid) * boost),
      }));
    })
    .filter(({ time, strength }) => strength >= minStrength - 0.3 * energyAt(analysis.sections, time));
}

/** Calm sections get longer rests between jumps; loud ones only the difficulty's minimum. */
function restBetweenJumps(
  analysis: AudioAnalysis,
  time: number,
  { jumpGap, calmRest }: DifficultySettings,
): number {
  const calm = 1 - Math.min(1, energyAt(analysis.sections, time) / 0.7);
  return Math.max(jumpGap, calmRest * calm);
}

/** Picks out the beats of a part that are far enough apart to move on, and groups them. */
function phrasesOf(
  part: LevelPart,
  beats: readonly Beat[],
  analysis: AudioAnalysis,
  timeline: Timeline,
  settings: DifficultySettings,
): Phrase[] {
  let from: number;
  /** All obstacles have been passed by `end`; the last beat is at `to`. */
  let end: number;
  let to: number;
  let gapAt: (time: number) => number;
  if (part.mode === 'cube') {
    from = part.start + (part.start === 0 ? INTRO_SECONDS : PORTAL_CLEAR_AFTER);
    end = part.end - (part.end >= analysis.duration ? OUTRO_SECONDS : PORTAL_CLEAR_BEFORE);
    to = end - T_AIR - MIN_FOOTING;
    gapAt = (time) => Math.max(MIN_SPIKE_SECONDS, restBetweenJumps(analysis, time, settings));
  } else {
    const gap = part.mode === 'ship' ? shipGap(part, settings.flightGap) : waveGap(speedAt(timeline, part.start));
    from = part.start + ENTRY_SECONDS;
    end = part.end;
    to = part.end - EXIT_SECONDS;
    gapAt = () => gap;
  }

  const own = beats.filter(({ time }) => time >= from && time <= to);
  const pulses: Beat[] = [];
  own.forEach((beat, i) => {
    const last = pulses[pulses.length - 1];
    if (last && beat.time < last.time + gapAt(beat.time)) return;
    // Don't spend the move on a weak beat if it would swallow a strong one.
    const next = own[i + 1];
    if (next && next.time - beat.time < T_AIR / 2 && next.strength > 1.5 * beat.strength) return;
    pulses.push(beat);
  });

  const groups = splitPhrases(pulses);
  return groups.map((group, i): Phrase => {
    const start = group[0].time;
    const last = group[group.length - 1].time;
    return {
      pulses: group,
      beats: own.filter(({ time }) => time >= start && time <= last),
      until: groups[i + 1]?.[0].time ?? end,
      energy: energyAt(analysis.sections, (start + last) / 2),
      seed: Math.round(start * 1000),
    };
  });
}

function buildLevel(
  phrases: readonly (readonly Phrase[])[],
  parts: readonly LevelPart[],
  analysis: AudioAnalysis,
  timeline: Timeline,
  settings: DifficultySettings,
  bans: Bans,
): Level {
  const { duration } = analysis;
  const course = emptyCourse();
  const picker = new PiecePicker(bans);
  const allowsFills = settings.jumpGap <= FILL_GAP;
  const builder = new CubeBuilder(course, (time) => positionAt(timeline, time), allowsFills);
  const pillars: Pillar[] = [];
  const saws: Saw[] = [];
  const tunnels: TunnelPoint[][] = [];
  const diamonds: Diamond[] = [];
  const flightPath: PathPoint[] = [];
  const used: number[] = [];

  parts.forEach((part, i) => {
    if (part.mode === 'cube') {
      for (const phrase of phrases[i]) {
        const isWarmUp = phrase.pulses[0].time < WARM_UP_SECONDS;
        const kinds = picker.rank(phrase, cubeFitness(phrase, allowsFills, isWarmUp));
        const kind = kinds.find((option) => builder.build(option, phrase));
        if (kind) picker.use(phrase, kind, 'cube');
      }
      return;
    }
    const build = part.mode === 'ship' ? buildShipFlight : buildWaveFlight;
    const flight = build(part, phrases[i], timeline, picker);
    pillars.push(...flight.pillars);
    saws.push(...flight.saws);
    tunnels.push(...flight.tunnels);
    diamonds.push(...flight.diamonds);
    flightPath.push(...flight.path);
    used.push(...flight.beats);
  });

  const portals = buildPortals(parts, timeline);
  const { touchdowns, ...obstacles } = course;
  return {
    ...obstacles,
    duration,
    length: positionAt(timeline, duration),
    timeline,
    parts,
    portals,
    pieces: picker.pieces,
    sections: labelSections(analysis, parts),
    modes: portals.filter((portal) => portal.changesMode).map(({ x, mode }): ModeChange => ({ x, mode })),
    pillars,
    saws,
    tunnels,
    diamonds,
    flightPath,
    beats: [...new Set([...used, ...touchdowns, ...course.route.map(({ time }) => time)])].sort((a, b) => a - b),
  };
}

function buildPortals(parts: readonly LevelPart[], timeline: Timeline): Portal[] {
  const portals: Portal[] = [];
  parts.forEach(({ start: time, mode, speed }, i) => {
    const before = i > 0 ? parts[i - 1] : { mode: 'cube', speed };
    const changesMode = mode !== before.mode;
    const changesSpeed = speed !== before.speed;
    if (!changesMode && !changesSpeed) return;
    const tall = mode !== 'cube' || before.mode !== 'cube';
    portals.push({ time, x: positionAt(timeline, time), mode, speed, changesMode, changesSpeed, tall });
  });
  return portals;
}

/** Song time at which a competent player would die, or null if nobody does. */
function findFailure(level: Level): number | null {
  for (const pattern of TIMING_PATTERNS) {
    const failure = simulateRoute(level, (i) => TIMING_ERROR * pattern[i % pattern.length]);
    if (failure !== null) return failure;
  }
  return findPortalFailure(level);
}

/**
 * Enters every portal, also the ones that flip gravity, at every height and in every
 * direction the stretch before it allows, then does the wrong thing until the player
 * has had time to react. Returns when somebody died, or null if every entry can be
 * survived. For gravity portals that proves there is a safe floor or ceiling to land on.
 */
export function findPortalFailure(level: Level): number | null {
  const { portals, gravity, route, timeline, modes, roofs } = level;
  const flips = route.filter(({ kind }) => kind === 'flip');
  const entries = [
    ...portals.map(({ time }) => ({ time, surface: 0 })),
    ...gravity.map(({ x, gravity: direction }, i) => ({
      time: flips[i].time,
      // The portal back to normal is entered while hanging from a ceiling.
      surface: direction > 0 ? roofs[firstPast(roofs, x, (roof) => roof.x1)].bottom : 0,
    })),
  ];
  for (const { time, surface } of entries) {
    // The last step before the portal still belongs to the old mode.
    const start = Math.ceil(time / PHYSICS_DT - 1e-9) * PHYSICS_DT - PHYSICS_DT;
    const x = positionAt(timeline, start);
    for (const entry of entryStates(modeAt(modes, x), surface)) {
      for (const stubborn of [true, false]) {
        const failure = simulateRoute(level, () => 0, {
          player: { ...createPlayer(x), ...entry, held: stubborn },
          start,
          end: Math.min(level.duration, start + PORTAL_CHECK_SECONDS),
          stubbornUntil: time + PORTAL_REACTION,
        });
        if (failure !== null) return failure;
      }
    }
  }
  return null;
}

/** Covers the extremes of how a player can be moving in each mode. A `ceiling` above 0 is one to hang from. */
function entryStates(mode: Mode, ceiling: number): Partial<PlayerState>[] {
  if (mode === 'cube') {
    const apex = JUMP_VELOCITY ** 2 / (2 * GRAVITY);
    const gravity = ceiling > 0 ? -1 : 1;
    const heightOf = (jump: number) => (ceiling > 0 ? ceiling - 1 - jump : jump);
    const inAir = [1, 0.5, 0, -0.5, -0.95].map((share) => ({
      mode,
      gravity,
      grounded: false,
      vy: share * JUMP_VELOCITY * gravity,
      y: heightOf(apex * (1 - share ** 2)),
    }) as const);
    return [{ mode, gravity, y: heightOf(0) }, ...inAir];
  }
  const lowest = mode === 'wave' ? WAVE_RADIUS - 0.5 : 0;
  const highest = CEILING - 1 - lowest;
  const speeds = mode === 'wave' ? [0] : [-SHIP_MAX_SPEED, 0, SHIP_MAX_SPEED];
  return [lowest, (lowest + highest) / 2, highest].flatMap((y) =>
    speeds.map((vy) => ({ mode, grounded: false, y, vy })),
  );
}

/** Lets the bot start somewhere other than the beginning. */
export interface BotRun {
  player: PlayerState;
  /** Song time of the player's state, and at which to stop. */
  start: number;
  end: number;
  /** Until then the button stays as `player.held` has it. */
  stubbornUntil: number;
}

/**
 * Plays the planned route, pressing jump `offsetFor(i)` seconds away from the
 * i-th planned time, and following the flight path that much late or early.
 * Returns when the player died, or null if it finished.
 */
export function simulateRoute(
  level: Level,
  offsetFor: (index: number) => number,
  run: BotRun = { player: createPlayer(), start: 0, end: level.duration, stubbornUntil: 0 },
): number | null {
  const { route, timeline, flightPath } = level;
  const player = { ...run.player };
  const firstStep = Math.round(run.start / PHYSICS_DT);
  const lastStep = Math.ceil(run.end / PHYSICS_DT);

  let nextJump = firstPast(route, run.start, (jump) => jump.time);
  let nextPoint = firstPast(flightPath, run.start, (point) => point.time);
  let jumpOffset = offsetFor(nextJump);
  let pathOffset = offsetFor(nextPoint);
  let steer = player.held;

  for (let step = firstStep + 1; step <= lastStep; step++) {
    const time = step * PHYSICS_DT;
    const x = positionAt(timeline, time);

    while (nextPoint < flightPath.length && flightPath[nextPoint].time + pathOffset <= time) {
      pathOffset = offsetFor(++nextPoint);
    }
    while (needsNoPress(route[nextJump]) && route[nextJump].time <= time) {
      jumpOffset = offsetFor(++nextJump);
    }

    let held: boolean;
    let isPlannedPress = false;
    if (time <= run.stubbornUntil) {
      held = run.player.held;
    } else if (player.mode === 'cube') {
      // Held until it has had an effect: on landing, or on reaching an orb.
      const jump = route[nextJump];
      held = isPlannedPress = jump !== undefined && !needsNoPress(jump) && time > jump.time + jumpOffset;
    } else {
      const isShip = player.mode === 'ship';
      const from = flightPath[nextPoint - 1];
      const to = flightPath[nextPoint];
      const isLeg = !isShip && from !== undefined && to !== undefined && from.y !== to.y;
      const lead = isShip ? BOT_LOOKAHEAD : 0;
      // In a tunnel the turns are mistimed, but where the walls are is plain to see.
      const target = pathHeight(flightPath, time + lead - (isLeg ? 0 : pathOffset));
      const error = target - (player.y + 0.5 + player.vy * lead);
      if (isLeg && Math.abs(error) < 0.75 * (waveClearance(speedAt(timeline, time)) - 2 * WAVE_RADIUS)) {
        steer = to.y > from.y;
      } else if (isLeg || step % BOT_STEPS === 0) {
        steer = error > 0;
      }
      held = steer;
    }

    stepPlayer(player, x, held, level);
    if (player.dead) return time;
    if (isPlannedPress && !player.pressReady) jumpOffset = offsetFor(++nextJump);
  }
  return null;
}

function needsNoPress(jump: PlannedJump | undefined): boolean {
  return jump?.kind === 'pad' || jump?.kind === 'flip';
}
