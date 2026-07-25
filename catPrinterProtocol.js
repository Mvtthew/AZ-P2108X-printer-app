// "Cat printer" BLE protocol — used by GB01/GB02/GB03/YT01 clones, including the AZ-P2108X.
// Frame: [0x51, 0x78, CMD, 0x00, LEN_LO, LEN_HI, ...payload, CRC8(payload), 0xFF]

const CMD = {
  RETRACT_PAPER: 0xa0,
  FEED_PAPER: 0xa1,
  DRAW_BITMAP: 0xa2,
  GET_DEVICE_STATE: 0xa3,
  SET_QUALITY: 0xa4,
  LATTICE: 0xa6,
  GET_DEVICE_INFO: 0xa8,
  SET_ENERGY: 0xaf,
  SET_DRAWING_MODE: 0xbe,
};

const LATTICE_START = Buffer.from([
  0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c,
]);
const LATTICE_END = Buffer.from([
  0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17,
]);

function crc8(buffer) {
  const POLY = 0x07;
  let crc = 0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80 ? ((crc << 1) ^ POLY) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function buildFrame(cmd, payload = Buffer.alloc(0)) {
  const header = Buffer.from([
    0x51,
    0x78,
    cmd,
    0x00,
    payload.length & 0xff,
    (payload.length >> 8) & 0xff,
  ]);
  const crc = Buffer.from([crc8(payload)]);
  const footer = Buffer.from([0xff]);
  return Buffer.concat([header, payload, crc, footer]);
}

function frameGetDeviceState() {
  return buildFrame(CMD.GET_DEVICE_STATE, Buffer.from([0x00]));
}

function frameGetDeviceInfo() {
  return buildFrame(CMD.GET_DEVICE_INFO, Buffer.from([0x00]));
}

function frameSetQuality(level = 0x33) {
  return buildFrame(CMD.SET_QUALITY, Buffer.from([level]));
}

function frameSetEnergy(energy = 0x2e2e) {
  return buildFrame(CMD.SET_ENERGY, Buffer.from([energy & 0xff, (energy >> 8) & 0xff]));
}

function frameSetDrawingMode(imageMode = true) {
  return buildFrame(CMD.SET_DRAWING_MODE, Buffer.from([imageMode ? 0x00 : 0x01]));
}

function frameLatticeStart() {
  return buildFrame(CMD.LATTICE, LATTICE_START);
}

function frameLatticeEnd() {
  return buildFrame(CMD.LATTICE, LATTICE_END);
}

function frameFeedPaper(lines = 30) {
  return buildFrame(CMD.FEED_PAPER, Buffer.from([lines & 0xff, (lines >> 8) & 0xff]));
}

function frameRetractPaper(lines = 0) {
  return buildFrame(CMD.RETRACT_PAPER, Buffer.from([lines & 0xff, (lines >> 8) & 0xff]));
}

// One printable scanline: `rowBytes` is 1bpp packed data, MSB-first, 1 = black dot.
function frameDrawBitmapRow(rowBytes) {
  return buildFrame(CMD.DRAW_BITMAP, rowBytes);
}

module.exports = {
  CMD,
  crc8,
  buildFrame,
  frameGetDeviceState,
  frameGetDeviceInfo,
  frameSetQuality,
  frameSetEnergy,
  frameSetDrawingMode,
  frameLatticeStart,
  frameLatticeEnd,
  frameFeedPaper,
  frameRetractPaper,
  frameDrawBitmapRow,
};
