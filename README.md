# Tab Forge

Tab Forge turns MIDI guitar tracks (for example, Suno stem-to-MIDI conversions) into playable on-screen tablature, split into a **rhythm** part with chord names and a **lead** part, with playback.

Work in progress, built milestone by milestone from the roadmap. See `docs/decisions.md` for decisions made along the way.

## Commands

- `npm run dev`: start the dev server
- `npm test`: run unit tests (Vitest)
- `npm run test:e2e`: run end-to-end tests (Playwright)
- `npm run fixtures`: regenerate synthetic fixtures
- `npm run tune`: run the weight-tuning script on exported feedback
- `npm run build`: production build into `dist/`

## Deploying to GitHub Pages

Pushing to `main` runs `.github/workflows/pages.yml`, which tests, builds and publishes the site. One-time setup: in the repository's **Settings > Pages**, set **Source** to **GitHub Actions**.
