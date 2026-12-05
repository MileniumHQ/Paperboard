(() => {
  // The landing cover's city (shots.mjs "city"), built in code: a square of
  // flat-shaded blocks seen from a corner, streets between them. Everything is
  // plain white, like a model maker's card city, except the towers that stand
  // for panels: each takes its icon's colours, and wears the icon on one of
  // the faces the camera sees, built as the branding's stacked tiles
  // (branding/icons/README.md) with real thickness: the back tile against the
  // wall, the front tile printed with its glyph, both slabs with softened
  // edges.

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

  // the card city: white walls, pale grey glazing and streets
  const C = {
    wall: 0xf6f2ee,
    glass: 0xd5d8e0,
    roof: 0xe4e0dc,
    plant: 0xc9c6c4,
    pavement: 0xfbf8f5,
    plinth: 0xe8e2dc,
    road: 0xc4c2c6,
    marking: 0xffffff,
  };

  function std(THREE, color, extra = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.02, flatShading: true, ...extra });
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
    // the 875 canvas to `size`, standing on its lower edge, centred on x,
    // its back tile's back face at the origin's plane
    const k = size / 875;
    icon.scale.setScalar(k);
    const holder = new THREE.Group();
    icon.position.set((-875 / 2) * k, 875 * k, (depth + 3 * bevel.bevelThickness) * k);
    holder.add(icon);
    return { holder, front, back };
  }

  // ---- the buildings ----

  // A building: its body, a roof cap a touch wider, and glazing that wraps it
  // floor by floor (ribbons) or runs up its faces between piers (columns).
  function building(THREE, rand, { w, d, h, wall, glass, roof, style }) {
    const g = new THREE.Group();
    const glazing = std(THREE, glass);
    g.add(box(THREE, w, h, d, std(THREE, wall), 0, 0, 0));
    g.add(box(THREE, w + 0.12, 0.16, d + 0.12, std(THREE, roof), 0, h, 0));
    const floor = 0.8;
    const floors = Math.floor((h - 0.6) / floor);
    if (style === "ribbons") {
      for (let i = 0; i < floors; i++) g.add(box(THREE, w + 0.08, floor * 0.4, d + 0.08, glazing, 0, 0.5 + i * floor, 0));
    } else if (floors > 0) {
      const across = (span) => Math.max(2, Math.round(span / 0.75));
      const tall = floors * floor - floor * 0.3;
      const nx = across(w);
      const nz = across(d);
      for (let i = 0; i < nx; i++) g.add(box(THREE, (w / nx) * 0.45, tall, d + 0.08, glazing, -w / 2 + (w / nx) * (i + 0.5), 0.5, 0));
      for (let i = 0; i < nz; i++) g.add(box(THREE, w + 0.08, tall, (d / nz) * 0.45, glazing, 0, 0.5, -d / 2 + (d / nz) * (i + 0.5)));
    }
    // a plant room on some of the lower roofs
    if (h < 5 && rand() < 0.25) g.add(box(THREE, w * 0.34, 0.32, d * 0.34, std(THREE, C.plant), (rand() - 0.5) * w * 0.3, h + 0.16, (rand() - 0.5) * d * 0.3));
    return g;
  }

  // ---- the city ----

  // A square of BLOCKS × BLOCKS blocks, each split into a 2 × 2 of lots, with
  // streets between and a pavement round the edge. Buildings rise toward the
  // middle. A tower stands on its lot (`at`: block column and row, then lot
  // column and row) and wears its icon on the face toward the camera's left
  // (+z, "front") or right (+x, "side").
  const BLOCKS = 5;
  const BLOCK = 4.2;
  const STREET = 1.2;
  const EDGE = 0.9;
  const SPAN = BLOCKS * BLOCK + (BLOCKS - 1) * STREET;
  const LOT = BLOCK / 2;

  async function createCity(THREE, opts = {}) {
    const rand = random(opts.seed ?? 20261205);
    const city = new THREE.Group();
    city.name = "city";
    const half = SPAN / 2 + EDGE;

    city.add(box(THREE, half * 2, 0.6, half * 2, std(THREE, C.plinth), 0, -0.62, 0));
    city.add(box(THREE, half * 2, 0.02, half * 2, std(THREE, C.pavement), 0, -0.02, 0));
    const roadM = std(THREE, C.road);
    const markM = std(THREE, C.marking);
    const origin = -SPAN / 2;
    for (let i = 0; i < BLOCKS - 1; i++) {
      const at = origin + (i + 1) * BLOCK + i * STREET + STREET / 2;
      city.add(box(THREE, STREET, 0.02, SPAN, roadM, at, 0, 0));
      city.add(box(THREE, SPAN, 0.02, STREET, roadM, 0, 0, at));
      for (let t = origin + 0.3; t < SPAN / 2 - 0.3; t += 1.1) {
        city.add(box(THREE, 0.08, 0.03, 0.5, markM, at, 0, t + 0.25));
        city.add(box(THREE, 0.5, 0.03, 0.08, markM, t + 0.25, 0, at));
      }
    }

    const towers = new Map((opts.towers ?? []).map((tower) => [tower.at.join(","), tower]));
    const pending = [];
    for (let bx = 0; bx < BLOCKS; bx++) {
      for (let bz = 0; bz < BLOCKS; bz++) {
        const x0 = origin + bx * (BLOCK + STREET);
        const z0 = origin + bz * (BLOCK + STREET);
        // 1 at the middle block, falling to 0 at the corners
        const centre = 1 - Math.hypot(bx - (BLOCKS - 1) / 2, bz - (BLOCKS - 1) / 2) / Math.hypot((BLOCKS - 1) / 2, (BLOCKS - 1) / 2);
        for (let lx = 0; lx < 2; lx++) {
          for (let lz = 0; lz < 2; lz++) {
            const cx = x0 + LOT * (lx + 0.5);
            const cz = z0 + LOT * (lz + 0.5);
            const tower = towers.get([bx, bz, lx, lz].join(","));
            if (tower) {
              pending.push(placeTower(THREE, rand, city, tower, cx, cz));
              continue;
            }
            const w = LOT - 0.35 - rand() * 0.4;
            const d = LOT - 0.35 - rand() * 0.4;
            const h = 0.9 + rand() * (1.0 + centre * 3.0);
            const b = building(THREE, rand, { w, d, h, wall: C.wall, glass: C.glass, roof: C.roof, style: rand() < 0.5 ? "ribbons" : "columns" });
            b.position.set(cx, 0, cz);
            city.add(b);
          }
        }
      }
    }
    await Promise.all(pending);
    return city;
  }

  // A panel's tower: the icon's back tile for its walls, its front tile for
  // the glazing, and the icon on the named face, near the top.
  async function placeTower(THREE, rand, city, tower, cx, cz) {
    const w = LOT - 0.3;
    const size = w * 1.3;
    const { holder, front, back } = await panelIcon(THREE, tower.icon, size);
    const glass = front.clone().lerp(new THREE.Color(0xffffff), 0.55);
    const b = building(THREE, rand, { w, d: w, h: tower.height, wall: back, glass, roof: back.clone().multiplyScalar(0.85), style: "ribbons" });
    b.position.set(cx, 0, cz);
    city.add(b);
    const y = tower.height - size - 0.45;
    if (tower.face === "side") {
      holder.rotation.y = Math.PI / 2;
      holder.position.set(cx + w / 2 + 0.06, y, cz);
    } else {
      holder.position.set(cx, y, cz + w / 2 + 0.06);
    }
    city.add(holder);
  }

  window.createCity = createCity;
})();
