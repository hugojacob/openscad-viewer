// OpenSCAD WebAssembly Worker (ES Module)
// Compiles openscad.wasm once and executes isolated, fast Manifold renders per request.

import OpenSCAD from './wasm/openscad.js';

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
      const bytes = await res.arrayBuffer();
      return WebAssembly.compile(bytes);
    })();
  }
  return compiledModulePromise;
}

async function getFontFiles() {
  if (!fontsPromise) {
    fontsPromise = (async () => {
      const manifest = [
        { src: './fonts.conf', dst: '/fonts/fonts.conf' },
        { src: './fonts/Sniglet-ExtraBold.ttf', dst: '/fonts/Sniglet-ExtraBold.ttf' },
        { src: './fonts/VarelaRound-Regular.ttf', dst: '/fonts/VarelaRound-Regular.ttf' },
      ];
      const loaded = [];
      for (const item of manifest) {
        try {
          const res = await fetch(new URL(item.src, import.meta.url));
          if (res.ok) {
            loaded.push({ dst: item.dst, data: new Uint8Array(await res.arrayBuffer()) });
          }
        } catch {
          // Non-fatal: models without text() still render cleanly
        }
      }
      return loaded;
    })();
  }
  return fontsPromise;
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
  const instance = await OpenSCAD({
    noInitialRun: true,
    print: (line) => logs.push(String(line)),
    printErr: (line) => logs.push(String(line)),
    instantiateWasm(imports, successCallback) {
      WebAssembly.instantiate(wasmModule, imports)
        .then((inst) => successCallback(inst, wasmModule))
        .catch((err) => {
          logs.push(`WASM instantiate error: ${err}`);
        });
      return {};
    },
  });

  const { FS } = instance;
  try { FS.mkdir('/locale'); } catch {}
  try { FS.mkdir('/tmp'); } catch {}
  try { FS.mkdir('/tmp/fontconfig-cache'); } catch {}
  try { FS.mkdir('/fonts'); } catch {}
  try { FS.mkdir('/work'); } catch {}

  for (const f of fontFiles) {
    ensureDir(FS, f.dst);
    FS.writeFile(f.dst, f.data);
  }

  for (const file of files) {
    const target = '/work/' + file.path.replace(/^\/+/, '');
    ensureDir(FS, target);
    FS.writeFile(target, file.content);
  }

  // OpenSCAD WASM resolves fontconfig from $(cwd)/fonts
  FS.chdir('/');

  const fullEntry = '/work/' + entryFile.replace(/^\/+/, '');
  const fullArgs = [fullEntry, ...args];

  let exitCode = 0;
  try {
    exitCode = instance.callMain(fullArgs);
  } catch (e) {
    if (typeof e === 'number' && instance.formatException) {
      throw new Error(instance.formatException(e));
    }
    // Emscripten ExitStatus on exit(0) is harmless
    if (e && typeof e === 'object' && e.name === 'ExitStatus') {
      exitCode = e.status;
    } else {
      throw e;
    }
  }

  const elapsedMs = Math.round(performance.now() - t0);
  if (exitCode !== 0) {
    const tail = logs.slice(-12).join('\n');
    throw new Error(`OpenSCAD exited with code ${exitCode}${tail ? '\n' + tail : ''}`);
  }

  const output = FS.readFile(outPath);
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
      const { files, entryFile, vars = {}, format = 'off' } = payload;
      const defArgs = Object.entries(vars).flatMap(([k, v]) => ['-D', `${k}=${formatScadValue(v)}`]);
      const exportFmt = format === 'stl' ? 'binstl' : 'off';
      const outPath = format === 'stl' ? '/tmp/out.stl' : '/tmp/out.off';

      const { output, logs, elapsedMs } = await runOpenSCAD({
        files,
        entryFile,
        args: ['-o', outPath, '--backend=manifold', `--export-format=${exportFmt}`, ...defArgs],
        outPath,
        mountFonts: true,
      });

      const buffer = output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
      self.postMessage({ id, ok: true, format: exportFmt, buffer, logs, elapsedMs }, [buffer]);
      return;
    }

    throw new Error(`Unknown worker action: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
