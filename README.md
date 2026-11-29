# OpenSCAD WebAssembly 3D Viewer

A reusable, zero-duplication browser-based 3D viewer and Customizer for OpenSCAD models hosted on GitHub—powered by the official [OpenSCAD WebAssembly](https://openscad.org/downloads.html) build (**Manifold** backend) and **Three.js**.

**Live Viewer & Model Gallery:** https://hugojacob.github.io/openscad-viewer/

---

## Features

- **Zero code duplication across model repositories:** Host OpenSCAD WebAssembly once here and open any public GitHub `.scad` model directly via URL parameters.
- **Native OpenSCAD Customizer:** Automatically parses all `/* [Section] */` parameters, dropdowns, sliders, checkboxes, vectors, and text inputs via OpenSCAD's own `--export-format=param`.
- **Fast Manifold WASM rendering with color & transparency:** Preserves OpenSCAD `color()` surfaces (including translucent parts) in an interactive Three.js Z-up CAD viewport.
- **Model Info HUD:** Live `X × Y × Z mm` dimensions, signed volume (`cm³`), surface area (`cm²`), estimated PETG/PLA filament weight (`g`), and watertight/manifold mesh check.
- **Point-to-Point 3D Measuring Tool (`M`):** Click any two points on the model (with automatic vertex snapping) to measure exact 3D distance and `ΔX / ΔY / ΔZ` in millimeters.
- **Interactive X / Y / Z Cross-Section Cutaway:** Real-time GPU clipping planes with per-axis sliders and flip toggles to inspect internal threads, cavities, and wall thicknesses.
- **3D Printer Bed Overlay:** Toggleable build-plate outlines (`256×256` Bambu P1S/X1C, `220×220` Ender/Prusa, `180×180` A1 Mini, `300×300`) with automatic fit check.
- **Multi-format export:** Download binary **STL**, color **3MF** (with `--enable=lazy-union` for Bambu Studio / PrusaSlicer), color **OFF**, or 2D **SVG / DXF** directly from the browser.
- **Automatic model gallery:** Any public repository under `@hugojacob` tagged with the GitHub topic `openscad` automatically appears on the homepage gallery.
- **Font support for `text()` models:** Bundles compact SIL-OFL rounded fonts (`Sniglet` & `Varela Round`) via Fontconfig so parametric text models (like `name_puzzle`) render cleanly in the browser.

---

## Linking Any OpenSCAD Repository

Add a single badge or link to any model repo's `README.md` (and optionally tag the repo with topic `openscad` to list it in the gallery):

```markdown
[![Open in 3D Viewer](https://img.shields.io/badge/3D_Viewer-OpenSCAD_WASM-blue?logo=openscad)](https://hugojacob.github.io/openscad-viewer/?repo=OWNER/REPO&file=MODEL.scad)
```

### Supported URL Parameters

| Parameter | Description |
|---|---|
| `repo` | GitHub repository (`owner/repo`) |
| `file` | Path to `.scad` file inside the repo (optional — auto-detects the first `.scad` file if omitted) |
| `ref` | Git branch, tag, or commit SHA (defaults to the repo's default branch) |
| `url` | Load any CORS-enabled raw `.scad` URL directly (`http:`/`https:`) |
| `user` | Override the GitHub username scanned for `#openscad` repos in the gallery view |
| `D_<name>` | Override any OpenSCAD Customizer parameter (e.g. `&D_part=housing&D_word=ALICE`) |
| `embed=1` | Minimal UI mode for `<iframe>` embeds |

---

## Local Development

```bash
make fetch-wasm   # Downloads official OpenSCAD WASM + fonts into ./wasm and ./fonts (gitignored)
make serve        # Starts local HTTP server at http://localhost:8080/
```

## Deployment

Pushing to `main` runs [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), which downloads the official OpenSCAD WebAssembly web package from `files.openscad.org` and deploys the static bundle to GitHub Pages—keeping binary `.wasm` files completely out of git history.

## License

MIT License — see [LICENSE](LICENSE).
