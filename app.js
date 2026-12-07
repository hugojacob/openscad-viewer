import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import {
  computeMeshMetrics,
  build3mfFromOffData,
  MeasurementTool,
  ClippingTool,
  PrinterBedOverlay,
} from './cad-tools.js';

// ============================================================================
// Configuration — Reusable across all GitHub OpenSCAD repos
// ============================================================================
const DEFAULT_GITHUB_USER = 'hugojacob';
const GALLERY_TOPIC = 'openscad';
const VALID_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RESERVED_URL_PARAMS = new Set(['repo', 'file', 'ref', 'url', 'embed', 'user']);

// Curated fallback / metadata overrides for DEFAULT_GITHUB_USER
const FALLBACK_MODELS = [
  {
    repo: 'hugojacob/gate_release_mechanism',
    file: 'gate_release_mechanism.scad',
    ref: 'main',
    title: 'Driveway Gate Release Mechanism',
    description: 'Pure-axial M34×6 buttress manual release screw with embedded €0.05 steel coin wear pad and full-depth weatherproof dome cover.',
    preview: 'preview_assembly_closed.png',
  },
  {
    repo: 'hugojacob/name_puzzle',
    file: 'name_puzzle.scad',
    ref: 'main',
    title: 'Toddler-Safe Customizable Name Puzzle',
    description: 'Single-line rounded-edge name puzzle sized under 22 cm. Type any name in the Customizer and download ready-to-print STLs.',
    preview: 'preview_assembly.png',
  },
  {
    repo: 'hugojacob/animal-memory-game',
    file: 'scad/animal_memory_game.scad',
    ref: 'main',
    title: 'Animal Emoji Memory Game Cards',
    description: '15-pair (30-card) flat animal emoji memory game (50×50×2 mm) with flush face-down white inlays for the Bambu Lab P1S.',
    preview: 'images/preview_cards.png',
  },
  {
    repo: 'hugojacob/animal-memory-game',
    file: 'scad/animal_memory_case.scad',
    ref: 'main',
    title: 'Toddler-Safe Vertical Card Case',
    description: '30-card vertical storage box with dual compliant spring-tab detents — easy for a 2-year-old to pull open, stays shut in a bag.',
    preview: 'images/preview_cards.png',
  },
];

// ============================================================================
// DOM References
// ============================================================================
const elGalleryView = document.getElementById('gallery-view');
const elViewerView = document.getElementById('viewer-view');
const elGalleryGrid = document.getElementById('gallery-grid');
const elGalleryStatus = document.getElementById('gallery-status');
const elLoadForm = document.getElementById('load-repo-form');
const elInputRepo = document.getElementById('input-repo');
const elInputFile = document.getElementById('input-file');

const elBreadcrumb = document.getElementById('model-breadcrumb');
const elGithubLink = document.getElementById('github-link');
const elBtnShare = document.getElementById('btn-share');
const elExportGroup = document.getElementById('export-group');
const elSelectExportFormat = document.getElementById('select-export-format');
const elBtnDownloadStl = document.getElementById('btn-download-stl');
const elBtnToggleSidebar = document.getElementById('btn-toggle-sidebar');

const elViewportWrap = document.getElementById('viewport-wrap');
const elCanvas = document.getElementById('viewport');
const elLoading = document.getElementById('loading-overlay');
const elLoadingText = document.getElementById('loading-text');
const elErrorBanner = document.getElementById('error-banner');
const elErrorText = document.getElementById('error-text');
const elRenderStats = document.getElementById('render-stats');
const elInfoHud = document.getElementById('info-hud');
const elInfoSize = document.getElementById('info-size');
const elInfoVolume = document.getElementById('info-volume');
const elInfoWeight = document.getElementById('info-weight');
const elInfoManifold = document.getElementById('info-manifold');
const elInfoBedRow = document.getElementById('info-bed-row');
const elInfoBedFit = document.getElementById('info-bed-fit');
const elMeasurePanel = document.getElementById('measure-panel');
const elMeasureReadout = document.getElementById('measure-readout');
const elSlicePanel = document.getElementById('slice-panel');
const elSelectBed = document.getElementById('select-bed');
const elConsoleDrawer = document.getElementById('console-drawer');
const elConsoleOutput = document.getElementById('console-output');

const elSidebar = document.getElementById('sidebar');
const elParamsContainer = document.getElementById('params-container');
const elChkAutoRender = document.getElementById('chk-autorender');
const elBtnRender = document.getElementById('btn-render');
const elBtnResetParams = document.getElementById('btn-reset-params');

// ============================================================================
// Utilities (Paths, URLs, Cloning, Filenames)
// ============================================================================
function cloneVal(v) {
  return Array.isArray(v) ? v.map(cloneVal) : v;
}

function normalizeRepoPath(rawPath) {
  const clean = String(rawPath || '').replace(/\\/g, '/');
  const stack = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        throw new Error(`Invalid relative path escaping repository root: ${rawPath}`);
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  if (stack.length === 0) {
    throw new Error(`Invalid empty file path: ${rawPath}`);
  }
  return stack.join('/');
}

function encodePathSegments(path) {
  return String(path)
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function validateRepo(repo) {
  const clean = String(repo || '').trim();
  if (!VALID_REPO_RE.test(clean)) {
    throw new Error(`Invalid GitHub repository "${clean}". Expected "owner/repo".`);
  }
  return clean;
}

function validateHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }
  return parsed;
}

function sanitizeFilenamePart(str) {
  return String(str || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+|_+$/g, '');
}

function stripScadComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function parseRepoInput(rawRepoInput, rawFileInput) {
  const trimmed = rawRepoInput.trim();
  let repo = trimmed;
  let file = rawFileInput.trim();
  let ref = '';

  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        repo = `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
        if ((parts[2] === 'blob' || parts[2] === 'tree') && parts.length >= 4) {
          ref = decodeURIComponent(parts[3]);
          if (parts[2] === 'blob' && parts.length >= 5 && !file) {
            file = parts.slice(4).map(decodeURIComponent).join('/');
          }
        }
      }
    } catch {
      // Fall through to standard validation
    }
  } else {
    repo = trimmed.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }

  return { repo, file, ref };
}

// ============================================================================
// Worker RPC Manager (Preview worker with cancellation + isolated STL worker)
// ============================================================================
class WorkerClient {
  constructor() {
    this.worker = null;
    this.rpcCounter = 0;
    this.pending = new Map();
  }

  _ensureWorker() {
    if (!this.worker) {
      this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => {
        const { id, ok, error, logs, ...rest } = e.data;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (ok) {
          p.resolve({ logs, ...rest });
        } else {
          const err = new Error(error || 'OpenSCAD worker error');
          err.logs = logs || [];
          p.reject(err);
        }
      };
      this.worker.onerror = (e) => {
        const err = new Error(e.message || 'OpenSCAD worker crashed');
        this._rejectAll(err);
        this.worker = null;
      };
    }
    return this.worker;
  }

  _rejectAll(err) {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  hasPending() {
    return this.pending.size > 0;
  }

  cancelAll() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const err = new Error('Render cancelled');
    err.cancelled = true;
    this._rejectAll(err);
  }

  call(type, payload) {
    const id = ++this.rpcCounter;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._ensureWorker().postMessage({ id, type, payload });
    });
  }
}

const previewWorker = new WorkerClient();
const stlWorker = new WorkerClient();

// ============================================================================
// Loading Overlay Ref-Counting (prevents preview & STL export clobbering)
// ============================================================================
const activeLoading = new Map();

function pushLoading(key, text) {
  activeLoading.set(key, text);
  elLoadingText.textContent = text;
  elLoading.classList.remove('hidden');
}

function popLoading(key) {
  activeLoading.delete(key);
  if (activeLoading.size === 0) {
    elLoading.classList.add('hidden');
  } else {
    const lastText = Array.from(activeLoading.values()).pop();
    elLoadingText.textContent = lastText;
  }
}

function showError(msg) {
  elErrorText.textContent = msg;
  elErrorBanner.classList.remove('hidden');
}

function clearError() {
  elErrorBanner.classList.add('hidden');
}

// ============================================================================
// Three.js Z-Up CAD Scene
// ============================================================================
let scene, camera, renderer, controls, modelGroup, gridHelper;
let measurementTool = null;
let clippingTool = null;
let printerBedOverlay = null;
let infoHudEnabled = true;
let wireframeMode = false;
let hasFramedCamera = false;
let lastBoundingBox = null;
let lastMetrics = null;

function initThree() {
  THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

  scene = new THREE.Scene();

  const w = elViewportWrap.clientWidth || 800;
  const h = elViewportWrap.clientHeight || 600;
  camera = new THREE.PerspectiveCamera(40, w / h, 0.5, 4000);
  camera.position.set(160, -170, 130);

  renderer = new THREE.WebGLRenderer({ canvas: elCanvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  elCanvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    showError('WebGL context was lost. Please reload the page to restore the 3D viewport.');
  });

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxDistance = 2000;

  // Crisp studio 3-point lighting for CAD readability
  const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(150, -180, 260);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
  fillLight.position.set(-200, 140, 100);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffffff, 0.35);
  rimLight.position.set(0, 220, -120);
  scene.add(rimLight);

  // Build-plate grid on XY plane (Z = 0)
  gridHelper = new THREE.GridHelper(260, 26, 0x3b455e, 0x222838);
  gridHelper.rotation.x = Math.PI / 2;
  scene.add(gridHelper);

  modelGroup = new THREE.Group();
  scene.add(modelGroup);

  clippingTool = new ClippingTool(renderer, modelGroup);
  measurementTool = new MeasurementTool(
    scene,
    camera,
    renderer.domElement,
    modelGroup,
    renderMeasureReadout,
    () => (clippingTool ? clippingTool.getActivePlanes() : []),
  );
  printerBedOverlay = new PrinterBedOverlay(scene);

  const resizeObserver = new ResizeObserver(() => {
    const rw = elViewportWrap.clientWidth;
    const rh = elViewportWrap.clientHeight;
    if (rw > 0 && rh > 0) {
      camera.aspect = rw / rh;
      camera.updateProjectionMatrix();
      renderer.setSize(rw, rh, false);
    }
  });
  resizeObserver.observe(elViewportWrap);

  (function animate() {
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  })();
}

function clearModel() {
  const children = [...modelGroup.children];
  for (const child of children) {
    modelGroup.remove(child);
    child.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}

// Parse OpenSCAD --export-format=off with per-face sRGB->linear RGBA colors
function parseOffToMeshes(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l.length > 0);

  if (!lines.length) throw new Error('Model produced empty geometry.');

  let idx = 0;
  let headerCounts;
  const headerMatch = lines[0].match(/^(?:C|N|CN)?OFF(?:\s+(.*))?$/);
  if (headerMatch) {
    headerCounts = (headerMatch[1] || '').trim();
    idx = 1;
    if (!headerCounts) {
      if (lines.length < 2) throw new Error('Invalid OFF file: missing vertex/face counts.');
      headerCounts = lines[1];
      idx = 2;
    }
  } else {
    throw new Error('Unexpected OFF header from OpenSCAD.');
  }

  const [numVerts, numFaces] = headerCounts.split(/\s+/).map(Number);
  if (!Number.isInteger(numVerts) || !Number.isInteger(numFaces) || numVerts < 3 || numFaces < 1) {
    throw new Error('Model rendered 0 faces (check Customizer parameters).');
  }
  if (idx + numVerts + numFaces > lines.length) {
    throw new Error('Truncated OFF file from OpenSCAD.');
  }

  const verts = new Float64Array(numVerts * 3);
  for (let i = 0; i < numVerts; i++) {
    const p = lines[idx + i].split(/\s+/);
    const x = Number(p[0]);
    const y = Number(p[1]);
    const z = Number(p[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Invalid vertex coordinates in OFF at vertex ${i}.`);
    }
    verts[i * 3] = x;
    verts[i * 3 + 1] = y;
    verts[i * 3 + 2] = z;
  }
  idx += numVerts;

  const opaquePos = [];
  const opaqueCol = [];
  const transPos = [];
  const transCol = []; // 4-component RGBA vertex colors
  const indexedTriangles = []; // [v0, v1, v2, colorIdx, ...] for 3MF export
  const paletteColors = [];    // [[sr, sg, sb, a], ...]
  const paletteMap = new Map();

  const getPaletteIdx = (sr, sg, sb, a) => {
    const key = `${Math.round(sr * 255)},${Math.round(sg * 255)},${Math.round(sb * 255)},${Math.round(a * 255)}`;
    let ci = paletteMap.get(key);
    if (ci === undefined) {
      ci = paletteColors.length;
      paletteColors.push([sr, sg, sb, a]);
      paletteMap.set(key, ci);
    }
    return ci;
  };

  const tmpColor = new THREE.Color();
  const defSr = 0.96, defSg = 0.80, defSb = 0.28;
  tmpColor.setRGB(defSr, defSg, defSb, THREE.SRGBColorSpace);
  const defR = tmpColor.r, defG = tmpColor.g, defB = tmpColor.b;

  for (let f = 0; f < numFaces; f++) {
    const rawTokens = lines[idx + f].split(/\s+/);
    const n = Number(rawTokens[0]);
    if (!Number.isInteger(n) || n < 3 || rawTokens.length < n + 1) continue;

    const faceVerts = new Array(n);
    let validFace = true;
    for (let k = 0; k < n; k++) {
      const vi = Number(rawTokens[1 + k]);
      if (!Number.isInteger(vi) || vi < 0 || vi >= numVerts) {
        validFace = false;
        break;
      }
      faceVerts[k] = vi;
    }
    if (!validFace) continue;

    let sr = defSr, sg = defSg, sb = defSb;
    let linR = defR, linG = defG, linB = defB, alpha = 1.0;
    const colorRaw = rawTokens.slice(n + 1, Math.min(rawTokens.length, n + 5));
    if (colorRaw.length >= 3) {
      const colorNums = colorRaw.map(Number);
      if (colorNums.every(Number.isFinite)) {
        const hasGt1 = colorNums.some((c) => c > 1);
        const hasDecimal = colorRaw.some((tok) => tok.includes('.'));
        const isByteRange = hasGt1 || (!hasDecimal && colorNums.every((c) => Number.isInteger(c)));
        const scale = isByteRange ? 1 / 255 : 1;

        sr = Math.max(0, Math.min(1, colorNums[0] * scale));
        sg = Math.max(0, Math.min(1, colorNums[1] * scale));
        sb = Math.max(0, Math.min(1, colorNums[2] * scale));
        alpha = colorNums.length >= 4 ? Math.max(0, Math.min(1, colorNums[3] * scale)) : 1.0;

        tmpColor.setRGB(sr, sg, sb, THREE.SRGBColorSpace);
        linR = tmpColor.r;
        linG = tmpColor.g;
        linB = tmpColor.b;
      }
    }

    const colorIdx = getPaletteIdx(sr, sg, sb, alpha);
    const isTrans = alpha < 0.98;
    const v0 = faceVerts[0];

    for (let k = 1; k < n - 1; k++) {
      const v1 = faceVerts[k];
      const v2 = faceVerts[k + 1];
      indexedTriangles.push(v0, v1, v2, colorIdx);
      if (isTrans) {
        transPos.push(
          verts[v0 * 3], verts[v0 * 3 + 1], verts[v0 * 3 + 2],
          verts[v1 * 3], verts[v1 * 3 + 1], verts[v1 * 3 + 2],
          verts[v2 * 3], verts[v2 * 3 + 1], verts[v2 * 3 + 2],
        );
        transCol.push(
          linR, linG, linB, alpha,
          linR, linG, linB, alpha,
          linR, linG, linB, alpha,
        );
      } else {
        opaquePos.push(
          verts[v0 * 3], verts[v0 * 3 + 1], verts[v0 * 3 + 2],
          verts[v1 * 3], verts[v1 * 3 + 1], verts[v1 * 3 + 2],
          verts[v2 * 3], verts[v2 * 3 + 1], verts[v2 * 3 + 2],
        );
        opaqueCol.push(linR, linG, linB, linR, linG, linB, linR, linG, linB);
      }
    }
  }

  const triCount = (opaquePos.length + transPos.length) / 9;
  if (triCount === 0) {
    throw new Error('Model produced 0 valid triangles.');
  }

  const flatPositions = new Float32Array(opaquePos.length + transPos.length);
  flatPositions.set(opaquePos, 0);
  flatPositions.set(transPos, opaquePos.length);

  const meshes = [];
  if (opaquePos.length > 0) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(opaquePos, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(opaqueCol, 3));
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.08,
      flatShading: true,
      wireframe: wireframeMode,
      side: THREE.DoubleSide,
    });
    meshes.push(new THREE.Mesh(geom, mat));
  }

  if (transPos.length > 0) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(transPos, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(transCol, 4));
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.35,
      metalness: 0.05,
      flatShading: true,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      wireframe: wireframeMode,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = 2;
    meshes.push(mesh);
  }

  return {
    meshes,
    triCount,
    flatPositions,
    offData: { verts, triangles: indexedTriangles, colors: paletteColors },
  };
}

function updateInfoHud(metrics) {
  lastMetrics = metrics && metrics.triCount > 0 ? metrics : null;
  if (!lastMetrics) {
    elInfoHud.classList.add('hidden');
    return;
  }
  const { size, volumeCm3, areaCm2, petgSolidG, petgEstG, plaSolidG, manifoldChecked, isManifold, openEdges, nonManifoldEdges } = metrics;
  elInfoSize.textContent = `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`;
  elInfoVolume.textContent = `${volumeCm3.toFixed(1)} cm³`;
  elInfoVolume.title = `Surface area: ${areaCm2.toFixed(1)} cm²`;
  elInfoWeight.textContent = `~${petgEstG.toFixed(1)} g (${petgSolidG.toFixed(1)} g solid)`;
  elInfoWeight.title = `PETG (1.27 g/cm³): ~${petgEstG.toFixed(1)} g @ ~40% infill / ${petgSolidG.toFixed(1)} g @ 100% solid | PLA solid: ${plaSolidG.toFixed(1)} g`;

  elInfoManifold.classList.remove('status-ok', 'status-warn', 'status-err');
  if (!manifoldChecked) {
    elInfoManifold.textContent = `${metrics.triCount.toLocaleString()} tris`;
  } else if (isManifold) {
    elInfoManifold.textContent = '✓ Watertight';
    elInfoManifold.classList.add('status-ok');
  } else {
    elInfoManifold.textContent = `⚠ ${openEdges} open / ${nonManifoldEdges} non-manifold`;
    elInfoManifold.classList.add('status-warn');
  }

  if (infoHudEnabled) {
    elInfoHud.classList.remove('hidden');
  }
}

function updateBedFitHud(fit) {
  elInfoBedFit.classList.remove('status-ok', 'status-err');
  if (!fit) {
    elInfoBedRow.classList.add('hidden');
    elSelectBed.classList.remove('active');
    return;
  }
  elSelectBed.classList.add('active');
  elInfoBedRow.classList.remove('hidden');
  if (fit.fits) {
    elInfoBedFit.textContent = `✓ Fits ${fit.bedW}×${fit.bedD} mm`;
    elInfoBedFit.classList.add('status-ok');
  } else {
    elInfoBedFit.textContent = `✕ Exceeds ${fit.bedW}×${fit.bedD} mm`;
    elInfoBedFit.classList.add('status-err');
  }
}

function renderMeasureReadout(state) {
  if (!state || state.count === 0) {
    elMeasureReadout.textContent = 'Click 2 points on the model (snaps to vertices).';
    return;
  }
  if (state.count === 1) {
    elMeasureReadout.textContent = 'Point A set — click a second point to measure.';
    return;
  }
  elMeasureReadout.innerHTML = '';
  const distEl = document.createElement('div');
  distEl.className = 'measure-dist';
  distEl.textContent = `${state.distance.toFixed(2)} mm`;
  const deltasEl = document.createElement('div');
  deltasEl.className = 'measure-deltas';
  deltasEl.textContent = `ΔX ${state.dx.toFixed(2)} · ΔY ${state.dy.toFixed(2)} · ΔZ ${state.dz.toFixed(2)}`;
  elMeasureReadout.append(distEl, deltasEl);
}

function syncSliceSlidersFromTool() {
  if (!clippingTool) return;
  for (const ax of ['x', 'y', 'z']) {
    const st = clippingTool.axes[ax];
    const en = document.getElementById(`slice-en-${ax}`);
    const rng = document.getElementById(`slice-rng-${ax}`);
    const val = document.getElementById(`slice-val-${ax}`);
    const flip = document.getElementById(`slice-flip-${ax}`);
    if (!en || !rng || !val || !flip) continue;
    en.checked = st.enabled;
    const span = Math.max(0.1, st.max - st.min);
    const step = Math.max(0.01, span / 400);
    const decimals = step < 0.1 ? 2 : 1;
    rng.min = st.min.toFixed(decimals);
    rng.max = st.max.toFixed(decimals);
    rng.step = step.toFixed(2);
    rng.value = st.value.toFixed(decimals);
    val.textContent = st.value.toFixed(decimals);
    flip.classList.toggle('active', st.flipped);
  }
}

function updateCameraBounds() {
  if (!lastBoundingBox || lastBoundingBox.isEmpty()) return;
  const size = new THREE.Vector3();
  lastBoundingBox.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 20);
  camera.near = Math.max(0.1, maxDim * 0.005);
  camera.far = Math.max(2000, maxDim * 40);
  controls.minDistance = Math.max(0.5, maxDim * 0.05);
  controls.maxDistance = Math.max(2000, maxDim * 20);
  camera.updateProjectionMatrix();
}

function loadMeshBuffer(format, buffer) {
  clearModel();
  let triCount = 0;
  let flatPositions = null;

  if (format === 'off') {
    const text = new TextDecoder().decode(buffer);
    const parsed = parseOffToMeshes(text);
    for (const m of parsed.meshes) modelGroup.add(m);
    triCount = parsed.triCount;
    flatPositions = parsed.flatPositions;
  } else {
    const loader = new STLLoader();
    const geom = loader.parse(buffer);
    if (!geom.attributes.position || geom.attributes.position.count === 0) {
      geom.dispose();
      throw new Error('Model produced empty STL geometry.');
    }
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xe2a83b,
      roughness: 0.4,
      metalness: 0.1,
      flatShading: true,
      wireframe: wireframeMode,
      side: THREE.DoubleSide,
    });
    modelGroup.add(new THREE.Mesh(geom, mat));
    triCount = geom.attributes.position.count / 3;
    flatPositions = geom.attributes.position.array;
  }

  lastBoundingBox = new THREE.Box3().setFromObject(modelGroup);
  updateCameraBounds();

  const size = new THREE.Vector3();
  lastBoundingBox.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 20);

  if (flatPositions) {
    const metrics = computeMeshMetrics(flatPositions);
    updateInfoHud(metrics);
  }
  if (measurementTool) {
    measurementTool.clear();
    measurementTool.setModelScale(maxDim);
  }
  if (clippingTool) {
    clippingTool.updateBounds(lastBoundingBox);
    syncSliceSlidersFromTool();
  }
  if (printerBedOverlay) {
    updateBedFitHud(printerBedOverlay.update(lastBoundingBox));
  }

  if (!hasFramedCamera) {
    setCameraPreset('iso');
    hasFramedCamera = true;
  }
  return Math.round(triCount);
}

function setCameraPreset(preset) {
  if (!lastBoundingBox || lastBoundingBox.isEmpty()) return;
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  lastBoundingBox.getCenter(center);
  lastBoundingBox.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 20);
  const dist = maxDim * 1.95;

  controls.target.copy(center);
  if (preset === 'top') {
    camera.position.set(center.x, center.y - dist * 0.001, center.z + dist);
  } else if (preset === 'front') {
    camera.position.set(center.x, center.y - dist, center.z);
  } else if (preset === 'side') {
    camera.position.set(center.x + dist, center.y, center.z);
  } else {
    camera.position.set(center.x + dist * 0.65, center.y - dist * 0.8, center.z + dist * 0.65);
  }
  updateCameraBounds();
  controls.update();
}

// ============================================================================
// GitHub Model Fetching (with auto .scad detection & normalized include/use)
// ============================================================================
async function resolveRepoInfo(rawRepo, rawFile, rawRef) {
  const repo = validateRepo(rawRepo);
  let branch = rawRef ? rawRef.trim() : '';
  let scadFile = rawFile ? normalizeRepoPath(rawFile) : '';

  if (!branch || !scadFile) {
    const repoRes = await fetch(`https://api.github.com/repos/${repo}`);
    if (repoRes.status === 404) {
      throw new Error(`GitHub repository "${repo}" was not found (404) or is private.`);
    }
    if (repoRes.ok) {
      const repoJson = await repoRes.json();
      if (!branch) branch = repoJson.default_branch || 'main';
    } else if (!branch) {
      branch = 'main';
    }
  }

  if (!scadFile) {
    const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${encodePathSegments(branch)}?recursive=1`;
    const treeRes = await fetch(treeUrl);
    if (!treeRes.ok) {
      throw new Error(`Could not list files in ${repo}@${branch} (${treeRes.status}). Specify &file=model.scad.`);
    }
    const treeJson = await treeRes.json();
    const scadFiles = (treeJson.tree || [])
      .filter((n) => n.type === 'blob' && n.path.toLowerCase().endsWith('.scad'))
      .map((n) => n.path);
    if (!scadFiles.length) throw new Error(`No .scad files found in ${repo}.`);

    const repoShort = repo.split('/')[1].toLowerCase();
    const preferred = scadFiles.find((p) => p.toLowerCase() === `${repoShort}.scad`);
    if (preferred) {
      scadFile = preferred;
    } else {
      scadFiles.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
      scadFile = scadFiles[0];
    }
  }

  return { repo, file: normalizeRepoPath(scadFile), ref: branch };
}

async function fetchScadBundle({ repo, file, ref, rawUrl }) {
  const files = [];
  const seen = new Set();

  async function fetchOne(relPath, urlOverride) {
    const clean = normalizeRepoPath(relPath);
    if (seen.has(clean)) return;
    seen.add(clean);

    const url = urlOverride || `https://raw.githubusercontent.com/${repo}/${encodePathSegments(ref)}/${encodePathSegments(clean)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${clean} (${res.status} from ${url})`);
    const content = await res.text();
    files.push({ path: clean, content });

    // Discover relative include <...> / use <...> dependencies (stripping comments first)
    if (!urlOverride) {
      const baseDir = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/') + 1) : '';
      const stripped = stripScadComments(content);
      const depRegex = /^\s*(?:include|use)\s*<([^>]+)>/gm;
      let m;
      while ((m = depRegex.exec(stripped)) !== null) {
        const dep = m[1].trim();
        if (!dep || dep.startsWith('/') || dep.includes('://')) continue;
        let normalizedDep;
        try {
          normalizedDep = normalizeRepoPath(baseDir + dep);
        } catch {
          continue; // Escapes repo root — skip safely
        }
        try {
          await fetchOne(normalizedDep);
        } catch {
          // Optional/external library — let OpenSCAD report if required
        }
      }
    }
  }

  if (rawUrl) {
    const parsedUrl = validateHttpUrl(rawUrl);
    const rawSegment = decodeURIComponent(parsedUrl.pathname.split('/').pop() || '');
    const safeName = sanitizeFilenamePart(rawSegment) || 'model.scad';
    const entryName = safeName.toLowerCase().endsWith('.scad') ? safeName : `${safeName}.scad`;
    await fetchOne(entryName, parsedUrl.href);
    return { files, entryFile: entryName };
  }

  const normalizedEntry = normalizeRepoPath(file);
  await fetchOne(normalizedEntry);
  return { files, entryFile: normalizedEntry };
}

// ============================================================================
// Customizer UI Builder (driven by OpenSCAD's --export-format=param JSON)
// ============================================================================
const viewerState = {
  repo: null,
  file: null,
  ref: null,
  rawUrl: null,
  files: [],
  entryFile: null,
  paramSchema: [],
  defaults: {},
  values: {},
  renderTimer: null,
  renderSeq: 0,
  shareResetTimer: null,
  hasModel: false,
};

function parseQueryOverride(raw, param) {
  if (Array.isArray(param.initial)) {
    let parsed = null;
    try {
      const maybe = JSON.parse(raw);
      if (Array.isArray(maybe)) parsed = maybe;
    } catch {
      const trimmed = raw.trim().replace(/^\[|\]$/g, '');
      parsed = trimmed ? trimmed.split(',').map((s) => s.trim()) : [];
    }
    if (!Array.isArray(parsed) || parsed.length !== param.initial.length) {
      return cloneVal(param.initial);
    }
    return param.initial.map((defItem, idx) => {
      const el = parsed[idx];
      if (typeof defItem === 'boolean') return el === true || el === 'true' || el === '1';
      if (typeof defItem === 'number') {
        const n = Number(el);
        return Number.isFinite(n) ? n : defItem;
      }
      return String(el ?? defItem);
    });
  }
  if (param.type === 'boolean') return raw === 'true' || raw === '1';
  if (param.type === 'number') {
    if (String(raw).trim() === '') return param.initial;
    const n = Number(raw);
    return Number.isFinite(n) ? n : param.initial;
  }
  return raw;
}

function buildCustomizerUI(paramSet, urlParams, preserveOpenGroups = null) {
  elParamsContainer.innerHTML = '';
  const params = (paramSet?.parameters || []).filter(
    (p) => !(p.group && /^hidden$/i.test(p.group.trim()))
  );

  viewerState.paramSchema = params;
  viewerState.defaults = {};
  viewerState.values = {};

  if (!params.length) {
    elParamsContainer.innerHTML = '<div class="muted pad">This model has no Customizer parameters.</div>';
    return;
  }

  // Group parameters preserving OpenSCAD section order
  const groups = new Map();
  for (const p of params) {
    const gName = p.group || 'Parameters';
    if (!groups.has(gName)) groups.set(gName, []);
    groups.get(gName).push(p);

    viewerState.defaults[p.name] = cloneVal(p.initial);
    const overrideKey = 'D_' + p.name;
    if (urlParams.has(overrideKey)) {
      viewerState.values[p.name] = parseQueryOverride(urlParams.get(overrideKey), p);
    } else if (urlParams.has(p.name) && !RESERVED_URL_PARAMS.has(p.name)) {
      viewerState.values[p.name] = parseQueryOverride(urlParams.get(p.name), p);
    } else {
      viewerState.values[p.name] = cloneVal(p.initial);
    }
  }

  let groupIndex = 0;
  let fieldCounter = 0;
  for (const [groupName, groupParams] of groups) {
    const details = document.createElement('details');
    details.className = 'param-group';
    details.dataset.groupName = groupName;
    details.open = preserveOpenGroups ? preserveOpenGroups.has(groupName) : groupIndex < 2;
    groupIndex++;

    const summary = document.createElement('summary');
    summary.textContent = groupName;
    details.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'param-group-body';

    for (const p of groupParams) {
      const row = document.createElement('div');
      row.className = 'param-row';
      const val = viewerState.values[p.name];
      const inputId = `param-input-${++fieldCounter}`;

      if (p.type === 'boolean' && !Array.isArray(p.initial)) {
        const wrap = document.createElement('label');
        wrap.className = 'param-bool-row';
        wrap.htmlFor = inputId;
        const left = document.createElement('div');
        const nm = document.createElement('div');
        nm.className = 'param-name';
        nm.textContent = p.name;
        left.appendChild(nm);
        if (p.caption) {
          const cap = document.createElement('div');
          cap.className = 'param-caption';
          cap.textContent = p.caption;
          left.appendChild(cap);
        }
        const chk = document.createElement('input');
        chk.id = inputId;
        chk.type = 'checkbox';
        chk.checked = Boolean(val);
        chk.dataset.param = p.name;
        chk.addEventListener('change', () => onParamChanged(p.name, chk.checked));
        wrap.appendChild(left);
        wrap.appendChild(chk);
        row.appendChild(wrap);
      } else {
        const labelRow = document.createElement('div');
        labelRow.className = 'param-label-row';
        const nm = document.createElement('label');
        nm.className = 'param-name';
        nm.textContent = p.name;
        if (!Array.isArray(p.initial)) nm.htmlFor = inputId;
        labelRow.appendChild(nm);
        row.appendChild(labelRow);

        if (p.caption) {
          const cap = document.createElement('div');
          cap.className = 'param-caption';
          cap.textContent = p.caption;
          row.appendChild(cap);
        }

        if (Array.isArray(p.initial)) {
          const grid = document.createElement('div');
          grid.className = 'param-vector-grid';
          const vecVal = Array.isArray(val) ? cloneVal(val) : cloneVal(p.initial);
          viewerState.values[p.name] = vecVal;

          p.initial.forEach((defEl, elemIdx) => {
            const cell = document.createElement('div');
            cell.className = 'param-vector-item';

            const idxTag = document.createElement('span');
            idxTag.className = 'param-vector-idx';
            idxTag.textContent = String(elemIdx);
            cell.appendChild(idxTag);

            const elInput = document.createElement('input');
            elInput.id = `${inputId}-${elemIdx}`;
            elInput.setAttribute('aria-label', `${p.name}[${elemIdx}]`);

            if (typeof defEl === 'boolean') {
              elInput.type = 'checkbox';
              elInput.checked = Boolean(vecVal[elemIdx]);
              elInput.addEventListener('change', () => {
                const next = cloneVal(viewerState.values[p.name]);
                next[elemIdx] = elInput.checked;
                onParamChanged(p.name, next);
              });
            } else if (typeof defEl === 'number') {
              elInput.type = 'number';
              elInput.value = String(vecVal[elemIdx]);
              elInput.step = p.step != null ? String(p.step) : 'any';
              if (p.min != null) elInput.min = String(p.min);
              if (p.max != null) elInput.max = String(p.max);
              elInput.addEventListener('input', () => {
                if (elInput.value.trim() === '') return;
                const n = Number(elInput.value);
                if (Number.isFinite(n)) {
                  const next = cloneVal(viewerState.values[p.name]);
                  next[elemIdx] = n;
                  onParamChanged(p.name, next);
                }
              });
            } else {
              elInput.type = 'text';
              elInput.value = String(vecVal[elemIdx] ?? '');
              elInput.addEventListener('input', () => {
                const next = cloneVal(viewerState.values[p.name]);
                next[elemIdx] = elInput.value;
                onParamChanged(p.name, next);
              });
            }

            cell.appendChild(elInput);
            grid.appendChild(cell);
          });
          row.appendChild(grid);
        } else if (Array.isArray(p.options) && p.options.length > 0) {
          const sel = document.createElement('select');
          sel.id = inputId;
          sel.dataset.param = p.name;

          let matched = false;
          for (const opt of p.options) {
            const o = document.createElement('option');
            o.value = String(opt.value);
            o.textContent = opt.name ? `${opt.name}` : String(opt.value);
            if (String(opt.value) === String(val)) {
              o.selected = true;
              matched = true;
            }
            sel.appendChild(o);
          }

          if (!matched) {
            const fallbackOpt = p.options.find((o) => String(o.value) === String(p.initial)) || p.options[0];
            sel.value = String(fallbackOpt.value);
            viewerState.values[p.name] = p.type === 'number' ? Number(fallbackOpt.value) : String(fallbackOpt.value);
          }

          sel.addEventListener('change', () => {
            const parsed = p.type === 'number' ? Number(sel.value) : sel.value;
            onParamChanged(p.name, parsed);
          });
          row.appendChild(sel);
        } else if (p.type === 'number') {
          const inputRow = document.createElement('div');
          inputRow.className = 'param-input-row';

          const num = document.createElement('input');
          num.id = inputId;
          num.type = 'number';
          num.value = String(val);
          num.step = p.step != null ? String(p.step) : 'any';
          if (p.min != null) num.min = String(p.min);
          if (p.max != null) num.max = String(p.max);
          num.dataset.param = p.name;

          if (p.min != null && p.max != null && p.max > p.min) {
            const range = document.createElement('input');
            range.type = 'range';
            range.min = String(p.min);
            range.max = String(p.max);
            const isIntSlider =
              p.step == null &&
              Number.isInteger(p.min) &&
              Number.isInteger(p.max) &&
              Number.isInteger(p.initial);
            range.step = p.step != null
              ? String(p.step)
              : isIntSlider
                ? '1'
                : String((p.max - p.min) / 100);
            range.value = String(val);
            range.dataset.paramRange = p.name;
            range.setAttribute('aria-label', `${p.name} slider`);

            range.addEventListener('input', () => {
              num.value = range.value;
              onParamChanged(p.name, Number(range.value));
            });
            num.addEventListener('input', () => {
              if (num.value.trim() === '') return;
              const n = Number(num.value);
              if (Number.isFinite(n)) {
                range.value = String(n);
                onParamChanged(p.name, n);
              }
            });
            inputRow.appendChild(range);
          } else {
            num.style.width = '100%';
            num.addEventListener('input', () => {
              if (num.value.trim() === '') return;
              const n = Number(num.value);
              if (Number.isFinite(n)) onParamChanged(p.name, n);
            });
          }

          inputRow.appendChild(num);
          row.appendChild(inputRow);
        } else if (p.type === 'string') {
          const txt = document.createElement('input');
          txt.id = inputId;
          txt.type = 'text';
          txt.value = String(val ?? '');
          if (Number.isInteger(p.maxLength) && p.maxLength > 0) {
            txt.maxLength = p.maxLength;
          }
          txt.dataset.param = p.name;
          txt.addEventListener('input', () => onParamChanged(p.name, txt.value));
          row.appendChild(txt);
        }
      }

      body.appendChild(row);
    }

    details.appendChild(body);
    elParamsContainer.appendChild(details);
  }
}

function getModifiedVars() {
  const vars = {};
  for (const [k, v] of Object.entries(viewerState.values)) {
    if (JSON.stringify(v) !== JSON.stringify(viewerState.defaults[k])) {
      vars[k] = v;
    }
  }
  return vars;
}

function onParamChanged(name, value) {
  viewerState.values[name] = cloneVal(value);
  if (elChkAutoRender.checked) {
    clearTimeout(viewerState.renderTimer);
    viewerState.renderTimer = setTimeout(() => triggerRender(), 350);
  }
}

// ============================================================================
// Rendering (with stale-job cancellation + OFF->STL fallback) & STL Export
// ============================================================================
async function triggerRender() {
  clearTimeout(viewerState.renderTimer);
  const seq = ++viewerState.renderSeq;

  // Terminate any long-running stale preview render immediately
  if (previewWorker.hasPending()) {
    previewWorker.cancelAll();
  }

  clearError();
  pushLoading('render', 'Rendering 3D model (Manifold WASM)…');
  elBtnRender.disabled = true;

  try {
    const vars = getModifiedVars();
    let res;
    let triCount;

    try {
      res = await previewWorker.call('render', {
        files: viewerState.files,
        entryFile: viewerState.entryFile,
        vars,
        format: 'off',
      });
      if (seq !== viewerState.renderSeq) return;
      elConsoleOutput.textContent = (res.logs || []).join('\n') || '(No console output)';
      triCount = loadMeshBuffer(res.format, res.buffer);
    } catch (offErr) {
      if (offErr?.cancelled || seq !== viewerState.renderSeq) return;
      // Fallback to binary STL if OFF export or parsing fails
      pushLoading('render', 'OFF unavailable, falling back to binary STL…');
      res = await previewWorker.call('render', {
        files: viewerState.files,
        entryFile: viewerState.entryFile,
        vars,
        format: 'stl',
      });
      if (seq !== viewerState.renderSeq) return;
      elConsoleOutput.textContent = (res.logs || []).join('\n') || '(No console output)';
      triCount = loadMeshBuffer('stl', res.buffer);
    }

    viewerState.hasModel = true;
    elRenderStats.textContent = `${triCount.toLocaleString()} tris · ${(res.elapsedMs / 1000).toFixed(2)}s`;
    if (!stlWorker.hasPending()) {
      elBtnDownloadStl.disabled = false;
    }
  } catch (err) {
    if (err?.cancelled || seq !== viewerState.renderSeq) return;
    if (Array.isArray(err.logs) && err.logs.length > 0) {
      elConsoleOutput.textContent = err.logs.join('\n');
    }
    showError(err.message || String(err));
    elRenderStats.textContent = 'Render failed';
  } finally {
    if (seq === viewerState.renderSeq) {
      popLoading('render');
      elBtnRender.disabled = false;
    }
  }
}

async function downloadExport() {
  if (!viewerState.hasModel || stlWorker.hasPending()) return;
  const fmt = (elSelectExportFormat?.value || 'stl').toLowerCase();
  const labels = {
    stl: 'binary STL',
    '3mf': '3MF (with colors)',
    off: 'OFF (with colors)',
    svg: '2D SVG',
    dxf: '2D DXF',
  };
  const mimeTypes = {
    stl: 'application/octet-stream',
    '3mf': 'model/3mf',
    off: 'text/plain;charset=utf-8',
    svg: 'image/svg+xml;charset=utf-8',
    dxf: 'application/dxf',
  };

  clearError();
  pushLoading('stl', `Generating ${labels[fmt] || fmt.toUpperCase()}…`);
  elBtnDownloadStl.disabled = true;

  try {
    const vars = getModifiedVars();
    const res = await stlWorker.call('render', {
      files: viewerState.files,
      entryFile: viewerState.entryFile,
      vars,
      format: fmt,
    });
    const rawStem = (viewerState.entryFile || 'model').replace(/\.scad$/i, '').split('/').pop();
    const stem = sanitizeFilenamePart(rawStem) || 'model';
    const partPart = vars.part ? sanitizeFilenamePart(vars.part) : '';
    const wordPart = vars.word ? sanitizeFilenamePart(vars.word) : '';
    const suffix = [partPart, wordPart].filter(Boolean).join('_');
    const baseName = `${stem}${suffix ? '_' + suffix : ''}`;
    const filename = `${baseName}.${fmt}`;

    let blob;
    if (fmt === '3mf') {
      const offText = new TextDecoder().decode(res.buffer);
      const parsed = parseOffToMeshes(offText);
      // Dispose temporary Three.js geometries created during OFF parse
      for (const m of parsed.meshes) {
        if (m.geometry) m.geometry.dispose();
        if (m.material) m.material.dispose();
      }
      blob = build3mfFromOffData(parsed.offData, baseName);
    } else {
      blob = new Blob([res.buffer], { type: mimeTypes[fmt] || 'application/octet-stream' });
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    if (Array.isArray(err.logs) && err.logs.length > 0) {
      elConsoleOutput.textContent = err.logs.join('\n');
    }
    const hint = (fmt === 'svg' || fmt === 'dxf')
      ? ' (Note: SVG/DXF export requires 2D geometry or projection().)'
      : '';
    showError(`${fmt.toUpperCase()} export failed: ${err.message || err}${hint}`);
  } finally {
    popLoading('stl');
    elBtnDownloadStl.disabled = !viewerState.hasModel;
  }
}

// ============================================================================
// Gallery View (Auto-discovers repos tagged with topic "openscad")
// ============================================================================
function renderGalleryCards(models, emptyMessage = '') {
  elGalleryGrid.innerHTML = '';
  if (!models.length) {
    const empty = document.createElement('div');
    empty.className = 'muted pad';
    empty.textContent = emptyMessage || 'No OpenSCAD repositories found. Load any public GitHub repo using the bar above.';
    elGalleryGrid.appendChild(empty);
    return;
  }

  for (const m of models) {
    const card = document.createElement('article');
    card.className = 'model-card';

    const viewerHref = `./?repo=${encodeURIComponent(m.repo)}` +
      (m.file ? `&file=${encodeURIComponent(m.file)}` : '') +
      (m.ref && m.ref !== 'main' ? `&ref=${encodeURIComponent(m.ref)}` : '');

    const thumb = document.createElement('a');
    thumb.className = 'model-thumb';
    thumb.href = viewerHref;
    if (m.preview) {
      const img = document.createElement('img');
      img.src = `https://raw.githubusercontent.com/${m.repo}/${encodePathSegments(m.ref || 'main')}/${encodePathSegments(m.preview)}`;
      img.alt = m.title;
      img.loading = 'lazy';
      img.onerror = () => { thumb.innerHTML = '<span class="model-thumb-placeholder">◆</span>'; };
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = '<span class="model-thumb-placeholder">◆</span>';
    }

    const body = document.createElement('div');
    body.className = 'model-body';

    const title = document.createElement('h3');
    title.className = 'model-title';
    title.textContent = m.title;

    const desc = document.createElement('p');
    desc.className = 'model-desc';
    desc.textContent = m.description || `OpenSCAD model from ${m.repo}`;

    const actions = document.createElement('div');
    actions.className = 'model-actions';

    const btnOpen = document.createElement('a');
    btnOpen.className = 'btn btn-primary';
    btnOpen.href = viewerHref;
    btnOpen.textContent = 'Open 3D Viewer';

    const btnGh = document.createElement('a');
    btnGh.className = 'btn btn-ghost';
    btnGh.href = `https://github.com/${m.repo}`;
    btnGh.target = '_blank';
    btnGh.rel = 'noopener noreferrer';
    btnGh.textContent = 'GitHub ↗';

    actions.append(btnOpen, btnGh);
    body.append(title, desc, actions);
    card.append(thumb, body);
    elGalleryGrid.appendChild(card);
  }
}

async function showGallery(user) {
  elGalleryView.classList.remove('hidden');
  elViewerView.classList.add('hidden');

  const owner = (user || DEFAULT_GITHUB_USER).trim();
  const isDefaultOwner = owner.toLowerCase() === DEFAULT_GITHUB_USER.toLowerCase();
  const models = isDefaultOwner ? FALLBACK_MODELS.map((m) => ({ ...m })) : [];
  const coveredRepos = new Set(models.map((m) => m.repo.toLowerCase()));

  if (models.length > 0) {
    renderGalleryCards(models);
  }
  elGalleryStatus.textContent = `Discovering @${owner} repos tagged #${GALLERY_TOPIC}…`;

  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(owner)}/repos?per_page=100&sort=updated`);
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const repos = await res.json();

    for (const r of repos) {
      if (r.archived || r.private) continue;
      const topics = r.topics || [];
      if (!topics.includes(GALLERY_TOPIC)) continue;
      const key = r.full_name.toLowerCase();
      if (!coveredRepos.has(key)) {
        coveredRepos.add(key);
        models.push({
          repo: r.full_name,
          file: '',
          ref: r.default_branch || 'main',
          title: r.name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          description: r.description || '',
          preview: 'preview_assembly.png',
        });
      }
    }

    renderGalleryCards(models, `No public repositories tagged #${GALLERY_TOPIC} found for @${owner}.`);
    elGalleryStatus.textContent = `${models.length} model${models.length === 1 ? '' : 's'} available`;
  } catch {
    renderGalleryCards(models, `Could not query GitHub repositories for @${owner}. Enter owner/repo above to open a model directly.`);
    elGalleryStatus.textContent = models.length > 0 ? `${models.length} featured models` : 'GitHub API unavailable';
  }
}

// ============================================================================
// Viewer Entrypoint
// ============================================================================
async function showViewer(params) {
  const embed = params.get('embed') === '1';
  if (embed) {
    document.body.classList.add('embed');
    elSidebar.classList.add('collapsed');
  }

  elGalleryView.classList.add('hidden');
  elViewerView.classList.remove('hidden');
  elBreadcrumb.classList.remove('hidden');
  elBtnShare.classList.remove('hidden');
  elExportGroup.classList.remove('hidden');
  elBtnToggleSidebar.classList.remove('hidden');

  pushLoading('init', 'Loading OpenSCAD WebAssembly & model…');

  try {
    initThree();

    // Warm up WASM in parallel with fetching the .scad file
    const warmupPromise = previewWorker.call('warmup', {}).catch(() => {});

    const rawUrl = params.get('url');
    if (rawUrl) {
      const parsedUrl = validateHttpUrl(rawUrl);
      viewerState.rawUrl = parsedUrl.href;
      const bundle = await fetchScadBundle({ rawUrl: parsedUrl.href });
      viewerState.files = bundle.files;
      viewerState.entryFile = bundle.entryFile;
      elBreadcrumb.textContent = bundle.entryFile;
      document.title = `${bundle.entryFile} — OpenSCAD Viewer`;
    } else {
      const resolved = await resolveRepoInfo(
        params.get('repo'),
        params.get('file'),
        params.get('ref'),
      );
      viewerState.repo = resolved.repo;
      viewerState.file = resolved.file;
      viewerState.ref = resolved.ref;

      elBreadcrumb.textContent = `${resolved.repo} / ${resolved.file}`;
      elGithubLink.href = `https://github.com/${resolved.repo}/blob/${encodePathSegments(resolved.ref)}/${encodePathSegments(resolved.file)}`;
      elGithubLink.classList.remove('hidden');
      document.title = `${resolved.file} — OpenSCAD Viewer`;

      const bundle = await fetchScadBundle(resolved);
      viewerState.files = bundle.files;
      viewerState.entryFile = bundle.entryFile;
    }

    await warmupPromise;
    pushLoading('init', 'Parsing Customizer parameters…');
    try {
      const { paramSet } = await previewWorker.call('parseParams', {
        files: viewerState.files,
        entryFile: viewerState.entryFile,
      });
      buildCustomizerUI(paramSet, params);
    } catch {
      elParamsContainer.innerHTML = '<div class="muted pad">Customizer unavailable for this file.</div>';
    }

    popLoading('init');
    await triggerRender();
  } catch (err) {
    popLoading('init');
    showError(err.message || String(err));
  }
}

// ============================================================================
// Event Wiring & Bootstrap
// ============================================================================
elLoadForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const { repo, file, ref } = parseRepoInput(elInputRepo.value, elInputFile.value);
  if (!repo) return;
  const qs = new URLSearchParams({ repo });
  if (file) qs.set('file', file);
  if (ref) qs.set('ref', ref);
  location.href = `./?${qs.toString()}`;
});

elBtnRender.addEventListener('click', () => triggerRender());
elBtnDownloadStl.addEventListener('click', () => downloadExport());

elBtnResetParams.addEventListener('click', () => {
  const openGroups = new Set(
    Array.from(elParamsContainer.querySelectorAll('details.param-group[open]'))
      .map((d) => d.dataset.groupName)
      .filter(Boolean)
  );
  buildCustomizerUI({ parameters: viewerState.paramSchema }, new URLSearchParams(), openGroups);
  triggerRender();
});

elBtnToggleSidebar.addEventListener('click', () => {
  elSidebar.classList.toggle('collapsed');
});

elBtnShare.addEventListener('click', async () => {
  const qs = new URLSearchParams();
  if (viewerState.rawUrl) {
    qs.set('url', viewerState.rawUrl);
  } else {
    if (viewerState.repo) qs.set('repo', viewerState.repo);
    if (viewerState.file) qs.set('file', viewerState.file);
    if (viewerState.ref && viewerState.ref !== 'main') qs.set('ref', viewerState.ref);
  }
  for (const [k, v] of Object.entries(getModifiedVars())) {
    qs.set('D_' + k, Array.isArray(v) ? JSON.stringify(v) : String(v));
  }
  const shareUrl = `${location.origin}${location.pathname}?${qs.toString()}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    elBtnShare.textContent = 'Copied!';
    clearTimeout(viewerState.shareResetTimer);
    viewerState.shareResetTimer = setTimeout(() => {
      elBtnShare.textContent = 'Share';
    }, 1400);
  } catch {
    prompt('Copy share link:', shareUrl);
  }
});

document.getElementById('btn-close-error').addEventListener('click', clearError);
document.getElementById('btn-console').addEventListener('click', (e) => {
  elConsoleDrawer.classList.toggle('hidden');
  e.currentTarget.classList.toggle('active', !elConsoleDrawer.classList.contains('hidden'));
});
document.getElementById('btn-close-console').addEventListener('click', () => {
  elConsoleDrawer.classList.add('hidden');
  document.getElementById('btn-console').classList.remove('active');
});

document.getElementById('btn-grid').addEventListener('click', (e) => {
  if (!gridHelper) return;
  gridHelper.visible = !gridHelper.visible;
  e.currentTarget.classList.toggle('active', gridHelper.visible);
});

document.getElementById('btn-wireframe').addEventListener('click', (e) => {
  wireframeMode = !wireframeMode;
  e.currentTarget.classList.toggle('active', wireframeMode);
  if (modelGroup) {
    modelGroup.traverse((obj) => {
      if (obj.isMesh && obj.material) obj.material.wireframe = wireframeMode;
    });
  }
});

document.querySelectorAll('[data-cam]').forEach((btn) => {
  btn.addEventListener('click', () => setCameraPreset(btn.dataset.cam));
});

// Model Info HUD toggle
document.getElementById('btn-info').addEventListener('click', (e) => {
  infoHudEnabled = !infoHudEnabled;
  e.currentTarget.classList.toggle('active', infoHudEnabled);
  elInfoHud.classList.toggle('hidden', !infoHudEnabled || !lastMetrics);
});

// Point-to-Point Measuring Tool
function toggleMeasureMode(forceState) {
  if (!measurementTool) return;
  const next = forceState !== undefined ? Boolean(forceState) : !measurementTool.active;
  measurementTool.setActive(next);
  document.getElementById('btn-measure').classList.toggle('active', next);
  elMeasurePanel.classList.toggle('hidden', !next);
}

document.getElementById('btn-measure').addEventListener('click', () => toggleMeasureMode());
document.getElementById('btn-measure-clear').addEventListener('click', () => measurementTool?.clear());
document.getElementById('btn-measure-close').addEventListener('click', () => {
  measurementTool?.clear();
  toggleMeasureMode(false);
});

// Interactive X/Y/Z Cross-Section Slice Panel
function toggleSlicePanel(forceState) {
  const show = forceState !== undefined ? Boolean(forceState) : elSlicePanel.classList.contains('hidden');
  elSlicePanel.classList.toggle('hidden', !show);
  document.getElementById('btn-slice').classList.toggle('active', show || Boolean(clippingTool?.getActivePlanes().length));
}

document.getElementById('btn-slice').addEventListener('click', () => toggleSlicePanel());
document.getElementById('btn-slice-close').addEventListener('click', () => toggleSlicePanel(false));
document.getElementById('btn-slice-reset').addEventListener('click', () => {
  clippingTool?.reset();
  syncSliceSlidersFromTool();
  document.getElementById('btn-slice').classList.toggle('active', !elSlicePanel.classList.contains('hidden'));
});

for (const ax of ['x', 'y', 'z']) {
  const en = document.getElementById(`slice-en-${ax}`);
  const rng = document.getElementById(`slice-rng-${ax}`);
  const val = document.getElementById(`slice-val-${ax}`);
  const flip = document.getElementById(`slice-flip-${ax}`);

  en.addEventListener('change', () => {
    clippingTool?.setAxis(ax, { enabled: en.checked });
  });
  rng.addEventListener('input', () => {
    const n = Number(rng.value);
    const decimals = Number(rng.step) < 0.1 ? 2 : 1;
    val.textContent = n.toFixed(decimals);
    if (!en.checked) en.checked = true;
    clippingTool?.setAxis(ax, { enabled: true, value: n });
  });
  flip.addEventListener('click', () => {
    if (!clippingTool) return;
    const nextFlip = !clippingTool.axes[ax].flipped;
    flip.classList.toggle('active', nextFlip);
    if (!en.checked) en.checked = true;
    clippingTool.setAxis(ax, { enabled: true, flipped: nextFlip });
  });
}

// 3D Printer Build-Plate Overlay
elSelectBed.addEventListener('change', () => {
  if (!printerBedOverlay) return;
  const fit = printerBedOverlay.setPreset(elSelectBed.value, lastBoundingBox);
  updateBedFitHud(fit);
});

// Keyboard shortcuts (M = Measure, Escape = clear/exit Measure)
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return;
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
  if ((e.key === 'm' || e.key === 'M') && !elViewerView.classList.contains('hidden')) {
    toggleMeasureMode();
  } else if (e.key === 'Escape' && measurementTool?.active) {
    measurementTool.clear();
    toggleMeasureMode(false);
  }
});

const urlParams = new URLSearchParams(location.search);
if (urlParams.has('repo') || urlParams.has('url')) {
  showViewer(urlParams);
} else {
  showGallery(urlParams.get('user'));
}
