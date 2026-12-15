# Third-party software

Dot Link’s own source and documentation use Apache-2.0 from the [migration revision](../README.md#license). Dependencies retain their own licenses and copyright notices.

| Component | Pinned version | License / notices |
|---|---|---|
| Node.js | 26.15.0 | Upstream Node license and bundled dependency notices |
| whisper.cpp | 1.9.6 | MIT |
| OpenAI tunnel-client | 0.0.23 | Apache-2.0, upstream NOTICE and bundled dependency notices |
| Sparkle | 2.11.0 | Upstream Sparkle license |
| Even Hub SDK (`@evenrealities/even_hub_sdk`) | `package.json` (exact pin) | MIT |
| @evenrealities/pretext | `package.json` (exact pin) | MIT declared in the published package, including embedded font metrics. The tarball supplies no separate copyright line or license file. |
| h5wasm | `package.json` (exact pin) | NIST notice and attribution, HDF5 and compiled runtime notices in `distribution/licenses/h5wasm-NOTICE.txt` |
| hyparquet | `package.json` (exact pin) | MIT |
| ipaddr.js | `package.json` (exact pin) | MIT |
| zod | `package.json` (exact pin) | MIT |
| sherpa-onnx / Zipformer keyword model | 1.13.8 / 2024-01-01 | Apache-2.0; [wake runtime details](wake-word.md) |
| Silero VAD | SHA-256 pinned in wake manifest | MIT |
| Wake WASM: ONNX Runtime / Emscripten | 1.28.2 / 4.0.23 | Bundled third-party notices in `wake-assets/THIRD-PARTY-NOTICES.txt` |
| qrcode and transitive npm dependencies | package-lock.json | Individual package license files |

npm dependencies are pinned exactly in `package.json` and `package-lock.json` and updated through reviewed Dependabot pull requests, so this table lists their licenses rather than repeating their versions. `tests/dependency-docs.test.mjs` checks the bundled runtime versions above against their pins. It derives the npm checks from `package.json`, `src/` imports and the Mac payload rules: each runtime dependency needs one row here, frontend imports need versioned entries in `public/THIRD_PARTY_NOTICES.txt`, and every npm package copied into the Mac payload needs a license file. See [dependency updates](dependency-updates.md).

Geographic map data is downloaded separately from Overture Maps and retains its [source-specific attribution and licenses](https://docs.overturemaps.org/attribution/); it is not covered by the project source license.

The Mac bundle includes license texts in `Contents/Resources/licenses` and within the unmodified npm packages in its payload. Frontend license texts are also in `public/THIRD_PARTY_NOTICES.txt`. The Mac transcription model and Tailscale app are not bundled. The Even wake-detection models are bundled.

No OcuClaw/OpenClaw source or artwork is included. Dot Link is not affiliated with OpenAI, Even Realities, or Tailscale.

## Distribution inventory

- Source archives include the root LICENSE and NOTICE, the original MIT terms, and third-party material under its existing terms. This includes upstream-derived wake wrappers, the patch, generated vocabulary and compressed notices in `distribution/wake/`. The [wake build record](wake-word.md) describes the modifications and identifies the source, tools and model hashes.
- Mac installer and Sparkle update downloads deliver the same app ZIP. `Contents/Resources/licenses` includes the project license, NOTICE, original MIT terms, Node and bundled dependency notices, whisper.cpp, the tunnel client's LICENSE, NOTICE and binary dependency notices, and Sparkle's license. The payload contains npm license files and the companion frontend. The unmodified h5wasm ESM decoder includes the NIST notice alongside HDF5, Emscripten, musl, LLVM, zlib and libaec notices. The tunnel dependency report names license files. Its companion `tunnel-client-Go-NOTICES.txt` reproduces the license and notice texts from the linked Go modules, matched by the module checksums in the executable. Regenerate it with `python3 scripts/tunnel-go-notices.py` whenever the tunnel-client pin changes. The additional whisper.cpp notices cover the two embedded audio decoders. qrcode is built into the Mac payload together with its runtime dependencies.
- The Even companion includes the project license, NOTICE, original MIT terms, frontend notices, and the separate wake notices. Its bundled JavaScript uses the Even SDK, pretext and Vite's module-preload polyfill. The full Vite toolchain, TypeScript, Lightning CSS (MPL-2.0) and the Even packaging CLI are build tools. Wake WASM includes Eigen code covered by MPL-2.0. The frontend notice gives recipients exact source and patch locations.
- Map, terrain, routing and weather data are obtained separately and keep their [geographic](geographic-context.md), [terrain](terrain-attribution.md), [routing](mobility-regional-coverage.md) and [weather](weather-context.md) terms. External APIs, hardware, downloaded transcription models, [names and artwork](../TRADEMARKS.md) have their own terms.
