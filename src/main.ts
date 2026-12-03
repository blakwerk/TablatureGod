// M0 placeholder: spike S1 (two-track alphaTex render + playback). Replaced by the real UI in M1.
import * as alphaTab from '@coderline/alphatab';

const app = document.getElementById('app')!;
app.innerHTML = `<h1 style="font-family:sans-serif">Tab Forge</h1><p style="font-family:sans-serif">Spike S1: two-track tab with playback.</p><button id="play">Play / pause</button><div id="at"></div>`;
const api = new alphaTab.AlphaTabApi(document.getElementById('at')!, {
  core: { fontDirectory: `${import.meta.env.BASE_URL}font/` },
  player: { enablePlayer: true, soundFont: `${import.meta.env.BASE_URL}soundfont/sonivox.sf2` },
} as never);
const tex = `\\tempo 120
.
\\track "Rhythm"
\\staff {tabs}
\\tuning (E4 B3 G3 D3 A2 E2)
(0.1 1.2 0.3 2.4 3.5).4 {ch "C"} (0.1 1.2 0.3 2.4 3.5).4 (0.1 1.2 0.3 2.4 3.5).4 (0.1 1.2 0.3 2.4 3.5).4 | (0.1 1.2 0.3 2.4 3.5).1
\\track "Lead"
\\staff {tabs}
\\tuning (E4 B3 G3 D3 A2 E2)
5.1.4 7.1.4 8.1.4 7.1.4 | 5.1.1
`;
api.tex(tex, [0, 1]);
document.getElementById('play')!.addEventListener('click', () => api.playPause());
(window as unknown as { tfApi: unknown }).tfApi = api;
