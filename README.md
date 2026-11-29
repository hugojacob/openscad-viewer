# OpenSCAD WebAssembly 3D Viewer

A reusable, zero-duplication browser-based 3D viewer and Customizer for OpenSCAD models hosted on GitHub—powered by the official [OpenSCAD WebAssembly](https://openscad.org/downloads.html) build (**Manifold** backend) and **Three.js**.

**Live Viewer & Model Gallery:** https://hugojacob.github.io/openscad-viewer/

---

## Features

- **Zero code duplication across model repositories:** Host OpenSCAD WebAssembly once here and open any public GitHub `.scad` model directly via URL parameters.
- **Native OpenSCAD Customizer:** Automatically parses all `/* [Section] */` parameters, dropdowns, sliders, checkboxes, and text inputs via OpenSCAD's own `--export-format=param`.
- **Fast Manifold WASM rendering with color & transparency:** Preserves OpenSCAD `color()` surfaces (including translucent parts) in an interactive Three.js Z-up CAD viewport.
- **One-click STL export:** Customize any parameter in the browser and download a watertight binary `.stl` immediately.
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
