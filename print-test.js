const noble = require('@stoprocent/noble');

const TARGET_ID = '8eb6f316d59441b8d5fa95d65a957ce9';
const SERVICE_UUID = 'ae30';
const WRITE_CHAR_UUID = 'ae01'; // primary candidate data channel
const CHUNK_SIZE = 20; // conservative default BLE ATT MTU payload
const CHUNK_DELAY_MS = 20;

function buildEscPosText(text) {
  const ESC = 0x1b;
  const GS = 0x1d;
  const parts = [];

  parts.push(Buffer.from([ESC, 0x40])); // initialize printer
  parts.push(Buffer.from(text + '\n', 'ascii'));
  parts.push(Buffer.from([0x0a, 0x0a, 0x0a, 0x0a])); // feed a few lines so it clears the tear bar
  // Some modules support GS V (partial cut). Uncomment if your printer has a cutter:
  // parts.push(Buffer.from([GS, 0x56, 0x01]));

  return Buffer.concat(parts);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeInChunks(characteristic, buffer) {
  for (let offset = 0; offset < buffer.length; offset += CHUNK_SIZE) {
    const chunk = buffer.subarray(offset, offset + CHUNK_SIZE);
    await characteristic.writeAsync(chunk, true); // true = withoutResponse
    await sleep(CHUNK_DELAY_MS);
  }
}

noble.on('stateChange', async (state) => {
  if (state !== 'poweredOn') return;

  console.log('Scanning for printer...');
  await noble.startScanningAsync([], false);
});

noble.on('discover', async (peripheral) => {
  if (peripheral.id !== TARGET_ID) return;

  await noble.stopScanningAsync();
  console.log(`Connecting to ${peripheral.advertisement.localName}...`);
  await peripheral.connectAsync();

  const { characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync([SERVICE_UUID]);
  const writeChar = characteristics.find((c) => c.uuid === WRITE_CHAR_UUID);

  if (!writeChar) {
    console.error(`Characteristic ${WRITE_CHAR_UUID} not found.`);
    await peripheral.disconnectAsync();
    process.exit(1);
  }

  console.log('Sending test print...');
  const data = buildEscPosText('Hello from Node.js!\nESC/POS test print');
  await writeInChunks(writeChar, data);

  console.log('Done. Disconnecting.');
  await sleep(500);
  await peripheral.disconnectAsync();
  process.exit(0);
});
