/**
 * A little drawing kit for the theme scenes (scenes.ts): skies, stars, hills, water, houses,
 * animals and instruments as plain SVG shapes. Everything is still: nothing here moves, so a
 * scene costs its first drawing and nothing after that.
 *
 * The sheet is 1600 × 1000. It fills the window from the bottom, so the ground always shows; on
 * an upright iPad only the middle (about x 450–1150) does.
 */

/** "0 #ffffff, 60 #aabbcc .5, 100 #000000": where, colour and (if see-through) how solid. */
type Stops = string;

const f = (n: number) => String(Math.round(n * 10) / 10);

export class Draw {
  private defs = '';
  private body = '';
  private ids = 0;
  private seed: number;

  constructor(seed = 1) {
    this.seed = seed;
  }

  /** The same "random" numbers every time, so a scene never changes. */
  rnd(from = 0, to = 1): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return from + (this.seed / 2147483647) * (to - from);
  }

  raw(svg: string): this {
    this.body += svg;
    return this;
  }

  toString(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000"><defs>${this.defs}</defs>${this.body}</svg>`;
  }

  /** Draws something moved, sized and, if asked, mirrored. */
  at(x: number, y: number, size: number, draw: (d: this) => void, flip = false): this {
    this.body += `<g transform="translate(${f(x)} ${f(y)}) scale(${flip ? -size : size} ${size})">`;
    draw(this);
    this.body += '</g>';
    return this;
  }

  // ── Plain shapes ──────────────────────────────────────────────────────────

  rect(x: number, y: number, w: number, h: number, fill: string, r = 0, op = 1): this {
    return this.raw(
      `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}"${r ? ` rx="${f(r)}"` : ''} fill="${fill}"${op < 1 ? ` opacity="${op}"` : ''}/>`,
    );
  }
  dot(x: number, y: number, r: number, fill: string, op = 1): this {
    return this.raw(
      `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${fill}"${op < 1 ? ` opacity="${op}"` : ''}/>`,
    );
  }
  oval(x: number, y: number, rx: number, ry: number, fill: string, turn = 0, op = 1): this {
    return this.raw(
      `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(rx)}" ry="${f(ry)}" fill="${fill}"${turn ? ` transform="rotate(${turn} ${f(x)} ${f(y)})"` : ''}${op < 1 ? ` opacity="${op}"` : ''}/>`,
    );
  }
  path(d: string, fill: string, op = 1): this {
    return this.raw(`<path d="${d}" fill="${fill}"${op < 1 ? ` opacity="${op}"` : ''}/>`);
  }
  line(d: string, stroke: string, w: number, op = 1): this {
    return this.raw(
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"${op < 1 ? ` opacity="${op}"` : ''}/>`,
    );
  }

  /** A gradient to fill with. */
  fade(stops: Stops, x2 = 0, y2 = 1): string {
    const id = `g${this.ids++}`;
    const list = stops
      .split(',')
      .map((s) => s.trim().split(' '))
      .map(([at, c, op]) => `<stop offset="${at}%" stop-color="${c}"${op ? ` stop-opacity="${op}"` : ''}/>`)
      .join('');
    this.defs += `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${list}</linearGradient>`;
    return `url(#${id})`;
  }
  /** A soft round light. */
  glow(x: number, y: number, rx: number, color: string, op = 0.6, ry = rx): this {
    const id = `g${this.ids++}`;
    this.defs += `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${op}"/><stop offset="45%" stop-color="${color}" stop-opacity="${op * 0.4}"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
    return this.oval(x, y, rx, ry, `url(#${id})`);
  }

  // ── Sky ───────────────────────────────────────────────────────────────────

  sky(stops: Stops): this {
    return this.rect(0, 0, 1600, 1000, this.fade(stops));
  }
  stars(n: number, color: string, below = 700, sparkles = 6): this {
    const sizes = ['', '', ''];
    for (let i = 0; i < n; i++) {
      const k = this.rnd() < 0.62 ? 0 : this.rnd() < 0.75 ? 1 : 2;
      sizes[k] += `M${f(this.rnd(0, 1600))} ${f(this.rnd() ** 1.3 * below)}h0`;
    }
    sizes.forEach((d, k) => d && this.line(d, color, [1.8, 3, 4.4][k], [0.55, 0.8, 1][k]));
    for (let i = 0; i < sparkles; i++)
      this.sparkle(this.rnd(60, 1540), this.rnd(30, below * 0.75), this.rnd(7, 15), color);
    return this;
  }
  sparkle(x: number, y: number, r: number, color: string): this {
    const q = r * 0.16;
    return this.path(
      `M${f(x)} ${f(y - r)}Q${f(x + q)} ${f(y - q)} ${f(x + r)} ${f(y)}Q${f(x + q)} ${f(y + q)} ${f(x)} ${f(y + r)}Q${f(x - q)} ${f(y + q)} ${f(x - r)} ${f(y)}Q${f(x - q)} ${f(y - q)} ${f(x)} ${f(y - r)}Z`,
      color,
    );
  }
  moon(x: number, y: number, r: number, color: string, shade: string): this {
    this.glow(x, y, r * 3.2, color, 0.35).dot(x, y, r, color);
    const craters = [
      [-0.35, -0.25, 0.22],
      [0.3, 0.1, 0.28],
      [-0.1, 0.45, 0.16],
      [0.25, -0.5, 0.12],
      [-0.55, 0.25, 0.1],
    ];
    for (const [dx, dy, k] of craters) this.dot(x + dx * r, y + dy * r, k * r, shade, 0.35);
    return this;
  }
  crescent(x: number, y: number, r: number, color: string): this {
    return this.glow(x, y, r * 3, color, 0.3).path(
      `M${f(x + r * 0.3)} ${f(y - r)}A${f(r)} ${f(r)} 0 1 0 ${f(x + r)} ${f(y + r * 0.35)}A${f(r * 0.82)} ${f(r * 0.82)} 0 0 1 ${f(x + r * 0.3)} ${f(y - r)}Z`,
      color,
    );
  }
  sun(x: number, y: number, r: number, color: string, halo = color): this {
    return this.glow(x, y, r * 4.5, halo, 0.55).dot(x, y, r, color);
  }
  cloud(x: number, y: number, s: number, color: string, op = 1): this {
    return this.at(x, y, s, (d) =>
      d.raw(
        `<g fill="${color}"${op < 1 ? ` opacity="${op}"` : ''}><rect x="-95" y="-34" width="190" height="34" rx="17"/><circle cx="-42" cy="-38" r="30"/><circle cx="8" cy="-54" r="42"/><circle cx="54" cy="-34" r="27"/></g>`,
      ),
    );
  }
  birds(x: number, y: number, n: number, color: string, s = 1): this {
    for (let i = 0; i < n; i++) {
      const bx = x + this.rnd(-90, 90) * s;
      const by = y + this.rnd(-45, 45) * s;
      const w = this.rnd(9, 16) * s;
      this.line(
        `M${f(bx - w)} ${f(by - w * 0.35)}Q${f(bx - w * 0.4)} ${f(by - w * 0.7)} ${f(bx)} ${f(by)}Q${f(bx + w * 0.4)} ${f(by - w * 0.7)} ${f(bx + w)} ${f(by - w * 0.35)}`,
        color,
        2.4 * s,
      );
    }
    return this;
  }
  /** Hanging curtains of light. */
  aurora(y: number, h: number, color: string, op = 0.5, phase = 0): this {
    let top = '';
    let bottom = '';
    for (let i = 0; i <= 40; i++) {
      const x = i * 40;
      const b = y + Math.sin(i * 0.33 + phase) * 60 + Math.sin(i * 0.81 + phase * 2) * 24;
      top += `${i ? 'L' : 'M'}${x} ${f(b - h * (0.8 + 0.2 * Math.sin(i * 0.52 + phase * 3)))}`;
      bottom = `L${x} ${f(b)}` + bottom;
    }
    return this.path(top + bottom + 'Z', this.fade(`0 ${color} 0, 28 ${color} 0, 68 ${color} .6, 90 ${color} 1, 100 ${color} 0`), op);
  }

  // ── Land and water ────────────────────────────────────────────────────────

  hill(y: number, amp: number, phase: number, color: string, waves = 1.4, op = 1): this {
    let d = 'M0 1000';
    for (let i = 0; i <= 32; i++) {
      const t = phase + (i / 32) * waves * 6.283;
      d += `L${i * 50} ${f(y + Math.sin(t) * amp + Math.sin(t * 2.09) * amp * 0.25)}`;
    }
    return this.path(d + 'L1600 1000Z', color, op);
  }
  /** Pointed mountains, with snow on the tops if there is a colour for it. */
  peaks(y: number, tall: number, color: string, snow?: string, wide = 230): this {
    let d = `M-60 1000L-60 ${f(y)}`;
    let caps = '';
    let x = -60;
    while (x < 1640) {
      const w = wide * this.rnd(0.7, 1.35);
      const h = tall * this.rnd(0.5, 1);
      const px = x + w * this.rnd(0.4, 0.6);
      d += `L${f(px)} ${f(y - h)}L${f(x + w)} ${f(y - tall * this.rnd(0, 0.18))}`;
      if (snow && h > tall * 0.55) {
        const l = px - (px - x) * 0.3;
        const r = px + (x + w - px) * 0.3;
        const sy = y - h * 0.7;
        caps += `M${f(px)} ${f(y - h)}L${f(r)} ${f(sy)}L${f(px + (r - px) * 0.45)} ${f(sy - h * 0.07)}L${f(px + (r - px) * 0.1)} ${f(sy + h * 0.06)}L${f(px - (px - l) * 0.4)} ${f(sy - h * 0.05)}L${f(l)} ${f(sy)}Z`;
      }
      x += w;
    }
    this.path(d + 'L1660 1000Z', color);
    return caps ? this.path(caps, snow!) : this;
  }
  pine(x: number, y: number, h: number, color: string): this {
    const w = h * 0.27;
    const side = (m: number) =>
      [
        [0.55, 0.62],
        [0.3, 0.62],
        [0.8, 0.34],
        [0.45, 0.34],
        [1, 0.06],
        [0.14, 0.06],
        [0.14, 0],
      ].map(([a, b]) => `L${f(x + m * w * a)} ${f(y - h * b)}`);
    return this.path(`M${f(x)} ${f(y - h)}${side(1).join('')}${side(-1).reverse().join('')}Z`, color);
  }
  pines(y: number, n: number, h: number, color: string, wobble = 26): this {
    for (let i = 0; i < n; i++)
      this.pine(((i + this.rnd(0.1, 0.9)) / n) * 1600, y + this.rnd(-wobble, wobble), h * this.rnd(0.65, 1.15), color);
    return this;
  }
  tree(x: number, y: number, s: number, leaves: string, trunk: string): this {
    return this.at(x, y, s, (d) =>
      d
        .line('M0 4L0 -80M0 -46L-22 -76M0 -56L20 -84', trunk, 9)
        .raw(`<g fill="${leaves}"><circle cy="-122" r="44"/><circle cx="-36" cy="-96" r="33"/><circle cx="37" cy="-98" r="34"/></g>`),
    );
  }
  palm(x: number, y: number, s: number, color: string, flip = false): this {
    const fronds = [
      [-88, -26],
      [-70, -70],
      [-8, -92],
      [62, -66],
      [92, -14],
      [70, 32],
      [-52, 22],
    ];
    return this.at(
      x,
      y,
      s,
      (d) => {
        d.line('M0 0Q10 -90 42 -168', color, 11);
        for (const [a, b] of fronds)
          d.path(
            `M42 -168Q${f(42 + a * 0.5 - b * 0.22)} ${f(-202 + b * 0.5)} ${f(42 + a)} ${f(-148 + b)}Q${f(42 + a * 0.5)} ${f(-176 + b * 0.5)} 42 -168Z`,
            color,
          );
      },
      flip,
    );
  }
  cactus(x: number, y: number, s: number, color: string): this {
    return this.at(x, y, s, (d) =>
      d
        .line('M0 0L0 -130', color, 30)
        .line('M0 -46L-40 -46L-40 -86', color, 19)
        .line('M0 -64L40 -64L40 -112', color, 19),
    );
  }
  grass(y: number, n: number, h: number, color: string): this {
    let d = '';
    for (let i = 0; i < n; i++) {
      const t = this.rnd(0.5, 1) * h;
      d += `M${f(this.rnd(0, 1600))} ${f(y)}q${f(this.rnd(-6, 6))} ${f(-t * 0.6)} ${f(this.rnd(-16, 16))} ${f(-t)}`;
    }
    return this.line(d, color, 3.4);
  }
  flowers(y0: number, y1: number, n: number, colors: string[], heart: string, stem = '#4c8a3a'): this {
    for (let i = 0; i < n; i++) {
      const y = this.rnd(y0, y1);
      const x = this.rnd(0, 1600);
      const r = 4 + ((y - y0) / Math.max(1, y1 - y0)) * 7;
      this.line(`M${f(x)} ${f(y)}v${f(r * 3)}`, stem, r * 0.28);
      let petals = '';
      for (let k = 0; k < 5; k++)
        petals += `M${f(x + Math.cos(k * 1.257) * r * 0.8)} ${f(y + Math.sin(k * 1.257) * r * 0.8)}h0`;
      this.line(petals, colors[i % colors.length], r * 1.15).dot(x, y, r * 0.45, heart);
    }
    return this;
  }
  /** Water: a colour, and short lines of light on it. */
  water(y: number, fill: string, light: string, op = 0.35, n = 70): this {
    this.rect(0, y, 1600, 1000 - y, fill);
    let d = '';
    for (let i = 0; i < n; i++) {
      const t = this.rnd() ** 1.4;
      d += `M${f(this.rnd(-20, 1600))} ${f(y + 8 + t * (980 - y))}h${f(16 + t * 70)}`;
    }
    return this.line(d, light, 3, op);
  }
  waves(y: number, h: number, long: number, color: string, shift = 0): this {
    let d = `M${f(shift - long)} 1000V${f(y)}`;
    for (let x = shift - long; x < 1600 + long; x += long)
      d += `q${f(long * 0.25)} ${f(-h)} ${f(long * 0.5)} 0t${f(long * 0.5)} 0`;
    return this.path(d + 'V1000Z', color);
  }
  snow(n: number, color: string, big = 6): this {
    const d = ['', ''];
    for (let i = 0; i < n; i++) d[i % 2] += `M${f(this.rnd(0, 1600))} ${f(this.rnd(0, 960))}h0`;
    return this.line(d[0], color, big * 0.6, 0.7).line(d[1], color, big, 0.9);
  }
  leaves(n: number, colors: string[], y0: number, y1: number, r = 10): this {
    for (let i = 0; i < n; i++) {
      const s = r * this.rnd(0.6, 1.3);
      this.raw(
        `<path transform="translate(${f(this.rnd(0, 1600))} ${f(this.rnd(y0, y1))}) rotate(${f(this.rnd(0, 360))})" d="M0 ${f(-s)}Q${f(s)} 0 0 ${f(s)}Q${f(-s)} 0 0 ${f(-s)}Z" fill="${colors[i % colors.length]}"/>`,
      );
    }
    return this;
  }

  // ── Places ────────────────────────────────────────────────────────────────

  /** A row of buildings with some of their windows lit. */
  skyline(y: number, low: number, high: number, color: string, lit: string[], wide = 78, share = 0.45): this {
    let x = -20;
    let d = '';
    const windows = lit.map(() => '');
    while (x < 1620) {
      const w = wide * this.rnd(0.6, 1.3);
      const h = this.rnd(low, high);
      const top = y - h;
      d += `M${f(x)} 1000V${f(top)}H${f(x + w)}V1000Z`;
      const roof = this.rnd();
      if (roof < 0.22) d += `M${f(x + w * 0.46)} ${f(top)}v${f(-h * 0.2)}h${f(w * 0.08)}v${f(h * 0.2)}Z`;
      else if (roof < 0.42) d += `M${f(x + w * 0.2)} ${f(top)}v-16h${f(w * 0.6)}v16Z`;
      else if (roof < 0.52) d += `M${f(x)} ${f(top)}L${f(x + w * 0.5)} ${f(top - w * 0.42)}L${f(x + w)} ${f(top)}Z`;
      if (lit.length)
        for (let wy = top + 16; wy < Math.min(y + 120, 985); wy += 22)
          for (let wx = x + 10; wx < x + w - 12; wx += 16)
            if (this.rnd() < share)
              windows[Math.floor(this.rnd(0, lit.length - 0.001))] += `M${f(wx)} ${f(wy)}h7v10h-7Z`;
      x += w + this.rnd(-2, 6);
    }
    this.path(d, color);
    windows.forEach((p, i) => p && this.path(p, lit[i], 0.85));
    return this;
  }
  house(x: number, y: number, w: number, h: number, wall: string, roof: string, light: string): this {
    return this.rect(x + w * 0.68, y - h - w * 0.52, w * 0.13, w * 0.36, roof)
      .rect(x, y - h, w, h + 40, wall)
      .path(`M${f(x - 9)} ${f(y - h)}L${f(x + w / 2)} ${f(y - h - w * 0.62)}L${f(x + w + 9)} ${f(y - h)}Z`, roof)
      .rect(x + w * 0.16, y - h * 0.74, w * 0.24, h * 0.26, light, 2)
      .rect(x + w * 0.6, y - h * 0.74, w * 0.24, h * 0.26, light, 2)
      .rect(x + w * 0.4, y - h * 0.36, w * 0.21, h * 0.36, light, 3, 0.55);
  }
  town(y: number, n: number, walls: string[], roofs: string[], light: string, tall = 1): this {
    for (let i = 0; i < n; i++) {
      const w = (1600 / n) * this.rnd(0.62, 0.86);
      this.house(
        (i * 1600) / n + this.rnd(4, 22),
        y + this.rnd(-8, 10),
        w,
        w * this.rnd(0.85, 1.4) * tall,
        walls[i % walls.length],
        roofs[(i * 3 + 1) % roofs.length],
        light,
      );
    }
    return this;
  }
  /** A floor of glowing lines running to the horizon. */
  grid(y: number, color: string, op = 0.8): this {
    let d = '';
    for (let i = -24; i <= 24; i++) d += `M${800 + i * 26} ${y}L${800 + i * 190} 1000`;
    for (let i = 0; i < 12; i++) d += `M0 ${f(y + (1000 - y) * (i / 11) ** 2.1)}H1600`;
    return this.line(d, color, 2.6, op);
  }
  /** A glowing line, as from a neon tube. */
  neon(d: string, color: string, w = 6): this {
    return this.line(d, color, w * 4, 0.16)
      .line(d, color, w * 2.1, 0.32)
      .line(d, color, w)
      .line(d, '#ffffff', w * 0.35, 0.85);
  }

  // ── Music ─────────────────────────────────────────────────────────────────

  /** Piano keys from edge to edge. */
  keys(y: number, h: number, white: string, black: string, line: string, w = 64): this {
    let gaps = '';
    let blacks = '';
    for (let i = 0; i * w <= 1600; i++) {
      gaps += `M${i * w} ${f(y)}v${f(h)}`;
      if (![2, 6].includes(i % 7))
        blacks += `M${f(i * w + w * 0.7)} ${f(y)}h${f(w * 0.6)}v${f(h * 0.6)}q0 6 -6 6h${f(12 - w * 0.6)}q-6 0 -6 -6Z`;
    }
    return this.rect(0, y, 1600, h, white).line(gaps, line, 2.4).path(blacks, black);
  }
  /** Five lines flowing across, with notes sitting on them. */
  staff(y: number, amp: number, phase: number, color: string, notes: string, op = 0.7, gap = 15): this {
    const at = (x: number, k: number) => y + Math.sin(phase + x / 260) * amp + k * gap;
    let d = '';
    for (let k = 0; k < 5; k++) {
      d += `M0 ${f(at(0, k))}`;
      for (let x = 50; x <= 1600; x += 50) d += `L${x} ${f(at(x, k))}`;
    }
    this.line(d, color, 2, op);
    for (let x = 110; x < 1580; x += this.rnd(85, 150))
      this.note(x, at(x, Math.floor(this.rnd(0, 9)) / 2), gap / 15, notes, this.rnd() < 0.4, Math.min(1, op + 0.2));
    return this;
  }
  note(x: number, y: number, s: number, color: string, pair = false, op = 1): this {
    return this.at(x, y, s, (d) =>
      d.raw(
        `<g fill="${color}" stroke="${color}" stroke-width="3"${op < 1 ? ` opacity="${f(op * 100)}%"` : ''}><ellipse rx="8.500" ry="6" transform="rotate(-20)" stroke="none"/><path d="M7.500 -2V-46${pair ? 'M41.500 -8V-52' : 'q2 12 14 18'}" fill="none"/>${pair ? '<ellipse cx="34" cy="-6" rx="8.500" ry="6" transform="rotate(-20 34 -6)" stroke="none"/><path d="M6 -48L43 -54V-44L6 -38Z" stroke="none"/>' : ''}</g>`,
      ),
    );
  }

  // ── Animals: each stands on (0, 0) and is about 170 tall ───────────────────

  cat(x: number, y: number, s: number, fur: string, inner: string, eyes: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .line('M30 -14Q78 -12 72 -52Q68 -76 84 -84', fur, 13)
          .path('M-36 0Q-44 -72 -14 -92L16 -92Q44 -70 38 0Z', fur)
          .path('M-34 -112L-37 -156L-12 -139Q0 -142 12 -139L37 -156L34 -112Q32 -82 0 -82Q-32 -82 -34 -112Z', fur)
          .path('M-31 -132L-32 -147L-20 -138ZM31 -132L32 -147L20 -138Z', inner)
          .oval(-13, -112, 5.5, 7, eyes)
          .oval(13, -112, 5.5, 7, eyes)
          .oval(-13, -112, 1.8, 6, '#141014')
          .oval(13, -112, 1.8, 6, '#141014')
          .path('M-4 -101H4L0 -96Z', inner)
          .line('M0 -96Q-4 -90 -9 -92M0 -96Q4 -90 9 -92', '#141014', 1.6, 0.6)
          .line('M-20 -99L-46 -103M-20 -95L-45 -92M20 -99L46 -103M20 -95L45 -92', eyes, 1.3, 0.55)
          .line('M-10 -2V-26M12 -2V-26', '#141014', 2, 0.28),
      flip,
    );
  }
  dog(x: number, y: number, s: number, fur: string, patch: string, light: string, collar: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .line('M34 -30Q66 -44 66 -78', fur, 13)
          .path('M-38 0Q-46 -70 -16 -92L18 -92Q46 -68 40 0Z', fur)
          .oval(0, -38, 19, 32, light)
          .dot(0, -118, 36, fur)
          .path('M-28 -146Q-60 -146 -54 -100Q-50 -84 -40 -92Q-32 -112 -18 -142ZM28 -146Q60 -146 54 -100Q50 -84 40 -92Q32 -112 18 -142Z', patch)
          .oval(0, -104, 20, 16, light)
          .oval(0, -112, 8, 5.5, '#17120f')
          .dot(-14, -127, 4.6, '#17120f')
          .dot(14, -127, 4.6, '#17120f')
          .path('M-5 -97Q0 -80 5 -97Z', '#e8798b')
          .line('M0 -107V-99M-9 -98Q-4 -94 0 -99Q4 -94 9 -98', '#17120f', 2)
          .line('M-24 -84Q0 -74 24 -84', collar, 8)
          .dot(0, -74, 5.5, '#f4c542')
          .line('M-12 -2V-22M12 -2V-22', '#17120f', 2, 0.28),
      flip,
    );
  }
  fox(x: number, y: number, s: number, fur: string, pale: string, dark: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .path('M28 0Q104 6 108 -48Q108 -74 92 -88Q92 -52 60 -46Q38 -42 28 -20Z', fur)
          .path('M92 -88Q110 -74 108 -48L100 -58L92 -46Q84 -70 92 -88Z', pale)
          .path('M-32 0Q-42 -66 -14 -90L14 -90Q40 -66 34 0Z', fur)
          .path('M-15 -88L15 -88Q18 -50 0 -34Q-18 -50 -15 -88Z', pale)
          .path('M-42 -124L-40 -170L-14 -146Q0 -150 14 -146L40 -170L42 -124Q30 -94 0 -80Q-30 -94 -42 -124Z', fur)
          .path('M-35 -146L-35 -160L-24 -149ZM35 -146L35 -160L24 -149Z', dark)
          .path('M-42 -124Q-24 -122 -12 -106L0 -80Q-30 -94 -42 -124ZM42 -124Q24 -122 12 -106L0 -80Q30 -94 42 -124Z', pale)
          .dot(-15, -122, 4, dark)
          .dot(15, -122, 4, dark)
          .oval(0, -85, 6, 4.6, dark)
          .path('M-28 0L-26 -24L-8 -24L-7 0ZM28 0L26 -24L8 -24L7 0Z', dark),
      flip,
    );
  }
  owl(x: number, y: number, s: number, feathers: string, pale: string, eyes: string, dark: string): this {
    return this.at(x, y, s, (d) =>
      d
        .path('M-52 -70Q-58 -120 -44 -166L-18 -146Q0 -150 18 -146L44 -166Q58 -120 52 -70Q46 0 0 0Q-46 0 -52 -70Z', feathers)
        .path('M-30 -70Q-32 -20 0 -10Q32 -20 30 -70Q0 -92 -30 -70Z', pale)
        .line('M-18 -62q6 9 12 0q6 9 12 0q6 9 12 0M-18 -44q6 9 12 0q6 9 12 0q6 9 12 0M-10 -26q5 8 10 0q5 8 10 0', feathers, 3.4)
        .dot(-20, -114, 23, pale)
        .dot(20, -114, 23, pale)
        .dot(-20, -114, 17, eyes)
        .dot(20, -114, 17, eyes)
        .dot(-20, -114, 9, dark)
        .dot(20, -114, 9, dark)
        .dot(-17, -118, 3, '#ffffff')
        .dot(23, -118, 3, '#ffffff')
        .path('M-6 -104L6 -104L0 -88Z', '#e8963a')
        .path('M-52 -80Q-62 -40 -36 -12Q-30 -50 -44 -84ZM52 -80Q62 -40 36 -12Q30 -50 44 -84Z', dark, 0.45)
        .line('M-16 0v8M-10 0v8M-22 0v8M16 0v8M10 0v8M22 0v8', '#e8963a', 4.4),
    );
  }
  penguin(x: number, y: number, s: number, coat: string, belly: string, orange: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .path('M-22 0q-16 6 -20 -2q8 -8 24 -6ZM22 0q16 6 20 -2q-8 -8 -24 -6Z', orange)
          .path('M-40 -96Q-66 -66 -58 -30Q-46 -44 -38 -58ZM40 -96Q66 -66 58 -30Q46 -44 38 -58Z', coat)
          .path('M0 -168Q36 -168 38 -124Q52 -72 40 -26Q30 0 0 0Q-30 0 -40 -26Q-52 -72 -38 -124Q-36 -168 0 -168Z', coat)
          .path('M0 -112Q30 -112 31 -60Q30 -8 0 -8Q-30 -8 -31 -60Q-30 -112 0 -112Z', belly)
          .path('M-24 -128Q-22 -148 0 -138Q22 -148 24 -128Q22 -106 0 -106Q-22 -106 -24 -128Z', belly)
          .dot(-11, -129, 4, '#10141c')
          .dot(11, -129, 4, '#10141c')
          .path('M-8 -122L8 -122L0 -110Z', orange),
      flip,
    );
  }
  bunny(x: number, y: number, s: number, fur: string, pink: string, pale: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .dot(40, -20, 15, pale)
          .path('M-36 0Q-44 -58 -12 -76L12 -76Q46 -58 38 0Z', fur)
          .oval(-15, -146, 11, 38, fur, -9)
          .oval(17, -146, 11, 38, fur, 11)
          .oval(-15, -144, 5.5, 27, pink, -9)
          .oval(17, -144, 5.5, 27, pink, 11)
          .oval(0, -92, 31, 27, fur)
          .oval(0, -28, 20, 24, pale)
          .dot(-12, -96, 4, '#1c1418')
          .dot(12, -96, 4, '#1c1418')
          .path('M-4.500 -88H4.500L0 -83Z', pink)
          .line('M0 -83Q-4 -77 -8 -80M0 -83Q4 -77 8 -80', '#1c1418', 1.6, 0.6)
          .oval(-17, -3, 15, 7, pale)
          .oval(17, -3, 15, 7, pale),
      flip,
    );
  }
  /** Seen from above, swimming to the right. */
  koi(x: number, y: number, s: number, body: string, spots: string, turn = 0): this {
    return this.at(x, y, s, (d) =>
      d
        .raw(`<g transform="rotate(${turn})">`)
        .path('M-66 0Q-112 -34 -128 -26Q-104 -4 -126 24Q-98 22 -66 0Z', body, 0.75)
        .path('M22 -20Q14 -54 -14 -54Q-2 -34 0 -20ZM22 20Q14 54 -14 54Q-2 34 0 20Z', body, 0.75)
        .path('M78 0Q66 -26 20 -26Q-34 -24 -74 0Q-34 24 20 26Q66 26 78 0Z', body)
        .path('M44 -23Q60 -8 40 4Q14 6 12 -12Q18 -27 44 -23ZM-8 22Q-24 4 -44 10Q-46 14 -34 17ZM-20 -20Q-6 -8 -26 -2Q-46 -2 -46 -12Z', spots)
        .dot(62, -11, 3, '#14181c')
        .dot(62, 11, 3, '#14181c')
        .raw('</g>'),
    );
  }
  fish(x: number, y: number, s: number, body: string, stripe: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .path('M-34 0L-62 -22Q-54 0 -62 22Z', body)
          .path('M-8 -20Q4 -40 22 -34Q18 -24 20 -18Z', body)
          .path('M44 0Q30 -28 0 -26Q-28 -20 -40 0Q-28 20 0 26Q30 28 44 0Z', body)
          .path('M8 -25Q0 0 8 26L18 25Q10 0 18 -25ZM-18 -21Q-24 0 -18 21L-9 24Q-15 0 -9 -24Z', stripe)
          .dot(30, -7, 4.6, '#ffffff')
          .dot(31, -7, 2.6, '#0d1418'),
      flip,
    );
  }
  whale(x: number, y: number, s: number, back: string, belly: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .path('M190 -8Q176 -78 70 -84Q-50 -88 -132 -26Q-164 -8 -188 -26Q-216 -58 -250 -54Q-236 -30 -206 -12Q-232 6 -236 32Q-200 30 -180 4Q-150 14 -122 30Q-20 82 100 60Q184 42 190 -8Z', back)
          .path('M190 -8Q184 42 100 60Q-20 82 -122 30Q-40 44 40 34Q130 26 190 -8Z', belly)
          .line('M170 14Q110 40 30 44M158 26Q104 48 36 54M136 40Q96 55 50 62', back, 2.6, 0.6)
          .path('M40 38Q26 92 -24 104Q-20 60 6 38Z', back)
          .dot(134, -18, 5.4, '#0a1020')
          .line('M184 -4Q160 4 146 -4', '#0a1020', 2.4, 0.6),
      flip,
    );
  }

  // ── Stories ───────────────────────────────────────────────────────────────

  ship(x: number, y: number, s: number, hull: string, sail: string, trim: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) => {
        d.line('M-70 -40V-216M10 -40V-262M88 -40V-198M118 -46L186 -92', hull, 6)
          .path('M-108 -192Q-72 -180 -34 -192Q-22 -150 -34 -108Q-72 -96 -108 -108Q-94 -150 -108 -192ZM-38 -238Q10 -224 56 -238Q70 -184 56 -118Q10 -104 -38 -118Q-22 -184 -38 -238ZM56 -176Q90 -164 122 -176Q134 -140 122 -104Q90 -94 56 -104Q68 -140 56 -176Z', sail)
          .path('M10 -262L48 -252L10 -240Z', trim)
          .path('M-142 -72L-118 -42H118L158 -58Q140 6 104 18H-92Q-128 0 -142 -72Z', hull)
          .line('M-118 -26H126', trim, 3.4, 0.8)
          // The skull and crossbones on the main sail
          .line('M-14 -150L34 -128M34 -150L-14 -128', '#e9e6dc', 5)
          .dot(10, -178, 17, '#e9e6dc')
          .rect(1, -168, 18, 14, '#e9e6dc', 3)
          .dot(4, -179, 4.4, sail)
          .dot(16, -179, 4.4, sail);
        for (let i = 0; i < 6; i++) d.rect(-86 + i * 34, -14, 13, 11, trim, 2, 0.8);
      },
      flip,
    );
  }
  sailboat(x: number, y: number, s: number, hull: string, sail: string, jib: string, flip = false): this {
    return this.at(
      x,
      y,
      s,
      (d) =>
        d
          .path('M-4 -14V-128Q-60 -70 -62 -14Z', jib)
          .path('M4 -14V-140Q66 -76 66 -14Z', sail)
          .path('M-68 -8H74Q60 20 42 20H-42Q-58 18 -68 -8Z', hull),
      flip,
    );
  }
  castle(x: number, y: number, s: number, stone: string, light: string, flag: string): this {
    /** The teeth along the top of a wall. */
    const teeth = (x0: number, top: number, w: number) => {
      const n = Math.round(w / 24) * 2 - 1;
      let d = '';
      for (let i = 0; i < n; i += 2) d += `M${f(x0 + (i * w) / n)} ${top + 1}v-15h${f(w / n)}v15Z`;
      return d;
    };
    const towers = [
      [-250, 210, 76],
      [174, 210, 76],
      [-104, 270, 70],
      [40, 320, 78],
    ];
    return this.at(x, y, s, (d) => {
      d.rect(-220, -110, 440, 160, stone).path(teeth(-220, -110, 440), stone);
      for (const [tx, th, tw] of towers) {
        const mid = tx + tw / 2;
        d.rect(tx, -th, tw, th + 50, stone)
          .rect(tx - 7, -th - 4, tw + 14, 16, stone)
          .path(teeth(tx - 7, -th - 4, tw + 14), stone)
          .path(`M${tx + 6} ${-th - 4}L${mid} ${-th - 78}L${tx + tw - 6} ${-th - 4}Z`, flag, 0.9)
          .line(`M${mid} ${-th - 76}v-34`, stone, 4)
          .path(`M${mid + 2} ${-th - 110}l34 9l-34 10Z`, flag)
          .path(`M${mid - 7} ${-th + 60}v-18q7 -14 14 0v18Z`, light);
      }
      d.path('M-30 50V-24Q0 -62 30 -24V50Z', light, 0.55).line('M-15 50V-36M0 50V-44M15 50V-36M-30 4H30M-30 -18H30', stone, 3.4);
      for (const wx of [-170, -140, 130, 160]) d.path(`M${wx} -46v-18q6 -12 12 0v18Z`, light);
    });
  }
  lighthouse(x: number, y: number, s: number, white: string, red: string, dark: string, light: string): this {
    return this.at(x, y, s, (d) =>
      d
        .path('M-34 0L-22 -216H22L34 0Z', white)
        .path('M-31 -52L-28 -104H28L31 -52ZM-25.500 -156L-22 -208H22L25.500 -156Z', red)
        .rect(-32, -226, 64, 12, dark, 3)
        .rect(-18, -262, 36, 38, light, 3)
        .path('M-26 -260L0 -292L26 -260Z', dark)
        .line('M0 -292V-306M-9 -262V-226M9 -262V-226', dark, 4),
    );
  }
  gramophone(x: number, y: number, s: number, wood: string, brass: string, dark: string): this {
    return this.at(x, y, s, (d) =>
      d
        .rect(-92, -56, 184, 56, wood, 6)
        .rect(-102, -10, 204, 16, dark, 5)
        .rect(-78, -44, 156, 30, dark, 4, 0.25)
        .oval(0, -62, 84, 12, dark)
        .oval(0, -65, 26, 4, brass)
        .line('M66 -60Q104 -96 62 -128Q34 -146 26 -166', brass, 12)
        .path('M14 -160Q-10 -232 -118 -256Q-150 -196 -112 -136Q-60 -106 14 -160Q32 -166 30 -152Z', brass)
        .oval(-117, -196, 26, 62, dark, -8, 0.55)
        .line('M20 -160Q-40 -196 -132 -214M20 -158Q-40 -168 -128 -166', dark, 2.6, 0.45)
        .line('M92 -32H118V-52', brass, 6),
    );
  }
}
