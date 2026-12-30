// Course of the Korean forklift practical test. Every length is a multiple of the
// vehicle width D, measured from the centre of the circle: x points to the parking
// strip, y points to the drum.
export const D=1.2;
export type Point=[number,number];
export type Line={points:Point[],dashed?:boolean};

const inner=7.2,outer=9.4,lane=1.1,opening=1.3;
const strip={left:9.4,right:11.8,top:3,bottom:-9};
const bayEnd=-11.6;
export const startLine=-3,parkingLine=-5,reverseLine=-7.2;
export const laneX=10.6;
// Drum and pallet positions follow the gaps shown on the test drawing.
export const drum={x:laneX,y:3.28};
export const basePallet={x:bayEnd-(.24+.55)/D,y:0};

const rad=(deg:number)=>deg*Math.PI/180;
export function arc(cx:number,cy:number,r:number,from:number,to:number):Point[]{
  const steps=Math.max(2,Math.ceil(Math.abs(to-from)/4));
  return Array.from({length:steps+1},(_,i)=>{
    const a=rad(from+(to-from)*i/steps);
    return [cx+r*Math.cos(a),cy+r*Math.sin(a)];
  });
}

function boundaries():Line[]{
  const angle=(half:number,r:number)=>Math.asin(half/r)*180/Math.PI;
  const west=angle(lane,outer),east=angle(opening,outer),corner=angle(lane,inner);
  const lines:Line[]=[
    {points:arc(0,0,outer,east,180-west)},
    {points:arc(0,0,outer,180+west,360-east)},
  ];
  for(let quadrant=0;quadrant<4;quadrant++){
    const a=quadrant*90;
    const edge=arc(0,0,inner,a+corner,a+90-corner);
    const sx=quadrant===0||quadrant===3?1:-1,sy=quadrant<2?1:-1;
    const apex:Point=[sx*lane,sy*lane];
    lines.push({points:[apex,...edge,apex]});
  }
  const bayX=-Math.cos(rad(west))*outer,openX=Math.cos(rad(east))*outer;
  lines.push({points:[[bayX,lane],[bayEnd,lane],[bayEnd,-lane],[bayX,-lane]]});
  lines.push({points:[[openX,opening],[strip.left,opening],[strip.left,strip.top],[strip.right,strip.top],[strip.right,strip.bottom],[strip.left,strip.bottom],[strip.left,-opening],[openX,-opening]]});
  for(const y of [startLine,parkingLine])lines.push({points:[[strip.left,y],[strip.right,y]]});
  lines.push({points:[[reverseLine,lane],[reverseLine,-lane]],dashed:true});
  return lines;
}
export const courseLines=boundaries();

export function insideCourse(x:number,y:number){
  const r=Math.hypot(x,y);
  if(r<=outer && (r>=inner || Math.abs(x)<=lane || Math.abs(y)<=lane))return true;
  if(x<0)return x>=bayEnd && Math.abs(y)<=lane;
  if(x<strip.left)return x>8 && Math.abs(y)<=opening;
  return x<=strip.right && y>=strip.bottom && y<=strip.top;
}

// Guide lines trace the centre of the front axle.
export const routes={
  approach:[[laneX,-5.8],[laneX,2.4]] as Point[],
  backFromDrum:[[laneX,2.4],[laneX,-1.2]] as Point[],
  toCentre:[[laneX,-1.2],...arc(laneX-1,-1,1,0,90),[1,0]] as Point[],
  toNorth:[...arc(1,1,1,270,180),[0,4]] as Point[],
  ring:[[0,4],...arc(-1,7.3,1,0,90),...arc(0,0,8.3,97,135)] as Point[],
  toBay:[...arc(0,0,8.3,135,173),...arc(-9.3,1,1,0,-90),[-11.3,0]] as Point[],
  backToLine:[[-11.3,0],[-6.9,0]] as Point[],
  returnToPallet:[[-6.9,0],[-11.38,0]] as Point[],
  backToCentre:[[-11.38,0],[-1,0]] as Point[],
  backToSouth:[...arc(-1,-1,1,90,0),[0,-5]] as Point[],
  backRing:[[0,-5],...arc(1,-7.3,1,180,270),...arc(0,0,8.3,-83,-45)] as Point[],
  backToOpening:[...arc(0,0,8.3,-45,-7),...arc(9.3,-1,1,180,90)] as Point[],
  backToStrip:[[9.3,0],...arc(laneX-1,-1,1,90,0),[laneX,-1.4]] as Point[],
  toDrum:[[laneX,-1.4],[laneX,2.4]] as Point[],
  toParking:[[laneX,2.4],[laneX,-5.8]] as Point[],
};
