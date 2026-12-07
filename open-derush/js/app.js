const csInterface = new CSInterface();

const trackSelectEl = document.getElementById("trackSelect");
const thresholdEl = document.getElementById("threshold");
const minSilenceEl = document.getElementById("minSilence");
const paddingEl = document.getElementById("padding");
const backupSeqEl = document.getElementById("backupSeq");
const previewBtn = document.getElementById("previewBtn");
const applyBtn = document.getElementById("applyBtn");
const diagBtn = document.getElementById("diagBtn");
const previewBox = document.getElementById("previewBox");
const previewSummary = document.getElementById("previewSummary");
const previewList = document.getElementById("previewList");
const statusEl = document.getElementById("status");
const debugLogEl = document.getElementById("debugLog");

let os, path, fs, detectSpeechSegments, extractAudioToWav;
let nodeLoadError = null;
let pendingAnalysis = null;

function logDebug(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  debugLogEl.textContent += `[${ts}] ${msg}\n`;
  debugLogEl.scrollTop = debugLogEl.scrollHeight;
}

function setStatus(msg) {
  statusEl.textContent = msg;
  logDebug(`STATUS: ${msg}`);
}

try {
  const nodeRequire = window.cep_node ? window.cep_node.require : require;
  os = nodeRequire("os");
  path = nodeRequire("path");
  fs = nodeRequire("fs");

  let extDir = typeof __dirname !== "undefined" ? __dirname : "";
  if (!extDir || !fs.existsSync(path.join(extDir, "js", "silenceDetector.js"))) {
    const sysExt = csInterface.getSystemPath("extension");
    if (sysExt) extDir = sysExt.replace(/^file:\/\//, "");
  }

  const detectorPath = path.join(extDir, "js", "silenceDetector.js");
  const detector = nodeRequire(detectorPath);
  detectSpeechSegments = detector.detectSpeechSegments;
  extractAudioToWav = detector.extractAudioToWav;
  logDebug(`Node modules loaded from: ${detectorPath}`);
} catch (err) {
  nodeLoadError = err.message;
  setStatus(`Node/Module load error: ${err.message}`);
}

thresholdEl.addEventListener("input", () => {
  document.getElementById("thresholdVal").textContent = `${thresholdEl.value} dB`;
});
minSilenceEl.addEventListener("input", () => {
  document.getElementById("minSilenceVal").textContent = `${minSilenceEl.value} ms`;
});
paddingEl.addEventListener("input", () => {
  document.getElementById("paddingVal").textContent = `${paddingEl.value} ms`;
});

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

diagBtn.addEventListener("click", () => {
  logDebug("Click: Test Premiere Connection");
  setStatus("Pinging Premiere Pro ExtendScript...");
  csInterface.evalScript("openDerush_ping()", (res) => {
    logDebug(`openDerush_ping() -> ${res}`);
    setStatus(`Premiere response: ${res}`);
  });
});

previewBtn.addEventListener("click", () => {
  logDebug("Click: Analyze & Preview");
  if (nodeLoadError) {
    setStatus(`Cannot analyze: ${nodeLoadError}`);
    return;
  }

  previewBtn.disabled = true;
  applyBtn.disabled = true;
  pendingAnalysis = null;
  setStatus("Inspecting active sequence...");

  const trackIndex = Number(trackSelectEl.value);
  logDebug(`evalScript: openDerush_prepare(${trackIndex})`);
  csInterface.evalScript(`openDerush_prepare(${trackIndex})`, (res) => {
    logDebug(`openDerush_prepare -> ${res}`);
    let info;
    try {
      info = JSON.parse(res);
    } catch (e) {
      setStatus(`Error from Premiere Pro: ${res}`);
      previewBtn.disabled = false;
      return;
    }

    if (info.error) {
      setStatus(info.error);
      previewBtn.disabled = false;
      return;
    }

    let wavPath = info.mediaPath;
    let tempWav = null;

    try {
      if (!wavPath.toLowerCase().endsWith(".wav")) {
        setStatus("Extracting audio via ffmpeg...");
        tempWav = path.join(os.tmpdir(), `openderush_${Date.now()}.wav`);
        extractAudioToWav(wavPath, tempWav);
        wavPath = tempWav;
      }

      setStatus("Analyzing audio for silences...");
      const result = detectSpeechSegments(wavPath, {
        thresholdDb: Number(thresholdEl.value),
        minSilenceMs: Number(minSilenceEl.value),
        paddingMs: Number(paddingEl.value),
      });

      if (result.segments.length === 0) {
        setStatus("No speech detected above threshold.");
        previewBtn.disabled = false;
        return;
      }

      pendingAnalysis = {
        segments: result.segments,
        clipStartSec: info.clipStartSec,
        inPointSec: info.inPointSec,
      };

      previewSummary.textContent =
        `${result.segments.length} speech segments | ` +
        `Duration: ${formatTime(result.durationSec)} | ` +
        `Silence removed: ${result.savedPercent.toFixed(1)}%`;

      previewList.innerHTML = "";
      result.segments.slice(0, 50).forEach((seg, idx) => {
        const li = document.createElement("li");
        li.textContent = `#${idx + 1}: ${formatTime(seg.start)} → ${formatTime(seg.end)}`;
        previewList.appendChild(li);
      });
      if (result.segments.length > 50) {
        const li = document.createElement("li");
        li.textContent = `...and ${result.segments.length - 50} more segments`;
        previewList.appendChild(li);
      }

      previewBox.classList.remove("hidden");
      applyBtn.disabled = false;
      setStatus("Preview ready. Click 'Apply Cuts' to edit the timeline.");
    } catch (err) {
      setStatus(`Analysis error: ${err.message}`);
    } finally {
      if (tempWav && fs.existsSync(tempWav)) {
        try { fs.unlinkSync(tempWav); } catch (_) {}
      }
      previewBtn.disabled = false;
    }
  });
});

applyBtn.addEventListener("click", () => {
  logDebug("Click: Apply Cuts");
  if (!pendingAnalysis) return;
  applyBtn.disabled = true;
  previewBtn.disabled = true;
  setStatus("Applying cuts to Premiere Pro sequence...");

  const payload = JSON.stringify({
    segments: pendingAnalysis.segments,
    clipStartSec: pendingAnalysis.clipStartSec,
    inPointSec: pendingAnalysis.inPointSec,
    duplicateSeq: backupSeqEl.checked,
  });

  logDebug(`evalScript: openDerush_applyCuts(${pendingAnalysis.segments.length} segments)`);
  csInterface.evalScript(`openDerush_applyCuts(${JSON.stringify(payload)})`, (applyRes) => {
    logDebug(`openDerush_applyCuts -> ${applyRes}`);
    setStatus(applyRes || "Done!");
    previewBtn.disabled = false;
  });
});
