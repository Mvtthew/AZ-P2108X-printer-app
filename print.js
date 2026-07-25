const { CatPrinter } = require('./printer');

const DEVICE_ID = '8eb6f316d59441b8d5fa95d65a957ce9';

async function main() {
  const [mode, ...rest] = process.argv.slice(2);

  if (!mode) {
    console.log('Usage:');
    console.log('  node print.js text "Your message here" [--font sans|spacemono] [--size px] [--align left|center|right]');
    console.log('  node print.js image ./path/to/image.png');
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
      } else {
        textParts.push(rest[i]);
      }
    }
    if (!['left', 'center', 'right'].includes(align)) {
      console.error(`Invalid --align value: ${align} (expected left|center|right)`);
      process.exit(1);
    }
  }

  const printer = new CatPrinter({ deviceId: DEVICE_ID });

  console.log('Connecting...');
  await printer.connect();
  console.log('Connected.');

  try {
    if (mode === 'text') {
      const text = textParts.join(' ');
      if (fontSize == null) fontSize = fontFamily === 'sans' ? 32 : 24;
      console.log(`Printing text: "${text}" (font=${fontFamily}, size=${fontSize}, align=${align})`);
      await printer.printText(text, { fontFamily, fontSize, align });
    } else if (mode === 'image') {
      const path = rest[0];
      console.log(`Printing image: ${path}`);
      await printer.printImageFile(path, { dither: true });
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
