/* Mango • dependency-free avatar. State is controlled by the host application. */
(()=>{
if(customElements.get('mango-assistant'))return;
const states=['idle','listening','thinking','speaking','success','error'];
class Mango extends HTMLElement{
 static get observedAttributes(){return ['state']}
 constructor(){
 super();
 this.attachShadow({mode:'open'}).innerHTML=`
 <style>:host{display:inline-block;width:96px;vertical-align:middle;--ink:#141416}svg{display:block;width:100%;overflow:visible;fill:var(--ink);pointer-events:none}.accent{fill:var(--mango-accent,#ff9827)}.paper{fill:#fff}</style>
 <svg viewBox="20 55 1160 1160" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
 <g id="head" stroke="white" stroke-width="34" paint-order="stroke" stroke-linejoin="round">
 <path class="paper" d="M310 466C235 394 398 20 525 424Q614 379 743 431C939 145 1068 490 946 545C1150 774 898 1063 600 1066C219 1054 43 676 310 466"/>
 <g stroke="none">
 <g id="left"><path d="M334 451C270 506 309 237 400 247C470 247 539 412 514 430C600 400 444 117 327 305C275 385 266 505 334 451 M351 393C349 297 428 241 476 378C432 278 367 294 351 393"/></g>
 <g id="right"><path d="M733 436C788 329 932 210 984 416C1010 509 978 552 930 546C975 534 994 313 897 308C839 303 780 385 754 436Z M805 445C875 302 971 379 922 473C943 365 878 352 805 445"/></g>
 <path d="M514 430Q618 361 748 427L754 436C730 475 660 373 514 430 M334 451C120 596 102 901 508 1051C193 909 147 626 334 451 M944 543C1112 620 1048 982 680 1061C972 954 1083 698 944 543"/>
 <g id="face">
 <g id="eyes">
 <g id="eyeL"><path d="M-32 -16C-11 -39 37 -43 36 -15C35 26 -7 48 -30 22Q-44 6 -32 -16"/><circle class="paper" cx="-11" cy="-11" r="8"/></g>
 <g id="eyeR"><path d="M-34 -14C-28 -54 31 -27 35 -2C40 35 -13 55 -30 20Q-38 7 -34 -14"/><circle class="paper" cx="-10" cy="-10" r="8"/></g></g>
 <path id="joy" d="M407 708Q446 619 494 705Q449 668 407 708 M618 739Q674 660 710 757Q667 706 618 739"/>
 <path d="M470 808C466 764 561 780 565 803C570 831 522 875 495 848Q478 830 470 808"/>
 <g id="mouth"><path d="M449 875Q525 931 614 878Q588 916 564 931C547 973 499 963 493 929Q469 913 449 875"/><path fill="var(--mango-tongue,#ffad50)" d="M498 908Q527 912 560 910C552 965 499 961 498 908"/></g>
 <path id="quiet" d="M470 884Q529 925 588 882Q536 949 470 884"/>
 </g></g></g>
 <g class="accent" stroke="white" stroke-width="12" paint-order="stroke" stroke-linejoin="round">
 <g id="bars">${[-2,-1,0,1,2].map(n=>'<rect x="'+(1062+n*33)+'" width="22" rx="11"/>').join('')}</g>
 <g id="dots">${[0,1,2].map(n=>'<circle cx="'+(545+n*70)+'" r="21"/>').join('')}</g>
 <g id="stars"><path d="M0 -100Q9 -10 82 0Q9 10 0 100Q-9 10 -82 0Q-9 -10 0 -100"/><path d="M-98 33Q-92 79 -60 82Q-92 87 -98 130Q-104 87 -136 82Q-104 79 -98 33"/></g>
 <path id="ask" d="M-65 -21C-60 -117 82 -108 69 -17C64 19 18 15 16 47H-19C-23 -1 34 -2 29 -33C22 -62 -27 -58 -27 -19Z M-22 82a22 22 0 1 0 44 0a22 22 0 1 0 -44 0"/>
 </g></svg>`;
 this.el=Object.fromEntries([...this.shadowRoot.querySelectorAll('[id]')].map(e=>[e.id,e]));
 this.motion=matchMedia('(prefers-reduced-motion:reduce)');
 this.px=this.py=this.x=this.y=this.tilt=0;
 this.track=e=>{if(this.hasAttribute('no-track')||this.motion.matches)return;
 const box=this.getBoundingClientRect(),k=Math.max(96,box.width*.7);
 this.px=Math.tanh((e.clientX-box.left-box.width/2)/k);
 this.py=Math.tanh((e.clientY-box.top-box.height/2)/k);this.last=performance.now()};
 this.tick=now=>{if(!this.active)return;
 if(now-this.updated>31||!this.updated){this.draw((now-this.start)/1000);this.updated=now}
 if(!this.motion.matches)this.raf=requestAnimationFrame(this.tick)};
 this.refresh=()=>{cancelAnimationFrame(this.raf);this.updated=0;this.tick(performance.now())}
 }
 connectedCallback(){this.start=performance.now();this.active=true;
 window.addEventListener('pointermove',this.track,{passive:true});this.addEventListener('pointerdown',this.track);
 this.motion.addEventListener('change',this.refresh);
 this.io=new IntersectionObserver(([entry])=>{this.active=entry.isIntersecting;this.refresh()});this.io.observe(this);
 this.refresh()}
 disconnectedCallback(){this.active=false;cancelAnimationFrame(this.raf);this.io.disconnect();window.removeEventListener('pointermove',this.track);this.removeEventListener('pointerdown',this.track);this.motion.removeEventListener('change',this.refresh)}
 get state(){return states.includes(this.getAttribute('state'))?this.getAttribute('state'):'idle'}
 set state(s){this.setAttribute('state',s)}
 attributeChangedCallback(){this.start=performance.now();if(this.active)this.refresh()}
 setLevel(value){this.level=Math.min(1,Math.max(0,Number(value)||0));this.stamp=performance.now()}
 draw(t){
 const E=this.el,S=this.state,L=S==='listening',T=S==='thinking',P=S==='speaking',J=S==='success',Q=S==='error',R=this.motion.matches;
 if(R)t=.35;
 const {sin,cos,exp}=Math,show=(e,v)=>e.style.display=v?'':'none',tr=(e,v)=>e.setAttribute('transform',v),move=(x,y)=>'translate('+x+' '+y+')',turn=(a,x,y)=>'rotate('+a+' '+x+' '+y+')';
 const wave=sin(t*3),pulse=exp(-3*t)*sin(10*t),vol=performance.now()-this.stamp<220?this.level:.48+.25*sin(t*14)+.18*sin(t*23);
 const track=performance.now()-this.last<2200&&!R;
 const aimX=T?(.56*cos(t*3)):track?this.px:0,aimY=T?-.94:track?this.py:0;
 let ease=R?1:.22;
 this.x+=(aimX-this.x)*ease;this.y+=(aimY-this.y)*ease;
 this.tilt+=((L?-15+wave*2:T?6:J?-5:Q?13:2*this.x)-this.tilt)*ease;
 tr(E.head,move(0,8*wave+(J?-105*pulse:P?vol*14:L?-15:0))+turn(this.tilt,600,680));
 tr(E.left,turn(L?-8-4*sin(t*6):J?-9*pulse:0,427,450));tr(E.right,turn(L?3+3*sin(t*6):T?3*sin(t*4):0,833,503));
 tr(E.face,move(48*this.x,34*this.y));tr(E.eyes,move(14*this.x,12*this.y));
 const blink=R?1:1-.96*exp(-Math.pow(((t+.4)%3.6-1.25)/.074,2));
 for(let [e,x,y] of [[E.eyeL,453,692],[E.eyeR,663,736]])tr(e,move(x,y)+'scale('+(L?1.14:1)+' '+blink*(L?1.14:1)+')');
 show(E.joy,J);show(E.eyes,!J);show(E.quiet,L||T||Q);show(E.mouth,!L&&!T&&!Q);
 tr(E.mouth,move(531,878)+'scale('+(P?1+vol*.17:1)+' '+(P?.24+vol*1.34:1)+')'+move(-531,-878));
 show(E.bars,L||P);show(E.dots,T);show(E.stars,J);show(E.ask,Q);
 if(L||P)[...E.bars.children].forEach((bar,i)=>{let h=26+(1-Math.abs(i-2)*.26)*(60+90*vol)*(.75+.25*sin(t*11+i*2));bar.setAttribute('y',410-h/2);bar.setAttribute('height',h)});
 if(T)[...E.dots.children].forEach((e,i)=>{let v=.5+.5*sin(t*6-i*1.35);e.setAttribute('cy',257-52*v);e.style.opacity=.32+.68*v});
 tr(E.stars,move(1022,263)+'scale('+(1+.14*wave)+')');tr(E.ask,move(1040,306)+turn(6*wave,0,0))
 }
}
customElements.define('mango-assistant',Mango)
})();
