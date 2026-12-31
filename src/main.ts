/** Wires the page together: file loading, the menu, input, audio playback and the frame loop. */

import { decodeAndMeasure, detectBeats } from './audioAnalyzer.ts';
import type { AudioAnalysis, AudioFeatures } from './audioAnalyzer.ts';
import { AudioClock } from './audioClock.ts';
import { DIFFICULTY_SETTINGS, isDifficulty } from './difficulty.ts';
import type { Difficulty } from './difficulty.ts';
import { GameEngine } from './gameEngine.ts';
import type { GameView, MusicPlayer } from './gameEngine.ts';
import { JumpInput, MOUSE_LEFT, isJumpKey, letterOf } from './jumpInput.ts';
import { generateLevel } from './levelGenerator.ts';
import type { Level } from './levelGenerator.ts';
import { planParts } from './levelParts.ts';
import { MusicOutput } from './musicOutput.ts';
import { Renderer } from './renderer.ts';
import { describeScore, difficultyName, titleOf } from './score.ts';
import type { Score } from './score.ts';
import { SavedData, browserStore, hashBytes } from './storage.ts';
import { watchForUpdates } from './updateChecker.ts';
import { Waveform, formatTime, measurePeaks } from './waveform.ts';

const MIN_TRACK_SECONDS = 5;
/** Ignore presses for a moment after finishing, so the last jump can't replay the level. */
const REPLAY_GUARD_MS = 600;
/** How long a copy button says how it went. */
const COPY_FEEDBACK_MS = 1500;
/** Seconds before a preview starts; longer than the largest audio offset. */
const PREVIEW_LEAD = 0.2;

const canvas = element<HTMLCanvasElement>('stage');
const menu = element('menu');
const statusLine = element('status');
const progressBar = element<HTMLProgressElement>('progress');
const setup = element('setup');
const listenButton = element<HTMLButtonElement>('listen');
const bestLabel = element('best');
const copyBestButton = element<HTMLButtonElement>('copy-best');
const difficultyPicker = element('difficulty');
const offsetSlider = element<HTMLInputElement>('offset');
const offsetValue = element('offset-value');
const volumeSlider = element<HTMLInputElement>('volume');
const volumeValue = element('volume-value');
const practiceOption = element<HTMLInputElement>('practice-option');
const autoOption = element<HTMLInputElement>('auto-option');
const reducedOption = element<HTMLInputElement>('reduced-option');
const playButton = element<HTMLButtonElement>('play');
const chooseButton = element<HTMLButtonElement>('choose');
const fileInput = element<HTMLInputElement>('file');
const dropTarget = element('drop-target');
const updateBanner = element('update');
const completeScreen = element('complete');
const completeHeading = element('complete-heading');
const completeTrack = element('complete-track');
const completeDifficulty = element('complete-difficulty');
const completeAttempts = element('complete-attempts');
const againButton = element<HTMLButtonElement>('again');
const copyScoreButton = element<HTMLButtonElement>('copy-score');
const toMenuButton = element<HTMLButtonElement>('to-menu');
const hud = element('hud');
const practiceButton = element<HTMLButtonElement>('practice');
const placeButton = element<HTMLButtonElement>('place');
const removeButton = element<HTMLButtonElement>('remove');
const autoButton = element<HTMLButtonElement>('auto');

const saved = new SavedData(browserStore());
const settings = saved.loadSettings(matchMedia('(prefers-reduced-motion: reduce)').matches);
/** Not saved: opening the game always starts with real runs. */
let practice = false;

const renderer = new Renderer(canvas);
/** Fixed rate, so a file decodes to the same samples, and level, on every device. */
const audio = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
const clock = new AudioClock();
const output = new MusicOutput(audio, clock);
const waveform = new Waveform(element<HTMLCanvasElement>('waveform'), (time) => void listenFrom(time));
let lastFrameTime = 0;

interface Track {
  name: string;
  /** Identifies the file's contents. */
  hash: string;
  buffer: AudioBuffer;
  features: AudioFeatures;
  peaks: Float32Array;
  /** Made when a difficulty is first picked; the same song always gives the same ones. */
  charts: Map<Difficulty, Chart>;
}

/** What one difficulty makes of a track. */
interface Chart {
  analysis: AudioAnalysis;
  level: Level;
}

let track: Track | null = null;
let game: GameEngine | null = null;
/** The song playing in the menu, and the clock time at which its own time is 0. */
let preview: { player: MusicPlayer; startTime: number; from: number } | null = null;
let completedAt: number | null = null;
/** Identifies the newest load, so a slower, older one can't replace it. */
let loadId = 0;

async function loadFile(file: File): Promise<void> {
  const id = ++loadId;
  showMenu();
  stopPreview();
  track = null;
  showSetup(false);
  progressBar.hidden = false;
  progressBar.removeAttribute('value');
  setStatus(`Reading ${file.name}`);

  try {
    const data = await file.arrayBuffer();
    // Decoding empties the array, so this has to come first.
    const hash = hashBytes(new Uint8Array(data));
    const { buffer, features } = await decodeAndMeasure(audio, data, (done) => {
      if (id !== loadId) return;
      progressBar.value = done;
      setStatus(`Finding the beats in ${file.name}`);
    });
    if (id !== loadId) return;

    if (features.duration < MIN_TRACK_SECONDS) {
      setStatus(`That clip is too short. Pick one that is at least ${MIN_TRACK_SECONDS} seconds long.`, true);
      return;
    }
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    const peaks = measurePeaks(channels, buffer.sampleRate);
    track = { name: file.name, hash, buffer, features, peaks, charts: new Map() };
    showSetup(true);
    showChart();
    if (!playButton.hidden) playButton.focus();
  } catch (error) {
    if (id !== loadId) return;
    console.error(error);
    track = null;
    showSetup(false);
    setStatus(`Couldn't read ${file.name}. Pick an MP3 or WAV file.`, true);
  } finally {
    if (id === loadId) progressBar.hidden = true;
  }
}

/** The level for the chosen difficulty, generated the first time it is needed. */
function chartOf({ features, charts }: Track): Chart {
  const { difficulty } = settings;
  let chart = charts.get(difficulty);
  if (!chart) {
    const rules = DIFFICULTY_SETTINGS[difficulty];
    const analysis = detectBeats(features, rules.onsets);
    chart = { analysis, level: generateLevel(analysis, planParts(analysis, rules), rules) };
    charts.set(difficulty, chart);
  }
  return chart;
}

// Menu ----------------------------------------------------------------------

function showSetup(visible: boolean): void {
  setup.hidden = !visible;
  menu.classList.toggle('ready', visible);
  if (!visible) playButton.hidden = true;
}

/** Updates the menu for the current track and difficulty. */
function showChart(): void {
  if (!track) return;
  const { analysis, level } = chartOf(track);
  renderer.setTrack(analysis);
  waveform.setTrack(track.peaks, analysis, level.sections);
  showBest();
  playButton.hidden = level.beats.length === 0;
  if (level.beats.length === 0) {
    setStatus(`No clear beats found in ${track.name}. Try a harder difficulty, or a song with drums.`, true);
  } else {
    setStatus(`${track.name}: ${formatTime(level.duration)}, ${level.beats.length} beats to hit`);
  }
}

function showBest(): void {
  if (!track) return;
  const best = bestScore();
  bestLabel.textContent = best ? `Best ${best.percent}%` : 'Not played yet';
  copyBestButton.hidden = !best;
}

/** The best real run of the current track and difficulty. */
function bestScore(): Score | null {
  const best = track && saved.loadBest(track.hash)[settings.difficulty];
  if (!track || !best) return null;
  return { title: titleOf(track.name), difficulty: settings.difficulty, ...best, practice: false };
}

/** Makes the button copy whatever `score` gives at the time, and say how that went. */
function setUpCopyButton(button: HTMLButtonElement, score: () => Score | null): void {
  const label = button.textContent;
  let timer: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener('click', async () => {
    const current = score();
    if (!current) return;
    let copied = true;
    try {
      await navigator.clipboard.writeText(describeScore(current));
    } catch (error) {
      console.error(error);
      copied = false;
    }
    button.textContent = copied ? 'Copied!' : "Couldn't copy";
    button.classList.toggle('copied', copied);
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.textContent = label;
      button.classList.remove('copied');
    }, COPY_FEEDBACK_MS);
  });
}

/** Makes every control show the current settings, and applies them to the audio. */
function applySettings(): void {
  const { difficulty, offsetMs, volume, autoCheckpoints, reducedMotion } = settings;
  for (const input of difficultyPicker.querySelectorAll('input')) input.checked = input.value === difficulty;
  offsetSlider.value = String(offsetMs);
  offsetValue.textContent = `${offsetMs > 0 ? '+' : ''}${offsetMs} ms`;
  volumeSlider.value = String(volume);
  volumeValue.textContent = `${volume}%`;
  output.setOffset(offsetMs / 1000);
  output.setVolume(volume / 100);
  reducedOption.checked = reducedMotion;
  renderer.setReducedMotion(reducedMotion);

  practiceOption.checked = practice;
  autoOption.checked = autoCheckpoints;
  autoOption.disabled = !practice;
  practiceButton.setAttribute('aria-pressed', String(practice));
  autoButton.setAttribute('aria-pressed', String(autoCheckpoints));
  for (const button of [placeButton, removeButton, autoButton]) button.hidden = !practice;
  game?.setAutoCheckpoints(autoCheckpoints);
}

function changeSettings(changes: Partial<typeof settings>): void {
  Object.assign(settings, changes);
  saved.saveSettings(settings);
  applySettings();
}

/** Plays the song in the menu, which is also how to judge the audio offset by ear. */
async function listenFrom(time: number): Promise<void> {
  const current = track;
  await audio.resume();
  if (!current || track !== current || game) return;
  preview?.player.stop();
  const from = Math.min(time, current.buffer.duration);
  const player = output.createPlayer(current.buffer);
  const startsAt = player.currentTime + PREVIEW_LEAD;
  player.play(startsAt, from);
  preview = { player, startTime: startsAt - from, from };
  listenButton.textContent = 'Stop';
}

function stopPreview(): void {
  if (!preview) return;
  preview.player.stop();
  preview = null;
  waveform.setPosition(waveform.currentPosition, false);
  listenButton.textContent = 'Listen';
}

function updatePreview(): void {
  if (preview && track) {
    const time = preview.player.currentTime - preview.startTime;
    if (time >= track.buffer.duration) stopPreview();
    else waveform.setPosition(Math.max(preview.from, time), true);
  }
  waveform.draw();
}

// Game ----------------------------------------------------------------------

async function play(): Promise<void> {
  if (!track || game) return;
  const { buffer } = track;
  const { level } = chartOf(track);
  if (level.beats.length === 0) return;
  stopPreview();
  // Browsers keep audio, and so the game's clock, stopped until a user gesture.
  await audio.resume();
  if (game || !track || chartOf(track).level !== level) return;
  stopPreview();
  menu.hidden = true;
  playButton.blur();
  game = new GameEngine(level, output.createPlayer(buffer));
  game.setPractice(practice);
  game.setAutoCheckpoints(settings.autoCheckpoints);
  startRun(game);
}

/** Every run starts with nothing held, whatever is still down from before it. */
function startRun(engine: GameEngine): void {
  jumpInput.clear();
  engine.start();
}

function showMenu(): void {
  if (game) recordRun(game.view());
  game?.stop();
  game = null;
  hideComplete();
  hud.hidden = true;
  menu.hidden = false;
  showBest();
}

/** Saves how far this attempt has come, unless it had checkpoints to help it. */
function recordRun(view: GameView): void {
  if (!track || view.practice) return;
  saved.recordRun(track.hash, settings.difficulty, percentOf(view), view.attempt);
}

function percentOf(view: GameView): number {
  return Math.floor(view.progress * 100);
}

/** The run that has just been finished, if one has. */
function finishedScore(): Score | null {
  const view = game?.view();
  if (!track || view?.status !== 'complete') return null;
  return {
    title: titleOf(track.name),
    difficulty: settings.difficulty,
    percent: percentOf(view),
    attempts: view.attempt,
    practice: view.practice,
  };
}

function showComplete(): void {
  const score = finishedScore();
  if (!score) return;
  completedAt = performance.now();
  completeHeading.textContent = score.practice ? 'Practice Complete!' : 'Level Complete!';
  completeTrack.textContent = score.title;
  completeDifficulty.textContent = difficultyName(score.difficulty);
  completeAttempts.textContent = String(score.attempts);
  // The click of a last jump would otherwise land on a button; see updateComplete().
  completeScreen.inert = true;
  completeScreen.hidden = false;
}

/** Lets the completion screen be used once the last jump is safely over. */
function updateComplete(): void {
  if (completedAt === null || !completeScreen.inert) return;
  if (performance.now() - completedAt < REPLAY_GUARD_MS) return;
  completeScreen.inert = false;
  completeScreen.focus();
}

function hideComplete(): void {
  completedAt = null;
  completeScreen.hidden = true;
}

function playAgain(): void {
  if (completedAt === null || completeScreen.inert) return;
  // A button that keeps the focus would take the next press of Space for itself.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  hideComplete();
  if (game) startRun(game);
}

function returnToMenu(): void {
  showMenu();
  playButton.focus();
}

function setPractice(on: boolean): void {
  if (game && on !== practice) {
    // After the finish there is no run left to practise.
    if (completedAt !== null) return;
    // Up to here it was a real run.
    recordRun(game.view());
    game.setPractice(on);
  }
  practice = on;
  applySettings();
}

function updateHud(view: GameView | null): void {
  hud.hidden = view === null || view.status === 'complete';
  if (!view) return;
  placeButton.disabled = view.status !== 'running' || view.songTime <= 0;
  removeButton.disabled = view.checkpoints.length === 0;
}

let lastStatus: GameView['status'] = 'running';

function frame(timestamp: number): void {
  // Capped so that effects don't leap ahead after a hitch or a hidden tab.
  const dt = Math.min(0.1, Math.max(0, (timestamp - lastFrameTime) / 1000));
  lastFrameTime = timestamp;
  clock.tick(audio.currentTime, timestamp / 1000, audio.state === 'running');
  game?.update();
  const view = game?.view() ?? null;
  if (view && view.status !== lastStatus && view.status !== 'running') recordRun(view);
  lastStatus = view?.status ?? 'running';
  if (view?.status === 'complete' && completedAt === null) showComplete();
  updateComplete();
  if (!view) updatePreview();
  updateHud(view);
  const isPlaying = view?.status === 'running' || preview !== null;
  renderer.render(view, output.bass.update(dt, isPlaying), dt);
  requestAnimationFrame(frame);
}

// Input ---------------------------------------------------------------------

const jumpInput = new JumpInput((held) => game?.setJumpHeld(held));
jumpInput.listenForReleases(window, document);

addEventListener('keydown', (event) => {
  if (!game) return;
  if (completedAt !== null && event.code === 'Space') {
    // On the completion screen, Space presses the button that Tab has moved to.
    if (event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    if (!event.repeat) playAgain();
  } else if (completedAt === null && isJumpKey(event)) {
    // Space and the up arrow would scroll the page, also while they repeat.
    event.preventDefault();
    if (!event.repeat) jumpInput.press(event.code);
  } else if (event.code === 'Escape') {
    returnToMenu();
  } else if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const letter = letterOf(event);
    if (letter === 'p') setPractice(!practice);
    else if (letter === 'z') game.placeCheckpoint();
    else if (letter === 'x') game.removeCheckpoint();
  }
});
canvas.addEventListener('mousedown', (event) => {
  if (event.button === 0 && game && completedAt === null) jumpInput.press(MOUSE_LEFT);
});

// Suspending the context freezes its clock, which pauses music and game together.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPreview();
  if (!game) return;
  if (document.hidden) void audio.suspend();
  else void audio.resume();
});
addEventListener('pagehide', () => {
  if (game) recordRun(game.view());
});

// A focused button would take the next press of Space for itself.
hud.addEventListener('mousedown', (event) => event.preventDefault());
practiceButton.addEventListener('click', () => setPractice(!practice));
placeButton.addEventListener('click', () => game?.placeCheckpoint());
removeButton.addEventListener('click', () => game?.removeCheckpoint());
autoButton.addEventListener('click', () => changeSettings({ autoCheckpoints: !settings.autoCheckpoints }));

difficultyPicker.addEventListener('change', (event) => {
  const { value } = event.target as HTMLInputElement;
  if (!isDifficulty(value)) return;
  changeSettings({ difficulty: value });
  showChart();
});
offsetSlider.addEventListener('input', () => changeSettings({ offsetMs: Number(offsetSlider.value) }));
offsetSlider.addEventListener('change', () => {
  // The offset is applied when music starts, so start it again to hear the change.
  if (preview) void listenFrom(waveform.currentPosition);
});
volumeSlider.addEventListener('input', () => changeSettings({ volume: Number(volumeSlider.value) }));
practiceOption.addEventListener('change', () => setPractice(practiceOption.checked));
autoOption.addEventListener('change', () => changeSettings({ autoCheckpoints: autoOption.checked }));
reducedOption.addEventListener('change', () => changeSettings({ reducedMotion: reducedOption.checked }));
listenButton.addEventListener('click', () => {
  if (preview) stopPreview();
  else void listenFrom(waveform.currentPosition);
});

againButton.addEventListener('click', playAgain);
toMenuButton.addEventListener('click', returnToMenu);
setUpCopyButton(copyScoreButton, finishedScore);
setUpCopyButton(copyBestButton, bestScore);

playButton.addEventListener('click', () => void play());
chooseButton.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) void loadFile(file);
});

addEventListener('dragover', (event) => {
  event.preventDefault();
  dropTarget.hidden = false;
});
addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null) dropTarget.hidden = true;
});
addEventListener('drop', (event) => {
  event.preventDefault();
  dropTarget.hidden = true;
  const file = event.dataTransfer?.files[0];
  if (file) void loadFile(file);
});

function setStatus(message: string, isError = false): void {
  statusLine.textContent = message;
  statusLine.classList.toggle('error', isError);
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing #${id}`);
  return found as T;
}

// The dev server has no version.json, and reloads by itself.
if (import.meta.env.PROD) {
  watchForUpdates(`${import.meta.env.BASE_URL}version.json`, __APP_VERSION__, () => {
    updateBanner.hidden = false;
  });
}
element('reload').addEventListener('click', () => location.reload());

applySettings();
requestAnimationFrame(frame);
