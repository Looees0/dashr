# CLAUDE.md

Browser rhythm game (Geometry Dash style): turns any MP3/WAV into a deterministic, playable level.
Desktop only (no touch), songs only from the player's files. Strict TypeScript, Vite, Canvas 2D, Web Audio. No game engines, no heavy dependencies.

## Commands
- `npm run dev`: dev server, port 5173
- `npm run build`: typecheck + build into `dist/` (static site; deploy that folder at the domain root)
- `npm run preview`: serve `dist/`, port 4173 (the update check only runs in production builds)
- `npx tsc --noEmit`: typecheck, after every meaningful change
- `npm test`: all tests; one file: `node --test tests/<name>.test.ts`

## File map (`src/`)
Page
- `main.ts`: wires everything: file loading, menu, settings, input, HUD, Level Complete, frame loop. No exports
- `../index.html`, `style.css`: menu (`#setup`, `#options`, `#toggles`), `#hud`, `#complete`, `#update` banner (inside `#menu`, so never shown in a run)
- `storage.ts`: localStorage settings, best runs per file hash. `Settings`, `DEFAULT_SETTINGS`, `SavedData`, `hashBytes`
- `jumpInput.ts`: held jump keys/mouse merged into one state. `JumpInput`, `isJumpKey`
- `score.ts`: score text. `describeScore`, `titleOf`
- `updateChecker.ts`: polls `version.json`. `watchForUpdates`; build ID from `../vite.config.ts`, `__APP_VERSION__` in `globals.d.ts`

Audio
- `audioAnalyzer.ts`: decoding, energy, onsets, passages. `decodeAndMeasure`, `detectBeats`, `findPassages`, `findDrops`, `AudioAnalysis`, `BeatEvent`
- `audioClock.ts`: smoothed `currentTime`. `AudioClock`
- `musicOutput.ts`: playback, offset, volume. `MusicOutput`, `scheduleStart`
- `bassMeter.ts`: live bass as a 0..1 pulse. `BassMeter`, `BassPulse`
- `waveform.ts`: menu song preview. `Waveform`, `measurePeaks`

Level generation
- `difficulty.ts`: per-difficulty rules. `DIFFICULTY_SETTINGS`, `DifficultySettings`
- `levelGenerator.ts`: builds and proves the level. `generateLevel`, `simulateRoute`, `findPortalFailure`, `Level`
- `levelParts.ts`: song into parts with mode + speed. `planParts`, `timelineOf`
- `songSections.ts`: intro/verse/buildup/drop/outro. `labelSections`
- `phrases.ts`: 4-8 beat phrases, set-piece choice by section and history. `splitPhrases`, `PiecePicker`, `REPEAT_WINDOW`, `hash01`
- `cubePieces.ts`: cube set-pieces. `CubeBuilder`, `MIN_SPIKE_SPACING`
- `ballPieces.ts`: ball set-pieces, built around when each side is empty. `buildBallRun`, `crossingTime`, `BALL_ENTRY_SECONDS`
- `flightSections.ts`: ship and wave set-pieces. `buildShipFlight`, `buildWaveFlight`, `pathHeight`

Game
- `physics.ts`: constants, hitboxes, player step, obstacle types. `stepPlayer`, `createPlayer`, `SpikeBed`, `BALL_GRAVITY`, `T_AIR`, `D_JUMP`, `PHYSICS_DT`, `clamp`, `firstPast`
- `timeline.ts`: x and speed from song time. `positionAt`, `speedAt`, `buildTimeline`
- `gameEngine.ts`: fixed-step run state, checkpoints, death/restart. `GameEngine`, `GameView`, `HIT_STOP`, `RESTART_DELAY`

Drawing
- `renderer.ts`: all drawing, glow, shake, zoom, progress bar. `Renderer` (`render`, `setTrack`, `setReducedMotion`)
- `camera.ts`: vertical camera, damped spring with a dead zone. `followCamera`, `Camera`
- `palette.ts`: colors, block pattern and motif per section. `BIOMES`, `lookAt`
- `blockArt.ts`: cached block tiles. `BlockTiles`
- `decor.ts`: harmless arrows, slalom rings, chains, conduits. `planDecor`, `patternAt`
- `particles.ts`: fixed-size pool. `ParticlePool`

## Tests (`tests/`)
- `clearable-{easy,normal,hard,insane}`: every generated level can be finished (shared code and `randomSong` in `clearable.ts`)
- `levelGenerator`, `setPieces`, `modes`, `allowWave`: layout rules, set-pieces, ship/wave, no wave on Easy
- `ball`: ball physics and parts; `pacing`: density per section, quiet beat before portals, no repeats within `REPEAT_WINDOW`
- `gameEngine`, `gravity` (also camera and sections), `practice`, `jumpInput`: play and input
- `audioAnalyzer`, `audioClock`, `visuals` (palette, bass pulse, particles), `menu` (settings, storage, waveform), `score`, `update`
- `synth.ts`: synthetic drums, `seededRandom`

## Invariants
1. **Audio-locked:** `playerX` is a pure function of audio time (`positionAt`), piecewise over speed portals. Never accumulate `speed * dt`.
2. **Shared physics:** engine and generator both use `stepPlayer`, `T_AIR` and `D_JUMP` from `physics.ts`. Never duplicate these numbers.
3. **Playable:** ground spikes at least `1.15 * d_jump` apart at the local speed. Dense beats become stairs, platforms, orbs or pads. Spike beds (`beds`) are only for ball parts, where they are avoided by changing sides.
4. **Deterministic:** same file + difficulty = same level. No `Math.random` outside decoration; use `hash01`.
5. **Difficulty** differences live only in `DIFFICULTY_SETTINGS`. Easy has `allowWave: false`: no wave parts, ever. Its ball parts are wide-spaced (`ballGap`) and have no spiked walls.
6. **Fair hitboxes:** spike hitboxes are inset ~35% from the drawn triangle.
7. **Feel:** holding jump relaunches on the first grounded frame; rotation snaps to 90° on landing; death = ~40 ms hit-stop, then auto-restart after 0.4 s, no modal.
8. **Performance (60-144 FPS):** no `ctx.shadowBlur` per object (use `drawGlow`), cull off-screen objects, reuse particle, trail and FFT buffers.
9. **Comfort:** the background stays dimmer and less saturated than hazards and only gets `backPulse`, never the full `pulse`. Bass zoom stays under 0.5%. `reducedMotion` turns off zoom, shake, pulses, grid, motifs, motes and decor; new effects must respect it.
