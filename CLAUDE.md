# CLAUDE.md

## Project Overview
Browser-based Geometry Dash-style rhythm game that deterministically generates playable levels from any user-uploaded MP3/WAV file.

**Scope:** Desktop PC browsers only: no touch controls or mobile layouts. Songs always come from the player's own files; there are no built-in tracks.

**Stack:** TypeScript (strict), Vite, HTML5 Canvas 2D, Web Audio API. No external game engines (Phaser/Pixi/Three) unless explicitly requested.

## Commands
- `npm run dev` — start Vite dev server
- `npm run build` — typecheck and production build into `dist/`
- `npm run preview` — serve `dist/` (the update check only runs in production builds)
- `npm test` — full test suite (`tests/*.test.ts`, Node's own test runner)
- `npx tsc --noEmit` — typecheck (run after every meaningful change)

## Module Architecture
Keep concerns strictly separated.

**Page**
- `index.html`, `src/style.css` — Menu, practice HUD, Level Complete screen and update banner. The banner sits inside `#menu`, so it can't show during a run.
- `src/main.ts` — Wires the page together: file loading, menu, input, Level Complete screen, copy buttons and the frame loop.
- `src/jumpInput.ts` — The set of held jump keys and buttons (Space, ↑, W, left mouse), merged into one held-or-not state. Cleared when the page loses focus and when a run starts.
- `src/storage.ts` — Settings and best runs (percent and attempts) in localStorage, keyed by a hash of the file's contents.
- `src/score.ts` — Puts a run into words for the Level Complete screen and Copy Score.
- `src/updateChecker.ts` — Compares the deployed `version.json` with the running build, every minute and on returning to the page.
- `src/globals.d.ts` — Declares `__APP_VERSION__`.
- `vite.config.ts` — Build plugin that puts one build ID in both `dist/version.json` and the bundle (`__APP_VERSION__`).

**Audio**
- `src/audioAnalyzer.ts` — Offline decoding (`decodeAudioData`), windowed RMS energy, multi-band spectral flux onset detection (bass: 20–150 Hz, mid: 200–2000 Hz), and section/drop segmentation.
- `src/audioClock.ts` — Smooths `audioContext.currentTime` between its coarse updates while staying locked to it.
- `src/musicOutput.ts` — Playback scheduling, audio offset and volume.
- `src/bassMeter.ts` — Live low-band energy as a 0..1 pulse.
- `src/waveform.ts` — Song preview in the menu: overview, close-up and detected beats.

**Level generation**
- `src/difficulty.ts` — What each difficulty changes: onset sensitivity, speed, jump gaps, flight gaps and whether wave parts are allowed (not on Easy).
- `src/levelGenerator.ts` — Deterministic level generation from analyzed beat events. Enforces playability constraints derived from physics constants.
- `src/levelParts.ts` — Divides a song into parts, each with its own game mode and speed.
- `src/songSections.ts` — Labels song sections as intro, verse, buildup, drop or outro.
- `src/phrases.ts` — Splits beats into phrases of 4–8 and picks a set-piece for each: never the same kind twice in a row, deterministic.
- `src/cubePieces.ts` — Cube set-pieces (spikes, stairs, bridge, pillars, orbs, pads, ceiling). Each plans its route first, then builds obstacles around it, and begins and ends on the ground with normal gravity.
- `src/flightSections.ts` — Ship set-pieces (gates, curve, stalactites, saws) and wave set-pieces (zigzag, funnel, diamonds), built around a planned flight path.

**Game**
- `src/physics.ts` — Physics constants, hitboxes and collisions, and the player step shared by the live game and the generator's playability check.
- `src/timeline.ts` — Position as a pure function of song time, piecewise over speed portals.
- `src/gameEngine.ts` — Fixed-timestep vertical physics, audio-locked horizontal progression, input buffering, practice checkpoints, and game state (playing, hit-stop, death, auto-restart, complete).

**Drawing**
- `src/camera.ts` — Vertical camera: dead zone plus damped follow.
- `src/renderer.ts` — High-FPS Canvas 2D rendering, parallax grid, layered neon glow, screen shake, and the progress bar.
- `src/particles.ts` — Fixed-size particle pool.
- `src/palette.ts` — Visual biome of each section kind (colors, block pattern, background motif) and the fades between them.
- `src/blockArt.ts` — Block faces, painted once into cached tiles and repeated as pattern fills.
- `src/decor.ts` — Plans non-lethal decoration (arrows, chains, energy lines). Invisible to the physics and the solver.

## Deployment
Static site for Vercel or Cloudflare Pages: build command `npm run build`, output directory `dist`, served from the root of the domain. Every deployment gets a new build ID, and pages that are still open then offer to reload.

## Non-Negotiable Invariants

### 1. Audio-Locked Timeline
- Horizontal position `playerX` MUST be derived from `audioContext.currentTime` (never accumulated with `+= speed * dt`). Frame drops must never desync obstacles from the beat.
- When speed portals change `scrollSpeed`, integrate `playerX` piecewise over timestamp segments so position remains a pure function of audio time.

### 2. Guaranteed Playability
- Jump duration `t_air = 2 * v0 / gravity` and jump distance `d_jump = scrollSpeed * t_air` are single sources of truth shared between `gameEngine.ts` and `levelGenerator.ts`.
- Never place two ground spikes closer than `1.15 * d_jump`. Dense beats must resolve into elevated block staircases, safe landing platforms at jump apex, or jump orbs/pads.

### 3. Geometry Dash Game Feel
- **Hold-to-jump:** Holding Space, ↑, W or LMB must immediately trigger the next jump on the first frame the cube touches ground.
- **Fair hitboxes:** Spike collision boxes must be inset by ~35% relative to their rendered triangles.
- **Cube rotation:** Rotate smoothly while airborne; snap cleanly to the nearest 90° on landing.
- **Instant flow:** On death, run a brief hit-stop (~40ms) + particle burst, then auto-restart after `0.4s` with zero blocking Game Over modals.

### 4. Performance (60–144 FPS Target)
- **Do NOT use `ctx.shadowBlur` per object** inside the main render loop — it tanks Canvas 2D frame times. Simulate neon glow using layered strokes (wide low-alpha outer stroke + crisp bright core) and `globalCompositeOperation = 'lighter'` batched by layer/color.
- Cull off-screen entities before drawing (only iterate objects within `[cameraX - margin, cameraX + viewportWidth + margin]`).
- Reuse particle/trail objects or cap array sizes to avoid GC spikes during gameplay.
- Keep `AnalyserNode` FFT buffers pre-allocated (`Uint8Array` created once, reused every frame).

## Visual Conventions
- Dark high-contrast neon palette that transitions smoothly on high-energy track sections (e.g. cyan → magenta → lime → orange).
- Background geometric grid scrolls at `0.25x` parallax and pulses brightness/scale subtly with real-time low-band audio energy.
- World-space feedback over cluttered HUD: render "Attempt N" in world space at spawn; keep HUD minimal (top progress bar + percentage).

## Working Rules
- Preserve deterministic level generation: the same audio file + difficulty setting should always produce the same level layout.
- Prefer pure, testable math helpers for physics, collision, and audio analysis.
- Do not introduce heavy dependencies when a small, focused TypeScript module suffices.