const fs = require("fs");
const { execFileSync } = require("child_process");

/**
 * Parse a WAV file header to locate the PCM format and 'data' chunk.
 * Supports 16-bit, 24-bit integer PCM (format 1) and 32-bit IEEE float PCM (format 3).
 */
function parseWavHeader(fd) {
  const headerBuf = Buffer.alloc(12);
  fs.readSync(fd, headerBuf, 0, 12, 0);
  if (headerBuf.toString("ascii", 0, 4) !== "RIFF" || headerBuf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Invalid WAV file: missing RIFF/WAVE header");
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  const chunkHeader = Buffer.alloc(8);
  while (fs.readSync(fd, chunkHeader, 0, 8, offset) === 8) {
    const chunkId = chunkHeader.toString("ascii", 0, 4);
    const chunkSize = chunkHeader.readUInt32LE(4);
    offset += 8;

    if (chunkId === "fmt ") {
      const fmtBuf = Buffer.alloc(Math.min(chunkSize, 16));
      fs.readSync(fd, fmtBuf, 0, fmtBuf.length, offset);
      audioFormat = fmtBuf.readUInt16LE(0);
      if (audioFormat !== 1 && audioFormat !== 3) {
        throw new Error(`Unsupported WAV format ${audioFormat}: only PCM (1) and IEEE Float (3) are supported`);
      }
      numChannels = fmtBuf.readUInt16LE(2);
      sampleRate = fmtBuf.readUInt32LE(4);
      bitsPerSample = fmtBuf.readUInt16LE(14);
      if (![16, 24, 32].includes(bitsPerSample)) {
        throw new Error(`Unsupported bit depth ${bitsPerSample}: only 16, 24, and 32-bit are supported`);
      }
    } else if (chunkId === "data") {
      dataOffset = offset;
      dataSize = chunkSize;
      break;
    }

    offset += chunkSize + (chunkSize % 2);
  }

  if (dataOffset === -1) {
    throw new Error("Invalid WAV file: missing data chunk");
  }

  return { audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize };
}

/**
 * Locate ffmpeg binary on macOS/Linux/Windows.
 */
function findFfmpeg() {
  const candidates = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"];
  for (const bin of candidates) {
    if (bin === "ffmpeg" || fs.existsSync(bin)) {
      return bin;
    }
  }
  throw new Error("FFmpeg not found. Install FFmpeg (e.g. `brew install ffmpeg`) to analyze non-WAV media.");
}

/**
 * Convert any media file (MP4, MOV, MP3, M4A, etc.) to a 16-bit mono 16kHz WAV using ffmpeg.
 */
function extractAudioToWav(inputPath, outWavPath) {
  const ffmpegBin = findFfmpeg();
  try {
    execFileSync(
      ffmpegBin,
      ["-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", outWavPath],
      { stdio: "ignore" }
    );
  } catch (err) {
    throw new Error(`FFmpeg failed to extract audio from "${inputPath}": ${err.message}`);
  }
  return outWavPath;
}

/**
 * Stream-analyze a WAV file (16/24/32-bit) and return speech segments + summary stats.
 * Uses constant memory regardless of audio duration (supports multi-hour files).
 */
function detectSpeechSegments(wavPath, options = {}) {
  const thresholdDb = options.thresholdDb ?? -40;
  const minSilenceMs = options.minSilenceMs ?? 400;
  const paddingMs = options.paddingMs ?? 100;

  const fd = fs.openSync(wavPath, "r");
  try {
    const { audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize } = parseWavHeader(fd);
    const bytesPerSample = bitsPerSample / 8;
    const bytesPerFrame = numChannels * bytesPerSample;
    const totalFrames = Math.floor(dataSize / bytesPerFrame);
    const durationSec = totalFrames / sampleRate;

    const windowMs = 20;
    const framesPerWindow = Math.max(1, Math.floor((sampleRate * windowMs) / 1000));
    const windowBytes = framesPerWindow * bytesPerFrame;
    const buffer = Buffer.alloc(windowBytes);

    const isSpeechWindow = [];
    let bytesReadTotal = 0;

    while (bytesReadTotal < dataSize) {
      const toRead = Math.min(windowBytes, dataSize - bytesReadTotal);
      const bytesRead = fs.readSync(fd, buffer, 0, toRead, dataOffset + bytesReadTotal);
      if (bytesRead <= 0) break;
      bytesReadTotal += bytesRead;

      const framesRead = Math.floor(bytesRead / bytesPerFrame);
      if (framesRead === 0) break;

      let sumSquares = 0;
      const sampleCount = framesRead * numChannels;
      for (let i = 0; i < sampleCount; i++) {
        const byteIdx = i * bytesPerSample;
        let sample = 0;
        if (bitsPerSample === 16) {
          sample = buffer.readInt16LE(byteIdx) / 32768;
        } else if (bitsPerSample === 24) {
          const val = (buffer[byteIdx] | (buffer[byteIdx + 1] << 8) | (buffer[byteIdx + 2] << 16));
          sample = ((val & 0x800000) ? val | ~0xffffff : val) / 8388608;
        } else if (bitsPerSample === 32) {
          sample = audioFormat === 3
            ? buffer.readFloatLE(byteIdx)
            : buffer.readInt32LE(byteIdx) / 2147483648;
        }
        sumSquares += sample * sample;
      }

      const rms = Math.sqrt(sumSquares / sampleCount);
      const db = rms > 0 ? 20 * Math.log10(rms) : -100;
      isSpeechWindow.push(db >= thresholdDb);
    }

    const minSilenceWindows = Math.max(1, Math.ceil(minSilenceMs / windowMs));
    const paddingSec = paddingMs / 1000;
    const windowSec = framesPerWindow / sampleRate;

    const rawSegments = [];
    let inSpeech = false;
    let segStart = 0;
    let silenceRun = 0;

    for (let i = 0; i < isSpeechWindow.length; i++) {
      if (isSpeechWindow[i]) {
        if (!inSpeech) {
          inSpeech = true;
          segStart = i * windowSec;
        }
        silenceRun = 0;
      } else if (inSpeech) {
        silenceRun++;
        if (silenceRun >= minSilenceWindows) {
          const segEnd = (i - silenceRun + 1) * windowSec;
          rawSegments.push({ start: segStart, end: segEnd });
          inSpeech = false;
          silenceRun = 0;
        }
      }
    }

    if (inSpeech) {
      rawSegments.push({ start: segStart, end: durationSec });
    }

    const merged = [];
    for (const seg of rawSegments) {
      const start = Math.max(0, seg.start - paddingSec);
      const end = Math.min(durationSec, seg.end + paddingSec);
      if (merged.length > 0 && start <= merged[merged.length - 1].end) {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, end);
      } else {
        merged.push({ start, end });
      }
    }

    const speechSec = merged.reduce((acc, s) => acc + (s.end - s.start), 0);
    const silenceSec = Math.max(0, durationSec - speechSec);
    const savedPercent = durationSec > 0 ? (silenceSec / durationSec) * 100 : 0;

    return { segments: merged, durationSec, speechSec, silenceSec, savedPercent };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { detectSpeechSegments, parseWavHeader, extractAudioToWav };
