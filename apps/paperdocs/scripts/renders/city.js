(() => {
  // The landing cover's city (shots.mjs "city"), built in code: a square of
  // flat-shaded blocks seen from a corner, streets between them. Everything is
  // white, like a model maker's card city, though built in detail (punched
  // windows on sills, offices in curtain walls, shopfronts under canopies,
  // parapets and plant on the roofs), except the towers that stand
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

  // the card city: walls in a few near-whites, so neighbours read apart,
  // grey glass, darker shopfronts, and the plant on the roofs
  const C = {
    walls: [0xf7f3ee, 0xefe9e2, 0xe8e4e0, 0xf3eee4, 0xe2dedb],
    trim: 0xffffff,
    glass: 0xb7bfca,
    shop: 0x6b707a,
    roof: 0xdedad5,
    plant: 0xb9b6b4,
    pavement: 0xfbf8f5,
    plinth: 0xe8e2dc,
    road: 0xc4c2c6,
    marking: 0xffffff,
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
  function building(THREE, p, rand, { x, z, w, d, h, style, wall, glass, trim, shop = true }) {
    p.box(wall, w, h, d, x, 0, z);
    const floors = Math.max(1, Math.floor((h - (shop ? SHOP : 0.12) - 0.2) / FLOOR));
    const base = shop ? SHOP : 0.12;
    for (const face of faces(x, z, w, d)) {
      if (shop) {
        // a shopfront along the street, under a canopy
        onFace(p, face, C.shop, 0, face.span - 0.16, SHOP - 0.12, 0.03, 0.04);
        onFace(p, face, trim, 0, face.span - 0.08, 0.03, 0.14, SHOP - 0.06);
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
    p.box(C.roof, w - 0.04, 0.02, d - 0.04, x, h, z);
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
  const STYLES = ["punched", "punched", "bands", "curtain"];

  async function createCity(THREE, opts = {}) {
    const rand = random(opts.seed ?? 20261205);
    const city = new THREE.Group();
    city.name = "city";
    const p = parts(THREE);
    const half = SPAN / 2 + EDGE;

    p.box(C.plinth, half * 2, 0.6, half * 2, 0, -0.62, 0);
    p.box(C.pavement, half * 2, 0.02, half * 2, 0, -0.02, 0);
    const origin = -SPAN / 2;
    for (let i = 0; i < BLOCKS - 1; i++) {
      const at = origin + (i + 1) * BLOCK + i * STREET + STREET / 2;
      p.box(C.road, STREET, 0.02, SPAN, at, 0, 0);
      p.box(C.road, SPAN, 0.02, STREET, 0, 0, at);
      for (let t = origin + 0.3; t < SPAN / 2 - 0.3; t += 1.1) {
        p.box(C.marking, 0.08, 0.03, 0.5, at, 0, t + 0.25);
        p.box(C.marking, 0.5, 0.03, 0.08, t + 0.25, 0, at);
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
            const x = x0 + LOT * (lx + 0.5);
            const z = z0 + LOT * (lz + 0.5);
            const tower = towers.get([bx, bz, lx, lz].join(","));
            if (tower) {
              pending.push(placeTower(THREE, p, rand, city, tower, x, z));
              continue;
            }
            const w = LOT - 0.35 - rand() * 0.4;
            const d = LOT - 0.35 - rand() * 0.4;
            const h = 0.9 + rand() * (1.0 + centre * 3.0);
            const style = h > 2.6 ? STYLES[Math.floor(rand() * STYLES.length)] : "punched";
            const wall = C.walls[Math.floor(rand() * C.walls.length)];
            building(THREE, p, rand, { x, z, w, d, h, style, wall, glass: C.glass, trim: C.trim });
          }
        }
      }
    }
    await Promise.all(pending);
    for (const mesh of p.meshes()) city.add(mesh);
    return city;
  }

  // A panel's tower: an office in its icon's colours, the back tile's for
  // the walls and mullions, the front tile's deepened toward it for the glass, with
  // the icon on the named face, near the top.
  async function placeTower(THREE, p, rand, city, tower, x, z) {
    const w = LOT - 0.3;
    const size = w * 1.3;
    const { holder, front, back } = await panelIcon(THREE, tower.icon, size);
    const glass = front.clone().lerp(back, 0.35);
    building(THREE, p, rand, { x, z, w, d: w, h: tower.height, style: "curtain", wall: back, glass, trim: back.clone().lerp(new THREE.Color(0xffffff), 0.15), shop: false });
    const y = tower.height - size - 0.45;
    if (tower.face === "side") {
      holder.rotation.y = Math.PI / 2;
      holder.position.set(x + w / 2 + 0.08, y, z);
    } else {
      holder.position.set(x, y, z + w / 2 + 0.08);
    }
    city.add(holder);
  }

  window.createCity = createCity;
})();
