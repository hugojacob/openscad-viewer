import * as THREE from 'three';

// ============================================================================
// 1. Exact Mesh Metrics (Bounding Box, Volume, Surface Area, Manifold Check)
// ============================================================================
export function computeMeshMetrics(positions) {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) {
    return {
      triCount: 0,
      size: { x: 0, y: 0, z: 0 },
      volumeCm3: 0,
      areaCm2: 0,
      petgSolidG: 0,
      petgEstG: 0,
      plaSolidG: 0,
      isManifold: false,
      openEdges: 0,
    };
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let signedVol6 = 0;
  let area2 = 0;

  // Directed edge count map on 0.001 mm quantized vertex keys for watertight / 2-manifold check
  const edgeCounts = new Map();
  const qKey = (x, y, z) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;

  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const x0 = positions[o],     y0 = positions[o + 1], z0 = positions[o + 2];
    const x1 = positions[o + 3], y1 = positions[o + 4], z1 = positions[o + 5];
    const x2 = positions[o + 6], y2 = positions[o + 7], z2 = positions[o + 8];

    if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
    if (z0 < minZ) minZ = z0; if (z0 > maxZ) maxZ = z0;
    if (x1 < minX) minX = x1; if (x1 > maxX) maxX = x1;
    if (y1 < minY) minY = y1; if (y1 > maxY) maxY = y1;
    if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
    if (x2 < minX) minX = x2; if (x2 > maxX) maxX = x2;
    if (y2 < minY) minY = y2; if (y2 > maxY) maxY = y2;
    if (z2 < minZ) minZ = z2; if (z2 > maxZ) maxZ = z2;

    // Signed tetrahedron volume * 6 = v0 . (v1 x v2)
    const cx = y1 * z2 - z1 * y2;
    const cy = z1 * x2 - x1 * z2;
    const cz = x1 * y2 - y1 * x2;
    signedVol6 += x0 * cx + y0 * cy + z0 * cz;

    // Triangle area * 2 = |(v1 - v0) x (v2 - v0)|
    const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
    const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    area2 += Math.hypot(nx, ny, nz);

    // Check manifold edge pairing (skip for gigantic >120k tri meshes to keep UI instant)
    if (triCount <= 120000) {
      const k0 = qKey(x0, y0, z0);
      const k1 = qKey(x1, y1, z1);
      const k2 = qKey(x2, y2, z2);
      if (k0 !== k1 && k1 !== k2 && k2 !== k0) {
        const pairs = [[k0, k1], [k1, k2], [k2, k0]];
        for (const [a, b] of pairs) {
          const fwd = a < b;
          const ek = fwd ? `${a}|${b}` : `${b}|${a}`;
          let entry = edgeCounts.get(ek);
          if (!entry) {
            entry = [0, 0];
            edgeCounts.set(ek, entry);
          }
          entry[fwd ? 0 : 1]++;
        }
      }
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  let manifoldChecked = triCount <= 120000;
  if (manifoldChecked) {
    for (const [f, r] of edgeCounts.values()) {
      if (f === 1 && r === 1) continue;
      if (f + r === 1) openEdges++;
      else nonManifoldEdges++;
    }
  }

  const volumeMm3 = Math.abs(signedVol6) / 6.0;
  const volumeCm3 = volumeMm3 / 1000.0;
  const areaCm2 = (area2 / 2.0) / 100.0;
  // PETG density ~1.27 g/cm³, PLA ~1.24 g/cm³; typical 5-wall + 40% infill uses ~62% of solid volume
  const petgSolidG = volumeCm3 * 1.27;
  const petgEstG = petgSolidG * 0.62;
  const plaSolidG = volumeCm3 * 1.24;

  return {
    triCount,
    size: {
      x: maxX - minX,
      y: maxY - minY,
      z: maxZ - minZ,
    },
    volumeCm3,
    areaCm2,
    petgSolidG,
    petgEstG,
    plaSolidG,
    manifoldChecked,
    isManifold: manifoldChecked ? (openEdges === 0 && nonManifoldEdges === 0) : null,
    openEdges,
    nonManifoldEdges,
  };
}

// ============================================================================
// 2. Zero-Dependency 3MF Exporter (with Bambu Studio / PrusaSlicer Colors!)
// ============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createStoreZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const body = data instanceof Uint8Array ? data : enc.encode(data);
    const crc = crc32(body);

    const localHdr = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHdr);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x0021, true); // DOS date 1980-01-01
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(localHdr, 30).set(nameBytes);

    localParts.push(new Uint8Array(localHdr), body);

    const centralHdr = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(centralHdr);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true); // DOS date 1980-01-01
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(centralHdr, 46).set(nameBytes);

    centralParts.push(new Uint8Array(centralHdr));
    offset += localHdr.byteLength + body.length;
  }

  let centralSize = 0;
  for (const c of centralParts) centralSize += c.byteLength;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
    type: 'model/3mf',
  });
}

function escapeXml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rgbaTo3mfHex(r, g, b, a) {
  const h = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0').toUpperCase();
  return a < 0.995 ? `#${h(r)}${h(g)}${h(b)}${h(a)}` : `#${h(r)}${h(g)}${h(b)}`;
}

// Build a standards-compliant 3MF file from indexed OFF data ({ verts, triangles, colors })
export function build3mfFromOffData(offData, modelName = 'OpenSCAD Model') {
  const { verts, triangles, colors } = offData;
  const safeName = escapeXml(modelName);

  const vertLines = [];
  for (let i = 0; i < verts.length; i += 3) {
    vertLines.push(`<vertex x="${verts[i]}" y="${verts[i + 1]}" z="${verts[i + 2]}"/>`);
  }

  const matLines = colors.map(
    ([r, g, b, a], idx) => `<base name="color_${idx}" displaycolor="${rgbaTo3mfHex(r, g, b, a)}"/>`
  );

  const triLines = [];
  for (let i = 0; i < triangles.length; i += 4) {
    const v1 = triangles[i];
    const v2 = triangles[i + 1];
    const v3 = triangles[i + 2];
    const ci = triangles[i + 3];
    triLines.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="2" p1="${ci}"/>`);
  }

  const modelXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '  <metadata name="Application">OpenSCAD WebAssembly Viewer</metadata>',
    '  <resources>',
    '    <basematerials id="2">',
    ...matLines.map((l) => '      ' + l),
    '    </basematerials>',
    `    <object id="1" name="${safeName}" type="model" pid="2" pindex="0">`,
    '      <mesh>',
    '        <vertices>',
    ...vertLines.map((l) => '          ' + l),
    '        </vertices>',
    '        <triangles>',
    ...triLines.map((l) => '          ' + l),
    '        </triangles>',
    '      </mesh>',
    '    </object>',
    '  </resources>',
    '  <build>',
    '    <item objectid="1"/>',
    '  </build>',
    '</model>',
  ].join('\n');

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>',
    '</Types>',
  ].join('\n');

  const relsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
    '</Relationships>',
  ].join('\n');

  return createStoreZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: '3D/3dmodel.model', data: modelXml },
  ]);
}

// ============================================================================
// 3. Point-to-Point 3D Measuring Tool (Raycast + Screen-Space Vertex Snapping)
// ============================================================================
export class MeasurementTool {
  constructor(scene, camera, domElement, modelGroup, onChange, getClipPlanes = null) {
    this.scene = scene;
    this.camera = camera;
    this.domElement = domElement;
    this.modelGroup = modelGroup;
    this.onChange = onChange;
    this.getClipPlanes = getClipPlanes;

    this.active = false;
    this.points = [];
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = null;
    this.markerScale = 1.0;

    this.group = new THREE.Group();
    this.group.renderOrder = 10;
    this.scene.add(this.group);

    // Hover snap indicator sphere
    const hoverGeo = new THREE.SphereGeometry(1, 16, 12);
    const hoverMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    this.hoverMarker = new THREE.Mesh(hoverGeo, hoverMat);
    this.hoverMarker.visible = false;
    this.hoverMarker.renderOrder = 11;
    this.scene.add(this.hoverMarker);

    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onPointerLeave = () => { this.hoverMarker.visible = false; };

    domElement.addEventListener('pointermove', this._onPointerMove);
    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointerleave', this._onPointerLeave);
  }

  setModelScale(maxDim) {
    this.markerScale = Math.max(0.6, Math.min(4.0, maxDim * 0.012));
    this.hoverMarker.scale.setScalar(this.markerScale);
    this._rebuildVisuals();
  }

  setActive(active) {
    this.active = Boolean(active);
    this.domElement.style.cursor = this.active ? 'crosshair' : '';
    if (!this.active) {
      this.hoverMarker.visible = false;
      this.points = [];
      this._rebuildVisuals();
    }
    this._emit();
  }

  clear() {
    this.points = [];
    this._rebuildVisuals();
    this._emit();
  }

  _pickSurfacePoint(clientX, clientY) {
    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.modelGroup.children, true);
    if (!hits.length) return null;

    // Respect active GPU cross-section clipping planes (skip hits on clipped-away geometry)
    const planes = this.getClipPlanes ? this.getClipPlanes() : [];
    const isVisible = (pt) => planes.every((p) => p.distanceToPoint(pt) >= -1e-4);
    const hit = hits.find((h) => isVisible(h.point));
    if (!hit) return null;

    const point = hit.point.clone();
    let snapped = false;

    // Snap to closest visible vertex of the hit triangle if within 12 px on screen
    const geom = hit.object.geometry;
    if (hit.face && geom && geom.attributes.position) {
      const posAttr = geom.attributes.position;
      const triIndices = [hit.face.a, hit.face.b, hit.face.c];
      let bestDistPx = 12;
      const vWorld = new THREE.Vector3();
      const vProj = new THREE.Vector3();

      for (const vi of triIndices) {
        vWorld.fromBufferAttribute(posAttr, vi).applyMatrix4(hit.object.matrixWorld);
        if (!isVisible(vWorld)) continue;
        vProj.copy(vWorld).project(this.camera);
        const sx = (vProj.x * 0.5 + 0.5) * rect.width + rect.left;
        const sy = (-vProj.y * 0.5 + 0.5) * rect.height + rect.top;
        const dPx = Math.hypot(sx - clientX, sy - clientY);
        if (dPx < bestDistPx) {
          bestDistPx = dPx;
          point.copy(vWorld);
          snapped = true;
        }
      }
    }

    return { point, snapped };
  }

  _handlePointerMove(e) {
    if (!this.active) return;
    if (e.buttons !== 0) {
      this.hoverMarker.visible = false;
      return;
    }
    const picked = this._pickSurfacePoint(e.clientX, e.clientY);
    if (picked) {
      this.hoverMarker.position.copy(picked.point);
      this.hoverMarker.material.color.setHex(picked.snapped ? 0x22c55e : 0x38bdf8);
      this.hoverMarker.scale.setScalar(this.markerScale * (picked.snapped ? 1.2 : 0.9));
      this.hoverMarker.visible = true;
    } else {
      this.hoverMarker.visible = false;
    }
  }

  _handlePointerDown(e) {
    if (!this.active || e.button !== 0) return;
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  }

  _handlePointerUp(e) {
    if (!this.active || e.button !== 0 || !this.pointerDownPos) return;
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    this.pointerDownPos = null;
    if (moved > 5) return; // User was orbiting, not clicking

    const picked = this._pickSurfacePoint(e.clientX, e.clientY);
    if (!picked) return;

    if (this.points.length >= 2) {
      this.points = [picked];
    } else {
      this.points.push(picked);
    }
    this._rebuildVisuals();
    this._emit();
  }

  _rebuildVisuals() {
    while (this.group.children.length > 0) {
      const c = this.group.children.pop();
      this.group.remove(c);
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    }

    const ptGeo = new THREE.SphereGeometry(this.markerScale * 1.15, 16, 12);
    const colors = [0x22c55e, 0xf97316];
    this.points.forEach((p, idx) => {
      const mat = new THREE.MeshBasicMaterial({ color: colors[idx % 2], depthTest: false });
      const m = new THREE.Mesh(ptGeo.clone(), mat);
      m.position.copy(p.point);
      m.renderOrder = 11;
      this.group.add(m);
    });
    ptGeo.dispose();

    if (this.points.length === 2) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        this.points[0].point,
        this.points[1].point,
      ]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 10;
      this.group.add(line);
    }
  }

  _emit() {
    if (!this.onChange) return;
    if (this.points.length === 2) {
      const a = this.points[0].point;
      const b = this.points[1].point;
      this.onChange({
        active: this.active,
        count: 2,
        distance: a.distanceTo(b),
        dx: Math.abs(b.x - a.x),
        dy: Math.abs(b.y - a.y),
        dz: Math.abs(b.z - a.z),
        snapped: this.points[0].snapped || this.points[1].snapped,
      });
    } else {
      this.onChange({ active: this.active, count: this.points.length });
    }
  }
}

// ============================================================================
// 4. Interactive X/Y/Z GPU Cross-Section Clipping Tool
// ============================================================================
export class ClippingTool {
  constructor(renderer, modelGroup) {
    this.renderer = renderer;
    this.modelGroup = modelGroup;
    this.renderer.localClippingEnabled = true;

    this.axes = {
      x: { enabled: false, flipped: false, value: 0, min: -50, max: 50, plane: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0) },
      y: { enabled: false, flipped: false, value: 0, min: -50, max: 50, plane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0) },
      z: { enabled: false, flipped: false, value: 0, min: -50, max: 50, plane: new THREE.Plane(new THREE.Vector3(0, 0, -1), 0) },
    };
  }

  updateBounds(bbox) {
    if (!bbox || bbox.isEmpty()) return;
    const pad = 1.0;
    for (const ax of ['x', 'y', 'z']) {
      const st = this.axes[ax];
      st.min = bbox.min[ax] - pad;
      st.max = bbox.max[ax] + pad;
      if (!st.enabled) {
        st.value = (st.min + st.max) / 2;
      } else {
        st.value = Math.max(st.min, Math.min(st.max, st.value));
      }
      this._syncPlane(ax);
    }
    this.applyToModel();
  }

  setAxis(ax, { enabled, value, flipped }) {
    const st = this.axes[ax];
    if (!st) return;
    if (enabled !== undefined) st.enabled = Boolean(enabled);
    if (value !== undefined && Number.isFinite(value)) st.value = value;
    if (flipped !== undefined) st.flipped = Boolean(flipped);
    this._syncPlane(ax);
    this.applyToModel();
  }

  reset() {
    for (const ax of ['x', 'y', 'z']) {
      const st = this.axes[ax];
      st.enabled = false;
      st.flipped = false;
      st.value = (st.min + st.max) / 2;
      this._syncPlane(ax);
    }
    this.applyToModel();
  }

  _syncPlane(ax) {
    const st = this.axes[ax];
    // Default keeps coordinate <= value (normal pointing negative); flipped keeps >= value
    const sign = st.flipped ? 1 : -1;
    st.plane.normal.set(
      ax === 'x' ? sign : 0,
      ax === 'y' ? sign : 0,
      ax === 'z' ? sign : 0
    );
    st.plane.constant = -sign * st.value;
  }

  getActivePlanes() {
    const active = [];
    for (const ax of ['x', 'y', 'z']) {
      if (this.axes[ax].enabled) active.push(this.axes[ax].plane);
    }
    return active;
  }

  applyToModel() {
    const planes = this.getActivePlanes();
    this.modelGroup.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          const prevCount = Array.isArray(m.clippingPlanes) ? m.clippingPlanes.length : 0;
          m.clippingPlanes = planes;
          m.clipShadows = true;
          if (prevCount !== planes.length) {
            m.needsUpdate = true;
          }
        }
      }
    });
  }
}

// ============================================================================
// 5. 3D Printer Build-Plate Size Overlay & Fit Check
// ============================================================================
export const PRINTER_BEDS = {
  none:   { label: 'Bed: Off', w: 0, d: 0 },
  p1s:    { label: 'Bambu P1S / X1C (256×256)', w: 256, d: 256 },
  prusa:  { label: 'Ender 3 / Prusa (220×220)', w: 220, d: 220 },
  a1mini: { label: 'Bambu A1 Mini (180×180)', w: 180, d: 180 },
  large:  { label: 'Large Bed (300×300)', w: 300, d: 300 },
};

export class PrinterBedOverlay {
  constructor(scene) {
    this.scene = scene;
    this.presetKey = 'none';
    this.group = new THREE.Group();
    this.scene.add(this.group);
  }

  setPreset(key, bbox) {
    this.presetKey = PRINTER_BEDS[key] ? key : 'none';
    return this.update(bbox);
  }

  update(bbox) {
    while (this.group.children.length > 0) {
      const c = this.group.children.pop();
      this.group.remove(c);
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    }

    const bed = PRINTER_BEDS[this.presetKey];
    if (!bed || bed.w <= 0) return null;

    let cx = 0, cy = 0;
    let modelX = 0, modelY = 0;
    let fits = true;
    if (bbox && !bbox.isEmpty()) {
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      bbox.getCenter(center);
      bbox.getSize(size);
      cx = center.x;
      cy = center.y;
      modelX = size.x;
      modelY = size.y;
      // Check both unrotated and 90-deg rotated fit on the XY bed
      fits = (modelX <= bed.w && modelY <= bed.d) || (modelY <= bed.w && modelX <= bed.d);
    }

    const hw = bed.w / 2;
    const hd = bed.d / 2;
    const borderColor = fits ? 0x22c55e : 0xef4444;

    // Subtle tinted bed footprint plane at Z = -0.08 (just below grid to avoid z-fighting)
    const planeGeo = new THREE.PlaneGeometry(bed.w, bed.d);
    const planeMat = new THREE.MeshBasicMaterial({
      color: borderColor,
      transparent: true,
      opacity: fits ? 0.05 : 0.10,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const planeMesh = new THREE.Mesh(planeGeo, planeMat);
    planeMesh.position.set(cx, cy, -0.08);
    this.group.add(planeMesh);

    // Crisp outer bed perimeter outline
    const pts = [
      new THREE.Vector3(cx - hw, cy - hd, 0.05),
      new THREE.Vector3(cx + hw, cy - hd, 0.05),
      new THREE.Vector3(cx + hw, cy + hd, 0.05),
      new THREE.Vector3(cx - hw, cy + hd, 0.05),
      new THREE.Vector3(cx - hw, cy - hd, 0.05),
    ];
    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const lineMat = new THREE.LineBasicMaterial({ color: borderColor });
    this.group.add(new THREE.Line(lineGeo, lineMat));

    return { fits, key: this.presetKey, bedW: bed.w, bedD: bed.d, modelX, modelY };
  }
}
