# printer-app

Node.js app that connects to an **AZ-P2108X mini thermal printer** over BLE and prints text/images.

## Hardware protocol (reverse-engineered, working)

This printer is a "cat printer" clone (same family as GB01/GB02/YT01). It does **not** speak ESC/POS. Key facts, hard-won through trial and error — don't relitigate these without new evidence from the physical device:

- BLE service `ae30`, write characteristic `ae01` (writeWithoutResponse), notify characteristic `ae02`.
- Frame format: `[0x51, 0x78, CMD, 0x00, LEN_LO, LEN_HI, ...payload, CRC8(payload), 0xFF]`. CRC-8, poly `0x07`, init `0`, computed over the payload only (see `catPrinterProtocol.js`).
- Command bytes: `0xA0` retract paper, `0xA1` feed paper, `0xA2` draw bitmap scanline, `0xA3` get device state, `0xA4` set quality, `0xA6` lattice start/end (magic byte sequences, see `LATTICE_START`/`LATTICE_END`), `0xA8` get device info, `0xAF` set energy, `0xBE` set drawing mode.
- **Print width is 384px (48 bytes/row)** — confirmed correct. (192px was tried and wrong — it caused the printer firmware to tile the row twice side-by-side because its real line buffer is 384px.)
- **Bits must be mirrored (reversed) within each byte** before sending (`MIRROR_TABLE` in `printer.js`). Without this, text renders scrambled/shifted (each byte's pixels come out in reverse order) even though solid fill rows (all `0x00`/`0xFF`) look fine — solid bytes are mirror-invariant, so simple stripe tests won't catch this bug. If you regress this, character shapes will look like `H` → jumbled halves.
- `rowRepeat` in `printJimpImage` is currently `1` (1:1 vertical mapping) — a value of 2 was tried and caused vertical stretching, so don't reintroduce row-doubling without re-verifying on hardware.
- BLE writes are chunked to 20 bytes (`CHUNK_SIZE`) with a 15ms delay between chunks, plus a 30ms delay after each full scanline (`ROW_DELAY_MS`) — these clone printers process scanlines at a fixed physical rate and garble/drop data if written faster than the print head can keep up.
- A `retractLines` pull-back (~20 lines) happens at the start of each print job to cancel out built-in leading blank feed. `feedLines` (currently 80) at the end gives tear-off margin — tune to taste, this is just paper-feed distance, not protocol-sensitive.
- Device ID for this specific physical printer is currently hardcoded in `print.js` (`8eb6f316d59441b8d5fa95d65a957ce9`) — this is a per-machine BLE identifier from `noble`, re-discover it with `discover.js` if pairing with a different unit or a different host.

## Files

- `catPrinterProtocol.js` — pure protocol layer: CRC8, frame builder, command constants. No BLE code here.
- `printer.js` — `CatPrinter` class: BLE connection (via `@stoprocent/noble`), print session lifecycle, image/text-to-bitmap conversion (via `jimp`), scanline transmission.
- `fontRasterizer.js` — renders arbitrary TTF/OTF fonts at arbitrary pixel sizes onto a Jimp canvas. Jimp's `loadFont`/`print()` only supports its bundled fixed-size bitmap fonts (`SANS_8_BLACK` … `SANS_128_BLACK`), so for other fonts/sizes (e.g. Space Mono at 24px) we parse the font with `opentype.js` (pure JS, no native deps — same rationale as avoiding `node-canvas`) and rasterize the glyph outlines ourselves with a nonzero-winding scanline fill (`pathToPolygons`/`rasterizePolygons` in that file), writing antialiased greyscale pixels straight into the Jimp bitmap. `printText({ fontFamily: 'spacemono', fontSize: 24 })` uses this path; `fontFamily: 'sans'` (default) keeps using Jimp's bitmap fonts for backward compatibility. Font files live in `fonts/` (currently `SpaceMono-Regular.ttf`); `FONT_PATHS` in `fontRasterizer.js` maps a short name to a file, or you can pass a direct path as `fontFamily`.
- `print.js` — CLI entrypoint: `node print.js text "..." [--font sans|spacemono] [--size px] [--align left|center|right]` / `node print.js image ./file.png`. `--align` defaults to `left`; validated before the BLE connection is opened so a bad value fails fast without leaving a dangling connection.
- `wizard.js` — interactive wizard CLI (`npm run wizard` or `node wizard.js`), built on `@clack/prompts`. Menu-driven: print text / print image / feed paper / exit, looping until exit. Before sending anything over BLE it renders the exact Jimp canvas that would be printed and shows a terminal preview (via `terminalPreview.js`) so you can eyeball layout/alignment/dithering before committing to a physical print — BLE only connects after the preview is confirmed. Text preview rendering (`CatPrinter.renderTextCanvas`, see `printer.js`) does not require a live connection, so you can iterate on text/font/size/align without opening BLE each time.
- `terminalPreview.js` — `renderPreview(jimpImage, { maxCols })`: downsamples a Jimp image to terminal width and renders it as monochrome "paper" using half-block unicode chars (`█▀▄`) on a white background, 2 print-rows packed per terminal line to roughly match the true aspect ratio. Pure rendering, no BLE/printer dependency — reusable for any future preview needs.
- Text alignment (`align` option on `CatPrinter.printText`, `printer.js`) is computed per-line, not per-block: each line's rendered width is measured (`measureText` from `jimp` for the `sans` bitmap-font path, `font.getAdvanceWidth` from `opentype.js` for the custom-font path) and used to offset that line's x-position within `PRINT_WIDTH_PX` minus margins. This means multi-line text with `center`/`right` centers/right-aligns each line independently (ragged block), matching normal text-editor behavior rather than block-justifying to the widest line.
- `discover.js` — standalone BLE scanner/inspector, run `node discover.js <name-substr>` to find a printer's id and dump its GATT services/characteristics. Useful if targeting a new/different printer unit.
- `diagnose.js`, `print-test.js`, `print-cat-test.js` — throwaway scripts used during protocol reverse-engineering (ESC/POS probe, notify/characteristic diagnostics, stripe-pattern protocol confirmation). Not part of the app; safe to delete or ignore, kept only as a paper trail of what was tried.

## Dependencies

- `@stoprocent/noble` — actively-maintained BLE (noble) fork; used over the original `noble`/`@abandonware/noble` for better compatibility with current Node versions. Needs native bindings — if reinstalling, run `npm approve-scripts` to allow the `node-gyp-build` install scripts for `@stoprocent/noble`, `@stoprocent/bluetooth-hci-socket`, `usb`, `@serialport/bindings-cpp`.
- `jimp` v1.x — pure-JS image/text rendering, chosen specifically to avoid `node-canvas`'s native Cairo/Pango dependency chain on macOS. API is v1-style: `const { Jimp, loadFont } = require('jimp')`, fonts imported separately from `require('jimp/fonts')` (e.g. `SANS_32_BLACK`), `image.resize({ w })` not `resize(w, h)`.
- `opentype.js` v2.x — pure-JS TTF/OTF parser, used by `fontRasterizer.js` for custom fonts/sizes. No native deps, same rationale as the jimp choice. Note: this version removed the old callback/promise `opentype.load()` loader — use `opentype.parse(arrayBuffer)` on a buffer you've read yourself (see `loadOpenTypeFont` in `fontRasterizer.js`).
- `@clack/prompts` — interactive terminal prompts used by `wizard.js`.
- `chalk` v4 (pinned explicitly, not just via the `patch-package`/`noble` transitive copy) — terminal color, used by `wizard.js` and `terminalPreview.js`.

## macOS specifics

Running any BLE script prompts a macOS Bluetooth permission dialog for Terminal/Node on first run — this needs interactive approval, so BLE scripts should generally be run directly by the user rather than through an automated/headless agent. This applies to `wizard.js` too — run it directly in an interactive terminal, not headlessly.

## Known-good validation trail

If protocol behavior ever needs re-validation after a dependency bump or hardware swap, the check that isolates transport/protocol from rendering bugs is `print-cat-test.js` (sends raw black/white stripe rows, no font/image pipeline involved) — reach for that first before assuming a rendering bug is actually a protocol bug.

## Note for future agents

When you add a new feature (a new CLI flag, `CatPrinter` option, rendering mode, etc.), add a short description of it to this file (in `## Files` next to the relevant file, or as its own bullet) before finishing the task — not just in your final chat response. This file is the only context that survives into the next session; anything left only in chat history is invisible to the next agent and gets re-derived (or re-litigated) from scratch. Keep entries factual (what it does, where it lives, any non-obvious constraint) rather than narrating the work session.
