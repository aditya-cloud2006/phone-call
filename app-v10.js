"use strict";

/*
  Private Call — default two-person room, call only

  How the room works:
  - There is one default room. Nobody creates a new link for every call.
  - Both people tap Join and enter the same secret code.
  - The secret code is hashed in the browser. The hash becomes the room's
    PeerJS address, so the plain secret code is never sent as the room name.
  - The first person to join waits in the room. The second person with the
    same code connects automatically and the call becomes active.
  - A third person is rejected while two people are already connected.

  Privacy rules in this code:
  - No account, contacts, database, recording, analytics, localStorage,
    sessionStorage, or call-history list.
  - The secret code is kept only in memory while you are in the room and is
    cleared from the input when you leave. It is never saved by the app.

  FINAL RELIABILITY STEP:
  The TURN entries below use Metered Open Relay's public demo credentials.
  They are shared and can be rate-limited. For the final private version,
  create your own free Metered account, generate TURN credentials, and
  replace the three TURN entries below with your own iceServers values.
*/
const ICE_SERVERS = [
  { urls: "stun:stun.relay.metered.ca:80" },
  {
    urls: "turn:global.relay.metered.ca:80",
    username: "ef4b7b7e937ff478ce832760",
    credential: "3pW6BxrYUUos+RZ8"
  },
  {
    urls: "turn:global.relay.metered.ca:80?transport=tcp",
    username: "ef4b7b7e937ff478ce832760",
    credential: "3pW6BxrYUUos+RZ8"
  },
  {
    urls: "turn:global.relay.metered.ca:443",
    username: "ef4b7b7e937ff478ce832760",
    credential: "3pW6BxrYUUos+RZ8"
  },
  {
    urls: "turns:global.relay.metered.ca:443?transport=tcp",
    username: "ef4b7b7e937ff478ce832760",
    credential: "3pW6BxrYUUos+RZ8"
  },
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  {
    urls: "turn:openrelay.metered.ca:80",
    username: "openrelayproject",
    credential: "openrelayproject"
  },
  {
    urls: "turn:openrelay.metered.ca:443",
    username: "openrelayproject",
    credential: "openrelayproject"
  },
  {
    urls: "turn:openrelay.metered.ca:443?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject"
  }
];

const CONNECT_TIMEOUT_MS = 30000;

const el = {};
[
  "installBtn", "remoteVideo", "localVideo", "placeholder",
  "placeholderTitle", "placeholderText", "statusPill", "timerPill",
  "qualityPill", "callControls", "micBtn", "speakerBtn", "switchBtn", "endBtn",
  "homePanel", "roomPanel", "roomPanelTitle", "roomPanelText",
  "videoModeBtn", "audioModeBtn", "secretCode", "joinBtn",
  "leaveBtn", "message"
].forEach((id) => { el[id] = document.getElementById(id); });

let mode = "video";
let peer = null;
let currentCall = null;
let localStream = null;
let roomPeerId = "";
let isHost = false;       // true = first person in the room, waiting
let inRoom = false;
let joining = false;
let userLeaving = false;
let streamReceived = false;
let micOn = true;
let speakerOn = true;
let camOn = true;
let facingMode = "user";
let callStartedAt = 0;
let timerId = null;
let statsId = null;
let connectTimeoutId = null;
let wakeLock = null;
let deferredInstallPrompt = null;

function setStatus(text) { el.statusPill.textContent = text; }

function setMessage(text = "", isError = false) {
  el.message.textContent = text;
  el.message.classList.toggle("error", Boolean(isError));
}

function setPlaceholder(title, text) {
  el.placeholderTitle.textContent = title;
  el.placeholderText.textContent = text;
  el.placeholder.hidden = false;
}

function setMode(nextMode) {
  mode = nextMode === "audio" ? "audio" : "video";
  el.videoModeBtn.classList.toggle("active", mode === "video");
  el.audioModeBtn.classList.toggle("active", mode === "audio");
  el.switchBtn.hidden = mode === "audio";
}

function setJoinBusy(busy) {
  joining = busy;
  el.joinBtn.disabled = busy;
  el.videoModeBtn.disabled = busy;
  el.audioModeBtn.disabled = busy;
  el.secretCode.disabled = busy;
}

async function roomIdFromSecretCode(secretCode) {
  const normalized = secretCode.trim().toLowerCase();
  const data = new TextEncoder().encode("private-call-room-v1:" + normalized);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return "pcall-room-" + hex.slice(0, 40);
}

async function getLocalMedia() {
  if (localStream && localStream.active) return localStream;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Camera and microphone need a secure HTTPS link. Please open this app from its live HTTPS address.");
  }

  const audio = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  };

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio,
      video: mode === "video" ? {
        facingMode,
        width: { ideal: 960 },
        height: { ideal: 540 },
        frameRate: { ideal: 24, max: 30 }
      } : false
    });
  } catch (error) {
    if (mode === "video" && error && (error.name === "NotFoundError" || error.name === "OverconstrainedError")) {
      localStream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
      setMode("audio");
      setMessage("No camera was found, so this became an audio call.");
    } else {
      throw error;
    }
  }

  micOn = true;
  camOn = localStream.getVideoTracks().length > 0;
  updateControlButtons();
  attachLocalVideo();
  watchMicInterruption();
  return localStream;
}

function attachLocalVideo() {
  el.localVideo.srcObject = localStream;
  el.localVideo.hidden = !(localStream && localStream.getVideoTracks().length) || !camOn;
  el.localVideo.classList.toggle("mirror", facingMode === "user");
}

function updateControlButtons() {
  el.micBtn.classList.toggle("off", !micOn);
  el.micBtn.setAttribute("aria-label", micOn ? "Mute microphone" : "Unmute microphone");
  el.speakerBtn.classList.toggle("off", !speakerOn);
  el.micBtn.querySelector("span").textContent = micOn ? "Mute" : "Unmute";
}

function friendlyMediaError(error) {
  if (!error) return "Something went wrong. Please try again.";
  if (error.name === "NotAllowedError" || error.name === "SecurityError") {
    return "Camera/microphone permission was blocked. Allow it in the browser site settings, then tap Join again.";
  }
  if (error.name === "NotFoundError") return "No microphone or camera was found on this device.";
  if (error.name === "NotReadableError") return "Your camera or microphone is busy in another app. Close that app and try again.";
  return error.message || "Could not join the room. Please try again.";
}

function newPeer(id) {
  if (typeof Peer === "undefined") {
    throw new Error("The calling library could not load. Check your internet and refresh the page.");
  }
  const options = { config: { iceServers: ICE_SERVERS }, debug: 0 };
  return id ? new Peer(id, options) : new Peer(options);
}

function showRoomWaiting() {
  inRoom = true;
  el.homePanel.hidden = true;
  el.roomPanel.hidden = false;
  el.callControls.hidden = false;
  el.roomPanelTitle.textContent = "You are in the room";
  el.roomPanelText.textContent =
    "Waiting for your partner to tap Join and enter the same secret code. Keep this page open — the call will start automatically.";
  setStatus("Waiting in room");
  setPlaceholder("Waiting for your partner", "You are inside the private room. As soon as your partner joins with the same secret code, you will both be active on the call.");
}

function showConnecting() {
  inRoom = true;
  el.homePanel.hidden = true;
  el.roomPanel.hidden = false;
  el.callControls.hidden = false;
  el.roomPanelTitle.textContent = "Joining the room…";
  el.roomPanelText.textContent = "Your partner is already in the room. Connecting your call now.";
  setStatus("Connecting…");
  setPlaceholder("Connecting…", "Your partner is in the room. Making your private call active.");
}

/*
  Try to become the first person in the room by claiming the room address.
  If that address is already taken, the partner is already waiting inside,
  so join as the second person and call them.
*/
function enterRoom() {
  let settled = false;
  isHost = true;
  peer = newPeer(roomPeerId);

  peer.on("open", () => {
    if (settled || userLeaving) return;
    settled = true;
    setJoinBusy(false);
    showRoomWaiting();
  });

  peer.on("call", (incomingCall) => {
    // Strictly two people: reject anyone else while a call is active.
    if (currentCall) {
      try { incomingCall.close(); } catch (_) {}
      return;
    }
    incomingCall.answer(localStream);
    setupCall(incomingCall);
  });

  peer.on("disconnected", () => {
    if (userLeaving || !peer || peer.destroyed) return;
    setStatus("Reconnecting…");
    try { peer.reconnect(); } catch (_) {}
  });

  peer.on("error", (error) => {
    if (userLeaving) return;
    const type = error && error.type;
    if (type === "unavailable-id" && !settled) {
      // Partner is already in the room. Join as the second person.
      settled = true;
      try { peer.destroy(); } catch (_) {}
      peer = null;
      joinAsSecondPerson();
    } else if (!settled) {
      settled = true;
      failAndReset("Could not enter the room. Check your internet and tap Join again.");
    }
  });
}

function joinAsSecondPerson() {
  isHost = false;
  showConnecting();
  peer = newPeer();

  peer.on("open", () => {
    if (userLeaving) return;
    setJoinBusy(false);
    const outgoingCall = peer.call(roomPeerId, localStream, { metadata: { mode } });
    if (!outgoingCall) {
      failAndReset("Could not connect to the room. Please tap Join again.");
      return;
    }
    setupCall(outgoingCall);
    connectTimeoutId = window.setTimeout(() => {
      if (!streamReceived && !userLeaving) {
        failAndReset("The room did not answer. The room may already be full, or your partner just left. Tap Join to try again.");
      }
    }, CONNECT_TIMEOUT_MS);
  });

  peer.on("disconnected", () => {
    if (userLeaving || !peer || peer.destroyed) return;
    setStatus("Reconnecting…");
    try { peer.reconnect(); } catch (_) {}
  });

  peer.on("error", (error) => {
    if (userLeaving) return;
    const type = error && error.type;
    if (type === "peer-unavailable") {
      // Partner left at the same moment. Take the room and wait instead.
      try { peer.destroy(); } catch (_) {}
      peer = null;
      window.setTimeout(() => { if (!userLeaving) enterRoom(); }, 600);
    } else if (!streamReceived) {
      failAndReset("Could not connect to the room. Check your internet and tap Join again.");
    }
  });
}

async function joinRoom() {
  if (inRoom || joining) return;
  const secretCode = el.secretCode.value.trim();
  if (secretCode.length < 4) {
    setMessage("Apna secret code dalo, phir Join room dabao.", true);
    el.secretCode.focus();
    return;
  }

  userLeaving = false;
  setJoinBusy(true);
  setMessage("");
  setStatus("Starting camera…");

  try {
    await getLocalMedia();
    roomPeerId = await roomIdFromSecretCode(secretCode);
    enterRoom();
  } catch (error) {
    failAndReset(friendlyMediaError(error));
  }
}

function setupCall(call) {
  currentCall = call;
  streamReceived = false;
  setStatus("Connecting…");
  setPlaceholder("Connecting…", "Making a private connection between your two devices.");

  call.on("stream", (remoteStream) => {
    streamReceived = true;
    window.clearTimeout(connectTimeoutId);
    el.remoteVideo.srcObject = remoteStream;
    const hasVideo = remoteStream.getVideoTracks().length > 0;
    el.placeholder.hidden = hasVideo;
    if (!hasVideo) {
      setPlaceholder("Audio call active", "Your partner's camera is off or this is an audio call.");
    }
    el.homePanel.hidden = true;
    el.roomPanel.hidden = false;
    el.callControls.hidden = false;
    el.roomPanelTitle.textContent = "Call active";
    el.roomPanelText.textContent = "You are both in the private room. Tap Leave when you want to exit the room.";
    setStatus("Call active");
    setMessage("");
    startCallClock();
    tuneSenders();
    watchConnection();
    requestWakeLock();
  });

  call.on("close", () => {
    if (userLeaving) return;
    if (!streamReceived) {
      if (isHost) {
        // Someone tried to join and went away before connecting. Keep waiting.
        currentCall = null;
        showRoomWaiting();
      } else {
        failAndReset("Room already full hai, ya partner ne room chhod diya. Thodi der baad Join karke phir try karo.");
      }
      return;
    }
    partnerLeft();
  });

  call.on("error", (error) => {
    if (!userLeaving && streamReceived) {
      setMessage((error && error.message) || "Call connection error.", true);
    }
  });
}

function resetCallOnly() {
  window.clearTimeout(connectTimeoutId);
  window.clearInterval(timerId);
  window.clearInterval(statsId);
  connectTimeoutId = timerId = statsId = null;
  callStartedAt = 0;
  streamReceived = false;
  if (currentCall) {
    try { currentCall.close(); } catch (_) {}
    currentCall = null;
  }
  el.remoteVideo.srcObject = null;
  el.timerPill.hidden = true;
  el.qualityPill.hidden = true;
}

function partnerLeft() {
  resetCallOnly();
  setMessage("Partner ne room chhod diya. Tum room me hi ho — partner dobara Join karega to call phir active ho jayegi.");
  if (isHost) {
    // First person stays in the room and waits for the partner to rejoin.
    showRoomWaiting();
  } else {
    // Partner was the room holder. Take the room and wait for them.
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
    window.setTimeout(() => { if (!userLeaving) enterRoom(); }, 600);
  }
}

function peerConnection() {
  return currentCall && currentCall.peerConnection ? currentCall.peerConnection : null;
}

function watchConnection() {
  const pc = peerConnection();
  if (!pc || pc.__privateCallWatched) return;
  pc.__privateCallWatched = true;
  pc.addEventListener("iceconnectionstatechange", () => {
    if (userLeaving) return;
    const state = pc.iceConnectionState;
    if (state === "connected" || state === "completed") {
      setStatus("Call active");
      setMessage("");
    } else if (state === "disconnected") {
      setStatus("Reconnecting…");
      setMessage("Network changed or became weak. Trying to reconnect…");
    } else if (state === "failed") {
      setStatus("Connection failed");
      setMessage("This network blocked the direct call and the relay could not connect. Try Wi-Fi/mobile data, or add your own TURN credentials for the final version.", true);
    }
  });
}

async function tuneSenders() {
  const pc = peerConnection();
  if (!pc || !pc.getSenders) return;
  for (const sender of pc.getSenders()) {
    if (!sender.track || !sender.getParameters || !sender.setParameters) continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      if (sender.track.kind === "video") {
        params.encodings[0].maxBitrate = 900000;
        params.degradationPreference = "maintain-framerate";
      } else if (sender.track.kind === "audio") {
        params.encodings[0].maxBitrate = 48000;
      }
      await sender.setParameters(params);
    } catch (_) {
      // Some browsers limit sender tuning; the call still works without it.
    }
  }
}

function startCallClock() {
  if (callStartedAt) return;
  callStartedAt = Date.now();
  el.timerPill.hidden = false;
  el.qualityPill.hidden = false;

  const tick = () => {
    const seconds = Math.floor((Date.now() - callStartedAt) / 1000);
    const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
    const ss = String(seconds % 60).padStart(2, "0");
    el.timerPill.textContent = `${mm}:${ss}`;
  };
  tick();
  timerId = window.setInterval(tick, 1000);
  updateQuality();
  statsId = window.setInterval(updateQuality, 3000);
}

async function updateQuality() {
  const pc = peerConnection();
  if (!pc || !pc.getStats) return;
  try {
    const stats = await pc.getStats();
    let pair = null;
    let localCandidate = null;
    stats.forEach((report) => {
      if (report.type === "candidate-pair" && (report.nominated || report.state === "succeeded")) pair = report;
    });
    if (pair && pair.localCandidateId) localCandidate = stats.get(pair.localCandidateId);

    const rttMs = pair && typeof pair.currentRoundTripTime === "number"
      ? Math.round(pair.currentRoundTripTime * 1000)
      : null;
    const route = localCandidate && localCandidate.candidateType === "relay" ? "Relay" : "Direct";

    if (rttMs === null) {
      el.qualityPill.textContent = `${route} connection`;
    } else if (rttMs <= 180) {
      el.qualityPill.textContent = `Good · ${route} · ${rttMs} ms`;
    } else if (rttMs <= 400) {
      el.qualityPill.textContent = `Okay · ${route} · ${rttMs} ms`;
    } else {
      el.qualityPill.textContent = `Weak network · ${rttMs} ms`;
    }
  } catch (_) {
    el.qualityPill.textContent = "Connected";
  }
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
  } catch (_) { /* optional */ }
}

function cleanupAll() {
  resetCallOnly();
  if (peer) {
    try { peer.destroy(); } catch (_) {}
    peer = null;
  }
  if (localStream) {
    localStream.getTracks().forEach((track) => track.stop());
    localStream = null;
  }
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  roomPeerId = "";
  isHost = false;
  inRoom = false;
  el.remoteVideo.srcObject = null;
  el.localVideo.srcObject = null;
  el.localVideo.hidden = true;
  el.callControls.hidden = true;
  el.roomPanel.hidden = true;
  el.homePanel.hidden = false;
  el.secretCode.value = "";
  el.secretCode.type = "password";
  setJoinBusy(false);
}

let micHoldTimer = null;
let holdCutting = false;

function playTinn() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.22].forEach((delay) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.2);
    });
  } catch (_) {}
}

function watchMicInterruption() {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  if (!track || track.__holdWatched) return;
  track.__holdWatched = true;
  track.addEventListener("mute", () => {
    if (!currentCall || !streamReceived || holdCutting) return;
    window.clearTimeout(micHoldTimer);
    micHoldTimer = window.setTimeout(() => {
      if (!currentCall || holdCutting) return;
      holdCutting = true;
      playTinn();
      if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
      setStatus("Call hold");
      setPlaceholder("Call hold", "Doosri call aa gayi hai, isliye ye call cut rahi hai.");
      setMessage("Call hold — doosri call ki wajah se call cut gayi.");
      window.setTimeout(() => {
        holdCutting = false;
        leaveRoom("Call hold — doosri call ki wajah se call cut gayi. Dobara Join karke baat kar sakte ho.");
      }, 1000);
    }, 1200);
  });
  track.addEventListener("unmute", () => window.clearTimeout(micHoldTimer));
}

function leaveRoom(message = "Tum room se bahar aa gaye. Koi history save nahi hui.") {
  userLeaving = true;
  cleanupAll();
  setStatus("Not joined");
  setPlaceholder("Your private room", "No link to create. Just join with your secret code.");
  setMessage(message);
  window.setTimeout(() => { userLeaving = false; }, 300);
}

function failAndReset(message) {
  userLeaving = true;
  cleanupAll();
  setStatus("Not joined");
  setPlaceholder("Your private room", "No link to create. Just join with your secret code.");
  setMessage(message, true);
  window.setTimeout(() => { userLeaving = false; }, 300);
}

el.videoModeBtn.addEventListener("click", () => setMode("video"));
el.audioModeBtn.addEventListener("click", () => setMode("audio"));
el.joinBtn.addEventListener("click", joinRoom);
el.secretCode.addEventListener("keydown", (event) => {
  if (event.key === "Enter") joinRoom();
});
el.leaveBtn.addEventListener("click", () => leaveRoom());
el.endBtn.addEventListener("click", () => leaveRoom());

let micPressTimer = null;
let micLongPressed = false;
el.micBtn.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  micLongPressed = false;
  el.micBtn.classList.add("pressing");
  window.clearTimeout(micPressTimer);
  micPressTimer = window.setTimeout(() => {
    micLongPressed = true;
    el.micBtn.classList.remove("pressing");
    if (!localStream) return;
    micOn = !micOn;
    localStream.getAudioTracks().forEach((track) => { track.enabled = micOn; });
    updateControlButtons();
    if (navigator.vibrate) navigator.vibrate(50);
    setMessage(micOn ? "Mic on" : "Mic mute");
  }, 700);
});
["pointerup", "pointerleave", "pointercancel"].forEach((name) => {
  el.micBtn.addEventListener(name, () => {
    window.clearTimeout(micPressTimer);
    el.micBtn.classList.remove("pressing");
    if (name === "pointerup" && !micLongPressed) {
      setMessage("Mute karne ke liye button ko dabaye rakho.");
    }
  });
});
el.micBtn.addEventListener("contextmenu", (event) => event.preventDefault());

el.speakerBtn.addEventListener("click", async () => {
  speakerOn = !speakerOn;
  el.remoteVideo.volume = speakerOn ? 1 : 0.25;
  try {
    if (el.remoteVideo.setSinkId && navigator.mediaDevices.enumerateDevices) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outs = devices.filter((d) => d.kind === "audiooutput");
      const wanted = outs.find((d) => speakerOn ? /speaker/i.test(d.label) : /earpiece|receiver/i.test(d.label));
      if (wanted) await el.remoteVideo.setSinkId(wanted.deviceId);
    }
  } catch (_) {}
  updateControlButtons();
  setMessage(speakerOn ? "Speaker on" : "Speaker off");
});

el.switchBtn.addEventListener("click", async () => {
  if (!localStream || mode === "audio") return;
  const oldTrack = localStream.getVideoTracks()[0];
  if (!oldTrack) return;
  const nextFacing = facingMode === "user" ? "environment" : "user";
  try {
    const nextStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { exact: nextFacing },
        width: { ideal: 960 },
        height: { ideal: 540 },
        frameRate: { ideal: 24, max: 30 }
      }
    });
    const nextTrack = nextStream.getVideoTracks()[0];
    nextTrack.enabled = camOn;

    const pc = peerConnection();
    if (pc) {
      const sender = pc.getSenders().find((item) => item.track && item.track.kind === "video");
      if (sender) await sender.replaceTrack(nextTrack);
    }
    localStream.removeTrack(oldTrack);
    oldTrack.stop();
    localStream.addTrack(nextTrack);
    facingMode = nextFacing;
    attachLocalVideo();
  } catch (_) {
    setMessage("The other camera could not be opened on this device.", true);
  }
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  el.installBtn.hidden = false;
});

el.installBtn.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice.catch(() => null);
  deferredInstallPrompt = null;
  el.installBtn.hidden = true;
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && callStartedAt) requestWakeLock();
});

window.addEventListener("beforeunload", () => {
  if (currentCall) { try { currentCall.close(); } catch (_) {} }
  if (peer) { try { peer.destroy(); } catch (_) {} }
  if (localStream) localStream.getTracks().forEach((track) => track.stop());
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js?v=10").catch(() => {
      // The call still works online if service-worker registration is blocked.
    });
  });
}

// Installed PWA: ask camera + mic permission as soon as the app opens,
// so joining a call later has no permission delay or surprise.
(async () => {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
  if (!standalone || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  try {
    if (navigator.permissions && navigator.permissions.query) {
      const cam = await navigator.permissions.query({ name: "camera" }).catch(() => null);
      const mic = await navigator.permissions.query({ name: "microphone" }).catch(() => null);
      if (cam && mic && cam.state === "granted" && mic.state === "granted") return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch (_) {
    // Permission can still be given later from the Join screen.
  }
})();

// ---- Color Sort front page ----
(function () {
  const COLORS = [
    ["pink", "linear-gradient(180deg,#ff9ec7,#ff5da2)"],
    ["blue", "linear-gradient(180deg,#8fd8ff,#3aa7e8)"],
    ["green", "linear-gradient(180deg,#a8ec9a,#4fbf5a)"],
    ["purple", "linear-gradient(180deg,#d3a6ff,#9b5de5)"],
    ["yellow", "linear-gradient(180deg,#ffe58a,#ffb703)"],
    ["orange", "linear-gradient(180deg,#ffc08a,#fb8500)"],
    ["teal", "linear-gradient(180deg,#8ff0dd,#12b5a5)"]
  ];
  const $ = (id) => document.getElementById(id);
  const grid = $("tubeGrid"), msg = $("gameMsg");
  let tubes = [], selected = -1, history = [], moves = 0, level = 8, coins = 64;
  let audioCtx = null;

  function sound(freq) {
    if (!$("soundToggle").checked) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = freq; o.type = "sine";
      g.gain.setValueAtTime(0.12, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
      o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.2);
    } catch (e) {}
  }
  function buzz(ms) { if ($("vibrationToggle").checked && navigator.vibrate) navigator.vibrate(ms); }
  function colorCount() { const d = $("difficultySelect").value; return d === "easy" ? 4 : d === "hard" ? 7 : 5; }

  function newGame() {
    const n = colorCount();
    let layers = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) layers.push(i);
    for (let i = layers.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [layers[i], layers[k]] = [layers[k], layers[i]]; }
    tubes = [];
    for (let i = 0; i < n; i++) tubes.push(layers.slice(i * 4, i * 4 + 4));
    tubes.push([], []);
    selected = -1; history = []; moves = 0;
    msg.textContent = "Tap a tube, then tap another tube to pour.";
    render();
  }
  function render(hintPair) {
    grid.innerHTML = "";
    tubes.forEach((tube, i) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "tube" + (i === selected ? " selected" : "") + (hintPair && hintPair.includes(i) ? " hint" : "");
      b.setAttribute("aria-label", "Tube " + (i + 1));
      tube.forEach((c) => { const d = document.createElement("div"); d.className = "layer"; d.style.background = COLORS[c][1]; b.appendChild(d); });
      b.addEventListener("click", () => tapTube(i));
      grid.appendChild(b);
    });
    $("levelNum").textContent = level;
    $("coinCount").textContent = coins;
    const done = tubes.filter((t) => t.length === 4 && t.every((c) => c === t[0])).length;
    $("levelFill").style.width = Math.round((done / colorCount()) * 100) + "%";
  }
  function topRun(tube) {
    if (!tube.length) return 0;
    const top = tube[tube.length - 1]; let n = 0;
    for (let i = tube.length - 1; i >= 0 && tube[i] === top; i--) n++;
    return n;
  }
  function canPour(from, to) {
    if (from === to || !tubes[from].length || tubes[to].length >= 4) return false;
    if (tubes[from].length === 4 && tubes[from].every((c) => c === tubes[from][0])) return false;
    return !tubes[to].length || tubes[to][tubes[to].length - 1] === tubes[from][tubes[from].length - 1];
  }
  function tapTube(i) {
    if (selected === -1) {
      if (!tubes[i].length) return;
      selected = i; sound(520); render(); return;
    }
    if (selected === i) { selected = -1; render(); return; }
    if (!canPour(selected, i)) { selected = tubes[i].length ? i : -1; buzz(40); msg.textContent = "That color cannot go there. Try another tube."; render(); return; }
    history.push(JSON.stringify(tubes));
    const amount = Math.min(topRun(tubes[selected]), 4 - tubes[i].length);
    for (let k = 0; k < amount; k++) tubes[i].push(tubes[selected].pop());
    selected = -1; moves++; sound(760); buzz(15);
    msg.textContent = "Moves: " + moves;
    render(); checkWin();
  }
  function checkWin() {
    const won = tubes.every((t) => !t.length || (t.length === 4 && t.every((c) => c === t[0])));
    if (!won) return;
    coins += 20; level++; sound(980); buzz([60, 40, 60]);
    msg.textContent = "Level complete! You earned 20 coins.";
    setTimeout(newGame, 1600);
  }
  $("undoBtn").addEventListener("click", () => { if (history.length) { tubes = JSON.parse(history.pop()); selected = -1; render(); } });
  $("restartBtn").addEventListener("click", newGame);
  $("playBtn").addEventListener("click", () => { sound(660); newGame(); });
  $("hintBtn").addEventListener("click", () => {
    for (let f = 0; f < tubes.length; f++) for (let t = 0; t < tubes.length; t++) {
      if (canPour(f, t) && tubes[t].length) { render([f, t]); msg.textContent = "Hint: pour tube " + (f + 1) + " into tube " + (t + 1) + "."; return; }
    }
    for (let f = 0; f < tubes.length; f++) for (let t = 0; t < tubes.length; t++) {
      if (canPour(f, t)) { render([f, t]); msg.textContent = "Hint: pour tube " + (f + 1) + " into the empty tube."; return; }
    }
    msg.textContent = "No moves left. Tap Restart for a new game.";
  });
  $("settingsBtn").addEventListener("click", () => { $("settingsModal").hidden = false; });
  $("closeSettingsBtn").addEventListener("click", () => { $("settingsModal").hidden = true; });
  $("settingsModal").addEventListener("click", (e) => { if (e.target === $("settingsModal")) $("settingsModal").hidden = true; });
  $("difficultySelect").addEventListener("change", newGame);
  $("newGameBtn").addEventListener("click", () => { $("settingsModal").hidden = true; newGame(); });
  $("sendFeedbackBtn").addEventListener("click", () => {
    if (!$("feedbackInput").value.trim()) return;
    $("feedbackInput").value = ""; $("feedbackThanks").hidden = false; sound(880);
  });
  $("backToGameBtn").addEventListener("click", () => {
    $("callHeader").hidden = true; $("callMain").hidden = true; $("gameScreen").hidden = false;
    window.scrollTo(0, 0);
  });

  const UNLOCK_HASH = "311ba2ed6a5b4105fbfdb0a8b745d22fe1b3ecc0efff5c6b9f7ce12351533558";
  $("feedbackInput").addEventListener("input", async (e) => {
    const value = e.target.value.trim();
    if (value.length < 4) return;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== UNLOCK_HASH) return;
    e.target.value = ""; $("feedbackThanks").hidden = true; $("settingsModal").hidden = true;
    $("gameScreen").hidden = true; $("callHeader").hidden = false; $("callMain").hidden = false;
    el.secretCode.value = value;
    window.scrollTo(0, 0);
  });
  const installBtn = $("gameInstallBtn");
  if (window.matchMedia("(display-mode: standalone)").matches) installBtn.textContent = "App installed";
  installBtn.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => null);
      deferredInstallPrompt = null;
      installBtn.textContent = "App installed";
    } else {
      msg.textContent = "Chrome menu (three dots) me 'Install app' ya 'Add to Home screen' dabao.";
    }
  });
  newGame();
})();
