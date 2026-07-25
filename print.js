const { CatPrinter } = require('./printer');

const DEVICE_ID = '8eb6f316d59441b8d5fa95d65a957ce9';

async function main() {
  const [mode, ...rest] = process.argv.slice(2);

  if (!mode) {
    console.log('Usage:');
    console.log('  node print.js text "Your message here" [--font sans|spacemono] [--size px] [--align left|center|right] [--dark]');
    console.log('  node print.js image ./path/to/image.png [--fast] [--dark]');
    console.log('  node print.js qr "text or URL" [--scale px] [--dark]');
    process.exit(1);
  }

  let fontFamily = 'sans';
  let fontSize = null;
  let align = 'left';
  const textParts = [];
  if (mode === 'text') {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--font') {
        fontFamily = rest[++i];
      } else if (rest[i] === '--size') {
        fontSize = Number(rest[++i]);
      } else if (rest[i] === '--align') {
        align = rest[++i];
      } else if (rest[i] === '--dark') {
        // consumed here so it doesn't end up in textParts; value read via rest.includes below
      } else {
        textParts.push(rest[i]);
      }
    }
    if (!['left', 'center', 'right'].includes(align)) {
      console.error(`Invalid --align value: ${align} (expected left|center|right)`);
      process.exit(1);
    }
  }

  let qrScale = 8;
  const qrParts = [];
  if (mode === 'qr') {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--scale') {
        qrScale = Number(rest[++i]);
      } else if (rest[i] === '--dark') {
        // consumed here, see rest.includes below
      } else {
        qrParts.push(rest[i]);
      }
    }
    if (!Number.isFinite(qrScale) || qrScale <= 0) {
      console.error(`Invalid --scale value: ${qrScale} (expected a positive number)`);
      process.exit(1);
    }
    if (qrParts.length === 0) {
      console.error('node print.js qr requires text or a URL to encode');
      process.exit(1);
    }
  }

  // --dark bumps heating energy above the printer's default (0x2e2e) for a darker,
  // higher-contrast print — validated on hardware 2026-07-25, no scorching/paper damage
  // observed. Raise DARK_ENERGY further only after confirming a higher level also prints cleanly.
  const DARK_ENERGY = 0x4000;
  const dark = rest.includes('--dark');
  const darkOpts = dark ? { energy: DARK_ENERGY } : {};

  const printer = new CatPrinter({ deviceId: DEVICE_ID });

  console.log('Connecting...');
  await printer.connect();
  console.log('Connected.');

  try {
    if (mode === 'text') {
      const text = textParts.join(' ');
      if (fontSize == null) fontSize = fontFamily === 'sans' ? 32 : 24;
      console.log(`Printing text: "${text}" (font=${fontFamily}, size=${fontSize}, align=${align}${dark ? ', dark' : ''})`);
      await printer.printText(text, { fontFamily, fontSize, align, opts: darkOpts });
    } else if (mode === 'image') {
      const path = rest[0];
      const fast = rest.includes('--fast');
      console.log(`Printing image: ${path}${fast ? ' (fast mode: skipping blank rows)' : ''}${dark ? ' (dark)' : ''}`);
      await printer.printImageFile(path, { dither: true, opts: { skipBlankRows: fast, ...darkOpts } });
    } else if (mode === 'qr') {
      const text = qrParts.join(' ');
      console.log(`Printing QR code for: "${text}" (scale=${qrScale}${dark ? ', dark' : ''})`);
      await printer.printQr(text, { scale: qrScale, opts: darkOpts });
    } else {
      console.error(`Unknown mode: ${mode}`);
      process.exit(1);
    }
  } finally {
    await printer.disconnect();
    console.log('Disconnected.');
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error:', err);
    process.exit(1);
  });
