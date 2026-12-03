# Decisions log

Decisions made while building Tab Forge, in addition to the roadmap's own decisions table (D1 to D8).
Each entry says what was decided and why. Newest entries are appended at the end of each section.

## Project setup

| # | Decision | Why |
|---|----------|-----|
| B1 | The app lives at the repository root, not in a `tab-forge/` subfolder. | The repository is dedicated to this app; a subfolder adds nothing and complicates the Pages build. |
| B2 | Deployed as a static site on GitHub Pages via `.github/workflows/pages.yml` (push to `main`). The workflow sets Vite's `base` to `/<repo name>/`; local builds use a relative base (`./`). | The owner wants to publish it from GitHub Pages. Everything is client-side, so a static build is sufficient. |
| B3 | No UI framework. The UI is plain TypeScript and DOM. | Keeps the dependency list short (rule 6) and the bundle small; the UI is a single screen. |
| B4 | All tunable numbers live in `config/*.json`. Besides the files named in the roadmap we added `separation.json` (stream, section and confidence parameters), `chords.json`, `key.json`, `fingering.json` and `simplify.json`. `separation-weights.json` holds only the weights and bias, so the tuning script can propose a replacement for exactly that file. | Rule 3. |
| B5 | Owner task S3 (Suno rhythm-only / lead-only pairs) is **deferred**: no Suno MIDI is available yet. All tests and benchmarks use synthetic fixtures. A synthetic stand-in pair (`tests/fixtures/pairs/synthetic-pop-g-major`) exercises the merge script. When real pairs arrive, drop them into `tests/fixtures/pairs/<name>/` and run `npx tsx scripts/merge-labelled-pair.ts`. | Owner instruction (2026-12-03). |
| B6 | One feature branch with commits per milestone; milestone progress is reported in the pull request. | Single working branch available to the build agent. |

## Spike S1: rendering and playback

**Result: alphaTab works; we generate alphaTex text** (not the score model API).

- A two-track alphaTex document (rhythm with a chord name, lead) renders as tablature and plays with a moving cursor in Chromium, using the locally bundled SONiVOX soundfont. Verified with a Playwright script (player position advances after `play()`).
- alphaTex is plain text, so the renderer (`src/render/alphatex.ts`) is a **pure** function that can be unit-tested in Node by parsing its output with `alphaTab.importer.ScoreLoader.loadAlphaTex` and checking the resulting score model. The score-model API would need many internal object constructions and is harder to test.
- Facts confirmed by the spike (alphaTab 1.9.0):
  - alphaTex string 1 is the highest-pitched string; `\tuning` lists strings high to low.
  - With `\capo N`, played pitch = open string + capo + written fret. We therefore write frets **relative to the capo** (standard tab convention) while the internal model keeps absolute frets (`pitch = tuning[s] + fret`, `fret >= capo`).
  - Ties (`-.string`), ghost notes (`{g}`), chord names without diagrams (`{ch "Am"}`), triplets (`{tu 3}`), tempo changes as beat effects (`{tempo 140}`) and per-bar time-signature changes (`\ts (3 4)`) all parse correctly.
  - A beat has a single duration, so notes in one beat share a length. Tab shows attacks; a note that rings longer than the gap to the next event is shown with the gap's length. Raw durations are kept in the model.

## Spike S2: licenses and capabilities

All dependencies are free for this use. The project license is GPL-3.0 (from the repository's `LICENSE`).

| Dependency | Version | License | Use | Notes |
|------------|---------|---------|-----|-------|
| `@coderline/alphatab` | 1.9.0 | MPL-2.0 | Rendering, playback, Guitar Pro 7 export | MPL-2.0 is file-level copyleft and compatible with GPL-3.0 when used unmodified as a library. Capabilities verified: renders tab and notation, plays with cursor, imports Guitar Pro 3-7 / MusicXML / alphaTex, **exports Guitar Pro 7 (`Gp7Exporter`)**, so the optional `.gp` export is allowed. |
| `@coderline/alphatab-vite` | 1.9.0 | MPL-2.0 (dev) | Vite plugin: bundles alphaTab's worker/worklet, copies fonts and soundfont | |
| Bravura font (bundled with alphaTab) | | SIL OFL 1.1 | Music glyphs | |
| SONiVOX soundfont (bundled with alphaTab) | | Apache-2.0 | Offline playback | Served from our own build output, so playback works offline. |
| `midi-file` | 1.2.4 | MIT | MIDI parsing and writing | **Chosen instead of `@tonejs/midi`** (MIT, the roadmap's candidate). `@tonejs/midi` hides raw note-on/note-off pairing, and the roadmap requires explicit handling of running notes, same-pitch overlaps and zero-length notes. `midi-file` is the low-level library `@tonejs/midi` itself uses. |
| `ml-matrix` | 6.15.1 | MIT | SVD for the experimental denoise filter | |
| `vite` | 7.3.8 | MIT (dev) | Build | |
| `vitest` | 3.2.7 | MIT (dev) | Unit tests | |
| `@playwright/test` | 1.63.0 | Apache-2.0 (dev) | End-to-end tests | |
| `typescript` | 5.9 | Apache-2.0 (dev) | | |
| `tsx` | 4 | MIT (dev) | Running scripts | |
| `fake-indexeddb` | 6 | Apache-2.0 (dev) | IndexedDB in unit tests | |

Export writers: plain-text ASCII tab and MusicXML are written by our own code; PDF uses the browser's print dialog; Guitar Pro uses alphaTab's `Gp7Exporter`.

## Module decisions

| # | Decision | Why |
|---|----------|-----|
| A1 | Zero-length notes are kept in the model with `removedBy: 'zero_length'` rather than dropped. | "Nothing is deleted from the model." |
| A2 | Overlapping same-pitch notes: a new note-on closes the open note of the same pitch and channel (re-attack). Note-offs close the oldest open note (FIFO). Running notes are closed at the track's last event. | Simplest unambiguous rule. |
| A3 | Synthetic fixtures are written at four noise levels: `clean`, `low` (15 ms), `medium` (25 ms), `high` (40 ms jitter), with spurious notes, octave errors, dropped notes and velocity jitter scaled per level. Rhythm strums include a 6 ms-per-string spread, which is part of the "true" performance, not noise. | Section 7B. |
| A4 | Onset clustering chain-links notes within `clusterWindowMs` (50 ms) of the previous note, caps a cluster at `maxClusterSpanWindows` windows, then re-joins neighbouring fragments when one is a chord and they share no pitch. | A plain 50 ms window from the first note splits strums when each note carries up to ±40 ms jitter on top of strum spread. |
| A5 | Grid choice per bar (straight vs triplet) uses snap error with `tripletBias` 0.8 plus a dynamic program with a switch penalty (`gridSwitchPenaltyBeats`), so one noisy bar does not flip the feel. | With ±40 ms jitter, single bars of a shuffle were chosen as straight. Result: 100% of notes on their true grid position on all fixtures and noise levels. |
| A6 | Fingering positions use absolute frets; tab output writes frets relative to the capo. Events with more notes than strings drop inner voices first (kept in the model with `no_string_available`). Spans beyond the profile limit are infeasible unless no candidate fits, in which case the event is placed with a large penalty and reported as over-span. | Roadmap 5.11; "playable" is decided later by the feasibility checks. |
| A7 | A long gap (2 beats or more) between events scales the hand-shift cost by 0.25. | The hand has time to move during rests. |
| A8 | Rendering: each beat lasts until the next event or until its longest note ends (then rests). Notes ringing past a split point (chord change, tempo change, bar line) continue as tied notes. | A beat has one duration in alphaTab. |
| A9 | Key detection weights the lowest note of each onset (bass) and notes in the first and last 4 beats extra (`bassWeight`, `edgeWeight` in `config/key.json`). | Plain Krumhansl-Schmuckler picked the relative minor (E minor for a G major song). Bass and cadence weighting fixes it on every fixture and noise level. |
| A10 | Chord emission = cosine similarity between a compressed chroma (`chromaCompression` 0.5) and the chord template, plus a bass-root bonus and small per-quality priors (power chord `5` gets -0.05). Notes at or above `highRegisterPitch` count half. Viterbi smoothing with `changePenalty`. | Doubled strings in open shapes made `Em` read as `E5`; compression and the prior fix it without breaking real power chords. Results in `docs/benchmarks.md`. |
| A11 | Chords are first recognized on the whole track (M2). After separation (M3) the rhythm part's chords are shown. | The rhythm part is the cleaner harmonic signal once it exists. |
| A12 | Custom tunings are typed as note names, lowest string first (e.g. `E2 A2 D3 G3 B3 E4`), 4 to 12 strings. Changing the string count picks a preset with that many strings, or extends/trims the current tuning in fourths. | Simplest input that covers every tuning. |
| A13 | Separation features (all 0..1, higher = more lead-like): **polyphony** = 1 − (other notes in the same event + 0.5 × nearby or overlapping notes of other small events) / 5; **register** = pitch percentile; **regularity** = 1 − share of other bars containing the same (position, chord-or-pitch-class) key; **articulation** = 0.6 × duration (up to 2 beats) + 0.4 × velocity deviation; **continuity** = stream length / 8; **intervalShape** = 0 for low power-chord shapes, 1 for third/sixth double-stops inside a stream, else 0.5. | Roadmap 5.7, simplest measurable versions. |
| A14 | Voice streams link notes ≤ 4 semitones apart with a gap < 1 beat, one note per event per stream. Chord-event notes never start a stream, except a **detached top note** (≥ 5 semitones above the rest of its chord, `topVoiceGap`), which counts as its own voice (polyphony scaled by `detachedPolyphonyFactor`). | Without this, a lead line that always lands on strum attacks (power-chord eighths) could never form a stream and was all labelled rhythm (lead F1 0.0 on `rock-a-minor`). |
| A15 | Stream labels: per-note pLead blended 70/30 with the stream mean after ±1 beat smoothing, then hysteresis (label runs shorter than 1 beat take the neighbour's label). Notes of power-chord shapes are always rhythm; other 3+ note chord events are rhythm unless their stream's mean pLead ≥ 0.75. | Roadmap 5.7 stream and hysteresis rules. |
| A16 | Initial weights (`hand-2`) were picked by a coarse manual sweep on the synthetic medium-noise fixtures. They lean heavily on **register** (8.0), because synthetic lead lines sit above the chords. Real Suno material may not, so expect M5 tuning on real feedback to change them. | Roadmap open question: which features matter on Suno MIDI is unknown until real pairs exist. |
| A17 | Separation baseline recorded in `docs/separation-baseline.json` (aggregate mean macro F1 over all synthetic fixtures; 0.962 for `hand-2`). A unit test fails if the aggregate drops; to accept a drop, rerun `npx tsx scripts/record-baseline.ts` and note why here. | Roadmap 5.7 acceptance. |
| A18 | Sections come from a bar self-similarity matrix (chroma + 16-slot onset profile) and a checkerboard novelty curve (kernel 4 bars, peaks ≥ 25% of max, sections ≥ 2 bars); fallback is fixed 4-bar sections. | Roadmap 5.7. |
| A19 | Playback modes: the score always contains three tracks (Rhythm, Lead, Original). alphaTab's MIDI covers every track, so modes just mute/unmute tracks; "Original" also switches the visible staff to the unseparated notes in standard notation. Rhythm plays as steel acoustic (GM 25), lead as overdriven guitar (GM 29) so the parts are easy to tell apart. | Roadmap 5.13. |
| A20 | Removed notes can be shown ghosted (toggle). They are drawn in the part of their nearest kept note, on a free string. Clicking a removed note offers "Restore". | Roadmap 5.3 and 5.12. |
| A21 | Lead-part fingering gets no open-string bonus and treats open strings as hand position 0. | With the bonus, lead lines jumped between open strings and fret 15. |
| A22 | Stage-2 filters return removals only; the pipeline marks them `repetition_outlier` / `svd_low_energy`. Both are **off by default**. On the synthetic corpus SVD removes more spurious notes than self-similarity (62% vs 54% on the rhythm part) but loses more real notes (1.3% vs 0.2%), so neither is enabled until real Suno pairs show a clear winner (roadmap D3). Results in `docs/benchmarks.md`. | Roadmap 5.8. |
| A23 | Simplification runs per flagged bar: each pass applies the next rule in the preset's list (ornaments, off-beat pickups, voicing, passing tones, octave transposition) only to bars that still fail the checks. Once a bar has had every rule, last-resort fixes remove inner voices (span/fingers), reduce to bass/top (fast shifts) or thin every other attack (density). Anything still failing is reported as unresolvable and shaded red. | "Simplification applied until all feasibility checks pass", least important first. |
| A24 | Protected from simplification: notes on downbeats and section starts, and the bass of every chord-change attack in the rhythm part. Re-anchoring additionally restores a root note removed by simplification at each chord change and section start. Notes removed by cleanup filters are never restored by re-anchoring. | Roadmap 5.9 "always preserved: chord changes and root or bass motion". |
| A25 | Density slider and per-section budgets keep the given fraction of non-protected notes, removing the least important first (importance: downbeat, on-beat, chord tone, duration, velocity, bass/top voice). | Simplest form of "per-section difficulty budget". |
| A26 | Feasibility: fingers = fretted notes, with all notes at the lowest fretted fret counted as one barre finger. Hand position = lowest fretted fret; a shift is needed only when new notes fall outside [position, position + max span], and must take ≥ `minShiftMsPerFret` per fret. Picking: single-note attacks and strums (3+ notes) per 1-second window against the profile limits (`maxStrumsPerSec` added to the profiles). | Roadmap 5.9. |
| A27 | Movable barre shapes get half the open-shape bonus (`barreShapeFactor`). | With equal bonuses, an upper-string D triad after an open D bass was placed as an E-shape barre at fret 10. |
