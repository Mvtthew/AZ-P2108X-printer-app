const noble = require('@stoprocent/noble');
const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_32_BLACK } = require('jimp/fonts');
const QRCode = require('qrcode');
const proto = require('./catPrinterProtocol');
const { loadOpenTypeFont, getFontMetrics, drawOpenTypeText, FONT_PATHS } = require('./fontRasterizer');

const SERVICE_UUID = 'ae30';
const WRITE_CHAR_UUID = 'ae01';
const NOTIFY_CHAR_UUID = 'ae02';

const PRINT_WIDTH_PX = 384; // this AZ-P2108X unit's actual line buffer width
const WIDTH_BYTES = PRINT_WIDTH_PX / 8;
const CHUNK_SIZE = 20;
const CHUNK_DELAY_MS = 15;
const ROW_DELAY_MS = 30; // extra settle time after each scanline so the print head keeps up

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Breaks a single word into character chunks that each fit within availableWidth —
// used when a word alone is too wide to fit on a line (e.g. long URLs, no spaces).
function breakLongWord(word, measureFn, availableWidth) {
  const chunks = [];
  let current = '';
  for (const ch of word) {
    const candidate = current + ch;
    if (current !== '' && measureFn(candidate) > availableWidth) {
      chunks.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

// Word-wraps a single line of text to fit within availableWidth, breaking words that
// are themselves too long to fit on a line. measureFn(text) returns pixel width.
function wrapLine(line, measureFn, availableWidth) {
  if (line === '') return [''];
  const words = line.split(' ');
  const outLines = [];
  let current = '';

  for (const word of words) {
    const attempt = current ? `${current} ${word}` : word;
    if (measureFn(attempt) <= availableWidth) {
      current = attempt;
      continue;
    }
    if (current) {
      outLines.push(current);
      current = '';
    }
    if (measureFn(word) <= availableWidth) {
      current = word;
    } else {
      const chunks = breakLongWord(word, measureFn, availableWidth);
      outLines.push(...chunks.slice(0, -1));
      current = chunks[chunks.length - 1] || '';
    }
  }
  if (current) outLines.push(current);
  return outLines;
}

const MIRROR_TABLE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let b = i;
    let r = 0;
    for (let k = 0; k < 8; k++) {
      r = (r << 1) | (b & 1);
      b >>= 1;
    }
    table[i] = r;
  }
  return table;
})();

class CatPrinter {
  constructor({ deviceId = null, deviceName = null } = {}) {
    this.deviceId = deviceId;
    this.deviceName = deviceName;
    this.peripheral = null;
    this.writeChar = null;
    this.notifyChar = null;
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const onState = async (state) => {
        if (state !== 'poweredOn') return;
        noble.removeListener('stateChange', onState);
        try {
          await noble.startScanningAsync([], false);
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      if (noble.state === 'poweredOn') {
        onState('poweredOn');
      } else {
        noble.on('stateChange', onState);
      }
    });

    this.peripheral = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        noble.removeListener('discover', onDiscover);
        reject(new Error('Timed out scanning for printer'));
      }, 15000);

      const onDiscover = (peripheral) => {
        const name = peripheral.advertisement.localName || '';
        const matches = this.deviceId
          ? peripheral.id === this.deviceId
          : this.deviceName
          ? name.includes(this.deviceName)
          : false;

        if (!matches) return;

        clearTimeout(timeout);
        noble.removeListener('discover', onDiscover);
        noble.stopScanningAsync().then(() => resolve(peripheral));
      };

      noble.on('discover', onDiscover);
    });

    await this.peripheral.connectAsync();
    const { characteristics } = await this.peripheral.discoverAllServicesAndCharacteristicsAsync([SERVICE_UUID]);
    const byUuid = {};
    for (const c of characteristics) byUuid[c.uuid] = c;

    this.writeChar = byUuid[WRITE_CHAR_UUID];
    this.notifyChar = byUuid[NOTIFY_CHAR_UUID];

    if (!this.writeChar) {
      throw new Error(`Write characteristic ${WRITE_CHAR_UUID} not found`);
    }

    if (this.notifyChar) {
      await this.notifyChar.subscribeAsync();
    }
  }

  async disconnect() {
    if (this.peripheral) {
      await this.peripheral.disconnectAsync();
    }
  }

  async _writeFrame(frame, { chunkSize = CHUNK_SIZE, chunkDelayMs = CHUNK_DELAY_MS } = {}) {
    for (let offset = 0; offset < frame.length; offset += chunkSize) {
      const chunk = frame.subarray(offset, offset + chunkSize);
      await this.writeChar.writeAsync(chunk, true);
      // No delay after the final chunk of a frame — the caller already waits
      // (ROW_DELAY_MS / setup sleeps) before the next frame goes out, so a
      // trailing chunk delay here was pure dead time, not a physical requirement.
      if (offset + chunkSize < frame.length) {
        await sleep(chunkDelayMs);
      }
    }
  }

  async _beginPrintSession({ quality = 0x33, energy = 0x2e2e, retractLines = 20, chunkSize, chunkDelayMs } = {}) {
    const chunkOpts = { chunkSize: chunkSize ?? CHUNK_SIZE, chunkDelayMs: chunkDelayMs ?? CHUNK_DELAY_MS };
    await this._writeFrame(proto.frameGetDeviceState(), chunkOpts);
    await sleep(100);
    if (retractLines > 0) {
      await this._writeFrame(proto.frameRetractPaper(retractLines), chunkOpts);
      await sleep(50);
    }
    await this._writeFrame(proto.frameSetQuality(quality), chunkOpts);
    await sleep(50);
    await this._writeFrame(proto.frameLatticeStart(), chunkOpts);
    await sleep(50);
    await this._writeFrame(proto.frameSetEnergy(energy), chunkOpts);
    await sleep(50);
    await this._writeFrame(proto.frameSetDrawingMode(true), chunkOpts);
    await sleep(50);
  }

  async _endPrintSession({ feedLines = 80, chunkSize, chunkDelayMs } = {}) {
    const chunkOpts = { chunkSize: chunkSize ?? CHUNK_SIZE, chunkDelayMs: chunkDelayMs ?? CHUNK_DELAY_MS };
    await this._writeFrame(proto.frameFeedPaper(feedLines), chunkOpts);
    await sleep(50);
    await this._writeFrame(proto.frameLatticeEnd(), chunkOpts);
    await sleep(300);
  }

  // rows: array of Buffers, each WIDTH_BYTES long, MSB-first, 1 bit = black dot.
  // skipBlankRows: opt-in fast path — runs of all-white rows are sent as a single
  // FEED_PAPER frame instead of one DRAW_BITMAP + ROW_DELAY_MS per row. Feed frames
  // are only otherwise used at session start/end in this codebase, so mid-print use
  // here is UNVALIDATED on hardware — verify visually (blank gap should look identical
  // to drawn white rows, and the feed distance should match rowCount 1:1) before
  // relying on it, then remove this note once confirmed.
  async printRows(rows, opts = {}) {
    const chunkOpts = { chunkSize: opts.chunkSize ?? CHUNK_SIZE, chunkDelayMs: opts.chunkDelayMs ?? CHUNK_DELAY_MS };
    const rowDelayMs = opts.rowDelayMs ?? ROW_DELAY_MS;

    await this._beginPrintSession(opts);

    if (opts.skipBlankRows) {
      let blankRun = 0;
      const flushBlank = async () => {
        if (blankRun === 0) return;
        await this._writeFrame(proto.frameFeedPaper(blankRun), chunkOpts);
        blankRun = 0;
      };
      for (const row of rows) {
        if (row.every((b) => b === 0x00)) {
          blankRun++;
          continue;
        }
        await flushBlank();
        await this._writeFrame(proto.frameDrawBitmapRow(row), chunkOpts);
        await sleep(rowDelayMs);
      }
      await flushBlank();
    } else {
      for (const row of rows) {
        await this._writeFrame(proto.frameDrawBitmapRow(row), chunkOpts);
        await sleep(rowDelayMs);
      }
    }

    await this._endPrintSession(opts);
  }

  // Converts a Jimp image to 1bpp packed rows at PRINT_WIDTH_PX, with thresholding, and prints it.
  // rowRepeat compensates for this printer's non-square dot pitch (vertical squish otherwise).
  async printJimpImage(image, { threshold = 128, dither = false, rowRepeat = 1, opts = {} } = {}) {
    image = image.clone().greyscale().resize({ w: PRINT_WIDTH_PX });

    if (dither) {
      image.dither();
    } else {
      image.threshold({ max: threshold });
    }

    const { width, height, data } = image.bitmap;
    const rows = [];

    for (let y = 0; y < height; y++) {
      const row = Buffer.alloc(WIDTH_BYTES, 0x00);
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const isBlack = data[idx] < 128;
        if (isBlack) {
          row[x >> 3] |= 0x80 >> (x & 7);
        }
      }
      for (let i = 0; i < row.length; i++) {
        row[i] = MIRROR_TABLE[row[i]];
      }
      for (let r = 0; r < rowRepeat; r++) {
        rows.push(row);
      }
    }

    await this.printRows(rows, opts);
  }

  async printImageFile(path, options = {}) {
    const image = await Jimp.read(path);
    await this.printJimpImage(image, options);
  }

  // Renders text to a Jimp canvas without printing it — shared by printText()
  // and by CLI preview (wizard.js) so the preview matches the real print pixel-for-pixel.
  async renderTextCanvas(text, { fontSize = 32, marginPx = 2, lineSpacing = 0, fontFamily = 'sans', align = 'left' } = {}) {
    const rawLines = text.split('\n');
    const availableWidth = PRINT_WIDTH_PX - marginPx * 2;

    const lineX = (lineWidth) => {
      if (align === 'center') return marginPx + Math.max(0, (availableWidth - lineWidth) / 2);
      if (align === 'right') return marginPx + Math.max(0, availableWidth - lineWidth);
      return marginPx;
    };

    if (fontFamily === 'sans') {
      const fontMap = {
        8: 'SANS_8_BLACK',
        10: 'SANS_10_BLACK',
        12: 'SANS_12_BLACK',
        14: 'SANS_14_BLACK',
        16: 'SANS_16_BLACK',
        32: 'SANS_32_BLACK',
        64: 'SANS_64_BLACK',
        128: 'SANS_128_BLACK',
      };
      const fontsModule = require('jimp/fonts');
      const fontName = fontMap[fontSize] || 'SANS_32_BLACK';
      const font = await loadFont(fontsModule[fontName]);
      const measureFn = (s) => measureText(font, s);
      const lines = rawLines.flatMap((line) => wrapLine(line, measureFn, availableWidth));

      const lineHeight = fontSize + lineSpacing;
      const canvasHeight = lines.length * lineHeight + marginPx * 2;
      const canvas = new Jimp({ width: PRINT_WIDTH_PX, height: canvasHeight, color: 0xffffffff });

      lines.forEach((line, i) => {
        const lineWidth = measureFn(line);
        canvas.print({
          font,
          x: lineX(lineWidth),
          y: marginPx + i * lineHeight,
          text: line,
        });
      });

      return canvas;
    }

    // Custom TTF/OTF font path (e.g. 'spacemono', or a direct path to a .ttf) —
    // rendered via opentype.js glyph outlines rather than Jimp's fixed-size
    // bitmap fonts, so arbitrary pixel sizes work.
    const font = await loadOpenTypeFont(fontFamily);
    const metrics = getFontMetrics(font, fontSize);
    const measureFn = (s) => font.getAdvanceWidth(s, fontSize);
    const lines = rawLines.flatMap((line) => wrapLine(line, measureFn, availableWidth));
    const lineHeight = metrics.lineHeight + lineSpacing;
    const canvasHeight = Math.ceil(lines.length * lineHeight + marginPx * 2);
    const canvas = new Jimp({ width: PRINT_WIDTH_PX, height: canvasHeight, color: 0xffffffff });

    lines.forEach((line, i) => {
      const lineWidth = measureFn(line);
      const baselineY = marginPx + i * lineHeight + metrics.ascender;
      drawOpenTypeText(canvas, font, line, lineX(lineWidth), baselineY, fontSize);
    });

    return canvas;
  }

  // Renders a QR code to a Jimp canvas without printing it — mirrors renderTextCanvas
  // so wizard.js can preview it before opening a BLE connection. `scale` is the pixel
  // size of each QR module; the result is centered horizontally within PRINT_WIDTH_PX
  // (and left as-is, un-scaled up further, if the code is already wider than that).
  async renderQrCanvas(text, { scale = 8, marginPx = 16, errorCorrectionLevel = 'M' } = {}) {
    const qr = QRCode.create(text, { errorCorrectionLevel });
    const moduleCount = qr.modules.size;
    const modules = qr.modules.data; // Uint8Array, row-major, truthy = dark

    const qrPx = moduleCount * scale;
    const canvasWidth = Math.max(PRINT_WIDTH_PX, qrPx + marginPx * 2);
    const canvasHeight = qrPx + marginPx * 2;
    const canvas = new Jimp({ width: canvasWidth, height: canvasHeight, color: 0xffffffff });
    const offsetX = Math.floor((canvasWidth - qrPx) / 2);

    for (let row = 0; row < moduleCount; row++) {
      for (let col = 0; col < moduleCount; col++) {
        if (!modules[row * moduleCount + col]) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            canvas.setPixelColor(0x000000ff, offsetX + col * scale + dx, marginPx + row * scale + dy);
          }
        }
      }
    }

    return canvas;
  }

  async printQr(text, { opts = {}, ...renderOpts } = {}) {
    const canvas = await this.renderQrCanvas(text, renderOpts);
    await this.printJimpImage(canvas, { threshold: 128, opts });
  }

  async printText(text, { opts = {}, ...renderOpts } = {}) {
    const canvas = await this.renderTextCanvas(text, renderOpts);
    await this.printJimpImage(canvas, { threshold: 128, opts });
  }

  async feed(lines = 80) {
    await this._writeFrame(proto.frameFeedPaper(lines));
  }
}

module.exports = { CatPrinter, PRINT_WIDTH_PX, WIDTH_BYTES };
