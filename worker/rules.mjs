// Rotation Reversi board rules. Differentially tested against the browser engine.
const directions=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
const geometries=new Map();
function geometry(n) {
  if(geometries.has(n))return geometries.get(n);
  const right=Array.from({length:n},()=>Array(n));
  const left=Array.from({length:n},()=>Array(n));
  for(let low=0;low<n/2;low++){
    const high=n-1-low, ring=[];
    for(let c=low;c<=high;c++)ring.push([low,c]);
    for(let r=low+1;r<=high;r++)ring.push([r,high]);
    for(let c=high-1;c>=low;c--)ring.push([high,c]);
    for(let r=high-1;r>low;r--)ring.push([r,low]);
    ring.forEach(([r,c],i)=>{
      right[r][c]=ring[(i+1)%ring.length];
      left[r][c]=ring[(i+ring.length-1)%ring.length];
    });
  }
  const g={right,left};geometries.set(n,g);return g;
}
export function validSettings(size,rotation,color) {
  return [6,8,10].includes(size) && ['cw','ccw','alt'].includes(rotation) && [1,2].includes(color);
}
export function initialGame(boardSize,rotationMode) {
  const board=Array.from({length:boardSize},()=>Array(boardSize).fill(0));
  const m=boardSize/2;
  board[m-1][m-1]=board[m][m]=2;
  board[m-1][m]=board[m][m-1]=1;
  return {boardSize,rotationMode,board,turn:1,moveCount:0,shiftCount:0,lastMove:null,status:'active',winner:null,endedReason:null};
}
function flips(board,r,c,player) {
  const n=board.length;
  if(!Number.isInteger(r)||!Number.isInteger(c)||r<0||c<0||r>=n||c>=n||board[r][c]!==0)return [];
  const result=[],other=3-player;
  for(const [dr,dc] of directions){
    const path=[];let a=r+dr,b=c+dc;
    while(a>=0&&b>=0&&a<n&&b<n&&board[a][b]===other){path.push([a,b]);a+=dr;b+=dc;}
    if(a>=0&&b>=0&&a<n&&b<n&&board[a][b]===player)result.push(...path);
  }
  return result;
}
export function legalMoves(board,player) {
  const moves=[];for(let r=0;r<board.length;r++)for(let c=0;c<board.length;c++)if(flips(board,r,c,player).length)moves.push([r,c]);
  return moves;
}
function rotation(number,size,mode) {
  const start=size===6?3:mode==='alt'?1:2;
  if(number<start)return 0;
  if(mode==='cw')return 1;
  if(mode==='ccw')return -1;
  return (number-start)%2===0?1:-1;
}
export function applyMove(state,r,c) {
  if(state.status!=='active')return null;
  const {turn,boardSize:n,rotationMode}=state;
  const changes=flips(state.board,r,c,turn);
  if(!changes.length)return null;
  let board=state.board.map(row=>[...row]);board[r][c]=turn;
  for(const [a,b] of changes)board[a][b]=turn;
  const moveCount=state.moveCount+1, shiftDir=rotation(moveCount,n,rotationMode);
  let row=r,col=c;
  if(shiftDir) {
    const maps=geometry(n), nextMap=shiftDir===1?maps.right:maps.left;
    const next=Array.from({length:n},()=>Array(n).fill(0));
    for(let i=0;i<n;i++)for(let j=0;j<n;j++){const [nr,nc]=nextMap[i][j];next[nr][nc]=board[i][j];}
    board=next;[row,col]=nextMap[r][c];
  }
  const nextTurn=legalMoves(board,3-turn).length?3-turn:legalMoves(board,turn).length?turn:null;
  let win=null;
  if(!nextTurn){
    const score=board.flat().reduce((sum,v)=>sum+(v===1?1:v===2?-1:0),0);
    win=score>0?1:score<0?2:0;
  }
  return {...state,board,turn:nextTurn??turn,moveCount,shiftCount:state.shiftCount+Number(!!shiftDir),
    lastMove:{r:row,c:col,placedR:r,placedC:c,player:turn,shiftDir},
    status:nextTurn?'active':'finished',winner:win,endedReason:nextTurn?null:'board'};
}
