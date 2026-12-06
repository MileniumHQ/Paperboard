(() => {
  // The landing cover's city (shots.mjs "city"), built in code: a square of
  // downtown blocks seen from a corner, asphalt streets between them and a
  // river along one side under a bridge. Brick and sandstone walk-ups with
  // awnings over their shops stand at the edges, glass and concrete offices,
  // some set back on podiums, rise toward the core, with the odd pocket park
  // (punched windows on sills, curtain walls, parapets and plant on the
  // roofs). The towers that stand for panels take their icons' colours and
  // wear the icon on one of the faces the camera sees, built as the
  // branding's stacked tiles (branding/icons/README.md) with real thickness:
  // the back tile against the wall, the front tile printed with its glyph,
  // both slabs with softened edges.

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

  // downtown: brick, sandstone and cream walk-ups with painted cornices and
  // awnings over their shops, and offices in concrete, limestone and slate
  // with tinted glass; dark shopfronts, and the plant on the roofs
  const C = {
    walkups: [
      { wall: 0xb4614a, trim: 0xf2e8dc },
      { wall: 0xc9805c, trim: 0xf6eee4 },
      { wall: 0x9c5641, trim: 0xe9dccb },
      { wall: 0xe0c49a, trim: 0xffffff },
      { wall: 0xf1e6d2, trim: 0x8a6f58 },
      { wall: 0xd8b98f, trim: 0xfaf4ea },
      { wall: 0xa9c1c9, trim: 0xffffff },
    ],
    offices: [
      { wall: 0xa8aeb6, glass: 0x7fb2d6 },
      { wall: 0xdcd6cc, glass: 0x8cc7c0 },
      { wall: 0x5c6470, glass: 0x9fc3e6 },
      { wall: 0xc4c9cf, glass: 0x5f86ad },
      { wall: 0xe9e4dc, glass: 0x6fa3c9 },
      { wall: 0x74808d, glass: 0xa9d2df },
    ],
    windows: 0x5d7389,
    awnings: [0xd9534f, 0x2f7d5b, 0x2c4a7a, 0xe0a83a, 0xffffff, 0x8b3a3a],
    grass: 0x8fcf7f,
    path: 0xe9dfcf,
    trim: 0xffffff,
    shop: 0x6b707a,
    roof: 0x8f8b88,
    plant: 0xb9b6b4,
    pavement: 0xfbf8f5,
    plinth: 0xe8e2dc,
    road: 0x5c5f67,
    marking: 0xffffff,
    water: 0x4f9edb,
    trunk: 0x9b7b5e,
    leaves: [0x7cc47f, 0x5fb36a, 0x93d08a],
    // the cars are the one colour on the streets, kept soft
    cars: [0xffffff, 0xe7e3df, 0xe5675a, 0x5b8fd6, 0xf2c14e, 0xffffff],
  };

  function std(THREE, color, extra = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.02, flatShading: true, ...extra });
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

  // Every building's many small parts, gathered by colour and merged into one
  // mesh each at the end, so the city's thousands of windows draw as a few
  // meshes. Facade detail goes only on the two faces the camera sees (+x
  // and +z); the other two stay plain walls.
  function parts(THREE) {
    const byColor = new Map();
    const add = (color, geometry) => {
      const key = new THREE.Color(color).getHex();
      if (!byColor.has(key)) byColor.set(key, []);
      const flat = geometry.toNonIndexed();
      flat.deleteAttribute("uv");
      byColor.get(key).push(flat);
    };
    return {
      box(color, w, h, d, x, y, z) {
        add(color, new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z));
      },
      cylinder(color, r, h, x, y, z) {
        add(color, new THREE.CylinderGeometry(r, r, h, 10).translate(x, y + h / 2, z));
      },
      ball(color, r, x, y, z) {
        add(color, new THREE.IcosahedronGeometry(r, 0).translate(x, y, z));
      },
      // a square rod from point a to point b ([x, y, z] each)
      rod(color, t, a, b) {
        const from = new THREE.Vector3(...a);
        const to = new THREE.Vector3(...b);
        const geometry = new THREE.BoxGeometry(t, t, from.distanceTo(to));
        geometry.applyMatrix4(new THREE.Matrix4().lookAt(to, from, new THREE.Vector3(0, 1, 0)));
        add(color, geometry.translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2));
      },
      meshes() {
        return [...byColor].map(([color, list]) => {
          const geometry = new THREE.BufferGeometry();
          for (const name of ["position", "normal"]) {
            const arrays = list.map((g) => g.getAttribute(name).array);
            const merged = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
            let at = 0;
            for (const a of arrays) {
              merged.set(a, at);
              at += a.length;
            }
            geometry.setAttribute(name, new THREE.BufferAttribute(merged, 3));
          }
          const mesh = new THREE.Mesh(geometry, std(THREE, color));
          mesh.castShadow = mesh.receiveShadow = true;
          return mesh;
        });
      },
    };
  }

  // The two faces the camera sees, as where they stand and which way they run.
  function faces(x, z, w, d) {
    return [
      // +z: runs along x
      { span: w, at: (u, out = 0) => [x + u, z + d / 2 + out], along: "x" },
      // +x: runs along z
      { span: d, at: (u, out = 0) => [x + w / 2 + out, z + u], along: "z" },
    ];
  }

  // a box flat against a face: `u` along it, `wide` along it, `deep` out of it
  function onFace(p, face, color, u, wide, tall, deep, y, out = 0) {
    const [x, z] = face.at(u, out + deep / 2);
    if (face.along === "x") p.box(color, wide, tall, deep, x, y, z);
    else p.box(color, deep, tall, wide, x, y, z);
  }

  const FLOOR = 0.5;
  const SHOP = 0.42;

  // A building on its lot: walls, then its facade, then its roof.
  //   punched: rows of windows, each on a sill, over shopfronts
  //   curtain: a glass skin between slim mullions and floor lines
  //   bands:   ribbon windows wrapping it floor by floor
  function building(THREE, p, rand, { x, z, w, d, h, style, wall, glass, trim, shop = true, awning = trim }) {
    p.box(wall, w, h, d, x, 0, z);
    const floors = Math.max(1, Math.floor((h - (shop ? SHOP : 0.12) - 0.2) / FLOOR));
    const base = shop ? SHOP : 0.12;
    for (const face of faces(x, z, w, d)) {
      if (shop) {
        // a shopfront along the street, under a canopy
        onFace(p, face, C.shop, 0, face.span - 0.16, SHOP - 0.12, 0.03, 0.04);
        onFace(p, face, awning, 0, face.span - 0.08, 0.03, 0.16, SHOP - 0.06);
      }
      if (style === "curtain") {
        const top = base + floors * FLOOR;
        onFace(p, face, glass, 0, face.span - 0.1, top - base - 0.06, 0.02, base);
        const mullions = Math.max(2, Math.round(face.span / 0.28));
        for (let i = 0; i <= mullions; i++) {
          onFace(p, face, trim, -face.span / 2 + 0.05 + ((face.span - 0.1) * i) / mullions, 0.025, top - base - 0.06, 0.035, base);
        }
        for (let f = 0; f <= floors; f++) onFace(p, face, trim, 0, face.span - 0.1, 0.035, 0.04, base + f * FLOOR - 0.03);
      } else if (style === "bands") {
        for (let f = 0; f < floors; f++) {
          onFace(p, face, glass, 0, face.span - 0.14, FLOOR * 0.46, 0.02, base + f * FLOOR + 0.12);
          onFace(p, face, trim, 0, face.span - 0.1, 0.03, 0.07, base + f * FLOOR + 0.08);
        }
      } else {
        const columns = Math.max(1, Math.floor((face.span - 0.12) / 0.34));
        const pitch = (face.span - 0.12) / columns;
        for (let f = 0; f < floors; f++) {
          const y = base + f * FLOOR + 0.12;
          for (let c = 0; c < columns; c++) {
            const u = -face.span / 2 + 0.06 + pitch * (c + 0.5);
            onFace(p, face, glass, u, pitch * 0.52, FLOOR * 0.52, 0.02, y);
            onFace(p, face, trim, u, pitch * 0.62, 0.025, 0.06, y - 0.025);
          }
        }
      }
    }
    // the roof: a cap, a parapet round its edge, and the plant behind it
    // a tar roof, tinted toward the walls
    p.box(new THREE.Color(C.roof).lerp(new THREE.Color(wall), 0.3).getHex(), w - 0.04, 0.02, d - 0.04, x, h, z);
    const rim = 0.05;
    p.box(trim, w + 0.04, 0.12, rim, x, h, z + d / 2 - rim / 2 + 0.02);
    p.box(trim, w + 0.04, 0.12, rim, x, h, z - d / 2 + rim / 2 - 0.02);
    p.box(trim, rim, 0.12, d + 0.04, x + w / 2 - rim / 2 + 0.02, h, z);
    p.box(trim, rim, 0.12, d + 0.04, x - w / 2 + rim / 2 - 0.02, h, z);
    const units = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < units; i++) {
      p.box(C.plant, 0.22 + rand() * 0.2, 0.14 + rand() * 0.1, 0.2 + rand() * 0.16, x + (rand() - 0.5) * (w - 0.6), h, z + (rand() - 0.5) * (d - 0.6));
    }
    if (h > 3 && rand() < 0.3) {
      // a water tank on legs
      const tx = x + (rand() - 0.5) * (w - 0.7);
      const tz = z + (rand() - 0.5) * (d - 0.7);
      for (const [lx, lz] of [[-0.1, -0.1], [0.1, -0.1], [-0.1, 0.1], [0.1, 0.1]]) p.box(C.plant, 0.03, 0.2, 0.03, tx + lx, h, tz + lz);
      p.cylinder(C.roof, 0.17, 0.34, tx, h + 0.2, tz);
    }
  }

  // ---- the city ----

  // A square of BLOCKS × BLOCKS blocks, each split into a 2 × 2 of lots, with
  // streets between and a ring road round them, along a river on the side
  // toward the camera's left (+z) with a far bank of trees, one street
  // crossing to it on a cable-stayed bridge. Buildings rise toward the
  // middle. A tower stands on its lot (`at`: block column and row, then lot
  // column and row) and wears its icon on the face toward the camera's left
  // (+z, "front") or right (+x, "side").
  const BLOCKS = 5;
  const BLOCK = 4.2;
  const STREET = 1.2;
  const EDGE = 1.8;
  const RIVER = 3.4;
  const BANK = 2.6;
  // which street crosses the river
  const BRIDGE = 2;
  const SPAN = BLOCKS * BLOCK + (BLOCKS - 1) * STREET;
  const LOT = BLOCK / 2;
  // a panel tower's width, and its icon's, which stands a little wider
  const TOWER = LOT - 0.3;
  const TOWER_ICON = TOWER * 1.3;

  async function createCity(THREE, opts = {}) {
    const rand = random(opts.seed ?? 20261205);
    const city = new THREE.Group();
    city.name = "city";
    const p = parts(THREE);
    const half = SPAN / 2 + EDGE;

    // the city's ground, then the river, then the far bank
    const bank = half + RIVER;
    p.box(C.plinth, half * 2, 0.6, half * 2, 0, -0.62, 0);
    p.box(C.pavement, half * 2, 0.02, half * 2, 0, -0.02, 0);
    p.box(C.plinth, half * 2, 0.6, BANK, 0, -0.62, bank + BANK / 2);
    p.box(C.pavement, half * 2, 0.02, BANK, 0, -0.02, bank + BANK / 2);
    p.box(C.plinth, half * 2, 0.18, RIVER, 0, -0.62, half + RIVER / 2);
    const water = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.22, RIVER), std(THREE, C.water, { roughness: 0.25, metalness: 0.1, flatShading: false }));
    water.position.set(0, -0.44 + 0.11, half + RIVER / 2);
    water.receiveShadow = true;
    city.add(water);

    const origin = -SPAN / 2;
    const ring = SPAN / 2 + 0.2 + STREET / 2;
    const reach = ring + STREET / 2;
    const streets = Array.from({ length: BLOCKS - 1 }, (_, i) => origin + (i + 1) * BLOCK + i * STREET + STREET / 2);
    // a road along x at z (or along z at x), dashed down the middle, from -len to len
    const road = (along, at, from, to) => {
      const mid = (from + to) / 2;
      const len = to - from;
      if (along === "x") p.box(C.road, len, 0.02, STREET, mid, 0, at);
      else p.box(C.road, STREET, 0.02, len, at, 0, mid);
      for (let t = from + 0.3; t < to - 0.5; t += 1.1) {
        if (along === "x") p.box(C.marking, 0.5, 0.03, 0.08, t + 0.25, 0, at);
        else p.box(C.marking, 0.08, 0.03, 0.5, at, 0, t + 0.25);
      }
    };
    for (const at of streets) {
      road("x", at, -reach, reach);
      road("z", at, -reach, reach);
    }
    for (const at of [-ring, ring]) {
      road("x", at, -reach, reach);
      road("z", at, -reach, reach);
    }
    // the bridge's street runs on to the river's edge, and the far bank has
    // its own road along the water
    const cross = streets[BRIDGE];
    road("z", cross, reach, half);
    const far = bank + 0.4 + STREET / 2;
    road("x", far, -half, half);
    road("z", cross, bank, far - STREET / 2);
    bridge(p, cross, half, bank);

    // cars, a few to a street, in their lanes and clear of the crossings
    const lanes = [];
    for (const at of [...streets, -ring, ring]) {
      for (const side of [-1, 1]) {
        lanes.push({ along: "x", at: at + side * 0.3, dir: side });
        lanes.push({ along: "z", at: at + side * 0.3, dir: -side });
      }
    }
    for (const lane of lanes) {
      for (let bi = 0; bi < BLOCKS; bi++) {
        if (rand() > 0.35) continue;
        const t = origin + bi * (BLOCK + STREET) + 0.6 + rand() * (BLOCK - 1.2);
        car(p, rand, lane.along, lane.along === "x" ? t : lane.at, lane.along === "x" ? lane.at : t, 0);
      }
    }
    car(p, rand, "z", cross - 0.3, half + RIVER * 0.3, 0.14);
    car(p, rand, "z", cross + 0.3, half + RIVER * 0.7, 0.14);
    for (const t of [-8, -1.5, 6.5]) car(p, rand, "x", t, far + (t > 0 ? 0.3 : -0.3), 0);

    // a row of trees along the far bank
    for (let x = -half + 0.5; x < half - 0.3; x += 0.85) {
      if (Math.abs(x - cross) < STREET) continue;
      tree(p, rand, x + (rand() - 0.5) * 0.25, far + STREET / 2 + 0.55 + (rand() - 0.5) * 0.2);
    }

    const towers = new Map((opts.towers ?? []).map((tower) => [tower.at.join(","), tower]));
    // the towers are placed after the rest, in the order they're met, once
    // every icon has loaded, so they draw from the seed in the same order
    // whichever icon loads first
    const placed = [];
    for (let bx = 0; bx < BLOCKS; bx++) {
      for (let bz = 0; bz < BLOCKS; bz++) {
        const x0 = origin + bx * (BLOCK + STREET);
        const z0 = origin + bz * (BLOCK + STREET);
        // 1 at the middle block, falling to 0 at the corners
        const centre = 1 - Math.hypot(bx - (BLOCKS - 1) / 2, bz - (BLOCKS - 1) / 2) / Math.hypot((BLOCKS - 1) / 2, (BLOCKS - 1) / 2);
        for (let lx = 0; lx < 2; lx++) {
          for (let lz = 0; lz < 2; lz++) {
            const x = x0 + LOT * (lx + 0.5);
            const z = z0 + LOT * (lz + 0.5);
            const tower = towers.get([bx, bz, lx, lz].join(","));
            if (tower) {
              placed.push({ tower, x, z });
              continue;
            }
            if (centre < 0.75 && rand() < 0.07) {
              park(p, rand, x, z);
              continue;
            }
            const w = LOT - 0.3 - rand() * 0.35;
            const d = LOT - 0.3 - rand() * 0.35;
            // taller toward the middle, the core all offices
            const h = 1.0 + rand() * (1.2 + centre * 4.0);
            if (h < 2.6) {
              const look = C.walkups[Math.floor(rand() * C.walkups.length)];
              const awning = C.awnings[Math.floor(rand() * C.awnings.length)];
              building(THREE, p, rand, { x, z, w, d, h, style: "punched", wall: look.wall, glass: C.windows, trim: look.trim, awning });
              continue;
            }
            const look = C.offices[Math.floor(rand() * C.offices.length)];
            const style = rand() < 0.55 ? "curtain" : "bands";
            const trim = new THREE.Color(look.wall).lerp(new THREE.Color(0xffffff), 0.35).getHex();
            const office = { style, wall: look.wall, glass: look.glass, trim, awning: look.wall };
            if (h > 3.6 && rand() < 0.6) {
              // a podium, and the tower set back on it
              const base = Math.max(1.2, h * (0.3 + rand() * 0.2));
              building(THREE, p, rand, { x, z, w, d, h: base, ...office });
              building(THREE, lifted(p, base), rand, { x, z, w: w * 0.72, d: d * 0.72, h: h - base, ...office, shop: false });
            } else {
              building(THREE, p, rand, { x, z, w, d, h, ...office });
            }
          }
        }
      }
    }
    const icons = await Promise.all(placed.map(({ tower }) => panelIcon(THREE, tower.icon, TOWER_ICON)));
    placed.forEach(({ tower, x, z }, index) => placeTower(THREE, p, rand, city, tower, icons[index], x, z));
    for (const mesh of p.meshes()) city.add(mesh);
    return city;
  }

  // The same parts, raised by `y`, for a volume standing on another.
  function lifted(p, y) {
    return {
      box: (color, w, h, d, x, y0, z) => p.box(color, w, h, d, x, y0 + y, z),
      cylinder: (color, r, h, x, y0, z) => p.cylinder(color, r, h, x, y0 + y, z),
    };
  }

  // A pocket park on a lot: lawn, a cross of paths and a few trees.
  function park(p, rand, x, z) {
    const size = LOT - 0.2;
    p.box(C.grass, size, 0.04, size, x, 0, z);
    p.box(C.path, size, 0.05, 0.16, x, 0, z);
    p.box(C.path, 0.16, 0.05, size, x, 0, z);
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      if (rand() < 0.85) tree(p, rand, x + dx * size * 0.27, z + dz * size * 0.27);
    }
  }

  // A car facing along x or z: a body, a cabin, and its windows.
  function car(p, rand, along, x, z, y) {
    const color = C.cars[Math.floor(rand() * C.cars.length)];
    const [L, W] = along === "x" ? [0.52, 0.26] : [0.26, 0.52];
    p.box(color, L, 0.14, W, x, y + 0.04, z);
    p.box(C.shop, L * (along === "x" ? 0.55 : 0.92), 0.11, W * (along === "x" ? 0.92 : 0.55), x, y + 0.18, z);
    p.box(color, L * (along === "x" ? 0.5 : 0.86), 0.03, W * (along === "x" ? 0.86 : 0.5), x, y + 0.29, z);
  }

  function tree(p, rand, x, z) {
    p.cylinder(C.trunk, 0.05, 0.25, x, 0, z);
    const r = 0.26 + rand() * 0.1;
    p.ball(C.leaves[Math.floor(rand() * C.leaves.length)], r, x, 0.25 + r * 0.8, z);
  }

  // A white cable-stayed bridge carrying the street at x across the river
  // (z from `from` to `to`): its deck with parapets, an H pylon mid-river,
  // and fans of stays down to the deck either side.
  function bridge(p, x, from, to) {
    const width = STREET + 0.3;
    const mid = (from + to) / 2;
    const deck = 0.14;
    p.box(C.plinth, width, deck, to - from, x, -deck + 0.02, mid);
    p.box(C.road, STREET, 0.02, to - from, x, 0, mid);
    for (const side of [-1, 1]) p.box(C.trim, 0.06, 0.12, to - from, x + side * (width / 2 - 0.03), 0, mid);
    const top = 3.6;
    const legs = [-1, 1].map((side) => x + side * (width / 2 + 0.12));
    for (const lx of legs) p.box(C.trim, 0.2, top + 0.44, 0.24, lx, -0.44, mid);
    p.box(C.trim, width + 0.44, 0.16, 0.2, x, top - 0.6, mid);
    p.box(C.trim, width + 0.44, 0.14, 0.2, x, -0.2, mid);
    for (const lx of legs) {
      for (let k = 1; k <= 4; k++) {
        for (const dir of [-1, 1]) {
          p.rod(C.trim, 0.025, [lx, top - 0.15 - k * 0.12, mid], [lx - Math.sign(lx - x) * 0.05, 0.1, mid + dir * k * ((to - from) / 2 - 0.2) / 4]);
        }
      }
    }
  }

  // A panel's tower: an office in its icon's colours, the back tile's for
  // the walls and mullions, the front tile's deepened toward it for the glass, with
  // the icon on the named face, near the top.
  // `icon` is panelIcon's, at TOWER_ICON.
  function placeTower(THREE, p, rand, city, tower, icon, x, z) {
    const w = TOWER;
    const size = TOWER_ICON;
    const { holder, front, back } = icon;
    const glass = front.clone().lerp(back, 0.35);
    building(THREE, p, rand, { x, z, w, d: w, h: tower.height, style: "curtain", wall: back, glass, trim: back.clone().lerp(new THREE.Color(0xffffff), 0.15), shop: false });
    const y = tower.height - size - 0.45;
    if (tower.face === "side") {
      holder.rotation.y = Math.PI / 2;
      holder.position.set(x + w / 2 + 0.08, y, z);
    } else {
      holder.position.set(x, y, z + w / 2 + 0.08);
    }
    // where the page puts the tower's hover target and the dot on its icon
    holder.userData.spot = { name: tower.icon, box: [x - w / 2, 0, z - w / 2, x + w / 2, tower.height, z + w / 2] };
    city.add(holder);
  }

  window.createCity = createCity;
})();
