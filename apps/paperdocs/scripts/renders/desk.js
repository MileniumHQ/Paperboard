(() => {
  // The landing's computers section (shots.mjs "desk"): an oak surface for
  // the models to stand on, the network switch and cables that join them, and
  // the command lines on their screens, built in code for the studio
  // (stage.html).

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

  // Oak boards running along the surface, each its own shade, with wavy grain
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
        // a whole number of waves across, so the boards tile without a seam
        const freq = ((2 + Math.floor(rand() * 7)) * Math.PI * 2) / canvas.width;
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
        const kx = 80 + rand() * (canvas.width - 160);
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

  /**
   * The surface: one wide slab of oak boards, `width` along x and `depth`
   * along z, wider than the shot so its ends run out of the picture.
   */
  function createSurface(THREE, { width = 60, depth = 12, thickness = 0.5 } = {}) {
    const edge = new THREE.MeshStandardMaterial({ color: 0x9a6538, roughness: 0.7 });
    const wood = woodTexture(THREE, 6);
    // the boards keep their proportions however wide the slab runs
    wood.wrapS = THREE.RepeatWrapping;
    wood.repeat.set(width / 20, 1);
    const top = new THREE.Mesh(new THREE.BoxGeometry(width, thickness, depth), [
      edge,
      edge,
      new THREE.MeshStandardMaterial({ map: wood, roughness: 0.62 }),
      edge,
      edge,
      edge,
    ]);
    top.position.y = -thickness / 2;
    top.receiveShadow = true;
    const g = new THREE.Group();
    g.add(top);
    return g;
  }

  /**
   * A network switch in the models' navy, its ports along the front (+z),
   * each with a green link light. `userData.ports` are the plug points, left
   * to right, for the cables to run into.
   */
  function createSwitch(THREE, { ports = 8 } = {}) {
    const W = 2.4;
    const H = 0.36;
    const D = 1.1;
    const flat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1, flatShading: true, ...extra });
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), flat(0x173763));
    body.position.y = H / 2 + 0.03;
    g.add(body);
    // rubber feet, so it sits a hair off the wood
    for (const x of [-W / 2 + 0.2, W / 2 - 0.2]) {
      for (const z of [-D / 2 + 0.2, D / 2 - 0.2]) {
        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.16), flat(0x0c1e3a));
        foot.position.set(x, 0.015, z);
        g.add(foot);
      }
    }
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(W - 0.12, H - 0.1, 0.02), flat(0x2a6fd6));
    fascia.position.set(0, H / 2 + 0.03, D / 2 + 0.01);
    g.add(fascia);
    const portMat = flat(0x0c1e3a);
    const lightMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x73ff99, emissiveIntensity: 1.2 });
    const span = W - 0.7;
    g.userData.ports = [];
    for (let i = 0; i < ports; i++) {
      const x = -span / 2 + (span * i) / (ports - 1);
      const port = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.13, 0.04), portMat);
      port.position.set(x, H / 2 + 0.01, D / 2 + 0.02);
      g.add(port);
      const light = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.02), lightMat);
      light.position.set(x, H / 2 + 0.11, D / 2 + 0.03);
      g.add(light);
      g.userData.ports.push(new THREE.Vector3(x, H / 2 + 0.01, D / 2 + 0.04));
    }
    return g;
  }

  /**
   * A cable through `points` (Vector3s, the first and last its plugs), with a
   * plug at each end. Between the plugs it lies on the surface.
   */
  function createCable(THREE, points, { radius = 0.045, color = 0x1f2430 } = {}) {
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.05 });
    const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(64, points.length * 24), radius, 10, false), mat);
    tube.castShadow = true;
    tube.receiveShadow = true;
    const g = new THREE.Group();
    g.add(tube);
    for (const [at, toward] of [[points[0], points[1]], [points[points.length - 1], points[points.length - 2]]]) {
      const plug = new THREE.Mesh(new THREE.BoxGeometry(radius * 3.4, radius * 3, radius * 6), new THREE.MeshStandardMaterial({ color: 0xd8dde6, roughness: 0.4 }));
      plug.position.copy(at);
      plug.lookAt(toward);
      plug.translateZ(radius * 2);
      plug.castShadow = true;
      g.add(plug);
    }
    return g;
  }

  /**
   * A screen's picture, `aspect` wide to 1 tall: part of a screenshot
   * (`src`, with `fit` the [left, top, right, bottom] box in fractions that
   * must show, centred and grown to the screen's shape), or a command line (`terminal`: its title
   * and lines, a line starting "$ " being a command typed at the prompt,
   * wrapped at `columns`).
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
      const [left, top, right, bottom] = spec.fit ?? [0, 0, 1, 1];
      const bw = (right - left) * image.width;
      const bh = (bottom - top) * image.height;
      const sw = Math.max(bw, bh * aspect);
      const sh = sw / aspect;
      const cx = ((left + right) / 2) * image.width;
      const cy = ((top + bottom) / 2) * image.height;
      ctx.drawImage(image, cx - sw / 2, cy - sh / 2, sw, sh, 0, 0, canvas.width, canvas.height);
      return canvas;
    }
    const { title } = spec.terminal;
    // long output wraps at the window's width, as a terminal would
    const columns = spec.terminal.columns ?? Math.max(...spec.terminal.lines.map((l) => l.length));
    const lines = spec.terminal.lines.flatMap((line) => {
      const rows = [];
      let row = "";
      for (const word of line.split(" ")) {
        if (row && row.length + 1 + word.length > columns) {
          rows.push(row);
          row = word;
        } else row = row ? `${row} ${word}` : word;
      }
      return [...rows, row];
    });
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
    const size = Math.min((H - bar) / (lines.length + 1.6) / 1.3, (W * 0.88) / ((columns + 2) * 0.62), H / 9);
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
        ctx.fillStyle = "#a8b1bd";
        ctx.fillText(line, x, y);
      }
      y += size * 1.3;
    }
    // the cursor, after the last command as if it were just typed, or on a
    // fresh prompt under what it printed
    const last = lines[lines.length - 1];
    if (last.startsWith("$ ")) {
      y -= size * 1.3;
      ctx.fillStyle = "#f2f4f7";
      ctx.fillRect(x + size * 1.25 + ctx.measureText(`${last.slice(2)} `).width, y + size * 0.05, size * 0.55, size * 1.0);
    } else {
      ctx.fillStyle = "#6cc6ff";
      ctx.fillText("$", x, y);
      ctx.fillStyle = "#f2f4f7";
      ctx.fillRect(x + size * 1.25, y + size * 0.05, size * 0.55, size * 1.0);
    }
    return canvas;
  }

  window.createSurface = createSurface;
  window.createSwitch = createSwitch;
  window.createCable = createCable;
  window.screenCanvas = screenCanvas;
})();
