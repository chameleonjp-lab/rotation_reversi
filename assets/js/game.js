import { countMatch } from "./play-count.js";
import { createOnlineClient } from "./online-client.js";
import { ONLINE_ENDPOINT } from "./online-config.js";
import { LANG_ORDER, currentLang, loadSavedLang, saveLang, getAltButtonLabel, getAltShortLabel, getShareText, getResultReplayText, T } from "./i18n.js?v=home-more-20261210-1";

    (function () {
      "use strict";

      const EMPTY = 0;
      const BLACK = 1;
      const WHITE = 2;
      const DIRS = [
        [-1, -1], [-1, 0], [-1, 1],
        [0, -1],           [0, 1],
        [1, -1],  [1, 0],  [1, 1]
      ];

      function getAltConfig(size) {
        // 試作機β同士の実測バランス検証に基づき全盤面を毎手交互（period=1）へ統一
        // 6x6: 3手目開始・毎手交互 / 8x8・10x10: 1手目開始・毎手交互
        if (size === 6) return { startMove: 3, period: 1 };
        return { startMove: 1, period: 1 };
      }

      function getShiftStartMove(size, rotMode) {
        const mode = rotMode || (typeof state !== "undefined" ? state.rotationMode : "cw");
        if (mode === "alt") return getAltConfig(size).startMove;
        return size === 6 ? 3 : 2;
      }

      function getShiftDirForMove(moveNumber, size, rotMode) {
        const mode = rotMode || (typeof state !== "undefined" ? state.rotationMode : "cw");
        const start = getShiftStartMove(size, mode);
        if (moveNumber < start) return 0;
        if (mode === "cw") return 1;
        if (mode === "ccw") return -1;
        const { period } = getAltConfig(size);
        const shiftIdx = moveNumber - start;
        return (Math.floor(shiftIdx / period) % 2 === 0) ? 1 : -1;
      }

      function getDisplayShiftDir(moveCount, size, rotMode) {
        const mode = rotMode || (typeof state !== "undefined" ? state.rotationMode : "cw");
        if (mode === "cw") return 1;
        if (mode === "ccw") return -1;
        const start = getShiftStartMove(size, mode);
        const nextMove = Math.max(start, moveCount + 1);
        return getShiftDirForMove(nextMove, size, mode);
      }

      let BOARD_SIZE = 8;
      let RINGS = [];
      let NEXT_CW = [];
      let NEXT_CCW = [];
      let RING_INDEX = [];
      let RING_POS = [];
      let POS_WEIGHTS = [];

      function getNextMap(dir) {
        return dir < 0 ? NEXT_CCW : NEXT_CW;
      }

      function buildBoardGeometry(size) {
        BOARD_SIZE = size;
        RINGS = [];
        NEXT_CW = Array.from({ length: size }, () => Array(size).fill(null));
        NEXT_CCW = Array.from({ length: size }, () => Array(size).fill(null));
        RING_INDEX = Array.from({ length: size }, () => Array(size).fill(0));
        RING_POS = Array.from({ length: size }, () => Array(size).fill(0));
        const layers = size / 2;

        for (let layer = 0; layer < layers; layer++) {
          const min = layer;
          const max = size - 1 - layer;
          const ring = [];
          for (let c = min; c <= max; c++) ring.push([min, c]);
          for (let r = min + 1; r <= max; r++) ring.push([r, max]);
          for (let c = max - 1; c >= min; c--) ring.push([max, c]);
          for (let r = max - 1; r >= min + 1; r--) ring.push([r, min]);
          RINGS.push(ring);
          for (let i = 0; i < ring.length; i++) {
            const [r, c] = ring[i];
            const [nr, nc] = ring[(i + 1) % ring.length];
            const [pr, pc] = ring[(i - 1 + ring.length) % ring.length];
            NEXT_CW[r][c] = [nr, nc];
            NEXT_CCW[r][c] = [pr, pc];
            RING_INDEX[r][c] = layer;
            RING_POS[r][c] = i;
          }
        }

        POS_WEIGHTS = Array.from({ length: size }, () => Array(size).fill(3));
        const last = size - 1;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const dr = Math.min(r, last - r);
            const dc = Math.min(c, last - c);
            if (dr === 0 && dc === 0) POS_WEIGHTS[r][c] = 100;
            else if (dr === 1 && dc === 1) POS_WEIGHTS[r][c] = -32;
            else if ((dr === 0 && dc === 1) || (dr === 1 && dc === 0)) POS_WEIGHTS[r][c] = -18;
            else if (dr === 0 || dc === 0) POS_WEIGHTS[r][c] = (dr === 2 || dc === 2) ? 14 : 8;
            else if (dr === 1 || dc === 1) POS_WEIGHTS[r][c] = -4;
            else if (dr === 2 && dc === 2) POS_WEIGHTS[r][c] = 10;
            else POS_WEIGHTS[r][c] = 3;
          }
        }
      }

      // ================================================================
      // メカニカル SE & プロシージャル時計仕掛け／電子基板 BGM エンジン
      // ================================================================
      const AudioFX = {
        ctx: null,
        noiseBuf: null,
        distCurveSoft: null,
        distCurveHeavy: null,
        enabled: true,
        bgmEnabled: true,
        bgmTimer: null,
        bgmStep: 0,
        bgmNextTime: 0,
        bgmMode: "normal",
        bgmSuppressed: false,
        bgmMaster: null,

        shouldPlayBgmNow() {
          if (!this.bgmEnabled || this.bgmSuppressed) return false;
          if (typeof state !== "undefined" && state) {
            if (state.unlockAnim) return false;
            if (state.screen === "result") return false;
            if (state.screen === "game" && state.gameOver) return false;
          }
          return true;
        },

        isOmegaAudioActive() {
          return typeof state !== "undefined"
            && state
            && (state.screen === "game" || state.screen === "result")
            && state.mode === "cpu"
            && state.difficulty === "proto_omega";
        },

        isOmegaBossBgmActive() {
          return typeof state !== "undefined"
            && state
            && state.screen === "game"
            && state.mode === "cpu"
            && state.difficulty === "proto_omega";
        },

        makeDistortionCurve(drive) {
          const n = 2048;
          const curve = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            const x = (i * 2) / n - 1;
            // 非対称チューブオーバードライブ特性（エレキギターの倍音と粘りを再現）
            curve[i] = Math.tanh((x + 0.08 * x * x) * drive) / Math.tanh(drive);
          }
          return curve;
        },

        initCtx() {
          if (!this.ctx) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) this.ctx = new Ctx();
          }
          if (!this.ctx) return null;
          if (this.ctx.state === "suspended") {
            this.ctx.resume().then(() => {
              if (this.shouldPlayBgmNow() && !this.bgmTimer) this.startBgmIfEnabled();
            }).catch(() => {});
          }
          if (!this.noiseBuf) {
            const sr = this.ctx.sampleRate;
            const len = Math.floor(sr * 0.25);
            const buf = this.ctx.createBuffer(1, len, sr);
            const data = buf.getChannelData(0);
            for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
            this.noiseBuf = buf;
          }
          if (!this.distCurveSoft) {
            this.distCurveSoft = this.makeDistortionCurve(4.2);
          }
          if (!this.distCurveHeavy) {
            this.distCurveHeavy = this.makeDistortionCurve(8.5);
          }
          if (!this.bgmMaster) {
            this.bgmMaster = this.ctx.createGain();
            this.bgmMaster.gain.value = 0.22;
            this.bgmMaster.connect(this.ctx.destination);
          }
          return this.ctx;
        },

        ensure() {
          if (!this.enabled) return null;
          return this.initCtx();
        },

        // ---- メカニカル BGM / 回転駒型決戦兵器専用ボス戦重厚BGMシーケンサー ----
        startBgmIfEnabled() {
          if (!this.shouldPlayBgmNow()) {
            this.stopBgm();
            return;
          }
          const desiredMode = this.isOmegaBossBgmActive() ? "omega" : "normal";
          if (this.bgmTimer && this.bgmMode === desiredMode) return;
          if (this.bgmTimer) {
            clearInterval(this.bgmTimer);
            this.bgmTimer = null;
          }
          const ctx = this.initCtx();
          if (!ctx) return;
          this.bgmMode = desiredMode;
          this.bgmStep = 0;
          this.bgmNextTime = ctx.currentTime + 0.04;
          const stepSec = desiredMode === "omega" ? 0.118 : 0.134; // ボス戦: 約127 BPM / 通常: 約112 BPM
          const lookaheadSec = 0.11;
          this.bgmTimer = setInterval(() => {
            if (!this.shouldPlayBgmNow()) {
              this.stopBgm();
              return;
            }
            if (!this.ctx || this.ctx.state !== "running") return;
            const nowMode = this.isOmegaBossBgmActive() ? "omega" : "normal";
            if (nowMode !== this.bgmMode) {
              this.startBgmIfEnabled();
              return;
            }
            const now = this.ctx.currentTime;
            // バックグラウンド復帰等で大きく遅れた場合は現在時刻へ再同期（連続団子発音を防止）
            if (this.bgmNextTime < now - 0.15) {
              this.bgmNextTime = now + 0.03;
            }
            while (this.bgmNextTime < now + lookaheadSec) {
              if (this.bgmMode === "omega") {
                this.triggerOmegaBossBgmStep(this.ctx, this.bgmNextTime, this.bgmStep);
                this.bgmStep = (this.bgmStep + 1) % 64;
              } else {
                this.triggerBgmStep(this.ctx, this.bgmNextTime, this.bgmStep);
                this.bgmStep = (this.bgmStep + 1) % 32;
              }
              this.bgmNextTime += stepSec;
            }
          }, 25);
        },

        // ---- 回転駒型決戦兵器専用：緊張感のある重厚ボス戦BGM（Dフリジアン 64ステップ） ----
        triggerOmegaBossBgmStep(ctx, t, step) {
          const out = this.bgmMaster;
          if (!out) return;
          const barStep = step % 16;

          // 1) 重厚ダブルバス・インダストリアルキック
          if (barStep === 0 || barStep === 3 || barStep === 6 || barStep === 8 || barStep === 10 || barStep === 14) {
            const accent = (barStep === 0 || barStep === 8) ? 1.0 : 0.72;
            const kick = ctx.createOscillator();
            const kg = ctx.createGain();
            kick.type = "sine";
            kick.frequency.setValueAtTime(142, t);
            kick.frequency.exponentialRampToValueAtTime(36, t + 0.11);
            kg.gain.setValueAtTime(0.42 * accent, t);
            kg.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
            kick.connect(kg);
            kg.connect(out);
            kick.start(t);
            kick.stop(t + 0.15);
          }

          // 2) 重いスネア＆金属アンビル打撃（2拍目・4拍目）
          if (barStep === 4 || barStep === 12) {
            const nSrc = ctx.createBufferSource();
            nSrc.buffer = this.noiseBuf;
            const bp = ctx.createBiquadFilter();
            bp.type = "bandpass";
            bp.frequency.setValueAtTime(1450, t);
            bp.Q.setValueAtTime(1.1, t);
            const ng = ctx.createGain();
            ng.gain.setValueAtTime(0.28, t);
            ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
            nSrc.connect(bp);
            bp.connect(ng);
            ng.connect(out);
            nSrc.start(t);
            nSrc.stop(t + 0.13);

            const body = ctx.createOscillator();
            const bg = ctx.createGain();
            body.type = "triangle";
            body.frequency.setValueAtTime(195, t);
            body.frequency.exponentialRampToValueAtTime(72, t + 0.08);
            bg.gain.setValueAtTime(0.24, t);
            bg.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
            body.connect(bg);
            bg.connect(out);
            body.start(t);
            body.stop(t + 0.105);
          }

          // 3) 緊迫の16分刻みダークハイハット
          if (step % 2 === 1) {
            const hSrc = ctx.createBufferSource();
            hSrc.buffer = this.noiseBuf;
            const hp = ctx.createBiquadFilter();
            hp.type = "highpass";
            hp.frequency.setValueAtTime(6200, t);
            const hg = ctx.createGain();
            hg.gain.setValueAtTime(0.055, t);
            hg.gain.exponentialRampToValueAtTime(0.0008, t + 0.025);
            hSrc.connect(hp);
            hp.connect(hg);
            hg.connect(out);
            hSrc.start(t);
            hSrc.stop(t + 0.03);
          }

          // 4) 重低音ドロップD・ディストーションパワーコードリフ（Dフリジアン進行）
          const riffSeq = [
            // Bar 1: D - D - D - Eb
            73.42, 0, 73.42, 73.42,  0, 73.42, 77.78, 0,  73.42, 0, 73.42, 73.42,  87.31, 0, 77.78, 0,
            // Bar 2: Eb -> D -> C -> C#
            77.78, 0, 77.78, 0,      73.42, 0, 73.42, 0,  65.41, 0, 65.41, 73.42,  69.30, 0, 0, 0,
            // Bar 3: F -> E -> Eb -> D
            87.31, 0, 87.31, 87.31,  82.41, 0, 77.78, 0,  73.42, 0, 73.42, 73.42,  98.00, 0, 87.31, 0,
            // Bar 4: Bb -> A -> C# 緊迫ターンアラウンド
            58.27, 0, 58.27, 0,      55.00, 0, 55.00, 55.00, 69.30, 0, 69.30, 73.42, 77.78, 0, 69.30, 0
          ];
          const rFreq = riffSeq[step];
          if (rFreq > 0) {
            const dur = (barStep === 0 || barStep === 8) ? 0.22 : 0.13;
            const oscRoot = ctx.createOscillator();
            const oscFifth = ctx.createOscillator();
            const shaper = ctx.createWaveShaper();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            oscRoot.type = "sawtooth";
            oscFifth.type = "sawtooth";
            oscRoot.frequency.setValueAtTime(rFreq, t);
            oscFifth.frequency.setValueAtTime(rFreq * 1.498, t); // パワーコード完全5度
            shaper.curve = this.distCurveHeavy;
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(620, t);
            lp.frequency.exponentialRampToValueAtTime(190, t + dur);
            lp.Q.setValueAtTime(2.2, t);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.24, t + 0.008);
            g.gain.exponentialRampToValueAtTime(0.001, t + dur);
            oscRoot.connect(shaper);
            oscFifth.connect(shaper);
            shaper.connect(lp);
            lp.connect(g);
            g.connect(out);
            oscRoot.start(t);
            oscFifth.start(t);
            oscRoot.stop(t + dur + 0.02);
            oscFifth.stop(t + dur + 0.02);
          }

          // 5) 威圧的な重厚ローブラス／ストリングス・ドローン（各小節頭）
          if (barStep === 0) {
            const barIdx = Math.floor(step / 16);
            const droneRoots = [73.42, 77.78, 87.31, 55.00]; // D2, Eb2, F2, A1
            const dFreq = droneRoots[barIdx];
            const dDur = 1.78;
            const lp = ctx.createBiquadFilter();
            const dg = ctx.createGain();
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(240, t);
            lp.frequency.linearRampToValueAtTime(760, t + 0.55);
            lp.frequency.exponentialRampToValueAtTime(260, t + dDur);
            lp.Q.setValueAtTime(1.8, t);
            dg.gain.setValueAtTime(0.001, t);
            dg.gain.linearRampToValueAtTime(0.15, t + 0.18);
            dg.gain.setValueAtTime(0.13, t + 1.15);
            dg.gain.exponentialRampToValueAtTime(0.001, t + dDur);
            lp.connect(dg);
            dg.connect(out);
            [-8, 0, 8].forEach((detuneCents) => {
              const o = ctx.createOscillator();
              o.type = "sawtooth";
              o.frequency.setValueAtTime(dFreq, t);
              o.detune.setValueAtTime(detuneCents, t);
              o.connect(lp);
              o.start(t);
              o.stop(t + dDur + 0.03);
            });
          }

          // 6) 緊張感を煽る不穏なフリジアン高域オステイナート
          const leadSeq = [
            587.33, 0, 0, 622.25,  0, 0, 587.33, 0,  440.0, 0, 466.16, 0,  415.30, 0, 440.0, 0,
            622.25, 0, 0, 587.33,  0, 523.25, 0, 0,  466.16, 0, 440.0, 0,  554.37, 0, 0, 0,
            698.46, 0, 0, 659.25,  0, 0, 622.25, 0,  587.33, 0, 466.16, 0, 440.0, 0, 587.33, 0,
            466.16, 0, 440.0, 0,   415.30, 0, 440.0, 0, 554.37, 0, 622.25, 0, 587.33, 0, 554.37, 0
          ];
          const lFreq = leadSeq[step];
          if (lFreq > 0) {
            const osc = ctx.createOscillator();
            const bp = ctx.createBiquadFilter();
            const lg = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(lFreq, t);
            bp.type = "bandpass";
            bp.frequency.setValueAtTime(1400, t);
            bp.Q.setValueAtTime(1.6, t);
            lg.gain.setValueAtTime(0.001, t);
            lg.gain.linearRampToValueAtTime(0.085, t + 0.008);
            lg.gain.exponentialRampToValueAtTime(0.0008, t + 0.16);
            osc.connect(bp);
            bp.connect(lg);
            lg.connect(out);
            osc.start(t);
            osc.stop(t + 0.175);
          }
        },

        // ---- エレキギター物理モデル風シンセ（回転駒型決戦兵器戦の全SEに使用） ----
        playElectricGuitarNote(ctx, freq, startTime, dur, opts = {}) {
          const volume = opts.volume !== undefined ? opts.volume : 0.24;
          const heavy = opts.heavy !== false;
          const palmMute = Boolean(opts.palmMute);
          const bendFrom = opts.bendFrom || null;
          const bendTo = opts.bendTo || null;
          const vibrato = Boolean(opts.vibrato);
          const pinch = Boolean(opts.pinch);

          // ギターアンプ・キャビネット段（オーバードライブ → ハイパス → ミッドバイト → キャビネットLP）
          const shaper = ctx.createWaveShaper();
          shaper.curve = heavy ? this.distCurveHeavy : this.distCurveSoft;
          shaper.oversample = "2x";

          const hp = ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.setValueAtTime(95, startTime);

          const midPeak = ctx.createBiquadFilter();
          midPeak.type = "peaking";
          midPeak.frequency.setValueAtTime(1180, startTime);
          midPeak.Q.setValueAtTime(1.4, startTime);
          midPeak.gain.setValueAtTime(4.8, startTime);

          const cabLp = ctx.createBiquadFilter();
          cabLp.type = "lowpass";
          const startCutoff = palmMute ? 1350 : 3800;
          const endCutoff = palmMute ? 480 : 1450;
          cabLp.frequency.setValueAtTime(startCutoff, startTime);
          cabLp.frequency.exponentialRampToValueAtTime(endCutoff, startTime + Math.max(0.04, dur * 0.85));
          cabLp.Q.setValueAtTime(1.15, startTime);

          const masterG = ctx.createGain();
          masterG.gain.setValueAtTime(0.0008, startTime);
          masterG.gain.linearRampToValueAtTime(volume, startTime + 0.0045);
          if (palmMute) {
            masterG.gain.exponentialRampToValueAtTime(0.0008, startTime + dur);
          } else {
            masterG.gain.setValueAtTime(volume * 0.78, startTime + Math.min(0.06, dur * 0.28));
            masterG.gain.exponentialRampToValueAtTime(0.0008, startTime + dur);
          }

          shaper.connect(hp);
          hp.connect(midPeak);
          midPeak.connect(cabLp);
          cabLp.connect(masterG);
          masterG.connect(ctx.destination);

          // 1) ピックが金属弦を弾くアタックトランジェント
          if (this.noiseBuf) {
            const pickSrc = ctx.createBufferSource();
            pickSrc.buffer = this.noiseBuf;
            const pickBp = ctx.createBiquadFilter();
            pickBp.type = "bandpass";
            pickBp.frequency.setValueAtTime(palmMute ? 2200 : 3400, startTime);
            pickBp.Q.setValueAtTime(2.6, startTime);
            const pickG = ctx.createGain();
            pickG.gain.setValueAtTime(0.001, startTime);
            pickG.gain.linearRampToValueAtTime(0.85, startTime + 0.0015);
            pickG.gain.exponentialRampToValueAtTime(0.001, startTime + 0.014);
            pickSrc.connect(pickBp);
            pickBp.connect(pickG);
            pickG.connect(shaper);
            pickSrc.start(startTime);
            pickSrc.stop(startTime + 0.018);
          }

          // 2) デチューン弦オシレーター（Saw + Triangle + ピンチハーモニクス倍音）
          const osc1 = ctx.createOscillator();
          const osc2 = ctx.createOscillator();
          osc1.type = "sawtooth";
          osc2.type = "triangle";
          const f0 = bendFrom || freq;
          osc1.frequency.setValueAtTime(f0, startTime);
          osc2.frequency.setValueAtTime(f0, startTime);
          osc2.detune.setValueAtTime(6.5, startTime);
          if (bendFrom) {
            osc1.frequency.exponentialRampToValueAtTime(freq, startTime + Math.min(0.11, dur * 0.45));
            osc2.frequency.exponentialRampToValueAtTime(freq, startTime + Math.min(0.11, dur * 0.45));
          }
          if (bendTo) {
            osc1.frequency.exponentialRampToValueAtTime(bendTo, startTime + dur * 0.92);
            osc2.frequency.exponentialRampToValueAtTime(bendTo, startTime + dur * 0.92);
          }

          const g1 = ctx.createGain();
          const g2 = ctx.createGain();
          g1.gain.value = 0.62;
          g2.gain.value = 0.46;
          osc1.connect(g1);
          osc2.connect(g2);
          g1.connect(shaper);
          g2.connect(shaper);

          if (pinch) {
            const harm = ctx.createOscillator();
            const hg = ctx.createGain();
            harm.type = "sine";
            harm.frequency.setValueAtTime((bendFrom || freq) * 3.0, startTime);
            if (bendFrom) harm.frequency.exponentialRampToValueAtTime(freq * 3.0, startTime + Math.min(0.11, dur * 0.45));
            if (bendTo) harm.frequency.exponentialRampToValueAtTime(bendTo * 3.0, startTime + dur * 0.92);
            hg.gain.setValueAtTime(0.32, startTime);
            hg.gain.exponentialRampToValueAtTime(0.01, startTime + dur);
            harm.connect(hg);
            hg.connect(shaper);
            harm.start(startTime);
            harm.stop(startTime + dur + 0.025);
          }

          if (vibrato && dur > 0.16) {
            const lfo = ctx.createOscillator();
            const lfoG = ctx.createGain();
            lfo.type = "sine";
            lfo.frequency.setValueAtTime(5.8, startTime);
            lfoG.gain.setValueAtTime(0.01, startTime);
            lfoG.gain.linearRampToValueAtTime(freq * 0.018, startTime + 0.12);
            lfo.connect(lfoG);
            lfoG.connect(osc1.frequency);
            lfoG.connect(osc2.frequency);
            lfo.start(startTime);
            lfo.stop(startTime + dur + 0.025);
          }

          osc1.start(startTime);
          osc2.start(startTime);
          osc1.stop(startTime + dur + 0.025);
          osc2.stop(startTime + dur + 0.025);
        },

        playElectricGuitarChord(ctx, freqs, startTime, dur, opts = {}) {
          const strumGap = opts.strumGap !== undefined ? opts.strumGap : 0.012;
          const perVol = (opts.volume !== undefined ? opts.volume : 0.22) / Math.sqrt(freqs.length);
          freqs.forEach((f, idx) => {
            this.playElectricGuitarNote(ctx, f, startTime + idx * strumGap, dur, {
              ...opts,
              volume: perVol
            });
          });
        },

        stopBgm() {
          if (this.bgmTimer) {
            clearInterval(this.bgmTimer);
            this.bgmTimer = null;
          }
        },

        triggerBgmStep(ctx, t, step) {
          const out = this.bgmMaster;
          if (!out) return;

          // 1) 精密脱進機（エスケープメント）のチクタク機械パルス（8分音符）
          if (step % 2 === 0) {
            const isTick = step % 4 === 0;
            const src = ctx.createBufferSource();
            src.buffer = this.noiseBuf;
            const hp = ctx.createBiquadFilter();
            hp.type = "bandpass";
            hp.frequency.setValueAtTime(isTick ? 4200 : 3100, t);
            hp.Q.setValueAtTime(5.5, t);
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0005, t);
            g.gain.linearRampToValueAtTime(isTick ? 0.16 : 0.095, t + 0.002);
            g.gain.exponentialRampToValueAtTime(0.0005, t + 0.022);
            src.connect(hp);
            hp.connect(g);
            g.connect(out);
            src.start(t);
            src.stop(t + 0.026);
          }

          // 2) ローパルス機械ベース（Dマイナー／ドリアン電子パルス）
          const bassSeq = [
            73.42, 0, 0, 73.42,  0, 0, 87.31, 0,
            110.0, 0, 0, 98.0,   0, 0, 82.41, 0,
            73.42, 0, 0, 73.42,  0, 0, 98.0,  0,
            87.31, 0, 82.41, 0,  65.41, 0, 0, 0
          ];
          const bFreq = bassSeq[step];
          if (bFreq > 0) {
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(bFreq, t);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(340, t);
            lp.frequency.exponentialRampToValueAtTime(140, t + 0.14);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.18, t + 0.008);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
            osc.connect(lp);
            lp.connect(g);
            g.connect(out);
            osc.start(t);
            osc.stop(t + 0.16);
          }

          // 3) 電子基板データクロック・アルペジオ（繊細な金属系サイン＋矩形）
          const arpSeq = [
            587.33, 0, 880.0, 0,   0, 698.46, 0, 659.25,
            0, 587.33, 0, 440.0,   523.25, 0, 0, 659.25,
            587.33, 0, 1046.5, 0,  0, 880.0, 0, 783.99,
            0, 698.46, 0, 659.25,  0, 523.25, 440.0, 0
          ];
          const aFreq = arpSeq[step];
          if (aFreq > 0) {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "triangle";
            osc.frequency.setValueAtTime(aFreq, t);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.075, t + 0.005);
            g.gain.exponentialRampToValueAtTime(0.0008, t + 0.11);
            osc.connect(g);
            g.connect(out);
            osc.start(t);
            osc.stop(t + 0.12);
          }

          // 4) 1小節ごとの機械リレー・ローキック
          if (step % 8 === 0) {
            const kick = ctx.createOscillator();
            const kg = ctx.createGain();
            kick.type = "sine";
            kick.frequency.setValueAtTime(118, t);
            kick.frequency.exponentialRampToValueAtTime(42, t + 0.085);
            kg.gain.setValueAtTime(0.22, t);
            kg.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
            kick.connect(kg);
            kg.connect(out);
            kick.start(t);
            kick.stop(t + 0.1);
          }
        },

        // ---- リアルなオセロ打音＋メカニカルSE ----
        triggerDiscImpact(ctx, startTime, volume, pitchJitter) {
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuf;
          const bp = ctx.createBiquadFilter();
          bp.type = "bandpass";
          bp.frequency.setValueAtTime(2200 * pitchJitter, startTime);
          bp.Q.setValueAtTime(2.8, startTime);

          const ng = ctx.createGain();
          ng.gain.setValueAtTime(0.001, startTime);
          ng.gain.linearRampToValueAtTime(volume * 0.85, startTime + 0.0018);
          ng.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.022);
          src.connect(bp);
          bp.connect(ng);
          ng.connect(ctx.destination);
          src.start(startTime);
          src.stop(startTime + 0.028);

          const oscHi = ctx.createOscillator();
          const gHi = ctx.createGain();
          oscHi.type = "triangle";
          oscHi.frequency.setValueAtTime(1500 * pitchJitter, startTime);
          oscHi.frequency.exponentialRampToValueAtTime(640 * pitchJitter, startTime + 0.026);
          gHi.gain.setValueAtTime(volume * 0.42, startTime);
          gHi.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.032);
          oscHi.connect(gHi);
          gHi.connect(ctx.destination);
          oscHi.start(startTime);
          oscHi.stop(startTime + 0.036);

          const oscLo = ctx.createOscillator();
          const gLo = ctx.createGain();
          oscLo.type = "sine";
          oscLo.frequency.setValueAtTime(220 * pitchJitter, startTime);
          oscLo.frequency.exponentialRampToValueAtTime(95, startTime + 0.045);
          gLo.gain.setValueAtTime(volume * 0.34, startTime);
          gLo.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.052);
          oscLo.connect(gLo);
          gLo.connect(ctx.destination);
          oscLo.start(startTime);
          oscLo.stop(startTime + 0.058);
        },

        // マイクロスイッチ風の硬質な操作クリックSE
        playTap() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          if (this.isOmegaAudioActive()) {
            this.playElectricGuitarNote(ctx, 146.83, now, 0.068, { volume: 0.19, heavy: true, palmMute: true });
            return;
          }
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuf;
          const bp = ctx.createBiquadFilter();
          bp.type = "bandpass";
          bp.frequency.setValueAtTime(3600, now);
          bp.Q.setValueAtTime(4.0, now);
          const ng = ctx.createGain();
          ng.gain.setValueAtTime(0.14, now);
          ng.gain.exponentialRampToValueAtTime(0.001, now + 0.015);
          src.connect(bp);
          bp.connect(ng);
          ng.connect(ctx.destination);
          src.start(now);
          src.stop(now + 0.02);

          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = "square";
          osc.frequency.setValueAtTime(1680, now);
          osc.frequency.exponentialRampToValueAtTime(840, now + 0.018);
          g.gain.setValueAtTime(0.045, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.026);
        },

        // トップ外周のオレンジ矢印が1コマ右回転するときのラチェット音
        playRatchetStep() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          this.triggerDiscImpact(ctx, now, 0.14, 1.55);
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(1320, now);
          osc.frequency.exponentialRampToValueAtTime(1760, now + 0.028);
          g.gain.setValueAtTime(0.05, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.04);
        },

        // 着手：リアルオセロ打音＋電子基板ソレノイド吸着音
        playPlace() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          if (this.isOmegaAudioActive()) {
            const jitter = 0.992 + Math.random() * 0.016;
            this.playElectricGuitarChord(
              ctx,
              [146.83 * jitter, 220.0 * jitter, 293.66 * jitter],
              now,
              0.24,
              { volume: 0.26, heavy: true, palmMute: false, strumGap: 0.008 }
            );
            return;
          }
          this.triggerDiscImpact(ctx, now, 0.42, 0.96 + Math.random() * 0.08);
          // 微細な電子ロック確認音
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = "square";
          osc.frequency.setValueAtTime(1920, now + 0.012);
          osc.frequency.exponentialRampToValueAtTime(1280, now + 0.036);
          g.gain.setValueAtTime(0.028, now + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0008, now + 0.04);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.start(now + 0.012);
          osc.stop(now + 0.044);
        },

        // 本物のオセロがパタパタッと裏返る2段アタック連続音
        playFlip(count) {
          const ctx = this.ensure();
          if (!ctx) return;
          const n = Math.min(count, 8);
          // 視覚反転の45msステップに完全同期させ、大量反転時も回転SEと衝突しないよう調整
          if (this.isOmegaAudioActive()) {
            const shredScale = [293.66, 349.23, 440.0, 466.16, 587.33, 698.46, 880.0, 1174.66];
            for (let i = 0; i < n; i++) {
              const baseT = ctx.currentTime + 0.05 + i * 0.045;
              const freq = shredScale[i % shredScale.length];
              this.playElectricGuitarNote(ctx, freq, baseT, 0.12, {
                volume: 0.19,
                heavy: true,
                pinch: i === n - 1 && n >= 3
              });
            }
            return;
          }
          for (let i = 0; i < n; i++) {
            const baseT = ctx.currentTime + 0.055 + i * 0.045;
            const jitter = 0.92 + Math.random() * 0.18;
            this.triggerDiscImpact(ctx, baseT, 0.11, jitter * 1.18);
            this.triggerDiscImpact(ctx, baseT + 0.024, 0.28, jitter * 0.98);
          }
        },

        // 軽快で澄んだ精密アクチュエーターの「ウィーン…」回転音＋停止ロック音
        playShift() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          const dur = 0.42;
          if (this.isOmegaAudioActive()) {
            // エレキギターのチョーキング＆スライド（ギュイィィーン）＋ミュート止め（ジャッ！）
            this.playElectricGuitarNote(ctx, 587.33, now, 0.34, {
              volume: 0.22,
              heavy: true,
              bendFrom: 293.66,
              bendTo: 440.0,
              vibrato: true,
              pinch: true
            });
            this.playElectricGuitarChord(ctx, [146.83, 220.0], now + 0.34, 0.09, {
              volume: 0.21,
              heavy: true,
              palmMute: true,
              strumGap: 0.006
            });
            return;
          }

          // 低域の重たいモーター唸りを排し、中高域の澄んだ「ウィーン」に調整
          const hp = ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.setValueAtTime(420, now);
          hp.connect(ctx.destination);

          // 1) 主トーン（澄んだサイン波＋繊細な三角波：540Hz -> 1020Hz -> 740Hz）
          const osc1 = ctx.createOscillator();
          const osc2 = ctx.createOscillator();
          const g1 = ctx.createGain();
          const g2 = ctx.createGain();

          osc1.type = "sine";
          osc1.frequency.setValueAtTime(540, now);
          osc1.frequency.exponentialRampToValueAtTime(1020, now + 0.17);
          osc1.frequency.exponentialRampToValueAtTime(980, now + 0.28);
          osc1.frequency.exponentialRampToValueAtTime(720, now + dur);

          osc2.type = "triangle";
          osc2.frequency.setValueAtTime(810, now);
          osc2.frequency.exponentialRampToValueAtTime(1530, now + 0.17);
          osc2.frequency.exponentialRampToValueAtTime(1470, now + 0.28);
          osc2.frequency.exponentialRampToValueAtTime(1080, now + dur);

          g1.gain.setValueAtTime(0.001, now);
          g1.gain.linearRampToValueAtTime(0.095, now + 0.05);
          g1.gain.setValueAtTime(0.085, now + 0.27);
          g1.gain.exponentialRampToValueAtTime(0.0008, now + dur);

          g2.gain.setValueAtTime(0.0005, now);
          g2.gain.linearRampToValueAtTime(0.032, now + 0.06);
          g2.gain.exponentialRampToValueAtTime(0.0005, now + dur);

          osc1.connect(g1);
          g1.connect(hp);
          osc2.connect(g2);
          g2.connect(hp);

          osc1.start(now);
          osc2.start(now);
          osc1.stop(now + dur + 0.02);
          osc2.stop(now + dur + 0.02);

          // 2) 高域の精密光学／サーボ感（1080Hz -> 2040Hz -> 1440Hz）
          const sheen = ctx.createOscillator();
          const sg = ctx.createGain();
          sheen.type = "sine";
          sheen.frequency.setValueAtTime(1080, now);
          sheen.frequency.exponentialRampToValueAtTime(2040, now + 0.18);
          sheen.frequency.exponentialRampToValueAtTime(1440, now + dur);
          sg.gain.setValueAtTime(0.0005, now);
          sg.gain.linearRampToValueAtTime(0.024, now + 0.06);
          sg.gain.exponentialRampToValueAtTime(0.0005, now + dur);
          sheen.connect(sg);
          sg.connect(hp);
          sheen.start(now);
          sheen.stop(now + dur + 0.02);

          // 3) 微細な精密スライド気流ノイズ（高域のみ・極小）
          const nSrc = ctx.createBufferSource();
          nSrc.buffer = this.noiseBuf;
          nSrc.loop = true;
          const nBp = ctx.createBiquadFilter();
          nBp.type = "bandpass";
          nBp.frequency.setValueAtTime(2400, now);
          nBp.frequency.linearRampToValueAtTime(4200, now + 0.18);
          nBp.frequency.linearRampToValueAtTime(2600, now + dur);
          nBp.Q.setValueAtTime(4.0, now);
          const ng = ctx.createGain();
          ng.gain.setValueAtTime(0.0004, now);
          ng.gain.linearRampToValueAtTime(0.014, now + 0.05);
          ng.gain.exponentialRampToValueAtTime(0.0004, now + dur);
          nSrc.connect(nBp);
          nBp.connect(ng);
          ng.connect(hp);
          nSrc.start(now);
          nSrc.stop(now + dur + 0.02);

          // 4) 回転完了時の軽快な精密ロック音（カチッ）
          this.triggerDiscImpact(ctx, now + 0.39, 0.18, 1.62);
        },

        // ロック中ボタン押下時の機械的エラー・シャッターロック音
        playLocked() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          this.triggerDiscImpact(ctx, now, 0.24, 0.72);
          [220, 175].forEach((freq, idx) => {
            const t = now + idx * 0.085;
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(freq, t);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(900, t);
            g.gain.setValueAtTime(0.085, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
            osc.connect(lp);
            lp.connect(g);
            g.connect(ctx.destination);
            osc.start(t);
            osc.stop(t + 0.09);
          });
        },

        // 自動パス：電子リレー警告チャイム
        playPass() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          if (this.isOmegaAudioActive()) {
            this.playElectricGuitarNote(ctx, 293.66, now, 0.16, {
              volume: 0.21,
              heavy: true,
              bendFrom: 311.13
            });
            this.playElectricGuitarNote(ctx, 207.65, now + 0.14, 0.22, {
              volume: 0.22,
              heavy: true,
              bendFrom: 220.0,
              vibrato: true
            });
            return;
          }
          [520, 390].forEach((freq, i) => {
            const t = now + i * 0.1;
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "square";
            osc.frequency.setValueAtTime(freq, t);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(1200, t);
            g.gain.setValueAtTime(0.075, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
            osc.connect(lp);
            lp.connect(g);
            g.connect(ctx.destination);
            osc.start(t);
            osc.stop(t + 0.14);
          });
        },

        // 終局：精密電子回路ファンファーレ
        playWin(isPlayerWin) {
          const ctx = this.ensure();
          if (!ctx) return;
          if (this.isOmegaAudioActive()) {
            const now = ctx.currentTime;
            if (isPlayerWin) {
              // 勝利：疾走エレキギター・リードファンファーレ＋重厚D5パワーコード締め
              const solo = [
                { f: 587.33, t: 0.00, d: 0.13 },
                { f: 739.99, t: 0.11, d: 0.13 },
                { f: 880.00, t: 0.22, d: 0.15 },
                { f: 1174.66, t: 0.34, d: 0.62, bendFrom: 1046.5, vibrato: true, pinch: true }
              ];
              solo.forEach((n) => {
                this.playElectricGuitarNote(ctx, n.f, now + n.t, n.d, {
                  volume: 0.22,
                  heavy: true,
                  bendFrom: n.bendFrom,
                  vibrato: n.vibrato,
                  pinch: n.pinch
                });
              });
              this.playElectricGuitarChord(ctx, [146.83, 220.0, 293.66], now + 0.34, 0.70, {
                volume: 0.25,
                heavy: true,
                strumGap: 0.014
              });
            } else {
              // 敗北：重厚アーミング・ダイブボム＆フリジアン下降パワーコード
              this.playElectricGuitarChord(ctx, [155.56, 233.08], now, 0.22, { volume: 0.23, heavy: true, strumGap: 0.01 });
              this.playElectricGuitarChord(ctx, [146.83, 220.00], now + 0.20, 0.22, { volume: 0.23, heavy: true, strumGap: 0.01 });
              this.playElectricGuitarNote(ctx, 138.59, now + 0.40, 0.65, {
                volume: 0.25,
                heavy: true,
                bendTo: 65.41,
                vibrato: false
              });
            }
            return;
          }
          const notes = isPlayerWin ? [587.33, 739.99, 880.0, 1174.66] : [440.0, 392.0, 349.23, 293.66];
          notes.forEach((freq, idx) => {
            const now = ctx.currentTime + idx * 0.11;
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(freq, now);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(2200, now);
            lp.frequency.exponentialRampToValueAtTime(600, now + 0.3);
            g.gain.setValueAtTime(0.09, now);
            g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
            osc.connect(lp);
            lp.connect(g);
            g.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.34);
          });
        },

        // 引き分け：中立の穏やかな和音SE（決戦兵器戦はクリーン／クランチのエレキギター和音）
        playDraw() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          if (this.isOmegaAudioActive()) {
            this.playElectricGuitarChord(ctx, [293.66, 392.0, 440.0, 587.33], now, 0.62, {
              volume: 0.22,
              heavy: false,
              vibrato: true,
              strumGap: 0.022
            });
            return;
          }
          [440.0, 554.37, 659.25].forEach((freq, idx) => {
            const t = now + idx * 0.09;
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "triangle";
            osc.frequency.setValueAtTime(freq, t);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.08, t + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0008, t + 0.45);
            osc.connect(g);
            g.connect(ctx.destination);
            osc.start(t);
            osc.stop(t + 0.48);
          });
        },

        // 試作機α 解放アラート音（3.0秒：警告サイレン＋ロック解除ラッチ＋起動音）
        playUnlockAlertAlpha() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          const totalDur = 3.0;

          // 1) 警告サイレンパルス（0.0s〜1.35s：3回の鋭いアラート音）
          for (let i = 0; i < 3; i++) {
            const t0 = now + i * 0.42;
            const osc = ctx.createOscillator();
            const bp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(640, t0);
            osc.frequency.linearRampToValueAtTime(920, t0 + 0.16);
            osc.frequency.linearRampToValueAtTime(600, t0 + 0.32);
            bp.type = "bandpass";
            bp.frequency.setValueAtTime(1400, t0);
            bp.Q.setValueAtTime(2.4, t0);
            g.gain.setValueAtTime(0.001, t0);
            g.gain.linearRampToValueAtTime(0.095, t0 + 0.03);
            g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
            osc.connect(bp);
            bp.connect(g);
            g.connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + 0.36);
          }

          // 2) 1.35s：機械ボルト破断・シャッター解放インパクト
          this.triggerDiscImpact(ctx, now + 1.35, 0.36, 0.65);
          this.triggerDiscImpact(ctx, now + 1.43, 0.28, 1.35);

          // 3) 1.35s〜3.0s：サーボ起動スウィープ＋解放確認コード
          const sweep = ctx.createOscillator();
          const hp = ctx.createBiquadFilter();
          const sg = ctx.createGain();
          sweep.type = "triangle";
          sweep.frequency.setValueAtTime(420, now + 1.35);
          sweep.frequency.exponentialRampToValueAtTime(1180, now + 2.25);
          sweep.frequency.exponentialRampToValueAtTime(880, now + totalDur);
          hp.type = "highpass";
          hp.frequency.setValueAtTime(380, now + 1.35);
          sg.gain.setValueAtTime(0.001, now + 1.35);
          sg.gain.linearRampToValueAtTime(0.085, now + 1.48);
          sg.gain.exponentialRampToValueAtTime(0.0008, now + totalDur);
          sweep.connect(hp);
          hp.connect(sg);
          sg.connect(ctx.destination);
          sweep.start(now + 1.35);
          sweep.stop(now + totalDur + 0.03);

          [587.33, 880.0, 1174.66].forEach((freq, idx) => {
            const t = now + 1.55 + idx * 0.14;
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(freq, t);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.075, t + 0.03);
            g.gain.exponentialRampToValueAtTime(0.0008, now + totalDur);
            osc.connect(g);
            g.connect(ctx.destination);
            osc.start(t);
            osc.stop(now + totalDur + 0.03);
          });
        },

        // 試作機β 解放アラート音（4.0秒：αより重厚で派手な2段階警報＋多重破断＋オーバードライブ和音）
        playUnlockAlertBeta() {
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          const totalDur = 4.0;

          // 1) 0.0s〜1.52s：加速するデュアル高緊急アラート（5連発）
          for (let i = 0; i < 5; i++) {
            const t0 = now + i * 0.29;
            const oscA = ctx.createOscillator();
            const oscB = ctx.createOscillator();
            const bp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            oscA.type = "sawtooth";
            oscB.type = "square";
            const baseF = 720 + i * 65;
            oscA.frequency.setValueAtTime(baseF, t0);
            oscA.frequency.exponentialRampToValueAtTime(baseF * 1.48, t0 + 0.14);
            oscA.frequency.exponentialRampToValueAtTime(baseF * 0.92, t0 + 0.24);
            oscB.frequency.setValueAtTime(baseF * 1.5, t0);
            oscB.frequency.exponentialRampToValueAtTime(baseF * 2.0, t0 + 0.14);
            bp.type = "bandpass";
            bp.frequency.setValueAtTime(1750, t0);
            bp.Q.setValueAtTime(2.0, t0);
            g.gain.setValueAtTime(0.001, t0);
            g.gain.linearRampToValueAtTime(0.088, t0 + 0.02);
            g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.26);
            oscA.connect(bp);
            oscB.connect(bp);
            bp.connect(g);
            g.connect(ctx.destination);
            oscA.start(t0);
            oscB.start(t0);
            oscA.stop(t0 + 0.27);
            oscB.stop(t0 + 0.27);
          }

          // 2) 1.55s：多重ラッチ破断＋重厚インパクトドロップ
          this.triggerDiscImpact(ctx, now + 1.55, 0.44, 0.55);
          this.triggerDiscImpact(ctx, now + 1.63, 0.36, 1.15);
          this.triggerDiscImpact(ctx, now + 1.71, 0.32, 1.75);

          const sub = ctx.createOscillator();
          const subG = ctx.createGain();
          sub.type = "sine";
          sub.frequency.setValueAtTime(170, now + 1.55);
          sub.frequency.exponentialRampToValueAtTime(48, now + 2.35);
          subG.gain.setValueAtTime(0.001, now + 1.55);
          subG.gain.linearRampToValueAtTime(0.18, now + 1.58);
          subG.gain.exponentialRampToValueAtTime(0.001, now + 2.45);
          sub.connect(subG);
          subG.connect(ctx.destination);
          sub.start(now + 1.55);
          sub.stop(now + 2.48);

          // 3) 1.6s〜4.0s：高速アルペジオ上昇＋黄金オーバードライブ和音
          const arpNotes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98, 2093.0];
          arpNotes.forEach((freq, idx) => {
            const t = now + 1.65 + idx * 0.11;
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(freq, t);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(3400, t);
            lp.frequency.exponentialRampToValueAtTime(1100, now + totalDur);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.055, t + 0.025);
            g.gain.exponentialRampToValueAtTime(0.0007, now + totalDur);
            osc.connect(lp);
            lp.connect(g);
            g.connect(ctx.destination);
            osc.start(t);
            osc.stop(now + totalDur + 0.04);
          });

          // 4) 2.5s〜4.0s：煌めく高域シマー持続音
          const shimmer = ctx.createOscillator();
          const shG = ctx.createGain();
          shimmer.type = "triangle";
          shimmer.frequency.setValueAtTime(1046.5, now + 2.4);
          shimmer.frequency.linearRampToValueAtTime(1567.98, now + 3.2);
          shimmer.frequency.linearRampToValueAtTime(1046.5, now + totalDur);
          shG.gain.setValueAtTime(0.001, now + 2.4);
          shG.gain.linearRampToValueAtTime(0.05, now + 2.65);
          shG.gain.exponentialRampToValueAtTime(0.0006, now + totalDur);
          shimmer.connect(shG);
          shG.connect(ctx.destination);
          shimmer.start(now + 2.4);
          shimmer.stop(now + totalDur + 0.04);
        },
        omegaAlertTimer: null,
        startOmegaAlertLoop() {
          this.stopOmegaAlertLoop();
          if (!this.enabled) return;
          const playPulse = () => {
            if (!this.enabled || document.hidden) return;
            const ctx = this.ensure();
            if (!ctx) return;
            const now = ctx.currentTime;
            for (let k = 0; k < 2; k++) {
              const t = now + k * 0.42;
              const osc = ctx.createOscillator();
              const g = ctx.createGain();
              const lp = ctx.createBiquadFilter();
              osc.type = "sawtooth";
              osc.frequency.setValueAtTime(520, t);
              osc.frequency.linearRampToValueAtTime(860, t + 0.18);
              osc.frequency.linearRampToValueAtTime(480, t + 0.36);
              lp.type = "lowpass";
              lp.frequency.setValueAtTime(1900, t);
              g.gain.setValueAtTime(0.001, t);
              g.gain.linearRampToValueAtTime(0.085, t + 0.03);
              g.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
              osc.connect(lp); lp.connect(g); g.connect(ctx.destination);
              osc.start(t); osc.stop(t + 0.4);
            }
          };
          playPulse();
          this.omegaAlertTimer = setInterval(playPulse, 980);
        },
        stopOmegaAlertLoop() {
          if (this.omegaAlertTimer) {
            clearInterval(this.omegaAlertTimer);
            this.omegaAlertTimer = null;
          }
        },
        playIronWallSlam() {
          if (!this.enabled) return;
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          // Sub-bass heavy metal impact
          const sub = ctx.createOscillator();
          const subG = ctx.createGain();
          sub.type = "sine";
          sub.frequency.setValueAtTime(92, now);
          sub.frequency.exponentialRampToValueAtTime(24, now + 0.48);
          subG.gain.setValueAtTime(0.28, now);
          subG.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
          sub.connect(subG); subG.connect(ctx.destination);
          sub.start(now); sub.stop(now + 0.55);
          // Metallic clang burst
          const bufLen = Math.floor(ctx.sampleRate * 0.45);
          const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < bufLen; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.12));
          const noise = ctx.createBufferSource();
          noise.buffer = buf;
          const bp = ctx.createBiquadFilter();
          bp.type = "bandpass";
          bp.frequency.setValueAtTime(640, now);
          bp.Q.setValueAtTime(2.5, now);
          const ng = ctx.createGain();
          ng.gain.setValueAtTime(0.22, now);
          ng.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
          noise.connect(bp); bp.connect(ng); ng.connect(ctx.destination);
          noise.start(now); noise.stop(now + 0.46);
        },
        playPachinkoKyuin() {
          if (!this.enabled) return;
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          // キュイ・キュイ・キュイーーーーン！！ (3-stage rapid rising pitch sweep + high sparkle tremolo)
          const sweeps = [
            { t: 0.00, dur: 0.15, f0: 1320, f1: 3700, amp: 0.12 },
            { t: 0.18, dur: 0.15, f0: 1560, f1: 4200, amp: 0.13 },
            { t: 0.37, dur: 0.92, f0: 1760, f1: 5280, amp: 0.15 }
          ];
          sweeps.forEach((s, idx) => {
            const osc = ctx.createOscillator();
            const osc2 = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "sine";
            osc2.type = "triangle";
            osc.frequency.setValueAtTime(s.f0, now + s.t);
            osc.frequency.exponentialRampToValueAtTime(s.f1, now + s.t + (idx === 2 ? 0.34 : s.dur));
            osc2.frequency.setValueAtTime(s.f0 * 1.5, now + s.t);
            osc2.frequency.exponentialRampToValueAtTime(s.f1 * 1.25, now + s.t + (idx === 2 ? 0.34 : s.dur));
            if (idx === 2) {
              // Tremolo shimmer on final キュイーーーーン
              const lfo = ctx.createOscillator();
              const lfoG = ctx.createGain();
              lfo.frequency.setValueAtTime(28, now + s.t);
              lfoG.gain.setValueAtTime(140, now + s.t);
              lfo.connect(lfoG);
              lfoG.connect(osc.frequency);
              lfo.start(now + s.t);
              lfo.stop(now + s.t + s.dur + 0.03);
            }
            g.gain.setValueAtTime(0.001, now + s.t);
            g.gain.linearRampToValueAtTime(s.amp, now + s.t + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0008, now + s.t + s.dur);
            osc.connect(g); osc2.connect(g); g.connect(ctx.destination);
            osc.start(now + s.t); osc2.start(now + s.t);
            osc.stop(now + s.t + s.dur + 0.03); osc2.stop(now + s.t + s.dur + 0.03);
          });
        },
        playRockCrumbleFall() {
          if (!this.enabled) return;
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          const dur = 1.45;
          // Continuous low rumble (brown-ish filtered noise)
          const bufLen = Math.floor(ctx.sampleRate * dur);
          const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
          const d = buf.getChannelData(0);
          let last = 0;
          for (let i = 0; i < bufLen; i++) {
            const w = Math.random() * 2 - 1;
            last = (last + 0.08 * w) / 1.08;
            d[i] = last * 3.2;
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const lp = ctx.createBiquadFilter();
          lp.type = "lowpass";
          lp.frequency.setValueAtTime(260, now);
          lp.frequency.linearRampToValueAtTime(95, now + dur);
          const rg = ctx.createGain();
          rg.gain.setValueAtTime(0.01, now);
          rg.gain.linearRampToValueAtTime(0.24, now + 0.12);
          rg.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(lp); lp.connect(rg); rg.connect(ctx.destination);
          src.start(now); src.stop(now + dur + 0.04);

          // Falling rock boulders impacts (ゴロゴロ・ドドド)
          for (let k = 0; k < 10; k++) {
            const t = now + k * 0.12 + Math.random() * 0.04;
            const o = ctx.createOscillator();
            const og = ctx.createGain();
            o.type = "triangle";
            o.frequency.setValueAtTime(110 + Math.random() * 65, t);
            o.frequency.exponentialRampToValueAtTime(32, t + 0.14);
            og.gain.setValueAtTime(0.11, t);
            og.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
            o.connect(og); og.connect(ctx.destination);
            o.start(t); o.stop(t + 0.16);
          }
        },
        playGoldButtonCrash() {
          if (!this.enabled) return;
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          // 0.34s落下アニメーションの着弾瞬間に衝突SEを完全同期
          const drop = ctx.createOscillator();
          const dg = ctx.createGain();
          drop.type = "sine";
          drop.frequency.setValueAtTime(760, now);
          drop.frequency.exponentialRampToValueAtTime(110, now + 0.34);
          dg.gain.setValueAtTime(0.07, now);
          dg.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
          drop.connect(dg); dg.connect(ctx.destination);
          drop.start(now); drop.stop(now + 0.36);

          const tImp = now + 0.34;
          const sub = ctx.createOscillator();
          const sg = ctx.createGain();
          sub.type = "sine";
          sub.frequency.setValueAtTime(84, tImp);
          sub.frequency.exponentialRampToValueAtTime(22, tImp + 0.55);
          sg.gain.setValueAtTime(0.32, tImp);
          sg.gain.exponentialRampToValueAtTime(0.001, tImp + 0.58);
          sub.connect(sg); sg.connect(ctx.destination);
          sub.start(tImp); sub.stop(tImp + 0.6);
        },
        playOmegaFanfare() {
          if (!this.enabled) return;
          const ctx = this.ensure();
          if (!ctx) return;
          const now = ctx.currentTime;
          // Heroic brass fanfare (2.0s)
          const notes = [
            { t: 0.00, f: 523.25, d: 0.22 }, // C5
            { t: 0.16, f: 659.25, d: 0.22 }, // E5
            { t: 0.32, f: 783.99, d: 0.24 }, // G5
            { t: 0.52, f: 1046.50, d: 1.45 }, // C6
            { t: 0.52, f: 783.99, d: 1.45 }, // G5 harmony
            { t: 0.52, f: 523.25, d: 1.45 }  // C5 harmony
          ];
          notes.forEach((n) => {
            const osc = ctx.createOscillator();
            const lp = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(n.f, now + n.t);
            lp.type = "lowpass";
            lp.frequency.setValueAtTime(2800, now + n.t);
            g.gain.setValueAtTime(0.001, now + n.t);
            g.gain.linearRampToValueAtTime(0.075, now + n.t + 0.03);
            g.gain.exponentialRampToValueAtTime(0.0008, now + n.t + n.d);
            osc.connect(lp); lp.connect(g); g.connect(ctx.destination);
            osc.start(now + n.t); osc.stop(now + n.t + n.d + 0.04);
          });
          // Crackling electric sparks over 2.0s
          for (let k = 0; k < 14; k++) {
            const t = now + k * 0.13 + Math.random() * 0.04;
            const bLen = Math.floor(ctx.sampleRate * 0.045);
            const buf = ctx.createBuffer(1, bLen, ctx.sampleRate);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < bLen; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bLen * 0.35));
            const s = ctx.createBufferSource();
            s.buffer = buf;
            const hp = ctx.createBiquadFilter();
            hp.type = "highpass";
            hp.frequency.setValueAtTime(3200, t);
            const sg = ctx.createGain();
            sg.gain.setValueAtTime(0.09, t);
            sg.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
            s.connect(hp); hp.connect(sg); sg.connect(ctx.destination);
            s.start(t); s.stop(t + 0.05);
          }
        }
      };

      // ゲーム状態
      // ================================================================
      // 15言語ローカライズ辞書（リキッドリバーシ準拠 LANG_ORDER）
      // ================================================================
      const state = {
        screen: "home",
        boardSize: 6,
        rotationMode: "cw",
        mode: "cpu",
        difficulty: "normal",
        playerColor: BLACK,
        viewMode: "angled",
        tilt: 1,
        targetTilt: 1,
        showGuide: true,

        board: [],
        turn: BLACK,
        moveCount: 0,
        shiftCount: 0,
        gameOver: false,
        busy: false,
        sessionId: 0,
        hoverCell: null,
        lastMove: null,
        anim: null,
        cpuTimer: null,
        passTimer: null,
        cpuUndoHistory: [],
        cpuUndoCount: 0,

        // トップ画面外周オレンジ矢印の回転ステップ状態
        homePerimeterTarget: 0,
        homePerimeterPos: 0,
        homePerimeterPulse: 0,
        homePerimeterRedUntil: 0,

        // 2段階解放状態（強者/最強撃破 -> 試作機α解放、試作機α撃破 -> 試作機β解放）
        protoAlphaUnlocked: false,
        protoBetaUnlocked: false,
        protoOmegaUnlocked: false,
        justUnlockedKey: "",
        pendingUnlockAnim: null,
        unlockVisualHold: null,
        unlockAnim: null,
        unlockSafetyTimer: null,
        online: {
          active: false,
          roomId: "",
          myColor: BLACK,
          isHost: false,
          waiting: false,
          openRooms: [],
          peerId: Math.random().toString(36).slice(2, 10),
        },
      };

      const PROTO_UNLOCK_KEY = "rotation_reversi_proto_alpha_unlocked_v1";
      const PROTO_BETA_UNLOCK_KEY = "rotation_reversi_proto_beta_unlocked_v1";
      const PROTO_OMEGA_UNLOCK_KEY = "rotation_reversi_proto_omega_unlocked_v1";
      const LEGACY_UNLOCK_KEYS = {
        alpha: "clockwise_othello_proto_alpha_unlocked_v1",
        beta: "clockwise_othello_proto_beta_unlocked_v1",
        omega: "clockwise_othello_proto_omega_unlocked_v1"
      };
      function loadProtoUnlock() {
        try {
          state.protoAlphaUnlocked = localStorage.getItem(PROTO_UNLOCK_KEY) === "1" || localStorage.getItem(LEGACY_UNLOCK_KEYS.alpha) === "1";
          state.protoBetaUnlocked = localStorage.getItem(PROTO_BETA_UNLOCK_KEY) === "1" || localStorage.getItem(LEGACY_UNLOCK_KEYS.beta) === "1";
          state.protoOmegaUnlocked = localStorage.getItem(PROTO_OMEGA_UNLOCK_KEY) === "1" || localStorage.getItem(LEGACY_UNLOCK_KEYS.omega) === "1";
        } catch (e) {
          state.protoAlphaUnlocked = false;
          state.protoBetaUnlocked = false;
          state.protoOmegaUnlocked = false;
        }
      }
      function saveProtoOmegaUnlock() {
        state.protoOmegaUnlocked = true;
        try { localStorage.setItem(PROTO_OMEGA_UNLOCK_KEY, "1"); } catch (e) {}
      }
      function saveProtoUnlock() {
        state.protoAlphaUnlocked = true;
        try { localStorage.setItem(PROTO_UNLOCK_KEY, "1"); } catch (e) {}
      }
      function saveProtoBetaUnlock() {
        state.protoBetaUnlocked = true;
        try { localStorage.setItem(PROTO_BETA_UNLOCK_KEY, "1"); } catch (e) {}
      }

      function getCpuColor() {
        return state.playerColor === BLACK ? WHITE : BLACK;
      }

      // DOM Elements
      const screenHome = document.getElementById("screen-home");
      const screenGame = document.getElementById("screen-game");
      const screenResult = document.getElementById("screen-result");

      const ambientCanvas = document.getElementById("ambient-canvas");
      const ambientCtx = ambientCanvas.getContext("2d");
      const emblemCanvas = document.getElementById("home-emblem-canvas");
      const emblemCtx = emblemCanvas.getContext("2d");

      const canvas = document.getElementById("othello-canvas");
      const ctx = canvas.getContext("2d");
      const shiftFlash = document.getElementById("shift-flash");
      const resultSnapshotCanvas = document.getElementById("result-snapshot-canvas");
      const resultSnapshotCtx = resultSnapshotCanvas.getContext("2d");
      const resultReplayButton = document.getElementById("btn-result-replay");
      let resultSnapshotTime = 0;
      let resultReveal = null;

      // Home controls
      const homeBtnLang = document.getElementById("home-btn-lang");
      const modalLang = document.getElementById("modal-lang");
      const btnCloseLang = document.getElementById("btn-close-lang");
      const btnLangOk = document.getElementById("btn-lang-ok");
      const elLangGrid = document.getElementById("lang-grid");
      const homeRotBtns = document.querySelectorAll(".home-rot-btn");
      const homeSizeBtns = Array.from(document.querySelectorAll(".home-size-btn"));
      const homeModeBtns = Array.from(document.querySelectorAll(".home-mode-btn"));
      const homeDiffBtns = Array.from(document.querySelectorAll(".home-diff-btn"));
      const homeColorBtns = Array.from(document.querySelectorAll(".home-color-btn"));
      const homeViewBtns = Array.from(document.querySelectorAll(".home-view-btn"));
      const elHomeSizeRuleNote = document.getElementById("home-size-rule-note");
      const elHomeCpuSettings = document.getElementById("home-cpu-settings");
      const elHomeOnlineSettings = document.getElementById("home-online-settings");
      const btnOnlineResume = document.getElementById("btn-online-resume");
      const btnOnlineCreate = document.getElementById("btn-online-create");
      const elOnlineRoomInput = document.getElementById("online-room-input");
      const btnOnlineJoin = document.getElementById("btn-online-join");
      const elOnlineStatusNote = document.getElementById("online-status-note");
      const modalOnlineColor = document.getElementById("modal-online-color");
      const btnCloseOnlineColor = document.getElementById("btn-close-online-color");
      const btnPickOnlineBlack = document.getElementById("btn-pick-online-black");
      const btnPickOnlineWhite = document.getElementById("btn-pick-online-white");
      const modalOnlineWait = document.getElementById("modal-online-wait");
      const btnCopyRoomId = document.getElementById("btn-copy-room-id");
      const elOnlineWaitHint = document.getElementById("online-wait-hint");
      const btnCancelOnlineWait = document.getElementById("btn-cancel-online-wait");
      const elBoardSlot = document.getElementById("board-slot");
      const elBoardWrapper = document.getElementById("board-wrapper");
      const btnStartGame = document.getElementById("btn-start-game");
      const homeBtnSound = document.getElementById("home-btn-sound");
      const homeBtnRules = document.getElementById("home-btn-rules");

      // Game controls
      const gameBtnHome = document.getElementById("game-btn-home");
      const gameBtnReset = document.getElementById("game-btn-reset");
      const gameBtnUndo = document.getElementById("game-btn-undo");
      const gameBtnRules = document.getElementById("game-btn-rules");
      const btnViewAngled = document.getElementById("view-angled");
      const btnViewTop = document.getElementById("view-top");
      const btnGuide = document.getElementById("btn-guide");
      const btnSound = document.getElementById("btn-sound");

      const elHudBlack = document.getElementById("hud-black");
      const elHudWhite = document.getElementById("hud-white");
      const elHudBlackLabel = document.getElementById("hud-black-label");
      const elHudWhiteLabel = document.getElementById("hud-white-label");
      const elScoreBlack = document.getElementById("score-black");
      const elScoreWhite = document.getElementById("score-white");
      const elTurnText = document.getElementById("turn-text");
      const elShiftBadge = document.getElementById("shift-badge");
      const elBarBlack = document.getElementById("bar-black");
      const elBarWhite = document.getElementById("bar-white");

      // Center Pass Overlay
      const elPassOverlay = document.getElementById("pass-overlay");
      const elPassCard = document.getElementById("pass-card");
      const elPassDiscIcon = document.getElementById("pass-disc-icon");
      const elPassTitle = document.getElementById("pass-title");

      // Post-Game Bar
      const elResultWaitBar = document.getElementById("result-wait-bar");
      const elResultWaitTitle = document.getElementById("result-wait-title");
      const btnOpenResult = document.getElementById("btn-open-result");

      // Result controls
      const elResultKicker = document.getElementById("result-kicker");
      const elResultTitle = document.getElementById("result-title");
      const elResultSubtitle = document.getElementById("result-subtitle");
      const elResUndoStat = document.getElementById("res-undo-stat");
      const elResStatUndo = document.getElementById("res-stat-undo");
      const elResultUnlockNote = document.getElementById("result-unlock-note");
      const btnProtoAlpha = document.getElementById("btn-proto-alpha");
      const btnProtoBeta = document.getElementById("btn-proto-beta");
      const btnProtoOmega = document.getElementById("btn-proto-omega");
      const elOmegaStage = document.getElementById("omega-unlock-stage");
      const elOmegaBlackout = document.getElementById("omega-blackout");
      const elOmegaOrangePulse = document.getElementById("omega-orange-pulse");
      const elOmegaRedBtnWrap = document.getElementById("omega-red-btn-wrap");
      const btnOmegaEnemy = document.getElementById("btn-omega-enemy");
      const elOmegaIronWall = document.getElementById("omega-iron-wall");
      const elOmegaWallBody = document.getElementById("omega-wall-body");
      const elOmegaWallVisorGlow = document.getElementById("omega-wall-visor-glow");
      const elOmegaWallCore = document.getElementById("omega-wall-core");
      const elOmegaKyuinFlash = document.getElementById("omega-kyuin-flash");
      const elOmegaFallingGoldBtn = document.getElementById("omega-falling-gold-btn");
      const elOmegaFxCanvas = document.getElementById("omega-fx-canvas");
      const elUnlockOverlay = document.getElementById("unlock-overlay");
      const elUnlockFlashVeil = document.getElementById("unlock-flash-veil");
      const elUnlockBanner = document.getElementById("unlock-banner");
      const elUnlockBannerKicker = document.getElementById("unlock-banner-kicker");
      const elUnlockBannerTitle = document.getElementById("unlock-banner-title");
      const elUnlockBannerSub = document.getElementById("unlock-banner-sub");
      const protoLockIcon = document.getElementById("proto-lock-icon");
      const protoCoreDot = document.getElementById("proto-core-dot");
      const protoStatusTag = document.getElementById("proto-status-tag");
      const protoBetaLockIcon = document.getElementById("proto-beta-lock-icon");
      const protoBetaCoreDot = document.getElementById("proto-beta-core-dot");
      const protoBetaStatusTag = document.getElementById("proto-beta-status-tag");
      const elResLabelBlack = document.getElementById("res-label-black");
      const elResLabelWhite = document.getElementById("res-label-white");
      const elFinalBlack = document.getElementById("final-black");
      const elFinalWhite = document.getElementById("final-white");
      const elResBarBlack = document.getElementById("res-bar-black");
      const elResBarWhite = document.getElementById("res-bar-white");
      const elResStatSize = document.getElementById("res-stat-size");
      const elResStatMoves = document.getElementById("res-stat-moves");
      const elResStatShifts = document.getElementById("res-stat-shifts");
      const btnPlayAgain = document.getElementById("btn-play-again");
      const btnInspectBoard = document.getElementById("btn-inspect-board");
      const btnResultHome = document.getElementById("btn-result-home");

      // Rules modal
      const modalRules = document.getElementById("modal-rules");
      const btnCloseRules = document.getElementById("btn-close-rules");
      const btnRulesOk = document.getElementById("btn-rules-ok");

      let rafId = null;

      // Background Pulse Ripples & Unlock FX Particles
      const ripples = [];
      const unlockSparks = [];
      const unlockRays = [];
      function spawnRippleFromElement(el, color = "rgba(16, 185, 129, 0.3)") {
        if (!el) return;
        const rect = el.getBoundingClientRect();
        ripples.push({
          x: rect.left + rect.width * 0.5,
          y: rect.top + rect.height * 0.5,
          r: 8,
          maxR: Math.max(window.innerWidth, window.innerHeight) * 0.36,
          alpha: 0.38,
          color
        });
      }

      // 画面中心に色連動の自動パス案内を表示
      function showCenterPassBanner(passedPlayer, onFinish) {
        const activeSession = state.sessionId;
        if (state.passTimer) clearTimeout(state.passTimer);

        const t = T();
        document.getElementById("pass-kicker").textContent = t.autoPass;
        document.getElementById("pass-sub").textContent = t.passSub;
        if (passedPlayer === BLACK) {
          elPassCard.className = "pass-overlay-anim px-7 py-4 rounded-xl border-2 border-neutral-400/75 bg-neutral-950/92 text-neutral-100 shadow-[0_20px_50px_rgba(0,0,0,0.85)] flex items-center gap-4 backdrop-blur-md";
          elPassDiscIcon.className = "w-8 h-8 rounded-full bg-gradient-to-br from-neutral-600 to-black border-2 border-neutral-300 shrink-0 shadow-lg";
          elPassTitle.textContent = t.blackPass;
        } else {
          elPassCard.className = "pass-overlay-anim px-7 py-4 rounded-xl border-2 border-neutral-600/80 bg-neutral-100/95 text-neutral-950 shadow-[0_20px_50px_rgba(0,0,0,0.75)] flex items-center gap-4 backdrop-blur-md";
          elPassDiscIcon.className = "w-8 h-8 rounded-full bg-gradient-to-br from-white to-neutral-300 border-2 border-neutral-700 shrink-0 shadow-lg";
          elPassTitle.textContent = t.whitePass;
        }

        elPassOverlay.classList.remove("hidden");
        void elPassCard.offsetWidth;

        state.passTimer = setTimeout(() => {
          state.passTimer = null;
          elPassOverlay.classList.add("hidden");
          if (state.sessionId === activeSession && onFinish) onFinish();
        }, 1350);
      }

      function spawnUnlockBurst(el, isBeta) {
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const maxR = Math.max(window.innerWidth, window.innerHeight) * (isBeta ? 0.72 : 0.48);

        // Shockwave rings (Home-only; ordinary ambient ripples share the list).
        const ringColors = isBeta
          ? ["rgba(250, 204, 21, 0.95)", "rgba(239, 68, 68, 0.9)", "rgba(255, 255, 255, 0.85)", "rgba(249, 115, 22, 0.85)"]
          : ["rgba(239, 68, 68, 0.9)", "rgba(249, 115, 22, 0.8)"];
        ringColors.forEach((col, i) => {
          ripples.push({
            homeUnlock: true,
            x: cx,
            y: cy,
            r: 10 + i * 18,
            maxR: maxR * (1 - i * 0.12),
            alpha: isBeta ? 0.92 : 0.78,
            color: col,
            speed: isBeta ? (12.5 - i * 1.4) : (9.5 - i * 1.2),
            width: isBeta ? 3.2 : 2.4
          });
        });

        // Metallic & plasma sparks
        const sparkCount = isBeta ? 60 : 26;
        for (let i = 0; i < sparkCount; i++) {
          const ang = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.28;
          const spd = (isBeta ? 4.2 : 2.8) + Math.random() * (isBeta ? 9.5 : 5.5);
          const palette = isBeta
            ? ["#fef08a", "#facc15", "#fb923c", "#ef4444", "#ffffff"]
            : ["#f87171", "#fb923c", "#fef08a"];
          unlockSparks.push({
            x: cx + (Math.random() - 0.5) * rect.width * 0.5,
            y: cy + (Math.random() - 0.5) * rect.height * 0.4,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - (isBeta ? 1.2 : 0.4),
            size: (isBeta ? 2.4 : 1.8) + Math.random() * (isBeta ? 3.2 : 2.0),
            alpha: 1.0,
            decay: isBeta ? (0.012 + Math.random() * 0.012) : (0.02 + Math.random() * 0.016),
            color: palette[i % palette.length]
          });
        }

        // Extra radial energy rays for Beta
        if (isBeta) {
          for (let i = 0; i < 14; i++) {
            const ang = (Math.PI * 2 * i) / 14 + Math.random() * 0.14;
            unlockRays.push({
              x: cx,
              y: cy,
              angle: ang,
              len: 20,
              maxLen: maxR * (0.55 + Math.random() * 0.35),
              alpha: 0.95,
              color: i % 2 === 0 ? "#facc15" : "#ef4444"
            });
          }
        }
      }

      function isTimedHomeUnlock(ua) {
        return ua?.type === "alpha" || ua?.type === "beta";
      }

      function clearHomeUnlockSafety() {
        if (state.unlockSafetyTimer !== null) clearTimeout(state.unlockSafetyTimer);
        state.unlockSafetyTimer = null;
      }

      function armHomeUnlockSafety(ua, now) {
        clearHomeUnlockSafety();
        if (state.screen !== "home" || state.unlockAnim !== ua || document.hidden || ua.pausedAt !== null) return;
        const token = setTimeout(() => {
          if (state.unlockSafetyTimer !== token || state.unlockAnim !== ua || state.screen !== "home") return;
          state.unlockSafetyTimer = null;
          if (!document.hidden && ua.pausedAt === null) finishHomeUnlockSequence();
        }, Math.max(0, ua.startTime + ua.duration + 60 - now));
        state.unlockSafetyTimer = token;
      }

      function homeUnlockFrameBlocked(now) {
        const ua = state.unlockAnim;
        return isTimedHomeUnlock(ua) && (document.hidden || ua.pausedAt !== null || now < ua.paintNotBefore);
      }

      function syncHomeUnlockVisibility(now) {
        const ua = state.unlockAnim;
        if (state.screen !== "home" || !isTimedHomeUnlock(ua)) return;
        if (document.hidden) {
          ua.pausedAt ??= now;
          clearHomeUnlockSafety();
        } else if (ua.pausedAt !== null) {
          const gap = Math.max(0, now - Math.max(ua.pausedAt, ua.startTime));
          if (state.homePerimeterRedUntil === ua.startTime + ua.duration) state.homePerimeterRedUntil += gap;
          ua.startTime += gap;
          ua.lastEmberAt += gap;
          ua.paintNotBefore = now;
          ua.pausedAt = null;
          armHomeUnlockSafety(ua, now);
        }
      }

      function finishHomeUnlockSequence() {
        clearHomeUnlockSafety();
        state.unlockAnim = null;
        state.cancelUnlock = null;
        state.unlockVisualHold = null;
        elUnlockOverlay.classList.add("hidden");
        elUnlockOverlay.classList.remove("flex");
        elUnlockFlashVeil.style.opacity = "0";
        btnProtoAlpha.classList.remove("unlock-shake-alpha", "unlock-glow-alpha");
        btnProtoBeta.classList.remove("unlock-shake-beta", "unlock-glow-beta");
        screenHome.classList.remove("unlock-screen-shake");
        AudioFX.bgmSuppressed = false;
        syncHomeUI();
        if (AudioFX.bgmEnabled) AudioFX.startBgmIfEnabled();
      }

      function triggerOmegaUnlockSequence() {
        if (state.unlockAnim?.type === "omega") return;
        if (state.unlockSafetyTimer) clearTimeout(state.unlockSafetyTimer);
        const t = T();
        const timers = [];
        let fxRaf = 0;
        let fallRaf = 0;
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        const fitStage = () => {
          const viewport = window.visualViewport;
          const ready = viewport && Math.abs(viewport.scale - 1) <= 0.01;
          Object.assign(elOmegaStage.style, {
            left: `${ready ? viewport.offsetLeft : 0}px`,
            top: `${ready ? viewport.offsetTop : 0}px`,
            width: `${ready ? viewport.width : window.innerWidth}px`,
            height: `${ready ? viewport.height : window.innerHeight}px`
          });
        };
        const anchor = () => {
          const stage = elOmegaStage.getBoundingClientRect();
          const target = btnProtoOmega.getBoundingClientRect();
          return {left:target.left-stage.left,top:target.top-stage.top,width:target.width,height:target.height};
        };
        fitStage();
        window.addEventListener("resize", fitStage);
        window.visualViewport?.addEventListener("resize", fitStage);
        window.visualViewport?.addEventListener("scroll", fitStage);

        state.unlockVisualHold = "omega";
        state.unlockAnim = { type: "omega", awaitingTap: false, phase: 1, startTime: performance.now(), duration: 60000 };
        syncHomeUI();

        // Prepare labels
        const redLbl = document.getElementById("omega-red-btn-label");
        const goldLbl = document.getElementById("omega-falling-gold-label");
        const goldTag = document.getElementById("omega-falling-gold-tag");
        if (redLbl) redLbl.textContent = t.omegaAlertBtn;
        if (goldLbl) goldLbl.textContent = t.diffOmega;
        if (goldTag) goldTag.textContent = t.omegaTag;

        // Reset stage elements
        elOmegaStage.classList.remove("hidden");
        elOmegaBlackout.style.opacity = "0";
        elOmegaOrangePulse.classList.add("hidden");
        elOmegaRedBtnWrap.classList.add("hidden");
        elOmegaRedBtnWrap.classList.remove("flex");
        elOmegaIronWall.classList.add("hidden");
        elOmegaIronWall.classList.remove("flex");
        elOmegaWallBody.classList.remove("omega-wall-rumble");
        elOmegaIronWall.style.transition = "none";
        elOmegaIronWall.style.transform = "translateY(-108%)";
        elOmegaKyuinFlash.style.opacity = "0";
        elOmegaWallVisorGlow.className = "w-full h-full bg-red-600 opacity-85 transition-all duration-150";
        elOmegaWallCore.className = "w-12 h-12 rounded-full bg-red-600/90 shadow-[0_0_24px_#ef4444] transition-all duration-150";
        elOmegaFallingGoldBtn.classList.add("hidden");
        elOmegaFxCanvas.classList.add("hidden");

        // Phase 1: BGMを停止しアラート開始 (鳴りっぱなし)
        AudioFX.bgmSuppressed = true;
        AudioFX.stopBgm();
        AudioFX.startOmegaAlertLoop();
        state.homePerimeterRedUntil = performance.now() + 20000;
        state.homePerimeterPulse = 1.0;

        // Phase 2: 画面真っ暗 (0.45s後)
        timers.push(setTimeout(() => {
          elOmegaBlackout.style.opacity = "1";
        }, 450));

        // Phase 3: 画面全体オレンジ点滅（ゆっくり）アラート (1.25s後)
        timers.push(setTimeout(() => {
          elOmegaOrangePulse.classList.remove("hidden");
        }, 1250));

        // Phase 4: 点滅する巨大な赤いボタン「強敵出現」出現 (2.4s後)
        timers.push(setTimeout(() => {
          elOmegaRedBtnWrap.classList.remove("hidden");
          elOmegaRedBtnWrap.classList.add("flex");
          if (state.unlockAnim) state.unlockAnim.awaitingTap = true;
          btnOmegaEnemy.focus({preventScroll:true});
        }, 2400));

        const finishOmega = (focus = true) => {
          timers.forEach((id) => clearTimeout(id));
          if (fxRaf) cancelAnimationFrame(fxRaf);
          if (fallRaf) cancelAnimationFrame(fallRaf);
          window.removeEventListener("resize", fitStage);
          window.visualViewport?.removeEventListener("resize", fitStage);
          window.visualViewport?.removeEventListener("scroll", fitStage);
          btnOmegaEnemy.removeEventListener("click", onRedBtnTap);
          AudioFX.stopOmegaAlertLoop();
          screenHome.classList.remove("omega-screen-quake");
          elOmegaStage.classList.add("hidden");
          elOmegaFxCanvas.classList.add("hidden");
          elOmegaFallingGoldBtn.classList.add("hidden");
          btnProtoOmega.style.visibility = "";
          state.unlockAnim = null;
          state.cancelUnlock = null;
          state.unlockVisualHold = null;
          AudioFX.bgmSuppressed = false;
          syncHomeUI();
          if (focus) btnProtoOmega.focus({preventScroll:true});
          if (AudioFX.bgmEnabled) AudioFX.startBgmIfEnabled();
        };

        state.cancelUnlock = () => finishOmega(false);

        // Lightning canvas renderer for Phase 9 (2.0s electric discharge around landed gold button)
        const startLightning2Sec = () => {
          elOmegaFxCanvas.classList.remove("hidden");
          const fctx = elOmegaFxCanvas.getContext("2d");
          if (!fctx || reduced) {
            elOmegaFxCanvas.classList.add("hidden");
            timers.push(setTimeout(finishOmega, 2000));
            return;
          }
          let targetRect = anchor();
          let cx = targetRect.left + targetRect.width / 2;
          let cy = targetRect.top + targetRect.height / 2;
          const particles = [];
          for (let i = 0; i < 64; i++) {
            const a = Math.random() * Math.PI * 2;
            const spd = 2.5 + Math.random() * 8.5;
            particles.push({
              x: cx + (Math.random() - 0.5) * targetRect.width * 0.85,
              y: cy + (Math.random() - 0.5) * targetRect.height * 0.6,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd - 1.5,
              life: 1.0,
              decay: 0.014 + Math.random() * 0.018,
              color: i % 3 === 0 ? "#ffffff" : (i % 3 === 1 ? "#fde047" : "#38bdf8")
            });
          }

          const t0 = performance.now();
          const drawBolt = (x1, y1, x2, y2, depth, color, lw) => {
            fctx.beginPath();
            fctx.moveTo(x1, y1);
            const segs = 7;
            for (let s = 1; s < segs; s++) {
              const frac = s / segs;
              const jx = (Math.random() - 0.5) * 34;
              const jy = (Math.random() - 0.5) * 34;
              fctx.lineTo(x1 + (x2 - x1) * frac + jx, y1 + (y2 - y1) * frac + jy);
            }
            fctx.lineTo(x2, y2);
            fctx.strokeStyle = color;
            fctx.lineWidth = lw;
            fctx.shadowColor = color;
            fctx.shadowBlur = 14;
            fctx.stroke();
          };

          const loop = (now) => {
            const elapsed = now - t0;
            const stage = elOmegaStage.getBoundingClientRect();
            const w = stage.width;
            const h = stage.height;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const bw = Math.floor(w * dpr), bh = Math.floor(h * dpr);
            if (elOmegaFxCanvas.width !== bw || elOmegaFxCanvas.height !== bh) {
              elOmegaFxCanvas.width = bw;
              elOmegaFxCanvas.height = bh;
            }
            fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            targetRect = anchor();
            const nx = targetRect.left + targetRect.width / 2;
            const ny = targetRect.top + targetRect.height / 2;
            for (const p of particles) { p.x += nx - cx; p.y += ny - cy; }
            cx = nx; cy = ny;
            if (elapsed >= 2000) {
              fctx.clearRect(0, 0, w, h);
              finishOmega();
              return;
            }
            fctx.clearRect(0, 0, w, h);
            const intensity = Math.max(0.15, 1 - elapsed / 2100);
            // Electric bolts radiating from the gold button
            const boltCount = Math.ceil(6 * intensity);
            for (let b = 0; b < boltCount; b++) {
              const sx = targetRect.left + Math.random() * targetRect.width;
              const sy = targetRect.top + Math.random() * targetRect.height;
              const ang = Math.random() * Math.PI * 2;
              const dist = 70 + Math.random() * Math.min(w, h) * 0.36;
              const ex = sx + Math.cos(ang) * dist;
              const ey = sy + Math.sin(ang) * dist;
              drawBolt(sx, sy, ex, ey, 1, b % 2 === 0 ? "rgba(254, 240, 138, 0.95)" : "rgba(56, 189, 248, 0.92)", b % 2 === 0 ? 2.6 : 1.8);
              drawBolt(sx, sy, ex, ey, 1, "rgba(255, 255, 255, 0.95)", 1.0);
            }
            // Sparks
            fctx.shadowBlur = 0;
            for (const p of particles) {
              p.x += p.vx;
              p.y += p.vy;
              p.vy += 0.16;
              p.life -= p.decay;
              if (p.life > 0) {
                fctx.globalAlpha = Math.max(0, p.life);
                fctx.fillStyle = p.color;
                fctx.fillRect(p.x, p.y, 3.2, 3.2);
              }
            }
            fctx.globalAlpha = 1;
            fxRaf = requestAnimationFrame(loop);
          };
          fxRaf = requestAnimationFrame(loop);
        };

        // Phase 5: 「強敵出現」ボタンをタップ
        const onRedBtnTap = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!state.unlockAnim || !state.unlockAnim.awaitingTap) return;
          state.unlockAnim.awaitingTap = false;
          btnOmegaEnemy.removeEventListener("click", onRedBtnTap);
          AudioFX.playTap();

          elOmegaRedBtnWrap.classList.add("hidden");
          elOmegaRedBtnWrap.classList.remove("flex");

          // Phase 6: 巨大な鉄のロボットの壁が画面最上部から最下部へ落下し全体を覆って停止（アラートは鳴りっぱなし！）
          elOmegaIronWall.classList.remove("hidden");
          elOmegaIronWall.classList.add("flex");
          void elOmegaIronWall.offsetHeight;
          elOmegaIronWall.style.transition = "transform 0.42s cubic-bezier(0.22, 0.85, 0.32, 1)";
          elOmegaIronWall.style.transform = "translateY(0%)";

          timers.push(setTimeout(() => {
            AudioFX.playIronWallSlam();
            if (!reduced) elOmegaWallBody.classList.add("omega-wall-rumble");
          }, 420));

          timers.push(setTimeout(() => {
            elOmegaWallBody.classList.remove("omega-wall-rumble");
          }, 720));

          // Phase 7: パチンコのキュイキュイキュイーンなSE (1.35s後)
          timers.push(setTimeout(() => {
            AudioFX.stopOmegaAlertLoop();
            AudioFX.playPachinkoKyuin();
            elOmegaWallVisorGlow.className = "w-full h-full bg-yellow-300 shadow-[0_0_24px_#fde047]";
            elOmegaWallCore.className = "w-14 h-14 rounded-full bg-yellow-200 shadow-[0_0_48px_#fde047]";
            if (!reduced) {
              elOmegaKyuinFlash.style.opacity = "0.85";
              timers.push(setTimeout(() => { elOmegaKyuinFlash.style.opacity = "0.25"; }, 140));
              timers.push(setTimeout(() => { elOmegaKyuinFlash.style.opacity = "0.95"; }, 260));
              timers.push(setTimeout(() => { elOmegaKyuinFlash.style.opacity = "0"; }, 780));
            }
          }, 1350));

          // Phase 8: 鉄の扉が画面最下部に落ちて消えていく（岩が崩れるようなSE）(2.75s後)
          timers.push(setTimeout(() => {
            // Ensure home screen is visible underneath with Omega slot reserved (hidden visually until impact)
            elOmegaBlackout.style.opacity = "0";
            elOmegaOrangePulse.classList.add("hidden");
            state.mode = "cpu";
            state.unlockVisualHold = null;
            syncHomeUI();
            btnProtoOmega.style.visibility = "hidden";

            AudioFX.playRockCrumbleFall();
            if (!reduced) elOmegaWallBody.classList.add("omega-wall-rumble");
            elOmegaIronWall.style.transition = "transform 1.38s cubic-bezier(0.45, 0.05, 0.75, 0.25)";
            elOmegaIronWall.style.transform = "translateY(112%)";
            // Measure from the actual exit, even when the main thread delayed phase 8.
            // Keep the normal 1.5 s interval. On slow frames wait for the wall to clear
            // the stage, with a bounded fallback if the transition was interrupted.
            const deadline = performance.now() + 3200;
            const afterExit = () => {
              if (!reduced && performance.now() < deadline &&
                  elOmegaIronWall.getBoundingClientRect().top < elOmegaStage.getBoundingClientRect().bottom) {
                fallRaf = requestAnimationFrame(afterExit);
                return;
              }
              dropGoldButton();
            };
            timers.push(setTimeout(() => { fallRaf = requestAnimationFrame(afterExit); }, 1500));
          }, 2750));

          // Phase 9: 上から「回転駒型決戦兵器」の金色のボタンが画面上部端から落ちて（墜落SE）所定位置に収まり、2秒揺れて電気を迸らせ（ファンファーレ）定着！
          const dropGoldButton = () => {
            elOmegaIronWall.classList.add("hidden");
            elOmegaIronWall.classList.remove("flex");
            elOmegaWallBody.classList.remove("omega-wall-rumble");
            elOmegaFallingGoldBtn.classList.remove("hidden");
            const fallMs = 340;
            const tFall = performance.now();
            const slotLabel = document.getElementById("proto-omega-label");
            const slotTag = document.getElementById("proto-omega-tag");
            let layoutKey = "";
            AudioFX.playGoldButtonCrash();
            const fall = (now) => {
              const rect = anchor();
              const key = `${rect.width}:${rect.height}`;
              if (layoutKey !== key) {
                layoutKey = key;
                const style = getComputedStyle(btnProtoOmega);
                for (const property of ["fontSize", "letterSpacing", "columnGap", "paddingLeft", "paddingRight"]) {
                  elOmegaFallingGoldBtn.style[property] = style[property];
                }
                if (goldLbl && slotLabel) goldLbl.style.fontSize = getComputedStyle(slotLabel).fontSize;
                if (goldTag && slotTag) goldTag.style.display = slotTag.getBoundingClientRect().width <= 2 ? "none" : "";
              }
              const progress = Math.min(1, Math.max(0, (now - tFall) / fallMs));
              const startY = -Math.max(56, rect.height + 16);
              const top = reduced ? rect.top : startY + (rect.top - startY) * progress ** 1.8;
              Object.assign(elOmegaFallingGoldBtn.style, {
                left: `${rect.left}px`, top: `${top}px`, width: `${rect.width}px`, height: `${rect.height}px`
              });
              if (progress < 1) { fallRaf = requestAnimationFrame(fall); return; }
              elOmegaFallingGoldBtn.classList.add("hidden");
              btnProtoOmega.style.visibility = "visible";
              state.difficulty = "proto_omega";
              syncHomeUI();
              if (!reduced) screenHome.classList.add("omega-screen-quake");
              AudioFX.playOmegaFanfare();
              startLightning2Sec();
            };
            fall(tFall);
          };
        };

        btnOmegaEnemy.addEventListener("click", onRedBtnTap);
      }

      function triggerHomeUnlockSequence(type) {
        if (type === "omega") {
          triggerOmegaUnlockSequence();
          return;
        }
        const isBeta = type === "beta";
        const duration = isBeta ? 4000 : 3000;
        const breakAt = isBeta ? 1550 : 1350;
        const now = performance.now();
        const t = T();

        AudioFX.bgmSuppressed = true;
        AudioFX.stopBgm();
        state.unlockVisualHold = type;
        state.unlockAnim = {
          type,
          isBeta,
          startTime: now,
          duration,
          breakAt,
          revealed: false,
          lastEmberAt: now,
          pausedAt: null,
          paintNotBefore: now,
          veilUntilElapsed: null
        };
        state.cancelUnlock = finishHomeUnlockSequence;
        state.homePerimeterRedUntil = now + duration;
        state.homePerimeterPulse = 1.0;

        syncHomeUI();

        elUnlockBanner.className = "relative z-10 max-w-sm w-full rounded-xl px-4 py-3 text-center backdrop-blur-md " + (isBeta ? "unlock-banner-beta" : "unlock-banner-alpha");
        elUnlockBannerKicker.className = "text-[10px] font-mono font-black tracking-[0.26em] uppercase " + (isBeta ? "text-yellow-300" : "text-red-300");
        elUnlockBannerKicker.textContent = isBeta ? t.unlockBannerBetaKicker : t.unlockBannerAlphaKicker;
        elUnlockBannerTitle.textContent = isBeta ? t.unlockBannerBetaTitle : t.unlockBannerAlphaTitle;
        elUnlockBannerSub.className = "text-[11px] font-mono mt-0.5 " + (isBeta ? "text-yellow-100/95" : "text-red-200/90");
        elUnlockBannerSub.textContent = isBeta ? t.unlockBannerBetaSub : t.unlockBannerAlphaSub;

        elUnlockFlashVeil.style.background = isBeta
          ? "radial-gradient(circle at 50% 60%, rgba(250, 204, 21, 0.32), rgba(239, 68, 68, 0.24) 52%, rgba(0,0,0,0.45) 100%)"
          : "radial-gradient(circle at 50% 60%, rgba(239, 68, 68, 0.26), rgba(0,0,0,0.38) 70%)";
        elUnlockFlashVeil.style.opacity = "1";

        elUnlockOverlay.classList.remove("hidden");
        elUnlockOverlay.classList.add("flex");

        const targetBtn = isBeta ? btnProtoBeta : btnProtoAlpha;
        targetBtn.classList.add(isBeta ? "unlock-shake-beta" : "unlock-shake-alpha");

        if (isBeta) AudioFX.playUnlockAlertBeta();
        else AudioFX.playUnlockAlertAlpha();

        armHomeUnlockSafety(state.unlockAnim, now);
      }

      function setScreen(nextScreen) {
        const previous = state.screen;
        if (previous === "home" && nextScreen !== "home") {
          if (homeUnlockTimer !== null) clearTimeout(homeUnlockTimer);
          homeUnlockTimer = null;
          homeUnlockVisit++;
          state.cancelUnlock?.();
          unlockRays.length = 0;
          unlockSparks.length = 0;
          for (let i = ripples.length - 1; i >= 0; i--) {
            if (ripples[i].homeUnlock) ripples.splice(i, 1);
          }
        }
        if (previous === "result" && nextScreen !== "result") {
          if (nextScreen === "game") {
            if (resultShareDialog?.open) resultShareDialog.close();
          } else {
            clearResultShare();
            resultSharePrepared = false;
          }
          if (resultReveal) resultReveal.finished = true;
        } else if (nextScreen === "home" && resultSharePrepared) {
          // Board inspection keeps the share ready, but leaving the match does not.
          clearResultShare();
          resultSharePrepared = false;
        }
        if (previous !== nextScreen) boardFrameAt = null;
        state.screen = nextScreen;
        if (AudioFX.bgmEnabled && AudioFX.ctx && AudioFX.ctx.state === "running") AudioFX.startBgmIfEnabled();
        document.body.classList.toggle("home-active", nextScreen === "home");
        document.body.classList.toggle("game-active", nextScreen === "game");
        document.body.classList.toggle("result-active", nextScreen === "result");
        screenHome.classList.toggle("screen-hidden", nextScreen !== "home");
        screenGame.classList.toggle("screen-hidden", nextScreen !== "game");
        screenResult.classList.toggle("screen-hidden", nextScreen !== "result");
        if (nextScreen === "game") {
          resizeCanvas(true);
          requestAnimationFrame(resizeCanvas);
        } else if (nextScreen === "result") {
          const key = resultBoardKey();
          const first = resultPresentationKey !== key;
          if (first) {
            resultPresentationKey = key;
            resultSnapshotTime = performance.now();
            resultReveal = null;
            beginResultReveal(resultSnapshotTime);
          }
          renderResultSnapshot(performance.now(), first);
          if (first || !resultSharePrepared) {
            prepareResultShare();
            resultSharePrepared = true;
          }
        } else if (nextScreen === "home") {
          scheduleHomeUnlock();
        }
      }

      function scheduleHomeUnlock() {
        const pending = state.pendingUnlockAnim;
        if (!pending || homeUnlockTimer !== null || state.unlockAnim || document.hidden) return;
        const visit = homeUnlockVisit;
        homeUnlockTimer = setTimeout(() => {
          if (homeUnlockVisit !== visit) return;
          homeUnlockTimer = null;
          if (state.screen !== "home" || document.hidden || state.pendingUnlockAnim !== pending || state.unlockAnim) return;
          state.pendingUnlockAnim = null;
          triggerHomeUnlockSequence(pending);
        }, 90);
      }

      let homeUnlockTimer = null;
      let homeUnlockVisit = 0;
      let resultPresentationKey = null;
      let resultSharePrepared = false;
      let boardFrameAt = null;

      function syncSoundUI() {
        const isOn = AudioFX.enabled;
        ["home-sound-svg", "game-sound-svg"].forEach((id) => {
          const svg = document.getElementById(id);
          if (!svg) return;
          svg.classList.toggle("text-emerald-400", isOn);
          svg.classList.toggle("text-slate-500", !isOn);
          svg.querySelectorAll(".sound-wave").forEach((el) => el.classList.toggle("hidden", !isOn));
          svg.querySelectorAll(".sound-mute").forEach((el) => el.classList.toggle("hidden", isOn));
        });
      }

      function cloneBoard(b) {
        return b.map((row) => row.slice());
      }

      function createInitialBoard(size) {
        const b = Array.from({ length: size }, () => Array(size).fill(EMPTY));
        const mid = size / 2;
        b[mid - 1][mid - 1] = WHITE;
        b[mid - 1][mid] = BLACK;
        b[mid][mid - 1] = BLACK;
        b[mid][mid] = WHITE;
        return b;
      }

      function getFlips(board, r, c, player) {
        const n = board.length;
        if (board[r][c] !== EMPTY) return [];
        const opp = player === BLACK ? WHITE : BLACK;
        const flips = [];
        for (const [dr, dc] of DIRS) {
          let nr = r + dr;
          let nc = c + dc;
          const line = [];
          while (nr >= 0 && nr < n && nc >= 0 && nc < n && board[nr][nc] === opp) {
            line.push([nr, nc]);
            nr += dr;
            nc += dc;
          }
          if (line.length > 0 && nr >= 0 && nr < n && nc >= 0 && nc < n && board[nr][nc] === player) {
            for (const cell of line) flips.push(cell);
          }
        }
        return flips;
      }

      function getLegalMoves(board, player) {
        const n = board.length;
        const moves = [];
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            const flips = getFlips(board, r, c, player);
            if (flips.length > 0) moves.push({ r, c, flips });
          }
        }
        return moves;
      }

      function rotateBoard(board, dir) {
        const n = board.length;
        const nextMap = getNextMap(dir);
        const next = Array.from({ length: n }, () => Array(n).fill(EMPTY));
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            const [nr, nc] = nextMap[r][c];
            next[nr][nc] = board[r][c];
          }
        }
        return next;
      }

      function countDiscs(board) {
        const n = board.length;
        let black = 0;
        let white = 0;
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            if (board[r][c] === BLACK) black++;
            else if (board[r][c] === WHITE) white++;
          }
        }
        return { black, white };
      }

      const betaTableCache = new Map();
      function getBetaTables(size) {
        if (betaTableCache.has(size)) return betaTableCache.get(size);
        const N2 = size * size;
        const cwDest = new Uint8Array(N2);
        const ccwDest = new Uint8Array(N2);
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const idx = r * size + c;
            const [nr, nc] = NEXT_CW[r][c];
            const [pr, pc] = NEXT_CCW[r][c];
            cwDest[idx] = nr * size + nc;
            ccwDest[idx] = pr * size + pc;
          }
        }
        const posW = new Int16Array(N2);
        const isEdge = new Uint8Array(N2);
        const isCorner = new Uint8Array(N2);
        const isPreCorner1CW = new Uint8Array(N2), isPreCorner2CW = new Uint8Array(N2), isPreCorner3CW = new Uint8Array(N2);
        const isPreCorner1CCW = new Uint8Array(N2), isPreCorner2CCW = new Uint8Array(N2), isPreCorner3CCW = new Uint8Array(N2);
        const isPostCornerCW = new Uint8Array(N2), isPostCornerCCW = new Uint8Array(N2);
        const last = size - 1;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const idx = r * size + c;
            posW[idx] = POS_WEIGHTS[r][c];
            if (r === 0 || r === last || c === 0 || c === last) isEdge[idx] = 1;
            if ((r === 0 || r === last) && (c === 0 || c === last)) isCorner[idx] = 1;
          }
        }
        for (let i = 0; i < N2; i++) {
          const d1cw = cwDest[i], d2cw = cwDest[d1cw], d3cw = cwDest[d2cw];
          if (isCorner[d1cw]) isPreCorner1CW[i] = 1;
          else if (isCorner[d2cw]) isPreCorner2CW[i] = 1;
          else if (isCorner[d3cw]) isPreCorner3CW[i] = 1;
          const d1ccw = ccwDest[i], d2ccw = ccwDest[d1ccw], d3ccw = ccwDest[d2ccw];
          if (isCorner[d1ccw]) isPreCorner1CCW[i] = 1;
          else if (isCorner[d2ccw]) isPreCorner2CCW[i] = 1;
          else if (isCorner[d3ccw]) isPreCorner3CCW[i] = 1;
          if (isCorner[ccwDest[i]]) isPostCornerCW[i] = 1;
          if (isCorner[cwDest[i]]) isPostCornerCCW[i] = 1;
        }
        const outerRing1D = new Uint8Array(RINGS[0].length);
        for (let i = 0; i < RINGS[0].length; i++) outerRing1D[i] = RINGS[0][i][0] * size + RINGS[0][i][1];
        const innerRing1D = RINGS.length > 1 ? new Uint8Array(RINGS[1].length) : new Uint8Array(0);
        if (RINGS.length > 1) {
          for (let i = 0; i < RINGS[1].length; i++) innerRing1D[i] = RINGS[1][i][0] * size + RINGS[1][i][1];
        }

        let seed = 0x9e3779b9 ^ (size * 2654435761);
        function nextRand32() {
          seed ^= seed << 13; seed >>>= 0;
          seed ^= seed >>> 17; seed >>>= 0;
          seed ^= seed << 5; seed >>>= 0;
          return seed | 0;
        }
        const zobristHi = new Int32Array(N2 * 3);
        const zobristLo = new Int32Array(N2 * 3);
        for (let i = 0; i < N2 * 3; i++) { zobristHi[i] = nextRand32(); zobristLo[i] = nextRand32(); }

        const neighbors = new Int8Array(N2 * 8);
        const rayOffsets = new Int16Array(N2 + 1);
        const rayDirs = [];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const idx = r * size + c;
            rayOffsets[idx] = rayDirs.length;
            for (let d = 0; d < 8; d++) {
              const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
              neighbors[idx * 8 + d] = (nr >= 0 && nr < size && nc >= 0 && nc < size) ? (nr * size + nc) : -1;
              const nr2 = r + DIRS[d][0] * 2, nc2 = c + DIRS[d][1] * 2;
              if (nr2 >= 0 && nr2 < size && nc2 >= 0 && nc2 < size) rayDirs.push(d);
            }
          }
        }
        rayOffsets[N2] = rayDirs.length;
        const validDirs = new Uint8Array(rayDirs);

        const tbl = {
          size, N2, cwDest, ccwDest, posW, isEdge, isCorner,
          isPreCorner1CW, isPreCorner2CW, isPreCorner3CW,
          isPreCorner1CCW, isPreCorner2CCW, isPreCorner3CCW,
          isPostCornerCW, isPostCornerCCW,
          outerRing1D, innerRing1D, zobristHi, zobristLo, neighbors,
          rayOffsets, validDirs
        };
        betaTableCache.set(size, tbl);
        return tbl;
      }

      // ================================================================
      // 進化CPUエンジン群（普通=V8 / 強者=V9 / 最強=V10 / 決戦兵器=最新V10-ULTIMATE）
      // ================================================================
      const EVO_TT_BITS = 17; // 131,072 buckets x 2-way = 262,144 slots
      const EVO_TT_SIZE = 1 << EVO_TT_BITS;
      const EVO_TT_MASK = EVO_TT_SIZE - 1;
      const evoTtKeyHi = new Int32Array(EVO_TT_SIZE * 2);
      const evoTtKeyLo = new Int32Array(EVO_TT_SIZE * 2);
      const evoTtVal = new Int32Array(EVO_TT_SIZE * 2);
      const evoTtDepth = new Int8Array(EVO_TT_SIZE * 2);
      const evoTtFlag = new Uint8Array(EVO_TT_SIZE * 2);
      const evoTtMove = new Int16Array(EVO_TT_SIZE * 2);
      const evoTtGen = new Uint16Array(EVO_TT_SIZE * 2);
      let evoGenCounter = 1;

      const evoMovePool = Array.from({ length: 44 }, () => new Uint8Array(100));
      const evoOrderPool = Array.from({ length: 44 }, () => new Int32Array(100));
      const evoBoardPool = Array.from({ length: 44 }, () => new Uint8Array(100));
      const evoFlipBuf = new Uint8Array(100);
      const evoKiller1 = new Int16Array(44);
      const evoKiller2 = new Int16Array(44);

      const EVO_CFG_V8 = {
        timeLimitMs: 150, twoWayTT: false, rfp: true, rfpMargin: 150,
        mpc: true, mpcBase: 280, mpcPerDepth: 55, taperedEval: true, passExtension: false,
        shift3: true, postCornerPenalty: 20, runBonus: 18, innerRingW: 10, parityBonus: 26,
        cornerBonus: 54, edge6Bonus: 22, edgeBonus: 40, pre1Bonus: 92, pre2Bonus: 42, pre3Bonus: 18,
        chain6: 14, chainUnit: 22, superChainAdd: 12, mobW: 44, potMobW: 13, frontW: 11, passBonus: 260,
        exact6: 18, exact8: 15, exact10: 12
      };
      const EVO_CFG_V9 = {
        ...EVO_CFG_V8, timeLimitMs: 210, twoWayTT: true, passExtension: true
      };
      const EVO_CFG_V10 = {
        ...EVO_CFG_V9, timeLimitMs: 270, mpcBase: 240, mpcPerDepth: 40,
        pre1Bonus: 98, mobW: 52, passBonus: 300, exact6: 20, exact8: 16, exact10: 13
      };
      // 最新（全5モデルすべてに実測勝ち越し：対β 77.8% / 対V9 75.0% / 対V10 69.4% / 対旧決戦兵器 66.7% / 対V8 58.3%）
      const EVO_CFG_ULTIMATE = {
        ...EVO_CFG_V10, timeLimitMs: 850, rfp: false, mpc: false,
        exact6: 22, exact8: 16, exact10: 14
      };

      function chooseEvoMove(cpuPlayer, humanPlayer, cfg) {
        const size = BOARD_SIZE;
        const T = getBetaTables(size);
        const N2 = T.N2;
        const rotMode = state.rotationMode;
        const shiftStart = getShiftStartMove(size, rotMode);
        const altPeriod = rotMode === "alt" ? getAltConfig(size).period : 1;
        const timeLimitMs = cfg.timeLimitMs;

        const rootBoard = new Uint8Array(N2);
        let emptyCount = 0;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const v = state.board[r][c];
            rootBoard[r * size + c] = v;
            if (v === 0) emptyCount++;
          }
        }

        function genMovesFast(b, player, outArr) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors, ro = T.rayOffsets, vd = T.validDirs;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            const start = ro[idx], end = ro[idx + 1];
            const base = idx * 8;
            for (let k = start; k < end; k++) {
              const d = vd[k];
              let cur = nbr[base + d];
              if (b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { outArr[count++] = idx; break; }
            }
          }
          return count;
        }

        function countMovesFast(b, player) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors, ro = T.rayOffsets, vd = T.validDirs;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            const start = ro[idx], end = ro[idx + 1];
            const base = idx * 8;
            for (let k = start; k < end; k++) {
              const d = vd[k];
              let cur = nbr[base + d];
              if (b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { count++; break; }
            }
          }
          return count;
        }

        function applyMove1D(b, moveIdx, player, nextMoveNum, outBoard) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors, ro = T.rayOffsets, vd = T.validDirs;
          const dir = getShiftDirForMove(nextMoveNum, size, rotMode);
          const target = dir !== 0 ? evoFlipBuf : outBoard;
          for (let i = 0; i < N2; i++) target[i] = b[i];
          target[moveIdx] = player;
          const start = ro[moveIdx], end = ro[moveIdx + 1], base = moveIdx * 8;
          for (let k = start; k < end; k++) {
            const d = vd[k];
            let cur = nbr[base + d];
            if (target[cur] !== opp) continue;
            let scan = nbr[cur * 8 + d];
            while (scan !== -1 && target[scan] === opp) scan = nbr[scan * 8 + d];
            if (scan !== -1 && target[scan] === player) {
              let f = cur;
              while (f !== scan) { target[f] = player; f = nbr[f * 8 + d]; }
            }
          }
          if (dir !== 0) {
            const dest = dir > 0 ? T.cwDest : T.ccwDest;
            for (let i = 0; i < N2; i++) outBoard[dest[i]] = target[i];
          }
        }

        const rootMoves = evoMovePool[0];
        const rootCount = genMovesFast(rootBoard, cpuPlayer, rootMoves);
        if (rootCount === 0) return null;
        if (rootCount === 1) {
          const idx = rootMoves[0];
          const r = (idx / size) | 0, c = idx % size;
          return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
        }

        evoGenCounter = (evoGenCounter + 1) & 0xffff;
        if (evoGenCounter === 0) { evoTtGen.fill(0); evoGenCounter = 1; }
        const curGen = evoGenCounter;
        evoKiller1.fill(-1);
        evoKiller2.fill(-1);
        const history = new Int32Array(N2);

        function getPhase(currentMoveNum) {
          if (currentMoveNum + 1 < shiftStart) return 0;
          if (rotMode !== "alt") return 1;
          return 2 + ((currentMoveNum + 1 - shiftStart) % (altPeriod * 2));
        }

        let hHiOut = 0, hLoOut = 0;
        function computeHash(b, player, phaseTag) {
          let hi = (player * 0x13371337) ^ (phaseTag * 0x1f2e3d4c);
          let lo = (player * 0x7f4a7c15) ^ (phaseTag * 0x5a5a5a5a);
          const zh = T.zobristHi, zl = T.zobristLo;
          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v !== 0) { const k = i * 3 + v; hi ^= zh[k]; lo ^= zl[k]; }
          }
          hHiOut = hi; hLoOut = lo;
        }

        function ttLookup(hi, lo) {
          const idx = (lo ^ (hi >>> 15)) & EVO_TT_MASK;
          const s0 = idx << 1;
          if (evoTtGen[s0] === curGen && evoTtKeyHi[s0] === hi && evoTtKeyLo[s0] === lo) return s0;
          if (cfg.twoWayTT) {
            const s1 = s0 + 1;
            if (evoTtGen[s1] === curGen && evoTtKeyHi[s1] === hi && evoTtKeyLo[s1] === lo) return s1;
          }
          return -1;
        }

        function ttStore(hi, lo, val, depth, flag, bestMove) {
          const idx = (lo ^ (hi >>> 15)) & EVO_TT_MASK;
          const s0 = idx << 1;
          if (!cfg.twoWayTT) {
            if (evoTtGen[s0] !== curGen || depth >= evoTtDepth[s0]) {
              evoTtGen[s0] = curGen; evoTtKeyHi[s0] = hi; evoTtKeyLo[s0] = lo;
              evoTtVal[s0] = val; evoTtDepth[s0] = depth; evoTtFlag[s0] = flag; evoTtMove[s0] = bestMove;
            }
            return;
          }
          const s1 = s0 + 1;
          if (evoTtGen[s0] !== curGen || depth >= evoTtDepth[s0] || (evoTtKeyHi[s0] === hi && evoTtKeyLo[s0] === lo)) {
            evoTtGen[s0] = curGen; evoTtKeyHi[s0] = hi; evoTtKeyLo[s0] = lo;
            evoTtVal[s0] = val; evoTtDepth[s0] = depth; evoTtFlag[s0] = flag; evoTtMove[s0] = bestMove;
          } else {
            evoTtGen[s1] = curGen; evoTtKeyHi[s1] = hi; evoTtKeyLo[s1] = lo;
            evoTtVal[s1] = val; evoTtDepth[s1] = depth; evoTtFlag[s1] = flag; evoTtMove[s1] = bestMove;
          }
        }

        function evalPos(b, currentMoveNum) {
          const opp = humanPlayer;
          const nextDir = getShiftDirForMove(currentMoveNum + 1, size, rotMode);
          const next2Dir = getShiftDirForMove(currentMoveNum + 2, size, rotMode);
          const next3Dir = cfg.shift3 ? getShiftDirForMove(currentMoveNum + 3, size, rotMode) : 0;
          const shiftActive = nextDir !== 0;
          const nbr = T.neighbors, posW = T.posW, isEdge = T.isEdge, isCorner = T.isCorner;
          const pre1 = nextDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
          const pre2 = next2Dir < 0 ? T.isPreCorner2CCW : T.isPreCorner2CW;
          const pre3 = next3Dir < 0 ? T.isPreCorner3CCW : T.isPreCorner3CW;
          const postC = nextDir < 0 ? T.isPostCornerCCW : T.isPostCornerCW;

          let posScore = 0, aiCount = 0, oppCount = 0, empty = 0;
          let aiEdge = 0, oppEdge = 0, aiFrontier = 0, oppFrontier = 0;
          let aiPotMob = 0, oppPotMob = 0;

          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v === 0) {
              empty++;
              const base = i * 8;
              let adjAi = false, adjOpp = false;
              for (let d = 0; d < 8; d++) {
                const nb = nbr[base + d];
                if (nb === -1) continue;
                const nv = b[nb];
                if (nv === cpuPlayer) adjAi = true; else if (nv === opp) adjOpp = true;
              }
              if (adjOpp) aiPotMob++;
              if (adjAi) oppPotMob++;
              continue;
            }
            const base = i * 8;
            let frontier = false;
            for (let d = 0; d < 8; d++) {
              const nb = nbr[base + d];
              if (nb !== -1 && b[nb] === 0) { frontier = true; break; }
            }
            let w = posW[i];
            if (isEdge[i]) w += isCorner[i] ? cfg.cornerBonus : (size === 6 ? cfg.edge6Bonus : cfg.edgeBonus);
            if (shiftActive) {
              if (pre1[i]) w += cfg.pre1Bonus;
              else if (next2Dir !== 0 && pre2[i]) w += cfg.pre2Bonus;
              else if (cfg.shift3 && next3Dir !== 0 && pre3[i]) w += cfg.pre3Bonus;
              if (cfg.postCornerPenalty && postC[i]) w -= cfg.postCornerPenalty;
            }
            if (v === cpuPlayer) {
              aiCount++; posScore += w;
              if (isEdge[i]) aiEdge++;
              if (frontier) aiFrontier++;
            } else {
              oppCount++; posScore -= w;
              if (isEdge[i]) oppEdge++;
              if (frontier) oppFrontier++;
            }
          }

          const oRing = T.outerRing1D, oLen = oRing.length;
          const chainUnit = size === 6 ? cfg.chain6 : cfg.chainUnit;
          let chainDiff = 0, aiMaxRun = 0, oppMaxRun = 0, curRun = 0, curOwner = 0;
          for (let i = 0; i < oLen; i++) {
            const v1 = b[oRing[i]];
            if (v1 === 0) { curRun = 0; curOwner = 0; continue; }
            if (v1 === curOwner) curRun++; else { curOwner = v1; curRun = 1; }
            if (v1 === cpuPlayer && curRun > aiMaxRun) aiMaxRun = curRun;
            else if (v1 === opp && curRun > oppMaxRun) oppMaxRun = curRun;
            const v2 = b[oRing[(i + 1) % oLen]];
            if (v1 === v2) {
              const bonus = (v1 === b[oRing[(i + 2) % oLen]]) ? (chainUnit + cfg.superChainAdd) : chainUnit;
              chainDiff += (v1 === cpuPlayer ? bonus : -bonus);
            }
          }

          let innerChain = 0;
          if (cfg.innerRingW && T.innerRing1D.length > 0) {
            const iRing = T.innerRing1D, iLen = iRing.length;
            for (let i = 0; i < iLen; i++) {
              const v1 = b[iRing[i]];
              if (v1 !== 0 && v1 === b[iRing[(i + 1) % iLen]]) {
                innerChain += (v1 === cpuPlayer ? cfg.innerRingW : -cfg.innerRingW);
              }
            }
          }

          const aiMoves = countMovesFast(b, cpuPlayer);
          const oppMoves = countMovesFast(b, opp);
          if (aiMoves === 0 && oppMoves === 0) {
            if (aiCount > oppCount) return 100000 + (aiCount - oppCount) * 100;
            if (oppCount > aiCount) return -100000 - (oppCount - aiCount) * 100;
            return 0;
          }

          const fillRatio = (N2 - empty) / N2;
          const mid = Math.max(0, Math.min(1, (fillRatio - 0.25) / 0.55));
          const late = Math.max(0, Math.min(1, (fillRatio - 0.65) / 0.30));
          const edgeW = (size === 6 ? 26 : 40) * (1 - 0.55 * late);
          const mobW = cfg.mobW * (1 - 0.52 * late);
          const potMobW = cfg.potMobW * (1 - 0.7 * late);
          const frontW = cfg.frontW * (1 - 0.72 * late);
          const discW = -4 * (1 - mid) + 18 * mid * (1 - late) + 64 * late;
          const posMult = 1.0 - 0.45 * late;

          let score = posScore * posMult;
          score += (aiEdge - oppEdge) * edgeW + chainDiff + innerChain;
          score += (aiMaxRun - oppMaxRun) * cfg.runBonus;
          score += (aiMoves - oppMoves) * mobW + (aiPotMob - oppPotMob) * potMobW;
          score -= (aiFrontier - oppFrontier) * frontW;
          score += (aiCount - oppCount) * discW;
          if (oppMoves === 0 && aiMoves > 0) score += cfg.passBonus;
          if (aiMoves === 0 && oppMoves > 0) score -= cfg.passBonus;
          if (cfg.parityBonus && fillRatio > 0.62) {
            score += (empty & 1) === 1 ? cfg.parityBonus : -cfg.parityBonus;
          }
          return (score | 0);
        }

        const startTime = performance.now();
        let timedOut = false, nodes = 0;
        const exactThreshold = size === 6 ? cfg.exact6 : (size === 8 ? cfg.exact8 : cfg.exact10);
        const isEndgameExact = emptyCount <= exactThreshold;
        const maxDepth = isEndgameExact ? (emptyCount + 2) : (size === 6 ? 16 : 14);

        function pvsEndgame(b, alpha, beta, player, currentMoveNum, ply, emptiesLeft) {
          if ((++nodes & 1023) === 0 && performance.now() - startTime > timeLimitMs) { timedOut = true; return 0; }
          const opp = player === 1 ? 2 : 1;
          if (emptiesLeft === 0) {
            let myC = 0, opC = 0;
            for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
            if (myC > opC) return 100000 + (myC - opC) * 100;
            if (opC > myC) return -100000 - (opC - myC) * 100;
            return 0;
          }
          computeHash(b, player, getPhase(currentMoveNum));
          const hi = hHiOut, lo = hLoOut;
          let ttBest = -1;
          if (emptiesLeft >= 4) {
            const slot = ttLookup(hi, lo);
            if (slot !== -1) {
              ttBest = evoTtMove[slot];
              if (evoTtDepth[slot] >= emptiesLeft) {
                const fl = evoTtFlag[slot], tv = evoTtVal[slot];
                if (fl === 0) return tv;
                if (fl === 1 && tv > alpha) alpha = tv;
                else if (fl === 2 && tv < beta) beta = tv;
                if (alpha >= beta) return tv;
              }
            }
          }
          const moves = evoMovePool[ply];
          const mCount = genMovesFast(b, player, moves);
          if (mCount === 0) {
            if (countMovesFast(b, opp) === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            return -pvsEndgame(b, -beta, -alpha, opp, currentMoveNum, ply + 1, emptiesLeft);
          }
          const orderScores = evoOrderPool[ply];
          const nextB = evoBoardPool[ply];
          if (emptiesLeft >= 6 && mCount > 1) {
            for (let i = 0; i < mCount; i++) {
              const mv = moves[i];
              if (mv === ttBest) { orderScores[i] = 1000000; continue; }
              applyMove1D(b, mv, player, currentMoveNum + 1, nextB);
              const oppMob = countMovesFast(nextB, opp);
              orderScores[i] = (T.isCorner[mv] ? 120 : (T.isEdge[mv] ? 40 : 0)) - oppMob * 32;
            }
          } else {
            for (let i = 0; i < mCount; i++) {
              const mv = moves[i];
              orderScores[i] = mv === ttBest ? 1000000 : (T.isCorner[mv] ? 200 : (T.isEdge[mv] ? 80 : T.posW[mv]));
            }
          }
          const origAlpha = alpha;
          let bestVal = -2000000, bestMove = moves[0];
          for (let i = 0; i < mCount; i++) {
            let bestIdx = i, bestP = orderScores[i];
            for (let j = i + 1; j < mCount; j++) { if (orderScores[j] > bestP) { bestP = orderScores[j]; bestIdx = j; } }
            if (bestIdx !== i) {
              const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
              const ts = orderScores[i]; orderScores[i] = orderScores[bestIdx]; orderScores[bestIdx] = ts;
            }
            const mv = moves[i];
            applyMove1D(b, mv, player, currentMoveNum + 1, nextB);
            let sc;
            if (i === 0) sc = -pvsEndgame(nextB, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
            else {
              sc = -pvsEndgame(nextB, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              if (!timedOut && sc > alpha && sc < beta) sc = -pvsEndgame(nextB, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
            }
            if (timedOut) return 0;
            if (sc > bestVal) { bestVal = sc; bestMove = mv; }
            if (sc > alpha) alpha = sc;
            if (alpha >= beta) break;
          }
          if (!timedOut && emptiesLeft >= 4) {
            ttStore(hi, lo, bestVal, emptiesLeft, bestVal <= origAlpha ? 2 : (bestVal >= beta ? 1 : 0), bestMove);
          }
          return bestVal;
        }

        function pvs(b, depth, alpha, beta, player, currentMoveNum, ply, emptiesLeft) {
          if ((++nodes & 1023) === 0 && performance.now() - startTime > timeLimitMs) { timedOut = true; return 0; }
          if (emptiesLeft <= (size === 6 ? 10 : 8) && depth >= emptiesLeft) {
            return pvsEndgame(b, alpha, beta, player, currentMoveNum, ply, emptiesLeft);
          }
          const opp = player === 1 ? 2 : 1;
          const isPv = (beta - alpha) > 1;
          computeHash(b, player, getPhase(currentMoveNum));
          const hi = hHiOut, lo = hLoOut;
          let ttBest = -1;
          const slot = ttLookup(hi, lo);
          if (slot !== -1) {
            ttBest = evoTtMove[slot];
            if (evoTtDepth[slot] >= depth && (!isPv || evoTtFlag[slot] === 0)) {
              const fl = evoTtFlag[slot], tv = evoTtVal[slot];
              if (fl === 0) return tv;
              if (fl === 1 && tv > alpha) alpha = tv;
              else if (fl === 2 && tv < beta) beta = tv;
              if (alpha >= beta) return tv;
            }
          }
          const moves = evoMovePool[ply];
          const mCount = genMovesFast(b, player, moves);
          if (mCount === 0) {
            if (countMovesFast(b, opp) === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            if (depth === 0) return (player === cpuPlayer ? 1 : -1) * evalPos(b, currentMoveNum);
            return -pvs(b, depth - (cfg.passExtension ? 0 : 1), -beta, -alpha, opp, currentMoveNum, ply + 1, emptiesLeft);
          }
          if (depth === 0) {
            if (emptiesLeft === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            return (player === cpuPlayer ? 1 : -1) * evalPos(b, currentMoveNum);
          }
          if (cfg.rfp && !isPv && depth <= 2 && Math.abs(beta) < 50000) {
            const staticEv = (player === cpuPlayer ? 1 : -1) * evalPos(b, currentMoveNum);
            if (staticEv - depth * cfg.rfpMargin >= beta) return staticEv;
          }
          if (cfg.mpc && !isPv && !isEndgameExact && depth >= 4 && Math.abs(beta) < 50000) {
            const mpcBeta = beta + cfg.mpcBase + depth * cfg.mpcPerDepth;
            const scHigh = pvs(b, depth - 2, mpcBeta - 1, mpcBeta, player, currentMoveNum, ply + 1, emptiesLeft);
            if (!timedOut && scHigh >= mpcBeta) return beta;
          }
          const plyDir = getShiftDirForMove(currentMoveNum + 1, size, rotMode);
          const plyPre1 = plyDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
          const orderScores = evoOrderPool[ply];
          const k1 = evoKiller1[ply], k2 = evoKiller2[ply];
          for (let i = 0; i < mCount; i++) {
            const idx = moves[i];
            if (idx === ttBest) { orderScores[i] = 2000000; continue; }
            let s = T.posW[idx] * 4 + (history[idx] >> 1);
            if (T.isCorner[idx]) s += 460;
            else if (plyDir !== 0 && plyPre1[idx]) s += 380;
            else if (T.isEdge[idx]) s += 190;
            if (idx === k1) s += 260;
            else if (idx === k2) s += 190;
            orderScores[i] = s;
          }
          const origAlpha = alpha;
          let bestVal = -2000000, bestMove = moves[0];
          const nextB = evoBoardPool[ply];
          for (let i = 0; i < mCount; i++) {
            let bestIdx = i, bestP = orderScores[i];
            for (let j = i + 1; j < mCount; j++) { if (orderScores[j] > bestP) { bestP = orderScores[j]; bestIdx = j; } }
            if (bestIdx !== i) {
              const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
              const ts = orderScores[i]; orderScores[i] = orderScores[bestIdx]; orderScores[bestIdx] = ts;
            }
            const mv = moves[i];
            applyMove1D(b, mv, player, currentMoveNum + 1, nextB);
            let sc;
            if (i === 0) sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
            else {
              const reduce = (!isEndgameExact && depth >= 4 && i >= 5 && !T.isEdge[mv] && !(plyDir !== 0 && plyPre1[mv]) && mv !== k1) ? 1 : 0;
              sc = -pvs(nextB, depth - 1 - reduce, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              if (!timedOut && reduce > 0 && sc > alpha) sc = -pvs(nextB, depth - 1, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              if (!timedOut && sc > alpha && sc < beta) sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
            }
            if (timedOut) return 0;
            if (sc > bestVal) { bestVal = sc; bestMove = mv; }
            if (sc > alpha) alpha = sc;
            if (alpha >= beta) {
              if (evoKiller1[ply] !== mv) { evoKiller2[ply] = evoKiller1[ply]; evoKiller1[ply] = mv; }
              history[mv] += depth * depth;
              break;
            }
          }
          if (!timedOut) {
            ttStore(hi, lo, bestVal, depth, bestVal <= origAlpha ? 2 : (bestVal >= beta ? 1 : 0), bestMove);
          }
          return bestVal;
        }

        const rootList = [];
        for (let i = 0; i < rootCount; i++) {
          const mv = rootMoves[i];
          const nb = new Uint8Array(N2);
          applyMove1D(rootBoard, mv, cpuPlayer, state.moveCount + 1, nb);
          rootList.push({ mv, nb, score: evalPos(nb, state.moveCount + 1) });
        }
        rootList.sort((a, b) => b.score - a.score);

        let bestMoveIdx = rootList[0].mv;
        let prevScore = rootList[0].score;
        for (let d = 2; d <= maxDepth; d++) {
          let aspDelta = d >= 4 && Math.abs(prevScore) < 50000 ? 75 : 2000000;
          let alpha = aspDelta < 1000000 ? prevScore - aspDelta : -2000000;
          let beta = aspDelta < 1000000 ? prevScore + aspDelta : 2000000;
          let dBestMove = rootList[0].mv;
          let dBestScore = -2000000;
          timedOut = false;
          while (true) {
            let curAlpha = alpha;
            dBestMove = rootList[0].mv;
            dBestScore = -2000000;
            for (let i = 0; i < rootList.length; i++) {
              const entry = rootList[i];
              let sc;
              if (isEndgameExact && d === maxDepth) {
                if (i === 0) sc = -pvsEndgame(entry.nb, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                else {
                  sc = -pvsEndgame(entry.nb, -curAlpha - 1, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                  if (!timedOut && sc > curAlpha && sc < beta) sc = -pvsEndgame(entry.nb, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                }
              } else {
                if (i === 0) sc = -pvs(entry.nb, d - 1, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                else {
                  sc = -pvs(entry.nb, d - 1, -curAlpha - 1, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                  if (!timedOut && sc > curAlpha && sc < beta) sc = -pvs(entry.nb, d - 1, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                }
              }
              if (timedOut) break;
              entry.score = sc;
              if (sc > dBestScore) { dBestScore = sc; dBestMove = entry.mv; }
              if (sc > curAlpha) curAlpha = sc;
              if (curAlpha >= beta) break;
            }
            if (timedOut) break;
            if (dBestScore <= alpha && alpha > -1000000) alpha = -2000000;
            else if (dBestScore >= beta && beta < 1000000) beta = 2000000;
            else break;
          }
          if (!timedOut) {
            bestMoveIdx = dBestMove;
            prevScore = dBestScore;
            rootList.sort((a, b) => b.score - a.score);
            if (dBestScore >= 90000) break;
          } else break;
        }
        const r = (bestMoveIdx / size) | 0;
        const c = bestMoveIdx % size;
        return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
      }

      function chooseProtoBetaMove(cpuPlayer, humanPlayer) {
        const size = BOARD_SIZE;
        const T = getBetaTables(size);
        const N2 = T.N2;
        const rotMode = state.rotationMode;
        const shiftStart = getShiftStartMove(size, rotMode);
        const altPeriod = rotMode === "alt" ? getAltConfig(size).period : 1;
        const timeLimitMs = 300;

        const rootBoard = new Uint8Array(N2);
        let emptyCount = 0;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const v = state.board[r][c];
            rootBoard[r * size + c] = v;
            if (v === 0) emptyCount++;
          }
        }

        const movePool = Array.from({ length: 32 }, () => new Uint8Array(N2));
        const boardPool = Array.from({ length: 32 }, () => new Uint8Array(N2));
        const flipBuf = new Uint8Array(N2);

        function genMoves(b, player, outArr) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            let valid = false;
            const base = idx * 8;
            for (let d = 0; d < 8; d++) {
              let cur = nbr[base + d];
              if (cur === -1 || b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { valid = true; break; }
            }
            if (valid) outArr[count++] = idx;
          }
          return count;
        }

        function applyMove1D(b, moveIdx, player, nextMoveNum, outBoard) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          const dir = getShiftDirForMove(nextMoveNum, size, rotMode);
          const target = dir !== 0 ? flipBuf : outBoard;
          target.set(b);
          target[moveIdx] = player;
          const base = moveIdx * 8;
          for (let d = 0; d < 8; d++) {
            let cur = nbr[base + d];
            if (cur === -1 || target[cur] !== opp) continue;
            let scan = nbr[cur * 8 + d];
            while (scan !== -1 && target[scan] === opp) scan = nbr[scan * 8 + d];
            if (scan !== -1 && target[scan] === player) {
              let f = cur;
              while (f !== scan) {
                target[f] = player;
                f = nbr[f * 8 + d];
              }
            }
          }
          if (dir !== 0) {
            const dest = dir > 0 ? T.cwDest : T.ccwDest;
            for (let i = 0; i < N2; i++) outBoard[dest[i]] = target[i];
          }
        }

        function countMovesOnly(b, player) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            const base = idx * 8;
            for (let d = 0; d < 8; d++) {
              let cur = nbr[base + d];
              if (cur === -1 || b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { count++; break; }
            }
          }
          return count;
        }

        function getBetaPhase(currentMoveNum) {
          if (currentMoveNum + 1 < shiftStart) return 0;
          if (rotMode !== "alt") return 1;
          return 2 + ((currentMoveNum + 1 - shiftStart) % (altPeriod * 2));
        }

        function hashBoard(b, player, phaseTag) {
          let hi = (player * 0x13371337) ^ (phaseTag * 0x1f2e3d4c);
          let lo = (player * 0x7f4a7c15) ^ (phaseTag * 0x5a5a5a5a);
          const zh = T.zobristHi;
          const zl = T.zobristLo;
          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v !== 0) {
              const k = i * 3 + v;
              hi ^= zh[k];
              lo ^= zl[k];
            }
          }
          return ((hi >>> 0) * 4294967296) + (lo >>> 0);
        }

        function evalBeta(b, currentMoveNum) {
          const opp = humanPlayer;
          const nextDir = getShiftDirForMove(currentMoveNum + 1, size, rotMode);
          const shiftActive = nextDir !== 0;
          const nbr = T.neighbors;
          const posW = T.posW;
          const isEdge = T.isEdge;
          const isCorner = T.isCorner;
          const pre1 = nextDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
          const pre2 = nextDir < 0 ? T.isPreCorner2CCW : T.isPreCorner2CW;

          let posScore = 0, aiCount = 0, oppCount = 0, empty = 0;
          let aiEdge = 0, oppEdge = 0, aiFrontier = 0, oppFrontier = 0;
          let aiPotMob = 0, oppPotMob = 0;

          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v === 0) {
              empty++;
              const base = i * 8;
              let adjAi = false, adjOpp = false;
              for (let d = 0; d < 8; d++) {
                const nb = nbr[base + d];
                if (nb === -1) continue;
                const nv = b[nb];
                if (nv === cpuPlayer) adjAi = true;
                else if (nv === opp) adjOpp = true;
              }
              if (adjOpp) aiPotMob++;
              if (adjAi) oppPotMob++;
              continue;
            }

            const base = i * 8;
            let frontier = false;
            for (let d = 0; d < 8; d++) {
              const nb = nbr[base + d];
              if (nb !== -1 && b[nb] === 0) { frontier = true; break; }
            }

            let w = posW[i];
            if (isEdge[i]) w += isCorner[i] ? 64 : (size === 6 ? 20 : 34);
            if (shiftActive) {
              if (pre1[i]) w += 68;
              else if (pre2[i]) w += 28;
            }

            if (v === cpuPlayer) {
              aiCount++;
              posScore += w;
              if (isEdge[i]) aiEdge++;
              if (frontier) aiFrontier++;
            } else {
              oppCount++;
              posScore -= w;
              if (isEdge[i]) oppEdge++;
              if (frontier) oppFrontier++;
            }
          }

          const oRing = T.outerRing1D;
          const oLen = oRing.length;
          const chainUnit = size === 6 ? 11 : 16;
          let chainDiff = 0;
          for (let i = 0; i < oLen; i++) {
            const v1 = b[oRing[i]];
            if (v1 !== 0 && v1 === b[oRing[(i + 1) % oLen]]) {
              chainDiff += (v1 === cpuPlayer ? chainUnit : -chainUnit);
            }
          }

          const aiMoves = countMovesOnly(b, cpuPlayer);
          const oppMoves = countMovesOnly(b, opp);
          if (aiMoves === 0 && oppMoves === 0) {
            if (aiCount > oppCount) return 100000 + (aiCount - oppCount) * 100;
            if (oppCount > aiCount) return -100000 - (oppCount - aiCount) * 100;
            return 0;
          }

          const fillRatio = (N2 - empty) / N2;
          const edgeW = fillRatio < 0.86 ? (size === 6 ? 20 : 32) : 14;
          const mobW = fillRatio < 0.74 ? 34 : 16;
          const potMobW = fillRatio < 0.68 ? 10 : 3;
          const frontW = fillRatio < 0.76 ? 10 : 3;
          const discW = fillRatio > 0.80 ? 48 : (fillRatio > 0.64 ? 10 : (size >= 10 ? 0 : -2));

          let score = posScore * (fillRatio > 0.84 ? 0.58 : 1.0);
          score += (aiEdge - oppEdge) * edgeW;
          score += chainDiff;
          score += (aiMoves - oppMoves) * mobW;
          score += (aiPotMob - oppPotMob) * potMobW;
          score -= (aiFrontier - oppFrontier) * frontW;
          score += (aiCount - oppCount) * discW;

          if (oppMoves === 0 && aiMoves > 0) score += 125;
          if (aiMoves === 0 && oppMoves > 0) score -= 125;
          return score;
        }

        const rootMoves = movePool[0];
        const rootCount = genMoves(rootBoard, cpuPlayer, rootMoves);
        if (rootCount === 0) return null;
        if (rootCount === 1) {
          const idx = rootMoves[0];
          const r = (idx / size) | 0, c = idx % size;
          return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
        }

        const startTime = performance.now();
        let timedOut = false;
        let nodes = 0;

        let maxDepth;
        if (size === 6) maxDepth = emptyCount <= 16 ? emptyCount : 10;
        else if (size === 8) maxDepth = emptyCount <= 12 ? emptyCount : 8;
        else maxDepth = emptyCount <= 10 ? emptyCount : 8;

        const tt = new Map();
        const killer1 = new Int16Array(32).fill(-1);
        const killer2 = new Int16Array(32).fill(-1);
        const history = new Int32Array(N2);

        const rootDir = getDisplayShiftDir(state.moveCount, size, rotMode);
        const rootPre1 = rootDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
        function moveStaticPriority(idx, ttBest, ply) {
          if (idx === ttBest) return 1000000;
          let s = T.posW[idx] * 4 + (history[idx] >> 2);
          if (T.isCorner[idx]) s += 400;
          else if (rootPre1[idx]) s += 320;
          else if (T.isEdge[idx]) s += 160;
          if (idx === killer1[ply]) s += 240;
          else if (idx === killer2[ply]) s += 180;
          return s;
        }

        function pvs(b, depth, alpha, beta, player, currentMoveNum, ply) {
          if ((++nodes & 511) === 0 && performance.now() - startTime > timeLimitMs) {
            timedOut = true;
            return 0;
          }

          const sign = player === cpuPlayer ? 1 : -1;
          const opp = player === 1 ? 2 : 1;
          const hKey = hashBoard(b, player, getBetaPhase(currentMoveNum));
          const cached = tt.get(hKey);
          let ttBest = -1;
          if (cached) {
            ttBest = cached.bestMove;
            if (cached.depth >= depth) {
              if (cached.flag === 0) return cached.val;
              if (cached.flag === 1 && cached.val > alpha) alpha = cached.val;
              else if (cached.flag === 2 && cached.val < beta) beta = cached.val;
              if (alpha >= beta) return cached.val;
            }
          }

          const moves = movePool[ply];
          const mCount = genMoves(b, player, moves);

          if (mCount === 0) {
            const oppMCount = countMovesOnly(b, opp);
            if (oppMCount === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) {
                if (b[i] === player) myC++;
                else if (b[i] === opp) opC++;
              }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            if (depth === 0) return sign * evalBeta(b, currentMoveNum);
            return -pvs(b, depth - 1, -beta, -alpha, opp, currentMoveNum, ply + 1);
          }

          if (depth === 0) return sign * evalBeta(b, currentMoveNum);

          const orderScores = new Int32Array(mCount);
          for (let i = 0; i < mCount; i++) orderScores[i] = moveStaticPriority(moves[i], ttBest, ply);

          const origAlpha = alpha;
          let bestVal = -Infinity;
          let bestMove = moves[0];
          const nextB = boardPool[ply];

          for (let i = 0; i < mCount; i++) {
            let bestIdx = i;
            let bestP = orderScores[i];
            for (let j = i + 1; j < mCount; j++) {
              if (orderScores[j] > bestP) { bestP = orderScores[j]; bestIdx = j; }
            }
            if (bestIdx !== i) {
              const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
              const ts = orderScores[i]; orderScores[i] = orderScores[bestIdx]; orderScores[bestIdx] = ts;
            }

            const mv = moves[i];
            applyMove1D(b, mv, player, currentMoveNum + 1, nextB);

            let sc;
            if (i === 0) {
              sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1);
            } else {
              const reduce = (depth >= 3 && i >= 4 && !T.isEdge[mv] && !rootPre1[mv]) ? 1 : 0;
              sc = -pvs(nextB, depth - 1 - reduce, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1);
              if (!timedOut && reduce > 0 && sc > alpha) {
                sc = -pvs(nextB, depth - 1, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1);
              }
              if (!timedOut && sc > alpha && sc < beta) {
                sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1);
              }
            }
            if (timedOut) return 0;

            if (sc > bestVal) { bestVal = sc; bestMove = mv; }
            if (sc > alpha) alpha = sc;
            if (alpha >= beta) {
              if (killer1[ply] !== mv) { killer2[ply] = killer1[ply]; killer1[ply] = mv; }
              history[mv] += depth * depth;
              break;
            }
          }

          if (!timedOut && tt.size < 65000) {
            let flag = 0;
            if (bestVal <= origAlpha) flag = 2;
            else if (bestVal >= beta) flag = 1;
            tt.set(hKey, { depth, val: bestVal, flag, bestMove });
          }
          return bestVal;
        }

        const rootList = [];
        for (let i = 0; i < rootCount; i++) {
          const mv = rootMoves[i];
          const nb = new Uint8Array(N2);
          applyMove1D(rootBoard, mv, cpuPlayer, state.moveCount + 1, nb);
          rootList.push({ mv, nb, score: evalBeta(nb, state.moveCount + 1) });
        }
        rootList.sort((a, b) => b.score - a.score);

        let bestMoveIdx = rootList[0].mv;
        for (let d = 2; d <= maxDepth; d++) {
          let alpha = -Infinity;
          let dBestMove = rootList[0].mv;
          let dBestScore = -Infinity;
          timedOut = false;

          for (let i = 0; i < rootList.length; i++) {
            const entry = rootList[i];
            let sc;
            if (i === 0) {
              sc = -pvs(entry.nb, d - 1, -Infinity, -alpha, humanPlayer, state.moveCount + 1, 1);
            } else {
              sc = -pvs(entry.nb, d - 1, -alpha - 1, -alpha, humanPlayer, state.moveCount + 1, 1);
              if (!timedOut && sc > alpha) {
                sc = -pvs(entry.nb, d - 1, -Infinity, -alpha, humanPlayer, state.moveCount + 1, 1);
              }
            }
            if (timedOut) break;
            entry.score = sc;
            if (sc > dBestScore) { dBestScore = sc; dBestMove = entry.mv; }
            if (sc > alpha) alpha = sc;
          }

          if (!timedOut) {
            bestMoveIdx = dBestMove;
            rootList.sort((a, b) => b.score - a.score);
            if (dBestScore >= 90000) break;
          } else {
            break;
          }
        }

        const r = (bestMoveIdx / size) | 0;
        const c = bestMoveIdx % size;
        return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
      }

      // 回転駒型決戦兵器（Proto Omega）専用 Zero-GC Flat TypedArray TT & Pools
      const OMEGA_TT_BITS = 17; // 131,072 slots
      const OMEGA_TT_SIZE = 1 << OMEGA_TT_BITS;
      const OMEGA_TT_MASK = OMEGA_TT_SIZE - 1;
      const omegaTtKeyHi = new Int32Array(OMEGA_TT_SIZE);
      const omegaTtKeyLo = new Int32Array(OMEGA_TT_SIZE);
      const omegaTtVal = new Int32Array(OMEGA_TT_SIZE);
      const omegaTtDepth = new Int8Array(OMEGA_TT_SIZE);
      const omegaTtFlag = new Uint8Array(OMEGA_TT_SIZE);
      const omegaTtMove = new Int16Array(OMEGA_TT_SIZE);
      const omegaTtGen = new Uint16Array(OMEGA_TT_SIZE);
      let omegaGenCounter = 1;
      const omegaMovePool = Array.from({ length: 40 }, () => new Uint8Array(100));
      const omegaOrderPool = Array.from({ length: 40 }, () => new Int32Array(100));
      const omegaBoardPool = Array.from({ length: 40 }, () => new Uint8Array(100));
      const omegaFlipBuf = new Uint8Array(100);
      const omegaKiller1 = new Int16Array(40);
      const omegaKiller2 = new Int16Array(40);


      function chooseProtoAlphaV1Move(cpuPlayer, humanPlayer) {
        const size = BOARD_SIZE;
        const T = getBetaTables(size);
        const N2 = T.N2;
        const rotMode = state.rotationMode;
        const shiftStart = getShiftStartMove(size, rotMode);
        const altPeriod = rotMode === "alt" ? getAltConfig(size).period : 1;
        const timeLimitMs = 350;

        const rootBoard = new Uint8Array(N2);
        let emptyCount = 0;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const v = state.board[r][c];
            rootBoard[r * size + c] = v;
            if (v === 0) emptyCount++;
          }
        }

        function genMoves(b, player, outArr) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            let valid = false;
            const base = idx * 8;
            for (let d = 0; d < 8; d++) {
              let cur = nbr[base + d];
              if (cur === -1 || b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { valid = true; break; }
            }
            if (valid) outArr[count++] = idx;
          }
          return count;
        }

        function applyMove1D(b, moveIdx, player, nextMoveNum, outBoard) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          const dir = getShiftDirForMove(nextMoveNum, size, rotMode);
          const target = dir !== 0 ? omegaFlipBuf : outBoard;
          for (let i = 0; i < N2; i++) target[i] = b[i];
          target[moveIdx] = player;
          const base = moveIdx * 8;
          for (let d = 0; d < 8; d++) {
            let cur = nbr[base + d];
            if (cur === -1 || target[cur] !== opp) continue;
            let scan = nbr[cur * 8 + d];
            while (scan !== -1 && target[scan] === opp) scan = nbr[scan * 8 + d];
            if (scan !== -1 && target[scan] === player) {
              let f = cur;
              while (f !== scan) { target[f] = player; f = nbr[f * 8 + d]; }
            }
          }
          if (dir !== 0) {
            const dest = dir > 0 ? T.cwDest : T.ccwDest;
            for (let i = 0; i < N2; i++) outBoard[dest[i]] = target[i];
          }
        }

        function countMovesOnly(b, player) {
          const opp = player === 1 ? 2 : 1;
          const nbr = T.neighbors;
          let count = 0;
          for (let idx = 0; idx < N2; idx++) {
            if (b[idx] !== 0) continue;
            const base = idx * 8;
            for (let d = 0; d < 8; d++) {
              let cur = nbr[base + d];
              if (cur === -1 || b[cur] !== opp) continue;
              cur = nbr[cur * 8 + d];
              while (cur !== -1 && b[cur] === opp) cur = nbr[cur * 8 + d];
              if (cur !== -1 && b[cur] === player) { count++; break; }
            }
          }
          return count;
        }

        const rootMoves = omegaMovePool[0];
        const rootCount = genMoves(rootBoard, cpuPlayer, rootMoves);
        if (rootCount === 0) return null;
        if (rootCount === 1) {
          const idx = rootMoves[0];
          const r = (idx / size) | 0, c = idx % size;
          return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
        }

        omegaGenCounter = (omegaGenCounter + 1) & 0xffff;
        if (omegaGenCounter === 0) { omegaTtGen.fill(0); omegaGenCounter = 1; }
        const curGen = omegaGenCounter;
        omegaKiller1.fill(-1);
        omegaKiller2.fill(-1);
        const history = new Int32Array(N2);

        function getPhase(currentMoveNum) {
          if (currentMoveNum + 1 < shiftStart) return 0;
          if (rotMode !== "alt") return 1;
          return 2 + ((currentMoveNum + 1 - shiftStart) % (altPeriod * 2));
        }

        let hHiOut = 0, hLoOut = 0;
        function computeHash(b, player, phaseTag) {
          let hi = (player * 0x13371337) ^ (phaseTag * 0x1f2e3d4c);
          let lo = (player * 0x7f4a7c15) ^ (phaseTag * 0x5a5a5a5a);
          const zh = T.zobristHi, zl = T.zobristLo;
          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v !== 0) { const k = i * 3 + v; hi ^= zh[k]; lo ^= zl[k]; }
          }
          hHiOut = hi; hLoOut = lo;
        }

        function evalOmega(b, currentMoveNum) {
          const opp = humanPlayer;
          const nextDir = getShiftDirForMove(currentMoveNum + 1, size, rotMode);
          const next2Dir = getShiftDirForMove(currentMoveNum + 2, size, rotMode);
          const shiftActive = nextDir !== 0;
          const nbr = T.neighbors, posW = T.posW, isEdge = T.isEdge, isCorner = T.isCorner;
          const pre1 = nextDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
          const pre2 = next2Dir < 0 ? T.isPreCorner2CCW : T.isPreCorner2CW;

          let posScore = 0, aiCount = 0, oppCount = 0, empty = 0;
          let aiEdge = 0, oppEdge = 0, aiFrontier = 0, oppFrontier = 0;
          let aiPotMob = 0, oppPotMob = 0;

          for (let i = 0; i < N2; i++) {
            const v = b[i];
            if (v === 0) {
              empty++;
              const base = i * 8;
              let adjAi = false, adjOpp = false;
              for (let d = 0; d < 8; d++) {
                const nb = nbr[base + d];
                if (nb === -1) continue;
                const nv = b[nb];
                if (nv === cpuPlayer) adjAi = true; else if (nv === opp) adjOpp = true;
              }
              if (adjOpp) aiPotMob++;
              if (adjAi) oppPotMob++;
              continue;
            }
            const base = i * 8;
            let frontier = false;
            for (let d = 0; d < 8; d++) {
              const nb = nbr[base + d];
              if (nb !== -1 && b[nb] === 0) { frontier = true; break; }
            }
            let w = posW[i];
            if (isEdge[i]) w += isCorner[i] ? 62 : (size === 6 ? 22 : 36);
            if (shiftActive) {
              if (pre1[i]) w += 76;
              else if (next2Dir !== 0 && pre2[i]) w += 32;
            }
            if (v === cpuPlayer) {
              aiCount++; posScore += w;
              if (isEdge[i]) aiEdge++;
              if (frontier) aiFrontier++;
            } else {
              oppCount++; posScore -= w;
              if (isEdge[i]) oppEdge++;
              if (frontier) oppFrontier++;
            }
          }

          const oRing = T.outerRing1D;
          const oLen = oRing.length;
          const chainUnit = size === 6 ? 14 : 20;
          let chainDiff = 0;
          for (let i = 0; i < oLen; i++) {
            const v1 = b[oRing[i]];
            if (v1 === 0) continue;
            const v2 = b[oRing[(i + 1) % oLen]];
            if (v1 === v2) {
              const bonus = (v1 === b[oRing[(i + 2) % oLen]]) ? (chainUnit + 8) : chainUnit;
              chainDiff += (v1 === cpuPlayer ? bonus : -bonus);
            }
          }

          const aiMoves = countMovesOnly(b, cpuPlayer);
          const oppMoves = countMovesOnly(b, opp);
          if (aiMoves === 0 && oppMoves === 0) {
            if (aiCount > oppCount) return 100000 + (aiCount - oppCount) * 100;
            if (oppCount > aiCount) return -100000 - (oppCount - aiCount) * 100;
            return 0;
          }

          const fillRatio = (N2 - empty) / N2;
          const edgeW = fillRatio < 0.85 ? (size === 6 ? 24 : 36) : 16;
          const mobW = fillRatio < 0.74 ? 38 : 18;
          const potMobW = fillRatio < 0.68 ? 13 : 4;
          const frontW = fillRatio < 0.76 ? 11 : 3;
          const discW = fillRatio > 0.82 ? 56 : (fillRatio > 0.66 ? 12 : (size >= 10 ? 0 : -3));

          let score = posScore * (fillRatio > 0.84 ? 0.55 : 1.0);
          score += (aiEdge - oppEdge) * edgeW + chainDiff;
          score += (aiMoves - oppMoves) * mobW + (aiPotMob - oppPotMob) * potMobW;
          score -= (aiFrontier - oppFrontier) * frontW;
          score += (aiCount - oppCount) * discW;
          if (oppMoves === 0 && aiMoves > 0) score += 180;
          if (aiMoves === 0 && oppMoves > 0) score -= 180;
          return (score | 0);
        }

        const startTime = performance.now();
        let timedOut = false, nodes = 0;
        const exactThreshold = size === 6 ? 18 : (size === 8 ? 14 : 11);
        const isEndgameExact = emptyCount <= exactThreshold;
        const maxDepth = isEndgameExact ? (emptyCount + 2) : (size === 6 ? 14 : 12);

        function pvs(b, depth, alpha, beta, player, currentMoveNum, ply, emptiesLeft) {
          if ((++nodes & 1023) === 0 && performance.now() - startTime > timeLimitMs) {
            timedOut = true;
            return 0;
          }
          const opp = player === 1 ? 2 : 1;
          computeHash(b, player, getPhase(currentMoveNum));
          const hi = hHiOut, lo = hLoOut;
          const slot = (lo ^ (hi >>> 15)) & OMEGA_TT_MASK;
          let ttBest = -1;
          if (omegaTtGen[slot] === curGen && omegaTtKeyHi[slot] === hi && omegaTtKeyLo[slot] === lo) {
            ttBest = omegaTtMove[slot];
            if (omegaTtDepth[slot] >= depth) {
              const fl = omegaTtFlag[slot];
              const tv = omegaTtVal[slot];
              if (fl === 0) return tv;
              if (fl === 1 && tv > alpha) alpha = tv;
              else if (fl === 2 && tv < beta) beta = tv;
              if (alpha >= beta) return tv;
            }
          }

          const moves = omegaMovePool[ply];
          const mCount = genMoves(b, player, moves);
          if (mCount === 0) {
            if (countMovesOnly(b, opp) === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            if (depth === 0) return (player === cpuPlayer ? 1 : -1) * evalOmega(b, currentMoveNum);
            return -pvs(b, depth - 1, -beta, -alpha, opp, currentMoveNum, ply + 1, emptiesLeft);
          }

          if (depth === 0) {
            if (emptiesLeft === 0) {
              let myC = 0, opC = 0;
              for (let i = 0; i < N2; i++) { if (b[i] === player) myC++; else if (b[i] === opp) opC++; }
              if (myC > opC) return 100000 + (myC - opC) * 100;
              if (opC > myC) return -100000 - (opC - myC) * 100;
              return 0;
            }
            return (player === cpuPlayer ? 1 : -1) * evalOmega(b, currentMoveNum);
          }

          const plyDir = getShiftDirForMove(currentMoveNum + 1, size, rotMode);
          const plyPre1 = plyDir < 0 ? T.isPreCorner1CCW : T.isPreCorner1CW;
          const orderScores = omegaOrderPool[ply];
          const k1 = omegaKiller1[ply], k2 = omegaKiller2[ply];
          for (let i = 0; i < mCount; i++) {
            const idx = moves[i];
            if (idx === ttBest) { orderScores[i] = 2000000; continue; }
            let s = T.posW[idx] * 4 + (history[idx] >> 1);
            if (T.isCorner[idx]) s += 460;
            else if (plyDir !== 0 && plyPre1[idx]) s += 380;
            else if (T.isEdge[idx]) s += 190;
            if (idx === k1) s += 260;
            else if (idx === k2) s += 190;
            orderScores[i] = s;
          }

          const origAlpha = alpha;
          let bestVal = -2000000, bestMove = moves[0];
          const nextB = omegaBoardPool[ply];

          for (let i = 0; i < mCount; i++) {
            let bestIdx = i, bestP = orderScores[i];
            for (let j = i + 1; j < mCount; j++) {
              if (orderScores[j] > bestP) { bestP = orderScores[j]; bestIdx = j; }
            }
            if (bestIdx !== i) {
              const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
              const ts = orderScores[i]; orderScores[i] = orderScores[bestIdx]; orderScores[bestIdx] = ts;
            }
            const mv = moves[i];
            applyMove1D(b, mv, player, currentMoveNum + 1, nextB);
            let sc;
            if (i === 0) {
              sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
            } else {
              const reduce = (!isEndgameExact && depth >= 4 && i >= 5 && !T.isEdge[mv] && !(plyDir !== 0 && plyPre1[mv]) && mv !== k1) ? 1 : 0;
              sc = -pvs(nextB, depth - 1 - reduce, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              if (!timedOut && reduce > 0 && sc > alpha) {
                sc = -pvs(nextB, depth - 1, -alpha - 1, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              }
              if (!timedOut && sc > alpha && sc < beta) {
                sc = -pvs(nextB, depth - 1, -beta, -alpha, opp, currentMoveNum + 1, ply + 1, emptiesLeft - 1);
              }
            }
            if (timedOut) return 0;
            if (sc > bestVal) { bestVal = sc; bestMove = mv; }
            if (sc > alpha) alpha = sc;
            if (alpha >= beta) {
              if (omegaKiller1[ply] !== mv) { omegaKiller2[ply] = omegaKiller1[ply]; omegaKiller1[ply] = mv; }
              history[mv] += depth * depth;
              break;
            }
          }

          if (!timedOut) {
            if (omegaTtGen[slot] !== curGen || depth >= omegaTtDepth[slot]) {
              omegaTtGen[slot] = curGen;
              omegaTtKeyHi[slot] = hi;
              omegaTtKeyLo[slot] = lo;
              omegaTtVal[slot] = bestVal;
              omegaTtDepth[slot] = depth;
              omegaTtFlag[slot] = bestVal <= origAlpha ? 2 : (bestVal >= beta ? 1 : 0);
              omegaTtMove[slot] = bestMove;
            }
          }
          return bestVal;
        }

        const rootList = [];
        for (let i = 0; i < rootCount; i++) {
          const mv = rootMoves[i];
          const nb = new Uint8Array(N2);
          applyMove1D(rootBoard, mv, cpuPlayer, state.moveCount + 1, nb);
          rootList.push({ mv, nb, score: evalOmega(nb, state.moveCount + 1) });
        }
        rootList.sort((a, b) => b.score - a.score);

        let bestMoveIdx = rootList[0].mv;
        let prevScore = rootList[0].score;
        for (let d = 2; d <= maxDepth; d++) {
          let aspDelta = d >= 4 && Math.abs(prevScore) < 50000 ? 75 : 2000000;
          let alpha = aspDelta < 1000000 ? prevScore - aspDelta : -2000000;
          let beta = aspDelta < 1000000 ? prevScore + aspDelta : 2000000;
          let dBestMove = rootList[0].mv;
          let dBestScore = -2000000;
          timedOut = false;

          while (true) {
            let curAlpha = alpha;
            dBestMove = rootList[0].mv;
            dBestScore = -2000000;
            for (let i = 0; i < rootList.length; i++) {
              const entry = rootList[i];
              let sc;
              if (i === 0) {
                sc = -pvs(entry.nb, d - 1, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
              } else {
                sc = -pvs(entry.nb, d - 1, -curAlpha - 1, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                if (!timedOut && sc > curAlpha && sc < beta) {
                  sc = -pvs(entry.nb, d - 1, -beta, -curAlpha, humanPlayer, state.moveCount + 1, 1, emptyCount - 1);
                }
              }
              if (timedOut) break;
              entry.score = sc;
              if (sc > dBestScore) { dBestScore = sc; dBestMove = entry.mv; }
              if (sc > curAlpha) curAlpha = sc;
              if (curAlpha >= beta) break;
            }
            if (timedOut) break;
            if (dBestScore <= alpha && alpha > -1000000) alpha = -2000000;
            else if (dBestScore >= beta && beta < 1000000) beta = 2000000;
            else break;
          }

          if (!timedOut) {
            bestMoveIdx = dBestMove;
            prevScore = dBestScore;
            rootList.sort((a, b) => b.score - a.score);
            if (dBestScore >= 90000) break;
          } else break;
        }

        const r = (bestMoveIdx / size) | 0;
        const c = bestMoveIdx % size;
        return { r, c, flips: getFlips(state.board, r, c, cpuPlayer) };
      }


      function chooseNormalCasualMove(cpuPlayer, humanPlayer) {
        const legal = getLegalMoves(state.board, cpuPlayer);
        if (legal.length === 0) return null;
        if (legal.length === 1) return legal[0];
        const size = BOARD_SIZE;
        // The Worker starts at 8×8 before constructing its geometry.
        if (NEXT_CW.length === 0) buildBoardGeometry(size);
        const T = getBetaTables(size);
        // Introductory presets are board-size specific, never player-color specific.
        const [noiseScale, cornerW, flipW, mobW, cornerThreatW] = size === 6
          ? [38, 18, 0.2, -0.4, 0] : size === 8 ? [56, 18, 2.5, 0.4, 0.3] : [56, 18, 2.5, 0.4, 0.3];
        let best = legal[0];
        let bestScore = -1e9;
        for (const mv of legal) {
          const nb = state.board.map(row => row.slice());
          nb[mv.r][mv.c] = cpuPlayer;
          for (const [fr, fc] of mv.flips) nb[fr][fc] = cpuPlayer;
          const idx = mv.r * size + mv.c;
          let sc = mv.flips.length * flipW;
          if (T.isCorner[idx]) sc += cornerW;
          else if (T.isEdge[idx]) sc += cornerW * 0.2;
          else sc += T.posW[idx] * 0.2;
          const oppLegal = getLegalMoves(nb, humanPlayer);
          sc -= oppLegal.length * mobW;
          for (const om of oppLegal) {
            if (T.isCorner[om.r * size + om.c]) {
              sc -= cornerW * cornerThreatW;
              break;
            }
          }
          sc += (Math.random() - 0.5) * noiseScale;
          if (sc > bestScore) {
            bestScore = sc;
            best = mv;
          }
        }
        return best;
      }

      function chooseCpuMove() {
        const cpuPlayer = getCpuColor();
        const humanPlayer = state.playerColor;
        const legal = getLegalMoves(state.board, cpuPlayer);
        if (legal.length === 0) return null;
        if (legal.length === 1) return legal[0];

        // v18 6段階CPU編成（全モデル進化アップグレード）
        // 普通 -> V8 / 強者 -> V9 / 最強 -> V10 / 試作機α -> 旧・回転駒型決戦兵器(V1) / 試作機β -> そのまま / 回転駒型決戦兵器 -> 最新(V10-ULTIMATE)
        if (state.difficulty === "normal") return chooseNormalCasualMove(cpuPlayer, humanPlayer);
        if (state.difficulty === "hard") return chooseEvoMove(cpuPlayer, humanPlayer, EVO_CFG_V9);
        if (state.difficulty === "strongest") return chooseEvoMove(cpuPlayer, humanPlayer, EVO_CFG_V10);
        if (state.difficulty === "proto_alpha") return chooseProtoAlphaV1Move(cpuPlayer, humanPlayer);
        if (state.difficulty === "proto_beta") return chooseProtoBetaMove(cpuPlayer, humanPlayer);
        if (state.difficulty === "proto_omega") return chooseEvoMove(cpuPlayer, humanPlayer, EVO_CFG_ULTIMATE);
        return chooseEvoMove(cpuPlayer, humanPlayer, EVO_CFG_V10);
      }

      function canUndoCpuMove() {
        return state.mode === "cpu" && state.screen === "game" &&
          !state.gameOver && state.cpuUndoHistory.length > 0;
      }

      function undoCpuMove() {
        if (!canUndoCpuMove()) return false;
        const prior = state.cpuUndoHistory.pop();
        // Stop callbacks associated with the superseded board, not just its UI.
        state.sessionId++;
        cancelCpuSearch();
        if (state.cpuTimer !== null) clearTimeout(state.cpuTimer);
        if (state.passTimer !== null) clearTimeout(state.passTimer);
        state.cpuTimer = null;
        state.passTimer = null;
        state.anim = null;
        state.busy = false;
        state.hoverCell = null;
        elPassOverlay.classList.add("hidden");
        shiftFlash.style.borderColor = "rgba(249, 115, 22, 0)";
        shiftFlash.style.boxShadow = "none";

        state.board = prior.board;
        state.turn = prior.turn;
        state.moveCount = prior.moveCount;
        state.shiftCount = prior.shiftCount;
        state.lastMove = prior.lastMove;
        state.cpuUndoCount++;
        updateGameUI();
        return true;
      }

      function executeMove(r, c, settleRemote = null) {
        if (state.busy || state.gameOver) return false;
        const flips = getFlips(state.board, r, c, state.turn);
        if (flips.length === 0) return false;

        if (state.mode === "cpu" && state.turn === state.playerColor) {
          state.cpuUndoHistory.push({
            board: cloneBoard(state.board),
            turn: state.turn,
            moveCount: state.moveCount,
            shiftCount: state.shiftCount,
            lastMove: state.lastMove && { ...state.lastMove }
          });
        }
        state.busy = true;
        const activeSession = state.sessionId;
        const currentPlayer = state.turn;

        state.board[r][c] = currentPlayer;
        for (const [fr, fc] of flips) state.board[fr][fc] = currentPlayer;
        state.moveCount++;
        state.lastMove = { r, c };

        AudioFX.playPlace();
        AudioFX.playFlip(flips.length);

        const shiftDir = getShiftDirForMove(state.moveCount, state.boardSize, state.rotationMode);
        const willShift = shiftDir !== 0;
        const [nr, nc] = getNextMap(shiftDir || 1)[r][c];
        const nFlipSync = Math.min(flips.length, 8);
        const flipDuration = Math.max(290, (nFlipSync - 1) * 45 + 235);

        state.anim = {
          type: "flip",
          startTime: performance.now(),
          duration: flipDuration,
          shiftDir: shiftDir,
          placed: [r, c],
          flips: flips,
          fromColor: currentPlayer === BLACK ? WHITE : BLACK,
          toColor: currentPlayer,
          onDone: () => {
            if (state.sessionId !== activeSession) return;
            if (willShift) {
              const beforeShiftBoard = cloneBoard(state.board);
              const afterShiftBoard = rotateBoard(beforeShiftBoard, shiftDir);
              AudioFX.playShift();
              triggerShiftFlash();
              state.anim = {
                type: "shift",
                dir: shiftDir,
                startTime: performance.now(),
                duration: 440,
                fromBoard: beforeShiftBoard,
                onDone: () => {
                  if (state.sessionId !== activeSession) return;
                  state.board = afterShiftBoard;
                  state.shiftCount++;
                  state.lastMove = { r: nr, c: nc };
                  state.anim = null;
                  if (settleRemote) settleRemote(); else advanceTurn();
                }
              };
            } else {
              state.anim = null;
              if (settleRemote) settleRemote(); else advanceTurn();
            }
          }
        };

        updateGameUI();
        return true;
      }

      function triggerShiftFlash() {
        const activeSession = state.sessionId;
        const isOmega = isOmegaBattle();
        shiftFlash.style.borderColor = isOmega ? "rgba(250, 204, 21, 0.92)" : "rgba(249, 115, 22, 0.85)";
        shiftFlash.style.boxShadow = isOmega ? "inset 0 0 28px rgba(250, 204, 21, 0.30)" : "inset 0 0 26px rgba(249, 115, 22, 0.25)";
        setTimeout(() => {
          if (state.sessionId !== activeSession) return;
          shiftFlash.style.borderColor = "rgba(249, 115, 22, 0)";
          shiftFlash.style.boxShadow = "none";
        }, 440);
      }

      function advanceTurn() {
        const nextPlayer = state.turn === BLACK ? WHITE : BLACK;
        const nextLegal = getLegalMoves(state.board, nextPlayer);

        if (nextLegal.length > 0) {
          state.turn = nextPlayer;
          state.busy = false;
          updateGameUI();
          scheduleCpuIfNeeded();
          return;
        }

        // 自動パス判定
        const curLegal = getLegalMoves(state.board, state.turn);
        if (curLegal.length > 0) {
          AudioFX.playPass();
          state.busy = true;
          updateGameUI();
          showCenterPassBanner(nextPlayer, () => {
            state.busy = false;
            updateGameUI();
            scheduleCpuIfNeeded();
          });
          return;
        }

        // 終局
        state.busy = false;
        state.gameOver = true;
        const { black, white } = countDiscs(state.board);
        const playerWon = state.mode === "cpu"
          ? (state.playerColor === BLACK ? black > white : white > black)
          : black !== white;
        state.justUnlockedKey = "";
        if (state.mode === "cpu" && playerWon) {
          if (state.difficulty === "strongest" && !state.protoAlphaUnlocked) {
            saveProtoUnlock();
            state.justUnlockedKey = "unlockAlpha";
            state.pendingUnlockAnim = "alpha";
            state.unlockVisualHold = "alpha";
            syncHomeUI();
          } else if (state.difficulty === "proto_alpha" && !state.protoBetaUnlocked) {
            saveProtoBetaUnlock();
            state.justUnlockedKey = "unlockBeta";
            state.pendingUnlockAnim = "beta";
            state.unlockVisualHold = "beta";
            syncHomeUI();
          } else if (state.difficulty === "proto_beta" && !state.protoOmegaUnlocked) {
            saveProtoOmegaUnlock();
            state.justUnlockedKey = "unlockOmega";
            state.pendingUnlockAnim = "omega";
            state.unlockVisualHold = "omega";
            syncHomeUI();
          }
        }
        AudioFX.stopBgm();
        populateResultData();
        const tEnd = T();
        elResultWaitTitle.textContent = black > white
          ? tEnd.waitTitleBlack(black, white)
          : white > black
            ? tEnd.waitTitleWhite(black, white)
            : tEnd.waitTitleDraw(black, white);
        elResultWaitBar.classList.remove("hidden");
        updateGameUI();
        if (state.screen === "game") setScreen("result");
      }

      let cpuWorker = null;
      let cpuWorkerReqId = 0;
      let cpuWorkerFailed = false;
      let cpuRequest = null;
      let cpuReplyTimer = null;
      let cpuReplyCheck = null;
      // Ω's worker search budget is 850ms. Leave ample scheduling headroom.
      const CPU_REPLY_LIMIT_MS = 6000;

      function pauseCpuReplyTimer() {
        if (cpuReplyTimer !== null) clearTimeout(cpuReplyTimer);
        cpuReplyTimer = null;
      }

      function armCpuReplyTimer() {
        if (!document.hidden && cpuReplyCheck && cpuReplyTimer === null) {
          cpuReplyTimer = setTimeout(cpuReplyCheck, CPU_REPLY_LIMIT_MS);
        }
      }

      function clearCpuReplyTimer() {
        pauseCpuReplyTimer();
        cpuReplyCheck = null;
      }

      function retireCpuWorker() {
        const worker = cpuWorker;
        cpuWorker = null;
        if (!worker) return;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }

      function cancelCpuSearch() {
        clearCpuReplyTimer();
        if (cpuRequest && !cpuRequest.ready) retireCpuWorker();
        cpuRequest = null;
      }

      function isCurrentCpuTurn(session) {
        return state.sessionId === session && state.screen === "game" &&
          !state.gameOver && state.mode === "cpu" && state.turn === getCpuColor();
      }

      function acceptCpuReply(request, move = null) {
        if (cpuRequest !== request || request.ready || !isCurrentCpuTurn(request.session)) return;
        clearCpuReplyTimer();
        request.ready = true;
        request.move = move;
        flushCpuTurn();
      }

      function flushCpuTurn() {
        const request = cpuRequest;
        if (document.hidden || boardHiddenAt !== null || !request?.ready ||
            !isCurrentCpuTurn(request.session)) return;
        // Claim before calling either path: a resumed tab or duplicate reply
        // must not apply the same turn again, even when the move does not exist.
        cpuRequest = null;
        state.busy = false;
        const {move} = request;
        if (Number.isInteger(move?.r) && Number.isInteger(move?.c) &&
            state.board[move.r]?.[move.c] === EMPTY && executeMove(move.r, move.c)) return;
        const fallback = chooseCpuMove();
        if (!fallback || !executeMove(fallback.r, fallback.c)) advanceTurn();
      }

      function failCpuWorker(worker, request, disableWorker = true) {
        if (worker !== cpuWorker || cpuRequest !== request || request.ready) return;
        retireCpuWorker();
        cpuWorkerFailed = disableWorker;
        acceptCpuReply(request);
      }

      function getCpuWorker() {
        if (cpuWorkerFailed || typeof Worker === "undefined") return null;
        if (cpuWorker) return cpuWorker;
        try {
          cpuWorker = new Worker(new URL("../workers/cpu.js", import.meta.url));
        } catch (error) {
          cpuWorkerFailed = true;
        }
        return cpuWorker;
      }

      function scheduleCpuIfNeeded() {
        const session = state.sessionId;
        if (!isCurrentCpuTurn(session) || state.cpuTimer !== null || cpuRequest) return;
        state.busy = true;
        updateGameUI();
        const delayMs = state.difficulty === "proto_omega" ? 220 : 340;
        state.cpuTimer = setTimeout(() => {
          state.cpuTimer = null;
          if (!isCurrentCpuTurn(session)) return;
          const request = {session, id:++cpuWorkerReqId, ready:false, move:null};
          cpuRequest = request;
          const worker = getCpuWorker();
          if (!worker) {
            acceptCpuReply(request);
            return;
          }
          worker.onmessage = ({data}) => {
            if (worker !== cpuWorker || !data || data.reqId !== request.id || data.sessionId !== session) return;
            acceptCpuReply(request, data.ok === true ? data.move : null);
          };
          worker.onerror = worker.onmessageerror = () => failCpuWorker(worker, request);
          cpuReplyCheck = () => {
            if (worker !== cpuWorker || cpuRequest !== request || request.ready) return;
            cpuReplyTimer = null;
            if (!document.hidden) failCpuWorker(worker, request, false);
          };
          armCpuReplyTimer();
          try {
            worker.postMessage({
              sessionId: session,
              reqId: request.id,
              board: state.board,
              boardSize: BOARD_SIZE,
              difficulty: state.difficulty,
              rotationMode: state.rotationMode,
              playerColor: state.playerColor,
              moveCount: state.moveCount
            });
          } catch (error) {
            failCpuWorker(worker, request);
          }
        }, delayMs);
      }

      function populateResultData() {
        const t = T();
        elResUndoStat.classList.toggle("hidden", state.mode !== "cpu");
        elResStatUndo.textContent = String(state.cpuUndoCount);
        const { black, white } = countDiscs(state.board);
        const total = Math.max(1, black + white);
        const blackPct = (black / total) * 100;

        elFinalBlack.textContent = String(black);
        elFinalWhite.textContent = String(white);
        elResBarBlack.style.width = `${blackPct}%`;
        elResBarWhite.style.width = `${100 - blackPct}%`;

        elResLabelBlack.textContent = state.mode === "cpu" ? (state.playerColor === BLACK ? t.resBlackYou : t.resBlackCpu) : t.resBlackFirst;
        elResLabelWhite.textContent = state.mode === "cpu" ? (state.playerColor === WHITE ? t.resWhiteYou : t.resWhiteCpu) : t.resWhiteSecond;

        const diffNames = {
          normal: t.diffNormal,
          hard: t.diffHard,
          strongest: t.diffStrongest,
          proto_alpha: t.diffAlpha,
          proto_beta: t.diffBeta,
          proto_omega: t.diffOmega
        };
        const rotShort = state.rotationMode === "cw" ? t.rotShortCw : state.rotationMode === "ccw" ? t.rotShortCcw : getAltShortLabel(BOARD_SIZE, t);
        const unlockMsg = state.justUnlockedKey ? t[state.justUnlockedKey] : "";
        elResultUnlockNote.textContent = unlockMsg;
        elResultUnlockNote.classList.toggle("hidden", !unlockMsg);
        const resultMode = state.mode === "cpu" ? diffNames[state.difficulty]
          : state.mode === "online" ? t.modeOnline : t.pvp;
        elResStatSize.textContent = `${BOARD_SIZE}×${BOARD_SIZE} · ${rotShort}`;
        document.getElementById("res-stat-mode").textContent = resultMode;
        elResStatMoves.textContent = t.movesVal(state.moveCount);
        elResStatShifts.textContent = t.shiftsVal(state.shiftCount);

        if (state.mode === "online" && remoteState?.status === "finished" && remoteState.endedReason !== "board") {
          const winner = remoteState.winner;
          elResultKicker.textContent = winner === BLACK ? t.resBlackWins : winner === WHITE ? t.resWhiteWins : t.matchEnded;
          elResultTitle.textContent = winner === BLACK ? t.titleBlackWin : winner === WHITE ? t.titleWhiteWin : t.matchEnded;
          elResultSubtitle.textContent = cloudMessage(remoteState.endedReason);
          return;
        }
        if (black > white) {
          if (state.mode === "cpu") {
            elResultKicker.textContent = state.playerColor === BLACK ? t.resVictory : t.resDefeat;
            elResultTitle.textContent = state.playerColor === BLACK ? t.titleYouWin : t.titleCpuWin;
          } else {
            elResultKicker.textContent = t.resBlackWins;
            elResultTitle.textContent = t.titleBlackWin;
          }
          elResultSubtitle.textContent = t.subMargin(black - white);
        } else if (white > black) {
          if (state.mode === "cpu") {
            elResultKicker.textContent = state.playerColor === WHITE ? t.resVictory : t.resDefeat;
            elResultTitle.textContent = state.playerColor === WHITE ? t.titleYouWin : t.titleCpuWin;
          } else {
            elResultKicker.textContent = t.resWhiteWins;
            elResultTitle.textContent = t.titleWhiteWin;
          }
          elResultSubtitle.textContent = t.subMargin(white - black);
        } else {
          elResultKicker.textContent = t.resDrawKicker;
          elResultTitle.textContent = t.titleDraw;
          elResultSubtitle.textContent = t.subDraw;
        }
      }

      function resultBoardKey() {
        return state.board.map(row => row.join("")).join("/") + ":" + state.moveCount;
      }

      function beginResultReveal(now, manual = false) {
        if (!state.gameOver || resultReveal) return;
        const rings = RINGS.map(ring => ring.slice());
        // Use the direction of the final in-game shift. A match ending before
        // rotations start (e.g. a disconnect) uses its configured next direction.
        const dir = getShiftDirForMove(state.moveCount, BOARD_SIZE, state.rotationMode) ||
          getDisplayShiftDir(state.moveCount, BOARD_SIZE, state.rotationMode);
        const beforeShift = rotateBoard(state.board, -dir);
        // Start at the upper left and follow each clockwise perimeter inwards.
        const placements = rings.flatMap((ring, layer) => ring.flatMap(([r, c], position) =>
          beforeShift[r][c] === EMPTY ? [] : [{r, c, color: beforeShift[r][c], layer, position}]));
        // Preserve the one-cell slide in the simplified presentation. Only
        // remove the decorative drops, fades and hops in reduced motion.
        const reduceMotion = !manual && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const spacing = Math.max(34, Math.min(58, 1550 / Math.max(1, placements.length - 1)));
        const landDuration = reduceMotion ? 0 : 140;
        const placeEnd = placements.length ? (placements.length - 1) * spacing + landDuration : 0;
        let end = placeEnd + 100;
        const spins = [];
        for (let ring = rings.length - 1; ring >= 0; ring--) {
          const duration = reduceMotion ? 320 : 440;
          spins.push({ring, start: end, duration});
          end += duration;
          if (ring > 0) end += 180;
        }
        if (resultReplayButton) resultReplayButton.hidden = true;
        resultReveal = {rings, dir, placements, spacing, landDuration, placeEnd, spins, reduceMotion, start: now,
          end, key: resultBoardKey(), finished: false, started: false, pausedAt: null, lastPlaced: 0,
          lastSoundAt: -Infinity, lastSpin: -1};
      }

      function getResultRevealFrame(plan, elapsed) {
        const spinIndex = plan.spins.findIndex(step => elapsed >= step.start && elapsed < step.start + step.duration);
        const spin = plan.spins[spinIndex];
        const phase = spin ? (elapsed - spin.start) / spin.duration : 0;
        const landingEase = (t) => t * t * (3 - 2 * t);
        const shifts = plan.rings.map(() => 0);
        for (const step of plan.spins) {
          if (elapsed >= step.start + step.duration) shifts[step.ring] = plan.dir;
        }
        if (spin) shifts[spin.ring] = plan.dir * (plan.reduceMotion ? phase : easeInOutCubic(phase));
        const nextPosition = (ring, position) => {
          const pos = (position + ring.length) % ring.length;
          const prev = Math.floor(pos), blend = pos - prev;
          const [r0, c0] = ring[prev], [r1, c1] = ring[(prev + 1) % ring.length];
          return {r: r0 + (r1 - r0) * blend, c: c0 + (c1 - c0) * blend};
        };
        const pieces = [];
        let occupiedSpin = false;
        for (let i = 0; i < plan.placements.length; i++) {
          const item = plan.placements[i];
          const age = elapsed - i * plan.spacing;
          if (age < 0) break;
          const landing = plan.landDuration ? Math.min(1, age / plan.landDuration) : 1;
          const moving = spin?.ring === item.layer;
          if (moving) occupiedSpin = true;
          const {r, c} = nextPosition(plan.rings[item.layer], item.position + shifts[item.layer]);
          const lift = moving && !plan.reduceMotion ? Math.sin(phase * Math.PI) * 0.08 : 0.6 * (1 - landingEase(landing));
          pieces.push({r, c, color: item.color, lift, alpha: Math.min(1, 0.32 + landing * 2)});
        }
        return {pieces, spinIndex,
          emptyRingMarker: spin && !occupiedSpin
            ? nextPosition(plan.rings[spin.ring], shifts[spin.ring]) : null};
      }

      function playResultEnding() {
        if (!AudioFX.enabled || document.hidden) return;
        const {black, white} = countDiscs(state.board);
        const winner = state.mode === "online" && remoteState?.status === "finished" && remoteState.endedReason !== "board"
          ? remoteState.winner : black === white ? 0 : black > white ? BLACK : WHITE;
        if (winner !== BLACK && winner !== WHITE) AudioFX.playDraw();
        else AudioFX.playWin(state.mode === "pvp" ||
          winner === (state.mode === "online" ? state.online.myColor : state.playerColor));
      }

      function canPresentResultReveal() {
        return !document.hidden && modalRules.classList.contains("hidden");
      }

      function syncResultRevealVisibility(now, presenting) {
        const plan = resultReveal;
        if (state.screen !== "result" || !plan?.started || plan.finished) return;
        if (presenting === undefined) {
          const rect = resultSnapshotCanvas.getBoundingClientRect();
          presenting = rect.width >= 1 && rect.height >= 1 && canPresentResultReveal();
        }
        if (!presenting) plan.pausedAt ??= now;
        else if (plan.pausedAt !== null) {
          plan.start += Math.max(0, now - plan.pausedAt);
          plan.pausedAt = null;
        }
      }

      function renderResultSnapshot(now = performance.now(), playSound = false) {
        const rect = resultSnapshotCanvas.getBoundingClientRect();
        const size = Math.floor(Math.min(rect.width, rect.height));
        if (size <= 0) {
          if (playSound) syncResultRevealVisibility(now, false);
          return;
        }
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const pixels = Math.floor(size * dpr);
        if (resultSnapshotCanvas.width !== pixels || resultSnapshotCanvas.height !== pixels) {
          if (resultSnapshotCanvas.width !== pixels) resultSnapshotCanvas.width = pixels;
          if (resultSnapshotCanvas.height !== pixels) resultSnapshotCanvas.height = pixels;
        }
        resultSnapshotCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        resultSnapshotCtx.clearRect(0, 0, size, size);

        // Keep the PCB theme in a fixed overhead view, without directional guides.
        applyOmegaBoardChassis(resultSnapshotCanvas.parentElement, resultSnapshotTime, isOmegaBattle());
        const cam = getCameraParams(size, 0);
        drawBoard3D(resultSnapshotCtx, cam, resultSnapshotTime, true);
        const plan = resultReveal;
        if (!plan || plan.finished) {
          drawSettledDiscs(resultSnapshotCtx, cam);
          if (resultReplayButton) resultReplayButton.hidden = !state.gameOver;
          return;
        }
        if (resultBoardKey() !== plan.key) {
          plan.finished = true;
          drawSettledDiscs(resultSnapshotCtx, cam);
          if (resultReplayButton) resultReplayButton.hidden = !state.gameOver;
          return;
        }
        // Do not spend the opening animation while the result canvas is
        // still hidden, before the canvas has a drawable size, or while
        // the player is reading the rules over a finished online match.
        const presenting = playSound && canPresentResultReveal();
        if (!plan.started && presenting) {
          plan.start = now;
          plan.started = true;
        }
        if (playSound) syncResultRevealVisibility(now, presenting);
        const elapsed = plan.started ? Math.max(0, (plan.pausedAt ?? now) - plan.start) : 0;
        if (elapsed >= plan.end) {
          drawSettledDiscs(resultSnapshotCtx, cam);
          if (presenting) {
            plan.finished = true;
            if (resultReplayButton) resultReplayButton.hidden = false;
            playResultEnding();
          }
          return;
        }
        const frame = getResultRevealFrame(plan, elapsed);
        // Group very rapid placements so the existing SE does not stack
        // dozens of voices on a 10×10 board. Never queue sounds from missed frames.
        if (presenting) {
          if (AudioFX.enabled) {
            if (frame.spinIndex >= 0 && frame.spinIndex !== plan.lastSpin) AudioFX.playShift();
            if (elapsed < plan.placeEnd && frame.pieces.length > plan.lastPlaced &&
                elapsed - plan.lastSoundAt >= 46) {
              AudioFX.playPlace();
              plan.lastSoundAt = elapsed;
              plan.lastPlaced = frame.pieces.length;
            }
          }
          if (frame.spinIndex >= 0) plan.lastSpin = frame.spinIndex;
        }
        // Rings that have moved stay in place; not-yet-shifted rings still
        // show their pre-shift layout. The result is complete only after the outer ring.
        // For an empty ring, animate a single PCB light without adding a disc.
        if (frame.emptyRingMarker) {
          const {bx, by} = cellCenter(frame.emptyRingMarker.r, frame.emptyRingMarker.c);
          const point = project3D(bx, by, 0.045, cam);
          const markerSize = Math.max(2, size / BOARD_SIZE * 0.06);
          resultSnapshotCtx.fillStyle = "#fbbf24";
          resultSnapshotCtx.fillRect(point.x - markerSize / 2, point.y - markerSize / 2, markerSize, markerSize);
        }
        frame.pieces.sort((a, b) => a.r - b.r || a.c - b.c);
        for (const piece of frame.pieces) {
          const {bx, by} = cellCenter(piece.r, piece.c);
          drawDisc3D(resultSnapshotCtx, bx, by, piece.lift * getCellUnit(), piece.color, cam, 1, 1, piece.alpha);
        }
      }

      const resultShareButton = document.getElementById("btn-result-share");
      const resultShareDialog = document.getElementById("result-share-dialog");
      const resultShareSave = document.getElementById("result-share-save");
      const resultSharePost = document.getElementById("result-share-post");
      const resultShareHint = document.getElementById("result-share-hint");
      let shareResult = null;

      function clearResultShare() {
        if (!resultShareButton || !resultShareDialog || !resultShareSave || !resultSharePost) return;
        if (shareResult?.imageUrl) URL.revokeObjectURL(shareResult.imageUrl);
        shareResult = null;
        if (resultShareDialog.open) resultShareDialog.close();
        resultShareSave.removeAttribute("href");
        resultSharePost.removeAttribute("href");
        resultShareButton.disabled = true;
      }

      function prepareResultShare() {
        clearResultShare();
        if (!resultShareButton || !resultShareDialog || !resultShareSave || !resultSharePost || !resultShareHint ||
            !state.gameOver || state.screen !== "result") return;
        const value = (id) => document.getElementById(id).textContent.trim();
        const title = value("home-title-main");
        const outcome = value("result-title");
        const detail = value("result-subtitle");
        const t = T();
        const online = state.mode === "online" && state.online.myColor;
        const blackLabel = online ? (state.online.myColor === BLACK ? t.resBlackYou : `${t.resBlackFirst} (${t.oppShort})`) : value("res-label-black");
        const whiteLabel = online ? (state.online.myColor === WHITE ? t.resWhiteYou : `${t.resWhiteSecond} (${t.oppShort})`) : value("res-label-white");
        const black = `${blackLabel}  ${value("final-black")}`;
        const white = `${whiteLabel}  ${value("final-white")}`;
        const mode = `${value("res-stat-size")} · ${value("res-stat-mode")}`;
        const moves = `${value("res-hdr-moves")} ${value("res-stat-moves")} · ${value("res-hdr-shifts")} ${value("res-stat-shifts")}`;
        const undo = state.mode === "cpu" ? `${value("res-undo-label")} ${value("res-stat-undo")}` : "";
        const note = state.justUnlockedKey ? value("result-unlock-note") : "";
        const text = [`${title} · ${outcome}`, detail, `${black} / ${white}`, mode,
          "#回転リバーシ", "#RotationReversi"].filter(Boolean).join("\n");
        const gameUrl = document.querySelector('link[rel="canonical"]').href;
        const intent = new URL("https://x.com/intent/tweet");
        intent.search = new URLSearchParams({text, url: gameUrl});
        const result = {text, gameUrl, blob: null, file: null, imageUrl: null, intent: intent.href};
        shareResult = result;

        const enable = () => {
          if (result === shareResult) resultShareButton.disabled = false;
        };
        try {
          const image = document.createElement("canvas");
          const width = 720, boardSize = 640, boardTop = 104;
          image.width = width;
          image.height = note ? 1018 : 986;
          const ctx = image.getContext("2d");
          if (!ctx) { enable(); return; }
          const omega = isOmegaBattle();
          ctx.fillStyle = "#081510";
          ctx.fillRect(0, 0, width, image.height);
          ctx.fillStyle = omega ? "#5c400b" : "#102b21";
          ctx.fillRect(40, boardTop, boardSize, boardSize);
          ctx.save();
          ctx.translate(40, boardTop);
          const cam = getCameraParams(boardSize, 0);
          drawBoard3D(ctx, cam, resultSnapshotTime, true);
          drawSettledDiscs(ctx, cam);
          ctx.restore();
          ctx.strokeStyle = omega ? "#f5c85d" : "#2b8464";
          ctx.strokeRect(40.5, boardTop + 0.5, boardSize - 1, boardSize - 1);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "#ecfff5";
          ctx.font = "800 39px system-ui, sans-serif";
          ctx.fillText(title, width / 2, 54, 652);
          ctx.font = "800 36px system-ui, sans-serif";
          ctx.fillText(outcome, width / 2, 774, 652);
          ctx.font = "600 21px system-ui, sans-serif";
          ctx.fillStyle = "#a4ddc2";
          ctx.fillText(detail, width / 2, 805, 652);
          ctx.font = "800 29px system-ui, sans-serif";
          ctx.fillStyle = "#ecfff5";
          ctx.fillText(black, 193, 851, 292);
          ctx.fillText(white, 527, 851, 292);
          ctx.fillStyle = "#a4ddc2";
          ctx.font = "600 23px system-ui, sans-serif";
          ctx.fillText(mode, width / 2, 903, 652);
          ctx.font = "600 20px system-ui, sans-serif";
          ctx.fillText([moves, undo].filter(Boolean).join(" · "), width / 2, 948, 652);
          if (note) ctx.fillText(note, width / 2, 985, 652);
          image.toBlob((blob) => {
            if (result !== shareResult) return;
            result.blob = blob;
            try {
              if (blob && typeof File === "function") result.file = new File([blob], "rotation-reversi-result.png", {type: "image/png"});
            } catch {
              // Some embedded browsers support downloading a Blob but reject File construction.
            } finally {
              enable();
            }
          }, "image/png");
        } catch {
          enable();
        }
      }

      async function shareFinishedMatch() {
        const result = shareResult;
        if (!result || resultShareButton.disabled) return;
        if (result.file && typeof navigator.share === "function" && typeof navigator.canShare === "function") {
          const data = {text: `${result.text}\n${result.gameUrl}`, files: [result.file]};
          try {
            if (navigator.canShare(data)) {
              resultShareButton.disabled = true;
              await navigator.share(data);
              return;
            }
          } catch (error) {
            if (error?.name === "AbortError") return;
          } finally {
            if (result === shareResult) resultShareButton.disabled = false;
          }
        }
        if (result !== shareResult || !resultShareDialog.isConnected) return;
        resultSharePost.href = result.intent;
        if (result.blob && typeof URL.createObjectURL === "function") {
          try {
            result.imageUrl ??= URL.createObjectURL(result.blob);
            resultShareSave.href = result.imageUrl;
          } catch {
            // Keep the text post available if the image cannot be saved here.
          }
        }
        resultShareSave.hidden = !result.imageUrl;
        resultShareHint.hidden = !result.imageUrl;
        if (!resultShareDialog.open) resultShareDialog.showModal();
      }
      resultShareButton?.addEventListener("click", () => { void shareFinishedMatch(); });
      resultReplayButton?.addEventListener("click", () => {
        if (state.screen !== "result" || !state.gameOver || (resultReveal && !resultReveal.finished)) return;
        const now = performance.now();
        resultReveal = null;
        beginResultReveal(now, true);
        renderResultSnapshot(now, true);
      });

      function updateGameUI() {
        const isUndoAvailable = canUndoCpuMove();
        gameBtnUndo.classList.toggle("hidden", state.mode !== "cpu");
        gameBtnUndo.disabled = !isUndoAvailable;
        const { black, white } = countDiscs(state.board);
        const total = Math.max(1, black + white);
        const blackPct = (black / total) * 100;

        elScoreBlack.textContent = String(black);
        elScoreWhite.textContent = String(white);
        elBarBlack.style.width = `${blackPct}%`;
        elBarWhite.style.width = `${100 - blackPct}%`;

        const t = T();
        if (state.mode === "cpu") {
          elHudBlackLabel.textContent = state.playerColor === BLACK ? t.youShort : t.cpuShort;
          elHudWhiteLabel.textContent = state.playerColor === WHITE ? t.youShort : t.cpuShort;
        } else if (state.mode === "online") {
          elHudBlackLabel.textContent = state.online.myColor === BLACK ? t.youShort : t.oppShort;
          elHudWhiteLabel.textContent = state.online.myColor === WHITE ? t.youShort : t.oppShort;
        } else {
          elHudBlackLabel.textContent = t.blkShort;
          elHudWhiteLabel.textContent = t.whtShort;
        }

        const isCpuTurn = state.mode === "cpu" && state.turn === getCpuColor();
        const isOnlineMode = state.mode === "online" && state.online.active;
        const onlineTurnLabel = state.turn === state.online.myColor ? t.yourTurn : t.theirTurn;
        if (state.gameOver) {
          elTurnText.textContent = t.matchEnded;
          elHudBlack.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-transparent bg-black/45 transition-colors shrink-0";
          elHudWhite.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-transparent bg-black/45 transition-colors shrink-0";
        } else if (state.turn === BLACK) {
          elTurnText.textContent = isOnlineMode ? onlineTurnLabel : (isCpuTurn ? t.cpuThinking : t.blackTurn);
          elHudBlack.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-emerald-400/85 bg-black/80 transition-colors shrink-0";
          elHudWhite.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-transparent bg-black/40 transition-colors shrink-0";
        } else {
          elTurnText.textContent = isOnlineMode ? onlineTurnLabel : (isCpuTurn ? t.cpuThinking : t.whiteTurn);
          elHudWhite.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-emerald-400/85 bg-black/80 transition-colors shrink-0";
          elHudBlack.className = "flex items-center gap-2 px-2.5 py-0.5 rounded-md border border-transparent bg-black/40 transition-colors shrink-0";
        }

        const shiftStart = getShiftStartMove(BOARD_SIZE, state.rotationMode);
        const until = shiftStart - state.moveCount;
        const dispDir = (state.anim && state.anim.type === "shift")
          ? (state.anim.dir || 1)
          : (state.anim && state.anim.type === "flip" && state.anim.shiftDir)
            ? state.anim.shiftDir
            : getDisplayShiftDir(state.moveCount, BOARD_SIZE, state.rotationMode);
        const dirSym = dispDir < 0 ? "↺" : "↻";
        if (until > 1) {
          elShiftBadge.className = "text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-emerald-950 text-emerald-200 border border-emerald-700/60 shrink-0 whitespace-nowrap";
          elShiftBadge.textContent = t.shiftCountdown(until);
        } else if (until === 1) {
          elShiftBadge.className = "text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-orange-500/20 text-orange-200 border border-orange-400/60 shrink-0 whitespace-nowrap";
          elShiftBadge.textContent = t.nextShift(dirSym);
        } else {
          elShiftBadge.className = "shift-live-led text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-orange-500 text-slate-950 shrink-0 whitespace-nowrap";
          elShiftBadge.textContent = t.shiftCountBadge(dirSym, state.shiftCount);
        }
      }

      function startNewMatch() {
        resultReveal = null;
        resultPresentationKey = null;
        resultSharePrepared = false;
        clearResultShare();
        state.sessionId++;
        cancelCpuSearch();
        state.cpuUndoHistory.length = 0;
        state.cpuUndoCount = 0;
        if (state.cpuTimer) { clearTimeout(state.cpuTimer); state.cpuTimer = null; }
        if (state.passTimer) { clearTimeout(state.passTimer); state.passTimer = null; }
        elPassOverlay.classList.add("hidden");
        elResultWaitBar.classList.add("hidden");
        shiftFlash.style.borderColor = "rgba(249, 115, 22, 0)";
        shiftFlash.style.boxShadow = "none";

        buildBoardGeometry(state.boardSize);
        state.board = createInitialBoard(state.boardSize);
        state.turn = BLACK;
        state.moveCount = 0;
        state.shiftCount = 0;
        state.gameOver = false;
        state.busy = false;
        state.justUnlockedKey = "";
        state.lastMove = null;
        state.hoverCell = null;
        state.anim = null;
        state.tilt = state.viewMode === "angled" ? 1 : 0;
        state.targetTilt = state.tilt;

        setScreen("game");
        syncViewButtons();
        updateGameUI();
        countMatch(globalThis.crypto?.randomUUID?.());
        scheduleCpuIfNeeded();
      }

      // ================================================================
      // 3D透視投影＋電子基板風オセロ盤＆オセロ駒レンダラー
      // ================================================================
      let canvasCssSize = 480;
      const CAM_DIST = 16.5;
      const MAX_TILT_RAD = (38 * Math.PI) / 180;

      function getCellUnit() {
        return 8 / BOARD_SIZE;
      }

      function cellCenter(r, c) {
        const u = getCellUnit();
        return { bx: -4 + (c + 0.5) * u, by: -4 + (r + 0.5) * u };
      }

      function getCameraParams(size = canvasCssSize, tilt = state.tilt) {
        const theta = tilt * MAX_TILT_RAD;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const baseScale = size / (9.6 + tilt * 1.65);
        const focal = baseScale * CAM_DIST;
        const cx = size * 0.5;
        const cy = size * (0.5 - tilt * 0.032);
        return { tilt, theta, cosT, sinT, focal, cx, cy, baseScale };
      }

      function project3D(x, y, z, cam) {
        const zc = CAM_DIST - y * cam.sinT - z * cam.cosT;
        const yc = y * cam.cosT - z * cam.sinT;
        const s = cam.focal / zc;
        return { x: cam.cx + x * s, y: cam.cy + yc * s, scale: s };
      }

      function screenToBoardPlane(sx, sy) {
        const cam = getCameraParams();
        const nx = (sx - cam.cx) / cam.focal;
        const ny = (sy - cam.cy) / cam.focal;
        const denom = cam.cosT + ny * cam.sinT;
        if (Math.abs(denom) < 1e-6) return null;
        const y = (ny * CAM_DIST) / denom;
        const x = nx * (CAM_DIST - y * cam.sinT);
        return { x, y };
      }

      let viewportWidth = 0;
      let viewportHeight = 0;
      let boardBackingDpr = 0;

      function resizeCanvas(restored = false) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = window.visualViewport;
        const layoutViewport = !viewport || Math.abs(viewport.scale - 1) > 0.01;
        const vw = Math.floor(layoutViewport ? window.innerWidth : viewport.width);
        const vh = Math.floor(layoutViewport ? window.innerHeight : viewport.height);
        if (vw !== viewportWidth || vh !== viewportHeight) {
          viewportWidth = vw;
          viewportHeight = vh;
          document.documentElement.style.setProperty("--rr-viewport-width", `${vw}px`);
          document.documentElement.style.setProperty("--rr-viewport-height", `${vh}px`);
        }

        const ambientWidth = Math.floor(vw * dpr);
        const ambientHeight = Math.floor(vh * dpr);
        if (ambientCanvas.width !== ambientWidth) ambientCanvas.width = ambientWidth;
        if (ambientCanvas.height !== ambientHeight) ambientCanvas.height = ambientHeight;
        ambientCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

        if (state.screen === "result") {
          renderResultSnapshot();
          return;
        }
        if (state.screen !== "game" || !elBoardSlot || !elBoardWrapper) return;

        const slot = elBoardSlot.getBoundingClientRect();
        const fit = Math.floor(Math.min(slot.width, slot.height));
        if (fit > 0) {
          elBoardWrapper.style.width = `${fit}px`;
          elBoardWrapper.style.height = `${fit}px`;
        }

        const rect = canvas.getBoundingClientRect();
        const size = Math.floor(Math.min(rect.width, rect.height));
        if (size <= 0) return;
        const pixels = Math.max(1, Math.floor(size * dpr));
        const changed = canvas.width !== pixels || canvas.height !== pixels ||
          size !== canvasCssSize || dpr !== boardBackingDpr;
        if (canvas.width !== pixels) canvas.width = pixels;
        if (canvas.height !== pixels) canvas.height = pixels;
        canvasCssSize = size;
        boardBackingDpr = dpr;
        if (changed || restored === true) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          if (!document.hidden) renderGameBoard(performance.now(), false);
        }
      }

      function easeInOutCubic(t) {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      }

      function drawQuad(ctx, pts, fillStyle, strokeStyle = null, lineWidth = 1) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        if (fillStyle) {
          ctx.fillStyle = fillStyle;
          ctx.fill();
        }
        if (strokeStyle) {
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
      }

      function drawHexBolt(ctx, x, y, cam) {
        const p = project3D(x, y, 0.02, cam);
        const rx = p.scale * 0.13;
        const ry = rx * Math.max(0.35, cam.cosT);
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = "#323a36";
        ctx.fill();
        ctx.strokeStyle = "rgba(212, 224, 218, 0.35)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          const bx = p.x + Math.cos(a) * rx * 0.52;
          const by = p.y + Math.sin(a) * ry * 0.52;
          if (i === 0) ctx.moveTo(bx, by);
          else ctx.lineTo(bx, by);
        }
        ctx.closePath();
        ctx.fillStyle = "#080b09";
        ctx.fill();
        ctx.restore();
      }

      // 電子基板（PCB）の銅箔パターン＆スルーホールビア描画
      function drawPcbTraces(ctx, cam, u) {
        ctx.save();
        // 1) 45度配線パターン（各マス内部に規則的なプリント基板トレース）
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (let r = 0; r < BOARD_SIZE; r++) {
          for (let c = 0; c < BOARD_SIZE; c++) {
            const x0 = -4 + c * u;
            const y0 = -4 + r * u;
            const seed = (r * 7 + c * 13) % 4;
            ctx.strokeStyle = (r + c) % 2 === 0
              ? "rgba(52, 211, 153, 0.16)"
              : "rgba(217, 179, 98, 0.14)";
            ctx.lineWidth = BOARD_SIZE >= 10 ? 0.85 : 1.05;

            let pts3D;
            if (seed === 0) {
              pts3D = [
                [x0 + u * 0.14, y0 + u * 0.18],
                [x0 + u * 0.34, y0 + u * 0.18],
                [x0 + u * 0.48, y0 + u * 0.32]
              ];
            } else if (seed === 1) {
              pts3D = [
                [x0 + u * 0.86, y0 + u * 0.22],
                [x0 + u * 0.68, y0 + u * 0.22],
                [x0 + u * 0.54, y0 + u * 0.36]
              ];
            } else if (seed === 2) {
              pts3D = [
                [x0 + u * 0.16, y0 + u * 0.82],
                [x0 + u * 0.36, y0 + u * 0.82],
                [x0 + u * 0.5, y0 + u * 0.68]
              ];
            } else {
              pts3D = [
                [x0 + u * 0.84, y0 + u * 0.78],
                [x0 + u * 0.64, y0 + u * 0.78],
                [x0 + u * 0.5, y0 + u * 0.64]
              ];
            }
            ctx.beginPath();
            pts3D.forEach(([px, py], idx) => {
              const p = project3D(px, py, 0.002, cam);
              if (idx === 0) ctx.moveTo(p.x, p.y);
              else ctx.lineTo(p.x, p.y);
            });
            ctx.stroke();

            // トレース端点の極小金メッキビア（スルーホール）
            const endPt = pts3D[pts3D.length - 1];
            const vp = project3D(endPt[0], endPt[1], 0.003, cam);
            const vr = Math.max(1.2, vp.scale * 0.032 * u);
            ctx.beginPath();
            ctx.ellipse(vp.x, vp.y, vr, vr * cam.cosT, 0, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(217, 179, 98, 0.36)";
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(vp.x, vp.y, vr * 0.45, vr * 0.45 * cam.cosT, 0, 0, Math.PI * 2);
            ctx.fillStyle = "#062b1a";
            ctx.fill();
          }
        }

        // 2) 同心リング境界に沿った基板バスライン（ごく薄い銅箔リング）
        ctx.strokeStyle = "rgba(16, 185, 129, 0.18)";
        ctx.lineWidth = 1.0;
        for (let layer = 0; layer < BOARD_SIZE / 2; layer++) {
          const inset = (layer + 0.06) * u;
          const xMin = -4 + inset;
          const xMax = 4 - inset;
          const pts = [
            project3D(xMin, xMin, 0.002, cam),
            project3D(xMax, xMin, 0.002, cam),
            project3D(xMax, xMax, 0.002, cam),
            project3D(xMin, xMax, 0.002, cam)
          ];
          drawQuad(ctx, pts, null, "rgba(52, 211, 153, 0.14)", 0.9);
        }
        ctx.restore();
      }


      // ================================================================
      // 回転駒型決戦兵器（proto_omega）専用ステージ演出（v19）
      // - 盤面: 緑→赤のゆっくり点滅 (4.2秒周期)
      // - フレーム＆台座: 黒⇔金色で盤面の赤と完全同期点滅
      // - 矢印: 黄色発光
      // - 盤面全体: 3秒に1回、黄色い稲妻が盤面全体を迸る
      // - 背景: たまに青いイナヅマが迸る
      // ================================================================
      function isOmegaBattle() {
        return state.mode === "cpu" && state.difficulty === "proto_omega";
      }

      function getOmegaPulse(now) {
        // 0.0 = 緑盤面＆黒フレーム/台座 → 1.0 = 赤盤面＆金色フレーム/台座（4.2秒のゆっくり同期周期）
        return 0.5 - 0.5 * Math.cos((now / 4200) * Math.PI * 2);
      }

      function lerpRgbStr(c1, c2, t, alpha) {
        const clamped = Math.max(0, Math.min(1, t));
        const r = Math.round(c1[0] + (c2[0] - c1[0]) * clamped);
        const g = Math.round(c1[1] + (c2[1] - c1[1]) * clamped);
        const b = Math.round(c1[2] + (c2[2] - c1[2]) * clamped);
        return alpha === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }

      function buildLightningPath(x1, y1, x2, y2, segs, jitter, branchChance) {
        const pts = [{ x: x1, y: y1 }];
        const branches = [];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        for (let i = 1; i < segs; i++) {
          const frac = i / segs;
          const env = Math.sin(frac * Math.PI);
          const off = (Math.random() - 0.5) * 2 * jitter * (0.45 + 0.55 * env);
          const px = x1 + dx * frac + nx * off;
          const py = y1 + dy * frac + ny * off;
          pts.push({ x: px, y: py });
          if (branchChance > 0 && Math.random() < branchChance && i > 1 && i < segs - 1) {
            const bAngle = Math.atan2(dy, dx) + (Math.random() < 0.5 ? 1 : -1) * (0.38 + Math.random() * 0.45);
            const bLen = len * (0.18 + Math.random() * 0.24);
            const bx2 = px + Math.cos(bAngle) * bLen;
            const by2 = py + Math.sin(bAngle) * bLen;
            branches.push(buildLightningPath(px, py, bx2, by2, Math.max(3, Math.floor(segs * 0.45)), jitter * 0.55, 0));
          }
        }
        pts.push({ x: x2, y: y2 });
        return { pts, branches };
      }

      function strokeLightningTree(targetCtx, tree, coreColor, glowColor, lineWidth, alpha) {
        const drawPath = (pts, lw) => {
          if (!pts || pts.length < 2) return;
          targetCtx.beginPath();
          targetCtx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) targetCtx.lineTo(pts[i].x, pts[i].y);
          targetCtx.lineWidth = lw;
          targetCtx.stroke();
        };
        targetCtx.save();
        targetCtx.lineCap = "round";
        targetCtx.lineJoin = "round";
        targetCtx.globalAlpha = alpha;
        // 外側グロー層
        targetCtx.strokeStyle = glowColor;
        targetCtx.shadowColor = glowColor;
        targetCtx.shadowBlur = 18;
        drawPath(tree.pts, lineWidth * 2.2);
        for (const br of tree.branches) drawPath(br.pts, lineWidth * 1.35);
        // 内側ハイライト芯
        targetCtx.strokeStyle = coreColor;
        targetCtx.shadowBlur = 6;
        drawPath(tree.pts, Math.max(1.0, lineWidth * 0.9));
        for (const br of tree.branches) drawPath(br.pts, Math.max(0.7, lineWidth * 0.55));
        targetCtx.restore();
      }

      const omegaBgLightning = {
        nextAt: 0,
        startAt: 0,
        duration: 300,
        bolts: []
      };

      const omegaBoardLightning = {
        lastCycle: -1,
        bolts: []
      };

      let omegaChassisActive = false;

      function syncOmegaBoardChassis(now, active) {
        const wrapper = document.getElementById("board-wrapper");
        if (!wrapper) return;
        if (!active && !omegaChassisActive) return;
        omegaChassisActive = active;
        applyOmegaBoardChassis(wrapper, now, active);
      }

      function applyOmegaBoardChassis(wrapper, now, active) {
        if (!active) {
          wrapper.style.background = "";
          wrapper.style.borderColor = "";
          wrapper.style.boxShadow = "";
          return;
        }
        const p = getOmegaPulse(now);
        const bgTop = lerpRgbStr([22, 24, 26], [180, 128, 16], p);
        const bgMid = lerpRgbStr([11, 12, 14], [116, 76, 10], p);
        const bgBot = lerpRgbStr([5, 6, 7], [58, 34, 6], p);
        const borderCol = lerpRgbStr([56, 62, 68], [250, 204, 21], p, (0.34 + p * 0.54).toFixed(3));
        const glowCol = lerpRgbStr([15, 18, 22], [245, 158, 11], p, (0.14 + p * 0.44).toFixed(3));
        const insetTop = lerpRgbStr([140, 150, 160], [254, 240, 138], p, (0.12 + p * 0.42).toFixed(3));
        wrapper.style.background = `linear-gradient(145deg, ${bgTop} 0%, ${bgMid} 55%, ${bgBot} 100%)`;
        wrapper.style.borderColor = borderCol;
        wrapper.style.boxShadow = `0 28px 66px rgba(0, 0, 0, 0.80), 0 0 ${Math.round(14 + p * 26)}px ${glowCol}, inset 0 1px 0 ${insetTop}, inset 0 -2px 8px rgba(0, 0, 0, 0.78)`;
      }

      function renderOmegaBoardLightning(cam, now) {
        const cycleIdx = Math.floor(now / 3000);
        const cycleMs = now % 3000;
        const flashDuration = 380;
        if (cycleMs >= flashDuration) return;

        // 3秒周期ごとに盤面全体を横断する黄色い稲妻ツリーを生成
        if (omegaBoardLightning.lastCycle !== cycleIdx) {
          omegaBoardLightning.lastCycle = cycleIdx;
          const specs = [
            [-4.1, -3.6 + Math.random() * 1.6, 4.1, 2.0 + Math.random() * 1.8],
            [4.1, -3.6 + Math.random() * 1.6, -4.1, 2.0 + Math.random() * 1.8],
            [-4.1, -0.8 + Math.random() * 1.6, 4.1, -0.8 + Math.random() * 1.6],
            [-2.4 + Math.random() * 4.8, -4.1, -2.4 + Math.random() * 4.8, 4.1],
            [-3.6, 3.4 - Math.random() * 1.4, 3.6, -3.4 + Math.random() * 1.4]
          ];
          omegaBoardLightning.bolts = specs.map(([bx1, by1, bx2, by2]) => {
            const p1 = project3D(bx1, by1, 0.06, cam);
            const p2 = project3D(bx2, by2, 0.06, cam);
            const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            return buildLightningPath(p1.x, p1.y, p2.x, p2.y, 11, Math.max(10, dist * 0.075), 0.36);
          });
        }

        const t = cycleMs / flashDuration;
        // 稲妻らしい2連スパーク減衰エンベロープ
        const flicker = t < 0.22 ? 1.0 : t < 0.36 ? 0.38 : t < 0.56 ? 0.92 : Math.max(0, 1 - (t - 0.56) / 0.44);
        if (flicker <= 0.01) return;

        // 盤面全体の微細な黄色放電フラッシュ
        const inner = 4.05;
        drawQuad(ctx, [
          project3D(-inner, -inner, 0.05, cam),
          project3D(inner, -inner, 0.05, cam),
          project3D(inner, inner, 0.05, cam),
          project3D(-inner, inner, 0.05, cam)
        ], `rgba(250, 204, 21, ${(flicker * 0.16).toFixed(3)})`, `rgba(254, 240, 138, ${(flicker * 0.65).toFixed(3)})`, 2.0);

        for (const bolt of omegaBoardLightning.bolts) {
          strokeLightningTree(ctx, bolt, "#fef9c3", "#facc15", 2.0, flicker * 0.95);
        }
      }

      function drawBoard3D(ctx, cam, now, forResult = false) {
        const outer = 4.52;
        const inner = 4.0;
        const depth = -0.44;
        const u = getCellUnit();

        const isShifting = !forResult && state.anim?.type === "shift";

        // シャドウ
        const shOffset = 0.28 * cam.tilt;
        drawQuad(ctx, [
          project3D(-outer - 0.12, -outer + shOffset, depth - 0.08, cam),
          project3D(outer + 0.12, -outer + shOffset, depth - 0.08, cam),
          project3D(outer + 0.18, outer + 0.22 + shOffset, depth - 0.08, cam),
          project3D(-outer - 0.18, outer + 0.22 + shOffset, depth - 0.08, cam)
        ], "rgba(0, 0, 0, 0.56)");

        const omegaMode = isOmegaBattle();
        const omegaP = omegaMode ? getOmegaPulse(now) : 0;

        // マットブラックCNCシャーシ前面（回転駒型決戦兵器戦は黒⇔金色の同期点滅）
        if (cam.tilt > 0.02) {
          const frontPts = [
            project3D(-outer, outer, 0, cam),
            project3D(outer, outer, 0, cam),
            project3D(outer, outer, depth, cam),
            project3D(-outer, outer, depth, cam)
          ];
          const frontGrad = ctx.createLinearGradient(0, frontPts[0].y, 0, frontPts[2].y);
          if (omegaMode) {
            frontGrad.addColorStop(0, lerpRgbStr([22, 24, 26], [245, 198, 42], omegaP));
            frontGrad.addColorStop(0.5, lerpRgbStr([11, 12, 14], [194, 134, 14], omegaP));
            frontGrad.addColorStop(1, lerpRgbStr([4, 5, 6], [108, 62, 10], omegaP));
            drawQuad(ctx, frontPts, frontGrad, lerpRgbStr([72, 78, 84], [254, 240, 138], omegaP, (0.30 + omegaP * 0.55).toFixed(3)), 1.2);
          } else {
            frontGrad.addColorStop(0, "#232926");
            frontGrad.addColorStop(0.5, "#131715");
            frontGrad.addColorStop(1, "#080a09");
            drawQuad(ctx, frontPts, frontGrad, "rgba(148, 170, 158, 0.22)", 1);
          }

          const midL = project3D(-outer + 0.45, outer, depth * 0.5, cam);
          const midR = project3D(outer - 0.45, outer, depth * 0.5, cam);
          ctx.beginPath();
          ctx.moveTo(midL.x, midL.y);
          ctx.lineTo(midR.x, midR.y);
          if (omegaMode) {
            ctx.strokeStyle = isShifting
              ? "rgba(254, 240, 138, 0.96)"
              : lerpRgbStr([120, 96, 36], [254, 240, 138], omegaP, (0.35 + omegaP * 0.60).toFixed(3));
          } else {
            ctx.strokeStyle = isShifting
              ? "rgba(249, 115, 22, 0.85)"
              : "rgba(16, 185, 129, 0.35)";
          }
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        // マットブラック・ガンメタル外枠上面（回転駒型決戦兵器戦は黒⇔金色の同期点滅）
        const topFramePts = [
          project3D(-outer, -outer, 0, cam),
          project3D(outer, -outer, 0, cam),
          project3D(outer, outer, 0, cam),
          project3D(-outer, outer, 0, cam)
        ];
        const metalGrad = ctx.createLinearGradient(topFramePts[0].x, topFramePts[0].y, topFramePts[2].x, topFramePts[2].y);
        if (omegaMode) {
          metalGrad.addColorStop(0, lerpRgbStr([26, 28, 30], [253, 224, 71], omegaP));
          metalGrad.addColorStop(0.5, lerpRgbStr([14, 15, 17], [212, 146, 18], omegaP));
          metalGrad.addColorStop(1, lerpRgbStr([7, 8, 9], [120, 68, 12], omegaP));
          drawQuad(ctx, topFramePts, metalGrad, lerpRgbStr([86, 92, 98], [254, 240, 138], omegaP, (0.32 + omegaP * 0.58).toFixed(3)), 1.5);
        } else {
          metalGrad.addColorStop(0, "#272d2a");
          metalGrad.addColorStop(0.5, "#191e1b");
          metalGrad.addColorStop(1, "#101311");
          drawQuad(ctx, topFramePts, metalGrad, "rgba(168, 190, 178, 0.25)", 1.2);
        }

        // 四隅の精密六角ボルト
        const boltPos = 4.26;
        drawHexBolt(ctx, -boltPos, -boltPos, cam);
        drawHexBolt(ctx, boltPos, -boltPos, cam);
        drawHexBolt(ctx, boltPos, boltPos, cam);
        drawHexBolt(ctx, -boltPos, boltPos, cam);

        // 外枠4辺の精密スリット（回転駒型決戦兵器戦は黒⇔金色同期発光）
        if (omegaMode) {
          ctx.strokeStyle = isShifting
            ? "rgba(254, 240, 138, 0.96)"
            : lerpRgbStr([96, 80, 32], [254, 240, 138], omegaP, (0.32 + omegaP * 0.62).toFixed(3));
        } else {
          ctx.strokeStyle = isShifting ? "rgba(249, 115, 22, 0.85)" : "rgba(16, 185, 129, 0.32)";
        }
        ctx.lineWidth = isShifting ? 2.0 : 1.4;
        for (const [x1, y1, x2, y2] of [
          [-1.2, -4.26, 1.2, -4.26],
          [-1.2, 4.26, 1.2, 4.26],
          [-4.26, -1.2, -4.26, 1.2],
          [4.26, -1.2, 4.26, 1.2]
        ]) {
          const p1 = project3D(x1, y1, 0.01, cam);
          const p2 = project3D(x2, y2, 0.01, cam);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }

        // 盤面プレート（通常: 王道オセログリーン／回転駒型決戦兵器戦: 緑→赤のゆっくり点滅）
        const playPts = [
          project3D(-inner, -inner, 0, cam),
          project3D(inner, -inner, 0, cam),
          project3D(inner, inner, 0, cam),
          project3D(-inner, inner, 0, cam)
        ];
        const boardGrad = ctx.createLinearGradient(playPts[0].x, playPts[0].y, playPts[2].x, playPts[2].y);
        if (omegaMode) {
          boardGrad.addColorStop(0, lerpRgbStr([15, 104, 63], [168, 26, 26], omegaP));
          boardGrad.addColorStop(0.5, lerpRgbStr([11, 82, 49], [128, 18, 18], omegaP));
          boardGrad.addColorStop(1, lerpRgbStr([7, 59, 35], [76, 10, 10], omegaP));
          drawQuad(ctx, playPts, boardGrad, lerpRgbStr([217, 179, 98], [250, 204, 21], omegaP, (0.45 + omegaP * 0.42).toFixed(3)), 1.6);
        } else {
          boardGrad.addColorStop(0, "#0f683f");
          boardGrad.addColorStop(0.5, "#0b5231");
          boardGrad.addColorStop(1, "#073b23");
          drawQuad(ctx, playPts, boardGrad, "rgba(217, 179, 98, 0.42)", 1.5);
        }

        // 同心リングの微細なグリーン階調（オセロカラーを維持）
        for (let r = 0; r < BOARD_SIZE; r++) {
          for (let c = 0; c < BOARD_SIZE; c++) {
            const ringIdx = RING_INDEX[r][c];
            const fill = state.showGuide
              ? (ringIdx % 2 === 0 ? "rgba(255, 255, 255, 0.032)" : "rgba(0, 0, 0, 0.085)")
              : ((r + c) % 2 === 1 ? "rgba(0, 0, 0, 0.055)" : null);
            if (!fill) continue;
            const x0 = -4 + c * u;
            const y0 = -4 + r * u;
            drawQuad(ctx, [
              project3D(x0, y0, 0, cam),
              project3D(x0 + u, y0, 0, cam),
              project3D(x0 + u, y0 + u, 0, cam),
              project3D(x0, y0 + u, 0, cam)
            ], fill);
          }
        }

        // 電子基板の銅箔配線パターン＆スルーホールビア
        drawPcbTraces(ctx, cam, u);

        // シルクスクリーン風グリッド線
        ctx.strokeStyle = omegaMode ? lerpRgbStr([220, 252, 231], [254, 226, 226], omegaP, 0.28) : "rgba(220, 252, 231, 0.24)";
        ctx.lineWidth = BOARD_SIZE >= 10 ? 0.9 : 1.1;
        for (let i = 0; i <= BOARD_SIZE; i++) {
          const p = -4 + i * u;
          const h1 = project3D(-4, p, 0, cam);
          const h2 = project3D(4, p, 0, cam);
          ctx.beginPath();
          ctx.moveTo(h1.x, h1.y);
          ctx.lineTo(h2.x, h2.y);
          ctx.stroke();

          const v1 = project3D(p, -4, 0, cam);
          const v2 = project3D(p, 4, 0, cam);
          ctx.beginPath();
          ctx.moveTo(v1.x, v1.y);
          ctx.lineTo(v2.x, v2.y);
          ctx.stroke();
        }

        // 基準星ポイント（金メッキ・スルーホールランド風）
        const starIdx = BOARD_SIZE === 6 ? [2, 4] : BOARD_SIZE === 8 ? [2, 6] : [2, 8];
        for (const sr of starIdx) {
          for (const sc of starIdx) {
            const p = project3D(-4 + sc * u, -4 + sr * u, 0.002, cam);
            const dotR = p.scale * 0.075 * u;
            ctx.beginPath();
            ctx.ellipse(p.x, p.y, dotR, dotR * cam.cosT, 0, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(217, 179, 98, 0.78)";
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(p.x, p.y, dotR * 0.45, dotR * 0.45 * cam.cosT, 0, 0, Math.PI * 2);
            ctx.fillStyle = "#062b1a";
            ctx.fill();
          }
        }

        // 回転方向矢印（回転前は次に動かす方向を表示／反転中も直前の回転方向を維持／回転中は高速チェイシング）
        if (!forResult && (state.showGuide || isShifting)) {
          const isFlipping = Boolean(state.anim && state.anim.type === "flip");
          const activeDir = isShifting
            ? (state.anim.dir || 1)
            : (isFlipping && state.anim.shiftDir)
              ? state.anim.shiftDir
              : getDisplayShiftDir(state.moveCount, BOARD_SIZE, state.rotationMode);
          const arrowMap = getNextMap(activeDir);
          const blinkStep = isShifting
            ? Math.floor((now - state.anim.startTime) / 72)
            : Math.floor(now / 1000);
          for (let r = 0; r < BOARD_SIZE; r++) {
            for (let c = 0; c < BOARD_SIZE; c++) {
              const [nr, nc] = arrowMap[r][c];
              const p0c = cellCenter(r, c);
              const p1c = cellCenter(nr, nc);
              const p1 = project3D(p0c.bx + (p1c.bx - p0c.bx) * 0.22, p0c.by + (p1c.by - p0c.by) * 0.22, 0.006, cam);
              const p2 = project3D(p0c.bx + (p1c.bx - p0c.bx) * 0.58, p0c.by + (p1c.by - p0c.by) * 0.58, 0.006, cam);
              const posIdx = RING_POS[r][c];
              const isLit = ((posIdx - (activeDir > 0 ? blinkStep : -blinkStep)) % 2 + 2) % 2 === 0;

              if (omegaMode) {
                if (isShifting) {
                  drawMechChevron(
                    p1.x, p1.y, p2.x, p2.y,
                    isLit ? "#facc15" : "rgba(250, 204, 21, 0.26)",
                    isLit ? (BOARD_SIZE >= 10 ? 2.1 : 2.5) : 1.0,
                    isLit,
                    "rgba(250, 204, 21, 0.96)"
                  );
                } else {
                  drawMechChevron(
                    p1.x, p1.y, p2.x, p2.y,
                    isLit ? "rgba(250, 204, 21, 0.94)" : "rgba(250, 204, 21, 0.20)",
                    isLit ? (BOARD_SIZE >= 10 ? 1.55 : 1.85) : 1.0,
                    isLit,
                    "rgba(250, 204, 21, 0.96)"
                  );
                }
              } else if (isShifting) {
                drawMechChevron(
                  p1.x, p1.y, p2.x, p2.y,
                  isLit ? "#fb923c" : "rgba(249, 115, 22, 0.22)",
                  isLit ? (BOARD_SIZE >= 10 ? 2.1 : 2.5) : 1.0,
                  isLit
                );
              } else {
                drawMechChevron(
                  p1.x, p1.y, p2.x, p2.y,
                  isLit ? "rgba(251, 146, 60, 0.88)" : "rgba(249, 115, 22, 0.16)",
                  isLit ? (BOARD_SIZE >= 10 ? 1.55 : 1.85) : 1.0,
                  isLit
                );
              }
            }
          }
        }
      }

      function drawMechChevron(x1, y1, x2, y2, color, lineWidth, glowing, glowColor) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 1) return;
        const ux = dx / len;
        const uy = dy / len;
        const head = (BOARD_SIZE >= 10 ? 3.2 : 4.1) * (glowing ? 1.18 : 1.0);

        ctx.save();
        if (glowing) {
          ctx.shadowColor = glowColor || "rgba(249, 115, 22, 0.95)";
          ctx.shadowBlur = 10;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x2 - ux * head - uy * head * 0.72, y2 - uy * head + ux * head * 0.72);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2 - ux * head + uy * head * 0.72, y2 - uy * head - ux * head * 0.72);
        ctx.stroke();

        if (glowing) {
          ctx.shadowBlur = 0;
          ctx.strokeStyle = "#fef08a";
          ctx.lineWidth = Math.max(0.8, lineWidth * 0.42);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      }

      function drawCellFrame3D(r, c, strokeStyle, lineWidth, dashed, cam) {
        const u = getCellUnit();
        const pad = u * 0.05;
        const x0 = -4 + c * u + pad;
        const y0 = -4 + r * u + pad;
        const x1 = -4 + (c + 1) * u - pad;
        const y1 = -4 + (r + 1) * u - pad;
        const pts = [
          project3D(x0, y0, 0.01, cam),
          project3D(x1, y0, 0.01, cam),
          project3D(x1, y1, 0.01, cam),
          project3D(x0, y1, 0.01, cam)
        ];
        ctx.save();
        if (dashed) ctx.setLineDash([4, 3]);
        drawQuad(ctx, pts, null, strokeStyle, lineWidth);
        ctx.restore();
      }

      // 純粋な黒・白オセロカラー＋精密機械ディテールの2層オセロ駒
      function drawDisc3D(ctx, bx, by, bz, color, cam, flipScale = 1, popScale = 1, alpha = 1) {
        const u = getCellUnit();
        const discHeight = 0.14 * u;
        const midZ = bz + discHeight * 0.5;
        const baseP = project3D(bx, by, bz, cam);
        const midP = project3D(bx, by, midZ, cam);
        const topP = project3D(bx, by, bz + discHeight, cam);
        const shadowP = project3D(bx + 0.04 * u, by + 0.06 * u + bz * 0.22, 0.004, cam);

        const discRad = 0.415 * u * popScale;
        const flatScale = Math.max(0.06, flipScale);
        const cosScale = Math.max(0.22, cam.cosT);

        const rx = baseP.scale * discRad * flatScale;
        const ry = baseP.scale * discRad * cosScale;
        const midRx = midP.scale * discRad * flatScale;
        const midRy = midP.scale * discRad * cosScale;
        const topRx = topP.scale * discRad * flatScale;
        const topRy = topP.scale * discRad * cosScale;
        const isBlack = color === BLACK;

        ctx.save();
        ctx.globalAlpha = alpha;

        // 1. 落ち影
        ctx.beginPath();
        ctx.ellipse(shadowP.x, shadowP.y, rx * 1.04, ry * 1.04, 0, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0, 0, 0, 0.44)";
        ctx.fill();

        // 2. 側面：黒白2層貼り合わせ＋精密シームリング
        const thicknessPx = baseP.y - topP.y;
        if (thicknessPx > 0.5 && flipScale > 0.18) {
          ctx.beginPath();
          ctx.ellipse(baseP.x, baseP.y, rx, ry, 0, 0, Math.PI);
          ctx.lineTo(midP.x - midRx, midP.y);
          ctx.ellipse(midP.x, midP.y, midRx, midRy, 0, Math.PI, 0, true);
          ctx.closePath();
          const lowerGrad = ctx.createLinearGradient(baseP.x - rx, 0, baseP.x + rx, 0);
          if (isBlack) {
            lowerGrad.addColorStop(0, "#a3a3a3");
            lowerGrad.addColorStop(0.5, "#f5f5f5");
            lowerGrad.addColorStop(1, "#737373");
          } else {
            lowerGrad.addColorStop(0, "#0a0a0a");
            lowerGrad.addColorStop(0.5, "#2b2b2b");
            lowerGrad.addColorStop(1, "#050505");
          }
          ctx.fillStyle = lowerGrad;
          ctx.fill();

          ctx.beginPath();
          ctx.ellipse(midP.x, midP.y, midRx, midRy, 0, 0, Math.PI);
          ctx.lineTo(topP.x - topRx, topP.y);
          ctx.ellipse(topP.x, topP.y, topRx, topRy, 0, Math.PI, 0, true);
          ctx.closePath();
          const upperGrad = ctx.createLinearGradient(midP.x - midRx, 0, midP.x + midRx, 0);
          if (isBlack) {
            upperGrad.addColorStop(0, "#0a0a0a");
            upperGrad.addColorStop(0.5, "#262626");
            upperGrad.addColorStop(1, "#050505");
          } else {
            upperGrad.addColorStop(0, "#d4d4d4");
            upperGrad.addColorStop(0.5, "#ffffff");
            upperGrad.addColorStop(1, "#a3a3a3");
          }
          ctx.fillStyle = upperGrad;
          ctx.fill();

          ctx.beginPath();
          ctx.ellipse(midP.x, midP.y, midRx, midRy, 0, 0.05, Math.PI - 0.05);
          ctx.strokeStyle = "rgba(217, 179, 98, 0.35)";
          ctx.lineWidth = 0.8;
          ctx.stroke();
        } else if (flipScale > 0.18) {
          ctx.beginPath();
          ctx.ellipse(topP.x, topP.y + 0.8, topRx * 1.02, topRy * 1.02, 0, 0, Math.PI * 2);
          ctx.fillStyle = isBlack ? "rgba(235, 235, 235, 0.8)" : "rgba(18, 18, 18, 0.88)";
          ctx.fill();
        }

        // 3. 上面ベース（王道オセロの黒・白）
        ctx.beginPath();
        ctx.ellipse(topP.x, topP.y, topRx, topRy, 0, 0, Math.PI * 2);
        const topGrad = ctx.createLinearGradient(topP.x - topRx * 0.7, topP.y - topRy * 0.9, topP.x + topRx * 0.7, topP.y + topRy * 0.9);
        if (isBlack) {
          topGrad.addColorStop(0, "#2c2c2c");
          topGrad.addColorStop(0.45, "#121212");
          topGrad.addColorStop(1, "#050505");
        } else {
          topGrad.addColorStop(0, "#ffffff");
          topGrad.addColorStop(0.55, "#f2f2f2");
          topGrad.addColorStop(1, "#d4d4d4");
        }
        ctx.fillStyle = topGrad;
        ctx.fill();

        ctx.lineWidth = 1.0;
        ctx.strokeStyle = isBlack ? "rgba(163, 163, 163, 0.32)" : "rgba(38, 38, 38, 0.32)";
        ctx.stroke();

        // 4. 旋盤加工風インナーリム＋4方向インデックスノッチ
        if (flipScale > 0.3) {
          const rimRx = topRx * 0.78;
          const rimRy = topRy * 0.78;
          ctx.beginPath();
          ctx.ellipse(topP.x, topP.y, rimRx, rimRy, 0, 0, Math.PI * 2);
          const innerGrad = ctx.createLinearGradient(topP.x, topP.y - rimRy, topP.x, topP.y + rimRy);
          if (isBlack) {
            innerGrad.addColorStop(0, "#0a0a0a");
            innerGrad.addColorStop(1, "#222222");
          } else {
            innerGrad.addColorStop(0, "#e5e5e5");
            innerGrad.addColorStop(1, "#ffffff");
          }
          ctx.fillStyle = innerGrad;
          ctx.fill();

          ctx.beginPath();
          ctx.ellipse(topP.x, topP.y, rimRx, rimRy, 0, 0, Math.PI * 2);
          ctx.lineWidth = 0.8;
          ctx.strokeStyle = isBlack ? "rgba(255, 255, 255, 0.14)" : "rgba(64, 64, 64, 0.25)";
          ctx.stroke();

          ctx.strokeStyle = isBlack ? "rgba(212, 212, 212, 0.22)" : "rgba(64, 64, 64, 0.24)";
          ctx.lineWidth = 0.85;
          for (let k = 0; k < 4; k++) {
            const ang = (k * Math.PI) / 2;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            ctx.beginPath();
            ctx.moveTo(topP.x + ca * topRx * 0.78, topP.y + sa * topRy * 0.78);
            ctx.lineTo(topP.x + ca * topRx * 0.93, topP.y + sa * topRy * 0.93);
            ctx.stroke();
          }

          ctx.beginPath();
          ctx.ellipse(topP.x, topP.y, topRx * 0.24, topRy * 0.24, 0, 0, Math.PI * 2);
          ctx.strokeStyle = isBlack ? "rgba(212, 212, 212, 0.14)" : "rgba(64, 64, 64, 0.18)";
          ctx.lineWidth = 0.75;
          ctx.stroke();
        }

        ctx.restore();
      }

      // ================================================================
      // トップ背景外周：一定間隔のオレンジ矢印（画面タッチで1コマ右回転）
      // ================================================================
      function sampleRoundedRectPerimeter(s, x, y, w, h, r) {
        const straightW = Math.max(1, w - 2 * r);
        const straightH = Math.max(1, h - 2 * r);
        const cornerArc = (Math.PI * r) / 2;
        const segs = [
          straightW, cornerArc,
          straightH, cornerArc,
          straightW, cornerArc,
          straightH, cornerArc
        ];
        const total = segs.reduce((a, b) => a + b, 0);
        let d = ((s % total) + total) % total;

        // Top edge (left -> right)
        if (d < segs[0]) {
          return { px: x + r + d, py: y, angle: 0 };
        }
        d -= segs[0];
        // Top-right corner
        if (d < segs[1]) {
          const a = -Math.PI / 2 + (d / cornerArc) * (Math.PI / 2);
          return { px: x + w - r + Math.cos(a) * r, py: y + r + Math.sin(a) * r, angle: a + Math.PI / 2 };
        }
        d -= segs[1];
        // Right edge (top -> bottom)
        if (d < segs[2]) {
          return { px: x + w, py: y + r + d, angle: Math.PI / 2 };
        }
        d -= segs[2];
        // Bottom-right corner
        if (d < segs[3]) {
          const a = 0 + (d / cornerArc) * (Math.PI / 2);
          return { px: x + w - r + Math.cos(a) * r, py: y + h - r + Math.sin(a) * r, angle: a + Math.PI / 2 };
        }
        d -= segs[3];
        // Bottom edge (right -> left)
        if (d < segs[4]) {
          return { px: x + w - r - d, py: y + h, angle: Math.PI };
        }
        d -= segs[4];
        // Bottom-left corner
        if (d < segs[5]) {
          const a = Math.PI / 2 + (d / cornerArc) * (Math.PI / 2);
          return { px: x + r + Math.cos(a) * r, py: y + h - r + Math.sin(a) * r, angle: a + Math.PI / 2 };
        }
        d -= segs[5];
        // Left edge (bottom -> top)
        if (d < segs[6]) {
          return { px: x, py: y + h - r - d, angle: -Math.PI / 2 };
        }
        d -= segs[6];
        // Top-left corner
        const a = Math.PI + (d / cornerArc) * (Math.PI / 2);
        return { px: x + r + Math.cos(a) * r, py: y + r + Math.sin(a) * r, angle: a + Math.PI / 2 };
      }

      // These three Home decorations use positive dimensions and one circular radius.
      // Keep native draw behavior; on older Canvas 2D, append the same closed path.
      function appendHomeRoundedFrame(ctx, x, y, width, height, radius) {
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(x, y, width, height, radius);
          return;
        }
        const r = Math.min(radius, width / 2, height / 2);
        const right = x + width;
        const bottom = y + height;
        ctx.moveTo(x + r, y);
        ctx.arcTo(right, y, right, bottom, r);
        ctx.arcTo(right, bottom, x, bottom, r);
        ctx.arcTo(x, bottom, x, y, r);
        ctx.arcTo(x, y, right, y, r);
        ctx.closePath();
        ctx.moveTo(x, y);
      }

      function renderAmbient(now) {
        if (state.screen === "home" && homeUnlockFrameBlocked(now)) return;
        const w = window.innerWidth;
        const h = window.innerHeight;
        ambientCtx.clearRect(0, 0, w, h);

        if (state.screen === "home") {
          // 試作機α(3秒) / β(4秒) 解放演出フレーム更新
          const ua = state.unlockAnim;
          if (ua) {
            const elapsed = now - ua.startTime;
            state.homePerimeterTarget += ua.isBeta ? 0.14 : 0.085;
            state.homePerimeterPulse = 1.0;

            if (!ua.revealed && elapsed >= ua.breakAt) {
              ua.revealed = true;
              state.unlockVisualHold = null;
              const targetBtn = ua.isBeta ? btnProtoBeta : btnProtoAlpha;
              targetBtn.classList.remove("unlock-shake-alpha", "unlock-shake-beta");
              syncHomeUI();
              targetBtn.classList.add(ua.isBeta ? "unlock-glow-beta" : "unlock-glow-alpha");
              spawnUnlockBurst(targetBtn, ua.isBeta);
              if (ua.isBeta) {
                screenHome.classList.remove("unlock-screen-shake");
                void screenHome.offsetWidth;
                screenHome.classList.add("unlock-screen-shake");
                elUnlockFlashVeil.style.background = "radial-gradient(circle at 50% 60%, rgba(255, 255, 255, 0.52), rgba(250, 204, 21, 0.34) 45%, rgba(239, 68, 68, 0.22) 80%)";
                ua.veilUntilElapsed = elapsed + 220;
              }
            }

            if (ua.isBeta && ua.veilUntilElapsed !== null && elapsed >= ua.veilUntilElapsed) {
              ua.veilUntilElapsed = null;
              elUnlockFlashVeil.style.background = "radial-gradient(circle at 50% 60%, rgba(250, 204, 21, 0.24), rgba(239, 68, 68, 0.18) 55%, rgba(0,0,0,0.32) 100%)";
            }

            // Beta解放後の継続ゴールド火花エフェクト
            if (ua.isBeta && ua.revealed && now - ua.lastEmberAt > 95) {
              ua.lastEmberAt = now;
              const rect = btnProtoBeta.getBoundingClientRect();
              for (let k = 0; k < 3; k++) {
                unlockSparks.push({
                  x: rect.left + Math.random() * rect.width,
                  y: rect.top + Math.random() * rect.height,
                  vx: (Math.random() - 0.5) * 2.4,
                  vy: -1.8 - Math.random() * 2.8,
                  size: 1.8 + Math.random() * 2.4,
                  alpha: 0.95,
                  decay: 0.022,
                  color: k % 2 === 0 ? "#fef08a" : "#f97316"
                });
              }
            }

            if (elapsed >= ua.duration) {
              finishHomeUnlockSequence();
            }
          }

          // 画面タッチごとの1矢印ぶん回転を滑らかに補間
          const diff = state.homePerimeterTarget - state.homePerimeterPos;
          if (Math.abs(diff) > 0.001) {
            state.homePerimeterPos += diff * 0.22;
          } else {
            state.homePerimeterPos = state.homePerimeterTarget;
          }
          if (state.homePerimeterPulse > 0.01) {
            state.homePerimeterPulse *= 0.9;
          } else {
            state.homePerimeterPulse = 0;
          }

          const inset = Math.min(w, h) < 520 ? 14 : 22;
          const rx = inset;
          const ry = inset;
          const rw = Math.max(80, w - inset * 2);
          const rh = Math.max(80, h - inset * 2);
          const cr = Math.min(26, rw * 0.08, rh * 0.08);

          const isRedAlert = now < state.homePerimeterRedUntil;

          // 外周の微細な基板レール（ロック押下時は1秒間レッド警告発光）
          ambientCtx.save();
          ambientCtx.beginPath();
          appendHomeRoundedFrame(ambientCtx, rx, ry, rw, rh, cr);
          ambientCtx.strokeStyle = isRedAlert ? "rgba(239, 68, 68, 0.42)" : "rgba(249, 115, 22, 0.14)";
          ambientCtx.lineWidth = isRedAlert ? 1.8 : 1.2;
          ambientCtx.stroke();
          ambientCtx.restore();

          const straightW = Math.max(1, rw - 2 * cr);
          const straightH = Math.max(1, rh - 2 * cr);
          const totalLen = 2 * straightW + 2 * straightH + 2 * Math.PI * cr;
          const count = Math.max(18, Math.round(totalLen / 56));
          const stepLen = totalLen / count;
          const offsetLen = state.homePerimeterPos * stepLen;

          for (let i = 0; i < count; i++) {
            const s = i * stepLen + offsetLen;
            const pt = sampleRoundedRectPerimeter(s, rx, ry, rw, rh, cr);
            const pulseBoost = isRedAlert ? Math.max(state.homePerimeterPulse, 0.85) : state.homePerimeterPulse;
            const baseAlpha = isRedAlert ? 0.96 : (0.56 + pulseBoost * 0.42);

            const perimFlip = (state.rotationMode === "ccw") || (state.rotationMode === "alt" && (Math.abs(Math.round(state.homePerimeterTarget)) % 2 === 1));
            ambientCtx.save();
            ambientCtx.translate(pt.px, pt.py);
            ambientCtx.rotate(perimFlip ? pt.angle + Math.PI : pt.angle);
            if (pulseBoost > 0.05) {
              ambientCtx.shadowColor = isRedAlert ? "rgba(239, 68, 68, 0.98)" : "rgba(249, 115, 22, 0.9)";
              ambientCtx.shadowBlur = isRedAlert ? 14 : (10 * pulseBoost);
            }
            // 一定間隔のオレンジ矢印（ロック中押下時は1秒間レッド／β解放時は赤＋ゴールド交互発光）
            const isBetaGoldArrow = state.unlockAnim && state.unlockAnim.isBeta && ((i + Math.floor(now / 120)) % 2 === 0);
            ambientCtx.strokeStyle = isBetaGoldArrow
              ? `rgba(250, 204, 21, ${baseAlpha.toFixed(3)})`
              : isRedAlert
                ? `rgba(239, 68, 68, ${baseAlpha.toFixed(3)})`
                : `rgba(249, 115, 22, ${baseAlpha.toFixed(3)})`;
            ambientCtx.lineWidth = 2.0 + pulseBoost * 0.7;
            ambientCtx.lineCap = "round";
            ambientCtx.lineJoin = "round";
            ambientCtx.beginPath();
            ambientCtx.moveTo(-7, 0);
            ambientCtx.lineTo(6, 0);
            ambientCtx.moveTo(1, -5);
            ambientCtx.lineTo(7, 0);
            ambientCtx.lineTo(1, 5);
            ambientCtx.stroke();
            ambientCtx.restore();
          }
        }

        // タップ波紋＋解放ショックウェーブ
        for (let i = ripples.length - 1; i >= 0; i--) {
          const rp = ripples[i];
          rp.r += rp.speed || 7.5;
          rp.alpha *= 0.945;
          if (rp.alpha < 0.01 || rp.r > rp.maxR) {
            ripples.splice(i, 1);
            continue;
          }
          ambientCtx.save();
          ambientCtx.beginPath();
          ambientCtx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
          ambientCtx.strokeStyle = rp.color;
          ambientCtx.globalAlpha = rp.alpha;
          ambientCtx.lineWidth = rp.width || 1.6;
          ambientCtx.stroke();
          ambientCtx.restore();
        }

        // 試作機β 放射エネルギーレイ
        for (let i = unlockRays.length - 1; i >= 0; i--) {
          const ray = unlockRays[i];
          ray.len += (ray.maxLen - ray.len) * 0.16;
          ray.alpha *= 0.94;
          if (ray.alpha < 0.02) {
            unlockRays.splice(i, 1);
            continue;
          }
          ambientCtx.save();
          ambientCtx.globalAlpha = ray.alpha;
          ambientCtx.strokeStyle = ray.color;
          ambientCtx.lineWidth = 2.4;
          ambientCtx.shadowColor = ray.color;
          ambientCtx.shadowBlur = 12;
          ambientCtx.beginPath();
          ambientCtx.moveTo(ray.x + Math.cos(ray.angle) * 18, ray.y + Math.sin(ray.angle) * 18);
          ambientCtx.lineTo(ray.x + Math.cos(ray.angle) * ray.len, ray.y + Math.sin(ray.angle) * ray.len);
          ambientCtx.stroke();
          ambientCtx.restore();
        }

        // 試作機α/β 解放スパークパーティクル
        for (let i = unlockSparks.length - 1; i >= 0; i--) {
          const sp = unlockSparks[i];
          sp.x += sp.vx;
          sp.y += sp.vy;
          sp.vx *= 0.97;
          sp.vy = sp.vy * 0.97 + 0.08;
          sp.alpha -= sp.decay;
          if (sp.alpha <= 0.01) {
            unlockSparks.splice(i, 1);
            continue;
          }
          ambientCtx.save();
          ambientCtx.globalAlpha = sp.alpha;
          ambientCtx.fillStyle = sp.color;
          ambientCtx.shadowColor = sp.color;
          ambientCtx.shadowBlur = 8;
          ambientCtx.beginPath();
          ambientCtx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
          ambientCtx.fill();
          ambientCtx.restore();
        }

        // 回転駒型決戦兵器戦のみ：背景にたまに青いイナヅマが迸る
        if (state.screen === "game" && isOmegaBattle()) {
          if (omegaBgLightning.nextAt === 0) {
            omegaBgLightning.nextAt = now + 1100 + Math.random() * 1400;
          }
          if (now >= omegaBgLightning.nextAt) {
            omegaBgLightning.startAt = now;
            omegaBgLightning.duration = 280 + Math.random() * 110;
            omegaBgLightning.nextAt = now + 2200 + Math.random() * 2400;
            const count = Math.random() < 0.55 ? 2 : 3;
            const bolts = [];
            for (let b = 0; b < count; b++) {
              const vertical = Math.random() < 0.65;
              const sx = vertical ? (w * (0.06 + Math.random() * 0.88)) : (Math.random() < 0.5 ? 0 : w);
              const sy = vertical ? 0 : (h * (0.08 + Math.random() * 0.84));
              const ex = vertical ? (sx + (Math.random() - 0.5) * w * 0.42) : (sx === 0 ? w : 0);
              const ey = vertical ? h : (sy + (Math.random() - 0.5) * h * 0.42);
              bolts.push(buildLightningPath(sx, sy, ex, ey, 12, Math.min(w, h) * 0.055, 0.34));
            }
            omegaBgLightning.bolts = bolts;
          }
          const bgElapsed = now - omegaBgLightning.startAt;
          if (omegaBgLightning.startAt > 0 && bgElapsed >= 0 && bgElapsed < omegaBgLightning.duration) {
            const bt = bgElapsed / omegaBgLightning.duration;
            const bgFlicker = bt < 0.24 ? 1.0 : bt < 0.42 ? 0.35 : bt < 0.62 ? 0.88 : Math.max(0, 1 - (bt - 0.62) / 0.38);
            if (bgFlicker > 0.01) {
              ambientCtx.save();
              ambientCtx.fillStyle = `rgba(37, 99, 235, ${(bgFlicker * 0.14).toFixed(3)})`;
              ambientCtx.fillRect(0, 0, w, h);
              ambientCtx.restore();
              for (const bolt of omegaBgLightning.bolts) {
                strokeLightningTree(ambientCtx, bolt, "#e0f2fe", "#38bdf8", 2.2, bgFlicker * 0.92);
              }
            }
          }
        } else if (omegaBgLightning.nextAt !== 0) {
          omegaBgLightning.nextAt = 0;
          omegaBgLightning.startAt = 0;
          omegaBgLightning.bolts = [];
        }
      }

      // ================================================================
      // トップオセロアイコン：盤面中央4マスのように四角く時計回りシフト
      // ================================================================
      function renderHomeEmblem(now) {
        if (state.screen !== "home" || homeUnlockFrameBlocked(now)) return;
        const c = emblemCtx;
        const w = emblemCanvas.width;
        const h = emblemCanvas.height;
        const cx = w / 2;
        const cy = h / 2;
        c.clearRect(0, 0, w, h);

        // 外枠（マットブラック精密ベゼル）
        const outerHalf = 78;
        c.save();
        c.beginPath();
        appendHomeRoundedFrame(c, cx - outerHalf, cy - outerHalf, outerHalf * 2, outerHalf * 2, 22);
        const bezelGrad = c.createLinearGradient(cx - outerHalf, cy - outerHalf, cx + outerHalf, cy + outerHalf);
        bezelGrad.addColorStop(0, "#252b27");
        bezelGrad.addColorStop(1, "#0d110e");
        c.fillStyle = bezelGrad;
        c.fill();
        c.strokeStyle = "rgba(110, 168, 136, 0.38)";
        c.lineWidth = 2.2;
        c.stroke();

        // 内側の電子基板オセログリーン2×2ミニ盤面
        const boardHalf = 64;
        c.beginPath();
        appendHomeRoundedFrame(c, cx - boardHalf, cy - boardHalf, boardHalf * 2, boardHalf * 2, 12);
        const pcbGrad = c.createLinearGradient(cx - boardHalf, cy - boardHalf, cx + boardHalf, cy + boardHalf);
        pcbGrad.addColorStop(0, "#0f683f");
        pcbGrad.addColorStop(1, "#073822");
        c.fillStyle = pcbGrad;
        c.fill();
        c.strokeStyle = "rgba(217, 179, 98, 0.5)";
        c.lineWidth = 1.6;
        c.stroke();

        // 2×2 クロスグリッド線
        c.strokeStyle = "rgba(220, 252, 231, 0.3)";
        c.lineWidth = 1.4;
        c.beginPath();
        c.moveTo(cx - boardHalf, cy);
        c.lineTo(cx + boardHalf, cy);
        c.moveTo(cx, cy - boardHalf);
        c.lineTo(cx, cy + boardHalf);
        c.stroke();

        // 四角シフト周期（静止620ms -> 四角の辺に沿って時計回りスライド460ms）
        const period = 1080;
        const holdMs = 620;
        const slideMs = period - holdMs;
        const stepIdx = Math.floor(now / period);
        const localMs = now % period;
        const isSliding = localMs >= holdMs;
        const slideT = isSliding ? easeInOutCubic((localMs - holdMs) / slideMs) : 0;

        // 4辺の極小オレンジ矢印（スライド中に交互点滅）
        const d = 32;
        const corners = [
          { x: cx - d, y: cy - d }, // 0: Top-Left
          { x: cx + d, y: cy - d }, // 1: Top-Right
          { x: cx + d, y: cy + d }, // 2: Bottom-Right
          { x: cx - d, y: cy + d }  // 3: Bottom-Left
        ];
        const emblemDir = state.rotationMode === "ccw"
          ? -1
          : state.rotationMode === "alt"
            ? (stepIdx % 2 === 0 ? 1 : -1)
            : 1;
        const edgeBlink = isSliding ? Math.floor((localMs - holdMs) / 90) : 0;
        for (let e = 0; e < 4; e++) {
          const pA = corners[e];
          const pB = corners[(e + 1) % 4];
          const mx = (pA.x + pB.x) * 0.5;
          const my = (pA.y + pB.y) * 0.5;
          const baseAng = Math.atan2(pB.y - pA.y, pB.x - pA.x);
          const ang = emblemDir > 0 ? baseAng : baseAng + Math.PI;
          const lit = isSliding && (((e - edgeBlink) % 2 + 2) % 2 === 0);
          c.save();
          c.translate(mx, my);
          c.rotate(ang);
          if (lit) {
            c.shadowColor = "rgba(249, 115, 22, 0.95)";
            c.shadowBlur = 8;
          }
          c.strokeStyle = lit ? "#fb923c" : "rgba(249, 115, 22, 0.35)";
          c.lineWidth = lit ? 2.6 : 1.6;
          c.lineCap = "round";
          c.lineJoin = "round";
          c.beginPath();
          c.moveTo(-6, 0);
          c.lineTo(5, 0);
          c.moveTo(1, -4.5);
          c.lineTo(6, 0);
          c.lineTo(1, 4.5);
          c.stroke();
          c.restore();
        }

        // 盤面中央4マスの配置（白・黒・白・黒）を選択中の回転モードに沿って1マスずつ移動
        const discColors = [WHITE, BLACK, WHITE, BLACK];
        const baseOffset = state.rotationMode === "alt" ? (stepIdx % 2) : (emblemDir > 0 ? (stepIdx % 4) : ((-stepIdx % 4) + 4) % 4);
        for (let i = 0; i < 4; i++) {
          const fromIdx = (i + baseOffset) % 4;
          const toIdx = (fromIdx + emblemDir + 4) % 4;
          const pFrom = corners[fromIdx];
          const pTo = corners[toIdx];
          const dx = pFrom.x + (pTo.x - pFrom.x) * slideT;
          const dy = pFrom.y + (pTo.y - pFrom.y) * slideT;
          const isBlack = discColors[i] === BLACK;

          // 2層オセロ駒（影＋裏層＋表層＋インナーリム）
          c.beginPath();
          c.arc(dx, dy + 3.2, 20, 0, Math.PI * 2);
          c.fillStyle = "rgba(0, 0, 0, 0.42)";
          c.fill();

          c.beginPath();
          c.arc(dx, dy + 1.8, 19.2, 0, Math.PI * 2);
          c.fillStyle = isBlack ? "#e5e5e5" : "#171717";
          c.fill();

          c.beginPath();
          c.arc(dx, dy, 18.4, 0, Math.PI * 2);
          const dg = c.createLinearGradient(dx - 14, dy - 16, dx + 14, dy + 16);
          if (isBlack) {
            dg.addColorStop(0, "#2e2e2e");
            dg.addColorStop(0.5, "#121212");
            dg.addColorStop(1, "#050505");
          } else {
            dg.addColorStop(0, "#ffffff");
            dg.addColorStop(0.6, "#efefef");
            dg.addColorStop(1, "#cccccc");
          }
          c.fillStyle = dg;
          c.fill();
          c.strokeStyle = isBlack ? "rgba(180,180,180,0.35)" : "rgba(40,40,40,0.35)";
          c.lineWidth = 1.2;
          c.stroke();

          c.beginPath();
          c.arc(dx, dy, 13.5, 0, Math.PI * 2);
          c.strokeStyle = isBlack ? "rgba(255,255,255,0.16)" : "rgba(60,60,60,0.22)";
          c.lineWidth = 1.0;
          c.stroke();
        }
        c.restore();
      }

      function drawSettledDiscs(ctx, cam) {
        // Row order is the painter's order used for the animated discs.
        for (let r = 0; r < BOARD_SIZE; r++) {
          for (let c = 0; c < BOARD_SIZE; c++) {
            const color = state.board[r][c];
            if (color === EMPTY) continue;
            const { bx, by } = cellCenter(r, c);
            drawDisc3D(ctx, bx, by, 0, color, cam);
          }
        }
      }

      function renderGameBoard(now, advanceAnimation = true) {
        // Some browsers can deliver a queued rAF during a visibility change.
        // Wait for the resume clock adjustment before drawing or settling local play.
        if (state.mode !== "online" && (document.hidden || boardHiddenAt !== null)) return;
        if (state.screen !== "game") {
          syncOmegaBoardChassis(now, false);
          return;
        }
        const omegaMode = isOmegaBattle();
        syncOmegaBoardChassis(now, omegaMode);
        if (advanceAnimation) {
          const elapsed = boardFrameAt === null ? 1000 / 60 : Math.min(50, Math.max(0, now - boardFrameAt));
          boardFrameAt = now;
          const diff = state.targetTilt - state.tilt;
          if (Math.abs(diff) > 0.002) state.tilt += diff * (1 - 0.84 ** (elapsed * 60 / 1000));
          else state.tilt = state.targetTilt;
        }

        const cam = getCameraParams();
        const u = getCellUnit();
        ctx.clearRect(0, 0, canvasCssSize, canvasCssSize);

        drawBoard3D(ctx, cam, now);

        if (state.lastMove && (!state.anim || state.anim.type !== "shift")) {
          drawCellFrame3D(state.lastMove.r, state.lastMove.c, omegaMode ? "rgba(254, 240, 138, 0.96)" : "rgba(249, 115, 22, 0.9)", 2.3, false, cam);
        }

        const canInteract = !state.busy && !state.gameOver &&
          !(state.mode === "cpu" && state.turn === getCpuColor()) &&
          !(state.mode === "online" && state.online.active && state.turn !== state.online.myColor);
        if (canInteract) {
          const legal = getLegalMoves(state.board, state.turn);
          for (const mv of legal) {
            const isHover = state.hoverCell && state.hoverCell.r === mv.r && state.hoverCell.c === mv.c;
            const { bx, by } = cellCenter(mv.r, mv.c);
            if (isHover) {
              const x0 = -4 + mv.c * u;
              const y0 = -4 + mv.r * u;
              drawQuad(ctx, [
                project3D(x0, y0, 0.005, cam),
                project3D(x0 + u, y0, 0.005, cam),
                project3D(x0 + u, y0 + u, 0.005, cam),
                project3D(x0, y0 + u, 0.005, cam)
              ], omegaMode ? "rgba(250, 204, 21, 0.26)" : "rgba(16, 185, 129, 0.24)");
              drawDisc3D(ctx, bx, by, 0, state.turn, cam, 1, 0.96, 0.52);

              const hoverDir = getShiftDirForMove(state.moveCount + 1, BOARD_SIZE, state.rotationMode);
              if (hoverDir !== 0) {
                const [nr, nc] = getNextMap(hoverDir)[mv.r][mv.c];
                drawCellFrame3D(nr, nc, omegaMode ? "rgba(56, 189, 248, 0.95)" : "rgba(249, 115, 22, 0.92)", 2.1, true, cam);
              }
            } else {
              const p = project3D(bx, by, 0.01, cam);
              ctx.save();
              ctx.beginPath();
              ctx.ellipse(p.x, p.y, p.scale * 0.145 * u, p.scale * 0.145 * u * cam.cosT, 0, 0, Math.PI * 2);
              ctx.fillStyle = state.turn === BLACK ? "rgba(12, 12, 12, 0.65)" : "rgba(248, 248, 248, 0.68)";
              ctx.fill();
              ctx.lineWidth = 1.4;
              ctx.strokeStyle = "rgba(217, 179, 98, 0.85)";
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        const drawList = [];
        let animDoneCallback = null;

        if (state.anim && state.anim.type === "shift") {
          const t = Math.max(0, Math.min(1, (now - state.anim.startTime) / state.anim.duration));
          const eased = easeInOutCubic(t);
          const fb = state.anim.fromBoard;
          for (let r = 0; r < BOARD_SIZE; r++) {
            for (let c = 0; c < BOARD_SIZE; c++) {
              const color = fb[r][c];
              if (color === EMPTY) continue;
              const [nr, nc] = getNextMap(state.anim.dir || 1)[r][c];
              const p0 = cellCenter(r, c);
              const p1 = cellCenter(nr, nc);
              const bx = p0.bx + (p1.bx - p0.bx) * eased;
              const by = p0.by + (p1.by - p0.by) * eased;
              const lift = Math.sin(t * Math.PI) * 0.08 * u;
              drawList.push({ bx, by, bz: lift, color, flipScale: 1, popScale: 1 });
            }
          }
          if (t >= 1) animDoneCallback = state.anim.onDone;
        } else if (state.anim && state.anim.type === "flip") {
          const elapsed = now - state.anim.startTime;
          const totalT = Math.max(0, Math.min(1, elapsed / state.anim.duration));
          const flipIndexMap = new Map();
          state.anim.flips.forEach(([fr, fc], idx) => flipIndexMap.set(`${fr},${fc}`, idx));
          const [pr, pc] = state.anim.placed;

          for (let r = 0; r < BOARD_SIZE; r++) {
            for (let c = 0; c < BOARD_SIZE; c++) {
              const color = state.board[r][c];
              if (color === EMPTY) continue;
              const { bx, by } = cellCenter(r, c);
              if (r === pr && c === pc) {
                const pop = 0.72 + 0.28 * Math.min(1, totalT * 2.4);
                const dropZ = Math.max(0, 1 - totalT * 2.8) * 0.42 * u;
                drawList.push({ bx, by, bz: dropZ, color, flipScale: 1, popScale: pop });
              } else if (flipIndexMap.has(`${r},${c}`)) {
                const idx = flipIndexMap.get(`${r},${c}`);
                const delay = Math.min(idx, 7) * 45;
                const localT = Math.max(0, Math.min(1, (elapsed - delay) / 210));
                const flipScale = Math.abs(Math.cos(localT * Math.PI));
                const showColor = localT < 0.5 ? state.anim.fromColor : state.anim.toColor;
                const jumpZ = Math.sin(localT * Math.PI) * 0.36 * u;
                drawList.push({ bx, by, bz: jumpZ, color: showColor, flipScale, popScale: 1 });
              } else {
                drawList.push({ bx, by, bz: 0, color, flipScale: 1, popScale: 1 });
              }
            }
          }
          if (totalT >= 1) animDoneCallback = state.anim.onDone;
        } else {
          drawSettledDiscs(ctx, cam);
        }

        drawList.sort((a, b) => a.by - b.by);
        for (const item of drawList) {
          drawDisc3D(ctx, item.bx, item.by, item.bz, item.color, cam, item.flipScale, item.popScale, 1);
        }

        if (omegaMode && advanceAnimation) {
          renderOmegaBoardLightning(cam, now);
        }

        if (advanceAnimation && animDoneCallback) animDoneCallback();
      }

      function tick(now) {
        renderAmbient(now);
        renderHomeEmblem(now);
        renderGameBoard(now);
        if (state.screen === "result" && resultReveal && !resultReveal.finished) renderResultSnapshot(now, true);
        rafId = requestAnimationFrame(tick);
      }

      function getCellFromPointer(e) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const pt = screenToBoardPlane(sx, sy);
        if (!pt) return null;
        const u = getCellUnit();
        const c = Math.floor((pt.x + 4) / u);
        const r = Math.floor((pt.y + 4) / u);
        if (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE) return { r, c };
        return null;
      }

      function setText(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
      }

      function applyTranslations() {
        const t = T();
        document.documentElement.lang = currentLang;
        document.title = t.pageTitle;

        setText("home-title-main", t.titleMain);
        setText("home-title-sub", t.titleSub);
        setText("home-btn-rules", t.rulesBtn);
        setText("game-btn-rules", t.rulesBtn);
        setText("lbl-home-grid", t.gridMatrix);
        setText("lbl-home-mode", t.matchMode);
        setText("btn-mode-cpu", t.vsCpu);
        setText("btn-mode-pvp", t.pvp);
        setText("btn-mode-online", t.modeOnline);
        setText("btn-online-resume", t.resumeMatch);
        setText("btn-online-create", t.createRoom);
        if (elOnlineRoomInput) elOnlineRoomInput.placeholder = t.roomIdPlaceholder;
        setText("btn-online-join", t.joinRoom);
        setText("online-color-title", t.onlinePickColorTitle);
        setText("online-pick-black-lbl", t.sideBlack);
        setText("online-pick-white-lbl", t.sideWhite);
        setText("online-wait-title", t.onlineWaitTitle);
        setText("online-wait-sub", t.onlineWaitSub);
        setText("btn-cancel-online-wait", t.onlineCancel);
        if (btnCloseOnlineColor) btnCloseOnlineColor.setAttribute("aria-label", t.closeBtn);
        if (state.online.waiting && btnCopyRoomId) {
          btnCopyRoomId.textContent = t.onlineRoomIdLine.replace("{id}", state.online.roomId);
        }
        setText("lbl-home-rot", t.rotMode);
        setText("btn-rot-cw", t.rotCw);
        setText("btn-rot-ccw", t.rotCcw);
        setText("btn-rot-alt", getAltButtonLabel(state.boardSize, t));
        setText("lbl-home-cpu", t.cpuEngine);
        setText("btn-diff-normal", t.diffNormal);
        setText("btn-diff-hard", t.diffHard);
        setText("btn-diff-strongest", t.diffStrongest);
        setText("proto-alpha-label", t.diffAlpha);
        setText("proto-beta-label", t.diffBeta);
        setText("proto-omega-label", t.diffOmega);
        setText("proto-omega-tag", t.omegaTag);
        setText("omega-red-btn-label", t.omegaAlertBtn);
        setText("omega-falling-gold-label", t.diffOmega);
        setText("omega-falling-gold-tag", t.omegaTag);
        setText("lbl-home-side", t.playerSide);
        setText("lbl-side-black", t.sideBlack);
        setText("lbl-side-white", t.sideWhite);
        setText("lbl-home-view", t.cameraView);
        setText("btn-home-view-angled", t.viewAngled);
        setText("btn-home-view-top", t.viewTop);
        setText("btn-start-game", t.startGame);
        setText("home-more-games", t.moreGames);

        setText("game-home-label", t.homeBtn);
        setText("view-angled", t.viewAngled);
        setText("view-top", t.viewTop);
        setText("btn-guide", t.trackBtn);
        setText("result-wait-sub", t.waitSub);
        setText("btn-open-result", t.viewResult);

        setText("res-hdr-matrix", t.statMatrix);
        setText("res-hdr-moves", t.statMoves);
        setText("res-hdr-shifts", t.statShifts);
        setText("res-undo-label", t.statUndo);
        setText("btn-play-again", t.playAgain);
        setText("btn-inspect-board", t.inspectBoard);
        setText("btn-result-home", t.backHome);
        resultReplayButton?.setAttribute("aria-label", getResultReplayText());
        resultReplayButton?.setAttribute("title", getResultReplayText());
        const [share, saveImage, openX, shareHint] = getShareText();
        setText("btn-result-share", share);
        setText("result-share-title", share);
        setText("result-share-save", saveImage);
        setText("result-share-post", openX);
        setText("result-share-hint", shareHint);
        setText("result-share-close", t.closeBtn);

        setText("rules-modal-title", t.rulesTitle);
        setText("rules-p1-title", t.rulesP1Title);
        setText("rules-p1-body", t.rulesP1Body);
        setText("rules-p2-title", t.rulesP2Title);
        setText("rules-p2-body", t.rulesP2Body);
        setText("rules-p3-title", t.rulesP3Title);
        setText("rules-p3-body", t.rulesP3Body);
        setText("rules-p4-title", t.rulesP4Title);
        setText("rules-p4-body", t.rulesP4Body);
        setText("btn-rules-ok", t.closeBtn);

        setText("lang-modal-title", t.langModalTitle);
        setText("btn-lang-ok", t.closeBtn);

        homeBtnSound.setAttribute("aria-label", t.soundToggle);
        homeBtnSound.setAttribute("title", t.soundToggle);
        btnSound.setAttribute("aria-label", t.soundToggle);
        btnSound.setAttribute("title", t.soundToggle);
        gameBtnReset.setAttribute("aria-label", t.resetBtn);
        gameBtnReset.setAttribute("title", t.resetBtn);
        gameBtnUndo.setAttribute("aria-label", t.undoBtn);
        gameBtnUndo.setAttribute("title", t.undoBtn);
        btnCloseRules.setAttribute("aria-label", t.closeBtn);
        btnCloseLang.setAttribute("aria-label", t.closeBtn);
        const gameViewGroup = document.getElementById("game-view-group");
        if (gameViewGroup) gameViewGroup.setAttribute("aria-label", t.cameraView);

        syncHomeUI();
        updateCloudLabels();
        if (state.board && state.board.length) {
          updateGameUI();
          if (state.gameOver) {
            populateResultData();
            const { black, white } = countDiscs(state.board);
            elResultWaitTitle.textContent = black > white
              ? t.waitTitleBlack(black, white)
              : white > black
                ? t.waitTitleWhite(black, white)
                : t.waitTitleDraw(black, white);
          }
        }
        renderLangGrid();
      }

      function renderLangGrid() {
        if (!elLangGrid) return;
        elLangGrid.innerHTML = "";
        for (const item of LANG_ORDER) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = item.name;
          btn.className = "lang-grid-btn py-2 px-1.5 rounded-lg text-[11px] font-semibold text-slate-200" + (item.code === currentLang ? " lang-active" : "");
          btn.addEventListener("click", () => {
            saveLang(item.code);
            AudioFX.playTap();
            applyTranslations();
            closeLangModal();
          });
          elLangGrid.appendChild(btn);
        }
      }

      function syncHomeUI() {
        const t = T();
        setText("btn-rot-alt", getAltButtonLabel(state.boardSize, t));
        const ringCount = state.boardSize / 2;
        if (state.rotationMode === "alt") {
          const cfg = getAltConfig(state.boardSize);
          elHomeSizeRuleNote.textContent = t.ruleNoteAlt(ringCount, cfg.startMove, cfg.period);
        } else {
          const shiftStart = getShiftStartMove(state.boardSize, state.rotationMode);
          elHomeSizeRuleNote.textContent = t.ruleNoteDir(ringCount, shiftStart);
        }

        homeSizeBtns.forEach((b) => {
          const active = Number(b.dataset.homeSize) === state.boardSize;
          b.className = active
            ? "home-size-btn home-seg-btn btn-seg seg-on-green py-2 pt-2.5 rounded-md text-xs font-mono font-bold"
            : "home-size-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-mono font-semibold text-slate-300 hover:text-white";
        });
        homeModeBtns.forEach((b) => {
          const active = b.dataset.homeMode === state.mode;
          b.className = active
            ? "home-mode-btn home-seg-btn btn-seg seg-on-green py-2 pt-2.5 rounded-md text-xs font-bold truncate"
            : "home-mode-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-semibold text-slate-300 hover:text-white truncate";
        });
        homeRotBtns.forEach((b) => {
          const active = b.dataset.homeRot === state.rotationMode;
          b.className = active
            ? "home-rot-btn home-seg-btn btn-seg seg-on-orange py-2 pt-2.5 rounded-md text-xs font-bold truncate"
            : "home-rot-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-semibold text-slate-300 hover:text-white truncate";
        });

        const isCpu = state.mode === "cpu";
        const isOnline = state.mode === "online";
        elHomeCpuSettings.classList.toggle("hidden", !isCpu);
        if (elHomeOnlineSettings) {
          elHomeOnlineSettings.classList.toggle("hidden", !isOnline);
          elHomeOnlineSettings.classList.toggle("flex", isOnline);
        }
        if (btnStartGame) {
          btnStartGame.classList.toggle("hidden", isOnline);
        }
        if (btnOnlineResume) {
          btnOnlineResume.classList.toggle("hidden", !(isOnline && remoteState && remoteState.status !== "waiting" && remoteState.status !== "closed"));
        }
        const sideGroup = document.getElementById("home-side-group");
        const bottomOpts = document.getElementById("home-bottom-options");
        if (sideGroup && bottomOpts) {
          sideGroup.classList.toggle("hidden", !isCpu);
          bottomOpts.className = isCpu ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2";
        }

        homeDiffBtns.forEach((b) => {
          const diffKey = b.dataset.homeDiff;
          if (diffKey === "proto_alpha") {
            if (!state.protoAlphaUnlocked || state.unlockVisualHold === "alpha") {
              b.className = "home-diff-btn home-seg-btn btn-proto-locked w-full py-2 px-2 rounded-md text-xs font-mono font-bold flex items-center justify-center gap-1 whitespace-nowrap transition";
              protoLockIcon.classList.remove("hidden");
              protoCoreDot.classList.add("hidden");
              protoStatusTag.textContent = t.lockTag;
              protoStatusTag.className = "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-black/60 border border-red-500/35 text-red-300/90 shrink-0";
            } else {
              const active = state.difficulty === "proto_alpha";
              b.className = active
                ? "home-diff-btn home-seg-btn btn-seg seg-on-proto w-full py-2 pt-2.5 px-2 rounded-md text-xs font-mono font-bold flex items-center justify-center gap-1 whitespace-nowrap"
                : "home-diff-btn home-seg-btn btn-seg w-full py-2 pt-2.5 px-2 rounded-md text-xs font-mono font-semibold text-red-200/90 hover:text-white flex items-center justify-center gap-1 whitespace-nowrap";
              protoLockIcon.classList.add("hidden");
              protoCoreDot.classList.remove("hidden");
              protoStatusTag.textContent = t.openTag;
              protoStatusTag.className = active
                ? "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-black/35 border border-yellow-200/50 text-yellow-200 shrink-0"
                : "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-red-950/60 border border-red-400/40 text-red-300 shrink-0";
            }
            return;
          }
          if (diffKey === "proto_beta") {
            if (!state.protoBetaUnlocked || state.unlockVisualHold === "beta") {
              b.className = "home-diff-btn home-seg-btn btn-proto-locked w-full py-2 px-2 rounded-md text-xs font-mono font-bold flex items-center justify-center gap-1 whitespace-nowrap transition";
              protoBetaLockIcon.classList.remove("hidden");
              protoBetaCoreDot.classList.add("hidden");
              protoBetaStatusTag.textContent = t.lockTag;
              protoBetaStatusTag.className = "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-black/60 border border-red-500/35 text-red-300/90 shrink-0";
            } else {
              const active = state.difficulty === "proto_beta";
              b.className = active
                ? "home-diff-btn home-seg-btn btn-seg seg-on-beta w-full py-2 pt-2.5 px-2 rounded-md text-xs font-mono font-bold flex items-center justify-center gap-1 whitespace-nowrap"
                : "home-diff-btn home-seg-btn btn-seg w-full py-2 pt-2.5 px-2 rounded-md text-xs font-mono font-semibold text-yellow-200/90 hover:text-white flex items-center justify-center gap-1 whitespace-nowrap";
              protoBetaLockIcon.classList.add("hidden");
              protoBetaCoreDot.classList.remove("hidden");
              protoBetaStatusTag.textContent = t.openTag;
              protoBetaStatusTag.className = active
                ? "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-black/45 border border-yellow-300/60 text-yellow-200 shrink-0"
                : "text-[9px] tracking-wider uppercase px-1 py-0.5 rounded bg-red-950/60 border border-yellow-500/40 text-yellow-200 shrink-0";
            }
            return;
          }
          if (diffKey === "proto_omega") {
            const showOmega = state.protoOmegaUnlocked && state.unlockVisualHold !== "omega";
            b.classList.toggle("hidden", !showOmega);
            if (showOmega) {
              const active = state.difficulty === "proto_omega";
              b.className = active
                ? "home-diff-btn home-seg-btn btn-omega-gold seg-on-omega w-full py-2 px-3 rounded-md text-xs font-black tracking-[0.12em] flex items-center justify-center gap-1.5 whitespace-nowrap transition"
                : "home-diff-btn home-seg-btn btn-omega-gold w-full py-2 px-3 rounded-md text-xs font-black tracking-[0.12em] flex items-center justify-center gap-1.5 whitespace-nowrap opacity-85 hover:opacity-100 transition";
            }
            return;
          }
          const active = diffKey === state.difficulty;
          b.className = active
            ? "home-diff-btn home-seg-btn btn-seg seg-on-orange py-2 pt-2.5 rounded-md text-xs font-bold truncate"
            : "home-diff-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-semibold text-slate-300 hover:text-white truncate";
        });
        homeColorBtns.forEach((b) => {
          const active = Number(b.dataset.homeColor) === state.playerColor;
          b.className = active
            ? "home-color-btn home-seg-btn btn-seg seg-on-white py-2 pt-2.5 rounded-md text-xs font-bold flex items-center justify-center gap-1 truncate"
            : "home-color-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-semibold text-slate-300 hover:text-white flex items-center justify-center gap-1 truncate";
        });
        homeViewBtns.forEach((b) => {
          const active = b.dataset.homeView === state.viewMode;
          b.className = active
            ? "home-view-btn home-seg-btn btn-seg seg-on-green py-2 pt-2.5 rounded-md text-xs font-bold truncate"
            : "home-view-btn home-seg-btn btn-seg py-2 pt-2.5 rounded-md text-xs font-semibold text-slate-300 hover:text-white truncate";
        });
      }

      function syncViewButtons() {
        if (state.viewMode === "angled") {
          btnViewAngled.className = "btn-seg seg-on-green px-2 py-1 pt-1.5 rounded text-[11px] font-bold whitespace-nowrap";
          btnViewTop.className = "btn-seg px-2 py-1 pt-1.5 rounded text-[11px] font-semibold text-slate-300 hover:text-white whitespace-nowrap";
        } else {
          btnViewTop.className = "btn-seg seg-on-green px-2 py-1 pt-1.5 rounded text-[11px] font-bold whitespace-nowrap";
          btnViewAngled.className = "btn-seg px-2 py-1 pt-1.5 rounded text-[11px] font-semibold text-slate-300 hover:text-white whitespace-nowrap";
        }
      }

      // 初回操作でメカニカルBGM自動開始＆トップ画面タッチで外周オレンジ矢印を1コマ右回転
      // 解放演出中（3秒/4秒）はタップ・クリック・キーボード入力を完全遮断
      const blockDuringUnlock = (e) => {
        if (state.unlockAnim) {
          if (state.unlockAnim.awaitingTap && e.type === "keydown" && e.key === "Tab") {
            e.preventDefault();
            e.stopPropagation();
            btnOmegaEnemy.focus({preventScroll:true});
            return;
          }
          if (state.unlockAnim.awaitingTap && e.target && e.target.closest && e.target.closest("#btn-omega-enemy")) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
        }
      };
      ["pointerdown", "pointerup", "click", "touchstart", "keydown"].forEach((evt) => {
        window.addEventListener(evt, blockDuringUnlock, true);
      });

      window.addEventListener("pointerdown", () => {
        if (state.unlockAnim) return;
        if (AudioFX.bgmEnabled) AudioFX.startBgmIfEnabled();
        if (
          state.screen === "home" &&
          modalRules.classList.contains("hidden") &&
          modalLang.classList.contains("hidden") &&
          modalOnlineColor.classList.contains("hidden") &&
          modalOnlineWait.classList.contains("hidden")
        ) {
          const stepDir = state.rotationMode === "ccw"
            ? -1
            : state.rotationMode === "alt"
              ? (Math.abs(Math.round(state.homePerimeterTarget)) % 2 === 0 ? 1 : -1)
              : 1;
          state.homePerimeterTarget += stepDir;
          state.homePerimeterPulse = 1.0;
          AudioFX.playRatchetStep();
        }
      });

      // Event Listeners: Home
      homeSizeBtns.forEach((b) => b.addEventListener("click", () => {
        state.boardSize = Number(b.dataset.homeSize);
        AudioFX.playTap();
        spawnRippleFromElement(b, "rgba(16, 185, 129, 0.3)");
        syncHomeUI();
      }));
      homeModeBtns.forEach((b) => b.addEventListener("click", () => {
        state.mode = b.dataset.homeMode;
        AudioFX.playTap();
        spawnRippleFromElement(b, "rgba(16, 185, 129, 0.3)");
        syncHomeUI();
        if (state.mode === "online") {
          if (remoteState?.status === "waiting") modalShow(modalOnlineWait, true);
          updateCloudLabels();
        }
      }));
      homeRotBtns.forEach((b) => b.addEventListener("click", () => {
        state.rotationMode = b.dataset.homeRot;
        AudioFX.playTap();
        spawnRippleFromElement(b, "rgba(249, 115, 22, 0.34)");
        syncHomeUI();
      }));
      homeDiffBtns.forEach((b) => b.addEventListener("click", () => {
        const key = b.dataset.homeDiff;
        const isLocked =
          (key === "proto_alpha" && !state.protoAlphaUnlocked) ||
          (key === "proto_beta" && !state.protoBetaUnlocked);
        if (isLocked) {
          // ロック中：外周矢印を回転タイミングで1秒間赤く発光＋機械ロック音＋反動シェイク
          state.homePerimeterRedUntil = performance.now() + 1000;
          state.homePerimeterPulse = 1.0;
          AudioFX.playLocked();
          spawnRippleFromElement(b, "rgba(239, 68, 68, 0.42)");
          b.classList.remove("lock-shake");
          void b.offsetWidth;
          b.classList.add("lock-shake");
          return;
        }
        state.difficulty = key;
        AudioFX.playTap();
        const rColor = key === "proto_omega"
          ? "rgba(253, 224, 71, 0.65)"
          : key === "proto_beta"
            ? "rgba(250, 204, 21, 0.42)"
            : key === "proto_alpha"
              ? "rgba(239, 68, 68, 0.38)"
              : "rgba(249, 115, 22, 0.32)";
        spawnRippleFromElement(b, rColor);
        syncHomeUI();
      }));
      homeColorBtns.forEach((b) => b.addEventListener("click", () => {
        state.playerColor = Number(b.dataset.homeColor);
        AudioFX.playTap();
        spawnRippleFromElement(b, "rgba(226, 232, 240, 0.25)");
        syncHomeUI();
      }));
      homeViewBtns.forEach((b) => b.addEventListener("click", () => {
        state.viewMode = b.dataset.homeView;
        AudioFX.playTap();
        spawnRippleFromElement(b, "rgba(16, 185, 129, 0.3)");
        syncHomeUI();
      }));
      btnStartGame.addEventListener("click", () => {
        AudioFX.playTap();
        spawnRippleFromElement(btnStartGame, "rgba(16, 185, 129, 0.42)");
        startNewMatch();
      });

      // Event Listeners: Game
      canvas.addEventListener("pointermove", (e) => {
        state.hoverCell = getCellFromPointer(e);
      });
      canvas.addEventListener("pointerleave", () => {
        state.hoverCell = null;
      });
      function boardMove(pos) {
        if (state.screen !== "game" || state.busy || state.gameOver || !pos) return;
        if (state.mode === "cpu" && state.turn === getCpuColor()) return;
        if (state.mode === "online" && state.online.active && state.turn !== state.online.myColor) return;
        if (state.mode === "online") {
          if (getFlips(state.board, pos.r, pos.c, state.turn).length) cloud.move(pos.r, pos.c);
        } else executeMove(pos.r, pos.c);
      }

      // Mouse retains click-to-place. Touch/pen commit on release only: a
      // long-press, drag, pinch, or cancelled platform gesture is not a move.
      let boardTap = null;
      const TAP_TIME = 450;
      const TAP_TRAVEL = 10;
      const isDirect = (e) => e.pointerType === "touch" || e.pointerType === "pen";
      window.addEventListener("pointerdown", (e) => {
        if (isDirect(e) && !e.isPrimary) boardTap = null;
      }, true);
      canvas.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const pos = getCellFromPointer(e);
        if (!isDirect(e)) {
          boardMove(pos);
          return;
        }
        if (!e.isPrimary || state.screen !== "game" || state.busy || state.gameOver || !pos) return;
        if (state.mode === "cpu" && state.turn === getCpuColor()) return;
        if (state.mode === "online" && state.online.active && state.turn !== state.online.myColor) return;
        boardTap = {id:e.pointerId,x:e.clientX,y:e.clientY,start:performance.now(),pos,
          board:state.board,turn:state.turn,move:state.moveCount,session:state.sessionId};
      });
      canvas.addEventListener("pointermove", (e) => {
        if (boardTap?.id === e.pointerId && Math.hypot(e.clientX-boardTap.x,e.clientY-boardTap.y) > TAP_TRAVEL) boardTap = null;
      });
      canvas.addEventListener("pointercancel", () => { boardTap = null; });
      canvas.addEventListener("lostpointercapture", () => { boardTap = null; });
      canvas.addEventListener("pointerup", (e) => {
        if (!isDirect(e) || boardTap?.id !== e.pointerId) return;
        const began = boardTap;
        boardTap = null;
        if (!e.isPrimary || performance.now()-began.start >= TAP_TIME ||
            Math.hypot(e.clientX-began.x,e.clientY-began.y) > TAP_TRAVEL ||
            began.board !== state.board || began.turn !== state.turn ||
            began.move !== state.moveCount || began.session !== state.sessionId) return;
        const pos = getCellFromPointer(e);
        if (pos?.r === began.pos.r && pos.c === began.pos.c) boardMove(pos);
      });

      // Preserve editable controls (including the room number) and vertical
      // scrolling on the home/results screens. OS-owned gestures remain OS-owned.
      function preventGameGesture(e) {
        if (e.target instanceof Element &&
            !e.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") &&
            e.target.closest("#screen-home, #screen-game, #screen-result, [id^='modal-']")) e.preventDefault();
      }
      for (const event of ["contextmenu", "dblclick", "gesturestart", "gesturechange"]) {
        document.addEventListener(event, preventGameGesture, {capture:true,passive:false});
      }

      gameBtnHome.addEventListener("click", () => {
        state.sessionId++;
        cancelCpuSearch();
        if (state.mode === "online") {
          state.anim = null;
          pendingSnapshot = null;
        }
        if (state.cpuTimer) { clearTimeout(state.cpuTimer); state.cpuTimer = null; }
        if (state.passTimer) { clearTimeout(state.passTimer); state.passTimer = null; }
        elPassOverlay.classList.add("hidden");
        AudioFX.playTap();
        setScreen("home");
        syncHomeUI();
      });
      gameBtnUndo.addEventListener("click", () => {
        if (undoCpuMove()) AudioFX.playTap();
      });
      gameBtnReset.addEventListener("click", () => {
        AudioFX.playTap();
        if (state.mode === "online" && state.online.active) {
          if (state.gameOver) requestOnlineRematch();
          return;
        }
        startNewMatch();
      });
      btnViewAngled.addEventListener("click", () => {
        state.viewMode = "angled";
        state.targetTilt = 1;
        AudioFX.playTap();
        syncViewButtons();
      });
      btnViewTop.addEventListener("click", () => {
        state.viewMode = "top";
        state.targetTilt = 0;
        AudioFX.playTap();
        syncViewButtons();
      });
      btnGuide.addEventListener("click", () => {
        state.showGuide = !state.showGuide;
        AudioFX.playTap();
        btnGuide.classList.toggle("text-orange-300", state.showGuide);
        btnGuide.classList.toggle("border-orange-400/40", state.showGuide);
        btnGuide.classList.toggle("text-slate-500", !state.showGuide);
      });
      btnOpenResult.addEventListener("click", () => {
        AudioFX.playTap();
        setScreen("result");
      });

      // Event Listeners: Result
      btnPlayAgain.addEventListener("click", () => {
        AudioFX.playTap();
        spawnRippleFromElement(btnPlayAgain, "rgba(16, 185, 129, 0.42)");
        if (state.mode === "online" && state.online.active) {
          if (state.gameOver) requestOnlineRematch();
          return;
        }
        startNewMatch();
      });
      btnInspectBoard.addEventListener("click", () => {
        AudioFX.playTap();
        setScreen("game");
      });
      btnResultHome.addEventListener("click", () => {
        AudioFX.playTap();
        setScreen("home");
      });

      const toggleSound = () => {
        const nextOn = !AudioFX.enabled;
        AudioFX.enabled = nextOn;
        AudioFX.bgmEnabled = nextOn;
        if (nextOn) {
          AudioFX.startBgmIfEnabled();
          AudioFX.playTap();
        } else {
          AudioFX.stopBgm();
        }
        syncSoundUI();
      };
      homeBtnSound.addEventListener("click", toggleSound);
      btnSound.addEventListener("click", toggleSound);

      const rulesPages = document.getElementById("rules-pages");
      const rulesPageButtons = [...document.querySelectorAll("[data-rules-page]")];
      function setRulesPage(number) {
        for (const button of rulesPageButtons) {
          const selected = button.dataset.rulesPage === number;
          button.setAttribute("aria-pressed", String(selected));
          document.getElementById(button.getAttribute("aria-controls")).classList.toggle("is-current", selected);
        }
        rulesPages.scrollTop = 0;
      }
      for (const button of rulesPageButtons) {
        button.addEventListener("click", () => {
          AudioFX.playTap();
          setRulesPage(button.dataset.rulesPage);
        });
      }
      const openRules = () => {
        setRulesPage("1");
        AudioFX.playTap();
        modalRules.classList.remove("hidden");
        modalRules.classList.add("flex");
      };
      const closeRules = () => {
        modalRules.classList.add("hidden");
        modalRules.classList.remove("flex");
      };
      homeBtnRules.addEventListener("click", openRules);
      gameBtnRules.addEventListener("click", openRules);
      btnCloseRules.addEventListener("click", closeRules);
      btnRulesOk.addEventListener("click", closeRules);
      modalRules.addEventListener("click", (e) => {
        if (e.target === modalRules) { AudioFX.playTap(); closeRules(); }
      });

      const openLangModal = () => {
        AudioFX.playTap();
        renderLangGrid();
        modalLang.classList.remove("hidden");
        modalLang.classList.add("flex");
      };
      const closeLangModal = () => {
        modalLang.classList.add("hidden");
        modalLang.classList.remove("flex");
      };
      homeBtnLang.addEventListener("click", openLangModal);
      btnCloseLang.addEventListener("click", closeLangModal);
      btnLangOk.addEventListener("click", closeLangModal);
      modalLang.addEventListener("click", (e) => {
        if (e.target === modalLang) { AudioFX.playTap(); closeLangModal(); }
      });

      // Online matches use only the dedicated Cloudflare room. Its snapshots are authoritative.
      let remoteState = null, pendingSnapshot = null, renderedMatch = null;
      let linkState = "idle", networkAction = false, autoLaunch = false, copyState = "";
      const onlineLeave = document.getElementById("btn-online-leave");
      const gameStatus = document.getElementById("online-game-status");
      const roomText = {
        ja: ["対戦サービスは準備中です", "再接続しています…", "相手の再接続を待っています", "ルームは満員です", "コピーできません。IDを手入力してください", "退出", "相手の接続が切れました", "相手が退出しました", "ルームの利用期限が切れました", "このIDを別の端末の入室欄に入力してください", "相手の再戦リクエストを待っています"],
        en: ["Online play is not ready", "Reconnecting…", "Waiting for your opponent to reconnect", "This room is full", "Could not copy. Enter the ID manually", "Leave", "Your opponent disconnected", "Your opponent left", "This room expired", "Enter this ID on the other device", "Waiting for your opponent to request a rematch"],
        es: ["Juego en línea no disponible", "Reconectando…", "Esperando que vuelva tu rival", "La sala está llena", "No se pudo copiar. Introduce el ID", "Salir", "Tu rival se desconectó", "Tu rival salió", "La sala caducó", "Introduce este ID en el otro dispositivo", "Esperando la revancha"],
        pt: ["Jogo online indisponível", "Reconectando…", "Aguardando o retorno do oponente", "A sala está cheia", "Não foi possível copiar. Digite o ID", "Sair", "O oponente desconectou", "O oponente saiu", "A sala expirou", "Digite este ID no outro dispositivo", "Aguardando a revanche"],
        "zh-CN": ["在线对战暂不可用", "正在重新连接…", "等待对手重新连接", "房间已满", "无法复制，请手动输入房间号", "退出", "对手已断开", "对手已退出", "房间已过期", "在另一台设备输入此房间号", "等待对手申请再战"],
        fr: ["Jeu en ligne indisponible", "Reconnexion…", "En attente du retour de votre adversaire", "Le salon est complet", "Copie impossible. Saisissez l’ID", "Quitter", "L’adversaire a été déconnecté", "L’adversaire a quitté", "Le salon a expiré", "Saisissez cet ID sur l’autre appareil", "En attente de la revanche"],
        de: ["Onlinespiel nicht verfügbar", "Verbindung wird wiederhergestellt…", "Warte auf deinen Gegner", "Der Raum ist voll", "Kopieren fehlgeschlagen. Gib die ID ein", "Verlassen", "Der Gegner wurde getrennt", "Der Gegner ist gegangen", "Der Raum ist abgelaufen", "Gib diese ID am anderen Gerät ein", "Warte auf ein Rückspiel"],
        ko: ["온라인 대전 준비 중", "다시 연결하는 중…", "상대의 재접속을 기다리는 중", "방이 가득 찼습니다", "복사할 수 없습니다. ID를 입력하세요", "나가기", "상대와 연결이 끊겼습니다", "상대가 나갔습니다", "방이 만료되었습니다", "다른 기기에 이 ID를 입력하세요", "상대의 재대결 요청을 기다리는 중"],
        ru: ["Онлайн-игра недоступна", "Повторное подключение…", "Ожидание соперника", "Комната заполнена", "Не удалось скопировать. Введите ID", "Выйти", "Соперник отключился", "Соперник вышел", "Время комнаты истекло", "Введите этот ID на другом устройстве", "Ожидание реванша"],
        it: ["Gioco online non disponibile", "Riconnessione…", "In attesa dell’avversario", "La stanza è piena", "Impossibile copiare. Inserisci l’ID", "Esci", "L’avversario si è disconnesso", "L’avversario è uscito", "La stanza è scaduta", "Inserisci l’ID sull’altro dispositivo", "In attesa della rivincita"],
        "zh-TW": ["線上對戰暫不可用", "正在重新連線…", "等待對手重新連線", "房間已滿", "無法複製，請手動輸入房號", "離開", "對手已斷線", "對手已離開", "房間已過期", "在另一部裝置輸入此房號", "等待對手申請再戰"],
        id: ["Permainan online belum tersedia", "Menghubungkan kembali…", "Menunggu lawan kembali", "Ruang sudah penuh", "Gagal menyalin. Masukkan ID", "Keluar", "Lawan terputus", "Lawan keluar", "Ruang kedaluwarsa", "Masukkan ID ini di perangkat lain", "Menunggu pertandingan ulang"],
        tr: ["Çevrimiçi oyun kullanılamıyor", "Yeniden bağlanılıyor…", "Rakibin dönmesi bekleniyor", "Oda dolu", "Kopyalanamadı. Kimliği yazın", "Çık", "Rakibin bağlantısı kesildi", "Rakip ayrıldı", "Odanın süresi doldu", "Bu kimliği diğer cihazda girin", "Rövanş isteği bekleniyor"],
        vi: ["Chưa thể chơi trực tuyến", "Đang kết nối lại…", "Đang chờ đối thủ kết nối lại", "Phòng đã đầy", "Không thể sao chép. Hãy nhập ID", "Rời phòng", "Đối thủ đã mất kết nối", "Đối thủ đã rời phòng", "Phòng đã hết hạn", "Nhập ID này trên thiết bị kia", "Đang chờ yêu cầu tái đấu"],
        th: ["ยังไม่พร้อมเล่นออนไลน์", "กำลังเชื่อมต่อใหม่…", "กำลังรอคู่แข่งเชื่อมต่อใหม่", "ห้องเต็ม", "คัดลอกไม่ได้ โปรดกรอก ID", "ออก", "คู่แข่งขาดการเชื่อมต่อ", "คู่แข่งออกจากห้อง", "ห้องหมดอายุ", "กรอก ID นี้ในอีกอุปกรณ์", "กำลังรอการขอแข่งใหม่"],
      };
      const messages = { unavailable:0, reconnecting:1, offline:1, peer_missing:2, room_full:3, copy_failed:4,
        leave:5, disconnect:6, left:7, expired:8, invite:9, rematch_wait:10 };
      function cloudMessage(code) {
        if (Object.hasOwn(messages, code)) return (roomText[currentLang] || roomText.en)[messages[code]];
        if (code === "connecting") return T().connecting;
        if (code === "online_unavailable") return cloudMessage("unavailable");
        if (["idle","connected",""].includes(code)) return "";
        return T().roomUnavailable;
      }
      function htmlShow(el, show) {
        el.classList.toggle("hidden", !show);
        el.hidden = !show;
      }
      function modalShow(el, on) {
        el.classList.toggle("hidden", !on);
        el.classList.toggle("flex", on);
      }
      function updateCloudLabels() {
        const t = T();
        let note = cloudMessage(cloud.configured ? linkState : "unavailable");
        if (remoteState?.status === "active" && !remoteState.opponentConnected && !note) note = cloudMessage("peer_missing");
        if (remoteState?.status === "finished" && remoteState.rematchRequested && !note) note = cloudMessage("rematch_wait");
        elOnlineStatusNote.textContent = note;
        gameStatus.textContent = note;
        gameStatus.hidden = state.mode !== "online" || !note;
        onlineLeave.textContent = cloudMessage("leave");
        htmlShow(onlineLeave, !!remoteState && remoteState.status !== "closed");
        btnOnlineCreate.disabled = btnOnlineJoin.disabled = !cloud.configured || networkAction ||
          !!remoteState && remoteState.status !== "closed";
        gameBtnReset.disabled = state.mode === "online" && (!state.gameOver || !cloud.connected);
        btnPlayAgain.disabled = state.mode === "online" && (!cloud.connected || !!remoteState?.rematchRequested ||
          remoteState?.endedReason !== "board" || !remoteState?.opponentConnected);
        if (remoteState?.status === "waiting") {
          btnCopyRoomId.textContent = t.onlineRoomIdLine.replace("{id}", remoteState.roomId);
          elOnlineWaitHint.textContent = copyState === "copied" ? t.onlineCopied :
            copyState ? cloudMessage(copyState) : cloudMessage("invite");
        }
      }
      let countedOnlineMatch = null;
      function applyCloudBoard(s, open = false) {
        if (s.status === "active" && s.youColor === BLACK && countedOnlineMatch !== s.matchId) {
          countedOnlineMatch = s.matchId;
          countMatch(s.matchId);
        }
        const alreadyFinished = s.matchId === renderedMatch && state.gameOver;
        if (s.matchId !== renderedMatch) {
          resultReveal = null;
          resultPresentationKey = null;
          resultSharePrepared = false;
          clearResultShare();
        }
        state.sessionId++;
        state.anim = null; pendingSnapshot = null;
        renderedMatch = s.matchId;
        state.boardSize = s.boardSize;
        state.rotationMode = s.rotationMode;
        state.online.myColor = s.youColor;
        state.online.active = s.status === "active" || s.status === "finished";
        state.gameOver = s.status !== "active";
        state.turn = s.turn || BLACK;
        state.board = cloneBoard(s.board);
        state.moveCount = s.moveCount;
        state.shiftCount = s.shiftCount;
        state.lastMove = s.lastMove ? {r:s.lastMove.r,c:s.lastMove.c} : null;
        state.busy = false; state.hoverCell = null; state.justUnlockedKey = "";
        buildBoardGeometry(s.boardSize);
        elPassOverlay.classList.add("hidden");
        elResultWaitBar.classList.toggle("hidden", !state.gameOver);
        if (s.status === "finished") {
          const {black,white} = countDiscs(state.board), t = T();
          elResultWaitTitle.textContent = s.endedReason && s.endedReason !== "board" ?
            cloudMessage(s.endedReason) : black > white ? t.waitTitleBlack(black,white) :
            white > black ? t.waitTitleWhite(black,white) : t.waitTitleDraw(black,white);
          populateResultData();
          if (state.screen === "result") renderResultSnapshot();
        }
        if (open && s.status !== "finished") {
          state.tilt = state.targetTilt = state.viewMode === "angled" ? 1 : 0;
          setScreen("game"); syncViewButtons();
        }
        if (s.status === "finished" && (open || (!alreadyFinished && state.screen === "game"))) {
          AudioFX.stopBgm();
          setScreen("result");
        }
        updateGameUI(); syncHomeUI(); updateCloudLabels();
      }
      function receiveCloudState(s) {
        const prior = remoteState;
        remoteState = s;
        state.online.roomId = s.roomId;
        state.online.waiting = s.status === "waiting";
        state.online.active = s.status === "active" || s.status === "finished";
        const inMatch = state.mode === "online" && state.screen !== "home";
        modalShow(modalOnlineWait, s.status === "waiting" && state.mode === "online");
        if (s.status === "closed") {
          if (inMatch) setScreen("home");
          renderedMatch = null; pendingSnapshot = null; autoLaunch = false;
          linkState = s.endedReason || "expired";
        } else if (s.status !== "waiting" && (inMatch || (autoLaunch && state.mode === "online"))) {
          const open = state.screen === "home" || (state.screen === "result" && s.status === "active" && renderedMatch !== s.matchId);
          autoLaunch = false;
          if (state.anim && renderedMatch === s.matchId && prior?.moveCount <= s.moveCount && s.opponentConnected) {
            pendingSnapshot = s;
          } else if (!open && state.screen === "game" && renderedMatch === s.matchId &&
              prior?.moveCount + 1 === s.moveCount && state.moveCount === prior.moveCount &&
              s.lastMove && Number.isInteger(s.lastMove.placedR) && Number.isInteger(s.lastMove.placedC) &&
              s.lastMove.placedR >= 0 && s.lastMove.placedR < s.boardSize && s.lastMove.placedC >= 0 &&
              s.lastMove.placedC < s.boardSize && executeMove(s.lastMove.placedR, s.lastMove.placedC,
                () => applyCloudBoard(pendingSnapshot || s))) {
            pendingSnapshot = s;
          } else {
            applyCloudBoard(s, open);
          }
        }
        syncHomeUI(); updateCloudLabels();
      }
      let onlineStorage;
      try { onlineStorage = sessionStorage; } catch { /* Saved seats are optional. */ }
      const cloud = createOnlineClient({
        endpoint: ONLINE_ENDPOINT, storage: onlineStorage,
        onState: receiveCloudState,
        onStatus(code) {
          linkState = code;
          if (["invalid_token","expired","room_not_found","seat_replaced","unauthorized","auth_required"].includes(code) && !cloud.state) {
            remoteState = null;
            modalShow(modalOnlineWait, false);
            if (state.mode === "online" && state.screen !== "home") setScreen("home");
            state.online.active = state.online.waiting = false;
            syncHomeUI();
          }
          updateCloudLabels();
        },
      });
      function requestOnlineRematch() {
        if (cloud.rematch()) { linkState = "rematch_wait"; updateCloudLabels(); }
      }
      async function enterRoom(action) {
        if (networkAction) return;
        networkAction = autoLaunch = true; copyState = "";
        updateCloudLabels();
        try { await action(); }
        catch (error) { autoLaunch = false; linkState = error.message || "unavailable"; }
        finally { networkAction = false; updateCloudLabels(); }
      }
      function leaveRoom() {
        remoteState = renderedMatch = pendingSnapshot = null;
        autoLaunch = false; copyState = "";
        state.online.active = state.online.waiting = false;
        cloud.leave(); linkState = "idle";
        modalShow(modalOnlineWait, false);
        if (state.mode === "online" && state.screen !== "home") setScreen("home");
        syncHomeUI(); updateCloudLabels();
      }
      btnOnlineCreate.addEventListener("click", () => { if (!btnOnlineCreate.disabled) modalShow(modalOnlineColor, true); });
      btnCloseOnlineColor.addEventListener("click", () => modalShow(modalOnlineColor, false));
      modalOnlineColor.addEventListener("click", e => { if (e.target === modalOnlineColor) modalShow(modalOnlineColor, false); });
      function createRoom(color) {
        modalShow(modalOnlineColor, false);
        return enterRoom(() => cloud.create({boardSize:state.boardSize,rotationMode:state.rotationMode,color}));
      }
      btnPickOnlineBlack.addEventListener("click", () => createRoom(BLACK));
      btnPickOnlineWhite.addEventListener("click", () => createRoom(WHITE));
      btnCopyRoomId.addEventListener("click", async () => {
        const waiting = remoteState;
        try {
          if (!waiting?.roomId || !navigator.clipboard) throw new Error("copy_failed");
          await navigator.clipboard.writeText(waiting.roomId);
          if (remoteState !== waiting) return;
          copyState = "copied";
        } catch {
          if (remoteState !== waiting) return;
          copyState = "copy_failed";
        }
        updateCloudLabels();
      });
      btnCancelOnlineWait.addEventListener("click", leaveRoom);
      onlineLeave.addEventListener("click", leaveRoom);
      elOnlineRoomInput.addEventListener("input", () => {
        elOnlineRoomInput.value = elOnlineRoomInput.value.replace(/\D/g, "").slice(0, 4);
      });
      btnOnlineJoin.addEventListener("click", () => enterRoom(() => cloud.join(elOnlineRoomInput.value)));
      btnOnlineResume.addEventListener("click", () => {
        if (remoteState?.status === "active" || remoteState?.status === "finished") applyCloudBoard(remoteState, true);
        else cloud.reconnect();
      });
      window.addEventListener("online", () => cloud.reconnect());
      let boardHiddenAt = document.hidden ? performance.now() : null;
      let canvasRestorePending = false;
      let emblemRestorePending = false;
      document.addEventListener("visibilitychange", () => {
        const now = performance.now();
        syncResultRevealVisibility(now);
        if (state.screen === "home") syncHomeUnlockVisibility(now);
        if (document.hidden) {
          boardHiddenAt ??= now;
          pauseCpuReplyTimer();
          return;
        }
        // Only local presentation resumes where it left off. Server snapshots,
        // rules/state, and the CPU/timer clocks keep their existing owners.
        if (boardHiddenAt !== null && state.screen === "game" && state.mode !== "online" && state.anim) {
          state.anim.startTime += Math.max(0, now - Math.max(boardHiddenAt, state.anim.startTime));
        }
        boardHiddenAt = null;
        boardFrameAt = null;
        armCpuReplyTimer();
        if (state.screen === "home") scheduleHomeUnlock();
        // DPR or the slot can change while hidden without a resize event.
        const restoredCanvas = canvasRestorePending;
        canvasRestorePending = false;
        resizeCanvas(restoredCanvas);
        if (emblemRestorePending) {
          emblemRestorePending = false;
          if (state.screen === "home") renderHomeEmblem(now);
        }
        cloud.reconnect();
        flushCpuTurn();
      });

      for (const surface of [canvas, ambientCanvas, resultSnapshotCanvas]) {
        surface.addEventListener("contextrestored", () => {
          if (document.hidden) canvasRestorePending = true;
          else resizeCanvas(true);
        });
      }
      emblemCanvas.addEventListener("contextrestored", () => {
        if (document.hidden) emblemRestorePending = true;
        else if (state.screen === "home") renderHomeEmblem(performance.now());
      });

      window.addEventListener("pageshow", (event) => {
        if (!event.persisted) return;
        if (document.hidden) canvasRestorePending = true;
        else resizeCanvas(true);
      });

      // Online status and long localized labels can change the slot without resizing the viewport.
      if (typeof ResizeObserver !== "undefined") {
        const boardSlots = new ResizeObserver(resizeCanvas);
        boardSlots.observe(elBoardSlot);
        boardSlots.observe(resultSnapshotCanvas.parentElement.parentElement);
      }
      window.addEventListener("resize", resizeCanvas);
      window.addEventListener("orientationchange", () => setTimeout(resizeCanvas, 120));
      if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", resizeCanvas);
      }

      window.addEventListener("load", () => {
        loadSavedLang();
        loadProtoUnlock();
        buildBoardGeometry(state.boardSize);
        resizeCanvas();
        applyTranslations();
        syncSoundUI();
        setScreen("home");
        updateCloudLabels();
        if (cloud.restore()) { state.mode = "online"; syncHomeUI(); updateCloudLabels(); }
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(tick);
      });
    })();
