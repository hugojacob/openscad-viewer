WASM_URL := https://files.openscad.org/rc/OpenSCAD-2026.11-RC1-WebAssembly-web.zip
PORT     ?= 8080

.PHONY: fetch-wasm serve clean

fetch-wasm:
	mkdir -p wasm fonts
	curl -fsSL "$(WASM_URL)" -o /tmp/openscad-wasm-web.zip
	unzip -o /tmp/openscad-wasm-web.zip -d wasm/
	rm -f /tmp/openscad-wasm-web.zip
	curl -fsSL "https://raw.githubusercontent.com/google/fonts/main/ofl/sniglet/Sniglet-ExtraBold.ttf" -o fonts/Sniglet-ExtraBold.ttf
	curl -fsSL "https://raw.githubusercontent.com/google/fonts/main/ofl/varelaround/VarelaRound-Regular.ttf" -o fonts/VarelaRound-Regular.ttf

serve:
	@echo "Serving OpenSCAD Viewer at http://localhost:$(PORT)/"
	python3 -m http.server $(PORT)

clean:
	rm -rf wasm fonts dist
