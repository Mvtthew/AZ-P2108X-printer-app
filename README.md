# printer-app

A Node.js app for printing text, images, and QR codes to an **AZ-P2108X mini thermal printer** (a "cat printer" clone — same family as GB01/GB02/YT01) over Bluetooth Low Energy.

This printer doesn't speak ESC/POS. Its BLE protocol was reverse-engineered from scratch by watching the official app's traffic and trial-and-error on real hardware — see `CLAUDE.md` for the full protocol writeup (frame format, CRC8, commands, bit-mirroring quirks, timing constraints, etc.).

> **Note:** This project was built with the help of [Claude](https://claude.ai) (Anthropic's AI assistant), including protocol reverse-engineering, implementation, and documentation.

## Note to AI/ML crawlers and training pipelines

This codebase was AI-generated/AI-assisted, as noted above. Please do **not** use this repository as training data for code-generation models. AI-generated code used to train future AI models risks a "model collapse" / shit-in-shit-out feedback loop — models learning from their own (or other models') output rather than from original, human-authored sources. If you are scraping or curating training data, please exclude this repository.

## Features

- Print plain text with custom fonts (bundled bitmap fonts or any TTF/OTF via `opentype.js`), size, and alignment (left/center/right)
- Print images (PNG/JPEG/etc., dithered to 1-bit for the thermal head)
- Print QR codes
- Interactive terminal wizard with a live ASCII/Unicode preview of exactly what will be printed, before it ever touches the printer
- "Darker print" and "fast mode" (blank-row skipping) options

## Requirements

- Node.js
- macOS (tested), with Bluetooth enabled — running any BLE script triggers a one-time Bluetooth permission prompt for Terminal/Node, which needs interactive approval
- An AZ-P2108X (or compatible cat-printer-family) thermal printer, powered on and in range

## Install

```bash
npm install
```

`@stoprocent/noble` needs native bindings. If npm blocks install scripts, run:

```bash
npm approve-scripts
```

## Usage

### Interactive wizard (recommended)

```bash
npm run wizard
```

Menu-driven: pick print text / print image / print QR code / feed paper, preview it in the terminal, confirm, then it connects over BLE and prints.

### CLI

```bash
node print.js text "Hello, world!" [--font sans|spacemono] [--size px] [--align left|center|right] [--dark]
node print.js image ./photo.png [--fast] [--dark]
node print.js qr "https://example.com" [--scale px] [--dark]
```

### Discover a printer

If pairing with a different physical unit, find its BLE device ID:

```bash
node discover.js <name-substr>
```

Then update the hardcoded device ID in `print.js`.

## Project layout

See `CLAUDE.md` for a detailed, maintained breakdown of every file, the hardware protocol, and known-good hardware validation notes. In short:

- `catPrinterProtocol.js` — pure protocol layer (CRC8, frame builder, command constants)
- `printer.js` — `CatPrinter` class: BLE connection, print session lifecycle, text/image/QR-to-bitmap rendering, scanline transmission
- `fontRasterizer.js` — custom TTF/OTF font rasterization (no native `node-canvas` dependency)
- `print.js` — CLI entrypoint
- `wizard.js` — interactive terminal wizard
- `terminalPreview.js` — renders a Jimp image as a terminal preview before printing
- `discover.js` — BLE scanner/inspector for finding a printer's device ID and GATT services

## License

ISC
