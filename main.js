import { EyeTracker } from "./eyeTracker.js";
import { BrickBreakerGame } from "./game.js";
import { SoundEngine } from "./audio.js";

// DOM 元素參考
const gameCanvas = document.getElementById("gameCanvas");
const webcamVideo = document.getElementById("webcamVideo");
const eyeOverlayCanvas = document.getElementById("eyeOverlayCanvas");

const levelDisplay = document.getElementById("levelDisplay");
const scoreDisplay = document.getElementById("scoreDisplay");
const livesDisplay = document.getElementById("livesDisplay");
const gazeIndicator = document.getElementById("gazeIndicator");

const startOverlay = document.getElementById("startOverlay");
const calibOverlay = document.getElementById("calibOverlay");
const endOverlay = document.getElementById("endOverlay");

const btnStartCamera = document.getElementById("btnStartCamera");
const btnCalibrate = document.getElementById("btnCalibrate");
const btnSkipCalib = document.getElementById("btnSkipCalib");
const btnRestart = document.getElementById("btnRestart");
const btnRecalibrateEnd = document.getElementById("btnRecalibrateEnd");
const btnSound = document.getElementById("btnSound");
const btnSettings = document.getElementById("btnSettings");

const statusText = document.getElementById("statusText");
const trackingBadge = document.getElementById("trackingBadge");
const blinkNotice = document.getElementById("blinkNotice");
const telemetryGaze = document.getElementById("telemetryGaze");
const telemetryIris = document.getElementById("telemetryIris");
const telemetryMode = document.getElementById("telemetryMode");

const calibTarget = document.getElementById("calibTarget");
const calibTitle = document.getElementById("calibTitle");
const calibDesc = document.getElementById("calibDesc");
const calibProgressFill = document.getElementById("calibProgressFill");

const endTitle = document.getElementById("endTitle");
const endSubtitle = document.getElementById("endSubtitle");

const settingsCard = document.getElementById("settingsCard");
const modeSelect = document.getElementById("modeSelect");
const sensitivityRange = document.getElementById("sensitivityRange");
const sensitivityVal = document.getElementById("sensitivityVal");
const smoothingRange = document.getElementById("smoothingRange");
const smoothingVal = document.getElementById("smoothingVal");
const speedSelect = document.getElementById("speedSelect");
const invertToggle = document.getElementById("invertToggle");

// 核心模組初始化
const sound = new SoundEngine();
const tracker = new EyeTracker(webcamVideo, eyeOverlayCanvas);
const game = new BrickBreakerGame(gameCanvas, sound, {
  onHudUpdate: ({ level, score, lives }) => {
    levelDisplay.textContent = String(level);
    scoreDisplay.textContent = String(score);
    livesDisplay.textContent = lives > 0 ? "♥".repeat(lives) : "—";
  },
  onGameOver: ({ score, level, won }) => {
    endTitle.textContent = won ? "🎉 恭喜全關卡制霸！" : "遊戲結束";
    endSubtitle.textContent = won
      ? `你純靠眼神打通了全部 ${level} 關！最終分數：${score}`
      : `止步於第 ${level} 關，最終分數：${score}`;
    endOverlay.classList.add("visible");
  },
});

// 3 點校正狀態機
const CALIB_STEPS = [
  { key: "left", title: "眼神校正 (1/3) — 請看向最左方光點", xPct: 10, yPct: 50 },
  { key: "center", title: "眼神校正 (2/3) — 請看向正中央光點", xPct: 50, yPct: 50 },
  { key: "right", title: "眼神校正 (3/3) — 請看向最右方光點", xPct: 90, yPct: 50 },
];

const calibState = {
  active: false,
  stepIndex: 0,
  stepElapsed: 0,
  samples: [],
  results: {},
  wasGameRunning: false,
};

const SETTLE_SEC = 0.65;
const SAMPLE_SEC = 1.05;

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  // 去掉頭尾 15% 極端雜訊再取中位數
  const cut = Math.floor(sorted.length * 0.15);
  const trimmed = sorted.slice(cut, sorted.length - cut);
  const list = trimmed.length ? trimmed : sorted;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) * 0.5;
}

function startCalibration(resumeExistingGame = false) {
  if (!tracker.ready) return;
  calibState.active = true;
  calibState.stepIndex = 0;
  calibState.stepElapsed = 0;
  calibState.samples = [];
  calibState.results = {};
  calibState.wasGameRunning = resumeExistingGame;

  if (resumeExistingGame) {
    game.setPaused(true);
  }

  endOverlay.classList.remove("visible");
  calibOverlay.classList.add("visible");
  applyCalibStepUI();
}

function applyCalibStepUI() {
  const step = CALIB_STEPS[calibState.stepIndex];
  calibTitle.textContent = step.title;
  calibDesc.textContent = "保持頭部盡量不動，雙眼盯住閃爍光點，系統會自動採樣鎖定";
  calibTarget.style.left = `${step.xPct}%`;
  calibTarget.style.top = `${step.yPct}%`;
  calibProgressFill.style.width = "0%";
}

function finishCalibration(cancelled = false) {
  calibState.active = false;
  calibOverlay.classList.remove("visible");

  if (!cancelled) {
    const ok = tracker.setCalibration(
      calibState.results.left,
      calibState.results.center,
      calibState.results.right
    );
    if (!ok) {
      tracker.resetCalibration();
    }
  }

  if (calibState.wasGameRunning) {
    game.setPaused(false);
  } else {
    game.startNewGame();
  }
}

function updateCalibration(dt, snap) {
  if (!calibState.active) return;

  if (!snap.faceDetected) {
    calibDesc.textContent = "⚠️ 偵測不到臉部，請對準鏡頭並保持光線充足";
    return;
  }

  calibState.stepElapsed += dt;
  const totalDur = SETTLE_SEC + SAMPLE_SEC;
  const pct = Math.min(100, (calibState.stepElapsed / totalDur) * 100);
  calibProgressFill.style.width = `${pct.toFixed(1)}%`;

  if (calibState.stepElapsed < SETTLE_SEC) {
    calibDesc.textContent = "請將視線移到光點上...";
    return;
  }

  calibDesc.textContent = "正在採樣虹膜位置，請持續注視光點...";
  if (!snap.isBlinking) {
    calibState.samples.push(snap.rawSignal);
  }

  if (calibState.stepElapsed >= totalDur) {
    const step = CALIB_STEPS[calibState.stepIndex];
    calibState.results[step.key] = median(calibState.samples);
    sound.playCalibTick();

    calibState.stepIndex += 1;
    calibState.stepElapsed = 0;
    calibState.samples = [];

    if (calibState.stepIndex >= CALIB_STEPS.length) {
      finishCalibration(false);
    } else {
      applyCalibStepUI();
    }
  }
}

// 啟動相機與模型
btnStartCamera.addEventListener("click", async () => {
  sound.unlock();
  btnStartCamera.disabled = true;
  statusText.textContent = "初始化中...";

  try {
    await tracker.init((msg) => {
      statusText.textContent = msg;
    });

    startOverlay.classList.remove("visible");
    btnCalibrate.disabled = false;
    statusText.textContent = "虹膜追蹤已啟動！";

    // 首次啟動直接引導快速 3 點眼神校正，確保精準好玩
    startCalibration(false);
  } catch (err) {
    console.error(err);
    statusText.textContent = `啟動失敗：${err.message || err}`;
    btnStartCamera.disabled = false;
  }
});

btnCalibrate.addEventListener("click", () => {
  sound.unlock();
  const canResume = game.state === "PLAYING" || game.state === "READY";
  startCalibration(canResume);
});

btnSkipCalib.addEventListener("click", () => {
  finishCalibration(true);
});

btnRestart.addEventListener("click", () => {
  sound.unlock();
  endOverlay.classList.remove("visible");
  game.startNewGame();
});

btnRecalibrateEnd.addEventListener("click", () => {
  sound.unlock();
  startCalibration(false);
});

btnSound.addEventListener("click", () => {
  sound.unlock();
  sound.setEnabled(!sound.enabled);
  btnSound.textContent = sound.enabled ? "🔊" : "🔇";
});

btnSettings.addEventListener("click", () => {
  settingsCard.classList.toggle("collapsed-mobile");
});

// 參數控制綁定
modeSelect.addEventListener("change", () => {
  tracker.mode = modeSelect.value;
  const labels = {
    hybrid: "融合模式",
    iris: "純虹膜",
    blendshape: "純眼神",
  };
  telemetryMode.textContent = labels[tracker.mode] || tracker.mode;
});

sensitivityRange.addEventListener("input", () => {
  const val = parseFloat(sensitivityRange.value);
  tracker.sensitivity = val;
  sensitivityVal.textContent = `${val.toFixed(2)}x`;
});

smoothingRange.addEventListener("input", () => {
  const val = parseFloat(smoothingRange.value);
  tracker.smoothing = val;
  smoothingVal.textContent = val.toFixed(2);
});

speedSelect.addEventListener("change", () => {
  game.setSpeedPreset(speedSelect.value);
});

invertToggle.addEventListener("change", () => {
  tracker.invertX = invertToggle.checked;
});

// 主遊戲與追蹤迴圈
let lastFrameTime = performance.now();

function tick(now) {
  const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
  lastFrameTime = now;

  // 1. 更新虹膜追蹤
  const snap = tracker.update(now);

  // 2. 更新 UI 監視資訊
  if (snap.ready) {
    if (snap.faceDetected) {
      trackingBadge.textContent = "追蹤中";
      trackingBadge.className = "badge badge-ok";
    } else {
      trackingBadge.textContent = "未偵測到臉部";
      trackingBadge.className = "badge badge-warn";
    }
    blinkNotice.classList.toggle("active", snap.faceDetected && snap.isBlinking);
    telemetryGaze.textContent = snap.gazeX.toFixed(2);
    telemetryIris.textContent = snap.faceDetected ? snap.rawIrisRatio.toFixed(2) : "--";
    gazeIndicator.style.left = `${(snap.gazeX * 100).toFixed(1)}%`;
  }

  // 3. 校正或將眼神座標送入敲磚塊木板
  if (calibState.active) {
    updateCalibration(dt, snap);
  } else if (snap.ready) {
    game.setEyeGaze(snap.gazeX, snap.faceDetected);
  }

  // 4. 更新物理與繪製遊戲畫面
  game.update(dt);
  game.render();

  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);
