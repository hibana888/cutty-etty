const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { detectSpeechSegments } = require("../js/silenceDetector");

function writeSyntheticWav(filePath, durationSec, sampleRate, speechRanges) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const totalFrames = durationSec * sampleRate;
  const dataSize = totalFrames * numChannels * (bitsPerSample / 8);

  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * numChannels * 2, 28);
  header.writeUInt16LE(numChannels * 2, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  const fd = fs.openSync(filePath, "w");
  fs.writeSync(fd, header);

  const chunkFrames = sampleRate;
  const speechChunk = Buffer.alloc(chunkFrames * 2);
  for (let i = 0; i < chunkFrames; i++) {
    speechChunk.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000), i * 2);
  }
  const silenceChunk = Buffer.alloc(chunkFrames * 2);

  for (let sec = 0; sec < durationSec; sec++) {
    const isSpeech = speechRanges.some(([s, e]) => sec >= s && sec < e);
    fs.writeSync(fd, isSpeech ? speechChunk : silenceChunk);
  }
  fs.closeSync(fd);
}

const durations = [
  { label: "150s (2.5m)", sec: 150, ranges: [[10, 25], [60, 80], [125, 145]] },
  { label: "300s (5m)", sec: 300, ranges: [[10, 30], [120, 150], [260, 290]] },
  { label: "900s (15m)", sec: 900, ranges: [[20, 60], [400, 460], [820, 880]] },
  { label: "1800s (30m)", sec: 1800, ranges: [[30, 90], [800, 900], [1650, 1750]] },
];

for (const d of durations) {
  const tmpWav = path.join(__dirname, `test_${d.sec}s.wav`);
  try {
    writeSyntheticWav(tmpWav, d.sec, 16000, d.ranges);
    const t0 = Date.now();
    const result = detectSpeechSegments(tmpWav, {
      thresholdDb: -40,
      minSilenceMs: 400,
      paddingMs: 100,
    });
    const elapsedMs = Date.now() - t0;

    assert.strictEqual(result.durationSec, d.sec);
    assert.strictEqual(result.segments.length, d.ranges.length);
    console.log(`PASS [${d.label}]: ${result.segments.length} segments, ${result.savedPercent.toFixed(1)}% silence removed, analyzed in ${elapsedMs}ms`);
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
  }
}
