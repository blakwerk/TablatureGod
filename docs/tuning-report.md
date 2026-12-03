# Separation weight tuning report

Run 2026-12-03. Live weights `hand-2` were **not** changed. Proposed weights: `config/separation-weights.proposed.json` (version `tuned-2026-12-03`).

Feedback files: `tests/fixtures/feedback/simulated.json`; 97 records.

## Result

Mean macro F1 over the labelled songs: **96.1% → 96.2%** (+0.01 points).

The proposed weights score about the same on the labelled songs. Adopting them is optional.

On the feedback labels themselves (in-sample, so optimistic): accuracy 91.2% → 91.6%, log loss 0.204 → 0.196.

Step toward the fitted weights: **0.1 → 96.2%**, 0.25 → 96.1%, 0.5 → 95.6%, 1 → 93.1%. The fit is per note, but the app labels whole lines, so the step that scores best end to end is proposed.

## Samples

| Source | Notes | Weight each |
| --- | ---: | ---: |
| correction | 45 | 1 |
| listen | 0 | 1 |
| goodVote | 2606 | 0.3 |
| ab | 0 | 0.5 |
| fixture | 7412 | 0.2 |
| pair | 539 | 0.5 |

Corrections and listening labels count as per-note truth; good votes and A/B picks are weak labels; bad votes are not used as labels.

## Weights

| Feature | Live | Proposed |
| --- | ---: | ---: |
| polyphony | 3.5 | 3.484 |
| register | 8 | 8.009 |
| regularity | 1.4 | 1.387 |
| articulation | 1.9 | 1.91 |
| continuity | 1 | 0.997 |
| intervalShape | 2.2 | 2.213 |
| bias | -11.2 | -11.315 |

## Per song (macro F1)

| Song | Live | Proposed |
| --- | ---: | ---: |
| pop-g-major.clean | 95.0% | 95.0% |
| pop-g-major.low | 95.0% | 95.0% |
| pop-g-major.medium | 93.6% | 93.6% |
| pop-g-major.high | 91.3% | 91.3% |
| rock-a-minor.clean | 96.5% | 96.5% |
| rock-a-minor.low | 96.4% | 96.4% |
| rock-a-minor.medium | 98.5% | 98.5% |
| rock-a-minor.high | 93.5% | 93.5% |
| waltz-d-major.clean | 95.7% | 95.7% |
| waltz-d-major.low | 94.9% | 94.8% |
| waltz-d-major.medium | 93.8% | 93.8% |
| waltz-d-major.high | 88.4% | 87.3% |
| ballad-e-minor-changes.clean | 97.2% | 97.2% |
| ballad-e-minor-changes.low | 96.5% | 96.5% |
| ballad-e-minor-changes.medium | 96.4% | 96.4% |
| ballad-e-minor-changes.high | 96.3% | 96.3% |
| arpeggio-c-major.clean | 99.3% | 99.3% |
| arpeggio-c-major.low | 98.7% | 98.7% |
| arpeggio-c-major.medium | 97.9% | 99.3% |
| arpeggio-c-major.high | 97.8% | 97.8% |
| shuffle-e-major.clean | 99.5% | 99.5% |
| shuffle-e-major.low | 99.5% | 99.5% |
| shuffle-e-major.medium | 98.9% | 98.9% |
| shuffle-e-major.high | 98.3% | 98.3% |
| pair:synthetic-pop-g-major | 95.0% | 95.0% |
