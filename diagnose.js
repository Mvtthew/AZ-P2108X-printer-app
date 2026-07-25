const noble = require('@stoprocent/noble');

const TARGET_ID = '8eb6f316d59441b8d5fa95d65a957ce9';
const SERVICE_UUID = 'ae30';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  // Subscribe to everything that can notify/indicate
  for (const c of characteristics) {
    if (c.properties.includes('notify') || c.properties.includes('indicate')) {
      c.on('data', (data) => {
        console.log(`[notify from ${c.uuid}] hex=${data.toString('hex')} ascii="${data.toString('ascii').replace(/[^\x20-\x7e]/g, '.')}"`);
      });
      try {
        await c.subscribeAsync();
        console.log(`Subscribed to ${c.uuid}`);
      } catch (err) {
        console.log(`Could not subscribe to ${c.uuid}: ${err.message}`);
      }
    }
  }

  // Read ae10 (read/write) if present
  if (byUuid['ae10']) {
    try {
      const val = await byUuid['ae10'].readAsync();
      console.log(`Read ae10: hex=${val.toString('hex')} ascii="${val.toString('ascii').replace(/[^\x20-\x7e]/g, '.')}"`);
    } catch (err) {
      console.log(`Could not read ae10: ${err.message}`);
    }
  }

  console.log('\nListening for 5 seconds for any spontaneous notifications...');
  await sleep(5000);

  // Try writing ESC/POS init + text to ae03 (the other write-without-response channel) and watch for notifications
  if (byUuid['ae03']) {
    console.log('\nTrying test write to ae03...');
    const data = Buffer.concat([
      Buffer.from([0x1b, 0x40]),
      Buffer.from('Test ae03\n', 'ascii'),
      Buffer.from([0x0a, 0x0a, 0x0a, 0x0a]),
    ]);
    for (let offset = 0; offset < data.length; offset += 20) {
      await byUuid['ae03'].writeAsync(data.subarray(offset, offset + 20), true);
      await sleep(20);
    }
  }

  console.log('Waiting 5 more seconds for any response...');
  await sleep(5000);

  await peripheral.disconnectAsync();
  process.exit(0);
});
