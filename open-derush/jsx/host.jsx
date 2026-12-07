/**
 * Open-Derush ExtendScript host for Adobe Premiere Pro.
 * Supports multi-track selection, sequence duplication, and undo-friendly razor cuts.
 * No artificial duration limits.
 */

function openDerush_ping() {
  var seqName = (app.project && app.project.activeSequence) ? app.project.activeSequence.name : "None";
  var tracks = (app.project && app.project.activeSequence && app.project.activeSequence.audioTracks)
    ? app.project.activeSequence.audioTracks.numTracks
    : 0;
  return JSON.stringify({
    ok: true,
    appVersion: app.version || "unknown",
    sequenceName: seqName,
    audioTracks: tracks
  });
}

function openDerush_prepare(trackIndex) {
  if (!app.project || !app.project.activeSequence) {
    return JSON.stringify({ error: "No active sequence found." });
  }

  var seq = app.project.activeSequence;
  var targetClip = null;

  if (trackIndex >= 0 && seq.audioTracks && trackIndex < seq.audioTracks.numTracks) {
    var track = seq.audioTracks[trackIndex];
    if (track.clips && track.clips.numItems > 0) {
      targetClip = track.clips[0];
    }
  } else {
    var selection = seq.getSelection();
    if (selection && selection.length > 0) {
      targetClip = selection[0];
    }
  }

  if (!targetClip) {
    return JSON.stringify({ error: "No clip found on selected track or timeline selection." });
  }

  var projectItem = targetClip.projectItem;
  if (!projectItem) {
    return JSON.stringify({ error: "Selected clip has no linked project item." });
  }

  var mediaPath = projectItem.getMediaPath();
  if (!mediaPath) {
    return JSON.stringify({ error: "Could not resolve media file path for selected clip." });
  }

  return JSON.stringify({
    mediaPath: mediaPath,
    clipStartSec: targetClip.start.seconds,
    inPointSec: targetClip.inPoint.seconds
  });
}

function openDerush_secondsToTimecode(sec, fps) {
  if (sec < 0) sec = 0;
  var totalFrames = Math.round(sec * fps);
  var frames = totalFrames % Math.round(fps);
  var totalSeconds = Math.floor(totalFrames / Math.round(fps));
  var s = totalSeconds % 60;
  var m = Math.floor(totalSeconds / 60) % 60;
  var h = Math.floor(totalSeconds / 3600);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return pad(h) + ":" + pad(m) + ":" + pad(s) + ":" + pad(frames);
}

function openDerush_countClips(seq) {
  var total = 0;
  if (seq.videoTracks) {
    for (var v = 0; v < seq.videoTracks.numTracks; v++) {
      total += seq.videoTracks[v].clips.numItems;
    }
  }
  if (seq.audioTracks) {
    for (var a = 0; a < seq.audioTracks.numTracks; a++) {
      total += seq.audioTracks[a].clips.numItems;
    }
  }
  return total;
}

function openDerush_isClipInSpeech(clipStart, clipEnd, segments, offset) {
  var mid = (clipStart + clipEnd) / 2;
  for (var i = 0; i < segments.length; i++) {
    var sStart = segments[i].start + offset;
    var sEnd = segments[i].end + offset;
    if (mid >= sStart && mid <= sEnd) {
      return true;
    }
  }
  return false;
}

function openDerush_applyCuts(payloadJson) {
  var data = JSON.parse(payloadJson);
  var seq = app.project.activeSequence;
  if (!seq) return "Error: No active sequence.";

  if (data.duplicateSeq) {
    seq.clone();
    seq = app.project.activeSequence;
  }

  var segments = data.segments;
  var offset = data.clipStartSec - data.inPointSec;
  var ticksPerSec = 254016000000;
  var timebaseTicks = Number(seq.timebase) || 10584000000;
  var fps = ticksPerSec / timebaseTicks;

  app.enableQE();
  var qeSeq = qe.project.getActiveSequence();
  if (!qeSeq) return "Error: QE sequence unavailable.";

  var clipsBefore = openDerush_countClips(seq);
  var cutsAttempted = 0;
  var cutsFailed = 0;
  var errors = [];

  for (var i = 0; i < segments.length; i++) {
    var startSec = segments[i].start + offset;
    var endSec = segments[i].end + offset;
    var pts = [startSec, endSec];
    for (var p = 0; p < pts.length; p++) {
      if (pts[p] <= 0) continue;
      cutsAttempted++;
      var tc = openDerush_secondsToTimecode(pts[p], fps);
      try {
        if (typeof qeSeq.razor === "function") {
          qeSeq.razor(tc);
        } else {
          for (var vt = 0; vt < qeSeq.numVideoTracks; vt++) {
            qeSeq.getVideoTrackAt(vt).razor(tc);
          }
          for (var at = 0; at < qeSeq.numAudioTracks; at++) {
            qeSeq.getAudioTrackAt(at).razor(tc);
          }
        }
      } catch (e) {
        cutsFailed++;
        if (errors.length < 3) errors.push(tc + ": " + e.message);
      }
    }
  }

  // Ripple-delete silent clips on V1 and A1 (iterate backwards so indices stay valid)
  var deletedCount = 0;
  var targetTracks = [];
  if (seq.videoTracks && seq.videoTracks.numTracks > 0) targetTracks.push(seq.videoTracks[0]);
  if (seq.audioTracks && seq.audioTracks.numTracks > 0) targetTracks.push(seq.audioTracks[0]);

  for (var t = 0; t < targetTracks.length; t++) {
    var track = targetTracks[t];
    for (var c = track.clips.numItems - 1; c >= 0; c--) {
      var clip = track.clips[c];
      if (!openDerush_isClipInSpeech(clip.start.seconds, clip.end.seconds, segments, offset)) {
        try {
          clip.remove(true, true); // inRipple=true, inAlignToVideo=true
          deletedCount++;
        } catch (delErr) {
          if (errors.length < 3) errors.push("remove: " + delErr.message);
        }
      }
    }
  }

  var clipsAfter = openDerush_countClips(seq);

  return (
    "Segments: " + segments.length +
    " | Cuts: " + cutsAttempted +
    " | Ripple-deleted: " + deletedCount + " silent clips" +
    " | Clips before/after: " + clipsBefore + "/" + clipsAfter +
    (cutsFailed > 0 ? " | Failed cuts: " + cutsFailed + " (" + errors.join("; ") + ")" : "")
  );
}
