const noble = require('@stoprocent/noble');
const proto = require('./catPrinterProtocol');

const TARGET_ID = '8eb6f316d59441b8d5fa95d65a957ce9';
const SERVICE_UUID = 'ae30';
const WRITE_CHAR_UUID = 'ae01';
const NOTIFY_CHAR_UUID = 'ae02';

const WIDTH_BYTES = 48; // 384px wide — standard for this class of mini printer
const CHUNK_SIZE = 20;
const CHUNK_DELAY_MS = 15;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeFrame(characteristic, frame) {
  for (let offset = 0; offset < frame.length; offset += CHUNK_SIZE) {
    const chunk = frame.subarray(offset, offset + CHUNK_SIZE);
    await characteristic.writeAsync(chunk, true);
    await sleep(CHUNK_DELAY_MS);
  }
}

function buildStripeRow(black) {
  return Buffer.alloc(WIDTH_BYTES, black ? 0xff : 0x00);
}

noble.on('stateChange', async (state) => {
  if (state !== 'poweredOn') return;
  console.log('Scanning...');
  await noble.startScanningAsync([], false);
});

noble.on('discover', async (peripheral) => {
  if (peripheral.id !== TARGET_ID) return;

  await noble.stopScanningAsync();
  console.log(`Connecting to ${peripheral.advertisement.localName}...`);
  await peripheral.connectAsync();

  const { characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync([SERVICE_UUID]);
  const byUuid = {};
  for (const c of characteristics) byUuid[c.uuid] = c;

  const writeChar = byUuid[WRITE_CHAR_UUID];
  const notifyChar = byUuid[NOTIFY_CHAR_UUID];

  if (notifyChar) {
    notifyChar.on('data', (data) => {
      console.log(`[notify] hex=${data.toString('hex')}`);
    });
    await notifyChar.subscribeAsync();
  }

  console.log('Sending init sequence...');
  await writeFrame(writeChar, proto.frameGetDeviceState());
  await sleep(100);
  await writeFrame(writeChar, proto.frameSetQuality(0x33));
  await sleep(50);
  await writeFrame(writeChar, proto.frameLatticeStart());
  await sleep(50);
  await writeFrame(writeChar, proto.frameSetEnergy(0x2e2e));
  await sleep(50);
  await writeFrame(writeChar, proto.frameSetDrawingMode(true));
  await sleep(50);

  console.log('Sending 40 stripe rows...');
  for (let row = 0; row < 40; row++) {
    const black = Math.floor(row / 4) % 2 === 0; // 4px thick stripes
    const rowData = buildStripeRow(black);
    await writeFrame(writeChar, proto.frameDrawBitmapRow(rowData));
  }

  console.log('Feeding paper + closing lattice...');
  await writeFrame(writeChar, proto.frameFeedPaper(60));
  await sleep(50);
  await writeFrame(writeChar, proto.frameLatticeEnd());

  console.log('Waiting for any final notifications...');
  await sleep(2000);

  await peripheral.disconnectAsync();
  console.log('Done.');
  process.exit(0);
});
