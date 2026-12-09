import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {initialGame, applyMove, legalMoves} from '../worker/rules.mjs';

const game = process.env.ROTATION_BASELINE_GAME ?? new URL('../assets/js/game.js', import.meta.url);
const code=fs.readFileSync(game,'utf8');
const pick=(name, before)=>code.slice(code.indexOf('      function '+name+'('),code.indexOf('      function '+before+'('));
const c=vm.createContext({});
vm.runInContext('const EMPTY=0,BLACK=1,WHITE=2,DIRS=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];'+
  pick('getAltConfig','getDisplayShiftDir')+code.slice(code.indexOf('      let BOARD_SIZE'),code.indexOf('      // ================================================================',code.indexOf('      let BOARD_SIZE')))+
  pick('createInitialBoard','countDiscs'),c);
function baseline(s,r,col){
  c.board=JSON.parse(JSON.stringify(s.board)); c.r=r; c.col=col; c.turn=s.turn; c.size=s.boardSize;
  c.mode=s.rotationMode;c.move=s.moveCount+1;
  return JSON.parse(vm.runInContext(`JSON.stringify((()=>{
    buildBoardGeometry(size);
    const f=getFlips(board,r,col,turn); if(!f.length)return null;
    board[r][col]=turn;
    for (const [a,b] of f) board[a][b]=turn;
    const shift=getShiftDirForMove(move,size,mode);
    const [rr,cc]=shift?getNextMap(shift)[r][col]:[r,col];
    const next=shift?rotateBoard(board,shift):board;
    const opp=3-turn;
    const nextTurn=getLegalMoves(next,opp).length?opp:getLegalMoves(next,turn).length?turn:null;
    return {board:next,nextTurn,rr,cc,shift};
  })())`,c));
}
test('server rules match browser for all sizes, rotation directions, and 72 complete deterministic games',()=>{
  let played=0, passes=0;
  for(const size of [6,8,10])for(const direction of ['cw','ccw','alt'])for(let seed=0;seed<8;seed++){
    let s=initialGame(size,direction);
    c.size=size;
    assert.deepEqual(s.board,JSON.parse(vm.runInContext('JSON.stringify(createInitialBoard(size))',c)));
    for(let i=0;s.status==='active';i++){
      const moves=legalMoves(s.board,s.turn),[r,col]=moves[(seed*83+i*11)%moves.length];
      const expected=baseline(s,r,col);const nxt=applyMove(s,r,col);
      assert.deepEqual(nxt.board,expected.board);
      assert.equal(nxt.turn,expected.nextTurn??s.turn);
      assert.equal(nxt.status,expected.nextTurn?'active':'finished');
      assert.deepEqual([nxt.lastMove.r,nxt.lastMove.c,nxt.lastMove.shiftDir],[expected.rr,expected.cc,expected.shift]);
      if(i>0&&expected.nextTurn===s.turn) passes++;
      s=nxt;played++;
    }
    const b=s.board.flat().filter(x=>x===1).length,w=s.board.flat().filter(x=>x===2).length;
    assert.equal(s.winner,b>w?1:w>b?2:0);
  }
  assert.ok(passes>0 && played>3500);
});
