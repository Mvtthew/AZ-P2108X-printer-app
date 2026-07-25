const noble = require('@stoprocent/noble');
const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_32_BLACK } = require('jimp/fonts');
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

  async _writeFrame(frame) {
    for (let offset = 0; offset < frame.length; offset += CHUNK_SIZE) {
      const chunk = frame.subarray(offset, offset + CHUNK_SIZE);
      await this.writeChar.writeAsync(chunk, true);
      await sleep(CHUNK_DELAY_MS);
    }
  }

  async _beginPrintSession({ quality = 0x33, energy = 0x2e2e, retractLines = 20 } = {}) {
    await this._writeFrame(proto.frameGetDeviceState());
    await sleep(100);
    if (retractLines > 0) {
      await this._writeFrame(proto.frameRetractPaper(retractLines));
      await sleep(50);
    }
    await this._writeFrame(proto.frameSetQuality(quality));
    await sleep(50);
    await this._writeFrame(proto.frameLatticeStart());
    await sleep(50);
    await this._writeFrame(proto.frameSetEnergy(energy));
    await sleep(50);
    await this._writeFrame(proto.frameSetDrawingMode(true));
    await sleep(50);
  }

  async _endPrintSession({ feedLines = 80 } = {}) {
    await this._writeFrame(proto.frameFeedPaper(feedLines));
    await sleep(50);
    await this._writeFrame(proto.frameLatticeEnd());
    await sleep(300);
  }

  // rows: array of Buffers, each WIDTH_BYTES long, MSB-first, 1 bit = black dot
  async printRows(rows, opts = {}) {
    await this._beginPrintSession(opts);
    for (const row of rows) {
      await this._writeFrame(proto.frameDrawBitmapRow(row));
      await sleep(opts.rowDelayMs ?? ROW_DELAY_MS);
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
  async renderTextCanvas(text, { fontSize = 32, marginPx = 2, lineSpacing = 4, fontFamily = 'sans', align = 'left' } = {}) {
    const lines = text.split('\n');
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

      const lineHeight = fontSize + lineSpacing;
      const canvasHeight = lines.length * lineHeight + marginPx * 2;
      const canvas = new Jimp({ width: PRINT_WIDTH_PX, height: canvasHeight, color: 0xffffffff });

      lines.forEach((line, i) => {
        const lineWidth = measureText(font, line);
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
    const lineHeight = metrics.lineHeight + lineSpacing;
    const canvasHeight = Math.ceil(lines.length * lineHeight + marginPx * 2);
    const canvas = new Jimp({ width: PRINT_WIDTH_PX, height: canvasHeight, color: 0xffffffff });

    lines.forEach((line, i) => {
      const lineWidth = font.getAdvanceWidth(line, fontSize);
      const baselineY = marginPx + i * lineHeight + metrics.ascender;
      drawOpenTypeText(canvas, font, line, lineX(lineWidth), baselineY, fontSize);
    });

    return canvas;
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
