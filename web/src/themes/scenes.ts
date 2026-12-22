import { Draw } from './sceneDraw';
import type { SceneId } from './scenicThemes';

/**
 * The drawing behind the library for each scenic theme. This file is loaded only once someone
 * chooses such a theme or opens the theme picker; after that, the chosen scene is kept on the
 * device (themeScene.ts), so starting Folio doesn't need it.
 */
interface Scene {
  /** How far down the drawing its horizon is, in percent: the strip the library's header shows. */
  horizon: number;
  draw: (d: Draw) => Draw;
}

const petals = ['#f7b6cc', '#f394b4', '#fbd3df'];
const autumnLeaves = ['#e0702a', '#c8452a', '#eaa53a', '#a8361f'];

export const SCENES: Record<SceneId, Scene> = {
  // ── Sky & Space ───────────────────────────────────────────────────────────
  aurora: {
    horizon: 60,
    draw: (d) =>
      d
        .sky('0 #020a1c, 55 #06263a, 100 #0a3a48')
        .stars(170, '#dff6ff', 620)
        .aurora(430, 380, '#36e29a', 0.62)
        .aurora(520, 300, '#3fd0c8', 0.42, 1.9)
        .aurora(340, 260, '#9a6cf0', 0.36, 3.6)
        .peaks(720, 210, '#0b2f40', '#a9d9de')
        .hill(790, 26, 0.6, '#0a2533')
        .pines(850, 34, 120, '#061a26')
        .hill(900, 18, 2.4, '#0d3040'),
  },
  galaxy: {
    horizon: 46,
    draw: (d) => {
      d.sky('0 #0a0420, 50 #1b0b40, 100 #0c0626').stars(280, '#efe6ff', 1000, 12);
      d.raw('<g transform="rotate(-24 800 520)">')
        .glow(800, 520, 760, '#7a3ff0', 0.55, 250)
        .glow(800, 520, 520, '#e36ad8', 0.5, 150)
        .glow(800, 520, 250, '#ffe9c9', 0.95, 82);
      let arms = '';
      for (let i = 0; i < 420; i++) {
        const t = d.rnd(0.12, 1) * 9;
        const r = 34 + t * 74;
        const a = t * 0.82 + (i % 2) * Math.PI + d.rnd(-0.28, 0.28);
        arms += `M${Math.round(800 + Math.cos(a) * r)} ${Math.round(520 + Math.sin(a) * r * 0.34)}h0`;
      }
      return d.line(arms, '#f3dcff', 3.4, 0.75).raw('</g>').dot(1290, 210, 54, '#b36a4a').line('M1200 236Q1290 262 1380 180', '#f0c9a0', 9, 0.8).dot(260, 800, 32, '#4fb6c8');
    },
  },
  stargazer: {
    horizon: 74,
    draw: (d) =>
      d
        .sky('0 #050c24, 60 #12275a, 100 #2a3d74')
        .glow(560, 330, 700, '#8fa4ff', 0.24, 160)
        .stars(320, '#fff6d8', 780, 14)
        .line('M250 190L340 250L430 230L520 300L500 410L620 440L640 330L520 300', '#fcd34d', 1.8, 0.55)
        .line('M1080 170L1180 130L1290 200L1240 310L1120 290L1080 170', '#fcd34d', 1.8, 0.55)
        .line('M1000 90L860 170', '#ffffff', 4, 0.9)
        .line('M250 190h0M340 250h0M430 230h0M520 300h0M500 410h0M620 440h0M640 330h0M1080 170h0M1180 130h0M1290 200h0M1240 310h0M1120 290h0', '#fff3c4', 9)
        .hill(830, 44, 0.4, '#0b1737')
        .at(980, 812, 1.15, (g) =>
          g.line('M0 -80L-36 0M0 -80L34 0M0 -80V0', '#050a1c', 7).raw('<g transform="translate(0 -88) rotate(-32)"><rect x="-58" y="-13" width="100" height="26" rx="5" fill="#d9a93a"/><rect x="40" y="-18" width="46" height="36" rx="5" fill="#f4cf6a"/><rect x="-78" y="-8" width="24" height="16" rx="4" fill="#8f6c22"/></g>'),
        )
        .hill(890, 30, 2.6, '#060e26'),
  },
  nebula: {
    horizon: 45,
    draw: (d) =>
      d
        .sky('0 #14041a, 50 #2a0c33, 100 #0d1030')
        .glow(520, 420, 620, '#f04fa0', 0.6, 380)
        .glow(1040, 560, 640, '#24b5c4', 0.5, 360)
        .glow(820, 300, 420, '#a45cff', 0.55, 300)
        .glow(700, 660, 380, '#ff9a5a', 0.4, 220)
        .glow(1240, 300, 300, '#f472b6', 0.45, 240)
        .stars(320, '#fff0fb', 1000, 16)
        .sparkle(640, 400, 34, '#ffffff')
        .sparkle(1080, 520, 24, '#e6fbff'),
  },
  'full-moon': {
    horizon: 70,
    draw: (d) =>
      d
        .sky('0 #0d1726, 55 #27405f, 100 #5f7b99')
        .stars(110, '#e8f0ff', 460, 4)
        .moon(960, 330, 150, '#eef3fb', '#a7b7cf')
        .cloud(700, 420, 1.5, '#9db1cb', 0.35)
        .cloud(1260, 460, 1.8, '#9db1cb', 0.3)
        .birds(820, 300, 5, '#101a28', 1.1)
        .hill(700, 60, 0.8, '#2f4866')
        .hill(790, 50, 2.6, '#1c304a')
        .tree(640, 830, 0.9, '#0d1828', '#0d1828')
        .hill(860, 34, 4.4, '#0d1828'),
  },
  sunrise: {
    horizon: 66,
    draw: (d) =>
      d
        .sky('0 #ffd9cf, 40 #ffc6a3, 68 #ffe3a8, 100 #ffeccf')
        .sun(800, 640, 120, '#fff4cf', '#ffb35c')
        .cloud(380, 300, 1.7, '#fff3ea', 0.85)
        .cloud(1180, 230, 1.4, '#fff3ea', 0.8)
        .cloud(860, 380, 1, '#ffe4d6', 0.9)
        .birds(1000, 420, 6, '#a8574a')
        .hill(690, 44, 1.4, '#f3a58c')
        .hill(770, 48, 3.3, '#dd8078')
        .hill(860, 40, 5.1, '#b95f68'),
  },
  sunset: {
    horizon: 62,
    draw: (d) =>
      d
        .sky('0 #2a0f3a, 32 #7a1f4e, 52 #d8452f, 66 #ff9a3c, 100 #ffc45e')
        .stars(50, '#ffe6d8', 260, 2)
        .sun(800, 640, 128, '#ffe08a', '#ffb04a')
        .cloud(420, 430, 2, '#8f2a4c', 0.55)
        .cloud(1230, 360, 1.7, '#a63a45', 0.5)
        .water(662, d.fade('0 #e0603a, 35 #8f2b48, 100 #2c0f2c'), '#ffd28a', 0.6, 100)
        .rect(690, 668, 220, 5, '#ffe7a8', 2, 0.8)
        .rect(720, 692, 160, 5, '#ffe7a8', 2, 0.7)
        .rect(744, 724, 112, 5, '#ffe7a8', 2, 0.6)
        .palm(420, 960, 2, '#1c0818')
        .palm(1180, 980, 2.3, '#1c0818', true)
        .hill(975, 16, 1, '#1c0818'),
  },
  daydream: {
    horizon: 56,
    draw: (d) =>
      d
        .sky('0 #8ecbf4, 60 #c5e6fb, 100 #eef9ff')
        .sun(1160, 190, 80, '#fff6cf', '#fff1b0')
        .raw('<g fill="none" stroke-width="17" opacity=".55"><path d="M140 900A640 640 0 0 1 1420 900" stroke="#f79aa8"/><path d="M157 900A623 623 0 0 1 1403 900" stroke="#fbc98a"/><path d="M174 900A606 606 0 0 1 1386 900" stroke="#fbeea0"/><path d="M191 900A589 589 0 0 1 1369 900" stroke="#a9e2ae"/><path d="M208 900A572 572 0 0 1 1352 900" stroke="#9cc4f4"/></g>')
        .cloud(300, 330, 1.8, '#ffffff', 0.95)
        .cloud(850, 250, 1.3, '#ffffff', 0.85)
        .cloud(1300, 470, 1.9, '#ffffff', 0.95)
        .cloud(640, 540, 1.4, '#ffffff', 0.9)
        .cloud(180, 830, 3.2, '#ffffff')
        .cloud(620, 880, 3.6, '#ffffff')
        .cloud(1080, 850, 3.3, '#ffffff')
        .cloud(1480, 890, 3.4, '#ffffff')
        .rect(0, 815, 1600, 185, '#ffffff'),
  },

  // ── Nature & Seasons ──────────────────────────────────────────────────────
  alpine: {
    horizon: 52,
    draw: (d) =>
      d
        .sky('0 #a9d8ee, 60 #dff1f6, 100 #f4fafa')
        .cloud(300, 260, 1.5, '#ffffff', 0.9)
        .cloud(1180, 200, 1.2, '#ffffff', 0.85)
        .peaks(690, 260, '#a3bfcd', '#ffffff', 330)
        .peaks(760, 300, '#6f94a8', '#ffffff', 420)
        .hill(780, 30, 1.2, '#5b9079')
        .pines(850, 30, 130, '#2f6a58')
        .hill(870, 24, 3.4, '#417d5f')
        .pines(970, 20, 150, '#1f5246'),
  },
  meadow: {
    horizon: 62,
    draw: (d) =>
      d
        .sky('0 #bfe6f7, 60 #eef8ea, 100 #f7fbe8')
        .sun(1180, 200, 74, '#fff3b8', '#fff0a0')
        .cloud(420, 240, 1.5, '#ffffff', 0.95)
        .cloud(900, 330, 1.1, '#ffffff', 0.9)
        .hill(650, 44, 0.9, '#c0dd9c')
        .hill(730, 46, 2.8, '#9dcb78')
        .tree(560, 755, 1, '#6fae58', '#7a5a3a')
        .tree(1090, 730, 0.8, '#7ab860', '#7a5a3a')
        .hill(810, 36, 4.7, '#7fb95c')
        .grass(1000, 240, 90, '#5c9a42')
        .flowers(800, 975, 110, ['#e8493e', '#ffffff', '#f6c431', '#ee7fae'], '#5a3a1a'),
  },
  autumn: {
    horizon: 66,
    draw: (d) => {
      d.sky('0 #3a1f1c, 45 #8a4326, 75 #d98a42, 100 #e8ad62').sun(900, 560, 90, '#ffdf9a', '#ffb75a').hill(690, 40, 0.8, '#7c3a22');
      for (let i = 0; i < 17; i++) d.tree(i * 100 + d.rnd(-20, 20), 760 + d.rnd(-14, 14), d.rnd(0.85, 1.25), ['#b84a22', '#d9822b', '#96301c', '#c9952e'][i % 4], '#2c1712');
      d.hill(790, 20, 2.6, '#4a2418');
      for (let i = 0; i < 9; i++) d.tree(i * 200 + d.rnd(0, 60), 930 + d.rnd(-10, 10), d.rnd(1.6, 2.1), ['#7a2816', '#a34a1c', '#6a2a14'][i % 3], '#1c0e0b');
      return d.hill(935, 14, 1.2, '#2a1510').leaves(130, autumnLeaves, 330, 1000, 11);
    },
  },
  rainforest: {
    horizon: 40,
    draw: (d) => {
      d.sky('0 #04160f, 45 #0f4a34, 80 #2a7c54, 100 #14563a').glow(800, 200, 620, '#b8f59a', 0.34, 520);
      for (const [x, w] of [[180, 44], [470, 30], [760, 38], [1040, 28], [1330, 46]]) d.rect(x, 0, w, 1000, '#0a2b1f', 0, 0.85);
      for (let i = 0; i < 9; i++) d.line(`M${100 + i * 180} 0Q${140 + i * 180} ${d.rnd(200, 420)} ${70 + i * 180} ${d.rnd(420, 640)}`, '#0d3827', 6);
      const frond = (x: number, y: number, s: number, c: string, turn: number) =>
        d.raw(`<g transform="translate(${x} ${y}) rotate(${turn}) scale(${s})">`).path('M0 0Q60 -70 170 -60Q230 -50 260 -10Q200 10 150 14Q60 24 0 0Z', c).line('M0 0Q120 -30 256 -10', '#06281a', 3, 0.6).raw('</g>');
      const greens = ['#1f6b45', '#2f8a54', '#175238', '#49a765'];
      for (let i = 0; i < 26; i++) frond(d.rnd(-60, 1600), d.rnd(780, 1000), d.rnd(0.7, 1.4), greens[i % 4], d.rnd(-150, -30));
      for (let i = 0; i < 16; i++) frond(d.rnd(-60, 1600), d.rnd(-60, 60), d.rnd(0.7, 1.3), greens[(i + 1) % 4], d.rnd(30, 150));
      return d.at(1120, 430, 0.9, (b) =>
        b.path('M0 0Q-30 -50 10 -76Q44 -84 50 -52Q52 -20 20 30L-6 110L-20 108L-8 40Z', '#e2402f').path('M8 -44Q-34 0 -14 70Q18 30 30 -20Z', '#2f79d8').path('M46 -62Q72 -52 58 -30Q52 -42 44 -44Z', '#f6c13a').dot(34, -62, 4, '#0a1a12'),
      );
    },
  },
  blossom: {
    horizon: 70,
    draw: (d) => {
      d.sky('0 #fde3ea, 55 #fff3f2, 100 #fdeee6').dot(1080, 300, 120, '#fbc9c9', 0.75).peaks(720, 230, '#d7cde0', '#ffffff', 640).hill(780, 26, 1, '#dcc3cf').hill(850, 24, 3, '#c9a6b8');
      const bough = (path: string, w: number) => d.line(path, '#6a4648', w);
      bough('M-20 330Q200 300 380 190Q470 140 620 150', 22);
      bough('M230 280Q330 330 450 320M400 180Q460 90 560 60', 11);
      bough('M1620 560Q1430 560 1300 470Q1220 420 1130 430', 18);
      bough('M1400 530Q1330 600 1230 610', 9);
      for (const [cx, cy, spread, n] of [[330, 250, 230, 60], [540, 110, 130, 34], [1330, 510, 210, 56], [100, 320, 130, 26]])
        for (let i = 0; i < n; i++) d.dot(cx + d.rnd(-spread, spread), cy + d.rnd(-62, 62), d.rnd(12, 27), petals[i % 3], 0.92);
      return d.leaves(90, petals, 200, 1000, 9);
    },
  },
  snowfall: {
    horizon: 66,
    draw: (d) =>
      d
        .sky('0 #cfe0f0, 60 #e9f1f8, 100 #ffffff')
        .peaks(700, 200, '#c0d2e2', '#ffffff', 320)
        .hill(740, 34, 0.7, '#dce8f2')
        .pines(790, 32, 120, '#8fb0c4')
        .hill(810, 26, 2.8, '#eaf2f8')
        .pines(900, 18, 190, '#5f8ba3')
        .hill(910, 26, 4.6, '#ffffff')
        .snow(240, '#ffffff', 9),
  },
  'polar-night': {
    horizon: 72,
    draw: (d) =>
      d
        .sky('0 #0b1636, 60 #1f3a68, 100 #41639a')
        .stars(140, '#e8f1ff', 520)
        .crescent(1140, 210, 58, '#f4eccb')
        .peaks(720, 180, '#34548a', '#c9dcf2', 300)
        .hill(780, 26, 1.1, '#6f8fbc')
        .pines(820, 26, 130, '#17305a')
        .hill(850, 22, 3, '#a9c1de')
        .glow(760, 850, 230, '#ffc766', 0.6, 130)
        .house(680, 890, 170, 88, '#5a3726', '#e6eef8', '#ffd27a')
        .pines(960, 9, 210, '#0f2347')
        .hill(925, 22, 5, '#d3e2f2')
        .snow(200, '#ffffff', 7),
  },
  dunes: {
    horizon: 58,
    draw: (d) =>
      d
        .sky('0 #f9dba6, 55 #fdeccb, 100 #fbe3b8')
        .sun(1080, 250, 88, '#fffbe6', '#ffe08a')
        .hill(620, 56, 0.3, '#f0c27c', 1)
        .hill(700, 66, 2.3, '#e5aa5f', 0.9)
        .raw('<g fill="#8c4f23">')
        .raw([[560, 700], [640, 712], [724, 720]].map(([x, y]) => `<path transform="translate(${x} ${y}) scale(.62)" d="M-34 0L-32 -48Q-34 -66 -20 -66Q-10 -92 2 -66Q14 -90 26 -64Q44 -62 48 -86Q48 -100 66 -98L72 -90L58 -88Q58 -50 40 -40L38 0H30L28 -34H-14L-18 0H-26L-24 -34L-28 0Z"/>`).join(''))
        .raw('</g>')
        .hill(800, 60, 4.3, '#d18f47', 1.1)
        .hill(900, 44, 0.9, '#b87436', 1.2),
  },
  'cactus-night': {
    horizon: 66,
    draw: (d) =>
      d
        .sky('0 #1a0b36, 45 #4a1f63, 72 #a84a6a, 100 #ee9560')
        .stars(150, '#ffeede', 520)
        .moon(520, 270, 84, '#ffe9c4', '#e2b78a')
        .path('M900 1000V640L940 600H1120L1160 660V1000ZM1290 1000V690L1320 650H1430L1460 700V1000Z', '#6b2b58')
        .hill(760, 30, 0.6, '#4d1f4c')
        .cactus(640, 850, 1.1, '#2a1138')
        .cactus(1010, 880, 1.5, '#200c2e')
        .cactus(300, 870, 1.3, '#200c2e')
        .cactus(1380, 860, 1.2, '#2a1138')
        .hill(870, 24, 2.7, '#200c2e'),
  },
  campfire: {
    horizon: 72,
    draw: (d) =>
      d
        .sky('0 #0d1024, 55 #2c2030, 100 #6a3420')
        .stars(200, '#fff0d8', 600, 8)
        .crescent(1120, 190, 46, '#f9ecc8')
        .peaks(720, 150, '#1f1a28', undefined, 280)
        .pines(800, 30, 190, '#14111a', 14)
        .hill(830, 16, 1.4, '#1c1212')
        .glow(860, 870, 420, '#ff8a2c', 0.65, 260)
        .path('M420 1000L540 760L660 1000ZM540 760L700 1000H660Z', '#8a5a34')
        .path('M505 1000L540 830L575 1000Z', '#ffce7a')
        .at(890, 930, 1.6, (g) =>
          g
            .path('M0 -120Q42 -72 40 -32Q36 4 0 4Q-36 4 -40 -32Q-38 -58 -18 -76Q-14 -58 -6 -56Q-12 -90 0 -120Z', '#ff7a24')
            .path('M4 -78Q26 -48 22 -22Q18 0 0 0Q-20 0 -22 -24Q-20 -44 -4 -54Q0 -44 4 -44Q2 -62 4 -78Z', '#ffcf4a')
            .line('M-50 10L50 -8M-50 -8L50 10', '#4a2414', 15),
        )
        .line('M1060 950H1230', '#4a2c1a', 38)
        .oval(1234, 950, 12, 19, '#8a5a34')
        .line(Array.from({ length: 26 }, () => `M${Math.round(d.rnd(770, 1020))} ${Math.round(d.rnd(430, 790))}h0`).join(''), '#ffb45a', 6, 0.8),
  },
  fireflies: {
    horizon: 70,
    draw: (d) => {
      d.sky('0 #06120e, 55 #14382a, 100 #2f6a45').glow(800, 640, 700, '#cdf07a', 0.24, 330);
      for (const [n, c, w] of [[16, '#1b4433', 26], [11, '#10301f', 40]] as const) for (let i = 0; i < n; i++) d.path(`M${(i * 1600) / n + d.rnd(0, 60)} 1000v-1000h${w}l${w * 0.5} 1000Z`, c);
      d.hill(870, 24, 1.8, '#0a2016').grass(1000, 200, 130, '#0c2a1b');
      for (let i = 0; i < 46; i++) {
        const x = d.rnd(0, 1600);
        const y = d.rnd(300, 960);
        d.dot(x, y, 15, '#e9f27a', 0.16).dot(x, y, 7, '#eef58a', 0.35).dot(x, y, 3, '#fdffd0');
      }
      return d;
    },
  },

  // ── Oceans, Lakes & Rivers ────────────────────────────────────────────────
  'deep-ocean': {
    horizon: 34,
    draw: (d) => {
      d.sky('0 #1a86b8, 30 #0b5488, 70 #052a55, 100 #02142f');
      for (const [x, w, s] of [[300, 90, 260], [620, 130, 180], [980, 100, -120], [1300, 120, -300]]) d.path(`M${x} 0h${w}L${x + w + s + 90} 900L${x + s - 90} 900Z`, d.fade('0 #bff1ff .34, 100 #bff1ff 0'));
      for (let i = 0; i < 44; i++) d.fish(560 + d.rnd(-230, 230), 330 + d.rnd(-90, 90), 0.26, '#7fd0ea', '#4aa3c8');
      for (let i = 0; i < 46; i++) d.dot(d.rnd(0, 1600), d.rnd(60, 960), d.rnd(2, 8), '#c9f3ff', 0.35);
      const jelly = (x: number, y: number, s: number, c: string) =>
        d.at(x, y, s, (j) => j.glow(0, -10, 100, c, 0.4).line('M-28 0Q-40 40 -24 80T-30 150M-8 0Q-16 50 0 90T-6 170M12 0Q22 46 8 86T16 160M30 0Q38 36 28 70T36 130', c, 3.4, 0.7).path('M-46 0Q-46 -60 0 -60Q46 -60 46 0Q34 10 23 0Q12 10 0 0Q-12 10 -23 0Q-34 10 -46 0Z', c, 0.85));
      jelly(1090, 470, 1.1, '#f19ad8');
      jelly(1330, 640, 0.8, '#a9a2ff');
      jelly(260, 620, 0.9, '#8fe6ff');
      return d.hill(930, 26, 1.4, '#031a35').grass(1000, 90, 150, '#0a3a5e');
    },
  },
  seaside: {
    horizon: 56,
    draw: (d) =>
      d
        .sky('0 #9fdcf0, 55 #e6f7fa, 100 #fdf6e2')
        .sun(1160, 190, 70, '#fff5c4', '#fff0ac')
        .cloud(420, 230, 1.6, '#ffffff', 0.95)
        .cloud(880, 170, 1.1, '#ffffff', 0.9)
        .birds(700, 330, 7, '#4b7684', 1.2)
        .water(560, d.fade('0 #57b9cf, 100 #a4e2e4'), '#ffffff', 0.7, 80)
        .sailboat(620, 610, 0.9, '#a8463a', '#ffffff', '#f5d38a')
        .sailboat(1060, 650, 1.3, '#23566b', '#ffffff', '#ee8a72', true)
        .waves(800, 26, 260, '#d5f3f1', 60)
        .waves(826, 24, 260, '#ffffff', 90)
        .waves(848, 24, 260, '#f3dfb4', 90)
        .hill(930, 14, 2, '#ead09a')
        .at(780, 960, 0.5, (g) => g.path('M0 -48L12 -14L48 -14L20 8L30 44L0 22L-30 44L-20 8L-48 -14L-12 -14Z', '#e8836a')),
  },
  'coral-reef': {
    horizon: 74,
    draw: (d) => {
      d.sky('0 #27b9c4, 45 #0f7e93, 100 #06394f');
      for (const x of [260, 640, 1010, 1340]) d.path(`M${x} 0h90L${x + 220} 820L${x - 60} 820Z`, d.fade('0 #eafff8 .28, 100 #eafff8 0'));
      const coral = (x: number, y: number, s: number, c: string) => d.at(x, y, s, (g) => g.line('M0 0V-70M0 -30Q-34 -40 -38 -86M0 -44Q34 -52 36 -104M-24 -52Q-52 -58 -56 -92M24 -66Q50 -72 56 -112M0 -70Q-10 -96 -6 -124', c, 14));
      d.hill(880, 30, 0.9, '#0a4a58');
      const colors = ['#ff7a6b', '#ffb35c', '#e86ab0', '#a77bf0', '#ffd66e'];
      for (let i = 0; i < 20; i++) coral(i * 84 + d.rnd(-20, 20), 960 + d.rnd(-30, 30), d.rnd(0.8, 1.5), colors[i % 5]);
      for (let i = 0; i < 10; i++) d.dot(i * 170 + d.rnd(0, 60), 985, d.rnd(34, 58), colors[(i + 2) % 5], 0.9);
      const swim: [number, number, number, string, string, boolean][] = [[560, 420, 1.2, '#ff8f3c', '#ffffff', false], [730, 500, 0.9, '#ff8f3c', '#ffffff', false], [1020, 360, 1.4, '#ffd84a', '#1d5a8a', true], [1180, 610, 1, '#5a8bff', '#ffe45a', true], [300, 590, 1.3, '#f36ab0', '#ffe0f0', false], [850, 660, 0.8, '#ffd84a', '#1d5a8a', false], [1360, 300, 0.9, '#ff8f3c', '#ffffff', true]];
      for (const s of swim) d.fish(...s);
      for (let i = 0; i < 40; i++) d.dot(d.rnd(0, 1600), d.rnd(60, 860), d.rnd(3, 9), '#e6fffb', 0.4);
      return d;
    },
  },
  'river-valley': {
    horizon: 56,
    draw: (d) =>
      d
        .sky('0 #bfe3ea, 60 #eef8f1, 100 #f6faee')
        .cloud(360, 230, 1.5, '#ffffff', 0.9)
        .cloud(1200, 280, 1.2, '#ffffff', 0.85)
        .peaks(640, 190, '#a9c8cc', '#ffffff', 340)
        .hill(660, 40, 0.8, '#a8d0b0')
        .hill(730, 40, 2.9, '#86bd94')
        .path('M900 690Q980 740 820 780Q560 830 700 890Q840 940 560 1000H1180Q1240 930 1010 880Q860 840 1010 790Q1110 740 930 690Z', '#5fb6cf')
        .line('M900 760Q820 790 760 812M860 880Q900 910 860 950M960 850Q1050 890 1070 930', '#e6f8fb', 4, 0.8)
        .tree(470, 800, 1.1, '#4f9468', '#6a4d35')
        .tree(600, 760, 0.7, '#5da377', '#6a4d35')
        .tree(1190, 820, 1.3, '#458a5f', '#6a4d35')
        .tree(1320, 780, 0.9, '#5da377', '#6a4d35')
        .pines(790, 7, 110, '#3b7a5a')
        .birds(780, 380, 5, '#54787a'),
  },
  'mirror-lake': {
    horizon: 50,
    draw: (d) => {
      const shore = (g: Draw) => g.path('M0 0L120 -120L230 -40L380 -210L520 -70L640 -150L800 -20L930 -170L1090 -40L1230 -230L1400 -50L1500 -120L1600 -30V0Z', '#4a3a72').path('M0 0V-40Q200 -70 400 -34T800 -36T1200 -44T1600 -36V0Z', '#2a2150').pines(2, 38, 70, '#1b1539', 3);
      d.sky('0 #2b2154, 30 #7a4a86, 55 #f0a08e, 100 #f0a08e').stars(70, '#ffeef6', 260, 3).crescent(1080, 180, 46, '#fff0dc');
      d.raw('<g transform="translate(0 540)">');
      shore(d);
      d.raw('</g>').rect(0, 540, 1600, 460, d.fade('0 #d98a90, 40 #6d4380, 100 #1c1640')).raw('<g transform="translate(0 540) scale(1 -1)" opacity=".5">');
      shore(d);
      let lines = '';
      for (let i = 0; i < 40; i++) lines += `M${Math.round(d.rnd(0, 1600))} ${Math.round(d.rnd(560, 980))}h${Math.round(d.rnd(40, 160))}`;
      return d.raw('</g>').line(lines, '#ffe0dc', 2.4, 0.3).at(760, 760, 1, (b) => b.path('M-90 0Q0 26 90 0Q70 34 0 34Q-70 34 -90 0Z', '#17112e').path('M-10 4Q-14 -44 8 -46Q26 -40 22 6Z', '#17112e').dot(8, -56, 13, '#17112e').line('M40 -30L-54 30', '#17112e', 5));
    },
  },
  lighthouse: {
    horizon: 66,
    draw: (d) =>
      d
        .sky('0 #0c1a2c, 50 #24425c, 100 #4f7285')
        .stars(50, '#e6f0f5', 300, 2)
        .cloud(360, 260, 2.4, '#16293e', 0.8)
        .cloud(800, 190, 2.8, '#1b3148', 0.7)
        .cloud(1380, 320, 2.4, '#16293e', 0.8)
        .path('M1010 395L-40 180V520Z', d.fade('0 #fde88a 0, 100 #fde88a .75', 1, 0))
        .path('M1030 395L1640 300V480Z', d.fade('0 #fde88a .7, 100 #fde88a 0', 1, 0))
        .glow(1020, 395, 130, '#fff3b0', 0.9)
        .path('M820 1000Q860 760 940 690L1110 680Q1230 760 1300 1000Z', '#142433')
        .lighthouse(1020, 700, 1.22, '#eef1f2', '#d8483c', '#152231', '#fff1a8')
        .waves(800, 60, 330, '#2a5068', 40)
        .waves(856, 58, 290, '#1d3f57', 150)
        .waves(914, 50, 310, '#123044', 20)
        .line('M80 800q40 -26 80 0M560 806q40 -26 80 0M1330 812q40 -26 80 0M330 866q40 -26 80 0M760 868q40 -26 80 0', '#dcecf0', 5, 0.6),
  },

  // ── Cities & Neon ─────────────────────────────────────────────────────────
  'city-lights': {
    horizon: 60,
    draw: (d) =>
      d
        .sky('0 #080d24, 55 #20275c, 82 #6b4a7c, 100 #c07a6a')
        .stars(100, '#eef0ff', 400, 4)
        .crescent(1130, 170, 50, '#fdf2cc')
        .skyline(720, 90, 270, '#2a2f63', ['#8f86c0'], 66, 0.22)
        .skyline(820, 110, 330, '#171b42', ['#ffd27a', '#ffb454'], 84, 0.4)
        .skyline(960, 60, 220, '#0a0d26', ['#ffe3a0', '#ffc15a', '#9fd8ff'], 104, 0.5),
  },
  'little-town': {
    horizon: 72,
    draw: (d) =>
      d
        .sky('0 #221540, 55 #563568, 100 #d98a76')
        .stars(110, '#fff1e0', 440, 6)
        .moon(1090, 230, 62, '#fff0cf', '#e0c096')
        .hill(700, 50, 0.7, '#4a2f60')
        .town(810, 15, ['#7a4a72', '#8c5468', '#6a4478'], ['#3a2350', '#4a2a4c'], '#ffcf7a', 0.9)
        .hill(850, 14, 2.4, '#3a2348')
        .town(950, 10, ['#a5607a', '#b5705f', '#87558a', '#c08262'], ['#3c2146', '#5a2a48', '#2f1c40'], '#ffe09a')
        .rect(0, 960, 1600, 40, '#22142f')
        .line('M0 700Q200 760 400 704T800 704T1200 704T1600 704', '#22142f', 3)
        .line(Array.from({ length: 26 }, (_, i) => `M${30 + i * 62} ${722 + (i % 2) * 12}h0`).join(''), '#ffdc8a', 13),
  },
  'rainy-street': {
    horizon: 62,
    draw: (d) => {
      d.sky('0 #13202c, 60 #34506a, 100 #5a7a92')
        .skyline(760, 120, 330, '#223748', ['#f7d28a', '#a8d4ea'], 130, 0.35)
        .skyline(840, 60, 200, '#14232f', ['#ffd98a', '#ff9f8a', '#9fe0ff'], 150, 0.5)
        .rect(0, 850, 1600, 150, d.fade('0 #1a2c3a, 100 #0c1720'));
      for (let i = 0; i < 26; i++) d.rect(d.rnd(0, 1600), 856, d.rnd(10, 34), d.rnd(50, 130), ['#ffd98a', '#7dd3fc', '#ff8f8a', '#ffd98a'][i % 4], 6, 0.24);
      const person = (x: number, s: number, c: string) =>
        d.at(x, 940, s, (g) => g.path('M-16 0L-12 -76Q0 -92 12 -76L16 0Z', '#0b141c').dot(0, -98, 13, '#0b141c').line('M10 -60V-150', '#0b141c', 4).path('M-58 -128Q10 -206 78 -128Q61 -140 44 -128Q27 -140 10 -128Q-7 -140 -24 -128Q-41 -140 -58 -128Z', c));
      person(620, 1.1, '#e4574c');
      person(720, 1, '#f3b63f');
      person(1040, 1.25, '#3fa7c9');
      let rain = '';
      for (let i = 0; i < 210; i++) rain += `M${Math.round(d.rnd(0, 1640))} ${Math.round(d.rnd(0, 960))}l-7 34`;
      return d.line(rain, '#cfe9f7', 2, 0.42);
    },
  },
  cyberpunk: {
    horizon: 58,
    draw: (d) =>
      d
        .sky('0 #0b0524, 45 #2a0f52, 72 #7a1a72, 100 #d63a7a')
        .glow(800, 640, 780, '#ff3d9a', 0.4, 260)
        .skyline(740, 140, 400, '#2b1258', ['#38e8f4', '#ff58b0'], 74, 0.16)
        .skyline(860, 120, 400, '#170a36', ['#f5ee30', '#38e8f4', '#ff58b0'], 104, 0.22)
        .neon('M470 520V640M500 520V640M1080 430H1180M1080 460H1150', '#f5ee30', 6)
        .neon('M640 590H740V650H640Z', '#38e8f4', 6)
        .neon('M920 500L960 440L1000 500Z', '#ff58b0', 6)
        .skyline(980, 60, 230, '#0a041c', ['#f5ee30', '#38e8f4'], 132, 0.18)
        .raw([[340, 300, 1], [700, 230, 0.8], [1260, 330, 1.1]].map(([x, y, s]) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-46 0L-28 -14H22L48 0L30 10H-34Z" fill="#0a041c"/><path d="M-46 0H-80" stroke="#ff3d5a" stroke-width="4" opacity=".8"/><circle cx="46" cy="1" r="5" fill="#f5ee30"/></g>`).join('')),
  },
  synthwave: {
    horizon: 56,
    draw: (d) => {
      d.sky('0 #12042e, 40 #3c0f63, 62 #c22a86, 100 #ff7a5a').stars(130, '#ffe6fb', 420, 6).glow(800, 480, 520, '#ff5fa8', 0.5);
      const sun = d.fade('0 #ffe45a, 55 #ff8a4a, 100 #ff3f92');
      let bars = '';
      for (let i = 0; i < 6; i++) {
        // As wide as the sun is there
        const w = Math.sqrt(Math.max(0, 202 ** 2 - (i * 31 + 2) ** 2));
        bars += `M${Math.round(800 - w)} ${438 + i * 31}h${Math.round(2 * w)}v${4 + i * 2.6}h${-Math.round(2 * w)}Z`;
      }
      return d.dot(800, 440, 200, sun).path(bars, '#a3257e').peaks(640, 130, '#1c0840', undefined, 190).line('M0 640H1600', '#5ce9ff', 5, 0.9).rect(0, 640, 1600, 360, d.fade('0 #2c0a55, 100 #0d0326')).grid(640, '#ff5fd2', 0.85).palm(330, 720, 1.5, '#0d0326').palm(1270, 720, 1.6, '#0d0326', true);
    },
  },

  // ── Animals & Pets ────────────────────────────────────────────────────────
  cats: {
    horizon: 72,
    draw: (d) => {
      d.sky('0 #fbe8d2, 100 #f3d9bb');
      for (const x of [140, 620, 1100]) d.rect(x, 110, 380, 560, '#fffaf0', 14).rect(x + 18, 128, 344, 524, d.fade('0 #bfe3f2, 100 #fdf1d6'), 6).rect(x + 184, 128, 12, 524, '#fffaf0').rect(x + 18, 380, 344, 12, '#fffaf0');
      d.cloud(800, 320, 0.9, '#ffffff', 0.9).cloud(320, 270, 0.8, '#ffffff', 0.9).birds(1290, 270, 3, '#7a6a5a');
      d.rect(0, 800, 1600, 26, '#c98f5e').rect(0, 826, 1600, 174, '#b67a4b');
      d.cat(560, 802, 1.25, '#e39a4c', '#f6c6a0', '#5c8a3c')
        .cat(790, 802, 1.4, '#4a4450', '#c88a92', '#e8c33c')
        .cat(1010, 802, 1.2, '#f7efe4', '#f0b0a8', '#4a90b8', true)
        .cat(300, 802, 1.3, '#8c7768', '#d9a59a', '#d8b43c', true)
        .cat(1330, 802, 1.35, '#c9b7a2', '#eab6a4', '#5c8a3c');
      const paw = (x: number, y: number, s: number) => d.at(x, y, s, (g) => g.oval(0, 8, 13, 11, '#9a6338').dot(-14, -7, 5.5, '#9a6338').dot(-5, -14, 5.5, '#9a6338').dot(5, -14, 5.5, '#9a6338').dot(14, -7, 5.5, '#9a6338'));
      for (let i = 0; i < 12; i++) paw(80 + i * 130, 900 + (i % 2) * 44, 1);
      return d.dot(900, 868, 30, '#c9485a').line('M874 858Q900 880 926 856M880 884Q902 862 924 884M928 880Q1010 910 1090 874', '#f0a3ac', 4);
    },
  },
  dogs: {
    horizon: 70,
    draw: (d) =>
      d
        .sky('0 #b4def0, 60 #e8f6f4, 100 #f5faea')
        .sun(1180, 190, 66, '#fff4bf', '#fff0a8')
        .cloud(420, 220, 1.5, '#ffffff', 0.95)
        .cloud(860, 300, 1.1, '#ffffff', 0.9)
        .hill(660, 36, 1.2, '#b6dba4')
        .tree(400, 730, 1.4, '#7fb873', '#7d5b3e')
        .tree(1290, 740, 1.6, '#74ae69', '#7d5b3e')
        .hill(760, 22, 3.1, '#93c981')
        .raw('<g>')
        .rect(0, 752, 1600, 11, '#f7f2e6')
        .rect(0, 800, 1600, 11, '#f7f2e6')
        .path(Array.from({ length: 34 }, (_, i) => `M${i * 48 + 6} 850V742l11 -14l11 14V850Z`).join(''), '#fffdf6')
        .raw('</g>')
        .hill(850, 12, 0.8, '#7dba6b')
        .dog(570, 912, 1.35, '#c98a4b', '#9a5f2c', '#f6e2c4', '#d24a3e')
        .dog(800, 930, 1.5, '#f5efe4', '#4c4240', '#ffffff', '#2f7fb8')
        .dog(1040, 912, 1.3, '#4c4240', '#352d2c', '#dcc6a8', '#e0a02c', true)
        .dog(270, 920, 1.3, '#e8d3ae', '#c9a674', '#fff8ea', '#7a4fae', true)
        .dog(1360, 920, 1.4, '#a4683a', '#7a4724', '#f0d8b4', '#2f9e78')
        .dot(690, 935, 17, '#d8e24a')
        .line('M676 928Q690 938 704 928', '#ffffff', 3)
        .at(925, 960, 0.9, (g) => g.raw('<g fill="#fffaf0"><rect x="-26" y="-7" width="52" height="14" rx="6"/><circle cx="-28" cy="-8" r="10"/><circle cx="-28" cy="8" r="10"/><circle cx="28" cy="-8" r="10"/><circle cx="28" cy="8" r="10"/></g>'))
        .grass(1000, 130, 60, '#5b9c4d'),
  },
  fox: {
    horizon: 72,
    draw: (d) => {
      const fern = (x: number, y: number, s: number, c: string, flip: boolean) =>
        d.at(x, y, s, (g) => {
          let l = '';
          for (let i = 1; i < 10; i++) l += `M${i * 13} ${-i * 21 + i * i * 0.9}l${-24 + i * 1.6} ${-10 + i}M${i * 13} ${-i * 21 + i * i * 0.9}l${8 - i * 0.2} ${-26 + i * 1.8}`;
          g.line('M0 0Q50 -110 130 -118', c, 5).line(l, c, 7);
        }, flip);
      d.sky('0 #101626, 50 #2a2c3c, 100 #6b4a38').stars(90, '#fff0dc', 460, 4).moon(1060, 260, 92, '#fdeccb', '#dcbf95');
      d.pines(800, 26, 330, '#1c1f2b', 20).hill(800, 26, 1.1, '#241d1f').pines(900, 9, 460, '#13141d', 10).hill(880, 18, 2.7, '#1a1413');
      for (let i = 0; i < 14; i++) fern(i * 122 + d.rnd(-20, 20), 960, d.rnd(0.7, 1.1), ['#3c4a30', '#51603a', '#2c3826'][i % 3], i % 2 === 0);
      return d.fox(760, 930, 1.75, '#d9682c', '#f8e6d0', '#2a1a16').leaves(30, autumnLeaves, 870, 1000, 10);
    },
  },
  owl: {
    horizon: 52,
    draw: (d) =>
      d
        .sky('0 #0f0e16, 50 #2a2526, 100 #5a4a34')
        .stars(150, '#fff3d6', 640, 6)
        .moon(880, 380, 210, '#f7e8bd', '#d3bd86')
        .line('M-20 700Q300 640 620 660T1200 620T1620 560', '#241811', 34)
        .line('M430 655Q470 560 560 530M1130 628Q1190 540 1290 520M300 668Q280 740 200 780M980 640Q1000 710 1080 750', '#241811', 14)
        .leaves(70, ['#5a6330', '#77803c', '#454d28'], 500, 780, 17)
        .owl(720, 650, 1.55, '#6d5038', '#e6cfa6', '#f7bf2e', '#16100c')
        .owl(930, 636, 1.2, '#8a6a4a', '#f0dcb8', '#f7bf2e', '#16100c')
        .owl(1240, 604, 1, '#5c4a42', '#d8c4a6', '#f29a2e', '#16100c')
        .pines(1000, 20, 210, '#120e0f', 6),
  },
  penguins: {
    horizon: 68,
    draw: (d) =>
      d
        .sky('0 #a8d3ec, 60 #e3f2fa, 100 #ffffff')
        .sun(1130, 210, 60, '#fffbe2', '#fff3b8')
        .cloud(420, 240, 1.4, '#ffffff', 0.9)
        .peaks(650, 210, '#b2d5e8', '#ffffff', 300)
        .water(650, '#5ca6cc', '#ffffff', 0.6, 40)
        .path('M250 700L300 620L380 640L430 590L500 700ZM1120 710L1180 640L1270 660L1330 610L1400 710Z', '#eaf6fc')
        .path('M0 780Q200 740 420 768T860 756T1260 770T1600 752V1000H0Z', '#f6fbfe')
        .path('M0 880Q300 850 700 872T1600 860V1000H0Z', '#dcecf6')
        .penguin(560, 872, 1.15, '#27374a', '#ffffff', '#f39a35')
        .penguin(700, 900, 1.4, '#1d2b3c', '#ffffff', '#f39a35')
        .penguin(850, 880, 1.05, '#2f4156', '#ffffff', '#f39a35', true)
        .penguin(925, 900, 0.62, '#8c9aa8', '#eef3f7', '#5c6874')
        .penguin(1060, 905, 1.3, '#27374a', '#ffffff', '#f39a35', true)
        .penguin(320, 890, 1.2, '#1d2b3c', '#ffffff', '#f39a35')
        .penguin(1310, 890, 1.15, '#2f4156', '#ffffff', '#f39a35')
        .snow(130, '#ffffff', 8),
  },
  koi: {
    horizon: 48,
    draw: (d) => {
      d.sky('0 #1c6f70, 50 #0f5259, 100 #0a3a44');
      for (const [x, y, r] of [[420, 330, 120], [1090, 640, 160], [760, 840, 110], [1300, 240, 100], [620, 150, 80]]) for (const k of [1, 0.68, 0.36]) d.raw(`<ellipse cx="${x}" cy="${y}" rx="${r * k}" ry="${r * k * 0.7}" fill="none" stroke="#c8f3ea" stroke-width="2.500" opacity=".28"/>`);
      const pad = (x: number, y: number, r: number, c: string, turn: number) => d.raw(`<g transform="translate(${x} ${y}) rotate(${turn}) scale(${r / 60})">`).path('M0 0L54 -26A60 60 0 1 0 58 14Z', c).line('M0 0L-50 -10M0 0L-28 40M0 0L-20 -48M0 0L30 48', '#0e4a3c', 2.4, 0.5).raw('</g>');
      const lotus = (x: number, y: number, s: number) => d.at(x, y, s, (g) => g.path('M0 0Q-44 -8 -52 -34Q-22 -36 0 0Q22 -36 52 -34Q44 -8 0 0Z', '#f3a0c0').path('M0 0Q-34 -24 -26 -58Q-2 -42 0 0Q2 -42 26 -58Q34 -24 0 0Z', '#f9c4d8').path('M0 0Q-16 -34 0 -66Q16 -34 0 0Z', '#fde6ee'));
      const swim: [number, number, number, string, string, number][] = [[620, 380, 1.3, '#fff4e8', '#ee5a2c', -28], [860, 560, 1.6, '#f2752f', '#fff0e0', 158], [1010, 300, 1.1, '#fbe3a4', '#3a3a3e', 46], [520, 720, 1.4, '#fff4e8', '#d9402c', 24], [1250, 480, 1.3, '#f2752f', '#fff0e0', -140], [280, 520, 1.2, '#fbe3a4', '#e8622c', 70], [980, 850, 1.2, '#fff4e8', '#2f3034', -12]];
      for (const s of swim) d.koi(...s);
      const pads: Parameters<typeof pad>[] = [[230, 220, 86, '#3f9a5e', 20], [360, 170, 60, '#5cb573', 150], [1390, 700, 100, '#3f9a5e', 200], [1270, 800, 70, '#5cb573', 70], [700, 950, 90, '#3f9a5e', 310], [560, 60, 64, '#4aa868', 260], [1150, 90, 84, '#3f9a5e', 120], [120, 860, 100, '#4aa868', 10]];
      for (const p of pads) pad(...p);
      lotus(250, 214, 1.1);
      lotus(1385, 690, 1.3);
      lotus(705, 940, 1);
      return d;
    },
  },
  bunnies: {
    horizon: 68,
    draw: (d) =>
      d
        .sky('0 #cdeafa, 60 #f3faf0, 100 #f8fbe9')
        .sun(460, 200, 64, '#fff6c8', '#fff1ac')
        .cloud(900, 240, 1.5, '#ffffff', 0.95)
        .cloud(1300, 330, 1.1, '#ffffff', 0.9)
        .hill(660, 60, 0.5, '#cbe8b4')
        .hill(750, 56, 2.5, '#aedb95')
        .tree(1220, 740, 1.1, '#f3b4cc', '#8a6550')
        .tree(360, 790, 1.3, '#f6c5d6', '#8a6550')
        .hill(840, 34, 4.4, '#90cb78')
        .bunny(600, 880, 1.2, '#b98f6c', '#f0b5b8', '#f8ece0')
        .bunny(780, 912, 1.45, '#ffffff', '#f7b9c6', '#f3eee8')
        .bunny(960, 890, 1.1, '#8f8a90', '#efb0b8', '#efeaf0', true)
        .bunny(1050, 922, 0.75, '#d9b48e', '#f0b5b8', '#fbf1e4')
        .bunny(300, 900, 1.2, '#d9b48e', '#f0b5b8', '#fbf1e4', true)
        .bunny(1330, 900, 1.3, '#f6ede2', '#f7b9c6', '#ffffff', true)
        .grass(1000, 220, 70, '#6fb35a')
        .flowers(900, 985, 60, ['#ffffff', '#f49ac1', '#fbd34d'], '#e8a33c'),
  },
  whale: {
    horizon: 42,
    draw: (d) => {
      d.sky('0 #2b6fb8, 35 #15458c, 75 #0a2458, 100 #050f30');
      for (const [x, s] of [[360, 220], [760, 60], [1100, -160]]) d.path(`M${x} 0h140L${x + s + 230} 940L${x + s - 90} 940Z`, d.fade('0 #cfe9ff .3, 100 #cfe9ff 0'));
      d.whale(820, 470, 1.75, '#3b5f9e', '#c3d8f2').whale(520, 700, 0.75, '#4a70b0', '#cfe0f6');
      for (let i = 0; i < 60; i++) d.dot(d.rnd(0, 1600), d.rnd(40, 960), d.rnd(2, 8), '#dcefff', 0.35);
      d.staff(190, 34, 0.4, '#bcd8ff', '#e6f2ff', 0.5, 13);
      for (let i = 0; i < 24; i++) d.fish(1230 + d.rnd(-150, 150), 730 + d.rnd(-60, 60), 0.24, '#9cc4f4', '#6d9ad8', true);
      return d.hill(940, 24, 0.6, '#040c26').grass(1000, 70, 130, '#12306a');
    },
  },

  // ── Instruments ───────────────────────────────────────────────────────────
  'midnight-keys': {
    horizon: 72,
    draw: (d) =>
      d
        .sky('0 #060507, 62 #1d1916, 100 #0c0a09')
        .glow(800, 640, 900, '#e8d5a8', 0.2, 300)
        .staff(190, 34, 0.6, '#a8926a', '#e8d5a8', 0.5, 18)
        .staff(420, 30, 2.6, '#a8926a', '#e8d5a8', 0.34, 18)
        .rect(0, 640, 1600, 74, d.fade('0 #2c2826, 12 #141210, 100 #060505'))
        .rect(0, 640, 1600, 3, '#6d6250', 0, 0.8)
        .rect(0, 714, 1600, 14, '#7a1722')
        .keys(728, 272, '#f3eee0', '#0c0b0c', '#b9b19c', 92),
  },
  'ivory-keys': {
    horizon: 80,
    draw: (d) =>
      d
        .sky('0 #fbf3e2, 100 #f3e2c4')
        .staff(200, 30, 0.2, '#b48a5a', '#8a4b1d', 0.5, 17)
        .staff(420, 36, 2.2, '#b48a5a', '#8a4b1d', 0.42, 17)
        .rect(0, 640, 1600, 60, d.fade('0 #b0713a, 100 #8a4f22'))
        .rect(0, 700, 1600, 26, '#a02c30')
        .keys(724, 276, '#fffdf6', '#2a211c', '#d5c8ae', 92),
  },
  'concert-hall': {
    horizon: 60,
    draw: (d) => {
      const velvet = d.fade('0 #7a1420, 50 #4d0b14, 100 #2a060b');
      d.sky('0 #1c0508, 45 #4a1014, 100 #7a3a1c').glow(800, 560, 760, '#ffcf6a', 0.5, 460);
      for (let i = 0; i < 7; i++) d.path(`M${270 + i * 155} 780V150Q${347 + i * 155} 50 ${425 + i * 155} 150V780Z`, '#8f4a22', 0.3);
      d.rect(0, 780, 1600, 220, d.fade('0 #a8622c, 100 #4a2212'));
      for (let i = 1; i < 5; i++) d.line(`M0 ${780 + i * i * 11}H1600`, '#5f2e16', 3, 0.5);
      for (let i = -8; i <= 8; i++) d.line(`M${800 + i * 90} 780L${800 + i * 210} 1000`, '#5f2e16', 2.5, 0.35);
      d.path('M620 0H980L1240 900H360Z', d.fade('0 #fff1c8 .32, 100 #fff1c8 .06')).oval(800, 890, 440, 52, '#fff1c8', 0, 0.22);
      let folds = '';
      for (const x of [60, 130, 200]) folds += `M${x} 0Q${x + 34} 500 ${x - 22} 1000M${1600 - x} 0Q${1566 - x} 500 ${1622 - x} 1000`;
      return d
        .path('M0 0H290Q340 480 170 1000H0ZM1600 0H1310Q1260 480 1430 1000H1600Z', velvet)
        .line(folds, '#a02430', 9, 0.45)
        .path('M0 0H1600V70Q1467 190 1333 80Q1200 190 1067 80Q933 190 800 80Q667 190 533 80Q400 190 267 80Q133 190 0 70Z', velvet)
        .line('M0 72Q133 192 267 82Q400 192 533 82Q667 192 800 82Q933 192 1067 82Q1200 192 1333 82Q1467 192 1600 72', '#f0c24a', 8);
    },
  },
  'jazz-club': {
    horizon: 66,
    draw: (d) =>
      d
        .sky('0 #0f0826, 55 #2b1552, 100 #1a0c30')
        .path('M480 0H640L1040 1000H120Z', d.fade('0 #ffd27a .4, 100 #ffd27a .04'))
        .path('M980 0H1120L1480 1000H620Z', d.fade('0 #6fb8ff .34, 100 #6fb8ff .03'))
        .glow(500, 700, 420, '#8f7ad8', 0.3, 130)
        .glow(1080, 560, 460, '#8f7ad8', 0.26, 150)
        .neon('M640 180V290Q640 320 610 320Q584 320 580 296M690 320L735 180L780 320M708 272H762M820 180H910L820 320H910M950 180H1040L950 320H1040', '#ff8a5a', 8)
        .rect(0, 840, 1600, 160, '#120823')
        .oval(800, 868, 330, 36, '#ffd27a', 0, 0.2)
        .at(800, 862, 1.9, (g) => g.line('M0 0V-190M-30 0H30', '#0c0518', 7).path('M-13 -222Q0 -238 13 -222V-192Q0 -180 -13 -192Z', '#c9cbd8').line('M-13 -210H13M-13 -200H13', '#5a5c70', 2.4))
        .note(1180, 520, 1.7, '#ffd27a')
        .note(1290, 430, 1.4, '#9ad0ff', true)
        .note(330, 480, 1.6, '#ff9ac0', true)
        .note(470, 580, 1.3, '#ffd27a'),
  },

  // ── Old Times & Adventures ────────────────────────────────────────────────
  gramophone: {
    horizon: 72,
    draw: (d) => {
      d.sky('0 #efd9ae, 100 #dfc08a');
      let paper = '';
      for (let y = 0; y < 7; y++) for (let x = 0; x < 13; x++) paper += `M${x * 130 + (y % 2) * 65} ${y * 116 + 30}q26 26 0 52q-26 -26 0 -52M${x * 130 + (y % 2) * 65 - 26} ${y * 116 + 66}q26 0 26 30M${x * 130 + (y % 2) * 65 + 26} ${y * 116 + 66}q-26 0 -26 30`;
      d.line(paper, '#c39a5c', 3.4, 0.6);
      d.rect(0, 770, 1600, 20, '#6a3d1c').rect(0, 790, 1600, 210, d.fade('0 #8a5228, 100 #5f3516'));
      d.gramophone(820, 772, 1.75, '#8f4f22', '#d9a441', '#3a2010');
      for (const [x, c] of [[330, '#9c2f2a'], [1210, '#2f5f5a'], [1330, '#8f4f22']] as const) d.dot(x, 700, 72, '#241812').raw(`<g fill="none" stroke="#5a4334" stroke-width="2"><circle cx="${x}" cy="700" r="60"/><circle cx="${x}" cy="700" r="48"/><circle cx="${x}" cy="700" r="38"/></g>`).dot(x, 700, 25, c).dot(x, 700, 4.5, '#efd9ae');
      return d.at(520, 772, 1.3, (g) => g.path('M-20 0L-12 -60Q-26 -80 0 -96Q26 -80 12 -60L20 0Z', '#4a6a5c').line('M0 -90Q-20 -130 -44 -134M0 -92Q6 -140 24 -160M2 -90Q36 -116 52 -108', '#5a6a34', 4).dot(-46, -136, 15, '#c2503c').dot(26, -164, 17, '#d9813c').dot(54, -108, 14, '#c2503c'));
    },
  },
  'silent-film': {
    horizon: 50,
    draw: (d) => {
      d.sky('0 #0f0f0e, 50 #35342f, 100 #131312').path('M1600 330L300 -30V970L1600 610Z', d.fade('0 #f3efdf 0, 100 #f3efdf .5', 1, 0));
      const strip = (y: number, turn: number) => {
        let holes = '';
        let frames = '';
        for (let i = 0; i < 44; i++) holes += `M${i * 44 - 100} ${y + 10}h20v14h-20ZM${i * 44 - 100} ${y + 136}h20v14h-20Z`;
        for (let i = 0; i < 13; i++) frames += `M${i * 150 - 100} ${y + 34}h132v92h-132Z`;
        d.raw(`<g transform="rotate(${turn} 800 ${y + 80})">`).rect(-140, y, 1900, 160, '#0a0a0a').path(holes, '#e4dfcf').path(frames, '#8b877a').raw('</g>');
      };
      strip(90, -7);
      strip(800, 5);
      const reel = (x: number, y: number, r: number) => {
        d.dot(x, y, r, '#c9c4b4').dot(x, y, r * 0.9, '#22211f').dot(x, y, r * 0.16, '#c9c4b4');
        for (let k = 0; k < 5; k++) d.dot(x + Math.cos(k * 1.257) * r * 0.54, y + Math.sin(k * 1.257) * r * 0.54, r * 0.23, '#c9c4b4');
      };
      reel(1160, 390, 130);
      reel(1330, 560, 100);
      // A bowler hat, a moustache and a cane
      return d.path('M560 440Q560 340 660 340Q760 340 760 440Q810 444 822 470Q660 500 498 470Q510 444 560 440Z', '#ece7d8').rect(560, 424, 200, 22, '#23221f').path('M660 560Q620 520 560 566Q600 600 660 580Q720 600 760 566Q700 520 660 560Z', '#ece7d8').line('M880 660V440Q880 400 916 400Q950 402 948 438', '#ece7d8', 13);
    },
  },
  castle: {
    horizon: 60,
    draw: (d) =>
      d
        .sky('0 #141d3a, 50 #45507c, 80 #c08a78, 100 #e8b878')
        .stars(90, '#f6f0e0', 340, 4)
        .crescent(1190, 170, 44, '#fbeec8')
        .cloud(460, 330, 1.8, '#6a719a', 0.5)
        .peaks(720, 190, '#5d6186', undefined, 300)
        .birds(560, 300, 6, '#1c2340', 1.1)
        .hill(790, 60, 5.4, '#3f4668', 1)
        .castle(800, 760, 1.12, '#262c48', '#ffcf6a', '#b8323c')
        .hill(850, 32, 2.3, '#2f3650')
        .pines(910, 26, 120, '#1b2136')
        .hill(935, 18, 0.5, '#151a2c'),
  },
  manuscript: {
    horizon: 50,
    draw: (d) => {
      d.sky('0 #f3e6c6, 50 #f8efd6, 100 #ead8b0');
      const vine = (x: number, y: number, s: number, flip: boolean) =>
        d.at(x, y, s, (g) => {
          g.line('M0 0Q60 -110 0 -220T0 -440T0 -660T0 -880', '#3f7048', 8);
          for (let i = 0; i < 12; i++) {
            const ly = -40 - i * 74;
            const m = i % 2 ? -1 : 1;
            g.line(`M${m * 16} ${ly}q${m * 50} -10 ${m * 60} -46q${m * -6} -26 ${m * -28} -14`, '#3f7048', 5)
              .path(`M${m * 30} ${ly - 4}q${m * 20} -30 ${m * 52} -14q${m * -16} 30 ${m * -52} 14Z`, ['#5d9a5c', '#c9962c'][i % 2])
              .dot(m * 50, ly - 58, 11, ['#b3262e', '#2d5aa0', '#c9962c'][i % 3]);
          }
        }, flip);
      for (const [x, fl] of [[110, false], [1490, true]] as const) vine(x, 990, 1.1, fl);
      vine(1080, 1010, 0.62, false);
      vine(500, 1010, 0.62, true);
      d.raw('<g fill="none" stroke="#c9962c"><rect x="24" y="24" width="1552" height="952" stroke-width="9"/><rect x="42" y="42" width="1516" height="916" stroke="#9b1c31" stroke-width="3.500"/></g>');
      d.rect(620, 180, 230, 240, '#2d5aa0', 8).rect(634, 194, 202, 212, '#c9962c', 5).rect(646, 206, 178, 188, '#9b1c31', 4);
      d.line('M700 372V230Q700 222 712 222H782M700 296H764', '#f8e7b0', 24).line('M744 252q34 22 14 52q-22 26 -10 60', '#c9962c', 6);
      let neumes = '';
      for (let k = 0; k < 3; k++) for (let i = 0; i < 4; i++) neumes += `M600 ${480 + k * 150 + i * 22}H1010${k < 2 ? `M880 ${210 + k * 116 + i * 22}H1010` : ''}`;
      d.line(neumes, '#a8323a', 2.4, 0.7);
      for (let i = 0; i < 13; i++) d.raw(`<rect x="${610 + i * 31}" y="${474 + (i % 5) * 11 + (i % 3) * 150}" width="14" height="13" transform="rotate(8 ${610 + i * 31} 480)" fill="#2c1d14"/>`);
      return d;
    },
  },
  pirate: {
    horizon: 62,
    draw: (d) =>
      d
        .sky('0 #060f1e, 50 #16344c, 100 #3f6a78')
        .stars(130, '#eaf4f4', 460, 5)
        .moon(980, 330, 170, '#f3ecd2', '#cbbf98')
        .cloud(620, 300, 2, '#0e2236', 0.75)
        .cloud(1260, 420, 2.1, '#0e2236', 0.7)
        .path('M0 760L40 690L130 660L180 560Q210 540 240 566L262 640L330 700L380 760Z', '#0b1c2a')
        .water(740, d.fade('0 #24506a, 100 #071624'), '#f3ecd2', 0.35, 80)
        .rect(900, 750, 160, 5, '#f3ecd2', 2, 0.7)
        .rect(930, 775, 100, 5, '#f3ecd2', 2, 0.6)
        .ship(800, 800, 1.5, '#1c110c', '#0c0d12', '#d9a441')
        .waves(836, 34, 230, '#17394f', 40)
        .waves(888, 34, 210, '#0f2a3c', 130)
        .waves(944, 30, 240, '#091c2a', 10)
        .birds(520, 420, 4, '#eaf4f4'),
  },
  'treasure-map': {
    horizon: 46,
    draw: (d) => {
      d.sky('0 #ecd29a, 50 #f3e0b4, 100 #dcb873');
      for (let i = 0; i < 12; i++) d.glow(d.rnd(0, 1600), d.rnd(0, 1000), d.rnd(90, 260), '#b07a34', 0.25, d.rnd(60, 180));
      const land = 'M330 330Q420 200 620 250Q760 180 930 260Q1120 230 1220 380Q1330 470 1240 620Q1230 780 1040 780Q900 860 740 780Q540 830 440 700Q280 640 320 500Q280 410 330 330Z';
      d.raw(`<path d="${land}" fill="none" stroke="#7d9a8a" stroke-width="58" opacity=".3" stroke-linejoin="round"/><path d="${land}" fill="none" stroke="#7d9a8a" stroke-width="28" opacity=".35" stroke-linejoin="round"/>`);
      d.path(land, '#e3c07c').line(land, '#6a4218', 5);
      const ink = '#6a4218';
      for (const [x, y, s] of [[480, 420, 1], [560, 390, 1.3], [640, 430, 0.9]]) d.at(x, y, s, (g) => g.path('M-40 0L0 -66L40 0Z', '#c99b52').line('M-40 0L0 -66L40 0M0 -66L10 -34L2 -14', ink, 4));
      for (const [x, y] of [[980, 420], [1030, 440], [1080, 410], [1010, 480], [1060, 500]]) d.pine(x, y, 64, '#7f7a3c');
      return d
        .path('M740 560Q800 530 850 570Q900 560 910 600Q860 640 800 620Q740 620 740 560Z', '#a9c0ac')
        .raw(`<path d="M430 640Q520 560 600 620T760 690Q880 720 930 640T1100 620" fill="none" stroke="#a5281b" stroke-width="7" stroke-dasharray="22 16" stroke-linecap="round"/>`)
        .line('M1090 590L1150 650M1150 590L1090 650', '#a5281b', 15)
        .palm(700, 760, 0.6, '#6f7434')
        .at(230, 800, 1.25, (g) => g.raw(`<circle r="70" fill="none" stroke="${ink}" stroke-width="4"/><circle r="58" fill="none" stroke="${ink}" stroke-width="2"/>`).path('M0 -92L14 -14L92 0L14 14L0 92L-14 14L-92 0L-14 -14Z', ink).path('M0 -92L14 -14L0 0ZM92 0L14 14L0 0ZM0 92L-14 14L0 0ZM-92 0L-14 -14L0 0Z', '#e8c98a'))
        .ship(1390, 270, 0.62, ink, '#f3e0b4', '#a5281b', true)
        .line('M1290 330q20 -14 40 0t40 0t40 0t40 0M90 150q20 -14 40 0t40 0t40 0M1330 850q20 -14 40 0t40 0t40 0', '#5c7f74', 5)
        .line('M120 420Q150 380 200 410Q230 440 270 410M250 404l26 0l-8 22', '#5c7f74', 8);
    },
  },

  // ── Gradients ─────────────────────────────────────────────────────────────
  'peach-fizz': {
    horizon: 50,
    draw: (d) => {
      d.rect(0, 0, 1600, 1000, d.fade('0 #ffd9a8, 45 #ffb8a6, 100 #ff9fbb', 1, 1)).glow(360, 240, 620, '#fff3c4', 0.8).glow(1300, 820, 640, '#ff8fb4', 0.6);
      for (let i = 0; i < 40; i++) d.dot(d.rnd(0, 1600), d.rnd(0, 1000), d.rnd(5, 40), '#ffffff', 0.2);
      return d;
    },
  },
  'cotton-candy': {
    horizon: 50,
    draw: (d) => {
      d.rect(0, 0, 1600, 1000, d.fade('0 #ffc4e1, 50 #dcc2ff, 100 #b4dcff', 1, 1)).glow(1180, 220, 560, '#ffffff', 0.7).glow(260, 780, 600, '#ff9fd0', 0.5);
      for (const [x, y, s] of [[300, 380, 2.2], [1240, 620, 2.6], [760, 820, 2.3], [820, 260, 1.5]]) d.cloud(x, y, s, '#ffffff', 0.4);
      return d;
    },
  },
  'mint-breeze': {
    horizon: 50,
    draw: (d) => {
      d.rect(0, 0, 1600, 1000, d.fade('0 #c8f5da, 50 #a6ebdf, 100 #b0dcf7', 1, 1)).glow(300, 200, 560, '#ffffff', 0.75);
      for (const [y, p, c] of [[560, 0.4, '#8fe0cc'], [680, 2.2, '#83d2dc'], [810, 4, '#8cc6ee']] as const) d.hill(y, 70, p, c, 1.4, 0.5);
      return d;
    },
  },
  ember: {
    horizon: 70,
    draw: (d) => {
      d.rect(0, 0, 1600, 1000, d.fade('0 #14060a, 55 #4a0f12, 82 #b8321a, 100 #ff8a2c')).glow(520, 1000, 620, '#ffb43c', 0.7, 420).glow(1180, 980, 560, '#ff4a2a', 0.6, 460);
      for (let i = 0; i < 130; i++) d.dot(d.rnd(0, 1600), 1000 - d.rnd() ** 1.7 * 960, d.rnd(1.6, 6), i % 3 ? '#ffb04a' : '#ffe08a', 0.75);
      return d;
    },
  },
  tropical: {
    horizon: 50,
    draw: (d) => {
      d.rect(0, 0, 1600, 1000, d.fade('0 #7a1560, 40 #e0405e, 68 #ff9a3c, 100 #12a08c', 1, 1)).glow(860, 420, 480, '#ffe05a', 0.6);
      const leaf = (x: number, y: number, s: number, turn: number, c: string) => {
        d.raw(`<g transform="translate(${x} ${y}) rotate(${turn}) scale(${s})">`);
        for (let i = 0; i < 9; i++) d.path(`M0 ${-i * 34}Q${70 - i * 5} ${-40 - i * 38} ${130 - i * 11} ${-20 - i * 40}Q${70 - i * 4} ${-4 - i * 36} 0 ${-i * 34 + 14}Q${-70 + i * 4} ${-4 - i * 36} ${-130 + i * 11} ${-20 - i * 40}Q${-70 + i * 5} ${-40 - i * 38} 0 ${-i * 34}Z`, c);
        d.raw('</g>');
      };
      leaf(60, 1040, 1.5, 28, '#0b5a52');
      leaf(360, 1080, 1.2, -12, '#0f7466');
      leaf(1520, 1040, 1.6, -30, '#5a0f4c');
      leaf(1240, 1090, 1.2, 10, '#7a1a58');
      leaf(800, 1130, 1.1, 0, '#0b5a52');
      leaf(1560, -40, 1.2, 205, '#4c0c40');
      leaf(30, -60, 1.1, 150, '#4c0c40');
      return d;
    },
  },
  twilight: {
    horizon: 50,
    draw: (d) =>
      d
        .rect(0, 0, 1600, 1000, d.fade('0 #14184a, 45 #43309a, 75 #8a4cc0, 100 #e07ab8', 0.4, 1))
        .glow(1200, 860, 640, '#ff9ac8', 0.5, 420)
        .glow(380, 260, 520, '#5a78ff', 0.4)
        .stars(130, '#f1ecff', 640, 8),
  },
};

export const sceneHorizon = (id: SceneId): number => SCENES[id].horizon;

const drawn = new Map<SceneId, string>();

/** A scene as a CSS image. Drawn the first time it is asked for. */
export function sceneImage(id: SceneId): string {
  let css = drawn.get(id);
  if (!css) {
    const seed = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 99991, 7);
    const svg = SCENES[id].draw(new Draw(seed + 1)).toString();
    css = `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/%/g, '%25').replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}")`;
    drawn.set(id, css);
  }
  return css;
}
