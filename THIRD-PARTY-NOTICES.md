# Third-Party Notices

`agy-aio` is an orchestration layer. External plugins, localization payloads, Windows proxy DLLs, and optional boot animation assets are fetched directly from their upstream GitHub Releases at runtime and cached locally under `~/.agy-aio/cache/` (only the adapted POSIX proxy / native CDP launcher lives in `native/proxy-posix/`).

Copyright in all third-party material remains with the respective authors. The notices below
are provided to satisfy the attribution requirements of the applicable licenses.

| Project | Source | License | Material used in `agy-aio` |
| --- | --- | --- | --- |
| [Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule) | Runtime GitHub Releases | MIT | Context/quota/metrics capsule plugin (fetched & cached at runtime; never bundled) |
| [antigravity-cn-community/Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) | Runtime GitHub Releases | MIT | `app.asar` localization payload (fetched & cached at runtime; never bundled) |
| [xinayida/anti-proxy](https://github.com/xinayida/anti-proxy) | `native/proxy-posix/` | **Unspecified upstream** (see note) | POSIX socket hook, FakeIP resolver, and Mach-O launcher adapted in `native/proxy-posix/`; embeds `fishhook` (BSD-3-Clause) and `nlohmann/json` (MIT) |
| [yuaotian/antigravity-proxy](https://github.com/yuaotian/antigravity-proxy) | Runtime GitHub Releases | BSD-2-Clause | Windows prebuilt `version.dll` / `dbghelp.dll` + `antigravity_proxy.dll` (fetched & cached at runtime; never bundled) |
| [wynneceles/ai-boot-animations](https://github.com/wynneceles/ai-boot-animations) | Runtime GitHub Releases | GPL-3.0 (code) / CC BY-NC-ND 4.0 (media) | Optional macOS & Windows Antigravity boot overlay and switchable Gemini / Claude / GPT animation assets (fetched & cached at runtime; never bundled) |
| [Wlaeg/antigravity-pet](https://github.com/Wlaeg/antigravity-pet) | Runtime GitHub Releases | MIT | Optional native Antigravity 2.0 pixel desktop companion plugin (`antigravity-pet`, fetched & cached at runtime; never bundled) |
| [PeonPing/og-packs](https://github.com/PeonPing/og-packs) | Runtime GitHub Raw (CESP v1.0) | CC-BY-NC-4.0 / Mixkit | Optional OpenPeon sound packs (`clean_chimes`, `peasant`, `glados`, `dota2_axe`) for `agy-voice-notify` (fetched & cached at runtime; never bundled) |
| [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast) | Runtime GitHub Releases / Tag Archive | MIT | Optional policy-compliant MCP latency & batching accelerator (`agy-fast`, fetched & cached at runtime; never bundled) |
| [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) | Runtime GitHub Releases | MIT | Optional native UI enhancement, Codex-style compact layout, session branching, telemetry & dashboard (`agy-powertools`, fetched & cached at runtime; never bundled) |

---

## 1. Lumidarin/agy-capsule

- Repository: https://github.com/Lumidarin/agy-capsule
- Commit: `aefb05b938628b14e5773f7b03427fad0b95374e`
- License: MIT
- Used for: Antigravity context-window / quota / turn-metrics capsule plugin, sidebar UI
  sidecars, and the CDP (Chrome DevTools Protocol) helper scripts that attach to the
  Antigravity renderer.
- Vendored at: `modules/capsule/` (see `modules/capsule/LICENSE`).

### MIT License

Copyright (c) the agy-capsule authors and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## 2. antigravity-cn-community/Antigravity-Chinese-Localization

- Repository: https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization
- Commit: `e66b5151cc4e09fb825b1ec0846d720ded7131dc`
- License: MIT
- Used for: the prebuilt localized `app.asar` payload (fetched or bundled at install time) and
  the DOM localization engine (dictionary, mutation-observer translator, injection builder,
  backup/restore utilities) under `modules/localization/`.
- Vendored at: `modules/localization/` (see `modules/localization/LICENSE`).

### MIT License

Copyright (c) the Antigravity Chinese Localization community contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## 3. xinayida/anti-proxy

- Repository: https://github.com/xinayida/anti-proxy
- Commit: `abdd2ac89f0e8ff732a6e739da0db383a52f3304`
- License: **No license is declared in the upstream repository at this commit.**
- Used for: the POSIX interception design and implementation — `getaddrinfo` / `connect` /
  `close` / `posix_spawn` hooks, FakeIP address-pool resolution, SOCKS5 and HTTP CONNECT
  tunneling, routing rules, and the Mach-O launcher that survives `DYLD_*` stripping. Adapted
  in `modules/proxy-posix/`.

> **License note:** upstream provides no explicit license file or grant, which means no rights
> are granted by default under copyright law. `agy-aio` therefore treats this module as an
> *external, user-supplied component*: the build step compiles it locally from source, the
> CLI never redistributes a compiled binary, and the module can be disabled or replaced via
> `agy-aio proxy --backend none`. Users who require a clear redistribution license for the
> POSIX proxy should obtain permission from the upstream author. If upstream later publishes a
> license, this notice will be updated to match.

### Embedded components

The upstream tree (and this adaptation) embeds the following separately licensed pieces:

#### fishhook — BSD-3-Clause

- Upstream: https://github.com/facebook/fishhook (via `xinayida/anti-proxy`)
- Files: `modules/proxy-posix/src/fishhook.c`, `modules/proxy-posix/include/fishhook.h`
- Copyright (c) 2013, Facebook, Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice, this list of
  conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice, this list of
  conditions and the following disclaimer in the documentation and/or other materials provided
  with the distribution.
- Neither the name Facebook nor the names of its contributors may be used to endorse or promote
  products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

#### nlohmann/json — MIT

- Upstream: https://github.com/nlohmann/json
- File: `modules/proxy-posix/include/nlohmann/json.hpp`
- Copyright (c) 2013-2022 Niels Lohmann

Permission is hereby granted, free of charge, to any person obtaining a copy of this software
and associated documentation files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 4. yuaotian/antigravity-proxy

- Repository: https://github.com/yuaotian/antigravity-proxy
- Commit: `ae910aa37beb85681ed8c485137c965b05cf25b1`
- License: BSD-2-Clause
- Used for: the Windows side of the transparent proxy — prebuilt `version.dll` (Desktop/IDE
  proxy DLL), `dbghelp.dll` (CLI proxy DLL), and `antigravity_proxy.dll` (shared hook core),
  downloaded from the upstream GitHub Release and deployed by `agy-aio` at install time.
- Vendored at: downloaded into the user's Antigravity install prefix; not compiled from source
  by this repository.

### BSD 2-Clause License

Copyright (c) the antigravity-proxy authors

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of
   conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of
   conditions and the following disclaimer in the documentation and/or other materials provided
   with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

---

## 5. wynneceles/ai-boot-animations

- Repository: https://github.com/wynneceles/ai-boot-animations
- Integration mode: Optional runtime download from official upstream GitHub Releases (`gemini-v*`, `v*`, `gpt-v*`). No source code or media assets from this upstream project are bundled or redistributed in `agy-aio`.
- License:
  - Helper code: **GNU General Public License v3.0 (GPL-3.0)**
  - Animation video/audio assets: **CC BY-NC-ND 4.0** (personal use & attribution; no commercial use or derivative redistribution)
- Used for: Non-invasive Antigravity boot animation overlay (`AntigravityBootAnimation`) with runtime switching among the upstream Gemini, Claude, and GPT illustrations on macOS 13+ and Windows 10/11.

---

## 6. Wlaeg/antigravity-pet

- Repository: https://github.com/Wlaeg/antigravity-pet
- Integration mode: Optional runtime download from official upstream GitHub Releases (`antigravity-pet-*.zip` and `AntigravityPet-macOS-universal.zip`) installed into `~/.gemini/config/plugins/antigravity-pet/`.
- License: MIT
- Used for: Real-time pixel desktop pet companion driven by Antigravity lifecycle hooks on Windows and macOS.

---

## 7. PeonPing/og-packs (OpenPeon / CESP)

- Repository: https://github.com/PeonPing/og-packs
- Integration mode: Optional on-demand download of selected pack manifests (`openpeon.json`) and audio clips with SHA-256 verification into `~/.agy-aio/cache/voice-packs/`.
- License: See each pack's `openpeon.json` manifest (e.g., Mixkit License for `clean_chimes`, CC-BY-NC-4.0 for `peasant`, `glados`, `dota2_axe`).
- Used for: Optional sound packs for the self-maintained `agy-voice-notify` completion/error voice hook plugin.

---

## 8. INK-Q/agy-fast

- Repository: https://github.com/INK-Q/agy-fast
- Integration mode: Optional runtime download from upstream GitHub Releases / Tag Archives installed into `~/.gemini/config/plugins/agy-fast/` and cached in `~/.agy-aio/cache/fast/`. No upstream source or build artifacts are bundled in `agy-aio`.
- License: MIT
- Used for: Non-invasive MCP batching tools (`batch_search`, `apply_edits`, `read_slices`, `quick_outline`, `run_checks`) and sub-50ms `SessionStart` snapshot hook for Antigravity.

---

## 9. WhiteBr1ck/agy-powertools

- Repository: https://github.com/WhiteBr1ck/agy-powertools
- Integration mode: Optional runtime download from official upstream GitHub Releases (`agy-powertools-*.zip`) installed into `~/.gemini/config/plugins/agy-powertools/` and cached in `~/.agy-aio/cache/powertools/`. No upstream source or binaries are bundled in `agy-aio`.
- License: MIT
- Used for: Native UI enhancements, multi-language UI localization, Codex-style compact layout and stage updates, session branching, context telemetry, and usage dashboard for Antigravity 2.0.

---

## Trademarks

Antigravity, Google Cloud Code, and related marks are trademarks of Google LLC. `agy-aio` is an
independent community project and is not affiliated with, endorsed by, or sponsored by Google.
All other product names are trademarks or registered trademarks of their respective owners.
