const chalk = require('chalk');

// Renders a Jimp image as a monochrome "paper" preview in the terminal, using
// half-block unicode chars to pack 2 print-rows into each terminal line (roughly
// compensating for character cells being ~2x taller than wide, so the preview's
// aspect ratio looks close to the physical printout).
function renderPreview(image, { maxCols = 96 } = {}) {
  const img = image.clone().greyscale();
  const cols = Math.min(maxCols, img.bitmap.width);
  img.resize({ w: cols });
  img.threshold({ max: 128 });

  const { width, height, data } = img.bitmap;
  const isBlack = (x, y) => data[(y * width + x) * 4] < 128;

  const lines = [];
  for (let y = 0; y < height; y += 2) {
    let line = '';
    for (let x = 0; x < width; x++) {
      const top = isBlack(x, y);
      const bottom = y + 1 < height ? isBlack(x, y + 1) : false;
      if (top && bottom) line += '█';
      else if (top && !bottom) line += '▀';
      else if (!top && bottom) line += '▄';
      else line += ' ';
    }
    lines.push(chalk.bgWhite.black(line));
  }
  return lines.join('\n');
}

module.exports = { renderPreview };
