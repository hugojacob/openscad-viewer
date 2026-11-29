import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

// ============================================================================
// Configuration — Reusable across all GitHub OpenSCAD repos
// ============================================================================
const DEFAULT_GITHUB_USER = 'hugojacob';
const GALLERY_TOPIC = 'openscad';

// Curated fallback / metadata overrides (used immediately and if GitHub API rate-limits)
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
const elBtnDownloadStl = document.getElementById('btn-download-stl');
const elBtnToggleSidebar = document.getElementById('btn-toggle-sidebar');

const elViewportWrap = document.getElementById('viewport-wrap');
const elCanvas = document.getElementById('viewport');
const elLoading = document.getElementById('loading-overlay');
const elLoadingText = document.getElementById('loading-text');
const elErrorBanner = document.getElementById('error-banner');
const elErrorText = document.getElementById('error-text');
const elRenderStats = document.getElementById('render-stats');
const elConsoleDrawer = document.getElementById('console-drawer');
const elConsoleOutput = document.getElementById('console-output');

const elSidebar = document.getElementById('sidebar');
const elParamsContainer = document.getElementById('params-container');
const elChkAutoRender = document.getElementById('chk-autorender');
const elBtnRender = document.getElementById('btn-render');
const elBtnResetParams = document.getElementById('btn-reset-params');

// ============================================================================
// Worker RPC Manager (cancels stale renders cleanly)
// ============================================================================
let worker = null;
let rpcCounter = 0;
const pendingRpcs = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, ok, error, ...rest } = e.data;
      const pending = pendingRpcs.get(id);
      if (!pending) return;
      pendingRpcs.delete(id);
      if (ok) pending.resolve(rest);
      else pending.reject(new Error(error || 'OpenSCAD worker error'));
    };
    worker.onerror = (e) => {
      for (const [, p] of pendingRpcs) p.reject(new Error(e.message || 'Worker crashed'));
      pendingRpcs.clear();
      worker = null;
    };
  }
  return worker;
}

function callWorker(type, payload) {
  const id = ++rpcCounter;
  return new Promise((resolve, reject) => {
    pendingRpcs.set(id, { resolve, reject });
    getWorker().postMessage({ id, type, payload });
  });
}

// ============================================================================
// Three.js Z-Up CAD Scene
// ============================================================================
let scene, camera, renderer, controls, modelGroup, gridHelper;
let wireframeMode = false;
let hasFramedCamera = false;
let lastBoundingBox = null;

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
  while (modelGroup.children.length > 0) {
    const child = modelGroup.children.pop();
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
      else child.material.dispose();
    }
  }
}

// Parse OpenSCAD --export-format=off with per-face RGBA colors
function parseOffToMeshes(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (!lines.length) throw new Error('Model produced empty geometry.');

  let idx = 0;
  let headerCounts;
  if (/^OFF(\s|$)/.test(lines[0])) {
    headerCounts = lines[0].slice(3).trim();
    idx = 1;
    if (!headerCounts) {
      headerCounts = lines[1];
      idx = 2;
    }
  } else {
    throw new Error('Unexpected OFF output from OpenSCAD.');
  }

  const [numVerts, numFaces] = headerCounts.split(/\s+/).map(Number);
  if (!Number.isFinite(numVerts) || !Number.isFinite(numFaces) || numFaces === 0) {
    throw new Error('Model rendered 0 faces (check Customizer parameters).');
  }

  const verts = new Float32Array(numVerts * 3);
  for (let i = 0; i < numVerts; i++) {
    const p = lines[idx + i].split(/\s+/);
    verts[i * 3] = Number(p[0]);
    verts[i * 3 + 1] = Number(p[1]);
    verts[i * 3 + 2] = Number(p[2]);
  }
  idx += numVerts;

  const opaquePos = [];
  const opaqueCol = [];
  const transPos = [];
  const transCol = [];
  let transAlphaSum = 0;
  let transTriCount = 0;

  // Default pleasant OpenSCAD golden-amber if face has no color
  const defR = 0.96, defG = 0.80, defB = 0.28;

  for (let f = 0; f < numFaces; f++) {
    const parts = lines[idx + f].split(/\s+/).map(Number);
    const n = parts[0];
    if (n < 3) continue;

    let r = defR, g = defG, b = defB, a = 1.0;
    if (parts.length >= n + 4) {
      const c0 = parts[n + 1];
      const c1 = parts[n + 2];
      const c2 = parts[n + 3];
      const c3 = parts.length >= n + 5 ? parts[n + 4] : 255;
      // OpenSCAD writes 0..255 integers (handle 0..1 floats just in case)
      const scale = c0 > 1 || c1 > 1 || c2 > 1 || c3 > 1 ? 1 / 255 : 1;
      r = c0 * scale;
      g = c1 * scale;
      b = c2 * scale;
      a = c3 * scale;
    }

    const isTrans = a < 0.98;
    const posArr = isTrans ? transPos : opaquePos;
    const colArr = isTrans ? transCol : opaqueCol;
    const v0 = parts[1];

    for (let k = 1; k < n - 1; k++) {
      const v1 = parts[1 + k];
      const v2 = parts[2 + k];
      posArr.push(
        verts[v0 * 3], verts[v0 * 3 + 1], verts[v0 * 3 + 2],
        verts[v1 * 3], verts[v1 * 3 + 1], verts[v1 * 3 + 2],
        verts[v2 * 3], verts[v2 * 3 + 1], verts[v2 * 3 + 2],
      );
      colArr.push(r, g, b, r, g, b, r, g, b);
      if (isTrans) {
        transAlphaSum += a;
        transTriCount++;
      }
    }
  }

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
    geom.setAttribute('color', new THREE.Float32BufferAttribute(transCol, 3));
    geom.computeVertexNormals();
    const avgAlpha = Math.max(0.15, Math.min(0.85, transAlphaSum / transTriCount));
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.35,
      metalness: 0.05,
      flatShading: true,
      transparent: true,
      opacity: avgAlpha,
      depthWrite: false,
      wireframe: wireframeMode,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = 2;
    meshes.push(mesh);
  }

  return { meshes, triCount: (opaquePos.length + transPos.length) / 9 };
}

function loadMeshBuffer(format, buffer) {
  clearModel();
  let triCount = 0;

  if (format === 'off') {
    const text = new TextDecoder().decode(buffer);
    const parsed = parseOffToMeshes(text);
    for (const m of parsed.meshes) modelGroup.add(m);
    triCount = parsed.triCount;
  } else {
    const loader = new STLLoader();
    const geom = loader.parse(buffer);
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xe2a83b,
      roughness: 0.4,
      metalness: 0.1,
      flatShading: true,
      wireframe: wireframeMode,
    });
    modelGroup.add(new THREE.Mesh(geom, mat));
    triCount = geom.attributes.position.count / 3;
  }

  lastBoundingBox = new THREE.Box3().setFromObject(modelGroup);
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
    camera.position.set(center.x, center.y - 0.01, center.z + dist);
  } else if (preset === 'front') {
    camera.position.set(center.x, center.y - dist, center.z);
  } else if (preset === 'side') {
    camera.position.set(center.x + dist, center.y, center.z);
  } else {
    camera.position.set(center.x + dist * 0.65, center.y - dist * 0.8, center.z + dist * 0.65);
  }
  camera.near = Math.max(0.1, maxDim * 0.005);
  camera.far = Math.max(2000, maxDim * 40);
  camera.updateProjectionMatrix();
  controls.update();
}

// ============================================================================
// GitHub Model Fetching (with auto .scad detection & recursive include/use)
// ============================================================================
async function resolveRepoInfo(repo, file, ref) {
  let branch = ref;
  let scadFile = file;

  if (!branch || !scadFile) {
    const repoRes = await fetch(`https://api.github.com/repos/${repo}`);
    if (repoRes.ok) {
      const repoJson = await repoRes.json();
      if (!branch) branch = repoJson.default_branch || 'main';
    } else if (!branch) {
      branch = 'main';
    }
  }

  if (!scadFile) {
    const treeRes = await fetch(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    if (!treeRes.ok) throw new Error(`Could not list files in ${repo} (${treeRes.status}). Specify &file=model.scad.`);
    const treeJson = await treeRes.json();
    const scadFiles = (treeJson.tree || [])
      .filter((n) => n.type === 'blob' && n.path.toLowerCase().endsWith('.scad'))
      .map((n) => n.path);
    if (!scadFiles.length) throw new Error(`No .scad files found in ${repo}.`);
    // Prefer top-level .scad file
    scadFiles.sort((a, b) => a.split('/').length - b.split('/').length);
    scadFile = scadFiles[0];
  }

  return { repo, file: scadFile, ref: branch };
}

async function fetchScadBundle({ repo, file, ref, rawUrl }) {
  const files = [];
  const seen = new Set();

  async function fetchOne(relPath, urlOverride) {
    const clean = relPath.replace(/^\/+/, '');
    if (seen.has(clean)) return;
    seen.add(clean);

    const url = urlOverride || `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${clean}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${clean} (${res.status} from ${url})`);
    const content = await res.text();
    files.push({ path: clean, content });

    // Discover relative include <...> / use <...> dependencies in the same repo
    if (!urlOverride) {
      const baseDir = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/') + 1) : '';
      const depRegex = /^\s*(?:include|use)\s*<([^>]+)>/gm;
      let m;
      while ((m = depRegex.exec(content)) !== null) {
        const dep = m[1].trim();
        if (!dep.startsWith('/') && !dep.includes('://')) {
          try {
            await fetchOne(baseDir + dep);
          } catch {
            // Optional/external library — let OpenSCAD report if actually required
          }
        }
      }
    }
  }

  if (rawUrl) {
    const name = rawUrl.split('/').pop().split('?')[0] || 'model.scad';
    await fetchOne(name, rawUrl);
    return { files, entryFile: name };
  }

  await fetchOne(file);
  return { files, entryFile: file };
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
};

function parseQueryOverride(raw, param) {
  if (param.type === 'boolean') return raw === 'true' || raw === '1';
  if (param.type === 'number' && !Array.isArray(param.initial)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : param.initial;
  }
  return raw;
}

function buildCustomizerUI(paramSet, urlParams) {
  elParamsContainer.innerHTML = '';
  const params = (paramSet?.parameters || []).filter(
    (p) => !(p.group && /^hidden/i.test(p.group.trim()))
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

    viewerState.defaults[p.name] = p.initial;
    const overrideKey = 'D_' + p.name;
    if (urlParams.has(overrideKey)) {
      viewerState.values[p.name] = parseQueryOverride(urlParams.get(overrideKey), p);
    } else if (urlParams.has(p.name) && !['repo', 'file', 'ref', 'url', 'embed'].includes(p.name)) {
      viewerState.values[p.name] = parseQueryOverride(urlParams.get(p.name), p);
    } else {
      viewerState.values[p.name] = p.initial;
    }
  }

  let groupIndex = 0;
  for (const [groupName, groupParams] of groups) {
    const details = document.createElement('details');
    details.className = 'param-group';
    details.open = groupIndex < 2; // Open first two groups by default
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

      if (p.type === 'boolean') {
        const wrap = document.createElement('label');
        wrap.className = 'param-bool-row';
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
        labelRow.appendChild(nm);
        row.appendChild(labelRow);

        if (p.caption) {
          const cap = document.createElement('div');
          cap.className = 'param-caption';
          cap.textContent = p.caption;
          row.appendChild(cap);
        }

        if (Array.isArray(p.options) && p.options.length > 0) {
          const sel = document.createElement('select');
          sel.dataset.param = p.name;
          for (const opt of p.options) {
            const o = document.createElement('option');
            o.value = String(opt.value);
            o.textContent = opt.name ? `${opt.name}` : String(opt.value);
            if (String(opt.value) === String(val)) o.selected = true;
            sel.appendChild(o);
          }
          sel.addEventListener('change', () => {
            const parsed = p.type === 'number' ? Number(sel.value) : sel.value;
            onParamChanged(p.name, parsed);
          });
          row.appendChild(sel);
        } else if (p.type === 'number' && !Array.isArray(p.initial)) {
          const inputRow = document.createElement('div');
          inputRow.className = 'param-input-row';

          const num = document.createElement('input');
          num.type = 'number';
          num.value = String(val);
          num.step = p.step != null ? String(p.step) : 'any';
          if (p.min != null) num.min = String(p.min);
          if (p.max != null) num.max = String(p.max);
          num.dataset.param = p.name;

          if (p.min != null && p.max != null) {
            const range = document.createElement('input');
            range.type = 'range';
            range.min = String(p.min);
            range.max = String(p.max);
            range.step = p.step != null ? String(p.step) : String((p.max - p.min) / 100);
            range.value = String(val);
            range.dataset.paramRange = p.name;

            range.addEventListener('input', () => {
              num.value = range.value;
              onParamChanged(p.name, Number(range.value));
            });
            num.addEventListener('input', () => {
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
              const n = Number(num.value);
              if (Number.isFinite(n)) onParamChanged(p.name, n);
            });
          }

          inputRow.appendChild(num);
          row.appendChild(inputRow);
        } else if (p.type === 'string') {
          const txt = document.createElement('input');
          txt.type = 'text';
          txt.value = String(val ?? '');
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
  viewerState.values[name] = value;
  if (elChkAutoRender.checked) {
    clearTimeout(viewerState.renderTimer);
    viewerState.renderTimer = setTimeout(() => triggerRender(), 350);
  }
}

// ============================================================================
// Rendering & STL Export
// ============================================================================
function setLoading(show, text = 'Rendering…') {
  elLoadingText.textContent = text;
  elLoading.classList.toggle('hidden', !show);
}

function showError(msg) {
  elErrorText.textContent = msg;
  elErrorBanner.classList.remove('hidden');
}

function clearError() {
  elErrorBanner.classList.add('hidden');
}

async function triggerRender() {
  const seq = ++viewerState.renderSeq;
  clearError();
  setLoading(true, 'Rendering 3D model (Manifold WASM)…');
  elBtnRender.disabled = true;

  try {
    const vars = getModifiedVars();
    const res = await callWorker('render', {
      files: viewerState.files,
      entryFile: viewerState.entryFile,
      vars,
      format: 'off',
    });
    if (seq !== viewerState.renderSeq) return; // Superseded by newer render

    elConsoleOutput.textContent = (res.logs || []).join('\n') || '(No console output)';
    const triCount = loadMeshBuffer(res.format, res.buffer);
    elRenderStats.textContent = `${triCount.toLocaleString()} tris · ${(res.elapsedMs / 1000).toFixed(2)}s`;
    elBtnDownloadStl.disabled = false;
  } catch (err) {
    if (seq !== viewerState.renderSeq) return;
    showError(err.message || String(err));
    elRenderStats.textContent = 'Render failed';
  } finally {
    if (seq === viewerState.renderSeq) {
      setLoading(false);
      elBtnRender.disabled = false;
    }
  }
}

async function downloadStl() {
  clearError();
  setLoading(true, 'Generating binary STL…');
  elBtnDownloadStl.disabled = true;

  try {
    const vars = getModifiedVars();
    const res = await callWorker('render', {
      files: viewerState.files,
      entryFile: viewerState.entryFile,
      vars,
      format: 'stl',
    });
    const stem = (viewerState.entryFile || 'model').replace(/\.scad$/i, '').split('/').pop();
    const partSuffix = vars.part ? `_${vars.part}` : '';
    const wordSuffix = vars.word ? `_${String(vars.word).replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
    const filename = `${stem}${partSuffix}${wordSuffix}.stl`;

    const blob = new Blob([res.buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    showError(`STL export failed: ${err.message || err}`);
  } finally {
    setLoading(false);
    elBtnDownloadStl.disabled = false;
  }
}

// ============================================================================
// Gallery View (Auto-discovers repos tagged with topic "openscad")
// ============================================================================
function renderGalleryCards(models) {
  elGalleryGrid.innerHTML = '';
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
      img.src = `https://raw.githubusercontent.com/${m.repo}/${encodeURIComponent(m.ref || 'main')}/${m.preview}`;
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
    btnGh.rel = 'noopener';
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

  const modelsByRepo = new Map(FALLBACK_MODELS.map((m) => [m.repo.toLowerCase(), { ...m }]));
  renderGalleryCards(Array.from(modelsByRepo.values()));

  const owner = user || DEFAULT_GITHUB_USER;
  elGalleryStatus.textContent = `Discovering @${owner} repos tagged #${GALLERY_TOPIC}…`;

  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(owner)}/repos?per_page=100&sort=updated`);
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const repos = await res.json();
    let discovered = 0;

    for (const r of repos) {
      if (r.archived || r.private) continue;
      const topics = r.topics || [];
      if (!topics.includes(GALLERY_TOPIC)) continue;
      discovered++;
      const key = r.full_name.toLowerCase();
      if (!modelsByRepo.has(key)) {
        modelsByRepo.set(key, {
          repo: r.full_name,
          file: '',
          ref: r.default_branch || 'main',
          title: r.name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          description: r.description || '',
          preview: 'preview_assembly.png',
        });
      }
    }

    renderGalleryCards(Array.from(modelsByRepo.values()));
    elGalleryStatus.textContent = `${modelsByRepo.size} models available`;
  } catch {
    elGalleryStatus.textContent = `${modelsByRepo.size} featured models`;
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
  elBtnDownloadStl.classList.remove('hidden');
  elBtnToggleSidebar.classList.remove('hidden');

  initThree();
  setLoading(true, 'Loading OpenSCAD WebAssembly & model…');

  // Warm up WASM in parallel with fetching the .scad file
  const warmupPromise = callWorker('warmup', {}).catch(() => {});

  try {
    const rawUrl = params.get('url');
    if (rawUrl) {
      viewerState.rawUrl = rawUrl;
      const bundle = await fetchScadBundle({ rawUrl });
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
      elGithubLink.href = `https://github.com/${resolved.repo}/blob/${encodeURIComponent(resolved.ref)}/${resolved.file}`;
      elGithubLink.classList.remove('hidden');
      document.title = `${resolved.file} — OpenSCAD Viewer`;

      const bundle = await fetchScadBundle(resolved);
      viewerState.files = bundle.files;
      viewerState.entryFile = bundle.entryFile;
    }

    await warmupPromise;
    setLoading(true, 'Parsing Customizer parameters…');
    try {
      const { paramSet } = await callWorker('parseParams', {
        files: viewerState.files,
        entryFile: viewerState.entryFile,
      });
      buildCustomizerUI(paramSet, params);
    } catch {
      elParamsContainer.innerHTML = '<div class="muted pad">Customizer unavailable for this file.</div>';
    }

    await triggerRender();
  } catch (err) {
    setLoading(false);
    showError(err.message || String(err));
  }
}

// ============================================================================
// Event Wiring & Bootstrap
// ============================================================================
elLoadForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const repo = elInputRepo.value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
  const file = elInputFile.value.trim();
  if (!repo) return;
  const qs = new URLSearchParams({ repo });
  if (file) qs.set('file', file);
  location.href = `./?${qs.toString()}`;
});

elBtnRender.addEventListener('click', () => triggerRender());
elBtnDownloadStl.addEventListener('click', () => downloadStl());

elBtnResetParams.addEventListener('click', () => {
  viewerState.values = { ...viewerState.defaults };
  buildCustomizerUI({ parameters: viewerState.paramSchema }, new URLSearchParams());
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
    qs.set('D_' + k, String(v));
  }
  const shareUrl = `${location.origin}${location.pathname}?${qs.toString()}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    const orig = elBtnShare.textContent;
    elBtnShare.textContent = 'Copied!';
    setTimeout(() => (elBtnShare.textContent = orig), 1400);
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

const urlParams = new URLSearchParams(location.search);
if (urlParams.has('repo') || urlParams.has('url')) {
  showViewer(urlParams);
} else {
  showGallery(urlParams.get('user'));
}
