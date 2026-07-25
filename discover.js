const noble = require('@stoprocent/noble');

const TARGET_NAME_HINT = process.argv[2] || null; // optional: pass a partial name to filter, e.g. `node discover.js AZ`

noble.on('stateChange', async (state) => {
  if (state === 'poweredOn') {
    console.log('Bluetooth powered on. Scanning for peripherals...');
    console.log('(Put your printer in pairing/advertising mode now if it has one.)\n');
    await noble.startScanningAsync([], true); // allowDuplicates=true so we see RSSI update, but we dedupe below
  } else {
    console.log('Bluetooth state:', state, '- stopping scan.');
    await noble.stopScanningAsync();
  }
});

const seen = new Set();

noble.on('discover', async (peripheral) => {
  const { id, address, advertisement, rssi } = peripheral;
  const name = advertisement.localName || '(unnamed)';

  if (seen.has(id)) return;
  seen.add(id);

  console.log(`Found: "${name}" | id=${id} | address=${address || 'n/a'} | rssi=${rssi}`);

  if (TARGET_NAME_HINT && !name.toLowerCase().includes(TARGET_NAME_HINT.toLowerCase())) {
    return;
  }

  if (!TARGET_NAME_HINT) return; // just listing; user re-runs with a name filter to inspect

  console.log(`\n--> Matches filter "${TARGET_NAME_HINT}". Connecting to inspect services...\n`);
  await noble.stopScanningAsync();

  try {
    await peripheral.connectAsync();
    const { services, characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync();

    for (const service of services) {
      console.log(`Service: ${service.uuid}`);
      const chars = characteristics.filter((c) => c._serviceUuid === service.uuid);
      for (const char of chars) {
        console.log(`  Characteristic: ${char.uuid}  properties=[${char.properties.join(', ')}]`);
      }
    }

    console.log('\nLook for a characteristic with "write" or "writeWithoutResponse" in its properties — that is almost certainly the print data channel.');
    await peripheral.disconnectAsync();
  } catch (err) {
    console.error('Error inspecting peripheral:', err.message);
  }

  process.exit(0);
});

process.on('SIGINT', async () => {
  await noble.stopScanningAsync();
  process.exit(0);
});
