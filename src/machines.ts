import {Simulator} from './simulation/Simulator';
import {ForkliftSimulator} from './simulation/ForkliftSimulator';

export interface MachineSimulator{
  inputs:number[];
  paused:boolean;
  centerView():void;
  reset():void;
  dispose():void;
}
export interface MachineStatus{
  score:string;
  hint?:string;
  message?:string;
}
export interface Machine{
  title:string;
  subtitle:string;
  scoreLabel:string;
  hint:string;
  labels:string[];
  /** Key pairs (up, down) shown under each lever. A pedal has only the first. */
  keys:[string,string][];
  /** What up and down do, when the lever name alone does not say it. */
  actions?:[string,string][];
  /** Controls that are pressed and held instead of dragged. */
  pedals?:number[];
  leverOrder:number[];
  leverDirections:number[];
  initial:MachineStatus;
  create(host:HTMLElement,report:(status:MachineStatus)=>void):MachineSimulator;
}

export const machines:Record<'grapple'|'forklift',Machine>={
  grapple:{
    title:'GRAPPLE / 01',
    subtitle:'집게차 조작 연습 · 1인칭',
    scoreLabel:'적재',
    hint:'화면 드래그: 시선 이동 · 레버를 위아래로 드래그 · 손을 떼면 중립',
    labels:['스윙','메인 붐','아우터 붐','신축 붐','집게 회전','집게'],
    keys:[['p',';'],['o','l'],['i','k'],['e','d'],['w','s'],['q','a']],
    leverOrder:[5,4,3,2,1,0],
    leverDirections:[1,-1,-1,1,1,1],
    initial:{score:'0 / 12'},
    create:(host,report)=>new Simulator(host,count=>report({
      score:`${count} / 12`,
      message:count===12?'모든 폐기물 적재 완료!':'',
    })),
  },
  forklift:{
    title:'FORKLIFT / 02',
    subtitle:'지게차 기능사 코스 연습 · 1인칭',
    scoreLabel:'단계',
    hint:'화면 드래그: 시선 이동 · 레버를 위아래로 드래그 · 손을 떼면 중립',
    labels:['핸들','브레이크','엑셀','리프트','틸트'],
    keys:[['←','→'],['↓',''],['↑',''],['o','l'],['p',';']],
    actions:[['좌','우'],['정지·후진',''],['전진',''],['하강','상승'],['앞','뒤']],
    pedals:[1,2],
    leverOrder:[0,1,2,3,4],
    leverDirections:[1,1,1,1,1],
    initial:{score:'1'},
    create:(host,report)=>new ForkliftSimulator(host,status=>report({
      score:`${status.step} / ${status.total}`,
      hint:status.hint,
      message:status.message,
    })),
  },
};
