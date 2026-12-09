let state = { boardSize: 8, mode: 'cpu', difficulty: 'normal', rotationMode: 'cw', playerColor: 1, moveCount: 0, board: [] };
function getCpuColor() { return state.playerColor === 1 ? 2 : 1; }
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

      
self.onmessage = function (e) {
  const d = e.data;
  try {
    if (BOARD_SIZE !== d.boardSize) buildBoardGeometry(d.boardSize);
    state.boardSize = d.boardSize;
    state.difficulty = d.difficulty;
    state.rotationMode = d.rotationMode;
    state.playerColor = d.playerColor;
    state.moveCount = d.moveCount;
    state.board = d.board;
    const mv = chooseCpuMove();
    self.postMessage({ ok: true, sessionId: d.sessionId, reqId: d.reqId, move: mv ? { r: mv.r, c: mv.c } : null });
  } catch (err) {
    self.postMessage({ ok: false, sessionId: d.sessionId, reqId: d.reqId, error: String(err && err.message || err) });
  }
};

