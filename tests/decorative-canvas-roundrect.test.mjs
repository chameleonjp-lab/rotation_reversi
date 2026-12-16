import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Uses the actual application functions; the browser-owned Canvas and rAF are isolated.
const source = readFileSync(new URL("../assets/js/game.js", import.meta.url), "utf8");

function suite(register, a, source) {
  function part(start, end, optional = false) {
    const at = source.indexOf(`      function ${start}(`);
    if (at < 0 && optional) return "";
    a.ok(at >= 0, `missing ${start}`);
    const to = source.indexOf(`      function ${end}(`, at + 1);
    a.ok(to > at, `missing boundary ${end}`);
    return source.slice(at, to);
  }

  function drive({ ambient = "native", emblem = "native", dimensions = [390, 800], first = "home" } = {}) {
    const pending = [], paths = [], stages = [];
    const state = { screen:first, unlockAnim:null, homePerimeterTarget:0, homePerimeterPos:0, homePerimeterPulse:0, homePerimeterRedUntil:0, rotationMode:"cw" };
    function context(owner, support) {
      const getters = {
        createLinearGradient(...coordinates) {
          const stops = [];
          return { coordinates, stops, addColorStop(offset, color) { stops.push([offset, color]); } };
        },
        beginPath() { this.path = []; },
        moveTo(x, y) { this.path.push(["M", x, y]); },
        lineTo(x, y) { this.path.push(["L", x, y]); },
        arcTo(x1, y1, x2, y2, r) { this.path.push(["A",x1,y1,x2,y2,r]); },
        closePath() { this.path.push(["Z"]); },
        stroke() { if (this.path.some(k => k[0] === "N" || k[0] === "A")) paths.push({owner, shape:this.path.slice(), fill:this.fillStyle??null, stroke:this.strokeStyle, width:this.lineWidth}); },
        arc() {}, ellipse() {},
      };
      if (support === "native") getters.roundRect = function (...args) { this.path.push(["N",...args]); };
      if (support === "throw") getters.roundRect = () => { throw Error("native failure deliberately injected"); };
      const methods = new Set(["save","restore","clearRect","translate","rotate","fill","fillRect"]);
      return new Proxy(getters, {get(o,k){ return k in o ? o[k] : methods.has(k) ? () => {} : undefined; }});
    }
    const env = {
      state, ambientCtx:context("ambient",ambient), emblemCtx:context("emblem",emblem),
      emblemCanvas:{width:180,height:180}, window:{innerWidth:dimensions[0],innerHeight:dimensions[1]},
      homeUnlockFrameBlocked:()=>false, sampleRoundedRectPerimeter:()=>({px:0,py:0,angle:0}),
      ripples:[], unlockRays:[], unlockSparks:[], isOmegaBattle:()=>false, omegaBgLightning:{nextAt:0},
      WHITE:2, BLACK:1,
      renderGameBoard:()=>stages.push(state.screen),
      renderResultSnapshot:()=>{ throw Error("unexpected result"); },
      requestAnimationFrame:fn=>{ pending.push(fn); return pending.length; },
    };
    const begin = Function(...Object.keys(env),
      "let rafId, resultReveal = null;\n" +
      part("appendHomeRoundedFrame","renderAmbient",true) + "\n" +
      part("renderAmbient","renderHomeEmblem") + "\n" +
      part("renderHomeEmblem","drawSettledDiscs") + "\n" +
      part("tick","getCellFromPointer") + "\nreturn tick;")(...Object.values(env));
    pending.push(begin);
    const run = n => {
      const fn = pending.shift();
      if (fn) fn(n);
    };
    try {
      run(100);
      state.screen = "game";
      run(116);
      return { error:null, paths, stages, next:pending.length };
    } catch (e) {
      return { error:e.message, paths, stages, next:pending.length };
    }
  }

  function geom(box) {
    const [x,y,w,h,r0] = box;
    const radius = Math.min(r0,w/2,h/2), right=x+w, bottom=y+h;
    return [
      ["M",x+radius,y],["A",right,y,right,bottom,radius],["A",right,bottom,x,bottom,radius],
      ["A",x,bottom,x,y,radius],["A",x,y,right,y,radius],["Z"],["M",x,y],
    ];
  }
  function assertActive(result) {
    a.equal(result.error,null);
    a.deepEqual(result.stages,["home","game"]);
    a.equal(result.next,1);
  }

  const outer = [12,12,156,156,22], inner = [26,26,128,128,12];
  const bounds = [14,14,362,772,26];

  register("native Home frames use the same three rectangles followed by a single scheduled frame",()=>{
    const r=drive();
    assertActive(r);
    a.deepEqual(r.paths.map(x=>x.shape), [bounds,outer,inner].map(v=>[["N",...v]]));
  });

  register("missing Canvas.roundRect on both surfaces must not starve the board callback",()=>{
    const r=drive({ambient:"missing",emblem:"missing"});
    assertActive(r);
    a.deepEqual(r.paths.map(x=>x.shape),[bounds,outer,inner].map(geom));
    const paint = result => result.paths.map(({ owner, fill, stroke, width }) => ({
      owner, fill: fill?.coordinates ? { coordinates: fill.coordinates, stops: fill.stops } : fill, stroke, width,
    }));
    a.deepEqual(paint(r),paint(drive()));
  });

  register("ambient fallback is local and uses the narrow existing perimeter radius",()=>{
    const r=drive({ambient:"missing",dimensions:[320,568]});
    assertActive(r);
    a.deepEqual(r.paths.map(x=>x.shape), [geom([14,14,292,540,23.36]),[["N",...outer]],[["N",...inner]]]);
  });

  register("emblem fallback leaves the exact native ambient call and preserves both bezel paths",()=>{
    const r=drive({emblem:"missing"});
    assertActive(r);
    a.deepEqual(r.paths.map(x=>x.shape), [[["N",...bounds]],geom(outer),geom(inner)]);
  });

  register("a tiny viewport obtains the existing positive minimum perimeter dimensions",()=>{
    const r=drive({ambient:"missing",emblem:"missing",dimensions:[45,60]});
    assertActive(r);
    a.deepEqual(r.paths[0].shape,geom([14,14,80,80,6.4]));
  });

  register("Game without visiting Home still makes no Home calls",()=>{
    const r=drive({ambient:"missing",emblem:"missing",first:"game"});
    a.equal(r.error,null);
    a.deepEqual(r.paths,[]);
    a.deepEqual(r.stages,["game","game"]);
    a.equal(r.next,1);
  });

  register("native exceptions are not hidden or retried into fallback path mutations",()=>{
    const r=drive({ambient:"throw"});
    a.equal(r.error,"native failure deliberately injected");
    a.deepEqual(r.paths,[]);
    a.equal(r.next,0);
  });
}

suite(test, assert, source);
