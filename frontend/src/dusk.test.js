import test from 'node:test';
import assert from 'node:assert/strict';
import {projectDusk,duskLayout} from './dusk.js';
const S=4253/1536;
function render(group,pts,sign,t){
  const restX=pts.map(([x])=>1024+(x-470)*S),restY=pts.map(([,y])=>y*S);
  const layer={group,grid:{restX,restY,vertexCount:pts.length},meshOut:[],display:{shader:{uniforms:{}}}};
  const params={ParamAngleX:30*sign,ParamAngleZ:30*sign,ParamAngleY:-30*sign,
    ParamBodyAngleX:10*sign,ParamBreath:.5+sign*.5,ParamMouthOpenY:1};
  projectDusk(layer,{params,springs:{hairBackSpring:{x:sign}}},{elapsedSec:t},0);
  return pts.map((_,i)=>[(layer.meshOut[2*i]-restX[i])/S,(layer.meshOut[2*i+1]-restY[i])/S]);
}
test('Dusk anchors shoes, wrist and bow under extreme inputs',()=>{
  for(const k of [-1,0,1]) for(let t=0;t<12;t+=.25){
    const [heel,toe,bow,hand,cuff,palm]=render('duskBody',[[414,1430],[505,1510],[469,330],[459,359],[660,762],[685,855]],k,t);
    assert.deepEqual(heel,[0,0]);assert.deepEqual(toe,[0,0]);
    assert.ok(Math.hypot(hand[0]-bow[0],hand[1]-bow[1])<.15);
    assert.ok(Math.hypot(cuff[0]-palm[0],cuff[1]-palm[1])<2);
    assert.ok(Math.abs(palm[0])<7);
  }
});
test('Dusk mesh joins stay welded',()=>{
  for(const k of [-1,1]){
    const seam=[[366,928],[479,928],[519,928]];
    assert.deepEqual(render('duskBody',seam,k,2),render('duskLegs',seam,k,2));
    const hair=[[440,72],[344,160],[547,160]];
    assert.deepEqual(render('duskBody',hair,k,2),render('duskHead',hair,k,2));
  }
});
test('Dusk fits the full silhouette and frames head plus bow in portrait',()=>{
  for(const [w,h] of [[360,640],[730,667],[1920,1080]]){
    const full=duskLayout(w,h,false),half=duskLayout(w,h,true);
    assert.ok(full.scale*S*1536<h && full.scale*S*840<w);
    assert.ok(half.posY+half.scale*S*490<h && half.posY>0);
  }
});

test('Dusk passes separate eyelids and limits gaze and reduces mouth opening only',()=>{
  const uniforms={};
  const layer={group:'duskHead',grid:{vertexCount:0},display:{shader:{uniforms}}};
  const params={ParamEyeLOpen:0,ParamEyeROpen:.93,ParamEyeBallX:1.4,ParamEyeBallY:-1.5,
    ParamMouthOpenY:.52,ParamMouthForm:-.12};
  projectDusk(layer,{params,springs:{}},{elapsedSec:3},.22);
  assert.deepEqual(uniforms.eyes,[0,.93,1,-1]);
  assert.deepEqual(uniforms.lips,[.52*.8,-.12,.22]);
  for(const [input,expected] of [[0,0],[1,.8],[1.3,.8]]){
    params.ParamMouthOpenY=input;
    projectDusk(layer,{params,springs:{}},{elapsedSec:3},.22);
    assert.deepEqual(uniforms.lips,[expected,-.12,.22]);
  }
});
test('Dusk listens and looks back without shifting the arm or opening the mouth',()=>{
 const rig={params:{ParamAngleX:0},springs:{}}, uniforms={};
 const layer={group:'duskHead',grid:{vertexCount:0},display:{shader:{uniforms}}};
 projectDusk(layer,rig,{elapsedSec:0,listen:{blend:1}},0);
 assert.ok(uniforms.eyes[2]>0 && uniforms.eyes[3]<0);
 assert.equal(uniforms.lips[0],0);
 projectDusk(layer,rig,{elapsedSec:.1},0);
 assert.deepEqual(uniforms.eyes,[1,1,0,0]);
});
test('Dusk hair trails a turn, then settles, at different frame rates',()=>{
 function probe(hz){
  const rig={params:{},springs:{}};
  const layer={group:'duskBody',grid:{vertexCount:1,restX:[1024+300*S],restY:[525*S]},meshOut:[]};
  projectDusk(layer,rig,{elapsedSec:0},0);
  rig.params.ParamAngleX=9;
  for(let i=1;i<=hz/2;i++)projectDusk(layer,rig,{elapsedSec:i/hz},0);
  const x=layer.meshOut[0];
  projectDusk(layer,rig,{elapsedSec:.5},0);
  assert.equal(x,layer.meshOut[0]);
  const reset={params:{ParamAngleX:9},springs:{}};
  projectDusk(layer,reset,{elapsedSec:.5},0);
  return (layer.meshOut[0]-x)/S;
 }
 const a=probe(24),b=probe(60);
 assert.ok(a>1 && a<10 && Math.abs(a-b)<.4);
});
