# Pinned official OpenSCAD WebAssembly web package (update when a newer release ships on files.openscad.org)
OPENSCAD_WASM_URL ?= https://files.openscad.org/rc/OpenSCAD-2026.11-RC1-WebAssembly-web.zip
CURL_OPTS         := -fsSL --retry 3 --retry-delay 2 --connect-timeout 15
PORT              ?= 8080

.PHONY: fetch-wasm serve clean

fetch-wasm:
	mkdir -p wasm fonts
	curl $(CURL_OPTS) "$(OPENSCAD_WASM_URL)" -o /tmp/openscad-wasm-web.zip
	unzip -o /tmp/openscad-wasm-web.zip -d wasm/
	rm -f /tmp/openscad-wasm-web.zip
	curl $(CURL_OPTS) "https://raw.githubusercontent.com/google/fonts/main/ofl/sniglet/Sniglet-ExtraBold.ttf" -o fonts/Sniglet-ExtraBold.ttf
	curl $(CURL_OPTS) "https://raw.githubusercontent.com/google/fonts/main/ofl/varelaround/VarelaRound-Regular.ttf" -o fonts/VarelaRound-Regular.ttf

serve:
	@echo "Serving OpenSCAD Viewer at http://localhost:$(PORT)/"
	python3 -m http.server $(PORT)

clean:
	rm -rf wasm fonts dist
