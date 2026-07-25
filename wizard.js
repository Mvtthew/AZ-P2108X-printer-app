const path = require('path');
const p = require('@clack/prompts');
const chalk = require('chalk');
const { Jimp } = require('jimp');
const { CatPrinter } = require('./printer');
const { renderPreview } = require('./terminalPreview');

const DEVICE_ID = '8eb6f316d59441b8d5fa95d65a957ce9';

function isCancel(v) {
  if (p.isCancel(v)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
  return v;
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
        { value: 'sans', label: 'Sans (bitmap, fast, fixed sizes)' },
        { value: 'spacemono', label: 'Space Mono (TTF, any size)' },
      ],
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
      await p.text({ message: 'Size (px)', placeholder: '24', initialValue: '24' })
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

  await confirmAndPrint({
    label: text.length > 40 ? text.slice(0, 40) + '…' : text,
    buildCanvas: async () => {
      // Rendering text doesn't need a live BLE connection.
      const printer = new CatPrinter({ deviceId: DEVICE_ID });
      return printer.renderTextCanvas(text, { fontFamily, fontSize, align });
    },
    print: async (printer, canvas) => {
      await printer.printJimpImage(canvas, { threshold: 128 });
    },
  });
}

async function imageFlow() {
  const filePath = isCancel(
    await p.text({
      message: 'Path to image file',
      placeholder: './photo.png',
      validate: (v) => (!v ? 'Path cannot be empty' : undefined),
    })
  );

  const dither = isCancel(
    await p.confirm({ message: 'Use dithering? (better for photos)', initialValue: true })
  );

  const resolved = path.resolve(process.cwd(), filePath);

  await confirmAndPrint({
    label: path.basename(resolved),
    buildCanvas: async () => Jimp.read(resolved),
    print: async (printer, canvas) => {
      await printer.printJimpImage(canvas, { dither });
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
          { value: 'feed', label: 'Feed paper', hint: 'no printing' },
          { value: 'exit', label: 'Exit' },
        ],
      })
    );

    try {
      if (action === 'text') await textFlow();
      else if (action === 'image') await imageFlow();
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
