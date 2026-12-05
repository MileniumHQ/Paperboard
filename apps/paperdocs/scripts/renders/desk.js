(() => {
  // The landing's computers section (shots.mjs "desk"): an oak table for the
  // models to stand on, the wave that links them, and the command lines on
  // their screens, all built in code for the studio (stage.html).

  // One seeded sequence, so the grain is the same every render.
  function random(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Oak boards running along the table, each its own shade, with wavy grain
  // and the odd knot, drawn once into a texture.
  function woodTexture(THREE, boards) {
    const rand = random(1205);
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1024;
    const ctx = canvas.getContext("2d");
    const tall = canvas.height / boards;
    const tones = ["#c08a55", "#b67f4b", "#c9955f", "#ae7643", "#bd8650"];
    for (let b = 0; b < boards; b++) {
      const y0 = b * tall;
      ctx.fillStyle = tones[b % tones.length];
      ctx.fillRect(0, y0, canvas.width, tall);
      // grain: long, slightly wavy strokes, darker and lighter
      for (let i = 0; i < 38; i++) {
        const y = y0 + rand() * tall;
        const amp = 2 + rand() * 6;
        const freq = 0.002 + rand() * 0.004;
        const phase = rand() * 10;
        ctx.strokeStyle = rand() < 0.65 ? `rgba(92, 52, 22, ${0.12 + rand() * 0.18})` : `rgba(255, 226, 180, ${0.08 + rand() * 0.12})`;
        ctx.lineWidth = 1 + rand() * 2.5;
        ctx.beginPath();
        for (let x = 0; x <= canvas.width; x += 16) {
          const yy = Math.min(y0 + tall - 2, Math.max(y0 + 2, y + Math.sin(x * freq + phase) * amp));
          if (x === 0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      if (rand() < 0.7) {
        // a knot, its rings pulled along the grain
        const kx = rand() * canvas.width;
        const ky = y0 + tall * (0.3 + rand() * 0.4);
        for (let r = 4; r > 0; r--) {
          ctx.strokeStyle = `rgba(90, 48, 18, ${0.16 + 0.08 * (4 - r)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(kx, ky, r * 9, r * 3.4, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      // the seam to the next board
      ctx.fillStyle = "rgba(70, 38, 14, 0.55)";
      ctx.fillRect(0, y0 + tall - 3, canvas.width, 3);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 16;
    return texture;
  }

  /** The table: a thick oak top on four square legs, `width` along x and `depth` along z. */
  function createTable(THREE, { width = 20, depth = 10, thickness = 0.5, height = 5 } = {}) {
    const g = new THREE.Group();
    const top = new THREE.Mesh(
      new THREE.BoxGeometry(width, thickness, depth),
      [
        // the edges in a darker, plain oak; the top and underside take the boards
        new THREE.MeshStandardMaterial({ color: 0x9a6538, roughness: 0.7 }),
        new THREE.MeshStandardMaterial({ color: 0x9a6538, roughness: 0.7 }),
        new THREE.MeshStandardMaterial({ map: woodTexture(THREE, 6), roughness: 0.62 }),
        new THREE.MeshStandardMaterial({ color: 0x8a5a31, roughness: 0.7 }),
        new THREE.MeshStandardMaterial({ color: 0x9a6538, roughness: 0.7 }),
        new THREE.MeshStandardMaterial({ color: 0x9a6538, roughness: 0.7 }),
      ],
    );
    top.position.y = height - thickness / 2;
    top.castShadow = top.receiveShadow = true;
    g.add(top);
    const legM = new THREE.MeshStandardMaterial({ color: 0x8a5a31, roughness: 0.7, flatShading: true });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, height - thickness, 0.55), legM);
        leg.position.set(sx * (width / 2 - 0.7), (height - thickness) / 2, sz * (depth / 2 - 0.7));
        leg.castShadow = leg.receiveShadow = true;
        g.add(leg);
      }
    }
    g.userData.surface = height;
    return g;
  }

  /**
   * The airwave: a glowing ribbon in the air over everything (`ceiling`, the
   * tallest top on the table), through the points above `points` (each one's top, in the order they link),
   * swelling up and down between them, with rings rising off each computer
   * to meet it, spreading as they climb.
   */
  function createWave(THREE, points, { ceiling = -Infinity, lift = 1.1, swell = 0.55, color = 0x7cd4ff } = {}) {
    // over the tallest thing on the table, linked or not
    const high = Math.max(ceiling, ...points.map((p) => p.y)) + lift;
    const meets = points.map((p) => new THREE.Vector3(p.x, high, p.z));
    const path = [];
    meets.forEach((m, i) => {
      path.push(m);
      const next = meets[i + 1];
      if (!next) return;
      const crest = m.clone().lerp(next, 0.5);
      crest.y += i % 2 ? -swell : swell;
      path.push(crest);
    });
    const curve = new THREE.CatmullRomCurve3(path, false, "centripetal");
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 400, 0.07, 10, false), new THREE.MeshBasicMaterial({ color: 0xffffff })));
    for (const [radius, opacity] of [[0.16, 0.5], [0.32, 0.2], [0.55, 0.09]]) {
      g.add(new THREE.Mesh(
        new THREE.TubeGeometry(curve, 400, radius, 12, false),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
      ));
    }
    // the rings off each computer, up to where the ribbon passes over it
    points.forEach((p, i) => {
      const from = p.y + 0.25;
      const to = meets[i].y - 0.3;
      const count = Math.max(2, Math.min(4, Math.round((to - from) / 1.1)));
      for (let k = 0; k < count; k++) {
        const t = count === 1 ? 0 : k / (count - 1);
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.35 + t * 0.55, 0.035, 8, 48),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7 - t * 0.45, depthWrite: false }),
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.set(p.x, from + (to - from) * t, p.z);
        g.add(ring);
      }
    });
    return g;
  }

  /**
   * A screen's picture, `aspect` wide to 1 tall: part of a screenshot
   * (`src`, its `crop` as [left, top, width] in fractions, the height
   * following the screen's shape), or a command line (`terminal`: its title
   * and lines, a line starting "$ " being a command typed at the prompt).
   */
  async function screenCanvas(spec, aspect) {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = Math.round(1600 / aspect);
    const ctx = canvas.getContext("2d");
    if (spec.src) {
      const image = new Image();
      image.src = spec.src;
      await image.decode().catch(() => {
        throw new Error(`render: screen ${spec.src} failed to load`);
      });
      const [left, top, width] = spec.crop ?? [0, 0, 1];
      const sw = width * image.width;
      ctx.drawImage(image, left * image.width, top * image.height, sw, sw / aspect, 0, 0, canvas.width, canvas.height);
      return canvas;
    }
    const { title, lines } = spec.terminal;
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = "#101216";
    ctx.fillRect(0, 0, W, H);
    const bar = H * 0.085;
    ctx.fillStyle = "#1d2027";
    ctx.fillRect(0, 0, W, bar);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(bar * 0.6 + i * bar * 0.5, bar / 2, bar * 0.15, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = "#9aa3b0";
    ctx.font = `600 ${Math.round(bar * 0.42)}px "DejaVu Sans", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, W / 2, bar / 2);
    // as large as the longest line allows, so it reads at a glance
    const size = Math.min((H - bar) / (lines.length + 1.6) / 1.3, (W * 0.9) / (Math.max(...lines.map((l) => l.length)) * 0.62));
    ctx.font = `${Math.round(size)}px "DejaVu Sans Mono", monospace`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    let y = bar + size * 0.9;
    const x = W * 0.05;
    for (const line of lines) {
      if (line.startsWith("$ ")) {
        ctx.fillStyle = "#6cc6ff";
        ctx.fillText("$", x, y);
        ctx.fillStyle = "#f2f4f7";
        ctx.fillText(line.slice(2), x + size * 1.25, y);
      } else {
        ctx.fillStyle = line.startsWith("✓") ? "#5fd38a" : "#a8b1bd";
        ctx.fillText(line, x, y);
      }
      y += size * 1.3;
    }
    // the cursor, waiting on a fresh prompt
    ctx.fillStyle = "#6cc6ff";
    ctx.fillText("$", x, y);
    ctx.fillStyle = "#f2f4f7";
    ctx.fillRect(x + size * 1.25, y + size * 0.05, size * 0.55, size * 1.0);
    return canvas;
  }

  window.createTable = createTable;
  window.createWave = createWave;
  window.screenCanvas = screenCanvas;
})();
