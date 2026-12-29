//! Draws one frame of the five pixel companions on the composer rim.
const ink = "#222232",
  white = "#fffdf4",
  mint = "#53eed0",
  blue = "#5575f4",
  pink = "#ff867b",
  gold = "#ffbd42";
export function draw(
  c: HTMLCanvasElement,
  i: number,
  a: number,
  t: number,
  portrait: HTMLImageElement,
  look: number,
  tap: number,
) {
  const g = c.getContext("2d")!,
    wave = (f: number) => Math.sin(t * f + i * 0.45),
    step = wave(12) > 0 ? 1 : 0;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, c.width, c.height);
  g.scale(c.width / 48, c.height / 48);
  g.translate(0, 6);
  function r(x: number, y: number, w: number, h: number, col = ink) {
    g.fillStyle = col;
    g.fillRect(Math.round(x), Math.round(y), w + 0.14, h + 0.16);
  }
  function tile(x: number, y: number, w: number, h: number, col: string) {
    r(x + 1, y, w - 2, h);
    r(x, y + 1, w, h - 2);
    r(x + 1, y + 1, w - 2, h - 2, col);
  }
  function star(x: number, y: number, color: string) {
    r(x - 2, y, 5, 1, color);
    r(x, y - 2, 1, 5, color);
  }
  const clay = "#df7953";
  let x =
    24 +
    (a === 11
      ? 8 * wave(3)
      : a === 8
        ? 2 * wave(33)
        : a === 2
          ? 2 * wave(4)
          : 0);

  const cycle =
    (t * ([4, 5, 14, 16, 17].includes(a) ? 2.3 : a === 9 ? 0.42 : 1.15) +
      i * 0.035) %
    1;
  const strong = [7, 10, 11, 17, 20, 21, 28].includes(a);
  const k = strong ? 1 : a === 9 ? 0.18 : a === 0 ? 0.32 : 0.62;
  const u = Math.max(0, Math.min(1, (cycle - 0.17) / 0.45));
  const arc = 4 * u * (1 - u);
  const pulse = (p: number, w: number) => Math.exp(-(((cycle - p) / w) ** 2));
  const bounce =
    k *
    (-0.22 * pulse(0.12, 0.067) +
      0.155 * pulse(0.25, 0.062) -
      0.22 * pulse(0.65, 0.055) +
      0.09 * pulse(0.75, 0.05) -
      0.035 * pulse(0.85, 0.045));

  const lift = Math.min(
    i === 3 ? 5 : 8,
    arc * (strong ? 6.6 : a === 9 ? 0 : 2.5 * k) +
      tap * 7 +
      (a === 11 ? step : 0),
  );
  const lean =
    wave(a === 8 ? 26 : 6) *
    (a === 2 ? 0.16 : a === 1 ? 0.12 : a === 8 ? 0.14 : 0.046 * k);

  let y = a === 4 ? 31 : [3, 5, 13, 15, 24].includes(a) ? 33 : 38;
  const desk = a === 4 ? g.getTransform().translate(24, y) : null;
  g.save();
  g.translate(x, y - lift);
  g.rotate(lean);
  g.scale(
    1 - bounce * 0.78,
    Math.min(1 + bounce, (y + 5 - lift) / (i === 3 ? 30 : 27)),
  );

  const accent = ["#30313b", "#38383b", "#5593fc", "#4779fa"][i];
  g.save();
  g.translate(
    0,
    (a === 9 ? 2 : a === 3 ? 1 : 0) +
      wave(a === 4 ? 10 : 3) * 0.85 +
      (i === 2 ? wave(4) * 1.9 : 0),
  );
  if (i === 4) {
    r(-11, -19, 22, 15, clay);
  } else if (i === 0) {
    for (let j = 0; j < 23; j++) {
      let w = [8, 10, 11][Math.min(j, 22 - j)] ?? 12;
      r(-w, j - 23, 2 * w, 1, "#080809");
    }
    for (let j = 0; j < 16; j++) {
      let w = Math.min(7, 2 * Math.min(j, 15 - j) + 1);
      r(-w, j - 22, w, 1, j < 4 || j >= 12 ? "#989898" : "#454545");
      r(0, j - 22, w, 1, "#454545");
      if (j >= 4) {
        r(0, j - 22, Math.ceil(((16 - j) * 7) / 12), 1, "#dedede");
        if (j < 8) r(-w + 2 * (j - 4), j - 22, 2 * w - 2 * (j - 4), 1, "#fff");
        if (j >= 8 && j < 12)
          r(-2 - 2 * (j - 8), j - 22, 2 + 2 * (j - 8), 1, "#999");
      }
    }
  } else if (i === 1) {
    r(-9, -21, 18, 21, "#171719");
    r(-5, -17, 10, 13, "#fafafa");
    r(-5, -17, 10, 4, "#b6b6b8");
    r(-5, -5, 10, 1, "#e3e3e6");
  } else if (i === 3) {
    g.drawImage(portrait, 34, 86, 46, 46, -5.75, -8, 11.5, 11.5);
    g.save();
    g.translate(0, -6.5);
    g.rotate(
      a === 1
        ? -0.21 + 0.055 * wave(4)
        : a === 2
          ? 0.17 * wave(5)
          : 0.045 * wave(4),
    );
    g.drawImage(portrait, 0, 0, 112, 90, -14, -22.5, 28, 22.5);
    g.restore();
  } else {
    const palette = [
      "#ff595f",
      "#ff8051",
      "#ffae49",
      "#f9cf54",
      "#a3d575",
      "#52caa1",
      "#47bbcb",
      "#439df7",
      "#417ef9",
      "#586ef7",
    ];
    const widths = [
      3, 4, 5, 6, 6, 7, 7, 8, 8, 8, 9, 9, 9, 10, 10, 11, 11, 12, 13, 13, 13,
    ];
    const cut = [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 5, 6, 7, 8, 8, 9, 10, 11, 12,
    ];
    widths.forEach((w, j) => {
      let k = cut[j];
      for (let d of [-1, 1])
        r(d < 0 ? -w : k, j - 21, w - k, 1, palette[Math.floor((j * 9) / 20)]);
    });
  }
  const eye = i === 3 ? "#98efff" : i === 0 ? white : ink,
    dir = [12, 14, 16, 19, 22, 26, 27].includes(a)
      ? -1
      : [17, 18, 20, 21, 23, 25, 28].includes(a)
        ? 1
        : a === 2
          ? Math.round(wave(4))
          : a === 3
            ? Math.round(wave(8))
            : a === 1
              ? 1
              : look;
  for (let d of [-1, 1]) {
    let ex = d * (i === 0 ? 3 : 2) - 1 + dir,
      ey =
        (i === 3 ? -16 : i === 2 ? -16 : i === 1 ? -11 : -5) +
        (a === 3 ? 1 : a === 1 ? -1 : 0);
    if (i === 4) {
      ex = d * 6 - 1 + dir;
      ey = -15 + (a === 3 ? 2 : a === 1 ? -1 : 0);
      if (a === 8) {
        for (let k = 0; k < 3; k++) {
          r(ex + k, ey + k, 1, 1);
          r(ex + 2 - k, ey + k, 1, 1);
        }
      } else if (a === 7) {
        r(ex, ey, 2, 1);
        r(ex - 1, ey + 1, 1, 1);
        r(ex + 2, ey + 1, 1, 1);
      } else if (a === 9 || t % 2.25 > 2.1) r(ex - 1, ey + 3, 4, 1);
      else r(ex, ey, 2, 5, "#391e17");
      continue;
    }
    if (i === 3) {
      if ([7, 8, 9].includes(a) || (t + 0.35) % 3.7 < 0.14) {
        r(-6, -18, 13, 7, "#1b336b");
        for (let side of [-1, 1]) {
          let xx = side * 3 - 1;
          if (a === 7) {
            r(xx, -16, 2, 1, mint);
            r(xx - 1, -15, 1, 1, mint);
            r(xx + 2, -15, 1, 1, mint);
          } else if (a === 8) {
            for (let j = 0; j < 3; j++) {
              r(xx + j, -16 + j, 1, 1, pink);
              r(xx + 2 - j, -16 + j, 1, 1, pink);
            }
          } else r(xx, -14, 3, 1, "#9bfaff");
        }
      }
      break;
    }
    if (a === 8) {
      for (let j = 0; j < 3; j++) {
        r(ex + j, ey + j, 1, 1, pink);
        r(ex + 2 - j, ey + j, 1, 1, pink);
      }
    } else if (a === 7) {
      r(ex, ey, 2, 1, eye);
      r(ex - 1, ey + 1, 1, 1, eye);
      r(ex + 2, ey + 1, 1, 1, eye);
    } else if (a === 9 || (t + i * 0.5) % 3.4 < 0.13) r(ex, ey + 2, 3, 1, eye);
    else if (i === 3) {
      if (d < 0)
        for (let k = 0; k < 5; k++)
          r(ex + 2 - Math.abs(2 - k), ey + k, 2, 1, eye);
      else r(ex - 1, ey + 3, 5, 2, eye);
    } else r(ex, ey, 2, 4, eye);
  }
  g.restore();
  const strike = wave(15);
  function typingHand(side: number) {
    const press = side * strike;
    const target = desk!.transformPoint({
      x: side * (6 + wave(5) * 0.7),
      y: -1.4 + press * 2.2,
    });
    return g.getTransform().inverse().transformPoint(target);
  }
  const palms = [];
  if (i === 3)
    for (const side of [-1, 1]) {
      const right = side > 0;
      let x = side * 7,
        y = 1;
      if (a === 4) {
        const hand = typingHand(side);
        x = hand.x;
        y = hand.y;
      }
      if (a === 1 && right) {
        x = 4;
        y = -7;
      }
      if (a === 2 && right) {
        x = 13 + wave(4) * 3;
        y = -3;
      }
      if ([3, 5, 15, 24].includes(a)) {
        x =
          side * (a === 15 ? 12 : a === 24 ? 8 : 10) +
          (a === 24 ? wave(5) * 4 : 0);
        y = a === 3 ? 2 : 0;
      }
      if (a === 6 && right) {
        x = 13;
        y = -6 + wave(6) * 2;
      }
      if (a === 7) {
        x = side * 15;
        y = -10 - arc * 4;
      }
      if (a === 10 && right) {
        x = 15 + wave(10) * 1.6;
        y = -12 + wave(7) * 3;
      }
      if (a === 11) y += side * wave(12) * 2;
      if ([12, 16, 19, 22].includes(a) && !right) {
        x = -7;
        y = -10 + (Math.floor(t * 4) % 4) * 2;
      }
      if (a === 13) {
        x = side * 10;
        y = -1 + wave(8 + side);
      }
      if (a === 14 && !right) {
        x = -11 + (Math.floor(t * 12) % 7);
        y = -11 + (Math.floor(t * 4) % 4) * 2;
      }
      if ([17, 18, 20, 21, 23, 25, 28].includes(a) && right) {
        x = 11;
        y = -4 + wave(5);
      }
      if ([26, 27].includes(a) && !right) {
        x = -9;
        y = -4;
      }
      if (a === 29) {
        x = side * (10 + (Math.floor(t * 4) % 4) * 2);
        y = -5;
      }
      const sx = side * 4,
        sy = -5 + wave(a === 4 ? 10 : 3) * 0.85;
      const elbow = side * Math.min(13, Math.max(8, Math.abs(x) + 1));
      g.save();
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(sx, sy);
      g.quadraticCurveTo(elbow, (sy + y) / 2 + 2, x, y);
      for (const [w, color] of [
        [4.4, "#162149"],
        [3.3, "#426be1"],
        [1.9, "#5888ff"],
      ] as const) {
        g.lineWidth = w;
        g.strokeStyle = color;
        g.stroke();
      }
      g.restore();
      palms.push({ side, x, y });
    }
  if (a === 1)
    for (let j = 0; j < 3; j++)
      r(7 + j * 3, -23 - (Math.floor(t * 4) % 3 === j ? 2 : 0), 2, 2, blue);
  if (a === 2) {
    let z = 9 + wave(4) * 3;
    tile(z - 4, -13, 9, 9, "#bceaff");
    r(z - 2, -11, 2, 2, white);
    for (let j = 0; j < 5; j++) r(z + 3 + j, -6 + j, 2, 2);
  }
  if (a === 3) {
    tile(-10, 0, 20, 9, white);
    r(0, 1, 1, 7);
    for (let j of [-8, 2])
      for (let k = 0; k < 3; k++)
        r(j, 2 + k * 2, 6, 1, k === Math.floor(t * 5) % 3 ? blue : "#b3bbd6");
  }
  if (a === 4) {
    g.save();
    g.setTransform(desk!);
    function rect(x: number, y: number, w: number, h: number, color: string) {
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    }
    rect(-17, 7, 34, 4, "#27283c");
    rect(-16, 8, 32, 2, "#636d86");
    for (let row = 0; row < 3; row++) {
      let w = 15 + row;
      rect(-w, row * 3 - 1, w * 2, 4, "#27283c");
      rect(1 - w, row * 3, w * 2 - 2, 3, "#818da4");
    }
    function key(
      x: number,
      row: number,
      w: number,
      color: string,
      down = false,
    ) {
      const y = row * 3;
      rect(x, y + 0.5, w, 2.25, "#444e69");
      rect(
        x,
        y + (down ? 0.75 : 0),
        w,
        down ? 1.75 : 2,
        down ? "#439aff" : color,
      );
      if (down) rect(x, y + 0.75, w, 0.5, "#97edff");
    }
    const ivory = "#fffdf5",
      mod = "#cdd6eb";
    for (let j = 0; j < 9; j++)
      key(-13.25 + j * 3, 0, 2.5, j === 0 ? "#ff8674" : ivory);
    key(-14.5, 1, 3.75, mod);
    for (let j = -3; j <= 3; j++)
      key(
        j * 3 - 1.25,
        1,
        2.5,
        ivory,
        Math.abs(j) === 2 && strike * Math.sign(j) > 0.48,
      );
    key(10.75, 1, 3.75, "#89b3ff");
    for (let x of [-15, -11, 7.75, 11.75]) key(x, 2, 3.25, mod);
    key(-7, 2, 14, ivory);
    rect(12, 9, 2, 0.65, "#69ffd7");
    g.restore();
  }
  if (a === 5) {
    g.save();
    g.translate(0, 5);
    tile(-10, -7, 20, 10, ink);
    r(-8, -5, 2, 1, mint);
    r(-6, -4, 2, 1, mint);
    r(-8, -3, 2, 1, mint);
    r(-3, -3, 1 + (Math.floor(t * 12) % 10), 1, mint);
    g.restore();
  }
  if (a === 6) {
    g.save();
    g.translate(0, Math.round(wave(6) * 2));
    r(13, -16, 1, 12);
    tile(9, -22, 9, 10, gold);
    r(13, -20, 1, 4);
    r(13, -15, 1, 1);
    g.restore();
  }
  if (a === 7 || a === 8) {
    star(-15, -15 + wave(6) * 3, a === 7 ? gold : pink);
    star(14, -18 - wave(6) * 2, a === 7 ? mint : pink);
  }
  if (a === 9)
    for (let j = 0; j < 2; j++) {
      let x = 10 + 5 * j,
        y = -19 - 4 * j + wave(3);
      r(x, y, 4, 1);
      r(x + 2, y + 1, 1, 1);
      r(x + 1, y + 2, 1, 1);
      r(x, y + 3, 4, 1);
    }
  const phase = Math.floor(t * 4) % 4,
    green = "#1aae8a",
    red = "#ed5366",
    violet = "#8266eb";
  function check(x: number, y: number, col: string) {
    for (let j = 0; j < 5; j++)
      r(x + j, y + (j < 2 ? j : 4 - j) - Number(j >= 2), 1, 2, col);
  }
  function arrow(x: number, y: number, d: number, col: string) {
    r(x - 1, y - 3, 2, 7, col);
    for (let j = 0; j < 4; j++)
      r(x - 1 - j, y + d * (3 - j), 2 + j * 2, 1, col);
  }
  function page(x: number, y: number) {
    tile(x, y, 12, 14, white);
    for (let j = 0; j < 4; j++)
      r(x + 2, y + 3 + j * 2, 8 - (j % 2) * 3, 1, "#adb6ce");
  }
  function spark(x: number, y: number, col: string) {
    for (let k = 0; k < 4; k++) {
      let u = t * 4 + k * 1.57;
      r(x + Math.cos(u) * 5, y + Math.sin(u) * 5, 2, 2, col);
    }
  }
  if (a === 12) {
    tile(-19, -15, 14, 16, white);
    for (let j = 0; j < 3; j++) {
      r(-13, -12 + 4 * j, 6, 1, ink);
      if (phase > j) check(-18, -12 + j * 4, green);
    }
  }
  if (a === 13) {
    for (let k = 0; k < 3; k++) {
      let v = k * 5 - 12;
      tile(v, -7 + (phase === k ? -4 : 0), 10, 10, white);
    }
    tile(-13, -1, 26, 9, gold);
    r(-11, -3, 8, 2, gold);
  }
  if (a === 14) {
    g.save();
    g.translate(-3, 1);
    page(-19, -13);
    let u = -16 + (Math.floor(t * 12) % 7),
      v = -10 + phase * 2;
    for (let k = 0; k < 8; k++)
      r(u + k, v - k, 3, 2, k === 0 ? ink : k === 7 ? red : gold);
    g.restore();
  }
  if (a === 15) {
    g.save();
    g.translate(0, 4);
    tile(-13, -6, 26, 9, white);
    r(-11, -4, 4, 1, red);
    r(-11, -1, 4, 1, green);
    r(-10, -2, 1, 3, green);
    r(-5, -4, 13, 1, red);
    r(-5, -1, 3 + phase * 4, 1, green);
    r(-12 + (Math.floor(t * 12) % 23), -5, 1, 7, blue);
    g.restore();
  }
  if (a === 16) {
    tile(-20, -17, 14, 18, ink);
    for (let j = 0; j < 3; j++) {
      let v = -14 + 5 * j;
      r(-13, v, 5, 1, white);
      if (j < phase) check(-19, v, mint);
      else r(-18, v, 2, 2, j === phase ? gold : "#777888");
    }
  }
  if (a === 17) {
    for (let j = 0; j < 3; j++) {
      let v =
        -2 - j * 5 - (j === phase ? Math.round(Math.abs(wave(10)) * 3) : 0);
      tile(9, v, 11, 6, [blue, violet, gold][j]);
      r(12, v + 1, 3, 2, white);
    }
  }
  if (a === 18) {
    let v = -14 + wave(10) * 2;
    tile(10, v, 9, 8, red);
    r(13, v + 2, 1, 2, white);
    r(16, v + 2, 1, 2, white);
    for (let k of [0, 3, 6]) {
      r(8, v + k, 2, 1);
      r(19, v + k, 2, 1);
    }
    r(8, v + phase * 2, 13, 1, mint);
  }
  if (a === 19) {
    tile(-19, -16, 15, 15, white);
    r(-18, -15, 13, 3, blue);
    r(-17, -14, 2, 1, white);
    for (let j = 0; j < 3; j++)
      r(-17, -11 + j * 3, 5 + ((j + phase) % 3) * 2, 1, ink);
    let u = -11 + wave(5) * 3;
    for (let j = 0; j < 6; j++) r(u, -9 + j, j + 1, 1, blue);
  }
  if (a === 20 || a === 21) {
    const d = a === 20 ? -1 : 1;
    tile(-9, -2, 18, 6, ink);
    r(-7, 0, 2 + phase * 4, 2, d < 0 ? mint : gold);
    arrow(15, -12 + d * (phase * 2 - 3), d, d < 0 ? blue : violet);
  }
  if (a === 22) {
    r(-16, -18, 2, 16);
    for (let j = 0; j < 3; j++) {
      tile(-18, -19 + 6 * j, 6, 5, j === phase ? mint : white);
    }
    r(-12, -11, 4, 1, green);
    r(-10, -13, 1, 5, green);
  }
  if (a === 23) {
    for (let j = 0; j < 8; j++) {
      let z = (j * Math.PI) / 4;
      r(
        14 + Math.cos(z) * 5,
        -15 + Math.sin(z) * 5,
        3,
        3,
        j === Math.floor(t * 8) % 8 ? gold : blue,
      );
    }
    tile(10, -18, 10, 9, white);
    r(12, -15, 6, 2, green);
  }
  if (a === 24) {
    g.save();
    g.translate(0, 12);
    let u = Math.round(4 * wave(5));
    tile(-8 + u, -14, 16, 12, white);
    r(-6 + u, -12, 12, 3, blue);
    r(-5 + u, -7, 8, 1, ink);
    r(-5 + u, -5, 5, 1, ink);
    arrow(16, -18 + wave(6) * 2, -1, green);
    g.restore();
  }
  if (a === 25) {
    let v = -18 + wave(5) * 2;
    tile(7, v, 15, 10, white);
    r(10, v + 9, 3, 3);
    for (let k = 0; k < 3; k++)
      r(10 + k * 4, v + 4 - (k === phase ? 2 : 0), 2, 2, blue);
  }
  if (a === 26) {
    tile(-20, -16, 13, 14, gold);
    r(-17, -13, 2, 8);
    r(-12, -13, 2, 8);
  }
  if (a === 27) {
    tile(-19, -17, 15, 14, white);
    for (let k = 0; k < 9; k++) {
      let u = (((k + Math.floor(t * 8)) % 12) * Math.PI) / 6;
      r(
        -12 + 4 * Math.cos(u),
        -11 + 4 * Math.sin(u),
        2,
        2,
        k === 8 ? gold : blue,
      );
    }
  }
  if (a === 28) {
    let v = -11 + wave(4) * 2;
    tile(9, v, 12, 10, green);
    r(11, v - 4, 8, 5);
    r(13, v - 2, 4, 3, white);
    r(14, v + 3, 2, 4, white);
    spark(14, v - 4, gold);
  }
  if (a === 29) {
    let u = phase * 2;
    tile(-17 - u, -10, 9, 7, ink);
    tile(8 + u, -10, 9, 7, ink);
    r(-11 - u, -8, 4, 1, ink);
    r(-11 - u, -6, 4, 1, ink);
    for (let k = 0; k < 5; k++) {
      r(k - 2, -10 + k, 1, 1, red);
      r(2 - k, -10 + k, 1, 1, red);
    }
  }
  if (i === 3)
    for (const { side, x, y } of palms) {
      g.save();
      g.translate(x, y);
      g.scale(side, 1);
      g.beginPath();
      g.ellipse(0, 0, 2.2, 1.94, -0.25, 0, Math.PI * 2);
      g.fillStyle = "#5585fc";
      g.fill();
      g.lineWidth = 0.5;
      g.strokeStyle = "#162149";
      g.stroke();
      g.beginPath();
      g.ellipse(-0.45, -0.65, 1.05, 0.42, -0.22, 0, Math.PI * 2);
      g.fillStyle = "#91b7ff";
      g.fill();
      g.restore();
    }
  else
    for (let d of [-1, 1]) {
      let px = d * 7,
        py = 1;
      if (a === 3 || a === 5) py = 1;
      if (a === 4) {
        const hand = typingHand(d);
        px = hand.x;
        py = hand.y - 0.6;
      }
      if (a === 1 && d === 1) {
        px = 4;
        py = -4;
      }
      if (a === 10 && d === 1) {
        px = 14 + wave(10) * 2;
        py = -12 + wave(7) * 4;
      }
      if (a === 7) {
        py = -13 - arc * 4;
        px = d * 15;
      }
      if (a === 6 && d === 1) px = 13;
      if ([12, 16, 19, 22].includes(a) && d === 1) {
        px = -5;
        py = -12 + phase * 3;
      }
      if (a === 13) {
        px = d * 11;
        py = -1 + wave(8 + d) * 2;
      }
      if (a === 14 && d === 1) {
        px = -13 + (Math.floor(t * 12) % 7);
        py = -14 + phase * 2;
      }
      if (a === 15) {
        px = d * 12;
        py = 0;
      }
      if ([17, 18, 20, 21, 23, 25, 28].includes(a) && d === 1) {
        px = 13;
        py = -5 + wave(5) * 2;
      }
      if (a === 24) {
        px = d * 8 + wave(5) * 4;
        py = 0;
      }
      if (a === 29) {
        px = d * (13 + phase * 2);
        py = -5;
      }
      if (a === 11) py += d * wave(12) * 3;
      if (i === 4) {
        if (a === 10 && d === 1) {
          px = 15 + wave(11) * 3;
          py = -16 + wave(7) * 4;
        }
        if (a === 7) {
          px = 16 * d;
          py = -17 - arc * 4;
        }
        if (a === 11) py += d * wave(12) * 3;
        if (a === 4) py += 0.6;
        g.save();
        g.translate(d * 9, -9);
        const dx = px - d * 9,
          dy = py + 9 - (a === 4 ? 0 : arc * 2 * k);
        g.rotate(Math.atan2(dy, dx));
        g.fillStyle = clay;
        g.fillRect(0, -2, Math.hypot(dx, dy) + 2, 4);
        g.restore();
        continue;
      }
      if (a !== 4) py -= arc * 2 * k;
      tile(px - 2, py - 1, 5, 5, accent);
      r(px - 1, py, 2, 1, i === 2 ? "#95d6ff" : "#747783");
    }
  g.restore();
}
