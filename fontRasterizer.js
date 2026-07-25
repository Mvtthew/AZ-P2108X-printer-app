// Pure-JS TrueType/OpenType text rasterizer, used so we can render arbitrary
// fonts/sizes (e.g. Space Mono at 24px) without pulling in node-canvas's
// native Cairo/Pango dependency chain (see CLAUDE.md) — opentype.js parses
// the font and gives us vector glyph paths, and we scanline-fill those
// paths ourselves straight into the Jimp bitmap.
const opentype = require('opentype.js');
const path = require('path');
const fs = require('fs');

const VERTICAL_SUBSAMPLES = 4;
const fontCache = new Map();

const FONT_PATHS = {
  spacemono: path.join(__dirname, 'fonts', 'SpaceMono-Regular.ttf'),
};

async function loadOpenTypeFont(fontFamilyOrPath) {
  const fontPath = FONT_PATHS[fontFamilyOrPath] || fontFamilyOrPath;
  if (fontCache.has(fontPath)) return fontCache.get(fontPath);
  const buffer = fs.readFileSync(fontPath);
  const font = opentype.parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  fontCache.set(fontPath, font);
  return font;
}

function getFontMetrics(font, fontSize) {
  const scale = fontSize / font.unitsPerEm;
  const ascender = font.ascender * scale;
  const descender = font.descender * scale; // negative
  return { ascender, descender, lineHeight: ascender - descender };
}

function flattenQuad(p0, p1, p2, segments, out) {
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
}

function flattenCubic(p0, p1, p2, p3, segments, out) {
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
}

// Converts an opentype.js Path (already in y-down canvas-style coordinates)
// into a list of closed polygons of flattened {x,y} points.
function pathToPolygons(otPath, segments = 8) {
  const polygons = [];
  let current = null;
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };

  for (const cmd of otPath.commands) {
    if (cmd.type === 'M') {
      current = [{ x: cmd.x, y: cmd.y }];
      polygons.push(current);
      cur = { x: cmd.x, y: cmd.y };
      start = cur;
    } else if (cmd.type === 'L') {
      current.push({ x: cmd.x, y: cmd.y });
      cur = { x: cmd.x, y: cmd.y };
    } else if (cmd.type === 'Q') {
      flattenQuad(cur, { x: cmd.x1, y: cmd.y1 }, { x: cmd.x, y: cmd.y }, segments, current);
      cur = { x: cmd.x, y: cmd.y };
    } else if (cmd.type === 'C') {
      flattenCubic(
        cur,
        { x: cmd.x1, y: cmd.y1 },
        { x: cmd.x2, y: cmd.y2 },
        { x: cmd.x, y: cmd.y },
        segments,
        current
      );
      cur = { x: cmd.x, y: cmd.y };
    } else if (cmd.type === 'Z') {
      if (current && current.length) current.push({ x: start.x, y: start.y });
    }
  }
  return polygons;
}

function addSpanCoverage(coverage, width, rowOffset, xStart, xEnd, weight) {
  xStart = Math.max(0, xStart);
  xEnd = Math.min(width, xEnd);
  if (xEnd <= xStart) return;

  const xStartI = Math.floor(xStart);
  const xEndI = Math.floor(xEnd);

  if (xStartI === xEndI) {
    coverage[rowOffset + xStartI] += weight * (xEnd - xStart);
    return;
  }
  coverage[rowOffset + xStartI] += weight * (xStartI + 1 - xStart);
  for (let x = xStartI + 1; x < xEndI; x++) {
    coverage[rowOffset + x] += weight;
  }
  if (xEndI < width) {
    coverage[rowOffset + xEndI] += weight * (xEnd - xEndI);
  }
}

// Nonzero-winding scanline fill with vertical supersampling + analytic
// horizontal coverage, restricted to [yMin, yMax) for speed.
function rasterizePolygons(polygons, width, yMin, yMax) {
  const height = yMax - yMin;
  const coverage = new Float32Array(width * height);

  const edges = [];
  for (const poly of polygons) {
    for (let i = 0; i < poly.length - 1; i++) {
      edges.push([poly[i], poly[i + 1]]);
    }
  }
  if (!edges.length) return coverage;

  for (let y = yMin; y < yMax; y++) {
    const rowOffset = (y - yMin) * width;
    for (let s = 0; s < VERTICAL_SUBSAMPLES; s++) {
      const sy = y + (s + 0.5) / VERTICAL_SUBSAMPLES;
      const crossings = [];
      for (const [a, b] of edges) {
        const y1 = a.y;
        const y2 = b.y;
        if (y1 === y2) continue;
        if ((sy >= y1 && sy < y2) || (sy >= y2 && sy < y1)) {
          const t = (sy - y1) / (y2 - y1);
          crossings.push([a.x + t * (b.x - a.x), y2 > y1 ? 1 : -1]);
        }
      }
      crossings.sort((a, b) => a[0] - b[0]);
      let winding = 0;
      for (let i = 0; i < crossings.length; i++) {
        if (winding !== 0) {
          addSpanCoverage(coverage, width, rowOffset, crossings[i - 1][0], crossings[i][0], 1 / VERTICAL_SUBSAMPLES);
        }
        winding += crossings[i][1];
      }
    }
  }
  return coverage;
}

// Draws `text` onto a Jimp image using an opentype.js font, with (x, y) as
// the left-baseline origin (matches opentype's Font.draw semantics).
function drawOpenTypeText(image, font, text, x, y, fontSize) {
  const otPath = font.getPath(text, x, y, fontSize);
  const bbox = otPath.getBoundingBox();
  const { width: imgWidth, height: imgHeight } = image.bitmap;

  const yMin = Math.max(0, Math.floor(bbox.y1 - 1));
  const yMax = Math.min(imgHeight, Math.ceil(bbox.y2 + 1));
  if (yMax <= yMin) return;

  const polygons = pathToPolygons(otPath);
  const coverage = rasterizePolygons(polygons, imgWidth, yMin, yMax);

  for (let yy = yMin; yy < yMax; yy++) {
    const rowOffset = (yy - yMin) * imgWidth;
    for (let xx = 0; xx < imgWidth; xx++) {
      const alpha = Math.min(1, coverage[rowOffset + xx]);
      if (alpha <= 0) continue;
      const idx = (yy * imgWidth + xx) * 4;
      const existing = image.bitmap.data[idx];
      const blended = Math.round(existing * (1 - alpha));
      image.bitmap.data[idx] = blended;
      image.bitmap.data[idx + 1] = blended;
      image.bitmap.data[idx + 2] = blended;
      image.bitmap.data[idx + 3] = 255;
    }
  }
}

module.exports = { loadOpenTypeFont, getFontMetrics, drawOpenTypeText, FONT_PATHS };
