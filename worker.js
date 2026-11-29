// OpenSCAD WebAssembly Worker (ES Module)
// Compiles openscad.wasm once and executes isolated, fast Manifold renders per request.

import OpenSCAD from './wasm/openscad.js';

const VALID_VAR_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

let compiledModulePromise = null;
let fontsPromise = null;

async function getCompiledWasm() {
  if (!compiledModulePromise) {
    compiledModulePromise = (async () => {
      const wasmUrl = new URL('./wasm/openscad.wasm', import.meta.url);
      const res = await fetch(wasmUrl);
      if (!res.ok) {
        throw new Error(`Failed to fetch openscad.wasm (${res.status}). Run "make fetch-wasm" for local dev.`);
      }
      if (typeof WebAssembly.compileStreaming === 'function') {
        try {
          return await WebAssembly.compileStreaming(res.clone());
        } catch {
          // Fallback if server doesn't serve application/wasm MIME type
        }
      }
      const bytes = await res.arrayBuffer();
      return WebAssembly.compile(bytes);
    })().catch((err) => {
      compiledModulePromise = null;
      throw err;
    });
  }
  return compiledModulePromise;
}

async function getFontFiles() {
  if (!fontsPromise) {
    fontsPromise = (async () => {
      const manifest = [
        { src: './fonts.conf', dsts: ['/fonts/fonts.conf', '/etc/fonts/fonts.conf'] },
        { src: './fonts/Sniglet-ExtraBold.ttf', dsts: ['/fonts/Sniglet-ExtraBold.ttf'] },
        { src: './fonts/VarelaRound-Regular.ttf', dsts: ['/fonts/VarelaRound-Regular.ttf'] },
      ];
      const results = await Promise.all(
        manifest.map(async (item) => {
          try {
            const res = await fetch(new URL(item.src, import.meta.url));
            if (!res.ok) return null;
            const data = new Uint8Array(await res.arrayBuffer());
            return item.dsts.map((dst) => ({ dst, data }));
          } catch {
            return null;
          }
        })
      );
      const succeeded = results.filter(Boolean);
      const loaded = succeeded.flat();
      // Do not permanently cache partial/empty font failures so transient network errors recover
      if (succeeded.length < manifest.length) {
        fontsPromise = null;
      }
      return loaded;
    })();
  }
  return fontsPromise;
}

function normalizeWorkPath(rawPath) {
  const clean = String(rawPath || '').replace(/\\/g, '/');
  const stack = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        throw new Error(`Invalid relative path escaping workspace: ${rawPath}`);
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  if (stack.length === 0) {
    throw new Error(`Empty file path: ${rawPath}`);
  }
  return stack.join('/');
}

function ensureDir(FS, filePath) {
  const parts = filePath.split('/').filter(Boolean);
  parts.pop();
  let cur = '';
  for (const part of parts) {
    cur += '/' + part;
    try { FS.mkdir(cur); } catch {}
  }
}

function formatScadValue(val) {
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '0';
  if (typeof val === 'string') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(formatScadValue).join(',') + ']';
  return String(val);
}

async function runOpenSCAD({ files, entryFile, args, outPath, mountFonts = true }) {
  const t0 = performance.now();
  const [wasmModule, fontFiles] = await Promise.all([
    getCompiledWasm(),
    mountFonts ? getFontFiles() : Promise.resolve([]),
  ]);

  const logs = [];
  let rejectInstantiate;
  const instantiateFailure = new Promise((_, reject) => {
    rejectInstantiate = reject;
  });

  const instancePromise = OpenSCAD({
    noInitialRun: true,
    print: (line) => logs.push(String(line)),
    printErr: (line) => logs.push(String(line)),
    preRun: [
      (mod) => {
        if (mod && mod.ENV) {
          mod.ENV.FONTCONFIG_FILE = '/fonts/fonts.conf';
        }
      },
    ],
    instantiateWasm(imports, successCallback) {
      WebAssembly.instantiate(wasmModule, imports)
        .then((inst) => successCallback(inst, wasmModule))
        .catch((err) => {
          logs.push(`WASM instantiate error: ${err?.message || err}`);
          rejectInstantiate(new Error(`WebAssembly instantiation failed: ${err?.message || err}`));
        });
      return {};
    },
  });

  let instance;
  try {
    instance = await Promise.race([instancePromise, instantiateFailure]);
  } catch (err) {
    err.logs = logs;
    throw err;
  }

  const { FS } = instance;
  for (const dir of ['/locale', '/tmp', '/tmp/fontconfig-cache', '/fonts', '/etc', '/etc/fonts', '/work']) {
    try { FS.mkdir(dir); } catch {}
  }

  for (const f of fontFiles) {
    ensureDir(FS, f.dst);
    FS.writeFile(f.dst, f.data);
  }

  for (const file of files) {
    const safeRel = normalizeWorkPath(file.path);
    const target = '/work/' + safeRel;
    ensureDir(FS, target);
    FS.writeFile(target, file.content);
  }

  // OpenSCAD WASM resolves fontconfig from $(cwd)/fonts
  FS.chdir('/');

  const fullEntry = '/work/' + normalizeWorkPath(entryFile);
  const fullArgs = [fullEntry, ...args];

  let exitCode = 0;
  try {
    exitCode = instance.callMain(fullArgs);
  } catch (e) {
    if (typeof e === 'number' && instance.formatException) {
      const err = new Error(instance.formatException(e));
      err.logs = logs;
      throw err;
    }
    if (e && typeof e === 'object' && e.name === 'ExitStatus') {
      exitCode = e.status;
    } else {
      const err = e instanceof Error ? e : new Error(String(e));
      err.logs = logs;
      throw err;
    }
  }

  const elapsedMs = Math.round(performance.now() - t0);
  if (exitCode !== 0) {
    const tail = logs.slice(-12).join('\n');
    const err = new Error(`OpenSCAD exited with code ${exitCode}${tail ? '\n' + tail : ''}`);
    err.logs = logs;
    throw err;
  }

  let output;
  try {
    output = FS.readFile(outPath);
  } catch {
    const tail = logs.slice(-12).join('\n');
    const err = new Error(`OpenSCAD produced no output geometry (${outPath}).${tail ? '\n' + tail : ''}`);
    err.logs = logs;
    throw err;
  }

  return { output, logs, elapsedMs };
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    if (type === 'warmup') {
      await Promise.all([getCompiledWasm(), getFontFiles()]);
      self.postMessage({ id, ok: true });
      return;
    }

    if (type === 'parseParams') {
      const { files, entryFile } = payload;
      const { output, logs, elapsedMs } = await runOpenSCAD({
        files,
        entryFile,
        args: ['-o', '/tmp/params.json', '--export-format=param'],
        outPath: '/tmp/params.json',
        mountFonts: false,
      });
      const jsonText = new TextDecoder().decode(output);
      const paramSet = JSON.parse(jsonText);
      self.postMessage({ id, ok: true, paramSet, logs, elapsedMs });
      return;
    }

    if (type === 'render') {
      const { files, entryFile, vars = {}, format = 'off', enableFeatures = [] } = payload;
      const defArgs = [];
      for (const [k, v] of Object.entries(vars)) {
        if (!VALID_VAR_NAME.test(k)) {
          throw new Error(`Invalid OpenSCAD parameter name: ${k}`);
        }
        defArgs.push('-D', `${k}=${formatScadValue(v)}`);
      }

      const fmtMap = {
        stl: { exportFmt: 'binstl', outPath: '/tmp/out.stl', is3d: true },
        off: { exportFmt: 'off',    outPath: '/tmp/out.off', is3d: true },
        '3mf': { exportFmt: 'off',  outPath: '/tmp/out.off', is3d: true },
        svg: { exportFmt: 'svg',    outPath: '/tmp/out.svg', is3d: false },
        dxf: { exportFmt: 'dxf',    outPath: '/tmp/out.dxf', is3d: false },
      };
      const spec = fmtMap[format] || fmtMap.off;
      const featureArgs = [];
      for (const f of enableFeatures) {
        if (/^[a-z0-9-]+$/i.test(f)) featureArgs.push(`--enable=${f}`);
      }
      if (format === '3mf' && !enableFeatures.includes('lazy-union')) {
        featureArgs.push('--enable=lazy-union');
      }

      const cliArgs = [
        '-o', spec.outPath,
        ...(spec.is3d ? ['--backend=manifold'] : []),
        `--export-format=${spec.exportFmt}`,
        ...featureArgs,
        ...defArgs,
      ];

      const { output, logs, elapsedMs } = await runOpenSCAD({
        files,
        entryFile,
        args: cliArgs,
        outPath: spec.outPath,
        mountFonts: true,
      });

      const buffer = output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
      self.postMessage({ id, ok: true, format: spec.exportFmt, buffer, logs, elapsedMs }, [buffer]);
      return;
    }

    throw new Error(`Unknown worker action: ${type}`);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err?.message || String(err),
      logs: Array.isArray(err?.logs) ? err.logs : [],
    });
  }
};
