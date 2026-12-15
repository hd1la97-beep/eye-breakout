// 即時虹膜／眼神追蹤模組（基於 Google MediaPipe FaceLandmarker）
const VISION_ESM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/vision_bundle.mjs";
const VISION_WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task";

// MediaPipe 478 點位中的眼角與虹膜關鍵點
const EYE_A_CORNERS = [33, 133];
const EYE_B_CORNERS = [362, 263];
const IRIS_A_CENTER = 468;
const IRIS_A_RING = [469, 470, 471, 472];
const IRIS_B_CENTER = 473;
const IRIS_B_RING = [474, 475, 476, 477];

const EYE_A_CONTOUR = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_B_CONTOUR = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function projectIrisRatio(iris, corner1, corner2) {
  // 強制以較小 x 為左端點、較大 x 為右端點，讓方向一致且不受頭部傾斜影響
  const left = corner1.x <= corner2.x ? corner1 : corner2;
  const right = corner1.x <= corner2.x ? corner2 : corner1;
  const vx = right.x - left.x;
  const vy = right.y - left.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return 0.5;
  const t = ((iris.x - left.x) * vx + (iris.y - left.y) * vy) / lenSq;
  return clamp(t, 0, 1);
}

export class EyeTracker {
  constructor(videoEl, overlayCanvasEl) {
    this.video = videoEl;
    this.canvas = overlayCanvasEl;
    this.ctx = overlayCanvasEl.getContext("2d");

    this.faceLandmarker = null;
    this.filesetResolver = null;
    this.FaceLandmarkerClass = null;
    this.delegate = "GPU";
    this.stream = null;
    this.ready = false;
    this.lastVideoTime = -1;
    this.lastTimestampMs = 0;
    this._switchingToCpu = false;

    // 追蹤參數
    this.mode = "hybrid"; // 'hybrid' | 'iris' | 'blendshape'
    this.sensitivity = 1.35;
    this.smoothing = 0.28;
    this.invertX = false;

    // 校正參數（對應 rawSignal 的 左 / 中 / 右）
    this.calibration = {
      calibrated: false,
      left: -0.58,
      center: 0.0,
      right: 0.58,
    };

    // 狀態輸出
    this.faceDetected = false;
    this.isBlinking = false;
    this.rawSignal = 0; // -1 (左) ~ +1 (右)
    this.rawIrisRatio = 0.5;
    this.gazeX = 0.5; // 平滑後的正規化水平座標 [0, 1]
    this.lastValidGazeX = 0.5;
  }

  async init(onProgress) {
    // 1. 優先於點擊事件當下立刻請求前鏡頭權限（避免 iOS Safari 等待下載模型後手勢過期）
    if (onProgress) onProgress("正在請求前鏡頭權限...");
    await this.startCamera();

    if (onProgress) onProgress("正在載入 MediaPipe 虹膜追蹤引擎...");
    const visionModule = await import(VISION_ESM_URL);
    const { FilesetResolver, FaceLandmarker } = visionModule;
    this.FaceLandmarkerClass = FaceLandmarker;

    this.filesetResolver = await FilesetResolver.forVisionTasks(VISION_WASM_URL);

    if (onProgress) onProgress("正在下載臉部與虹膜模型（首次約需數秒）...");

    // iOS Safari 的 WebGL2 資源限制較嚴格，優先測試 GPU，失敗則自動降級至穩定的 CPU 模式
    await this._createLandmarker("GPU").catch(async () => {
      if (onProgress) onProgress("切換至高相容 CPU 模式中...");
      await this._createLandmarker("CPU");
    });

    this.ready = true;
  }

  async _createLandmarker(delegate) {
    if (this.faceLandmarker) {
      try {
        this.faceLandmarker.close();
      } catch {
        // ignore
      }
      this.faceLandmarker = null;
    }
    this.delegate = delegate;
    this.faceLandmarker = await this.FaceLandmarkerClass.createFromOptions(this.filesetResolver, {
      baseOptions: {
        modelAssetPath: FACE_MODEL_URL,
        delegate,
      },
      outputFaceBlendshapes: true,
      runningMode: "VIDEO",
      numFaces: 1,
    });
  }

  async startCamera() {
    if (this.stream && this.stream.active) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        "此瀏覽器環境無法存取相機。若使用 iPhone 請確認使用 Safari 開啟 HTTPS 網址。"
      );
    }

    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("webkit-playsinline", "");
    this.video.muted = true;

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });

    this.video.srcObject = this.stream;
    await new Promise((resolve) => {
      if (this.video.readyState >= 2) {
        resolve();
      } else {
        this.video.onloadedmetadata = () => resolve();
      }
    });
    await this.video.play();

    // 同步覆蓋畫布解析度
    this.canvas.width = this.video.videoWidth || 640;
    this.canvas.height = this.video.videoHeight || 480;
  }

  setCalibration(leftVal, centerVal, rightVal) {
    // 確保左右之間有足夠區分度，避免誤校導致除以零
    const spanL = Math.abs(centerVal - leftVal);
    const spanR = Math.abs(rightVal - centerVal);
    if (spanL < 0.04 || spanR < 0.04) {
      return false;
    }
    this.calibration = {
      calibrated: true,
      left: leftVal,
      center: centerVal,
      right: rightVal,
    };
    return true;
  }

  resetCalibration() {
    this.calibration = {
      calibrated: false,
      left: -0.58,
      center: 0.0,
      right: 0.58,
    };
  }

  update(nowMs) {
    if (!this.ready || !this.faceLandmarker || this.video.readyState < 2) {
      return this.getSnapshot();
    }

    if (this.video.currentTime === this.lastVideoTime) {
      return this.getSnapshot();
    }
    this.lastVideoTime = this.video.currentTime;

    if (this.video.videoWidth > 0 && this.canvas.width !== this.video.videoWidth) {
      this.canvas.width = this.video.videoWidth;
      this.canvas.height = this.video.videoHeight;
    }

    // 確保傳入 MediaPipe 的時間戳嚴格遞增（防止 Safari 拋錯）
    const ts = Math.max(Math.floor(nowMs), this.lastTimestampMs + 1);
    this.lastTimestampMs = ts;

    let results;
    try {
      results = this.faceLandmarker.detectForVideo(this.video, ts);
    } catch (err) {
      // 若 iOS GPU WebGL 推論於執行期失敗，自動切換至 CPU delegate
      if (this.delegate === "GPU" && !this._switchingToCpu) {
        this._switchingToCpu = true;
        this._createLandmarker("CPU")
          .catch(() => {})
          .finally(() => {
            this._switchingToCpu = false;
          });
      }
      return this.getSnapshot();
    }
    this._clearOverlay();

    if (!results.faceLandmarks || results.faceLandmarks.length === 0) {
      this.faceDetected = false;
      this.isBlinking = false;
      return this.getSnapshot();
    }

    const lm = results.faceLandmarks[0];
    this.faceDetected = true;

    // 1. 讀取 Blendshapes（眨眼防抖 + 眼神方向）
    let blinkLeft = 0;
    let blinkRight = 0;
    let lookInLeft = 0;
    let lookOutLeft = 0;
    let lookInRight = 0;
    let lookOutRight = 0;

    if (results.faceBlendshapes && results.faceBlendshapes.length > 0) {
      for (const cat of results.faceBlendshapes[0].categories) {
        switch (cat.categoryName) {
          case "eyeBlinkLeft":
            blinkLeft = cat.score;
            break;
          case "eyeBlinkRight":
            blinkRight = cat.score;
            break;
          case "eyeLookInLeft":
            lookInLeft = cat.score;
            break;
          case "eyeLookOutLeft":
            lookOutLeft = cat.score;
            break;
          case "eyeLookInRight":
            lookInRight = cat.score;
            break;
          case "eyeLookOutRight":
            lookOutRight = cat.score;
            break;
        }
      }
    }

    // 眨眼保護：當雙眼正在眨眼時暫時鎖住最後的有效視線，避免木板亂跳
    this.isBlinking = blinkLeft > 0.52 && blinkRight > 0.52;

    // 2. 動態配對兩顆虹膜中心（468 / 473）與對應眼角，避免任何點位方向誤差
    let irisSignal = 0;
    if (lm.length > 477) {
      const midA = {
        x: (lm[EYE_A_CORNERS[0]].x + lm[EYE_A_CORNERS[1]].x) * 0.5,
        y: (lm[EYE_A_CORNERS[0]].y + lm[EYE_A_CORNERS[1]].y) * 0.5,
      };
      const irisA = distSq(lm[IRIS_A_CENTER], midA) <= distSq(lm[IRIS_B_CENTER], midA)
        ? lm[IRIS_A_CENTER]
        : lm[IRIS_B_CENTER];
      const irisB = irisA === lm[IRIS_A_CENTER] ? lm[IRIS_B_CENTER] : lm[IRIS_A_CENTER];

      const ratioA = projectIrisRatio(irisA, lm[EYE_A_CORNERS[0]], lm[EYE_A_CORNERS[1]]);
      const ratioB = projectIrisRatio(irisB, lm[EYE_B_CORNERS[0]], lm[EYE_B_CORNERS[1]]);

      // 若單眼閉眼，採用張開的那隻眼
      let avgRatio = (ratioA + ratioB) * 0.5;
      if (blinkRight > 0.55 && blinkLeft <= 0.55) avgRatio = ratioB;
      else if (blinkLeft > 0.55 && blinkRight <= 0.55) avgRatio = ratioA;

      this.rawIrisRatio = avgRatio;
      // 未鏡像的鏡頭畫面中，使用者往螢幕右側看時 raw x 變小，故 (0.5 - avgRatio) > 0 代表向右看
      irisSignal = (0.5 - avgRatio) * 5.2;
    }

    // 3. MediaPipe 眼神 Blendshape 訊號：往右看為正，往左看為負
    const lookRightScore = (lookOutRight + lookInLeft) * 0.5;
    const lookLeftScore = (lookOutLeft + lookInRight) * 0.5;
    const blendSignal = lookRightScore - lookLeftScore;

    // 4. 依選定模式合成原始訊號
    let combinedRaw;
    if (this.mode === "iris") {
      combinedRaw = irisSignal;
    } else if (this.mode === "blendshape") {
      combinedRaw = blendSignal * 1.45;
    } else {
      combinedRaw = irisSignal * 0.55 + blendSignal * 0.72;
    }

    // 繪製即時虹膜追蹤視覺疊加層
    this._drawEyeOverlay(lm);

    if (!this.isBlinking) {
      this.rawSignal = combinedRaw;

      // 5. 依據 3 點校正（左／中／右分段線性映射）轉成 [0, 1] 螢幕水平目標
      const { left, center, right } = this.calibration;
      let centeredNorm = 0; // -1 ~ +1

      // 支援正向或反向校正（自動相容任何硬體鏡像）
      const rightSide = (right - center) >= 0 ? combinedRaw >= center : combinedRaw <= center;
      if (rightSide) {
        const denom = right - center;
        centeredNorm = Math.abs(denom) > 1e-4 ? (combinedRaw - center) / denom : 0;
      } else {
        const denom = center - left;
        centeredNorm = Math.abs(denom) > 1e-4 ? (combinedRaw - center) / denom : 0;
      }

      // 套用靈敏度與左右反轉
      centeredNorm *= this.sensitivity;
      if (this.invertX) centeredNorm = -centeredNorm;

      const targetX = clamp(0.5 + centeredNorm * 0.5, 0, 1);

      // 6. 速度自適應防抖濾波（微抖時超穩，快速轉眼接球時反應迅速）
      const delta = Math.abs(targetX - this.gazeX);
      const adaptiveAlpha =
        delta < 0.035
          ? this.smoothing * 0.42
          : delta > 0.14
            ? Math.min(0.85, this.smoothing * 2.1)
            : this.smoothing;

      this.gazeX = this.gazeX + (targetX - this.gazeX) * adaptiveAlpha;
      this.lastValidGazeX = this.gazeX;
    }

    return this.getSnapshot();
  }

  getSnapshot() {
    return {
      ready: this.ready,
      faceDetected: this.faceDetected,
      isBlinking: this.isBlinking,
      rawSignal: this.rawSignal,
      rawIrisRatio: this.rawIrisRatio,
      gazeX: this.gazeX,
    };
  }

  _clearOverlay() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  _drawEyeOverlay(lm) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.save();
    ctx.lineWidth = 1.6;

    // 畫眼眶輪廓
    const drawLoop = (indices, color) => {
      ctx.beginPath();
      indices.forEach((idx, i) => {
        const p = lm[idx];
        if (!p) return;
        const x = p.x * w;
        const y = p.y * h;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.strokeStyle = color;
      ctx.stroke();
    };

    const contourColor = this.isBlinking ? "rgba(245, 158, 11, 0.85)" : "rgba(56, 189, 248, 0.72)";
    drawLoop(EYE_A_CONTOUR, contourColor);
    drawLoop(EYE_B_CONTOUR, contourColor);

    // 畫虹膜外環與瞳孔中心點
    if (lm.length > 477) {
      const drawIris = (centerIdx, ringIndices) => {
        const c = lm[centerIdx];
        if (!c) return;
        let rSum = 0;
        ringIndices.forEach((ri) => {
          const rp = lm[ri];
          rSum += Math.hypot((rp.x - c.x) * w, (rp.y - c.y) * h);
        });
        const radius = Math.max(3, rSum / ringIndices.length);

        ctx.beginPath();
        ctx.arc(c.x * w, c.y * h, radius, 0, Math.PI * 2);
        ctx.strokeStyle = this.isBlinking ? "#f59e0b" : "#a855f7";
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(c.x * w, c.y * h, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = "#38bdf8";
        ctx.fill();
      };

      drawIris(IRIS_A_CENTER, IRIS_A_RING);
      drawIris(IRIS_B_CENTER, IRIS_B_RING);
    }

    ctx.restore();
  }
}
