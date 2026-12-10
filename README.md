# Tab Forge

Tab Forge turns a MIDI guitar track (for example, a Suno stem converted to MIDI) into playable tablature. It cleans up the MIDI, splits it into a **rhythm** part with chord names and a **lead** part, places every note on the fretboard, and plays it back with a moving cursor. It runs entirely in the browser: no server, no account, and nothing leaves your computer.

## Using it

1. **Open a MIDI file** with the *Open MIDI* button, or drop it anywhere on the page. If the file has several tracks with notes, pick the ones to merge into the guitar part. *Samples…* loads a built-in synthetic song.
2. **Read the tab.** The page shows two aligned tabs, Rhythm and Lead. Chord names sit above the rhythm part. Bars shaded yellow are ones where the rhythm/lead split is unsure. Bars shaded red are still hard to play after simplification.
3. **Listen.** *Play* starts playback with a cursor. *Both*, *Rhythm* and *Lead* choose what you hear. *Original* plays and shows the unseparated MIDI. Drag across bars to select them, then press *Loop* to repeat them. *Tempo* slows playback down without changing pitch.
4. **Hover over a note** to see its part, the app's confidence and the reasons behind it. **Click a note** to move it, or its whole line, to the other part, or to restore a note the cleanup removed. **Drag a note** from the Rhythm staff to the Lead staff (or back) to move it. To move several at once, shift-click notes, double-click a note to pick its whole chord, or hold Shift and drag a box around them, then drag any picked note to the other staff. With notes picked, R and L move them by keyboard and Esc clears the pick. On touch screens, tap a note and use its menu.
5. **Adjust in the sidebar:**
   - *Rhythm / lead split*: confidence per section, moving a range of bars (optionally only notes above a pitch) to one part, and showing removed notes as ghost notes.
   - *Feedback*: thumbs up or down per section and per part, *A/B* listening for unsure sections, *Label lines by ear…*, and export or import of your feedback.
   - *Playability*:
     - Simplification preset: *Full*, *Playable* or *Bare bones*.
     - Skill profile, which sets the maximum stretch and speed.
     - Note density, overall and per section.
     - A list of passages that are still too hard.
   - *Instrument*: string count (4 to 12), tuning (a preset, or note names like `D2 A2 D3 G3 B3 E4`), capo and number of frets.
   - *Key & chords*: the three most likely keys, or a key you set yourself.
   - *Cleanup*: toggles for the noise filters and the rhythm grid.
6. **Export** from the top bar:
   - *Text tab* (`.txt`)
   - *MusicXML* (`.musicxml`, opens in MuseScore)
   - *Guitar Pro 7* (`.gp`, opens in Guitar Pro 7 or later and in alphaTab-based viewers)
   - *Print or save as PDF*

Your note moves, restored notes and votes are kept in this browser (IndexedDB) and come back when you open the same file again.

### Feedback and tuning

The split between rhythm and lead is a weighted score of six features per note: polyphony, register, regularity, articulation, continuity and interval shape. The weights live in `config/separation-weights.json`. Your corrections, votes, A/B picks and listening labels are training data for those weights:

1. Use the app on real songs and correct or vote where it gets the split wrong.
2. *Feedback → Export feedback* saves a JSON file.
3. Run `npm run tune -- path/to/tabforge-feedback.json`. This writes **proposed** weights to `config/separation-weights.proposed.json` and a report with before/after scores to `docs/tuning-report.md`. It never changes the live weights.
4. If the report shows an improvement, copy the proposed weights over `config/separation-weights.json`, run `npm test`, and note the change in `docs/decisions.md`.

## Free-tools policy

Tab Forge uses only free, open-source software, and every dependency is listed with its license in [`docs/decisions.md`](docs/decisions.md) (section "Spike S2"). The main runtime pieces are:

- alphaTab (MPL-2.0) for rendering, playback and Guitar Pro export
- the Bravura font (SIL OFL)
- the SONiVOX soundfont (Apache-2.0)
- midi-file (MIT)
- ml-matrix (MIT)

Everything runs client-side. The soundfont and fonts are served from the site itself, so playback works offline. New dependencies must be free and must be added to that table. The project itself is GPL-3.0 (see `LICENSE`).

## Development

Requires Node 22.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server with hot reload |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | End-to-end tests (Playwright; builds first) |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Production build into `dist/` |
| `npm run fixtures` | Regenerate the synthetic MIDI fixtures, samples and simulated feedback (deterministic) |
| `npm run benchmark` | Chord, key, separation and denoise benchmarks into `docs/benchmarks.md` |
| `npm run tune -- feedback.json …` | Propose new separation weights from feedback (see above) |

Layout:

- `src/parser`, `src/analysis`, `src/fingering`, `src/render`, `src/feedback`: pure, deterministic TypeScript, with no DOM access.
  - `src/analysis` covers denoise, quantize, key, chords, separation, simplification and feasibility.
  - `src/render` holds the alphaTex, MusicXML and ASCII writers.
  - `src/feedback` holds feedback records, storage, A/B splits and tuning.
- `src/workers`: the analysis pipeline runs in a Web Worker.
- `src/ui`, `src/playback`: browser code (no framework).
- `config/*.json`: every tunable threshold and weight.
- `tests/unit`, `tests/e2e`: tests. `tests/fixtures`: synthetic MIDI with ground truth, labelled pairs and simulated feedback.
- `docs/decisions.md`: every design decision, with its reason.

### Real Suno data

So far everything is tested on **synthetic** fixtures. To add real material:

- **Labelled pairs:** put a rhythm-only and a lead-only MIDI of the same song in `tests/fixtures/pairs/<name>/rhythm.mid` and `lead.mid`, then run `npx tsx scripts/merge-labelled-pair.ts`. The pair is then scored by the tests, the benchmark and the tuning script.
- **Real songs for spot checks:** put them in `tests/fixtures/real/`.

## Deploying to GitHub Pages

Pushing to `main` runs `.github/workflows/pages.yml`, which tests, builds and publishes the site. One-time setup: in the repository's **Settings > Pages**, set **Source** to **GitHub Actions**. The site is then at `https://<user>.github.io/<repository>/`.
