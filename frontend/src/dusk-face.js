// Registration of the approved 1254px cel close-up to the 1024 × 1536 body.
// Material coordinates are in the original portrait, never screen pixels.
export const ax=x=>455.5+(x-639)/3.3, ay=y=>283.6+(y-1004)/3.31;
const transform=g=>{g.translate(ax(0),ay(0));g.scale(1/3.3,1/3.31)};
const headShape='M361 365 Q630 274 917 365 L905 808 L895 867 L851 867 Q814 938 655 1003 Q643 1009 629 1002 Q470 939 429 867 L379 867 L370 812Z';
const socket='M-89 6 L-81 -55 L86 -55 L95 -26 L106 -23 L106 -15 L85 12 Q51 44 0 40 Q-66 41 -89 6Z';
// Let the two rest textures meet inside the solid shadow below the headband.
// Fade only the top of the registered plate, well above the hairline.
function softenRoot(g){
  g.save();
  const fade=g.createLinearGradient(0,345,0,493);
  fade.addColorStop(0,'#000');fade.addColorStop(1,'#0000');
  g.globalCompositeOperation='destination-out';g.fillStyle=fade;
  g.fillRect(330,280,620,215);g.restore();
}

// The same native registration is used by the build-time rest pose and the
// live high resolution head. Neither requires resizing the full portrait.
export function drawRestFace(ctx,portrait){
  const local=document.createElement('canvas');local.width=1254;local.height=1254;
  const g=local.getContext('2d');g.drawImage(portrait,0,0);softenRoot(g);
  ctx.save();transform(ctx);
  ctx.clip(new Path2D('M361 365 Q630 274 917 365 L905 808 L895 862 L760 946 L739 1000 L734 1030 L677 1054 L647 1099 L617 1053 L552 1034 L546 971 L525 945 L379 866 L370 812Z'));
  ctx.imageSmoothingQuality='high';ctx.drawImage(local,0,0);ctx.restore();
}
export function mountPortrait04(art,base,add){
  if(art?.width!==1254 || art.height!==1254)throw Error('Unexpected cel face dimensions');
  // Each cropped mesh keeps the density of the master, at 3.3x the body.
  function layer(id,rect,step,draw,fx=0){
    const [x,y,w,h]=rect;
    add(id,[ax(x),ay(y),w/3.3,h/3.31],step,draw,fx,rect);
  }
  const skin='#f5e7e4', eyeRect=[-112,-62,224,120];
  const eyes=[[-1,493,720],[1,784,719]];
  const ink='#392338';
  function eyeShape(g,side,cx,cy){
    g.translate(cx,cy);g.scale(side,1);
  }
  function skinMask(g){
    g.fillStyle=skin;
    g.fill(new Path2D(socket));
    // With the lid shut the fringe still occludes the skin above the canthus.
  }
  const facePath=new Path2D(headShape);
  // A backing behind the jaw and at the temples prevents the source
  // silhouette showing through when the head rolls away from the neck.
  base.save();transform(base);base.clip(facePath);
  base.fillStyle='#2c2134';base.fillRect(350,541,574,475);
  base.fillStyle='#e2cbc9';base.fillRect(551,942,184,76);
  base.restore();
  // The central bang and both eyebrow strips have their own deformers.
  const bang='M593 452 L694 465 Q703 584 655 739 Q611 632 593 452Z';
  const cropped=(g,path)=>{g.clip(new Path2D(path));g.drawImage(art,0,0)};
  layer('Fringe_C',[582,436,124,313],3,g=>cropped(g,bang));
  for(const [side,cx,cy] of eyes){
    const left=side<0,tag=left?'_L':'_R';
    const bx=left?381:688;
    layer('Brow'+tag,[bx,612,209,56],2,g=>{
      g.drawImage(art,0,0);
    });
    const box=[cx+eyeRect[0],cy+eyeRect[1],eyeRect[2],eyeRect[3]];
    function eye(id,part,fn){
      layer(id+tag,box,2,g=>{eyeShape(g,side,cx,cy);fn(g)},side*part);
    }
    // Eyelid and iris are clipped in the shader against the same two curves.
    eye('Crease',4,g=>{
      g.fillStyle='#654557';
      g.fill(new Path2D('M-73 -24 Q-45 -45 25 -43 Q-46 -51 -73 -24Z'));
    });
    eye('Lash',3,g=>{
      g.fillStyle=ink;
      g.fill(new Path2D('M-78 2 Q-18 -35 80 -14 L65 8 Q78 -6 111 -20 Q-6 -54 -72 -13 L-56 -16Z'));
    });
    eye('Glint',7,g=>{
      g.scale(side,1);g.fillStyle='#fffbff';
      g.beginPath();g.arc(left?-35:-32,-7,5.25,0,2*Math.PI);g.fill();
    });
    eye('Iris',2,g=>{
      // Preserve the original etched violet texture, pupil and light arc.
      // Extend the covered upper sector to accommodate downward glances.
      g.clip(new Path2D('M-48 -42 L-48 -9 Q-47 15 -27 27 Q-3 35 27 27 Q50 12 50 -19 L50 -42Z'));
      g.fillStyle='#332139';g.fillRect(-52,-46,104,84);
      g.scale(side,1);
      g.save();g.beginPath();g.arc(left?-35:-32,-7,7,0,2*Math.PI);g.clip();
      g.drawImage(art,-cx-13,-cy);g.restore();
      const hole=new Path2D();
      hole.rect(-56,-21,112,51);
      hole.moveTo((left?-35:-32)+6.2,-7);hole.arc(left?-35:-32,-7,6.2,0,2*Math.PI);
      g.clip(hole,'evenodd');
      g.drawImage(art,-cx,-cy);
    });
    eye('White',1,g=>{g.fillStyle='#faf8fa';g.fillRect(-98,-38,199,87)});
    eye('LidBase',6,g=>{
      skinMask(g);
      // Keep the points of the bangs in front when the crease disappears.
      const tips=left?
        'M384 660 L406 660 L399 691 L391 665 L388 706 L383 707Z M418 660 L428 660 L426 687Z M452 660 L471 660 L463 686Z M528 660 L539 660 L539 687Z':
        'M704 660 L720 660 L706 698Z M789 660 L803 660 L797 681Z M844 660 L863 660 L854 689Z M874 660 L897 660 L895 708 L889 699 L889 681 L882 696Z';
      g.scale(side,1);g.translate(-cx,-cy);
      g.clip(new Path2D(tips));g.drawImage(art,0,0);
    });
  }
  layer('Nose',[628,819,24,32],3,g=>g.drawImage(art,0,0));
  layer('Lip',[589,875,104,66],2,g=>{
    g.clip(new Path2D('M613 893 H671 V906 H613Z'));
    g.drawImage(art,0,0);
  },5);
  layer('Face',[354,300,568,714],3,g=>{
    g.clip(facePath);g.drawImage(art,0,0);softenRoot(g);
    g.fillStyle=skin;g.fillRect(624,819,31,32);g.fillRect(612,893,60,16);
    for(const [side,x,y] of eyes){
      g.save();eyeShape(g,side,x,y);skinMask(g);g.restore();
    }
    // Upper lash tips are outside the socket, just inside the temple.
    g.fillStyle=skin;
    g.fill(new Path2D('M387 697 L407 697 L404 710 L387 704Z M868 697 L890 697 L890 704 L874 710Z'));
    // Keep a skin backing under the moving tip, including the tip's shadow.
    g.fillStyle='#efdcda';g.fill(new Path2D('M621 642 Q650 661 687 642 L656 747Z'));
  });
  // At the collar the atlas changes from ~3.3 samples per body pixel to one.
  // Carry the inked neckline past the seam, then fade into the jacket.
  layer('Neckline',[504,944,272,200],3,g=>{
    g.clip(new Path2D('M552 964 L641 999 L735 962 L735 1001 L768 1008 L759 1106 L690 1124 L603 1124 L523 1107 L512 1008 L552 1001Z'));
    g.drawImage(art,0,0);
    g.fillStyle='#e3cbc9';g.fill(new Path2D('M546 948 H738 V975 Q648 1034 546 977Z'));
    const fade=g.createLinearGradient(0,1074,0,1106);
    fade.addColorStop(0,'#0000');fade.addColorStop(1,'#000');
    g.globalCompositeOperation='destination-out';g.fillStyle=fade;g.fillRect(504,1074,275,70);
  });
}
// FX coordinates use the full resolution master. Keeping eyelids independent
// of iris translation is essential for partial blinks and diagonal gaze.
export const faceFragment=`
precision highp float;
varying vec2 uv;
uniform sampler2D uSampler;
uniform vec4 eyes,box;
uniform vec3 lips;
uniform float fx;
vec4 ink(vec2 q){return texture2D(uSampler,(q-box.xy)/box.zw);}
void main(){
 vec2 p=box.xy+uv*box.zw;
 vec4 col=ink(p);
 if(fx==5.){
   float op=clamp(lips.x,0.,.8);
   float form=clamp(lips.y,-1.,1.);
   float width=clamp(lips.z,-1.,1.);
   float x=(p.x-641.5)/(24.5+6.8*width+op*4.);
   float a=max(0.,1.-x*x);
   float y=p.y-897.55-(2.0-5.1*form)*x*x;
   float hi=-(1.15+op*5.6)*pow(a,.82);
   float lo=(1.2+op*20.5)*pow(a,.84);
   float inside=smoothstep(hi-1.,hi+1.,y)*(1.-smoothstep(lo-1.,lo+1.,y))
       *(1.-smoothstep(.88,1.04,abs(x)));
   vec3 depth=mix(vec3(.29,.115,.187),vec3(.55,.238,.32),smoothstep(hi,lo,y));
   vec3 lip=mix(depth,vec3(.77,.392,.444),smoothstep(lo*.46+2.*abs(x)-.8,lo*.46+2.*abs(x)+.8,y)*smoothstep(.05,.42,op));
   lip=mix(vec3(.17,.11,.17),lip,smoothstep(.03,.25,op));
   col=mix(col,vec4(lip*inside,inside),smoothstep(.0,.095,op+.46*abs(form)));
 }else if(abs(fx)!=6.){
   float side=sign(fx),part=abs(fx);
   vec2 centre=side<0.?vec2(493.,720.):vec2(784.,719.);
   float x=(p.x-centre.x)*side,y=p.y-centre.y;
   float u=x/78.;
   float open=clamp(side<0.?eyes.x:eyes.y,0.,1.);
   float shut=1.-smoothstep(.045,.992,open);
   shut+=max(0.,-eyes.w)*.055*(1.-shut);
   float top=-21.5+14.6*u*u-7.15*u;
   float lower=30.5-37.4*u*u-7.15*u;
   float closed=14.6-21.5*u*u-7.15*u;
   float lid=mix(top,closed,shut);
   float bottom=mix(lower,closed,smoothstep(.34,1.,shut));
   float mask=smoothstep(lid-2.,lid+.2,y)*(1.-smoothstep(bottom-1.,bottom+1.,y))
             *(1.-smoothstep(.79,.985,shut))*(1.-smoothstep(.965,1.015,abs(u)));
   if(part<=2. || part==7.){
     if(part!=1.)col=ink(p-vec2(17.8*eyes.z,-6.8*eyes.w));
     col*=mask;
     float ao=smoothstep(lid+.5,lid+9.,y);
     col.rgb*=part==1.?(.85+.15*ao):(.91+.09*ao);
   }else if(part==3.){
     float r=y-lid;
     float v=top+r/(1.-.58*shut);
     vec4 src=ink(vec2(p.x,centre.y+clamp(v,-54.,42.)));
     float fade=smoothstep(-1.03,-.72,u)*(1.-smoothstep(.84,1.1,u));
     float foot=fade*smoothstep(-8.,-4.,r)*(1.-smoothstep(.1,1.6,r));
     src+=(1.-src.a)*vec4(vec3(.22,.138,.216)*foot,foot);
     float weight=1.86+.58*smoothstep(-.75,.8,u);
     float line=fade*(1.-smoothstep(.42*weight,weight+1.,abs(r)));
     col=mix(src,vec4(vec3(.21,.13,.20)*line,line),smoothstep(.35,.95,shut));
   }else{
     col=ink(p-vec2(0.,shut*5.))*(1.-smoothstep(.04,.56,shut));
   }
 }
 gl_FragColor=col;
}`;
