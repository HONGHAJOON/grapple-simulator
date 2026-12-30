import * as T from 'three';
import {beam,box,group,mat} from './primitives';
import {D,basePallet,courseLines,drum,insideCourse,laneX,parkingLine,reverseLine,routes,startLine} from './forkliftCourse';
import type {Point} from './forkliftCourse';

const clamp=T.MathUtils.clamp;
const deg=T.MathUtils.degToRad;

// Vehicle, measured in metres from the centre of the front axle.
const forkFace=.48,forkLength=1.07,forkTip=forkFace+forkLength,forkThickness=.05,forkSpread=.25;
const wheelbase=1.7,rearEnd=2.25,halfWidth=.6,wheelTrack=.48;
const maxLift=2,maxSteer=1.2;
// Tilt is positive forwards. Small angles settle to level when the lever is released.
const tiltBack=-deg(10),tiltForward=deg(6),levelTilt=.051;

const palletHalf=.55,palletHeight=.2,slotBottom=.015,slotTop=.17,cargoHeight=.46;
const drumRadius=.29,drumHeight=.88;
const drumPos={x:drum.x*D,z:-drum.y*D};
const basePos={x:basePallet.x*D,z:-basePallet.y*D};
const timeLimit=240;

type Pose={x:number,z:number,heading:number,lift:number,tilt:number};
type Contact={text:string,fault:boolean};
type Step={text:string,route?:Point[],reverse?:boolean,done:()=>boolean};
export type ForkliftStatus={step:number,total:number,hint:string,message:string};

export class ForkliftSimulator{
  /** Order: steering, brake pedal, accelerator pedal, lift, tilt. Up or pressed is positive. */
  inputs=[0,0,0,0,0];
  paused=false;

  private scene=new T.Scene();
  private camera=new T.PerspectiveCamera(73,1,.05,120);
  private rearCamera=new T.PerspectiveCamera(80,1.6,.1,80);
  private rearView=new T.WebGLRenderTarget(320,200);
  private renderer:T.WebGLRenderer;
  private resizeObserver:ResizeObserver;
  private truck=group(this.scene);
  private mast=group(this.truck);
  private carriage=group(this.mast);
  private wheelRim=group(this.truck);
  private rearWheels:T.Group[]=[];
  private rollers:T.Group[]=[];
  private cargoMesh=group(this.scene);
  private guide?:T.Mesh;
  private guideMaterials={
    forward:new T.MeshBasicMaterial({color:0x35d07f}),
    reverse:new T.MeshBasicMaterial({color:0x4aa8ff}),
  };

  private pose:Pose={x:0,z:0,heading:0,lift:0,tilt:0};
  private speed=0;
  private steer=0;
  /** Pedal held down (1 accelerator, -1 brake) and whether that press drives or only stops the truck. */
  private pedal=0;
  private driving=false;
  private cargo={x:0,z:0,yaw:0,bottom:0,held:false,forward:0,side:0,turn:0};
  private step=0;
  private touchedGround=false;
  private elapsed=0;
  private started=false;
  private lineFaults=0;
  private hitFaults=0;
  private wheelsOut=[false,false,false,false];
  private note='';
  private noteTime=0;
  private hitCooldown=0;
  private lastReport='';

  private yaw=0;
  private pitch=0;
  private frame=0;
  private frameCount=0;
  private last=0;
  private dragging:number|null=null;
  private lastX=0;
  private lastY=0;

  private steps:Step[]=[
    {text:'리프트를 당겨(아래) 포크를 20~30cm 올리세요',
      done:()=>this.pose.lift>=.18 && this.pose.lift<=.4},
    {text:'엑셀을 밟아 직진해서 출발선을 통과하세요',route:routes.approach,
      done:()=>this.courseY>startLine},
    {text:'드럼통 앞에서 포크를 0.90~1.00m로 맞추고 천천히 전진해 파렛트에 끝까지 넣으세요',route:routes.approach,
      done:()=>this.cargo.held || this.inserted() && this.local(this.cargo.x,this.cargo.z).forward<1.2},
    {text:'리프트를 당겨 화물을 드럼통에서 살짝 들어 올리세요',
      done:()=>this.cargo.held && this.cargo.bottom>=drumHeight+.07},
    {text:'멈춘 상태에서 브레이크를 밟아 후진으로 빠져나온 뒤 틸트를 당겨 뒤로 기울이고 포크를 0.5m 아래로 낮추세요',route:routes.backFromDrum,reverse:true,
      done:()=>this.cargo.held && this.courseY<-.9 && this.pose.lift<=.5 && this.pose.tilt<-.05},
    {text:'핸들을 왼쪽으로 끝까지 꺾어 가운데 통로로 들어가 원 중심까지 전진하세요',route:routes.toCentre,
      done:()=>this.near(1,0,90)},
    {text:'원 중심에서 핸들을 오른쪽으로 꺾어 위쪽 통로로 전진하세요',route:routes.toNorth,
      done:()=>this.near(0,3.4,0)},
    {text:'통로 끝에서 핸들을 왼쪽으로 꺾어 바깥 원을 따라 전진하세요',route:routes.ring,
      done:()=>this.near(-5.87,5.87,135)},
    {text:'원을 따라가다 핸들을 오른쪽으로 꺾어 화물 하차 위치 앞까지 가세요',route:routes.toBay,
      done:()=>this.near(-10.3,0,90,.9)},
    {text:'틸트를 밀어 수평으로 맞추고, 선 앞까지 전진해 바닥 파렛트 위에 화물을 내려놓으세요',route:routes.toBay,
      done:()=>!this.cargo.held && this.onBase()},
    {text:'포크가 파렛트에 닿지 않게 높이를 유지하며 후진선까지 후진하세요',route:routes.backToLine,reverse:true,
      done:()=>this.courseX>reverseLine && !this.inserted()},
    {text:'리프트를 밀어 포크를 지면에 터치한 뒤 다시 0.23~0.32m로 올리세요',
      done:()=>{if(this.pose.lift<=.01)this.touchedGround=true;return this.touchedGround && this.pose.lift>=.215;}},
    {text:'다시 전진해 파렛트에 포크를 넣고 화물을 들어 올리세요',route:routes.returnToPallet,
      done:()=>this.cargo.held && this.cargo.bottom>=palletHeight+.05},
    {text:'후진해서 원 중심까지 가세요 (화면을 드래그하면 뒤를 볼 수 있습니다)',route:routes.backToCentre,reverse:true,
      done:()=>this.near(-1,0,90)},
    {text:'핸들을 왼쪽으로 꺾으며 후진해 아래쪽 통로로 들어가세요',route:routes.backToSouth,reverse:true,
      done:()=>this.near(0,-4.4,0)},
    {text:'통로 끝에서 핸들을 오른쪽으로 꺾으며 후진해 바깥 원을 따라가세요',route:routes.backRing,reverse:true,
      done:()=>this.near(5.87,-5.87,135)},
    {text:'핸들을 왼쪽으로 끝까지 꺾어 회전하고, 일직선이 되면 핸들을 풀고 살짝 후진하세요',route:routes.backToOpening,reverse:true,
      done:()=>this.near(9.3,0,90,.8)},
    {text:'다시 핸들을 왼쪽으로 끝까지 꺾으며 후진해 드럼통과 일직선을 맞추세요',route:routes.backToStrip,reverse:true,
      done:()=>this.near(laneX,-1.2,0,.8)},
    {text:'포크를 1.10m 이상 올리고 틸트를 수평으로 맞춘 뒤 드럼통 위까지 천천히 전진하세요',route:routes.toDrum,
      done:()=>this.cargo.held && Math.hypot(this.cargo.x-drumPos.x,this.cargo.z-drumPos.z)<.2},
    {text:'리프트를 밀어 화물을 드럼통 위에 내려놓으세요',
      done:()=>!this.cargo.held && this.cargo.bottom===drumHeight},
    {text:'포크 높이를 유지하며 후진해 파렛트에서 완전히 빼고 포크를 낮추세요',route:routes.toParking,reverse:true,
      done:()=>!this.inserted() && this.courseY<.8 && this.pose.lift<=.4},
    {text:'주차구역 안까지 똑바로 후진하세요',route:routes.toParking,reverse:true,
      done:()=>this.courseY<parkingLine-.3 && Math.abs(this.courseX-laneX)<.7},
    {text:'정지한 뒤 포크를 지면에 내리세요',
      done:()=>this.speed===0 && this.pose.lift<=.01 && !this.wheelsOut.includes(true)},
  ];

  constructor(private host:HTMLElement,private report:(status:ForkliftStatus)=>void){
    this.renderer=new T.WebGLRenderer({antialias:true});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
    this.renderer.shadowMap.enabled=true;
    this.renderer.shadowMap.type=T.PCFSoftShadowMap;
    host.appendChild(this.renderer.domElement);
    this.buildYard();
    this.buildTruck();
    this.buildCargo();
    this.resizeObserver=new ResizeObserver(()=>this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    const el=this.renderer.domElement;
    el.addEventListener('pointerdown',this.down);
    el.addEventListener('pointermove',this.move);
    el.addEventListener('pointerup',this.up);
    el.addEventListener('pointercancel',this.up);
    el.addEventListener('lostpointercapture',this.up);
    this.reset();
    this.frame=requestAnimationFrame(this.loop);
  }

  centerView(){this.yaw=0;this.pitch=-.3;}

  reset(){
    this.pose={x:laneX*D,z:5.8*D,heading:0,lift:0,tilt:0};
    this.speed=0;this.steer=0;this.pedal=0;this.driving=false;this.inputs.fill(0);
    this.cargo={x:drumPos.x,z:drumPos.z,yaw:0,bottom:drumHeight,held:false,forward:0,side:0,turn:0};
    this.touchedGround=false;this.elapsed=0;this.started=false;
    this.lineFaults=0;this.hitFaults=0;this.wheelsOut.fill(false);
    this.note='';this.noteTime=0;this.hitCooldown=0;
    this.centerView();
    this.setStep(0);
    this.applyPose();
    this.sendReport();
  }

  dispose(){
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.scene.traverse(o=>{
      if(!(o instanceof T.Mesh))return;
      o.geometry.dispose();
      for(const material of [o.material].flat())material.dispose();
    });
    Object.values(this.guideMaterials).forEach(material=>material.dispose());
    this.rearView.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // --- Scene -------------------------------------------------------------

  private buildYard(){
    const scene=this.scene;
    scene.background=new T.Color(0xb6ceda);
    scene.fog=new T.Fog(0xb6ceda,35,100);
    scene.add(new T.HemisphereLight(0xe9f5ff,0x69665c,2.1));
    const sun=new T.DirectionalLight(0xfff1d7,2.3);
    sun.position.set(-12,24,10);
    sun.castShadow=true;
    sun.shadow.mapSize.set(2048,2048);
    Object.assign(sun.shadow.camera,{left:-20,right:20,top:20,bottom:-20,near:.5,far:60});
    scene.add(sun);
    box(scene,0,-.16,0,90,.3,90,mat(0x92938a));

    const yellow=mat(0xf2b233),white=mat(0xe8e8e2);
    for(const line of courseLines)this.addRibbon(line.points,.1,.012,line.dashed?white:yellow,line.dashed);

    const steel=mat(0x82939b),dark=mat(0x303a40);
    const colors=[0x86979b,0x697c85,0x3f6f9b,0x9a8d79].map(mat);
    for(let i=0;i<9;i++)box(scene,-20+i*5,1.4,-20,4.8,2.8,2.6,colors[i%4]);
    for(let i=0;i<7;i++)box(scene,-21,1.4,-13+i*5,2.6,2.8,4.8,colors[(i+1)%4]);
    box(scene,21,1,0,.2,2,40,steel);
    box(scene,0,1,20,42,2,.2,steel);
    // Tower crane behind the yard, as in the reference video.
    const crane=mat(0xc58b2e);
    box(scene,9,9,-27,1.2,18,1.2,crane);
    box(scene,4,17.6,-27,26,.8,.8,crane);
    box(scene,-5,15.6,-27,.12,3.2,.12,dark);

    const blue=mat(0x2276a8),barrel=new T.Mesh(new T.CylinderGeometry(drumRadius,drumRadius,drumHeight,24),blue);
    barrel.position.set(drumPos.x,drumHeight/2,drumPos.z);
    barrel.castShadow=barrel.receiveShadow=true;
    scene.add(barrel);
    for(const y of [.29,.58]){
      const rib=new T.Mesh(new T.TorusGeometry(drumRadius,.012,6,28),blue);
      rib.rotation.x=Math.PI/2;
      rib.position.set(drumPos.x,y,drumPos.z);
      scene.add(rib);
    }
    this.buildPallet(group(scene,basePos.x,0,basePos.z),mat(0x93704c));
  }

  private buildPallet(parent:T.Object3D,material:T.Material){
    const size=palletHalf*2;
    for(const x of [-.5,0,.5])box(parent,x,palletHeight/2,0,.09,palletHeight-.05,size,material);
    for(let i=0;i<6;i++)box(parent,0,palletHeight-.0125,-palletHalf+.08+i*.188,size,.025,.14,material);
    for(const z of [-.47,0,.47])box(parent,0,.0125,z,size,.025,.14,material);
  }

  private buildCargo(){
    this.buildPallet(this.cargoMesh,mat(0xe8b53a));
    const tyre=new T.Mesh(new T.TorusGeometry(.27,.115,12,28),mat(0x23282b));
    tyre.rotation.x=Math.PI/2;
    tyre.position.y=palletHeight+.115;
    tyre.castShadow=true;
    this.cargoMesh.add(tyre);
  }

  private buildTruck(){
    const truck=this.truck,orange=mat(0xe77d24),dark=mat(0x272f34),steel=mat(0x6d7b82),rubber=mat(0x1d2123);
    box(truck,0,.62,.95,.98,.5,1.5,orange);
    box(truck,0,.72,1.95,1.1,.85,.6,orange);
    box(truck,0,.34,.75,1,.12,1.7,dark);
    box(truck,0,.93,1.05,.5,.16,.5,dark);
    box(truck,0,1.25,1.3,.48,.6,.1,dark);
    // Dashboard, steering column, lift and tilt levers.
    box(truck,0,.92,.12,.86,.42,.14,dark);
    beam(truck,new T.Vector3(0,1,.16),new T.Vector3(0,1.22,.36),.025,steel);
    this.wheelRim.position.set(0,1.23,.37);
    this.wheelRim.rotation.order='YXZ';
    this.wheelRim.rotation.x=-.85;
    const rim=new T.Mesh(new T.TorusGeometry(.17,.016,8,32),dark);
    this.wheelRim.add(rim);
    box(this.wheelRim,0,0,0,.32,.03,.02,dark);
    box(this.wheelRim,0,-.08,0,.03,.16,.02,dark);
    const knob=new T.Mesh(new T.SphereGeometry(.028,10,8),orange);
    knob.position.set(-.15,.07,.03);
    this.wheelRim.add(knob);
    for(const x of [.33,.41])beam(truck,new T.Vector3(x,1,.45),new T.Vector3(x,1.2,.4),.012,orange);

    // Overhead guard.
    for(const x of [-.52,.52]){
      beam(truck,new T.Vector3(x,.9,.1),new T.Vector3(x,2.2,.5),.028,dark);
      beam(truck,new T.Vector3(x,.95,1.75),new T.Vector3(x,2.2,1.5),.028,dark);
      beam(truck,new T.Vector3(x,2.2,.5),new T.Vector3(x,2.2,1.5),.028,dark);
    }
    for(let i=0;i<6;i++)box(truck,0,2.2,.5+i*.2,1.04,.03,.03,dark);

    // Rear view monitor on the right of the dashboard.
    const monitor=group(truck,.37,1.6,.28);
    monitor.rotation.set(-.3,-.35,0,'YXZ');
    box(monitor,0,0,-.012,.26,.17,.02,dark);
    this.rearView.texture.wrapS=T.RepeatWrapping;
    this.rearView.texture.repeat.x=-1;
    const screen=new T.Mesh(new T.PlaneGeometry(.235,.147),new T.MeshBasicMaterial({map:this.rearView.texture}));
    screen.position.z=.002;
    monitor.add(screen);
    this.rearCamera.position.set(0,1.75,2.2);
    this.rearCamera.rotation.set(-.45,Math.PI,0,'YXZ');
    truck.add(this.rearCamera);

    const addWheel=(x:number,z:number,radius:number,width:number)=>{
      const pivot=group(truck,x,radius,z),roller=group(pivot);
      const tyre=new T.Mesh(new T.CylinderGeometry(radius,radius,width,24),rubber);
      const hub=new T.Mesh(new T.CylinderGeometry(radius*.5,radius*.5,width+.01,6),steel);
      tyre.rotation.z=hub.rotation.z=Math.PI/2;
      tyre.castShadow=true;
      roller.add(tyre,hub);
      roller.userData.radius=radius;
      this.rollers.push(roller);
      return pivot;
    };
    for(const x of [-wheelTrack,wheelTrack]){
      addWheel(x,0,.35,.23);
      this.rearWheels.push(addWheel(x,wheelbase,.27,.19));
    }

    // Mast and carriage: the mast pivots near the front axle and tilts as one piece.
    this.mast.position.set(0,.3,-.2);
    for(const x of [-.33,.33])box(this.mast,x,.85,-.08,.08,2,.12,dark);
    for(const x of [-.25,.25])box(this.mast,x,.9,-.12,.05,1.9,.08,steel);
    for(const y of [1.8,.1])box(this.mast,0,y,-.08,.72,.09,.08,dark);
    // The carriage origin sits on the ground at zero lift.
    for(const y of [.15,.45])box(this.carriage,0,y,-forkFace+.03,.95,.09,.05,dark);
    for(const x of [-.46,-.23,0,.23,.46])box(this.carriage,x,.8,-forkFace+.02,.02,.7,.02,dark);
    box(this.carriage,0,1.15,-forkFace+.02,.95,.03,.03,dark);
    for(const x of [-forkSpread,forkSpread]){
      box(this.carriage,x,.25,-forkFace-.0,.11,.5,.045,steel);
      box(this.carriage,x,forkThickness/2,-forkFace-forkLength/2,.11,forkThickness,forkLength,steel);
    }

    this.camera.position.set(0,2.02,.88);
    this.camera.rotation.order='YXZ';
    truck.add(this.camera);
  }

  /** Draws a flat line on the ground from course coordinates. */
  private addRibbon(points:Point[],width:number,height:number,material:T.Material,dashed=false){
    const vertices:number[]=[];
    const quad=(ax:number,az:number,bx:number,bz:number)=>{
      const length=Math.hypot(bx-ax,bz-az);
      if(length<1e-6)return;
      const dx=(bx-ax)/length*width/2,dz=(bz-az)/length*width/2;
      const [x0,z0,x1,z1]=[ax-dx,az-dz,bx+dx,bz+dz];
      const a=[x0+dz,height,z0-dx],b=[x0-dz,height,z0+dx],c=[x1+dz,height,z1-dx],d=[x1-dz,height,z1+dx];
      vertices.push(...a,...b,...c,...c,...b,...d);
    };
    for(let i=1;i<points.length;i++){
      const [ax,ay]=points[i-1],[bx,by]=points[i];
      const pieces=dashed?Math.max(1,Math.round(Math.hypot(bx-ax,by-ay)*D/.5)):1;
      for(let k=0;k<pieces;k++){
        const from=k/pieces,to=(k+(dashed?.5:1))/pieces;
        quad((ax+(bx-ax)*from)*D,-(ay+(by-ay)*from)*D,(ax+(bx-ax)*to)*D,-(ay+(by-ay)*to)*D);
      }
    }
    const geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
    geometry.computeVertexNormals();
    const mesh=new T.Mesh(geometry,material);
    mesh.receiveShadow=true;
    this.scene.add(mesh);
    return mesh;
  }

  // --- View --------------------------------------------------------------

  private resize(){
    const w=this.host.clientWidth,h=this.host.clientHeight;
    if(!w||!h)return;
    this.renderer.setSize(w,h,false);
    this.camera.aspect=w/h;
    this.camera.updateProjectionMatrix();
  }

  private down=(e:PointerEvent)=>{
    if(this.dragging!==null)return;
    this.dragging=e.pointerId;this.lastX=e.clientX;this.lastY=e.clientY;
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };
  private move=(e:PointerEvent)=>{
    if(e.pointerId!==this.dragging)return;
    this.yaw=clamp(this.yaw-(e.clientX-this.lastX)*.005,-2.9,2.9);
    this.pitch=clamp(this.pitch-(e.clientY-this.lastY)*.005,-1.25,.55);
    this.lastX=e.clientX;this.lastY=e.clientY;
  };
  private up=(e:PointerEvent)=>{if(e.pointerId===this.dragging)this.dragging=null;};

  private loop=(now:number)=>{
    const dt=Math.min((now-(this.last||now))/1000,.035);
    this.last=now;
    if(!this.paused)this.update(dt);
    this.camera.rotation.set(this.pitch,this.yaw,0);
    this.renderer.render(this.scene,this.camera);
    if(this.frameCount++%2===0){
      // The monitor reuses the shadows of the main view.
      this.renderer.shadowMap.autoUpdate=false;
      this.renderer.setRenderTarget(this.rearView);
      this.renderer.render(this.scene,this.rearCamera);
      this.renderer.setRenderTarget(null);
      this.renderer.shadowMap.autoUpdate=true;
    }
    this.frame=requestAnimationFrame(this.loop);
  };

  // --- Simulation --------------------------------------------------------

  private get courseX(){return this.pose.x/D;}
  private get courseY(){return -this.pose.z/D;}

  private near(x:number,y:number,headingDeg:number,tolerance=1.1){
    const turn=Math.abs(this.wrap(this.pose.heading-deg(headingDeg)));
    return turn<.4 && Math.hypot(this.pose.x-x*D,this.pose.z+y*D)<tolerance;
  }

  private wrap(angle:number){return Math.atan2(Math.sin(angle),Math.cos(angle));}

  /** Position of a world point ahead of and to the right of the front axle. */
  private local(x:number,z:number,pose=this.pose){
    const dx=x-pose.x,dz=z-pose.z,s=Math.sin(pose.heading),c=Math.cos(pose.heading);
    return {forward:-dx*s-dz*c,side:dx*c-dz*s};
  }

  private cargoYaw(pose=this.pose){
    // A square pallet looks the same every quarter turn.
    const quarter=Math.PI/2,angle=this.wrap(this.cargo.yaw-pose.heading);
    return angle-Math.round(angle/quarter)*quarter;
  }

  private onBase(){
    return this.cargo.bottom===palletHeight && Math.hypot(this.cargo.x-basePos.x,this.cargo.z-basePos.z)<.35;
  }

  private inserted(pose=this.pose){
    if(this.cargo.held)return true;
    const {forward,side}=this.local(this.cargo.x,this.cargo.z,pose);
    return forward>0 && forward-palletHalf<forkTip && Math.abs(side)<palletHalf+forkSpread+.05 &&
      pose.lift+forkThickness>this.cargo.bottom && pose.lift<this.cargo.bottom+palletHeight;
  }

  private carried(pose=this.pose){
    const {forward,side,turn}=this.cargo,s=Math.sin(pose.heading),c=Math.cos(pose.heading);
    return {x:pose.x-s*forward+c*side,z:pose.z-c*forward-s*side,yaw:pose.heading+turn,bottom:pose.lift+forkThickness-slotTop};
  }

  private contact(pose:Pose):Contact|null{
    const cargo=this.cargo.held?this.carried(pose):this.cargo;
    const barrel=this.local(drumPos.x,drumPos.z,pose);
    const drumHit={text:'드럼통에 닿았습니다',fault:true};
    if(barrel.forward>-rearEnd && barrel.forward-drumRadius<forkFace+.02 && Math.abs(barrel.side)<halfWidth+drumRadius)return drumHit;
    if(barrel.forward>0 && barrel.forward-drumRadius<forkTip && pose.lift<drumHeight &&
      Math.abs(Math.abs(barrel.side)-forkSpread)<drumRadius+.055)return drumHit;
    if(this.cargo.held){
      if(cargo.bottom<drumHeight-1e-6 && this.boxNear(cargo,drumPos,palletHalf+drumRadius))return drumHit;
      if(cargo.bottom<palletHeight-1e-6 && this.boxNear(cargo,basePos,palletHalf*2))
        return {text:'화물이 바닥 파렛트에 닿았습니다',fault:true};
    }else{
      const {forward,side}=this.local(cargo.x,cargo.z,pose);
      if(forward>0 && Math.abs(side)<palletHalf+halfWidth && forward-palletHalf<forkFace)
        return {text:'포크가 끝까지 들어갔습니다',fault:false};
      const reaches=forward>0 && forward-palletHalf<forkTip && Math.abs(side)<palletHalf+forkSpread+.05;
      const overlaps=pose.lift+forkThickness>cargo.bottom && pose.lift<cargo.bottom+cargoHeight;
      const fits=pose.lift>=cargo.bottom+slotBottom-1e-6 && pose.lift+forkThickness<=cargo.bottom+slotTop+1e-6 &&
        Math.abs(side)<.22 && Math.abs(this.cargoYaw(pose))<.16 && Math.abs(pose.tilt)<=levelTilt;
      if(reaches && overlaps && !fits)return {text:'포크가 파렛트에 부딪혔습니다. 높이·각도·틸트를 확인하세요',fault:true};
    }
    const base=this.local(basePos.x,basePos.z,pose);
    if(base.forward>0 && Math.abs(base.side)<palletHalf+halfWidth && base.forward-palletHalf<forkFace-.02)
      return {text:'바닥 파렛트 앞입니다',fault:false};
    if(base.forward>0 && base.forward-palletHalf<forkTip && Math.abs(base.side)<palletHalf+forkSpread+.05 && pose.lift<palletHeight)
      return {text:'포크가 바닥 파렛트에 부딪혔습니다',fault:true};
    return null;
  }

  private boxNear(cargo:{x:number,z:number,yaw:number},target:{x:number,z:number},reach:number){
    const dx=target.x-cargo.x,dz=target.z-cargo.z,s=Math.sin(cargo.yaw),c=Math.cos(cargo.yaw);
    return Math.abs(dx*c-dz*s)<reach && Math.abs(dx*s+dz*c)<reach;
  }

  private show(text:string){this.note=text;this.noteTime=2.5;}

  /** Applies a pose unless it would run into something the current pose is clear of. */
  private tryPose(next:Pose,moving:boolean){
    const hit=this.contact(next);
    if(hit && !this.contact(this.pose)){
      this.show(hit.text);
      if(moving && hit.fault && this.hitCooldown<=0)this.hitFaults++;
      if(hit.fault)this.hitCooldown=1.5;
      return false;
    }
    this.pose=next;
    return true;
  }

  private update(dt:number){
    if(this.step>=this.steps.length){this.sendReport();return;}
    const [steering,brake,accelerator,lift,tilt]=this.inputs;
    if(accelerator || lift)this.started=true;
    if(this.started)this.elapsed+=dt;
    this.hitCooldown=Math.max(0,this.hitCooldown-dt);
    this.noteTime=Math.max(0,this.noteTime-dt);

    this.driveTruck(steering,brake,accelerator,dt);
    this.moveLift(-lift*.24*dt);
    this.moveTilt(tilt,dt);
    if(this.cargo.held)Object.assign(this.cargo,this.carried());
    this.applyPose();
    this.checkLines();
    if(this.steps[this.step].done())this.setStep(this.step+1);
    this.sendReport();
  }

  private driveTruck(steering:number,brake:number,accelerator:number,dt:number){
    // The brake also reverses, but only when pressed again after stopping, so that
    // braking never rolls straight into reverse. The accelerator works the same way.
    const both=brake>0 && accelerator>0,pedal=both?0:accelerator>0?1:brake>0?-1:0;
    if(pedal!==this.pedal){this.pedal=pedal;this.driving=pedal!==0 && this.speed*pedal>=0;}
    const target=this.driving?(pedal>0?2:-1.5):0;
    const rate=(this.driving?.9:both || pedal?4:1.5)*dt;
    this.speed+=clamp(target-this.speed,-rate,rate);
    this.steer+=clamp(steering-this.steer,-dt*2,dt*2);
    if(this.speed===0)return;
    const distance=this.speed*dt,turn=distance*Math.tan(this.steer*maxSteer)/wheelbase;
    const middle=this.pose.heading+turn/2;
    const next={...this.pose,
      x:clamp(this.pose.x-Math.sin(middle)*distance,-18,19),
      z:clamp(this.pose.z-Math.cos(middle)*distance,-17,18),
      heading:this.pose.heading+turn};
    if(!this.tryPose(next,true)){this.speed=0;return;}
    for(const roller of this.rollers)roller.rotation.x-=distance/roller.userData.radius;
  }

  private moveLift(delta:number){
    if(!delta)return;
    const lift=clamp(this.pose.lift+delta,0,maxLift),next={...this.pose,lift},cargo=this.cargo;
    if(cargo.held){
      const support=this.support();
      if(delta<0 && lift+forkThickness-slotTop<=support.height){
        if(Math.abs(this.pose.tilt)>levelTilt){this.show('틸트를 수평으로 맞춘 뒤 내려놓으세요');return;}
        if(!support.aligned){this.show('받침과 중심이 맞지 않습니다. 위치를 다시 맞추세요');return;}
        cargo.held=false;
        cargo.bottom=support.height;
      }
    }else if(this.inserted()){
      if(delta<0 && lift<cargo.bottom+slotBottom)return;
      if(delta>0 && lift+forkThickness>=cargo.bottom+slotTop){
        const at=this.local(cargo.x,cargo.z);
        if(at.forward>1.25){this.show('포크를 파렛트에 더 깊이 넣으세요');return;}
        Object.assign(cargo,{held:true,forward:at.forward,side:at.side,turn:this.wrap(cargo.yaw-this.pose.heading)});
      }
    }
    this.tryPose(next,false);
  }

  private moveTilt(input:number,dt:number){
    let tilt=clamp(this.pose.tilt+input*.14*dt,tiltBack,tiltForward);
    if(!input && Math.abs(tilt)<levelTilt)tilt-=clamp(tilt,-dt*.1,dt*.1);
    if(tilt!==this.pose.tilt)this.tryPose({...this.pose,tilt},false);
  }

  /** What the held cargo would land on. */
  private support(){
    const cargo=this.carried();
    const toDrum=Math.hypot(cargo.x-drumPos.x,cargo.z-drumPos.z);
    if(toDrum<.22)return {height:drumHeight,aligned:true};
    if(this.boxNear(cargo,drumPos,palletHalf+drumRadius))return {height:drumHeight,aligned:false};
    if(Math.hypot(cargo.x-basePos.x,cargo.z-basePos.z)<.35)return {height:palletHeight,aligned:true};
    if(this.boxNear(cargo,basePos,palletHalf*2))return {height:palletHeight,aligned:false};
    return {height:0,aligned:true};
  }

  private checkLines(){
    let index=0;
    for(const forward of [0,-wheelbase])for(const side of [-wheelTrack,wheelTrack]){
      const s=Math.sin(this.pose.heading),c=Math.cos(this.pose.heading);
      const x=this.pose.x-s*forward+c*side,z=this.pose.z-c*forward-s*side;
      const out=!insideCourse(x/D,-z/D);
      if(out && !this.wheelsOut[index]){this.lineFaults++;this.show('바퀴가 선을 밟았습니다');}
      this.wheelsOut[index++]=out;
    }
  }

  private applyPose(){
    const {x,z,heading,lift,tilt}=this.pose;
    this.truck.position.set(x,0,z);
    this.truck.rotation.y=heading;
    this.mast.rotation.x=-tilt;
    this.carriage.position.set(0,lift-this.mast.position.y,-this.mast.position.z);
    this.wheelRim.rotation.z=this.steer*Math.PI*1.5;
    for(const wheel of this.rearWheels)wheel.rotation.y=-this.steer*maxSteer;
    if(this.cargo.held){
      this.truck.updateMatrixWorld(true);
      const {forward,side,turn}=this.cargo;
      this.carriage.localToWorld(this.cargoMesh.position.set(side,forkThickness-slotTop,-forward));
      this.cargoMesh.rotation.set(-tilt,heading,0,'YXZ');
      this.cargoMesh.rotateY(turn);
    }else{
      this.cargoMesh.position.set(this.cargo.x,this.cargo.bottom,this.cargo.z);
      this.cargoMesh.rotation.set(0,this.cargo.yaw,0,'YXZ');
    }
  }

  private setStep(step:number){
    this.step=step;
    if(this.guide){this.scene.remove(this.guide);this.guide.geometry.dispose();this.guide=undefined;}
    const next=this.steps[step];
    if(next?.route)this.guide=this.addRibbon(next.route,.07,.02,this.guideMaterials[next.reverse?'reverse':'forward'],next.reverse);
  }

  private sendReport(){
    const seconds=Math.floor(this.elapsed),time=`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    const total=this.steps.length,finished=this.step>=total;
    const result=`시간 ${time}${seconds>timeLimit?' (4분 초과)':''} · 선 접촉 ${this.lineFaults} · 충돌 ${this.hitFaults}`;
    const degrees=Math.round(T.MathUtils.radToDeg(this.pose.tilt));
    const tilt=degrees===0?'수평':degrees>0?`앞 ${degrees}°`:`뒤 ${-degrees}°`;
    const status:ForkliftStatus={
      step:Math.min(this.step+1,total),total,
      hint:finished?result:`${this.noteTime>0?`⚠ ${this.note}`:this.steps[this.step].text}\n포크 ${this.pose.lift.toFixed(2)}m · 틸트 ${tilt} · ${result}`,
      message:finished?`코스 완주! ${result}`:'',
    };
    const key=JSON.stringify(status);
    if(key===this.lastReport)return;
    this.lastReport=key;
    this.report(status);
  }
}
