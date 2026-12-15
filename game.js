// 物理敲磚塊遊戲核心引擎（完全由眼神／虹膜水平座標驅動木板）

const WALL = 12;

const ROW_THEMES = [
  { fill: "#f43f5e", glow: "rgba(244, 63, 94, 0.55)", points: 60 },
  { fill: "#fb923c", glow: "rgba(251, 146, 60, 0.55)", points: 50 },
  { fill: "#facc15", glow: "rgba(250, 204, 21, 0.5)", points: 40 },
  { fill: "#34d399", glow: "rgba(52, 211, 153, 0.5)", points: 30 },
  { fill: "#38bdf8", glow: "rgba(56, 189, 248, 0.55)", points: 20 },
  { fill: "#a855f7", glow: "rgba(168, 85, 247, 0.55)", points: 10 },
];

const SPEED_PRESETS = {
  slow: 330,
  normal: 430,
  fast: 540,
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class BrickBreakerGame {
  constructor(canvas, soundEngine, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.sound = soundEngine;
    this.callbacks = callbacks;

    this.width = canvas.width;
    this.height = canvas.height;

    // 遊戲狀態：'IDLE' | 'READY' | 'PLAYING' | 'PAUSED' | 'GAMEOVER' | 'WIN'
    this.state = "IDLE";
    this.level = 1;
    this.score = 0;
    this.lives = 3;
    this.combo = 0;
    this.speedPreset = "normal";

    // 木板（只能左右移動，且僅由眼神控制）
    this.paddle = {
      width: 146,
      height: 16,
      x: (this.width - 146) / 2,
      y: this.height - 46,
      vx: 0,
      targetX: (this.width - 146) / 2,
    };

    // 球體
    this.ball = {
      radius: 9,
      x: this.width / 2,
      y: this.paddle.y - 9,
      vx: 0,
      vy: 0,
      speed: SPEED_PRESETS.normal,
      trail: [],
    };

    // 發球偵測：球停在木板上時，木板經眼神移動超過門檻即往斜上方發射
    this.readyElapsed = 0;
    this.readyAnchorX = null;
    this.launchThresholdPx = 38;
    this.faceTracked = false;

    // 磚塊與粒子特效
    this.bricks = [];
    this.particles = [];
    this.floatingTexts = [];

    this._buildLevel(1);
    this._syncHud();
  }

  setSpeedPreset(preset) {
    if (!SPEED_PRESETS[preset]) return;
    this.speedPreset = preset;
    const targetSpeed = this._getLevelSpeed();
    this.ball.speed = targetSpeed;

    // 若球正在飛行中，平滑調整球速並保持現行方向
    if (this.state === "PLAYING") {
      const curMag = Math.hypot(this.ball.vx, this.ball.vy);
      if (curMag > 1e-4) {
        this.ball.vx = (this.ball.vx / curMag) * targetSpeed;
        this.ball.vy = (this.ball.vy / curMag) * targetSpeed;
      }
    }
  }

  _getLevelSpeed() {
    const base = SPEED_PRESETS[this.speedPreset] || SPEED_PRESETS.normal;
    // 每提升一關微幅加速，保有挑戰性
    return base + (this.level - 1) * 28;
  }

  startNewGame() {
    this.level = 1;
    this.score = 0;
    this.lives = 3;
    this.combo = 0;
    this.particles = [];
    this.floatingTexts = [];
    this._buildLevel(this.level);
    this._resetBallOnPaddle();
    this.state = "READY";
    this._syncHud();
  }

  setPaused(paused) {
    if (paused && (this.state === "PLAYING" || this.state === "READY")) {
      this._stateBeforePause = this.state;
      this.state = "PAUSED";
    } else if (!paused && this.state === "PAUSED") {
      this.state = this._stateBeforePause || "READY";
      if (this.state === "READY") {
        this.readyElapsed = 0;
        this.readyAnchorX = null;
      }
    }
  }

  // 唯一控制木板的方法：輸入來自 EyeTracker 的正規化視線座標 gazeX ∈ [0, 1]
  setEyeGaze(gazeX, faceDetected) {
    this.faceTracked = faceDetected;
    if (!faceDetected) return;

    const minX = WALL + 4;
    const maxX = this.width - WALL - 4 - this.paddle.width;
    const mapped = minX + clamp(gazeX, 0, 1) * (maxX - minX);
    this.paddle.targetX = clamp(mapped, minX, maxX);
  }

  _buildLevel(levelNum) {
    this.bricks = [];
    const cols = 10;
    const rows = Math.min(6 + (levelNum - 1), 8);
    const padX = WALL + 18;
    const topOffset = WALL + 46;
    const gap = 8;
    const totalW = this.width - padX * 2;
    const brickW = (totalW - gap * (cols - 1)) / cols;
    const brickH = 24;

    for (let r = 0; r < rows; r++) {
      const theme = ROW_THEMES[r % ROW_THEMES.length];
      for (let c = 0; c < cols; c++) {
        // 第 2 關以後加入些許對稱鏤空變化，讓每層更有層次感
        if (levelNum === 2 && r === 2 && (c === 4 || c === 5)) continue;
        if (levelNum >= 3 && (r + c) % 5 === 0 && r > 0 && r < rows - 1) continue;

        this.bricks.push({
          x: padX + c * (brickW + gap),
          y: topOffset + r * (brickH + gap),
          w: brickW,
          h: brickH,
          fill: theme.fill,
          glow: theme.glow,
          points: theme.points,
          alive: true,
        });
      }
    }
  }

  _resetBallOnPaddle() {
    this.combo = 0;
    this.ball.speed = this._getLevelSpeed();
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.ball.trail = [];
    this.ball.x = this.paddle.x + this.paddle.width * 0.5;
    this.ball.y = this.paddle.y - this.ball.radius - 0.5;
    this.readyElapsed = 0;
    this.readyAnchorX = null;
  }

  _launchBall(directionSign) {
    // 一開始木板移動後，球往斜上方移動（約 34°~40° 斜角）
    const sign = directionSign >= 0 ? 1 : -1;
    const angleFromVertical = (36 * Math.PI) / 180;
    const speed = this._getLevelSpeed();
    this.ball.speed = speed;
    this.ball.vx = Math.sin(angleFromVertical) * speed * sign;
    this.ball.vy = -Math.cos(angleFromVertical) * speed;
    this.state = "PLAYING";
    this.sound.playLaunch();
  }

  update(dtSec) {
    const dt = Math.min(dtSec, 0.05);

    // 1. 更新木板水平位移（跟隨眼神目標，平順且無延遲感）
    const prevPaddleX = this.paddle.x;
    if (this.state === "READY" || this.state === "PLAYING") {
      const followRate = 1 - Math.exp(-18 * dt);
      this.paddle.x += (this.paddle.targetX - this.paddle.x) * followRate;
      const minX = WALL + 4;
      const maxX = this.width - WALL - 4 - this.paddle.width;
      this.paddle.x = clamp(this.paddle.x, minX, maxX);
    }
    this.paddle.vx = dt > 1e-5 ? (this.paddle.x - prevPaddleX) / dt : 0;

    // 2. READY 狀態：球停在木板上，隨木板左右移動；木板移動達門檻後向斜上方發射
    if (this.state === "READY") {
      this.ball.x = this.paddle.x + this.paddle.width * 0.5;
      this.ball.y = this.paddle.y - this.ball.radius - 0.5;

      if (this.faceTracked) {
        this.readyElapsed += dt;
        // 短暫 0.45 秒穩定後記錄起點，避免剛開局臉部鎖定瞬間誤發球
        if (this.readyElapsed >= 0.45) {
          if (this.readyAnchorX === null) {
            this.readyAnchorX = this.paddle.x;
          } else {
            const moved = this.paddle.x - this.readyAnchorX;
            if (Math.abs(moved) >= this.launchThresholdPx) {
              this._launchBall(moved >= 0 ? 1 : -1);
            }
          }
        }
      }
    }

    // 3. PLAYING 狀態：子步進物理更新與精確反彈
    if (this.state === "PLAYING") {
      this._stepBallPhysics(dt);
    }

    // 4. 更新粒子與浮動分數特效
    this._updateEffects(dt);
  }

  _stepBallPhysics(dt) {
    const speed = Math.hypot(this.ball.vx, this.ball.vy);
    const maxStepDist = this.ball.radius * 0.45;
    const steps = Math.max(1, Math.ceil((speed * dt) / maxStepDist));
    const subDt = dt / steps;

    for (let s = 0; s < steps; s++) {
      this.ball.x += this.ball.vx * subDt;
      this.ball.y += this.ball.vy * subDt;

      // (A) 空間左右牆壁與天花板物理反彈
      if (this.ball.x - this.ball.radius < WALL) {
        this.ball.x = WALL + this.ball.radius;
        this.ball.vx = Math.abs(this.ball.vx);
        this.sound.playWall();
      } else if (this.ball.x + this.ball.radius > this.width - WALL) {
        this.ball.x = this.width - WALL - this.ball.radius;
        this.ball.vx = -Math.abs(this.ball.vx);
        this.sound.playWall();
      }

      if (this.ball.y - this.ball.radius < WALL) {
        this.ball.y = WALL + this.ball.radius;
        this.ball.vy = Math.abs(this.ball.vy);
        this.sound.playWall();
      }

      // (B) 掉落至底部空間外 → 扣命
      if (this.ball.y - this.ball.radius > this.height + 12) {
        this._handleBallLost();
        return;
      }

      // (C) 碰撞底部木板（依反射定律 + 擊中點與木板速度影響反彈角度）
      if (this.ball.vy > 0 && this._checkPaddleCollision()) {
        this.combo = 0;
        this.sound.playPaddle();
      }

      // (D) 碰撞上方多層磚塊（依表面法線精準反彈，被碰到的磚塊消失）
      if (this._checkBrickCollision()) {
        if (this.bricks.every((b) => !b.alive)) {
          this._handleLevelClear();
          return;
        }
      }
    }

    // 紀錄球體尾跡
    this.ball.trail.push({ x: this.ball.x, y: this.ball.y });
    if (this.ball.trail.length > 14) {
      this.ball.trail.shift();
    }
  }

  _checkPaddleCollision() {
    const p = this.paddle;
    const b = this.ball;

    const closestX = clamp(b.x, p.x, p.x + p.width);
    const closestY = clamp(b.y, p.y, p.y + p.height);
    const dx = b.x - closestX;
    const dy = b.y - closestY;
    const distSq = dx * dx + dy * dy;

    if (distSq > b.radius * b.radius) return false;

    // 推離木板避免黏連
    b.y = p.y - b.radius - 0.2;

    // 依擊中木板相對位置決定反射角度（最大 ±58°），並混入少許木板橫移慣性
    const hitOffset = clamp((b.x - (p.x + p.width * 0.5)) / (p.width * 0.5), -1, 1);
    const paddleSpin = clamp(this.paddle.vx / 900, -0.25, 0.25);
    const combinedOffset = clamp(hitOffset * 0.88 + paddleSpin, -0.96, 0.96);

    const maxBounceAngle = (58 * Math.PI) / 180;
    const bounceAngle = combinedOffset * maxBounceAngle;

    b.vx = Math.sin(bounceAngle) * b.speed;
    b.vy = -Math.cos(bounceAngle) * b.speed;

    this._spawnParticles(b.x, p.y, "#38bdf8", 8);
    return true;
  }

  _checkBrickCollision() {
    const b = this.ball;

    for (let i = 0; i < this.bricks.length; i++) {
      const brick = this.bricks[i];
      if (!brick.alive) continue;

      const closestX = clamp(b.x, brick.x, brick.x + brick.w);
      const closestY = clamp(b.y, brick.y, brick.y + brick.h);
      const dx = b.x - closestX;
      const dy = b.y - closestY;
      const distSq = dx * dx + dy * dy;

      if (distSq > b.radius * b.radius) continue;

      // 計算碰撞法線向量 (nx, ny)
      let nx = 0;
      let ny = 0;
      const dist = Math.sqrt(distSq);

      if (dist > 1e-5) {
        nx = dx / dist;
        ny = dy / dist;
        const penetration = b.radius - dist + 0.05;
        b.x += nx * penetration;
        b.y += ny * penetration;
      } else {
        // 球心恰好落入矩形內時，沿最小穿透軸推出
        const overlapLeft = Math.abs(b.x - brick.x);
        const overlapRight = Math.abs(brick.x + brick.w - b.x);
        const overlapTop = Math.abs(b.y - brick.y);
        const overlapBottom = Math.abs(brick.y + brick.h - b.y);
        const minOverlap = Math.min(overlapLeft, overlapRight, overlapTop, overlapBottom);
        if (minOverlap === overlapLeft) nx = -1;
        else if (minOverlap === overlapRight) nx = 1;
        else if (minOverlap === overlapTop) ny = -1;
        else ny = 1;
      }

      // 依物理反射定律 v' = v - 2(v·n)n 反彈
      const dot = b.vx * nx + b.vy * ny;
      if (dot < 0) {
        b.vx -= 2 * dot * nx;
        b.vy -= 2 * dot * ny;
      }

      // 避免極端幾乎水平彈跳卡死，確保垂直分量不低於一定比例
      const mag = Math.hypot(b.vx, b.vy) || b.speed;
      let vxNorm = b.vx / mag;
      let vyNorm = b.vy / mag;
      const minVertical = 0.22;
      if (Math.abs(vyNorm) < minVertical) {
        vyNorm = (vyNorm >= 0 ? 1 : -1) * minVertical;
        vxNorm = (vxNorm >= 0 ? 1 : -1) * Math.sqrt(1 - vyNorm * vyNorm);
      }
      b.vx = vxNorm * b.speed;
      b.vy = vyNorm * b.speed;

      // 被碰到的磚塊立即消失
      brick.alive = false;
      this.combo += 1;
      const gained = brick.points * Math.min(this.combo, 5);
      this.score += gained;

      this._spawnParticles(brick.x + brick.w * 0.5, brick.y + brick.h * 0.5, brick.fill, 14);
      this.floatingTexts.push({
        x: brick.x + brick.w * 0.5,
        y: brick.y + brick.h * 0.5,
        text: this.combo > 1 ? `+${gained} x${Math.min(this.combo, 5)}` : `+${gained}`,
        color: brick.fill,
        alpha: 1,
        vy: -48,
      });

      this.sound.playBrick(this.combo);
      this._syncHud();
      return true; // 單一子步進一次處理一塊磚，避免一次穿透多塊
    }

    return false;
  }

  _handleBallLost() {
    this.lives -= 1;
    this.sound.playLoseLife();
    this._syncHud();

    if (this.lives <= 0) {
      this.state = "GAMEOVER";
      if (this.callbacks.onGameOver) {
        this.callbacks.onGameOver({ score: this.score, level: this.level, won: false });
      }
    } else {
      this._resetBallOnPaddle();
      this.state = "READY";
    }
  }

  _handleLevelClear() {
    this.sound.playLevelClear();
    this.score += 300 * this.level;
    this.level += 1;
    this._syncHud();

    if (this.level > 4) {
      this.state = "WIN";
      if (this.callbacks.onGameOver) {
        this.callbacks.onGameOver({ score: this.score, level: this.level - 1, won: true });
      }
      return;
    }

    this._buildLevel(this.level);
    this._resetBallOnPaddle();
    this.state = "READY";
    this.floatingTexts.push({
      x: this.width * 0.5,
      y: this.height * 0.5,
      text: `LEVEL ${this.level}!`,
      color: "#38bdf8",
      alpha: 1.4,
      vy: -32,
    });
  }

  _spawnParticles(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const spd = 65 + Math.random() * 190;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        size: 2.2 + Math.random() * 3.2,
        color,
        life: 0.35 + Math.random() * 0.3,
        maxLife: 0.65,
      });
    }
  }

  _updateEffects(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 260 * dt;
      p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const t = this.floatingTexts[i];
      t.y += t.vy * dt;
      t.alpha -= dt * 1.15;
      if (t.alpha <= 0) this.floatingTexts.splice(i, 1);
    }
  }

  _syncHud() {
    if (this.callbacks.onHudUpdate) {
      this.callbacks.onHudUpdate({
        level: this.level,
        score: this.score,
        lives: this.lives,
      });
    }
  }

  render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // 1. 空間背景細網格
    this._drawArena(ctx);

    // 2. 多層磚塊
    for (const brick of this.bricks) {
      if (!brick.alive) continue;
      ctx.save();
      ctx.shadowColor = brick.glow;
      ctx.shadowBlur = 10;
      ctx.fillStyle = brick.fill;
      this._roundRect(ctx, brick.x, brick.y, brick.w, brick.h, 6);
      ctx.fill();

      // 上方高光條
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
      this._roundRect(ctx, brick.x + 3, brick.y + 2.5, brick.w - 6, 5, 3);
      ctx.fill();
      ctx.restore();
    }

    // 3. 底部可移動木板
    this._drawPaddle(ctx);

    // 4. 球與尾跡
    this._drawBall(ctx);

    // 5. 發球提示與方向預覽（READY 狀態）
    if (this.state === "READY") {
      this._drawReadyHint(ctx);
    }

    // 6. 粒子與浮動分數
    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const t of this.floatingTexts) {
      ctx.save();
      ctx.globalAlpha = clamp(t.alpha, 0, 1);
      ctx.fillStyle = t.color;
      ctx.font = "700 16px 'Segoe UI', 'Noto Sans TC', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(t.text, t.x, t.y);
      ctx.restore();
    }
  }

  _drawArena(ctx) {
    // 細緻空間格線
    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.05)";
    ctx.lineWidth = 1;
    for (let x = WALL; x < this.width - WALL; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, WALL);
      ctx.lineTo(x, this.height);
      ctx.stroke();
    }
    for (let y = WALL; y < this.height; y += 40) {
      ctx.beginPath();
      ctx.moveTo(WALL, y);
      ctx.lineTo(this.width - WALL, y);
      ctx.stroke();
    }

    // 左、上、右三面實體空間牆壁
    const wallGrad = ctx.createLinearGradient(0, 0, this.width, 0);
    wallGrad.addColorStop(0, "#0ea5e9");
    wallGrad.addColorStop(0.5, "#6366f1");
    wallGrad.addColorStop(1, "#0ea5e9");

    ctx.fillStyle = wallGrad;
    ctx.fillRect(0, 0, this.width, WALL); // 上牆
    ctx.fillRect(0, 0, WALL, this.height); // 左牆
    ctx.fillRect(this.width - WALL, 0, WALL, this.height); // 右牆

    // 底部警戒虛線
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = "rgba(244, 63, 94, 0.28)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(WALL, this.height - 8);
    ctx.lineTo(this.width - WALL, this.height - 8);
    ctx.stroke();
    ctx.restore();
  }

  _drawPaddle(ctx) {
    const p = this.paddle;
    ctx.save();

    const grad = ctx.createLinearGradient(p.x, p.y, p.x + p.width, p.y);
    grad.addColorStop(0, "#38bdf8");
    grad.addColorStop(0.5, "#e0f2fe");
    grad.addColorStop(1, "#a855f7");

    ctx.shadowColor = this.faceTracked ? "rgba(56, 189, 248, 0.7)" : "rgba(245, 158, 11, 0.6)";
    ctx.shadowBlur = 16;
    ctx.fillStyle = grad;
    this._roundRect(ctx, p.x, p.y, p.width, p.height, 8);
    ctx.fill();

    // 木板中心眼神鎖定標記
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(p.x + p.width * 0.5, p.y + p.height * 0.5, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawBall(ctx) {
    const b = this.ball;

    // 尾跡
    for (let i = 0; i < b.trail.length; i++) {
      const pt = b.trail[i];
      const ratio = (i + 1) / b.trail.length;
      ctx.save();
      ctx.globalAlpha = ratio * 0.35;
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, b.radius * ratio * 0.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 主球體
    ctx.save();
    ctx.shadowColor = "#7dd3fc";
    ctx.shadowBlur = 14;
    const ballGrad = ctx.createRadialGradient(
      b.x - b.radius * 0.3,
      b.y - b.radius * 0.3,
      1,
      b.x,
      b.y,
      b.radius
    );
    ballGrad.addColorStop(0, "#ffffff");
    ballGrad.addColorStop(0.65, "#bae6fd");
    ballGrad.addColorStop(1, "#0284c7");

    ctx.fillStyle = ballGrad;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawReadyHint(ctx) {
    const b = this.ball;
    ctx.save();
    ctx.textAlign = "center";

    // 顯示發球移動進度條
    let progress = 0;
    let dir = 0;
    if (this.readyAnchorX !== null) {
      const moved = this.paddle.x - this.readyAnchorX;
      progress = clamp(Math.abs(moved) / this.launchThresholdPx, 0, 1);
      dir = moved >= 0 ? 1 : -1;
    }

    // 若已開始移動眼神，畫出斜上方發射預覽虛線
    if (progress > 0.12) {
      const angle = (36 * Math.PI) / 180;
      const len = 64;
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.8)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x + Math.sin(angle) * len * dir, b.y - Math.cos(angle) * len);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 提示文字
    const hintText = this.faceTracked
      ? "👀 左右轉動眼神帶動木板，球即向斜上方發射！"
      : "⚠️ 請將臉部對準鏡頭以啟用眼神控制";

    ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
    this._roundRect(ctx, this.width * 0.5 - 220, this.height * 0.58 - 22, 440, 38, 10);
    ctx.fill();

    ctx.fillStyle = this.faceTracked ? "#e0f2fe" : "#fbbf24";
    ctx.font = "600 15px 'Segoe UI', 'Noto Sans TC', sans-serif";
    ctx.fillText(hintText, this.width * 0.5, this.height * 0.58 + 2);
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}
