const path = require('path');
const p = require('@clack/prompts');
const chalk = require('chalk');
const { Jimp } = require('jimp');
const { CatPrinter } = require('./printer');
const { renderPreview } = require('./terminalPreview');

const DEVICE_ID = '8eb6f316d59441b8d5fa95d65a957ce9';

// Bumps heating energy above the printer's default (0x2e2e) for a darker, higher-contrast
// print — validated on hardware 2026-07-25, no scorching/paper damage observed.
const DARK_ENERGY = 0x4000;

function isCancel(v) {
  if (p.isCancel(v)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
  return v;
}

// Dragging a file onto the terminal window pastes its path as text (that's the terminal's
// own drag-and-drop handling, not something this app implements) — macOS Terminal/iTerm paste
// it backslash-escaped (e.g. `/a/My\ Photo.png`), sometimes wrapped in quotes. Plain paths
// (typed or already-quoted-free drops) pass through unchanged.
function parseDroppedPath(raw) {
  let v = raw.trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) {
    v = v.slice(1, -1);
  }
  return v.replace(/\\(.)/g, '$1');
}

async function connect() {
  const s = p.spinner();
  s.start('Connecting to printer over BLE');
  const printer = new CatPrinter({ deviceId: DEVICE_ID });
  try {
    await printer.connect();
  } catch (err) {
    s.stop('Connection failed');
    throw err;
  }
  s.stop('Connected');
  return printer;
}

async function confirmAndPrint(job) {
  // job = { label, buildCanvas: async () => Jimp, print: async (printer, canvas) => void }
  const s = p.spinner();
  s.start('Rendering preview');
  const canvas = await job.buildCanvas();
  s.stop('Preview ready');

  console.log();
  console.log(renderPreview(canvas));
  console.log();

  const ok = isCancel(await p.confirm({ message: `Send "${job.label}" to the printer?` }));
  if (!ok) {
    p.log.warn('Not sent.');
    return;
  }

  const printer = await connect();
  const printSpinner = p.spinner();
  printSpinner.start('Printing');
  try {
    await job.print(printer, canvas);
    printSpinner.stop('Printed');
  } finally {
    await printer.disconnect();
  }
}

async function textFlow() {
  const text = isCancel(
    await p.text({
      message: 'What should be printed?',
      placeholder: 'Hello, world!',
      validate: (v) => (!v ? 'Text cannot be empty' : undefined),
    })
  );

  const fontFamily = isCancel(
    await p.select({
      message: 'Font',
      options: [
        { value: 'spacemono', label: 'Space Mono (TTF, any size)' },
        { value: 'sans', label: 'Sans (bitmap, fast, fixed sizes)' },
      ],
      initialValue: 'spacemono',
    })
  );

  const sizeOptions =
    fontFamily === 'sans'
      ? [8, 10, 12, 14, 16, 32, 64, 128].map((n) => ({ value: n, label: `${n}px` }))
      : null;

  let fontSize;
  if (sizeOptions) {
    fontSize = isCancel(
      await p.select({ message: 'Size', options: sizeOptions, initialValue: 32 })
    );
  } else {
    const raw = isCancel(
      await p.text({ message: 'Size (px)', placeholder: '40', initialValue: '40' })
    );
    fontSize = Number(raw);
  }

  const align = isCancel(
    await p.select({
      message: 'Alignment',
      options: [
        { value: 'left', label: 'Left' },
        { value: 'center', label: 'Center' },
        { value: 'right', label: 'Right' },
      ],
      initialValue: 'left',
    })
  );

  const fast = isCancel(
    await p.confirm({
      message: 'Fast mode? (skips blank rows — speeds up printing, unvalidated on hardware)',
      initialValue: true,
    })
  );

  const dark = isCancel(
    await p.confirm({
      message: 'Darker print? (raises heating energy for higher contrast)',
      initialValue: true,
    })
  );

  await confirmAndPrint({
    label: text.length > 40 ? text.slice(0, 40) + '…' : text,
    buildCanvas: async () => {
      // Rendering text doesn't need a live BLE connection.
      const printer = new CatPrinter({ deviceId: DEVICE_ID });
      return printer.renderTextCanvas(text, { fontFamily, fontSize, align });
    },
    print: async (printer, canvas) => {
      await printer.printJimpImage(canvas, {
        threshold: 128,
        opts: { skipBlankRows: fast, ...(dark ? { energy: DARK_ENERGY } : {}) },
      });
    },
  });
}

async function imageFlow() {
  const filePath = parseDroppedPath(
    isCancel(
      await p.text({
        message: 'Path to image file (or drag a file into this window)',
        placeholder: './photo.png',
        validate: (v) => (!v ? 'Path cannot be empty' : undefined),
      })
    )
  );

  const dither = isCancel(
    await p.confirm({ message: 'Use dithering? (better for photos)', initialValue: true })
  );

  const fast = isCancel(
    await p.confirm({
      message: dither
        ? 'Fast mode? (skips blank rows — dithering fills most rows with noise, so this will barely help)'
        : 'Fast mode? (skips blank rows — speeds up printing, unvalidated on hardware)',
      initialValue: true,
    })
  );

  const dark = isCancel(
    await p.confirm({
      message: 'Darker print? (raises heating energy for higher contrast)',
      initialValue: true,
    })
  );

  const resolved = path.resolve(process.cwd(), filePath);

  await confirmAndPrint({
    label: path.basename(resolved),
    buildCanvas: async () => Jimp.read(resolved),
    print: async (printer, canvas) => {
      await printer.printJimpImage(canvas, {
        dither,
        opts: { skipBlankRows: fast, ...(dark ? { energy: DARK_ENERGY } : {}) },
      });
    },
  });
}

async function qrFlow() {
  const text = isCancel(
    await p.text({
      message: 'Text or URL to encode',
      placeholder: 'https://example.com',
      validate: (v) => (!v ? 'Text cannot be empty' : undefined),
    })
  );

  const scaleRaw = isCancel(
    await p.text({ message: 'Module size (px per QR square)', initialValue: '8', placeholder: '8' })
  );
  const scale = Number(scaleRaw);
  if (!Number.isFinite(scale) || scale <= 0) {
    p.log.error('Invalid module size.');
    return;
  }

  const dark = isCancel(
    await p.confirm({
      message: 'Darker print? (raises heating energy for higher contrast)',
      initialValue: true,
    })
  );

  await confirmAndPrint({
    label: text.length > 40 ? text.slice(0, 40) + '…' : text,
    buildCanvas: async () => {
      // Rendering the QR code doesn't need a live BLE connection.
      const printer = new CatPrinter({ deviceId: DEVICE_ID });
      return printer.renderQrCanvas(text, { scale });
    },
    print: async (printer, canvas) => {
      await printer.printJimpImage(canvas, {
        threshold: 128,
        opts: dark ? { energy: DARK_ENERGY } : {},
      });
    },
  });
}

async function feedFlow() {
  const raw = isCancel(
    await p.text({ message: 'How many lines to feed?', initialValue: '80', placeholder: '80' })
  );
  const lines = Number(raw);
  if (!Number.isFinite(lines) || lines <= 0) {
    p.log.error('Invalid number of lines.');
    return;
  }

  const ok = isCancel(await p.confirm({ message: `Feed ${lines} lines?` }));
  if (!ok) {
    p.log.warn('Cancelled.');
    return;
  }

  const printer = await connect();
  const s = p.spinner();
  s.start('Feeding paper');
  try {
    await printer.feed(lines);
    s.stop('Done');
  } finally {
    await printer.disconnect();
  }
}

async function main() {
  console.clear();
  p.intro(chalk.bgBlack.white(' AZ-P2108X printer wizard '));

  while (true) {
    const action = isCancel(
      await p.select({
        message: 'What do you want to do?',
        options: [
          { value: 'text', label: 'Print text', hint: 'type a message and print it' },
          { value: 'image', label: 'Print image', hint: 'from a local file' },
          { value: 'qr', label: 'Print QR code', hint: 'encode text or a URL' },
          { value: 'feed', label: 'Feed paper', hint: 'no printing' },
          { value: 'exit', label: 'Exit' },
        ],
      })
    );

    try {
      if (action === 'text') await textFlow();
      else if (action === 'image') await imageFlow();
      else if (action === 'qr') await qrFlow();
      else if (action === 'feed') await feedFlow();
      else break;
    } catch (err) {
      p.log.error(String(err && err.stack ? err.stack : err));
    }

    console.log();
  }

  p.outro('Bye.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
