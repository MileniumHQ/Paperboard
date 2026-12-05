(() => {
  // The landing cover's city (shots.mjs "city"), built in code: flat-shaded
  // boxes on a block of pavement, streets between them, trees along the
  // avenue. The tallest towers carry a panel's icon on
  // their roof, built as the branding's stacked tiles (branding/icons/README.md)
  // with real thickness: the back tile behind and down to the right, the front
  // tile printed with its glyph, both slabs with softened edges.

  // One seeded sequence, so every render of the city is the same city.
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

  // Facades in the sunset's own range, cool to warm, so the city sits in
  // the sky's light instead of on top of it.
  const FACADES = [0x4c4f9e, 0x6f6fd0, 0x8f82e0, 0x3f8f9a, 0xf2e2c6, 0xf3b28f, 0xe98a8a, 0xd8668a, 0xb76fb8];
  const GLASS = 0xffe6b0;
  const C = {
    pavement: 0xeadbd0,
    plinth: 0xb98aa0,
    road: 0x5a4f6e,
    marking: 0xfff4dc,
    park: 0x79c27a,
    trunk: 0x8a5a44,
    leaves: [0x4fae6a, 0x63bf72, 0x3f9d61],
    roof: 0x3c3654,
  };

  function std(THREE, color, extra = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05, flatShading: true, ...extra });
  }

  function box(THREE, w, h, d, m, x, y, z) {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y + h / 2, z);
    o.castShadow = true;
    o.receiveShadow = true;
    return o;
  }

  // ---- the panel icons ----

  // The tiles in the icon's own 875 canvas (y down), as three.js shapes (y up).
  function tileShape(THREE, x, y, size, radii) {
    // radii: top-left, top-right, bottom-right, bottom-left
    const [tl, tr, br, bl] = radii;
    const s = new THREE.Shape();
    const Y = (v) => -v;
    s.moveTo(x + tl, Y(y));
    s.lineTo(x + size - tr, Y(y));
    s.quadraticCurveTo(x + size, Y(y), x + size, Y(y + tr));
    s.lineTo(x + size, Y(y + size - br));
    s.quadraticCurveTo(x + size, Y(y + size), x + size - br, Y(y + size));
    s.lineTo(x + bl, Y(y + size));
    s.quadraticCurveTo(x, Y(y + size), x, Y(y + size - bl));
    s.lineTo(x, Y(y + tl));
    s.quadraticCurveTo(x, Y(y), x + tl, Y(y));
    return s;
  }

  function fillOf(svg, layer) {
    const shape = svg.querySelector(`#${layer} [fill]:not([fill^="url"])`);
    if (!shape) throw new Error(`render: icon has no plain fill in ${layer}`);
    return shape.getAttribute("fill");
  }

  // The front tile's face: the icon with its back tile left out, cropped to
  // the 800 front tile.
  async function faceTexture(THREE, svgText) {
    const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
    doc.querySelector("#layer-1")?.remove();
    const root = doc.documentElement;
    root.setAttribute("viewBox", "0 0 800 800");
    root.setAttribute("width", "1024");
    root.setAttribute("height", "1024");
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: "image/svg+xml" }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1024;
      canvas.getContext("2d").drawImage(image, 0, 0, 1024, 1024);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 16;
      // ExtrudeGeometry's caps take their uv from the shape's own units
      texture.repeat.set(1 / 800, 1 / 800);
      texture.offset.set(0, 1);
      return texture;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function panelIcon(THREE, name, size) {
    const response = await fetch(`/branding/icons/${name}.svg`);
    if (!response.ok) throw new Error(`render: icon ${name} failed to load`);
    const text = await response.text();
    const svg = new DOMParser().parseFromString(text, "image/svg+xml");
    const front = new THREE.Color(fillOf(svg, "layer-2"));
    const back = new THREE.Color(fillOf(svg, "layer-1"));

    // a slab a tenth of the tile deep, its edges rounded off
    const depth = 80;
    const bevel = { bevelEnabled: true, bevelThickness: 22, bevelSize: 22, bevelSegments: 3, curveSegments: 18 };
    const icon = new THREE.Group();

    const backGeometry = new THREE.ExtrudeGeometry(tileShape(THREE, 75, 75, 800, [150, 150, 225, 150]), { depth, ...bevel });
    const backTile = new THREE.Mesh(backGeometry, std(THREE, back));
    backTile.position.z = -depth - 2 * bevel.bevelThickness;
    icon.add(backTile);

    // lit a little from within, so the glyph reads as the icon's own white
    const print = await faceTexture(THREE, text);
    const face = std(THREE, 0xffffff, { map: print, emissive: 0xffffff, emissiveMap: print, emissiveIntensity: 0.3, flatShading: false, roughness: 0.55 });
    const frontGeometry = new THREE.ExtrudeGeometry(tileShape(THREE, 0, 0, 800, [150, 150, 150, 150]), { depth, ...bevel });
    const frontTile = new THREE.Mesh(frontGeometry, [face, std(THREE, front)]);
    icon.add(frontTile);

    icon.traverse((o) => {
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
    });
    // the 875 canvas to `size`, standing on its lower edge, centred on x
    const k = size / 875;
    icon.scale.setScalar(k);
    const holder = new THREE.Group();
    icon.position.set((-875 / 2) * k, 875 * k, 0);
    holder.add(icon);
    return holder;
  }

  // ---- the buildings ----

  // A building: its body, a roof cap a touch wider, and glazing that wraps it
  // floor by floor (ribbons) or runs up its faces between piers (columns).
  function building(THREE, rand, { w, d, h, color, style }) {
    const g = new THREE.Group();
    const body = std(THREE, color);
    const glass = std(THREE, GLASS, { emissive: GLASS, emissiveIntensity: 0.18, roughness: 0.35 });
    g.add(box(THREE, w, h, d, body, 0, 0, 0));
    g.add(box(THREE, w + 0.14, 0.18, d + 0.14, std(THREE, new THREE.Color(color).multiplyScalar(0.82)), 0, h, 0));
    const floor = 0.95;
    const floors = Math.floor((h - 0.7) / floor);
    if (style === "ribbons") {
      for (let i = 0; i < floors; i++) {
        g.add(box(THREE, w + 0.1, floor * 0.4, d + 0.1, glass, 0, 0.6 + i * floor, 0));
      }
    } else {
      // columns on every face, the piers left in the body's colour
      const across = (span) => Math.max(2, Math.round(span / 0.85));
      const tall = h - 1.1;
      const nx = across(w);
      const nz = across(d);
      for (let i = 0; i < nx; i++) {
        const x = -w / 2 + (w / nx) * (i + 0.5);
        g.add(box(THREE, (w / nx) * 0.45, tall, d + 0.1, glass, x, 0.6, 0));
      }
      for (let i = 0; i < nz; i++) {
        const z = -d / 2 + (d / nz) * (i + 0.5);
        g.add(box(THREE, w + 0.1, tall, (d / nz) * 0.45, glass, 0, 0.6, z));
      }
    }
    // a little rooftop plant on some of the shorter ones
    if (h < 6 && rand() < 0.6) {
      g.add(box(THREE, w * 0.32, 0.4, d * 0.32, std(THREE, C.roof), (rand() - 0.5) * w * 0.3, h + 0.18, (rand() - 0.5) * d * 0.3));
    }
    return g;
  }

  function tree(THREE, rand, x, z) {
    const g = new THREE.Group();
    const h = 0.7 + rand() * 0.4;
    g.add(box(THREE, 0.2, h, 0.2, std(THREE, C.trunk), 0, 0, 0));
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62 + rand() * 0.22, 0), std(THREE, C.leaves[Math.floor(rand() * C.leaves.length)]));
    crown.position.y = h + 0.45;
    crown.rotation.set(rand() * 3, rand() * 3, 0);
    crown.castShadow = true;
    g.add(crown);
    g.position.set(x, 0, z);
    return g;
  }

  // ---- the city ----

  // Blocks of lots between cross streets, two rows deep behind the avenue.
  // `towers` names where the tall ones stand (by block) and the icon each
  // carries.
  const HALF = 38;
  const BLOCK = 7.2;
  const STREET = 1.4;
  const ROWS = [
    { z0: -7.6, z1: -3.1 },
    { z0: -2.5, z1: 1.6 },
  ];
  const AVENUE = { z0: 2.4, z1: 4.6 };
  const FRONT = 6.6;
  const BACK = -8.4;

  async function createCity(THREE, opts = {}) {
    const rand = random(opts.seed ?? 20261205);
    const towers = new Map((opts.towers ?? []).map((tower) => [tower.block, tower]));
    const iconTurn = THREE.MathUtils.degToRad(opts.iconYaw ?? 0);
    const city = new THREE.Group();
    city.name = "city";

    // the block everything stands on: pavement over a deeper plinth
    const plinth = box(THREE, HALF * 2 + 0.6, 0.7, FRONT - BACK + 0.6, std(THREE, C.plinth), 0, -0.72, (FRONT + BACK) / 2);
    city.add(plinth);
    city.add(box(THREE, HALF * 2, 0.02, FRONT - BACK, std(THREE, C.pavement), 0, -0.02, (FRONT + BACK) / 2));
    const roadM = std(THREE, C.road);
    const markM = std(THREE, C.marking);
    city.add(box(THREE, HALF * 2, 0.02, AVENUE.z1 - AVENUE.z0, roadM, 0, 0, (AVENUE.z0 + AVENUE.z1) / 2));
    for (let x = -HALF + 0.6; x < HALF - 0.6; x += 1.6) {
      city.add(box(THREE, 0.7, 0.03, 0.1, markM, x + 0.35, 0, (AVENUE.z0 + AVENUE.z1) / 2));
    }
    // the trees along the avenue's far pavement
    for (let x = -HALF + 1.2; x < HALF - 0.8; x += 3 + rand() * 1.2) city.add(tree(THREE, rand, x, FRONT - 0.9));

    const count = Math.floor((HALF * 2) / (BLOCK + STREET));
    const start = -((count * (BLOCK + STREET)) - STREET) / 2;
    const pending = [];
    for (let b = 0; b < count; b++) {
      const x0 = start + b * (BLOCK + STREET);
      const x1 = x0 + BLOCK;
      // the cross street after this block
      if (b < count - 1) city.add(box(THREE, STREET, 0.02, AVENUE.z0 - BACK, roadM, x1 + STREET / 2, 0, (BACK + AVENUE.z0) / 2));
      const tower = towers.get(b);
      if (tower) {
        // one tower filling the front row's middle, low neighbours either side
        const w = 2.7;
        const h = tower.height;
        const t = building(THREE, rand, { w, d: 2.7, h, color: tower.color, style: "columns" });
        const cx = (x0 + x1) / 2 + (tower.shift ?? 0);
        const cz = (ROWS[1].z0 + ROWS[1].z1) / 2 - 0.2;
        t.position.set(cx, 0, cz);
        city.add(t);
        pending.push(
          panelIcon(THREE, tower.icon, w * 1.5).then((icon) => {
            icon.position.set(cx, h + 0.18, cz);
            icon.rotation.y = iconTurn;
            city.add(icon);
          }),
        );
        for (const [a, z] of [[x0, cx - w / 2 - 0.35], [cx + w / 2 + 0.35, x1]]) {
          if (z - a > 1.2) {
            const low = building(THREE, rand, { w: z - a, d: 2.6, h: 1.6 + rand() * 2.2, color: FACADES[Math.floor(rand() * FACADES.length)], style: "ribbons" });
            low.position.set((a + z) / 2, 0, cz + 0.4);
            city.add(low);
          }
        }
        fillRow(THREE, rand, city, x0, x1, ROWS[0], 3.5, 7.5);
      } else if (opts.park === b) {
        // a park: a lawn with trees, the one open space
        city.add(box(THREE, BLOCK, 0.05, ROWS[1].z1 - ROWS[1].z0, std(THREE, C.park), (x0 + x1) / 2, 0, (ROWS[1].z0 + ROWS[1].z1) / 2));
        for (let i = 0; i < 6; i++) city.add(tree(THREE, rand, x0 + 0.8 + rand() * (BLOCK - 1.6), ROWS[1].z0 + 0.6 + rand() * 2.9));
        fillRow(THREE, rand, city, x0, x1, ROWS[0], 2.5, 6);
      } else {
        fillRow(THREE, rand, city, x0, x1, ROWS[1], 1.4, 4.4);
        fillRow(THREE, rand, city, x0, x1, ROWS[0], 2.6, 7);
      }
    }
    await Promise.all(pending);
    return city;
  }

  // Buildings side by side along a row, each a few units wide, gaps between.
  function fillRow(THREE, rand, city, x0, x1, row, low, high) {
    let x = x0;
    while (x1 - x > 1.3) {
      const w = Math.min(x1 - x, 1.5 + rand() * 1.8);
      const d = (row.z1 - row.z0) * (0.7 + rand() * 0.3);
      const h = low + rand() * (high - low);
      const style = rand() < 0.5 ? "ribbons" : "columns";
      const b = building(THREE, rand, { w, d, h, color: FACADES[Math.floor(rand() * FACADES.length)], style });
      b.position.set(x + w / 2, 0, row.z1 - d / 2);
      city.add(b);
      x += w + 0.3;
    }
  }

  window.createCity = createCity;
})();
