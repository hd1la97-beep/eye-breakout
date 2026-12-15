// 輕量級 Web Audio API 合成音效引擎（免外部音檔）
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
  }

  _playTone({ freq = 440, endFreq = null, duration = 0.08, type = "sine", gain = 0.14 }) {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.exponentialRampToValueAtTime(gain, now + 0.008);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(amp);
    amp.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  playLaunch() {
    this._playTone({ freq: 260, endFreq: 680, duration: 0.16, type: "triangle", gain: 0.16 });
  }

  playPaddle() {
    this._playTone({ freq: 360, endFreq: 520, duration: 0.075, type: "triangle", gain: 0.16 });
  }

  playWall() {
    this._playTone({ freq: 240, endFreq: 180, duration: 0.055, type: "sine", gain: 0.11 });
  }

  playBrick(combo = 1) {
    const base = 460 + Math.min(combo, 12) * 45;
    this._playTone({ freq: base, endFreq: base * 1.25, duration: 0.09, type: "sine", gain: 0.15 });
  }

  playLoseLife() {
    this._playTone({ freq: 280, endFreq: 95, duration: 0.32, type: "sawtooth", gain: 0.14 });
  }

  playLevelClear() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      setTimeout(() => {
        this._playTone({ freq: n, endFreq: n * 1.03, duration: 0.14, type: "triangle", gain: 0.15 });
      }, idx * 85);
    });
  }

  playCalibTick() {
    this._playTone({ freq: 740, endFreq: 880, duration: 0.07, type: "sine", gain: 0.12 });
  }
}
