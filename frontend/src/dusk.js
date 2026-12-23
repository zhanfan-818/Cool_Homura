import * as PIXI from 'pixi.js';
import {mountPortrait04,faceFragment} from './dusk-face.js';

const S = 4253 / 1536;
const X = x => 1024 + (x - 470) * S;
export function duskLayout(w,h,portrait) {
  const fit = portrait ? Math.min(w*.97/505,h*.94/552) : Math.min(w*.95/872,h*.94/1536);
  return {scale:fit/S,pivotX:X(portrait?455:574),pivotY:portrait?0:768*S,
    posX:w/2,posY:portrait?h*.034:h/2};
}

// Geometry is in native artwork pixels. The same masked rest textures feed
// the web meshes and the PSD writer. Screen-left / screen-right are L / R.
const materials=new WeakMap();

duskParts.assets=['dusk-cel04.png','dusk-face04.png'];
export function duskParts([texture,portrait]){
  const art=texture?.baseTexture.resource.source;
  if(art?.width!==1024 || art.height!==1536)throw Error('Unexpected Dusk canvas');
  const canvas=(w,h)=>{
    const c=document.createElement('canvas'); c.width=w;c.height=h; return c;
  };
  const stack=[], rest=canvas(1024,1536), base=rest.getContext('2d');
  base.drawImage(art,0,0);
  function sheet(id,box,step,draw,fx=0,uv=box){
    const [x,y,w,h]=box,c=canvas(uv[2],uv[3]),g=c.getContext('2d');
    g.translate(-uv[0],-uv[1]);draw(g);
    const tex=PIXI.Texture.from(c);
    // The native facial layers can be several times bigger than a pixel on
    // screen. Ask WebGL 2 for mipmaps to keep small full-body views stable.
    tex.baseTexture.setStyle(PIXI.SCALE_MODES.LINEAR,PIXI.MIPMAP_MODES.ON);
    materials.set(tex,{box:uv,fx});
    const part={id,group:fx?'duskHead':'dusk'+id,texture:tex,x:X(x),y:y*S,
      width:w*S,height:h*S,pivot_x:1024,pivot_y:2048,z_order:200-stack.length,
      segments:{segsX:Math.ceil(w/step),segsY:Math.ceil(h/step)}};
    stack.push(part);
    return part;
  }
  // Remove foreground from the remaining stack in drawing order. The narrow
  // overlap belongs to a welded edge. Moving edges have an occluded backing.
  function cut(id,box,d,step=10,back=null,overlap=2.35){
    const path=new Path2D(d);
    const layer=sheet(id,box,step,g=>{g.clip(path);g.drawImage(rest,0,0)});
    const [x,y,w,h]=box;
    const mask=canvas(w,h),g=mask.getContext('2d');
    g.translate(-x,-y);g.fill(path);
    if(overlap){g.globalCompositeOperation='destination-out';g.lineWidth=2*overlap;g.stroke(path)}
    if(back && (id==='Face'||id.startsWith('Lock')||id==='Fringe_C')){
      // Feather the hairline at the root without thinning the jaw backing.
      g.globalCompositeOperation='destination-out';g.lineWidth=5;
      g.strokeStyle=gradient(g,115,180,['#000','#0000']);g.stroke(path);
    }
    if(!back){base.save();base.globalCompositeOperation='destination-out';base.drawImage(mask,x,y);base.restore();}
    if(back){
      g.globalCompositeOperation='source-in';
      if(typeof back==='function')back(g);
      else {g.fillStyle=back;g.fillRect(x,y,w,h)}
      base.drawImage(mask,x,y);
    }
    return layer;
  }
  const gradient=(g,y0,y1,colors)=>{
    const fill=g.createLinearGradient(0,y0,0,y1);
    colors.forEach((v,i)=>fill.addColorStop(i/(colors.length-1),v));
    return fill;
  };
  // Front locks sit above the bow. They bend from the temple, clear of
  // the eyelids, and settle individually after a turn.
  cut('Lock_L',[349,104,63,265],'M356 112 Q346 271 386 335 Q397 355 407 361 Q372 316 380 153 L383 112Z',5,'#302638',.18);
  cut('Lock_R',[508,102,53,266],'M537 108 Q532 129 530 193 Q536 310 513 363 Q551 332 554 161 L553 108Z',5,'#302638',.18);
  mountPortrait04(portrait?.baseTexture.resource.source,base,sheet);
  cut('Neck',[414,260,87,69],'M429 264 L484 264 L484 281 L495 285 L495 306 L466 327 L419 305 L418 284 L429 282Z',5,'#2a2236');
  // Raised hand and sleeve touch the bow and form a single three-joint chain.
  // The downward and raised sleeves are cut from the same design. The raised
  // cuff curves around the glove, then hangs down across the vest. Its hem
  // and diamond stay on a continuous fabric panel all the way to the elbow.
  cut('Glove_L',[380,331,111,114],'M394 409 L424 363 Q432 352 449 344 L473 334 Q483 337 470 345 L446 362 L482 345 Q490 346 479 356 Q487 359 475 369 Q482 370 474 378 L445 406 L419 429 Q404 411 394 409Z',5,'#3a273e',.3);
  cut('Wrist_L',[379,402,51,47],'M384 420 L394 409 Q408 411 420 430 L423 444 Q406 424 384 420Z',4);
  cut('Sleeve_L',[279,412,174,245],'M384 420 Q406 424 423 444 C447 503 448 592 439 650 Q364 620 308 583 Q295 575 287 535 Q285 514 307 505 Q345 499 384 420Z',6);
  cut('UpperArm_L',[281,319,127,230],'M287 535 Q295 505 306 468 L318 437 L318 418 Q287 393 312 373 L332 333 L353 326 L398 410 L384 420 Q345 499 307 505Z',7);
  cut('Bow_Knot',[446,316,36,35],'M451 324 L474 321 L478 343 L456 346Z',4,'#39253d');
  cut('Bow_L',[380,311,84,78],'M383 321 Q408 313 452 325 L458 347 L399 381Z',6,'#312337');
  cut('Bow_R',[468,313,79,76],'M473 325 Q513 313 543 327 L531 381 L476 351Z',6,'#322538');
  cut('Ribbon_L',[414,351,56,145],'M422 472 L449 368 L464 358 L455 486 Q431 468 422 472Z',5,'#30253a',.06);
  cut('Ribbon_R',[470,343,73,152],'M474 349 L489 360 Q530 422 536 476 Q525 470 505 487 Q500 396 474 349Z',5,'#31263a',.06);
  cut('Pendant',[461,482,36,48],'M467 505 L479 487 L491 505 L479 524Z',4,'#30283d');
  cut('Braid_L',[418,508,64,256],'M473 513 L480 521 L439 757 L423 746Z',7);
  cut('Braid_R',[475,508,60,252],'M479 519 L486 512 L529 750 L510 740Z',7);
  // No panel can project below this curved hem. At the wrist the glove
  // and cuff share the sleeve motion. Finger flex starts below the hem.
  cut('Glove_R',[636,744,81,181],'M645 758 Q656 751 675 750 L690 775 Q695 806 709 841 L703 882 L686 919 L670 922 L670 908 L653 915 L652 883 L665 873 L654 793Z',4);
  cut('Cuff_R',[620,727,143,74],'M628 765 Q660 715 754 765 L755 777 Q728 807 641 789Z',5);
  cut('Sleeve_R',[519,418,244,366],'M534 453 L580 432 L585 503 L606 560 L630 604 L709 669 Q747 729 755 775 Q659 719 631 768 L546 583 L526 538Z',8);
  cut('UpperArm_R',[538,329,69,143],'M553 336 Q579 337 583 374 L603 430 L545 465Z',7);
  cut('Jacket',[279,300,339,486],'M348 329 L412 306 L493 302 L557 337 L534 543 L614 717 L580 685 L568 785 L477 639 L389 784 L364 686 L284 719 L366 611 L393 492Z',10);
  cut('Pleat_L',[215,670,190,166],'M221 783 L285 712 L367 677 L397 782 L379 829 L257 818Z',8);
  cut('Pleat_R',[527,666,139,185],'M533 738 L581 671 L664 825 L590 844Z',8);
  cut('Skirt',[331,602,278,259],'M336 797 L408 648 L478 611 L541 699 L604 835 L474 853 L366 832Z',9);
  cut('Petticoat',[226,782,443,117],'M228 816 L274 788 L486 807 L641 785 L665 853 Q547 923 279 863Z',8);
  cut('LegFront',[325,832,235,704],'M330 843 L459 850 L475 1017 L469 1068 Q490 1309 549 1471 L559 1536 H473 L469 1412 Q414 1234 390 1149 L402 1048Z',13);
  cut('LegBack',[327,823,264,713],'M330 835 H571 V1536 H330Z',14);
  // The three windward bundles are separated along gaps and dark folds.
  // The outside of a free tip has no duplicate silhouette on the back mesh.
  cut('Wisp_R',[555,140,443,518],'M560 148 Q607 189 750 250 L992 333 L995 646 L943 640 Q987 569 884 499 Q727 408 582 309Z',8,null,2.22);
  cut('Flow_R',[548,256,425,497],'M554 264 Q637 381 955 466 L967 736 L894 723 Q864 559 719 488 Q623 418 554 264Z',9,null,2.25);
  cut('Tip_R',[598,450,370,390],'M604 456 Q815 484 951 635 L915 832 L762 828 L743 751 Q775 688 604 456Z',9,null,2.22);
  cut('Wisp_L',[122,178,238,487],'M346 182 Q315 388 256 478 Q213 576 243 655 H126 L152 388Z',7,null,1.98);
  cut('Flow_L',[159,315,210,367],'M352 320 L328 525 L252 667 L165 659 L185 474Z',8,null,2.11);
  cut('Crown',[278,0,390,294],'M298 275 L280 0 H666 L622 211 Q492 275 298 275Z',9);
  sheet('BackHair',[46,0,970,942],10,g=>g.drawImage(rest,0,0));
  return stack.reverse();
}
const clamp=(x,m=1)=>Math.min(m,Math.max(-m,x));
function smooth(a,b,x){
  const k=Math.max(0,Math.min(1,(x-a)/(b-a)));
  return k*k*(3-2*k);
}

// Shared per-rig state. Multiple mesh uploads at one timestamp advance once.
const reactions = new WeakMap();
function response(rig,state,mouth) {
  const p=rig.params,t=state.elapsedSec;
  let m=reactions.get(rig);
  if(!m || t<m.time || t-m.time>.45){
    m={time:t,voice:0,lastVoice:-10,onset:-10,
       trailing:p.ParamAngleX||0,slow:p.ParamAngleX||0,tilt:p.ParamAngleZ||0};
    reactions.set(rig,m);
  }
  const dt=t-m.time;
  if(dt>0){
    const follow=(x,y,tau)=>x+(y-x)*(-Math.expm1(-dt/tau));
    m.time=t;
    const active=mouth>.105||(state.talkBlend||0)>.35;
    if(active){
      if(t-m.lastVoice>.55 && t-m.onset>1.65) m.onset=t;
      m.lastVoice=t;
    }
    m.voice=follow(m.voice,active?1:0,active ? .105 : .32);
    m.trailing=follow(m.trailing,p.ParamAngleX||0,.115);
    m.slow=follow(m.slow,m.trailing,.255);
    m.tip=follow(m.tip??m.slow,m.slow,.152);
    m.tilt=follow(m.tilt,p.ParamAngleZ||0,.155);
  }
  const listen=state.listen?.blend||0,think=state.thinkBlend||0;
  const pulse=(x,w)=>Math.exp(-((x/w)**2));
  const age=t-m.onset;
  const accent=(pulse(age-.24,.125)-.31*pulse(age-.51,.15))*(state.gesture?.type==='nod'?0:1);
  const turn=clamp(((p.ParamAngleX||0)-m.trailing)/5);
  const trail=clamp((m.slow-(p.ParamAngleX||0))/9);
  const lift=clamp((m.tilt-(p.ParamAngleZ||0))/4);
  const focus=listen*(1-think);
  const idle=(1-focus)*(1-think)*(1-m.voice);
  const pause=t%10.65;
  const glance=idle*(smooth(3.91,4.06,pause)-smooth(4.50,4.78,pause))*
    (1-smooth(.12,.53,Math.abs(p.ParamEyeBallX||0)));
  const gazeX=clamp((p.ParamEyeBallX||0)*1.14+.16*focus+.095*turn-.24*glance);
  const gazeY=clamp((p.ParamEyeBallY||0)*1.17-.26*focus-.15*glance+.15*think);
  const brow=.11*focus+.14*accent-.035*think+.035*m.voice;
  const tipLag=clamp(.52*trail+.48*((m.tip??m.slow)-(p.ParamAngleX||0))/10);
  return {tipLag,gazeX,gazeY,brow,accent,focus,think,trail,lift,turn,glance,voice:m.voice};
}

// Joint weights are evaluated in the new pose. Weld sleeve to wrist and
// rest the raised fingers on the bow. Hair and skirt lag independently.
export function projectDusk(layer,rig,state,width) {
  const {grid,meshOut,group}=layer, p=rig.params, t=state.elapsedSec;
  const head=group==='duskHead';
  const mouthOpen=.8*Math.max(0,clamp(p.ParamMouthOpenY||0));
  const r=response(rig,state,mouthOpen);
  if(head){
    const u=layer.display.shader.uniforms;
    u.eyes=[p.ParamEyeLOpen??1,p.ParamEyeROpen??1,r.gazeX,r.gazeY];
    u.lips=[mouthOpen,p.ParamMouthForm||0,width||0];
  }
  const yaw=clamp((p.ParamAngleX||0)/13.5+.16*r.focus-.075*r.glance), pitch=clamp((p.ParamAngleY||0)/13-.44*r.accent-.18*r.focus+.09*r.think);
  const roll=clamp((p.ParamAngleZ||0)/12+.33*r.focus-.28*r.think-.05*r.accent)*-.092;
  const breath=clamp(((p.ParamBreath??.5)-.5)*2);
  const lean=clamp((p.ParamBodyAngleX||0)/6)*6+Math.sin(t*1.29)*1.45;
  const lag=clamp(r.trail+.32*r.lift+18*(rig.springs.hairBackSpring?.x||0)+.75*(p.ParamHairBack||0));
  const fringeLag=2.1*r.trail+1.2*r.lift+1.8*(p.ParamHairFront||0);
  const id=layer.id||'';
  const front=id==='Fringe_C', lockL=id==='Lock_L',lockR=id==='Lock_R';
  const hairTip=id==='Tip_R',fineL=id==='Wisp_L',fineR=id==='Wisp_R';
  const bow=id==='Ribbon_L'||id==='Ribbon_R',glove=id==='Glove_R';
  const brow=id==='Brow_L'||id==='Brow_R';
  const axis=id.endsWith('_L')?-1:1;
  const eyebrow=(axis<0?p.ParamBrowLY:p.ParamBrowRY)||0;
  const slope=(axis<0?p.ParamBrowLAngle:p.ParamBrowRAngle)||0;
  const tipLag=r.tipLag;
  const curl=clamp(.65*lag+.35*tipLag+.2*(p.ParamHairSide||0));
  const node=state.gesture?.type;
  const gesture=node==='nod'?0:r.accent;
  for(let i=0;i<grid.vertexCount;i++){
    const x=(grid.restX[i]-1024)/S+470,y=grid.restY[i]/S;
    const dx=x-455,side=Math.abs(dx);
    const chest=1-smooth(410,790,y), planted=1-smooth(850,1370,y);
    let mx=lean*(.32+.68*chest)*planted, my=-2.45*breath*chest;
    const lock=1-smooth(166,320,y);
    const face=(1-smooth(55,89,side))*smooth(106,174,y);
    const neck=(head||id==='Face'||id==='Fringe_C'||brow||id==='Nose'||id.startsWith('LidBase')) ? Math.max(lock,(1-smooth(58,105,side))*.83) : lock;
    mx+=neck*(yaw*5.65-roll*(y-262));
    my+=neck*(roll*clamp(dx,133)-pitch*5.4);
    if(head||id==='Face'||id==='Fringe_C'||brow||id==='Nose'||id.startsWith('LidBase')){
      mx+=face*yaw*(6.7-1.9*side/90);
      my+=face*(-pitch*4.15+smooth(248,282,y)*mouthOpen*1.6);
    }
    // Independent fringe tips and the loose ends below the ribbon knot.
    const fringe=Math.exp(-((dx/31)**2)-(((y-172)/31)**2));
    mx+=fringe*(1.03*Math.sin(t*1.93)+fringeLag);
    const ribbon=smooth(384,471,y)*(1-smooth(484,523,y))*(1-smooth(11,32,Math.abs(Math.abs(x-479)-38)));
    mx+=ribbon*(1.19*Math.sin(t*1.85-.011*y)+r.trail*1.75+.65*r.accent);
    const right=x>455;
    const hair=smooth(right?135:146,right?238:215,side)
      *smooth(172,535,y)*(1-smooth(right?533:402,right?844:646,y-.68*Math.max(0,side-205)));
    const loose=hair*(1-smooth(506,704,y)*(1-smooth(241,325,side)));
    const wave=t*1.71-.006*y-.004*side;
    mx+=loose*(7*Math.sin(wave)+3*Math.sin(wave*1.67)+lag*(right?11:6));
    mx+=loose*1.55*Math.sin(t*1.47-.007*y+.009*side);
    my+=loose*(right?6:3)*Math.cos(wave*.86)+loose*(right?5:-3)*r.lift;
    const sleeve=smooth(78,175,dx)*smooth(435,805,y)*(1-smooth(912,927,y));
    mx+=sleeve*(2.15*Math.sin(1.58*t-.003*y)+.9*breath);
    my+=sleeve*.92*Math.cos(t*1.58-2);
    const fingers=smooth(810,904,y)*(1-smooth(915,927,y))*smooth(184,222,dx);
    mx+=fingers*.91*Math.sin(1.58*t-3.06);
    const elbow=smooth(53,157,-dx)*smooth(356,510,y)*(1-smooth(610,742,y));
    mx-=elbow*1.25*breath;
    my-=elbow*.74*breath;
    const hem=smooth(610,834,y)*(1-smooth(863,925,y))*(1-smooth(112,194,side));
    mx+=hem*1.76*Math.sin(t*1.7-.009*x);
    my+=hem*.85*Math.cos(t*1.7-.009*x);
    // Keep the projection common across seam vertices. Only free tips
    // receive extra acceleration, attenuated away from the shared root.
    if(front){
      const a=smooth(157,202,y);
      mx+=a*(1.88*curl+.54*Math.sin(1.93*t)+.45*r.turn);
      my+=a*(.31*breath+.41*r.lift);
    }
    if(lockL||lockR){
      const a=smooth(209,360,y),s=lockL?-1:1;
      mx+=a*(2.38*curl+1.26*Math.sin(1.72*t-.0066*y+s*.56)+.92*r.turn);
      my+=a*(1.2*r.lift+s*.74*curl+.42*breath);
    }
    if(fineR||fineL||hairTip||id==='Flow_R'||id==='Flow_L'){
      const free=fineL?smooth(501,618,y)*(1-smooth(207,228,x)):
        fineR?smooth(724,894,x)*smooth(272,377,y)*(1-smooth(396,451,y)):
        hairTip?smooth(710,806,y)*smooth(770,821,x):
        id==='Flow_R'?smooth(906,940,x)*smooth(572,673,y):smooth(512,615,y)*(1-smooth(221,239,x));
      const phase=hairTip?1.7:fineR?.21:fineL?-1.3:.95;
      const wind=Math.sin(1.47*t+phase-y*.004);
      mx+=free*(3.6*wind+4.9*tipLag);
      my+=free*((fineR?-1:1)*2.4*Math.cos(1.38*t+phase)+1.95*r.lift);
    }
    if(bow){
      const a=smooth(393,483,y);
      mx+=a*axis*(.81*Math.sin(1.96*t+axis*.67)+.52*r.voice+.37*breath);
      my+=a*(.47*Math.cos(2.38*t-axis*.25)+.77*gesture);
    }
    if(id==='Pendant'){
      const a=smooth(487,523,y);
      mx+=a*(.45*curl+.35*breath);
    }
    if(glove){
      const flex=smooth(788,915,y);
      const amount=.46*Math.sin(1.58*t-3.68)+.39*r.focus-.27*r.voice;
      mx+=flex*amount;my+=flex*.3*Math.cos(t*1.58-3.68);
    }
    if(brow){
      const a=(x-(axis<0?410:499))*axis/28;
      my+=clamp(-2.1*(eyebrow+r.brow)+slope*a*1.15,1.25)*(1-smooth(.64,1.04,Math.abs(a)))
         *(1-smooth(3,7.3,Math.abs(y-175)));
    }
    if(id==='Nose')mx+=.51*yaw;
    meshOut[i*2]=grid.restX[i]+mx*S;
    meshOut[i*2+1]=grid.restY[i]+my*S;
  }
}
const vertex = `
attribute vec2 aVertexPosition;
attribute vec2 aTextureCoord;
uniform mat3 projectionMatrix, translationMatrix;
varying vec2 uv;
void main(){
 uv=aTextureCoord;
 gl_Position=vec4((projectionMatrix*translationMatrix*vec3(aVertexPosition,1.)).xy,0.,1.);
}`;
export function duskShader(texture){
  const {box,fx}=materials.get(texture);
  return PIXI.Shader.from(vertex,faceFragment,{uSampler:texture,eyes:[1,1,0,0],box,fx,
    translationMatrix:new PIXI.Matrix().toArray(true),lips:[0,0,0]});
}