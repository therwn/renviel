(function(){
// rv: charts for agents' visuals (redrawn with motion
// and twelve more kinds on 2026-11-30, owner). Hand-written, no network, no
// library: axes, scales, tooltips, legends, responsive width, the app's theme
// colours and the motion come from here, so a chart call is a few hundred
// bytes and every chart looks the same. Mounted by visuals.rs `page`.
// Motion: a chart animates in once, and again (shorter) on update(data); a
// width change redraws it still. The kit's CSS (visuals.rs KIT, `.rv-in` /
// `.rv-upd`) does the moving; reduced motion stops it.
var rv=window.rv=window.rv||{};
var NS="http://www.w3.org/2000/svg";
var doc=document;
var lang=function(){return doc.documentElement.lang||navigator.language||"en"};
var host=function(t){var h=typeof t==="string"?doc.querySelector(t):t;if(!h)throw new Error("rv: no element "+t);return h};
var mk=function(tag,a,p){var e=doc.createElementNS(NS,tag);for(var k in a)if(a[k]!==undefined&&a[k]!==null)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e};
var el=function(tag,cls,p,text){var e=doc.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;if(p)p.appendChild(e);return e};
var num=function(v){var n=typeof v==="number"?v:parseFloat(v);return isFinite(n)?n:0};
var still=function(){try{return doc.documentElement.classList.contains("rv-still")||!!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches)}catch(e){return false}};
var uid=0;
rv.color=function(i){return "var(--rv-s"+((Math.abs(i|0)%10)+1)+")"};
// numbers in the UI language: num | pct (0..1) | dur (ms) | bytes, or a function
rv.fmt=function(v,kind,o){
  if(typeof kind==="function")return kind(v);
  o=o||{};var L=lang(),n=num(v);
  try{
    if(kind==="pct")return new Intl.NumberFormat(L,{style:"percent",maximumFractionDigits:o.digits==null?1:o.digits}).format(o.raw?n/100:n);
    if(kind==="dur"){var u=n<1000?["millisecond",n]:n<60000?["second",n/1000]:n<3600000?["minute",n/60000]:["hour",n/3600000];return new Intl.NumberFormat(L,{style:"unit",unit:u[0],unitDisplay:"short",maximumFractionDigits:1}).format(u[1])}
    if(kind==="bytes"){var b=["byte","kilobyte","megabyte","gigabyte","terabyte"],i=0;while(Math.abs(n)>=1024&&i<b.length-1){n/=1024;i++}return new Intl.NumberFormat(L,{style:"unit",unit:b[i],unitDisplay:"short",maximumFractionDigits:1}).format(n)}
    return new Intl.NumberFormat(L,{notation:o.compact||(o.compact==null&&Math.abs(n)>=1e5)?"compact":"standard",maximumFractionDigits:o.digits==null?2:o.digits}).format(n);
  }catch(e){return String(n)}
};
// a linear scale with "nice" ticks
rv.scale=function(d0,d1,r0,r1){
  if(d0===d1){d0-=1;d1+=1}
  var f=function(x){return r0+(x-d0)/(d1-d0)*(r1-r0)};
  f.ticks=function(n){var span=d1-d0,step=Math.pow(10,Math.floor(Math.log10(span/(n||5)))),err=(n||5)/span*step;if(err<=.15)step*=10;else if(err<=.35)step*=5;else if(err<=.75)step*=2;var t=[],s=Math.ceil(d0/step)*step;for(var x=s;x<=d1+step*1e-9;x+=step)t.push(+x.toFixed(10));return t};
  return f;
};
var nice=function(lo,hi){var s=rv.scale(lo,hi,0,1),t=s.ticks(5),step=t.length>1?t[1]-t[0]:1;return [Math.min(lo,Math.floor(lo/step)*step),Math.max(hi,Math.ceil(hi/step)*step)]};

// ---- the tooltip: one per chart host, a small card (a title, then rows of a
// colour, a name and a value); never the browser's own as well
var tip=function(h){var d=h.querySelector(":scope>.rv-tip");if(!d){d=el("div","rv-tip",h)}return d};
var tipShow=function(h,head,rows,glide){var d=tip(h),was=d.classList.contains("rv-on");d.textContent="";d.classList.toggle("rv-glide",!!glide&&was);if(head)el("div","rv-tip-h",d,head);(rows||[]).forEach(function(r){var row=el("div","rv-tip-r",d);var i=el("i",null,row);i.style.background=r[0]||"transparent";el("span",null,row,r[1]);el("b",null,row,r[2])});d.style.display="block";d.classList.add("rv-on")};
var tipMove=function(h,x,y){var d=tip(h),W=h.clientWidth,ow=d.offsetWidth,left=x+14;if(left+ow>W-4)left=x-14-ow;left=Math.max(4,Math.min(left,W-ow-4));var top=y-d.offsetHeight-10;if(top<0)top=y+16;d.style.left=left+"px";d.style.top=top+"px"};
var tipHide=function(h){var d=tip(h);d.classList.remove("rv-on");d.style.display="none"};
var at=function(h,e){var r=h.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]};
// a shape's tooltip: its name and value; the label for screen readers
var hover=function(h,node,head,rows){node.setAttribute("aria-label",head+(rows&&rows.length?": "+rows.map(function(r){return (r[1]?r[1]+" ":"")+r[2]}).join(", "):""));node.addEventListener("pointerenter",function(e){tipShow(h,head,rows);var p=at(h,e);tipMove(h,p[0],p[1])});node.addEventListener("pointermove",function(e){var p=at(h,e);tipMove(h,p[0],p[1])});node.addEventListener("pointerleave",function(){tipHide(h)})};
// the legend: a click hides or shows a series (o._off), the chart redraws
var legend=function(h,names,opts,redraw){if(names.length<2)return;var l=el("div","rv-legend",h);opts._off=opts._off||{};names.forEach(function(n,i){var b=el("button","rv-leg",l);b.type="button";b.setAttribute("aria-pressed",opts._off[n]?"false":"true");var w=el("i",null,b);w.style.background=rv.color(i);b.appendChild(doc.createTextNode(String(n)));if(redraw)b.onclick=function(){opts._off[n]=!opts._off[n];if(names.filter(function(x){return !opts._off[x]}).length===0)opts._off[n]=false;redraw("upd")}})};
// a gradient per series (top full, bottom fainter), defined once per svg
var grad=function(svg,color,a0,a1,horiz){var defs=svg.querySelector("defs")||mk("defs",{},svg);var id="rvg"+(++uid);var g=mk("linearGradient",horiz?{id:id,x1:0,y1:0,x2:1,y2:0}:{id:id,x1:0,y1:0,x2:0,y2:1},defs);mk("stop",{offset:0,"stop-color":color,"stop-opacity":a0},g);mk("stop",{offset:1,"stop-color":color,"stop-opacity":a1},g);return "url(#"+id+")"};

// a ring segment (r0 > 0) or a pie slice from angle a0 to a1
// a line through points, smooth (Catmull-Rom as cubic Béziers) unless straight
var curveD=function(pts,straight){if(straight||pts.length<3)return "M"+pts.map(function(q){return q[0].toFixed(1)+","+q[1].toFixed(1)}).join("L");var s="M"+pts[0][0].toFixed(1)+","+pts[0][1].toFixed(1);for(var i=0;i<pts.length-1;i++){var p0=pts[i-1]||pts[i],p1=pts[i],p2=pts[i+1],p3=pts[i+2]||p2,c1=[p1[0]+(p2[0]-p0[0])/6,p1[1]+(p2[1]-p0[1])/6],c2=[p2[0]-(p3[0]-p1[0])/6,p2[1]-(p3[1]-p1[1])/6];s+="C"+c1[0].toFixed(1)+","+c1[1].toFixed(1)+" "+c2[0].toFixed(1)+","+c2[1].toFixed(1)+" "+p2[0].toFixed(1)+","+p2[1].toFixed(1)}return s};
var ptsAttr=function(pts){return pts.map(function(q){return q[0].toFixed(1)+","+q[1].toFixed(1)}).join(" ")},ptsOf=function(s){return String(s).split(" ").map(function(x){return x.split(",").map(Number)})};
// the old line's height at x (it is sampled at the new line's points)
var yAt=function(op,x){if(!op.length)return 0;if(x<=op[0][0])return op[0][1];for(var i=1;i<op.length;i++)if(x<=op[i][0]){var a=op[i-1],b=op[i],k=(x-a[0])/((b[0]-a[0])||1);return a[1]+(b[1]-a[1])*k}return op[op.length-1][1]};
var arcD=function(cx,cy,R,r0,a0,a1){var large=a1-a0>Math.PI?1:0,pt=function(rad,ang){return (cx+rad*Math.cos(ang)).toFixed(2)+","+(cy+rad*Math.sin(ang)).toFixed(2)};return r0?"M"+pt(R,a0)+"A"+R+","+R+" 0 "+large+" 1 "+pt(R,a1)+"L"+pt(r0,a1)+"A"+r0+","+r0+" 0 "+large+" 0 "+pt(r0,a0)+"Z":"M"+cx+","+cy+"L"+pt(R,a0)+"A"+R+","+R+" 0 "+large+" 1 "+pt(R,a1)+"Z"};

// ---- morph: on new data a part with a key
// (data-k) moves from where it was to where it is now instead of growing in
// again; an arc (data-arc) turns by its angles, never its path; a part that
// left fades out where it was. A path morphs when its commands match.
var NUM=/-?\d*\.?\d+(?:e[-+]?\d+)?/gi,MA=["d","points","x","y","width","height","cx","cy","r","x1","x2","y1","y2"];
var snap=function(svg){var m={};[].forEach.call(svg.querySelectorAll("[data-k]"),function(e){var a={};MA.forEach(function(n){var v=e.getAttribute(n);if(v!=null)a[n]=v});a.arc=e.getAttribute("data-arc");a.pts=e.getAttribute("data-pts");a.base=e.getAttribute("data-base");a.kk=e.style.getPropertyValue("--k");a.n=e.getAttribute("data-n");m[e.getAttribute("data-k")]={a:a,e:e}});return m};
var shapeOf=function(s){return String(s).replace(NUM,"#")},numsOf=function(s){return (String(s).match(NUM)||[]).map(Number)};
var morph=function(old,svg,prev){var jobs=[],seen={},mis=[];
  [].forEach.call(svg.querySelectorAll("[data-k]"),function(e){var k=e.getAttribute("data-k"),p=old[k],f={},to={},ok=true;seen[k]=1;if(!p)return;
    var arc=e.getAttribute("data-arc"),pts=e.getAttribute("data-pts");
    // a line of another length: the old one is read at the new one's points
    if(pts&&p.a.pts){var np=ptsOf(pts),op=ptsOf(p.a.pts),b=e.getAttribute("data-base");to.line={x:np.map(function(q){return q[0]}),f:np.map(function(q){return yAt(op,q[0])}),t:np.map(function(q){return q[1]}),cv:e.getAttribute("data-cv")!=="0",fb:b!=null&&p.a.base!=null?+p.a.base:null,tb:b!=null?+b:null,dT:e.getAttribute("d")};f.line=1}
    else if(arc&&p.a.arc){f.arc=p.a.arc.split(",").map(Number);to.arc=arc.split(",").map(Number)}
    else MA.forEach(function(n){var a=p.a[n],b=e.getAttribute(n);if(a==null||b==null||a===b)return;if(n==="d"||n==="points"){if(shapeOf(a)!==shapeOf(b)){ok=false;return}f[n]=numsOf(a);to[n]=numsOf(b);to[n+"T"]=b}else{f[n]=+a;to[n]=+b}});
    var kk=e.style.getPropertyValue("--k");if(kk&&p.a.kk){f.kk=+p.a.kk;to.kk=+kk}
    if(!ok){mis.push(k);return}e.classList.add("rv-m");jobs.push([e,f,to])});
  // what left fades out where it was (its gradients come along); a path that
  // can't morph fades out while the new one draws in
  var gone=Object.keys(old).filter(function(k){return !seen[k]&&!old[k].e.classList.contains("rv-hit")}).concat(mis);
  if(gone.length){var defs=prev.querySelector("defs");if(defs)svg.insertBefore(defs,svg.firstChild);
    gone.forEach(function(k){var e=old[k].e,pc=e.parentNode&&e.parentNode.getAttribute&&e.parentNode.getAttribute("class");e.classList.add("rv-exit","rv-m");mk("g",{class:pc||null},svg).appendChild(e)});
    void svg.getBoundingClientRect();gone.forEach(function(k){old[k].e.style.opacity="0"});
    setTimeout(function(){gone.forEach(function(k){var g=old[k].e.parentNode;if(g&&g.parentNode)g.parentNode.removeChild(g)})},420)}
  if(svg.querySelector(".rv-slice.rv-m"))[].forEach.call(svg.querySelectorAll(".rv-sweep"),function(e){e.classList.add("rv-m")});
  if(!jobs.length)return;
  var set=function(q){jobs.forEach(function(j){var e=j[0],f=j[1],to=j[2];for(var n in to){if(/T$/.test(n))continue;
    if(n==="line"){var L=to.line;if(q>=1){e.setAttribute("d",L.dT);continue}var dd=curveD(L.x.map(function(x,i){return [x,L.f[i]+(L.t[i]-L.f[i])*q]}),!L.cv);if(L.tb!=null){var by=L.fb==null?L.tb:L.fb+(L.tb-L.fb)*q;dd+="L"+L.x[L.x.length-1]+","+by+"L"+L.x[0]+","+by+"Z"}e.setAttribute("d",dd)}
    else if(n==="d"||n==="points"){var i=0,fn=f[n],tn=to[n];e.setAttribute(n,q>=1?to[n+"T"]:to[n+"T"].replace(NUM,function(){var v=fn[i]+(tn[i]-fn[i])*q;i++;return +v.toFixed(2)}))}
    else if(n==="arc")e.setAttribute("d",arcD.apply(null,f.arc.map(function(v,i){return v+(to.arc[i]-v)*q})));
    else if(n==="kk")e.style.setProperty("--k",(f.kk+(to.kk-f.kk)*q).toFixed(4));
    else e.setAttribute(n,+(f[n]+(to[n]-f[n])*q).toFixed(2))}})};
  set(0);var t0=null,step=function(ts){if(t0==null)t0=ts;var k=Math.min(1,(ts-t0)/650);set(k>=1?1:1-Math.pow(1-k,4));if(k<1)requestAnimationFrame(step)};requestAnimationFrame(step)};
// the old value of a part, for a number that counts on from it
var prevN=function(o,k){var p=o._prev&&o._prev[k];return p&&p.a.n!=null?+p.a.n:null};

// ---- the headline over a chart: a label, the value rolling
// like a drum and a line under it; pointing at a bar or a point (or walking
// them with the arrow keys) puts its own value there, leaving brings the
// summary back. head: {label, value: "avg" | "sum" | "last" | "max" | "min" |
// a number, unit, sub}
var statOf=function(vs,s){if(typeof s==="number")return s;if(!vs.length)return 0;var sum=vs.reduce(function(a,b){return a+b},0);return s==="sum"?sum:s==="last"?vs[vs.length-1]:s==="max"?Math.max.apply(null,vs):s==="min"?Math.min.apply(null,vs):sum/vs.length};
var headline=function(h,svg,o,vs,fmt){var hd=o.head;if(!hd)return null;if(hd===true)hd={};
  var box=el("div","rv-hl"),l=el("div","rv-hl-l",box),row=el("div","rv-hl-v",box),v=el("span",null,row);if(hd.unit)el("span","rv-hl-u",row,hd.unit);if(hd.sub)el("div","rv-hl-s",box,hd.sub);h.insertBefore(box,svg);
  v._rs=h._hv;var rest=statOf(vs,hd.value==null?"avg":hd.value),restL=hd.label!=null?String(hd.label):"";
  var put=function(label,val){if(l.textContent!==label){l.textContent=label;if(!still()){l.classList.remove("rv-hl-in");void l.offsetWidth;l.classList.add("rv-hl-in")}}var str=typeof val==="string"?val:rv.fmt(val,fmt,{digits:Math.abs(val)>=100?0:1});rv.roll(v,str);h._hv=str};
  put(restL,rest);return {show:put,rest:function(){put(restL,rest)}}};
// arrows walk the bars or points from the keyboard (PageUp / PageDown seven,
// Home / End the ends), Escape or leaving the chart lets go
var scrub=function(h,n,show,clear){if(!h.hasAttribute("tabindex"))h.tabIndex=0;var cur=-1;if(h._kd)h.removeEventListener("keydown",h._kd);
  h._kd=function(e){var k=e.key,i=cur;if(k==="ArrowRight"||k==="ArrowDown")i=Math.min(n-1,cur+1);else if(k==="ArrowLeft"||k==="ArrowUp")i=cur<0?n-1:Math.max(0,cur-1);else if(k==="Home")i=0;else if(k==="End")i=n-1;else if(k==="PageDown")i=Math.min(n-1,cur+7);else if(k==="PageUp")i=Math.max(0,cur-7);else if(k==="Escape"){cur=-1;clear();return}else return;e.preventDefault();if(n>0){cur=i;show(i)}};
  h.addEventListener("keydown",h._kd);h._clr=function(){cur=-1;clear()};if(!h._kb){h._kb=1;h.addEventListener("blur",function(){if(h._clr)h._clr()})}};
// a pointer leaving one part for the next doesn't flash the summary between them
var later=function(h,f){clearTimeout(h._lt);h._lt=setTimeout(f,70)},now=function(h){clearTimeout(h._lt)};
// reference lines: avg: true (or its label) draws the average, ref: {value,
// label} (or a list of them) a target; their label sits right of the plot
var refsOf=function(o,vs,fmt){var out=[];if(o.avg&&vs.length){var a=statOf(vs,"avg");out.push({v:a,k:"avg",l:(typeof o.avg==="string"?o.avg:(/^tr/i.test(lang())?"Ort.":"Avg"))+" "+rv.fmt(a,fmt,{digits:Math.abs(a)>=100?0:1})})}
  [].concat(o.ref==null?[]:o.ref).forEach(function(r,i){var v=typeof r==="number"?r:num(r&&r.value);out.push({v:v,k:"ref"+i,l:(r&&r.label!=null?r.label+" ":"")+rv.fmt(v,fmt),c:r&&r.color})});return out};
var refRoom=function(refs,w){var r=refs.length?Math.max.apply(null,refs.map(function(x){return tw(x.l,11)}))+16:0;refs.inside=r>w*.22;return refs.inside?0:r};
var drawRefs=function(svg,w,F,refs){refs.forEach(function(x){var y=F.ys(x.v),g=mk("g",{class:"rv-ref"},svg);mk("line",{x1:F.P.l,x2:w-F.P.r,y1:y,y2:y,stroke:x.c||null,"data-k":"r\u0001"+x.k},g);var t=refs.inside?mk("text",{x:w-F.P.r,y:y-5,"text-anchor":"end",class:"rv-halo","data-k":"rt\u0001"+x.k},g):mk("text",{x:w-F.P.r+8,y:y+4,"data-k":"rt\u0001"+x.k},g);t.textContent=x.l})};
// the svg's place in its host (a headline may sit over it)
var offY=function(h,svg){return svg.getBoundingClientRect().top-h.getBoundingClientRect().top};

// draws `fn(svg, width)` now and again when the host's width changes; the
// returned object's update(data) redraws with new data, animated
var mounted=[];
var mount=function(t,o,fn){
  var h=host(t);h.classList.add("rv-chart");var last=-1,opts=o||{},queued=false,first=true;
  // a height the page gave the box itself (inline, or by a rule: the empty box
  // measured, not one its grid or flex row stretched) is the drawing's; the box
  // then grows with it (a legend, a headline), or its lower part would be cut
  // off. Kept on the box, for a second chart drawn in it
  if(h.style&&h._own===undefined){
    var own=/^(\d+(?:\.\d+)?)px$/.exec(h.style.height||""),px=own?+own[1]:0;
    if(!own){var as=h.style.alignSelf;h.textContent="";h.style.alignSelf="start";var cs=getComputedStyle(h);px=h.clientHeight-(parseFloat(cs.paddingTop)||0)-(parseFloat(cs.paddingBottom)||0);h.style.alignSelf=as}
    h._own=own||px>60?Math.min(480,Math.max(120,px)):0;if(h._own)h.style.height="auto"}
  if(h._own&&!opts.height)opts=Object.assign({},opts,{height:h._own});
  var draw=function(mode){queued=false;var w=Math.max(120,Math.floor(h.clientWidth||600));if(w===last&&!mode)return;last=w;
    // new data: what is on screen now is where each part starts from
    var prev=mode==="upd"&&!still()?h.querySelector(":scope>svg"):null,old=prev?snap(prev):null;opts._prev=old;clearTimeout(h._lt);h.textContent="";
    var H=opts.height||Math.round(Math.min(320,Math.max(160,w*.45)));
    var cls=still()?"":first?"rv-in":mode==="upd"?"rv-upd":"";first=false;
    var svg=mk("svg",{viewBox:"0 0 "+w+" "+H,width:w,height:H,role:"img","aria-label":opts.title||"",class:cls},h);fn(svg,w,H,h,opts,draw);if(old)morph(old,svg,prev);opts._prev=null};
  var redraw=function(mode){last=-1;draw(mode||"upd")};
  draw("in");
  // a width change redraws on the next frame, still (redrawing inside the
  // observer's callback changes the size it watches: "ResizeObserver loop")
  if(window.ResizeObserver)new ResizeObserver(function(){if(!queued){queued=true;requestAnimationFrame(function(){draw()})}}).observe(h);
  mounted.push(function(){last=-1;draw("re")});
  return {update:function(data,more){opts=Object.assign({},opts,more||{},{data:data});redraw("upd")}};
};
// the chat's language arrived (BOOT, the theme message): numbers redrawn in it
window.addEventListener("rv-lang",function(){mounted.forEach(function(f){f()})});
var keysOf=function(y){return Array.isArray(y)?y:[y]};
// highlight: an x value (or a name), a list of them, or a function(row, i):
// those bars stay, the rest step back (2026-12-09: a model drew a whole chart
// by hand to make one month stand out)
var hiOf=function(o,key){var h=o.highlight;if(h==null||h===false)return null;if(typeof h==="function")return function(r,i){return !!h(r,i)};var set=[].concat(h).map(String);return function(r){return set.indexOf(String(r[key]))>=0}};
var on=function(o,ks){var off=o._off||{};var k=ks.filter(function(x){return !off[x]});return k.length?k:ks};
// a text's width at 11px, near enough to lay out by (measuring needs a shown frame)
var tw=function(s,px){return String(s).length*(px||11)*.6};
// a name column as wide as its names need, never more than a share of the chart;
// a name that doesn't fit ends in "…" (2026-11-30: long names ran off the left)
var nameCol=function(names,w,frac){return Math.round(Math.max(48,Math.min(w*(frac||.38),Math.max.apply(null,names.map(function(n){return tw(n,12)}).concat([0]))+18)))};
var fit=function(text,px,size){text=String(text);var max=Math.max(1,Math.floor(px/((size||12)*.6)));return text.length>max?text.slice(0,Math.max(1,max-1))+"…":text};
// the plot's room: the left as wide as the longest tick label, the right half
// the last x label, the bottom only when there are x labels (2026-11-30: the
// sides were fixed and a long tick ran into the card's edge)
var frame=function(w,H,dm,fmt,labels,o){o=o||{};var tk=rv.scale(dm[0],dm[1],0,1).ticks(5),big={compact:Math.max.apply(null,tk.map(Math.abs).concat([0]))>=1e4},tl=tk.map(function(v){return rv.fmt(v,fmt,big)});
  var last=labels.length?String(labels[labels.length-1]).slice(0,14):"";
  var P={t:14,r:Math.max(12,Math.min(60,tw(last)/2+4),o.right||0),b:labels.length?30:12,l:Math.max(30,Math.ceil(Math.max.apply(null,tl.map(function(x){return tw(x)}).concat([0])))+14)};
  return {P:P,ys:rv.scale(dm[0],dm[1],H-P.b,P.t),tk:tk,tl:tl}};
var axes=function(svg,w,H,F,labels,xAt){var P=F.P,g=mk("g",{class:"rv-axis"},svg);
  // a baseline under the plot, so it sits on something when no tick is at its foot
  if(labels.length)mk("line",{x1:P.l,x2:w-P.r,y1:H-P.b,y2:H-P.b,class:"rv-zero","data-k":"base"},g);
  F.tk.forEach(function(v,i){var y=F.ys(v);mk("line",{x1:P.l,x2:w-P.r,y1:y,y2:y,class:v===0?"rv-zero":"rv-gridline","data-k":"g\u0001"+v},g);var t=mk("text",{x:P.l-10,y:y+4,"text-anchor":"end","data-k":"t\u0001"+v},g);t.textContent=F.tl[i]});
  // as many x labels as fit side by side, never on top of each other
  var lw=Math.max.apply(null,labels.map(function(l){return tw(String(l).slice(0,14))}).concat([18])),every=Math.max(1,Math.ceil(labels.length*(lw+14)/Math.max(1,w-P.l-P.r)));
  labels.forEach(function(lb,i){if(i%every)return;var t=mk("text",{x:xAt(i),y:H-P.b+19,"text-anchor":"middle","data-k":"x\u0001"+lb},g);t.textContent=String(lb).slice(0,14)})};
var PAD={t:14,r:12,b:30,l:46};
// a bar with only its outer end rounded
var barPath=function(x,y,w,h,r,dir){r=Math.max(0,Math.min(r,w/2,h));if(h<=0||w<=0)return "";
  if(dir==="up")return "M"+x+","+(y+h)+"V"+(y+r)+"Q"+x+","+y+" "+(x+r)+","+y+"H"+(x+w-r)+"Q"+(x+w)+","+y+" "+(x+w)+","+(y+r)+"V"+(y+h)+"Z";
  if(dir==="down")return "M"+x+","+y+"V"+(y+h-r)+"Q"+x+","+(y+h)+" "+(x+r)+","+(y+h)+"H"+(x+w-r)+"Q"+(x+w)+","+(y+h)+" "+(x+w)+","+(y+h-r)+"V"+y+"Z";
  if(dir==="right")return "M"+x+","+y+"H"+(x+w-r)+"Q"+(x+w)+","+y+" "+(x+w)+","+(y+r)+"V"+(y+h-r)+"Q"+(x+w)+","+(y+h)+" "+(x+w-r)+","+(y+h)+"H"+x+"Z";
  return "M"+(x+w)+","+y+"H"+(x+r)+"Q"+x+","+y+" "+x+","+(y+r)+"V"+(y+h-r)+"Q"+x+","+(y+h)+" "+(x+r)+","+(y+h)+"H"+(x+w)+"Z"};

// ---- bars: y = a key or several (grouped, or stacked with stacked:true);
// horizontal:true (or rv.hbar) for ranked lists with long names
rv.bar=function(t,o){if(o&&o.horizontal)return rv.hbar(t,o);return mount(t,o,function(svg,w,H,h,o,draw){
  var d=o.data||[],all=keysOf(o.y),ks=on(o,all),lo=0,hi=0,stacked=o.stacked||o.percent,fmt=o.percent?"pct":o.format;
  if(o.percent)d=d.map(function(r){var t=ks.reduce(function(s,k){return s+Math.max(0,num(r[k]))},0)||1,c=Object.assign({},r);ks.forEach(function(k){c[k]=Math.max(0,num(r[k]))/t});return c});
  d.forEach(function(r){var s=0;ks.forEach(function(k){var v=num(r[k]);if(stacked){s+=v;hi=Math.max(hi,s)}else{hi=Math.max(hi,v);lo=Math.min(lo,v)}})});
  var vs=d.map(function(r){return ks.reduce(function(a,k){return a+num(r[k])},0)}),refs=o.percent?[]:refsOf(o,vs,fmt);refs.forEach(function(x){hi=Math.max(hi,x.v);lo=Math.min(lo,x.v)});
  var dm=o.percent?[0,1]:nice(lo,hi),labels=d.map(function(r){return r[o.x]}),F=frame(w,H,dm,fmt,labels,{right:refRoom(refs,w)}),P=F.P,ys=F.ys,bw=(w-P.l-P.r)/Math.max(1,d.length),x0=function(i){return P.l+i*bw};
  axes(svg,w,H,F,labels,function(i){return x0(i)+bw/2});
  var hl=headline(h,svg,o,vs,fmt),hf=hiOf(o,o.x),fills=all.map(function(k,j){return grad(svg,rv.color(j),1,.72)});
  // no wider than 32 px a bar (22 each in a group): a wide chat gets room between them, not fat bars
  var gw=Math.min(bw*.64,stacked||ks.length<2?32:ks.length*22),pad=(bw-gw)/2,cols=[],tops=[];
  var rowsAt=function(i){var r=d[i];return ks.map(function(k){return [rv.color(all.indexOf(k)),ks.length>1?k:"",rv.fmt(r[k],fmt)]})};
  d.forEach(function(r,i){var base=0,col=mk("g",{class:"rv-col"+(hf&&!hf(r,i)?" rv-dim":"")},svg),top=ys(0);cols.push(col);
    ks.forEach(function(k,j){var v=num(r[k]),bx,bwid,J=all.indexOf(k);if(stacked){bx=x0(i)+pad;bwid=gw}else{bwid=gw/ks.length;bx=x0(i)+pad+j*bwid}
      var y0=ys(stacked?base:0),y1=ys(stacked?base+v:v);base+=v;top=Math.min(top,y0,y1);var cap=stacked?j===ks.length-1:true;
      mk("path",{d:barPath(bx+.5,Math.min(y0,y1),Math.max(1,bwid-(ks.length>1&&!stacked?3:1)),Math.max(1,Math.abs(y0-y1)),cap?Math.min(6,bwid/3):0,v<0?"down":"up"),fill:fills[J],class:"rv-bar"+(v<0?" rv-neg":""),style:"--i:"+(i+j*.3),"data-k":"b\u0001"+r[o.x]+"\u0001"+k},col)});
    tops.push(top);
    if(o.labels&&!stacked&&ks.length===1&&bw>=tw(rv.fmt(r[ks[0]],fmt))+4){var vv=num(r[ks[0]]),tv=mk("text",{x:x0(i)+bw/2,y:ys(vv)+(vv<0?14:-6),"text-anchor":"middle",class:"rv-val",style:"--i:"+i,"data-k":"v\u0001"+r[o.x]},col);tv.textContent=rv.fmt(vv,fmt)}
    var hit=mk("rect",{x:x0(i),y:P.t,width:bw,height:H-P.t-P.b,fill:"transparent",class:"rv-hit","aria-label":String(r[o.x])+": "+rowsAt(i).map(function(x){return (x[1]?x[1]+" ":"")+x[2]}).join(", ")},col);
    hit.addEventListener("pointerenter",function(){now(h);show(i)});hit.addEventListener("pointerleave",function(){later(h,clear)})});
  drawRefs(svg,w,F,refs);
  // the bar in hand stands out, the others step back; the headline (or a
  // card over the bar, gliding from bar to bar) reads it
  var show=function(i){cols.forEach(function(c,j){c.classList.toggle("rv-act",j===i)});svg.classList.add("rv-scrub");if(hl)hl.show(String(d[i][o.x]),vs[i]);if(!hl||ks.length>1){tipShow(h,String(d[i][o.x]),rowsAt(i),true);tipMove(h,x0(i)+bw/2,tops[i]+offY(h,svg))}};
  var clear=function(){cols.forEach(function(c){c.classList.remove("rv-act")});svg.classList.remove("rv-scrub");tipHide(h);if(hl)hl.rest()};
  scrub(h,d.length,show,clear);
  legend(h,all,o,draw);
})};
rv.hbar=function(t,o){o=Object.assign({},o);return mount(t,o,function(svg,w,H,h,o){
  var lk=o.label||o.x,vk=o.value||(Array.isArray(o.y)?o.y[0]:o.y),src=o.data||[],d=src.slice();if(o.sort!==false)d.sort(function(a,b){return num(b[vk])-num(a[vk])});
  var rowH=Math.max(22,Math.min(34,(o.height||0)/Math.max(1,d.length)||28)),Hn=d.length*rowH+8;svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  var lw=nameCol(d.map(function(r){return r[lk]}),w),vw=64,hi=Math.max.apply(null,d.map(function(r){return num(r[vk])}).concat([0]))||1,xs=rv.scale(0,hi,0,w-lw-vw-10);
  var fill=grad(svg,o.color||rv.color(0),.75,1,true),hf=hiOf(o,lk);
  d.forEach(function(r,i){var y=4+i*rowH,v=num(r[vk]),g=mk("g",{class:"rv-row-g"+(hf&&!hf(r,src.indexOf(r))?" rv-dim":"")},svg);
    var K="\u0001"+r[lk],tl=mk("text",{x:lw-10,y:y+rowH/2+4,"text-anchor":"end",class:"rv-lbl","data-k":"hl"+K},g);tl.textContent=fit(r[lk],lw-14,11);
    mk("rect",{x:lw,y:y+5,width:w-lw-vw-10,height:rowH-10,rx:(rowH-10)/2,class:"rv-track","data-k":"ht"+K},g);
    mk("path",{d:barPath(lw,y+5,Math.max(2,xs(v)),rowH-10,(rowH-10)/2,"right"),fill:fill,class:"rv-hbar",style:"--i:"+i,"data-k":"hb"+K},g);
    var tv=mk("text",{x:lw+xs(v)+8,y:y+rowH/2+4,class:"rv-val",style:"--i:"+i,"data-k":"hv"+K},g);tv.textContent=rv.fmt(v,o.format);
    var hit=mk("rect",{x:0,y:y,width:w,height:rowH,fill:"transparent",class:"rv-hit"},g);hover(h,hit,String(r[lk]),[[rv.color(0),"",rv.fmt(v,o.format)]])});
})};

// ---- lines and areas: a crosshair follows the pointer and names every series
var lineLike=function(area){return function(t,o){return mount(t,o,function(svg,w,H,h,o,draw){
  var raw=o.data||[],all=keysOf(o.y),ks=on(o,all),lo=Infinity,hi=-Infinity,stack=area&&o.stacked;
  // stacked: each series sits on the ones before it (its own value in the tooltip)
  var d=stack?raw.map(function(r){var c=Object.assign({},r),s=0;ks.forEach(function(k){s+=num(r[k]);c["\u0000"+k]=s});return c}):raw,yk=function(k){return stack?"\u0000"+k:k};
  d.forEach(function(r){ks.forEach(function(k){var v=num(r[yk(k)]);lo=Math.min(lo,v);hi=Math.max(hi,v)})});
  if(!d.length){lo=0;hi=1}if(area||o.zero)lo=Math.min(0,lo);
  var vs=d.map(function(r){return stack?ks.reduce(function(a,k){return a+num(r[k])},0):num(r[ks[0]])}),refs=refsOf(o,vs,o.format);refs.forEach(function(x){hi=Math.max(hi,x.v);lo=Math.min(lo,x.v)});
  var dm=nice(lo,hi),labels=d.map(function(r){return r[o.x]}),F=frame(w,H,dm,o.format,labels,{right:refRoom(refs,w)}),P=F.P,ys=F.ys,xs=function(i){return P.l+(d.length<2?(w-P.l-P.r)/2:i*(w-P.l-P.r)/(d.length-1))};
  axes(svg,w,H,F,labels,xs);
  var curve=function(pts){return curveD(pts,o.curve===false)},cv=o.curve===false?"0":"1";
  var dots=[];
  var below=null;
  ks.forEach(function(k,jj){var j=all.indexOf(k),pts=d.map(function(r,i){return [xs(i),ys(num(r[yk(k)]))]});if(!pts.length)return;var p=curve(pts);
    if(area){var floor=stack&&below?"L"+below.slice().reverse().map(function(q){return q[0].toFixed(1)+","+q[1].toFixed(1)}).join("L")+"Z":"L"+pts[pts.length-1][0]+","+ys(dm[0])+"L"+pts[0][0]+","+ys(dm[0])+"Z";mk("path",{d:p+floor,fill:grad(svg,rv.color(j),stack?.55:.32,stack?.25:0),class:"rv-areafill",style:"--i:"+jj,"data-k":"a\u0001"+k,"data-pts":stack?null:ptsAttr(pts),"data-base":stack?null:ys(dm[0]).toFixed(1),"data-cv":cv},svg)}
    below=pts;
    mk("path",{d:p,fill:"none",stroke:rv.color(j),"stroke-width":2.25,"stroke-linejoin":"round","stroke-linecap":"round",pathLength:1,class:"rv-line",style:"--i:"+jj,"data-k":"l\u0001"+k,"data-pts":ptsAttr(pts),"data-cv":cv},svg);
    if(d.length<=24)pts.forEach(function(q,i){mk("circle",{cx:q[0],cy:q[1],r:2.6,fill:"var(--rv-bg)",stroke:rv.color(j),"stroke-width":1.6,class:"rv-dot",style:"--i:"+i,"data-k":"d\u0001"+k+"\u0001"+d[i][o.x]},svg)});
    dots.push([j,pts,mk("circle",{cx:0,cy:0,r:5,fill:rv.color(j),stroke:"var(--rv-bg)","stroke-width":2,class:"rv-focus"},svg)])});
  drawRefs(svg,w,F,refs);
  var hl=headline(h,svg,o,vs,o.format);
  // the crosshair and its dots glide from point to point (they jumped)
  var guide=mk("line",{x1:0,x2:0,y1:P.t,y2:H-P.b,class:"rv-guide"},svg);
  var hit=mk("rect",{x:P.l,y:P.t,width:Math.max(1,w-P.l-P.r),height:Math.max(1,H-P.t-P.b),fill:"transparent",class:"rv-hit"},svg);
  var cur=-1,show=function(i){if(!d.length||i===cur)return;cur=i;var gx=xs(i),top=H;
    // the first point after a rest appears in place; the next ones glide
    var fresh=!svg.classList.contains("rv-x");if(fresh)svg.classList.add("rv-snap");
    guide.style.transform="translate("+gx.toFixed(1)+"px,0)";dots.forEach(function(z){var q=z[1][i];z[2].style.transform="translate("+q[0].toFixed(1)+"px,"+q[1].toFixed(1)+"px)";top=Math.min(top,q[1])});svg.classList.add("rv-x");
    if(fresh){void svg.getBoundingClientRect();svg.classList.remove("rv-snap")}
    if(hl)hl.show(String(d[i][o.x]),vs[i]);if(!hl||ks.length>1){tipShow(h,String(d[i][o.x]),ks.map(function(k){return [rv.color(all.indexOf(k)),ks.length>1?k:"",rv.fmt(d[i][k],o.format)]}),true);tipMove(h,gx,top+offY(h,svg))}};
  var clear=function(){cur=-1;svg.classList.remove("rv-x");tipHide(h);if(hl)hl.rest()};
  var pick=function(e){if(!d.length)return;now(h);var p=at(h,e),sx=w/(svg.getBoundingClientRect().width||w),x=p[0]*sx,i=d.length<2?0:Math.round((x-P.l)/((w-P.l-P.r)/(d.length-1)));show(Math.max(0,Math.min(d.length-1,i)))};
  hit.addEventListener("pointermove",pick);hit.addEventListener("pointerenter",pick);hit.addEventListener("pointerleave",function(){later(h,clear)});
  scrub(h,d.length,show,clear);
  hit.setAttribute("aria-label",ks.join(", "));
  legend(h,all,o,draw);
})}};
rv.line=lineLike(false);
rv.area=lineLike(true);

rv.scatter=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],xv=d.map(function(r){return num(r[o.x])}),yv=d.map(function(r){return num(r[o.y])});
  var xd=nice(Math.min.apply(null,xv.concat([0])),Math.max.apply(null,xv.concat([1]))),yd=nice(Math.min.apply(null,yv.concat([0])),Math.max.apply(null,yv.concat([1])));
  var xt=rv.scale(xd[0],xd[1],0,1).ticks(6),xl=xt.map(function(v){return rv.fmt(v,o.xFormat||o.format)}),F=frame(w,H,yd,o.yFormat||o.format,xl,{right:22}),P=F.P,xs=rv.scale(xd[0],xd[1],P.l,w-P.r),ys=F.ys,placed=[];
  axes(svg,w,H,F,xl,function(i){return xs(xt[i])});
  // a size key: radii 4…16 by the square root of the value (it read as the raw value before)
  var sv=o.size?d.map(function(r){return Math.sqrt(Math.max(0,num(r[o.size])))}):[],smax=Math.max.apply(null,sv.concat([1]));
  var groups=[];if(o.group)d.forEach(function(r){if(groups.indexOf(r[o.group])<0)groups.push(r[o.group])});
  d.forEach(function(r,i){var rad=o.size?4+12*sv[i]/smax:5,c=mk("circle",{cx:xs(xv[i]),cy:ys(yv[i]),r:rad,fill:rv.color(o.group?groups.indexOf(r[o.group]):0),"fill-opacity":.7,stroke:"var(--rv-bg)","stroke-width":1,class:"rv-dot rv-pt",style:"--i:"+i,"data-k":"p\u0001"+(o.label?r[o.label]:i)},svg);
    if(o.label){var lt=String(r[o.label]).slice(0,12),lx=xs(xv[i]),ly=ys(yv[i])-rad-5,bw2=tw(lt)/2+2,box=[lx-bw2,ly-11,lx+bw2,ly+2];if(!placed.some(function(b){return box[0]<b[2]&&box[2]>b[0]&&box[1]<b[3]&&box[3]>b[1]})&&box[1]>0){placed.push(box);var tl=mk("text",{x:lx,y:ly,"text-anchor":"middle",class:"rv-lbl rv-fade",style:"--i:"+i},svg);tl.textContent=lt}}
    hover(h,c,o.label?String(r[o.label]):"",[["",o.x,rv.fmt(xv[i],o.xFormat||o.format)],["",o.y,rv.fmt(yv[i],o.yFormat||o.format)]].concat(o.size?[["",o.size,rv.fmt(r[o.size])]]:[]))});
})};

// ---- pie / donut: the slices sweep in; a donut names its total in the middle
rv.pie=function(t,o){return mount(t,Object.assign({height:(o&&o.height)||230},o),function(svg,w,H,h,o){
  var d=o.data||[],tot=d.reduce(function(s,r){return s+Math.max(0,num(r[o.value]))},0)||1,R=Math.min(w,H)/2-10,cx=Math.min(w/2,R+14),cy=H/2,r0=o.donut?R*.64:0,a=-Math.PI/2;
  // the sweep's mask reaches past the rim, so a slice can step out of it
  var g=mk("g",{class:"rv-pie"},svg),mid="rvm"+(++uid),mask=mk("mask",{id:mid},mk("defs",{},svg));mk("circle",{cx:cx,cy:cy,r:R/2+5,fill:"none",stroke:"#fff","stroke-width":R+10,pathLength:1,class:"rv-sweep",transform:"rotate(-90 "+cx+" "+cy+")"},mask);g.setAttribute("mask","url(#"+mid+")");
  var sl=[],side=[],vals=d.map(function(r){return Math.max(0,num(r[o.value]))});
  d.forEach(function(r,i){var v=vals[i],b=a+v/tot*Math.PI*2,m=(a+b)/2,gap=d.length>1?.012:0,a1=a+gap,b1=b-gap;if(b1<a1){a1=a;b1=b}
    var s,st="--dx:"+(Math.cos(m)*7).toFixed(2)+"px;--dy:"+(Math.sin(m)*7).toFixed(2)+"px";
    if(v/tot>=.9999)s=mk("circle",{cx:cx,cy:cy,r:(R+r0)/2,fill:"none",stroke:rv.color(i),"stroke-width":R-r0||R,class:"rv-slice","data-k":"s\u0001"+r[o.label]},g);
    else s=mk("path",{d:arcD(cx,cy,R,r0,a1,b1),"data-arc":[cx,cy,R,r0,a1,b1].map(function(x){return +x.toFixed(4)}).join(","),"data-k":"s\u0001"+r[o.label],fill:rv.color(i),class:"rv-slice",style:st},g);
    s.setAttribute("aria-label",String(r[o.label])+": "+rv.fmt(v,o.format)+" · "+rv.fmt(v/tot,"pct"));s.addEventListener("pointerenter",function(){now(h);show(i)});s.addEventListener("pointerleave",function(){later(h,clear)});sl.push([s,m]);a=b});
  // a donut reads in its middle: the total, or the slice in hand rolling in
  var cv=null,cl=null;if(o.donut){var box=el("div","rv-dc",h),y0=offY(h,svg);box.style.cssText="left:"+(cx-r0+4)+"px;top:"+(y0+cy-r0+4)+"px;width:"+(2*r0-8)+"px;height:"+(2*r0-8)+"px";cv=el("b",null,box);cl=el("span",null,box);cv._rs=h._dv}
  var put=function(val,label){if(!cv)return;rv.roll(cv,val);h._dv=val;if(cl.textContent!==label){cl.textContent=label;if(!still()){cl.classList.remove("rv-hl-in");void cl.offsetWidth;cl.classList.add("rv-hl-in")}}};
  var restC=function(){put(o.center!=null?String(o.center):rv.fmt(tot===1&&!d.length?0:tot,o.format),o.centerLabel||"")};restC();
  // the legend beside it when there is room, with each share
  if(w>=R*2+200){var lg=mk("g",{class:"rv-side"},svg),lx=cx+R+30,ly=Math.max(14,cy-d.length*11+6);d.forEach(function(r,i){var y=ly+i*22,v=vals[i],row=mk("g",{class:"rv-sl"},lg);mk("rect",{x:lx,y:y-9,width:10,height:10,rx:3,fill:rv.color(i)},row);var t1=mk("text",{x:lx+18,y:y,class:"rv-lbl2"},row);t1.textContent=fit(r[o.label],w-lx-70,12);var t2=mk("text",{x:w-8,y:y,"text-anchor":"end",class:"rv-lbl"},row);t2.textContent=rv.fmt(v/tot,"pct");
    var hit=mk("rect",{x:lx-6,y:y-15,width:w-lx,height:22,fill:"transparent",class:"rv-hit"},row);hit.addEventListener("pointerenter",function(){now(h);show(i)});hit.addEventListener("pointerleave",function(){later(h,clear)});side.push(row)})}
  else legend(h,d.map(function(r){return String(r[o.label])}),{});
  // the slice in hand steps out along its middle, the rest step back
  var show=function(i){sl.forEach(function(x,j){x[0].classList.toggle("rv-act",j===i)});side.forEach(function(x,j){x.classList.toggle("rv-act",j===i)});g.classList.add("rv-scrub");var r=d[i],v=vals[i];
    if(cv)put(rv.fmt(v,o.format),String(r[o.label])+" · "+rv.fmt(v/tot,"pct"));else{tipShow(h,String(r[o.label]),[[rv.color(i),"",rv.fmt(v,o.format)+" · "+rv.fmt(v/tot,"pct")]],true);var m=sl[i][1];tipMove(h,cx+Math.cos(m)*R*.62,cy+Math.sin(m)*R*.62+offY(h,svg))}};
  var clear=function(){sl.forEach(function(x){x[0].classList.remove("rv-act")});side.forEach(function(x){x.classList.remove("rv-act")});g.classList.remove("rv-scrub");tipHide(h);restC()};
  scrub(h,d.length,show,clear);
})};
rv.donut=function(t,o){return rv.pie(t,Object.assign({},o,{donut:true}))};

rv.heatmap=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],xs=[],ys=[],hi=-Infinity,lo=Infinity;
  d.forEach(function(r){if(xs.indexOf(r[o.x])<0)xs.push(r[o.x]);if(ys.indexOf(r[o.y])<0)ys.push(r[o.y]);var v=num(r[o.value]);hi=Math.max(hi,v);lo=Math.min(lo,v)});
  var P={t:4,r:4,b:22,l:Math.max(24,Math.ceil(Math.max.apply(null,ys.map(function(y){return tw(String(y).slice(0,12))}).concat([0])))+12)};
  var cw=(w-P.l-P.r)/Math.max(1,xs.length),ch=(H-P.t-P.b)/Math.max(1,ys.length),g=mk("g",{class:"rv-axis"},svg);
  ys.forEach(function(y,j){var tx=mk("text",{x:P.l-8,y:P.t+j*ch+ch/2+4,"text-anchor":"end"},g);tx.textContent=String(y).slice(0,12)});
  var every=Math.max(1,Math.ceil(xs.length*40/(w-P.l-P.r)));xs.forEach(function(x,i){if(i%every)return;var tx=mk("text",{x:P.l+i*cw+cw/2,y:H-6,"text-anchor":"middle"},g);tx.textContent=String(x).slice(0,10)});
  d.forEach(function(r){var i=xs.indexOf(r[o.x]),j=ys.indexOf(r[o.y]),v=num(r[o.value]),k=hi>lo?(v-lo)/(hi-lo):1;var c=mk("rect",{x:P.l+i*cw+1.5,y:P.t+j*ch+1.5,width:Math.max(1,cw-3),height:Math.max(1,ch-3),rx:Math.min(5,cw/4),fill:"color-mix(in srgb,"+(o.color||"var(--rv-accent)")+" "+Math.round(8+k*92)+"%,transparent)",class:"rv-cell",style:"--i:"+(i+j*.5)},svg);hover(h,c,r[o.y]+" · "+r[o.x],[["",o.value||"",rv.fmt(v,o.format)]])});
})};

// a tiny inline line, its own range (it started at zero: 78…86 drew flat)
rv.sparkline=function(t,values,o){o=o||{};var h=host(t),w=o.width||96,H=o.height||24,vs=(values||[]).map(num),lo=Math.min.apply(null,vs.length?vs:[0]),hi=Math.max.apply(null,vs.length?vs:[1]);if(o.zero)lo=Math.min(0,lo);var ys=rv.scale(lo,hi,H-3,3);h.textContent="";
  var svg=mk("svg",{viewBox:"0 0 "+w+" "+H,width:w,height:H,class:"rv-spark"+(still()?"":" rv-in")},h);if(vs.length){var pts=vs.map(function(v,i){return [(vs.length<2?w/2:i*(w-6)/(vs.length-1)+3),ys(v)]}),p="M"+pts.map(function(q){return q[0].toFixed(1)+","+q[1].toFixed(1)}).join("L"),c=o.color||rv.color(0);
    mk("path",{d:p+"L"+pts[pts.length-1][0]+","+H+"L"+pts[0][0]+","+H+"Z",fill:grad(svg,c,.25,0),class:"rv-areafill"},svg);mk("path",{d:p,fill:"none",stroke:c,"stroke-width":1.75,"stroke-linecap":"round","stroke-linejoin":"round",pathLength:1,class:"rv-line"},svg);var e=pts[pts.length-1];mk("circle",{cx:e[0],cy:e[1],r:2.4,fill:c,class:"rv-dot",style:"--i:12"},svg)}return svg};

// ---- numbers that count up to their value: rv.count(el, 1234, {format});
// any element with data-rv-count="1234" (and data-rv-format) does it by itself
rv.count=function(t,to,o){o=o||{};var e=host(t),from=num(o.from),end=num(to),dur=o.duration||900;
  // as many decimals as the value has (0.0024 as a percent is 0,24 %, not 0,2 %)
  var dec=Math.min(3,(String(+(o.format==="pct"?end*100:end).toFixed(6)).split(".")[1]||"").length),fo={digits:o.digits==null?dec:o.digits},show=function(v){e.textContent=typeof o.format==="function"?o.format(v):rv.fmt(v,o.format,fo)};
  if(still()){show(end);return}var t0=null,step=function(ts){if(t0==null)t0=ts;var k=Math.min(1,(ts-t0)/dur);show(k>=1?end:from+(end-from)*(1-Math.pow(1-k,3)));if(k<1)requestAnimationFrame(step)};requestAnimationFrame(step)};
// ---- a number that rolls like a drum: each digit turns to
// its new place, new digits rise in; rv.roll(el, value, {format}) again rolls
// it on. data-rv-roll="1234" (and data-rv-format) does it by itself, and again
// whenever the attribute changes
rv.roll=function(t,v,o){o=o||{};var e=host(t),s=typeof v==="string"?v:typeof o.format==="function"?o.format(v):rv.fmt(num(v),o.format,o.digits!=null?{digits:o.digits}:undefined),prev=e._rs,first=prev==null,st=still(),go=[];
  if(prev===s&&e.querySelector(".rv-dg"))return e;e._rs=s;e.classList.add("rv-roll");e.textContent="";el("span","rv-sr",e,s);var n=s.length,m=first?0:prev.length;
  for(var i=0;i<n;i++){var c=s.charAt(i);if(c>="0"&&c<="9"){var pc=first?"0":prev.charAt(i-(n-m)),from=pc>="0"&&pc<="9"&&pc!==""?+pc:null,col=el("span","rv-dg",e),strip=el("span","rv-dgs",col);col.setAttribute("aria-hidden","true");for(var dd=0;dd<10;dd++)el("span",null,strip,String(dd));
      if(from==null&&!st)col.classList.add("rv-dgin");strip.style.transform="translateY("+(-(st||from==null?+c:from)*10)+"%)";
      if(!st&&from!=null&&from!==+c){strip.style.transitionDelay=(first?i*40:(n-1-i)*22)+"ms";go.push([strip,+c])}}
    else el("span","rv-ch",e,c).setAttribute("aria-hidden","true")}
  if(go.length){void e.offsetWidth;go.forEach(function(x){x[0].style.transform="translateY("+(-x[1]*10)+"%)"})}
  return e};
var autoCount=function(){if(!doc.querySelectorAll)return;[].forEach.call(doc.querySelectorAll("[data-rv-count]"),function(e){if(e._rvc)return;e._rvc=1;rv.count(e,e.getAttribute("data-rv-count"),{format:e.getAttribute("data-rv-format")||undefined})});
  var roll=function(e){var a=e.getAttribute("data-rv-roll");if(a==null||a===e._ra)return;e._ra=a;rv.roll(e,a.trim()!==""&&isFinite(+a)?+a:a,{format:e.getAttribute("data-rv-format")||undefined})};
  [].forEach.call(doc.querySelectorAll("[data-rv-roll]"),roll);
  if(window.MutationObserver&&!autoCount.mo){autoCount.mo=new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==="attributes")roll(m.target);else [].forEach.call(m.addedNodes,function(nd){if(nd.nodeType!==1)return;if(nd.hasAttribute("data-rv-roll"))roll(nd);[].forEach.call(nd.querySelectorAll("[data-rv-roll]"),roll)})})});autoCount.mo.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["data-rv-roll"]})}};
if(doc.readyState==="loading"&&doc.addEventListener)doc.addEventListener("DOMContentLoaded",autoCount);else setTimeout(autoCount,0);

// ---- a gauge: one value on a half circle, its number in the middle
rv.gauge=function(t,o){return mount(t,Object.assign({height:(o&&o.height)||170},o),function(svg,w,H,h,o){
  var lo=num(o.min),hi=o.max==null?1:num(o.max),v=Math.max(lo,Math.min(hi,num(o.value))),k=(v-lo)/((hi-lo)||1),R=Math.min(w/2-12,H-30),cx=w/2,cy=H-18,sw=Math.max(10,R*.16);
  var arc=function(a0,a1){var p=function(a){return (cx+R*Math.cos(a)).toFixed(2)+","+(cy+R*Math.sin(a)).toFixed(2)};return "M"+p(a0)+"A"+R+","+R+" 0 "+(a1-a0>Math.PI?1:0)+" 1 "+p(a1)};
  var col=o.color||(o.thresholds?(k>=(o.thresholds[1]||.9)?"var(--rv-bad)":k>=(o.thresholds[0]||.7)?"var(--rv-warn)":"var(--rv-ok)"):"var(--rv-fg)");
  mk("path",{d:arc(Math.PI,2*Math.PI),fill:"none",class:"rv-track-s","stroke-width":sw,"stroke-linecap":"round"},svg);
  var val=mk("path",{d:arc(Math.PI,2*Math.PI),fill:"none",stroke:col,"stroke-width":sw,"stroke-linecap":"round",pathLength:1,class:"rv-gauge",style:"--k:"+k.toFixed(4),"data-k":"gv","data-n":v},svg);
  var pv=prevN(o,"gv"),tv=mk("text",{x:cx,y:cy-8,"text-anchor":"middle",class:"rv-big rv-xl"},svg);rv.count(tv,v,{format:o.format,from:pv==null?lo:pv,duration:pv==null?900:650});
  if(o.label){var tl=mk("text",{x:cx,y:cy+12,"text-anchor":"middle",class:"rv-lbl"},svg);tl.textContent=o.label}
  hover(h,val,o.label||"",[[col,"",rv.fmt(v,o.format)+" / "+rv.fmt(hi,o.format)]]);
})};
// concentric rings: rv.rings(el, {data, label, value, max}) — progress toward each max
rv.rings=function(t,o){return mount(t,Object.assign({height:(o&&o.height)||200},o),function(svg,w,H,h,o){
  var d=o.data||[],cx=Math.min(w/2,H/2+8),cy=H/2,R=H/2-8,sw=Math.max(8,Math.min(16,R/(d.length*1.6+.5)));
  d.forEach(function(r,i){var rad=R-i*(sw+5),k=Math.max(0,Math.min(1,num(r[o.value])/(num(r[o.max||"max"])||1)));if(rad<=sw)return;
    mk("circle",{cx:cx,cy:cy,r:rad,fill:"none","stroke-width":sw,class:"rv-track-s"},svg);
    var c=mk("circle",{cx:cx,cy:cy,r:rad,fill:"none",stroke:rv.color(i),"stroke-width":sw,"stroke-linecap":"round",pathLength:1,transform:"rotate(-90 "+cx+" "+cy+")",class:"rv-gauge",style:"--k:"+k.toFixed(4)+";--i:"+i,"data-k":"rg\u0001"+r[o.label]},svg);
    hover(h,c,String(r[o.label]),[[rv.color(i),"",rv.fmt(r[o.value],o.format)+" / "+rv.fmt(r[o.max||"max"],o.format)+" · "+rv.fmt(k,"pct",{digits:0})]])});
  if(w<R*2+180)legend(h,d.map(function(r){return String(r[o.label])}),{});
  if(w>=R*2+180){var lx=cx+R+26;d.forEach(function(r,i){var y=cy-d.length*12+i*24+12;mk("rect",{x:lx,y:y-9,width:10,height:10,rx:5,fill:rv.color(i)},svg);var a=mk("text",{x:lx+18,y:y,class:"rv-lbl2"},svg);a.textContent=String(r[o.label]).slice(0,18);var b=mk("text",{x:w-8,y:y,"text-anchor":"end",class:"rv-lbl"},svg);b.textContent=rv.fmt(num(r[o.value])/(num(r[o.max||"max"])||1),"pct",{digits:0})})}
})};

// ---- a funnel: steps narrowing, each with its share of the first
rv.funnel=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],n=Math.max(1,d.length),top=num(d.length?d[0][o.value]:1)||1,rowH=Math.max(30,Math.min(46,((o.height||n*42)-8)/n)),Hn=n*rowH+6,lw=nameCol(d.map(function(r){return r[o.label]}),w,.32);svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  var span=w-lw-70,cx=lw+span/2;
  d.forEach(function(r,i){var v=num(r[o.value]),k=Math.max(.02,v/top),bw=span*k,y=3+i*rowH,g=mk("g",{},svg);
    mk("rect",{x:cx-bw/2,y:y+3,width:bw,height:rowH-6,rx:8,fill:grad(svg,rv.color(o.colors===false?0:i),1,.75),class:"rv-funnel",style:"--i:"+i,"data-k":"f\u0001"+r[o.label]},g);
    var tl=mk("text",{x:lw-10,y:y+rowH/2+4,"text-anchor":"end",class:"rv-lbl2"},g);tl.textContent=fit(r[o.label],lw-14);
    var tv=mk("text",{x:w-6,y:y+rowH/2+4,"text-anchor":"end",class:"rv-val",style:"--i:"+i},g);tv.textContent=i?rv.fmt(v/top,"pct",{digits:0}):rv.fmt(v,o.format);
    var hit=mk("rect",{x:0,y:y,width:w,height:rowH,fill:"transparent",class:"rv-hit"},g);hover(h,hit,String(r[o.label]),[[rv.color(i),"",rv.fmt(v,o.format)],["",i?"·":"",i?rv.fmt(v/num(d[i-1][o.value]||1),"pct",{digits:0})+" ←":""]].filter(function(x){return x[2]}))});
})};

// ---- a radar: each row a shape over the axes (keys)
rv.radar=function(t,o){return mount(t,Object.assign({height:(o&&o.height)||260},o),function(svg,w,H,h,o,draw){
  var d=o.data||[],ax=o.axes||Object.keys(d[0]||{}).filter(function(k){return k!==o.label}),n=Math.max(3,ax.length),cx=w/2,cy=H/2+4,R=Math.min(w,H)/2-28,hi=o.max||Math.max.apply(null,d.reduce(function(a,r){return a.concat(ax.map(function(k){return num(r[k])}))},[1]));
  var ang=function(i){return -Math.PI/2+i*2*Math.PI/n},pt=function(i,k){return [cx+R*k*Math.cos(ang(i)),cy+R*k*Math.sin(ang(i))]};
  var g=mk("g",{class:"rv-axis"},svg);[.25,.5,.75,1].forEach(function(k){mk("polygon",{points:ax.map(function(_,i){return pt(i,k).join(",")}).join(" "),fill:"none",class:"rv-gridline"},g)});
  ax.forEach(function(a,i){var p=pt(i,1);mk("line",{x1:cx,y1:cy,x2:p[0],y2:p[1],class:"rv-gridline"},g);var q=pt(i,1.13),tx=mk("text",{x:q[0],y:q[1]+4,"text-anchor":Math.abs(q[0]-cx)<6?"middle":q[0]>cx?"start":"end"},g);tx.textContent=String(a).slice(0,14)});
  var names=d.map(function(r,i){return String(o.label?r[o.label]:i+1)}),off=o._off||{};
  d.forEach(function(r,j){if(off[names[j]])return;var pts=ax.map(function(k,i){return pt(i,Math.max(0,Math.min(1,num(r[k])/hi)))});var sh=mk("polygon",{points:pts.map(function(p){return p.join(",")}).join(" "),fill:rv.color(j),"fill-opacity":.18,stroke:rv.color(j),"stroke-width":2,"stroke-linejoin":"round",class:"rv-radar",style:"transform-origin:"+cx+"px "+cy+"px;--i:"+j,"data-k":"rd\u0001"+names[j]},svg);
    hover(h,sh,names[j],ax.map(function(k){return [rv.color(j),k,rv.fmt(r[k],o.format)]}))});
  legend(h,names,o,draw);
})};

// ---- a treemap: shares as nested rectangles (squarified)
rv.treemap=function(t,o){return mount(t,Object.assign({height:(o&&o.height)||260},o),function(svg,w,H,h,o){
  var d=(o.data||[]).filter(function(r){return num(r[o.value])>0}).sort(function(a,b){return num(b[o.value])-num(a[o.value])}),tot=d.reduce(function(s,r){return s+num(r[o.value])},0)||1,out=[];
  var worst=function(row,len,scale){var s=0,mx=0,mn=Infinity;row.forEach(function(r){var a=num(r[o.value])*scale;s+=a;mx=Math.max(mx,a);mn=Math.min(mn,a)});var s2=s*s,l2=len*len;return Math.max(l2*mx/s2,s2/(l2*mn))};
  var lay=function(items,x,y,W,Hh){if(!items.length)return;var scale=W*Hh/items.reduce(function(s,r){return s+num(r[o.value])},0),len=Math.min(W,Hh),row=[items[0]],i=1;while(i<items.length&&worst(row.concat([items[i]]),len,scale)<=worst(row,len,scale)){row.push(items[i]);i++}
    var area=row.reduce(function(s,r){return s+num(r[o.value])*scale},0),thick=area/len,off=0;row.forEach(function(r){var a=num(r[o.value])*scale,l=a/thick;if(W>=Hh){out.push([r,x,y+off,thick,l])}else{out.push([r,x+off,y,l,thick])}off+=l});
    if(W>=Hh)lay(items.slice(i),x+thick,y,W-thick,Hh);else lay(items.slice(i),x,y+thick,W,Hh-thick)};
  lay(d,0,0,w,H);
  out.forEach(function(c,i){var r=c[0],g=mk("g",{class:"rv-tile",style:"--i:"+i},svg);var K="\u0001"+r[o.label],rc=mk("rect",{x:c[1]+1.5,y:c[2]+1.5,width:Math.max(0,c[3]-3),height:Math.max(0,c[4]-3),rx:8,fill:grad(svg,rv.color(i),1,.78),"data-k":"tm"+K},g);
    if(c[3]>64&&c[4]>34){var a=mk("text",{x:c[1]+10,y:c[2]+20,class:"rv-on-color","data-k":"ta"+K},g);a.textContent=String(r[o.label]).slice(0,Math.floor(c[3]/8));var b=mk("text",{x:c[1]+10,y:c[2]+36,class:"rv-on-color rv-dim","data-k":"tb"+K},g);b.textContent=rv.fmt(num(r[o.value])/tot,"pct")}
    hover(h,rc,String(r[o.label]),[[rv.color(i),"",rv.fmt(r[o.value],o.format)+" · "+rv.fmt(num(r[o.value])/tot,"pct")]])});
})};

// ---- a gantt: a bar per task between start and end (numbers or dates)
var tval=function(v){if(typeof v==="number")return v;var d=Date.parse(v);return isFinite(d)?d:num(v)};
rv.gantt=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],rowH=28,lw=nameCol(d.map(function(r){return r[o.label]}),w,.32),P={t:22,b:6},Hn=P.t+d.length*rowH+P.b;svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  var s=d.map(function(r){return tval(r[o.start])}),e=d.map(function(r){return tval(r[o.end])}),lo=Math.min.apply(null,s.concat(e.length?[]:[0])),hi=Math.max.apply(null,e.concat([lo+1]));
  var groups=[];if(o.group)d.forEach(function(r){if(groups.indexOf(r[o.group])<0)groups.push(r[o.group])});
  var dates=typeof (d[0]||{})[o.start]==="string"&&isFinite(Date.parse(d[0][o.start])),xs=rv.scale(lo,hi,lw,w-10),g=mk("g",{class:"rv-axis"},svg);
  var tk=dates?(function(){var out=[],n=5;for(var i=0;i<=n;i++)out.push(lo+(hi-lo)*i/n);return out})():xs.ticks(6);
  tk.forEach(function(v){var x=xs(v);mk("line",{x1:x,x2:x,y1:P.t-6,y2:Hn-P.b,class:"rv-gridline"},g);var tx=mk("text",{x:x,y:12,"text-anchor":"middle"},g);tx.textContent=dates?new Intl.DateTimeFormat(lang(),{day:"numeric",month:"short"}).format(new Date(v)):rv.fmt(v,o.format)});
  d.forEach(function(r,i){var y=P.t+i*rowH,x0=xs(s[i]),x1=xs(e[i]);var tl=mk("text",{x:lw-10,y:y+rowH/2+4,"text-anchor":"end",class:"rv-lbl2"},svg);tl.textContent=fit(r[o.label],lw-14);
    var c=o.group?rv.color(groups.indexOf(r[o.group])):rv.color(i);var b=mk("rect",{x:x0,y:y+6,width:Math.max(4,x1-x0),height:rowH-12,rx:(rowH-12)/2,fill:grad(svg,c,.85,1,true),class:"rv-hbar",style:"--i:"+i},svg);
    if(r[o.progress]!=null)mk("rect",{x:x0,y:y+6,width:Math.max(0,(x1-x0)*Math.max(0,Math.min(1,num(r[o.progress])))),height:rowH-12,rx:(rowH-12)/2,fill:"rgba(255,255,255,.22)",class:"rv-hbar",style:"--i:"+(i+.3)},svg);
    var fmtT=function(v){return dates?new Intl.DateTimeFormat(lang(),{day:"numeric",month:"short"}).format(new Date(v)):rv.fmt(v,o.format)};hover(h,b,String(r[o.label]),[["",fmtT(s[i])+" → "+fmtT(e[i]),r[o.progress]!=null?rv.fmt(num(r[o.progress]),"pct",{digits:0}):""]])});
})};

// ---- a histogram: values counted into bins
rv.histogram=function(t,o){o=o||{};var vals=(o.values||(o.data||[]).map(function(r){return r[o.x]})).map(num);var lo=Math.min.apply(null,vals.concat(vals.length?[]:[0])),hi=Math.max.apply(null,vals.concat(vals.length?[]:[1])),n=o.bins||Math.min(20,Math.max(5,Math.ceil(Math.sqrt(vals.length)))),bw=(hi-lo)/n||1,bins=[];for(var i=0;i<n;i++)bins.push({b:rv.fmt(lo+i*bw,o.format,{digits:bw>=10?0:bw>=1?1:2}),n:0});vals.forEach(function(v){var k=Math.min(n-1,Math.floor((v-lo)/bw));bins[k].n++});
  return rv.bar(t,Object.assign({},o,{data:bins,x:"b",y:"n",format:"num"}))};

// ---- a waterfall: a start, steps up and down, the end
rv.waterfall=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],P=PAD,run=0,bars=d.map(function(r){var v=num(r[o.value]),tot=!!r[o.total||"total"];var a=tot?0:run,b=tot?run:run+v;if(!tot)run+=v;return {r:r,a:a,b:tot?run:b,v:tot?run:v,tot:tot}});
  if(o.end!==false){bars.push({r:{},a:0,b:run,v:run,tot:true,end:true})}
  var lo=Math.min.apply(null,bars.map(function(x){return Math.min(x.a,x.b)}).concat([0])),hi=Math.max.apply(null,bars.map(function(x){return Math.max(x.a,x.b)}).concat([1])),dm=nice(lo,hi),labels=bars.map(function(x){return x.end?(o.endLabel||"="):x.r[o.label]}),F=frame(w,H,dm,o.format,labels);P=F.P;var ys=F.ys,bw=(w-P.l-P.r)/Math.max(1,bars.length);
  axes(svg,w,H,F,labels,function(i){return P.l+i*bw+bw/2});
  bars.forEach(function(x,i){var y0=ys(x.a),y1=ys(x.b),col=x.tot?"var(--rv-accent)":x.v>=0?"var(--rv-ok)":"var(--rv-bad)";
    var rect=mk("rect",{x:P.l+i*bw+bw*.18,y:Math.min(y0,y1),width:bw*.64,height:Math.max(1,Math.abs(y1-y0)),rx:4,fill:col,"fill-opacity":x.tot?1:.85,class:"rv-bar rv-wf",style:"--i:"+i,"data-k":"w\u0001"+(x.end?"=":x.r[o.label])},svg);
    if(i<bars.length-1){var yy=ys(x.b);mk("line",{x1:P.l+i*bw+bw*.82,x2:P.l+(i+1)*bw+bw*.18,y1:yy,y2:yy,class:"rv-link",style:"--i:"+i},svg)}
    hover(h,rect,x.end?(o.endLabel||"="):String(x.r[o.label]),[[col,"",(x.tot||x.v<0?"":"+")+rv.fmt(x.v,o.format)]])});
})};

// ---- a calendar: a square per day, weeks as columns (a year of activity)
rv.calendar=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],map={},lo=Infinity,hi=-Infinity,mx=0;d.forEach(function(r){var k=tval(r[o.date]);if(!isFinite(k))return;var day=Math.floor(k/864e5);map[day]=(map[day]||0)+num(r[o.value]);lo=Math.min(lo,day);hi=Math.max(hi,day)});for(var k in map)mx=Math.max(mx,map[k]);if(!isFinite(lo)){lo=hi=Math.floor(Date.now()/864e5)}
  var start=lo-((new Date(lo*864e5).getUTCDay()+6)%7),weeks=Math.ceil((hi-start+1)/7),L=24,T=16,gap=3,cell=Math.max(6,Math.min(18,(w-L-6)/weeks-gap)),Hn=T+7*(cell+gap)+4;svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  var g=mk("g",{class:"rv-axis"},svg),dn=[];for(var i=0;i<7;i++)dn.push(new Intl.DateTimeFormat(lang(),{weekday:"narrow",timeZone:"UTC"}).format(new Date((4+i)*864e5)));[0,2,4].forEach(function(i){var tx=mk("text",{x:L-6,y:T+i*(cell+gap)+cell-1,"text-anchor":"end"},g);tx.textContent=dn[i]});
  var lastM=-1;for(var wk=0;wk<weeks;wk++){var m=new Date((start+wk*7)*864e5).getUTCMonth();if(m!==lastM){lastM=m;var tx=mk("text",{x:L+wk*(cell+gap),y:10},g);tx.textContent=new Intl.DateTimeFormat(lang(),{month:"short",timeZone:"UTC"}).format(new Date((start+wk*7)*864e5))}
    for(var dd=0;dd<7;dd++){var day=start+wk*7+dd;if(day<lo||day>hi)continue;var v=map[day]||0,kk=mx?v/mx:0;var c=mk("rect",{x:L+wk*(cell+gap),y:T+dd*(cell+gap),width:cell,height:cell,rx:Math.min(4,cell/3),fill:v?"color-mix(in srgb,"+(o.color||"var(--rv-ok)")+" "+Math.round(22+kk*78)+"%,transparent)":"color-mix(in srgb,var(--rv-fg) 7%,transparent)",class:"rv-cell",style:"--i:"+(wk*.6+dd*.2)},svg);
      hover(h,c,new Intl.DateTimeFormat(lang(),{day:"numeric",month:"long",timeZone:"UTC"}).format(new Date(day*864e5)),[["",o.value||"",rv.fmt(v,o.format)]])}}
})};

// ---- bars and a line on one chart, the line on its own right axis
rv.combo=function(t,o){return mount(t,o,function(svg,w,H,h,o,draw){
  var d=o.data||[],bk=keysOf(o.bars),lk=keysOf(o.line||[]),all=bk.concat(lk),off=o._off||{},bks=bk.filter(function(k){return !off[k]}),lks=lk.filter(function(k){return !off[k]});
  // each axis its own range (the line's was 0…1 at least: a 3% rate lay flat on the floor)
  var bhi=Math.max.apply(null,d.reduce(function(a,r){return a.concat(bks.map(function(k){return num(r[k])}))},[0]))||1,lhi=Math.max.apply(null,d.reduce(function(a,r){return a.concat(lks.map(function(k){return num(r[k])}))},[0]))||1;
  var labels=d.map(function(r){return r[o.x]}),ld=nice(0,lhi),lt=rv.scale(ld[0],ld[1],0,1).ticks(5),lfmt=o.lineFormat||o.format,ltl=lt.map(function(v){return rv.fmt(v,lfmt)}),F=frame(w,H,nice(0,bhi),o.format,labels,{right:Math.max.apply(null,ltl.map(function(x){return tw(x)}).concat([0]))+14}),P=F.P,ys=F.ys,y2=rv.scale(ld[0],ld[1],H-P.b,P.t),bw=(w-P.l-P.r)/Math.max(1,d.length);
  axes(svg,w,H,F,labels,function(i){return P.l+i*bw+bw/2});
  var g2=mk("g",{class:"rv-axis"},svg);lt.forEach(function(v,i){var tx=mk("text",{x:w-P.r+10,y:y2(v)+4,"data-k":"t2\u0001"+v},g2);tx.textContent=ltl[i]});
  var gw=Math.min(bw*.64,bks.length<2?32:bks.length*22),pad=(bw-gw)/2;
  d.forEach(function(r,i){var col=mk("g",{class:"rv-col"},svg),bwid=gw/Math.max(1,bks.length);bks.forEach(function(k,j){var v=num(r[k]),J=all.indexOf(k);mk("path",{d:barPath(P.l+i*bw+pad+j*bwid+.5,ys(v),Math.max(1,bwid-(bks.length>1?3:1)),Math.max(1,ys(0)-ys(v)),Math.min(6,bwid/3),"up"),fill:grad(svg,rv.color(J),.9,.6),class:"rv-bar",style:"--i:"+i,"data-k":"b\u0001"+r[o.x]+"\u0001"+k},col)});
    var hit=mk("rect",{x:P.l+i*bw,y:P.t,width:bw,height:H-P.t-P.b,fill:"transparent",class:"rv-hit"},col);hover(h,hit,String(r[o.x]),bks.map(function(k){return [rv.color(all.indexOf(k)),k,rv.fmt(r[k],o.format)]}).concat(lks.map(function(k){return [rv.color(all.indexOf(k)),k,rv.fmt(r[k],lfmt)]})))});
  lks.forEach(function(k,jj){var J=all.indexOf(k),pts=d.map(function(r,i){return [P.l+i*bw+bw/2,y2(num(r[k]))]});if(!pts.length)return;mk("path",{d:"M"+pts.map(function(q){return q[0].toFixed(1)+","+q[1].toFixed(1)}).join("L"),fill:"none",stroke:rv.color(J),"stroke-width":2.5,"stroke-linejoin":"round","stroke-linecap":"round",pathLength:1,class:"rv-line",style:"--i:"+(jj+2),"data-k":"l\u0001"+k,"data-pts":ptsAttr(pts),"data-cv":"0"},svg);pts.forEach(function(q,i){mk("circle",{cx:q[0],cy:q[1],r:3.2,fill:"var(--rv-bg)",stroke:rv.color(J),"stroke-width":2,class:"rv-dot",style:"--i:"+i,"data-k":"d\u0001"+k+"\u0001"+d[i][o.x]},svg)})});
  legend(h,all,o,draw);
})};

// ---- box plots: each group's spread (min, quartiles, median, max, outliers)
var quart=function(v){v=v.slice().sort(function(a,b){return a-b});var q=function(p){var i=(v.length-1)*p,a=Math.floor(i);return v[a]+(v[Math.min(v.length-1,a+1)]-v[a])*(i-a)};var q1=q(.25),q3=q(.75),iq=q3-q1,lo=q1-1.5*iq,hi=q3+1.5*iq,inn=v.filter(function(x){return x>=lo&&x<=hi});return {q1:q1,med:q(.5),q3:q3,min:inn[0],max:inn[inn.length-1],out:v.filter(function(x){return x<lo||x>hi})}};
rv.boxplot=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=(o.data||[]).map(function(r){return {k:r[o.label||"label"],s:quart((r[o.values||"values"]||[]).map(num))}}),lo=Math.min.apply(null,d.map(function(x){return Math.min(x.s.min,Math.min.apply(null,x.s.out.concat([x.s.min])))}).concat([Infinity])),hi=Math.max.apply(null,d.map(function(x){return Math.max(x.s.max,Math.max.apply(null,x.s.out.concat([x.s.max])))}).concat([-Infinity]));if(!isFinite(lo)){lo=0;hi=1}
  var labels=d.map(function(x){return x.k}),F=frame(w,H,nice(lo,hi),o.format,labels),P=F.P,ys=F.ys,bw=(w-P.l-P.r)/Math.max(1,d.length);axes(svg,w,H,F,labels,function(i){return P.l+i*bw+bw/2});
  d.forEach(function(x,i){var cx=P.l+i*bw+bw/2,bwid=Math.min(56,bw*.5),g=mk("g",{class:"rv-box",style:"--i:"+i},svg),c=rv.color(i);
    mk("line",{x1:cx,x2:cx,y1:ys(x.s.max),y2:ys(x.s.q3),stroke:c,"stroke-width":1.5},g);mk("line",{x1:cx,x2:cx,y1:ys(x.s.q1),y2:ys(x.s.min),stroke:c,"stroke-width":1.5},g);
    [x.s.min,x.s.max].forEach(function(v){mk("line",{x1:cx-bwid/4,x2:cx+bwid/4,y1:ys(v),y2:ys(v),stroke:c,"stroke-width":1.5},g)});
    var b=mk("rect",{x:cx-bwid/2,y:ys(x.s.q3),width:bwid,height:Math.max(1,ys(x.s.q1)-ys(x.s.q3)),rx:6,fill:c,"fill-opacity":.22,stroke:c,"stroke-width":1.5},g);mk("line",{x1:cx-bwid/2,x2:cx+bwid/2,y1:ys(x.s.med),y2:ys(x.s.med),stroke:c,"stroke-width":2.5},g);
    x.s.out.forEach(function(v){mk("circle",{cx:cx,cy:ys(v),r:2.6,fill:"none",stroke:c,"stroke-width":1.2},g)});
    hover(h,b,String(x.k),[["",o.medianLabel||"med",rv.fmt(x.s.med,o.format)],["","Q1–Q3",rv.fmt(x.s.q1,o.format)+" – "+rv.fmt(x.s.q3,o.format)],["","min–max",rv.fmt(x.s.min,o.format)+" – "+rv.fmt(x.s.max,o.format)]])});
})};

// ---- before / after per row: two dots and the change between them
rv.dumbbell=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],rowH=30,lw=nameCol(d.map(function(r){return r[o.label]}),w,.32),Hn=d.length*rowH+30;svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  var vals=d.reduce(function(a,r){return a.concat([num(r[o.a]),num(r[o.b])])},[]),vlo=Math.min.apply(null,vals.length?vals:[0]),vhi=Math.max.apply(null,vals.length?vals:[1]),pad=(vhi-vlo)*.12||1,dm=nice(o.zero?Math.min(0,vlo):vlo-pad,vhi+pad),xs=rv.scale(dm[0],dm[1],lw,w-40),g=mk("g",{class:"rv-axis"},svg);
  xs.ticks(5).forEach(function(v){var x=xs(v);mk("line",{x1:x,x2:x,y1:20,y2:Hn,class:"rv-gridline"},g);var tx=mk("text",{x:x,y:12,"text-anchor":"middle"},g);tx.textContent=rv.fmt(v,o.format)});
  d.forEach(function(r,i){var y=26+i*rowH+rowH/2,a=num(r[o.a]),b=num(r[o.b]),up=b>=a,c=up?"var(--rv-ok)":"var(--rv-bad)",gg=mk("g",{class:"rv-row-g"},svg);
    var tl=mk("text",{x:lw-12,y:y+4,"text-anchor":"end",class:"rv-lbl2"},gg);tl.textContent=fit(r[o.label],lw-16);
    mk("line",{x1:xs(a),x2:xs(b),y1:y,y2:y,stroke:c,"stroke-width":3,"stroke-linecap":"round",pathLength:1,class:"rv-line",style:"--i:"+i},gg);
    mk("circle",{cx:xs(a),cy:y,r:5,fill:"var(--rv-bg)",stroke:"var(--rv-muted)","stroke-width":2,class:"rv-dot",style:"--i:"+i},gg);mk("circle",{cx:xs(b),cy:y,r:5.5,fill:c,class:"rv-dot",style:"--i:"+(i+2)},gg);
    var dv=mk("text",{x:Math.max(xs(a),xs(b))+10,y:y+4,class:"rv-val",style:"--i:"+i,fill:c},gg);dv.textContent=(up?"+":"")+rv.fmt(b-a,o.format);
    var hit=mk("rect",{x:0,y:y-rowH/2,width:w,height:rowH,fill:"transparent",class:"rv-hit"},gg);hover(h,hit,String(r[o.label]),[["var(--rv-muted)",o.aLabel||o.a,rv.fmt(a,o.format)],[c,o.bLabel||o.b,rv.fmt(b,o.format)]])});
})};

// ---- bullets: progress toward a target, with bands of how far is good
rv.bullet=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var d=o.data||[],rowH=38,lw=nameCol(d.map(function(r){return r[o.label]}),w,.32),Hn=d.length*rowH+4;svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  d.forEach(function(r,i){var mx=num(r[o.max||"max"])||Math.max(num(r[o.value]),num(r[o.target||"target"]))*1.2||1,xs=rv.scale(0,mx,lw,w-64),y=4+i*rowH,v=num(r[o.value]),tg=num(r[o.target||"target"]),gg=mk("g",{class:"rv-row-g"},svg);
    var tl=mk("text",{x:lw-12,y:y+rowH/2+4,"text-anchor":"end",class:"rv-lbl2"},gg);tl.textContent=fit(r[o.label],lw-16);
    [1,.75,.5].forEach(function(k,j){mk("rect",{x:lw,y:y+8,width:xs(mx*k)-lw,height:rowH-16,rx:5,fill:"color-mix(in srgb,var(--rv-fg) "+(4+j*3)+"%,transparent)"},gg)});
    var ok=!tg||v>=tg,c=o.color||(ok?"var(--rv-ok)":"var(--rv-fg)");mk("path",{d:barPath(lw,y+14,Math.max(2,xs(v)-lw),rowH-28,4,"right"),fill:c,class:"rv-hbar",style:"--i:"+i,"data-k":"bu\u0001"+r[o.label]},gg);
    if(tg){mk("line",{x1:xs(tg),x2:xs(tg),y1:y+6,y2:y+rowH-6,stroke:"var(--rv-fg)","stroke-width":2.5,"stroke-linecap":"round",class:"rv-fade",style:"--i:"+i},gg)}
    var tv=mk("text",{x:w-6,y:y+rowH/2+4,"text-anchor":"end",class:"rv-val",style:"--i:"+i},gg);tv.textContent=rv.fmt(v,o.format);
    var hit=mk("rect",{x:0,y:y,width:w,height:rowH,fill:"transparent",class:"rv-hit"},gg);hover(h,hit,String(r[o.label]),[[c,"",rv.fmt(v,o.format)]].concat(tg?[["var(--rv-fg)",o.targetLabel||"→",rv.fmt(tg,o.format)]]:[]))});
})};

// ---- a table you can sort, a bar in a number column, a tone for a status
rv.table=function(t,o){var h=host(t);o=o||{};var cols=o.columns||Object.keys((o.data||[])[0]||{}).map(function(k){return {key:k}}),sort=o.sort||null,dir=-1;
  var paint=function(first){h.textContent="";var tb=el("table","rv-table"+(first&&!still()?" rv-in":""),h),th=el("thead",null,tb),tr=el("tr",null,th);
    var mx={};cols.forEach(function(c){if(c.bar)mx[c.key]=Math.max.apply(null,(o.data||[]).map(function(r){return Math.abs(num(r[c.key]))}).concat([1]))});
    cols.forEach(function(c){var x=el("th",c.align==="right"||c.bar||c.format?"rv-num":null,tr);var b=el("button","rv-sort",x,c.label||c.key);b.type="button";if(sort===c.key)b.setAttribute("data-dir",dir>0?"asc":"desc");b.onclick=function(){if(sort===c.key)dir=-dir;else{sort=c.key;dir=-1}paint(false)}});
    var rows=(o.data||[]).slice();if(sort)rows.sort(function(a,b){var x=a[sort],y=b[sort];return (typeof x==="number"||typeof y==="number"?num(x)-num(y):String(x).localeCompare(String(y),lang()))*dir});
    var body=el("tbody",null,tb);rows.forEach(function(r,i){var row=el("tr",null,body);row.style.setProperty("--i",i);cols.forEach(function(c){var td=el("td",c.align==="right"||c.bar||c.format?"rv-num":null,row),v=r[c.key];
      if(c.tone){var tone=typeof c.tone==="function"?c.tone(v,r):c.tone[v];el("span","rv-tag"+(tone?" rv-"+tone:""),td,String(v))}
      else if(c.bar){var wrap=el("span","rv-cellbar",td),bar=el("i",null,wrap);bar.style.width=(Math.abs(num(v))/mx[c.key]*100).toFixed(1)+"%";el("b",null,wrap,rv.fmt(v,c.format))}
      else td.textContent=c.format?rv.fmt(v,c.format):String(v==null?"":v)})})};
  paint(true);return {update:function(data){o=Object.assign({},o,{data:data});paint(false)}}};

// ---- a tree: {name, children, value?} laid out left to right
rv.tree=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var root=o.data||{},leaves=0,depth=0;(function walk(n,dp){depth=Math.max(depth,dp);var ch=n.children||[];if(!ch.length)leaves++;ch.forEach(function(c){walk(c,dp+1)})})(root,0);
  var rowH=26,Hn=Math.max(60,leaves*rowH+22),lx=depth?(w-140)/depth:0,yi=0,nodes=[];svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  (function place(n,dp){var ch=n.children||[],y;if(!ch.length){y=18+yi*rowH+rowH/2;yi++}else{var ys=ch.map(function(c){return place(c,dp+1)});y=(ys[0]+ys[ys.length-1])/2;ch.forEach(function(c,k){var x0=10+dp*lx,x1=10+(dp+1)*lx;mk("path",{d:"M"+(x0+5)+","+y+"C"+((x0+x1)/2)+","+y+" "+((x0+x1)/2)+","+ys[k]+" "+(x1-5)+","+ys[k],fill:"none",class:"rv-edge",pathLength:1,style:"--i:"+dp},svg)})}nodes.push([n,dp,y]);return y})(root,0);
  nodes.forEach(function(z,i){var n=z[0],x=10+z[1]*lx,y=z[2],leaf=!(n.children||[]).length,g=mk("g",{class:"rv-node",style:"--i:"+z[1]},svg);mk("circle",{cx:x,cy:y,r:leaf?4:5.5,fill:leaf?"var(--rv-bg)":rv.color(z[1]),stroke:rv.color(z[1]),"stroke-width":2},g);var tx=mk("text",leaf?{x:x+10,y:y+4,class:"rv-lbl2"}:{x:x,y:y-11,"text-anchor":z[1]?"middle":"start",class:"rv-lbl2 rv-strong rv-halo"},g);tx.textContent=String(n.name).slice(0,28)+(n.value!=null?"  ":"");if(n.value!=null){var tv=mk("tspan",{class:"rv-lbl"},tx);tv.textContent=rv.fmt(n.value,o.format)}hover(h,g,String(n.name),n.value!=null?[["","",rv.fmt(n.value,o.format)]]:[])});
})};

// ---- a flow diagram: {nodes: [{id, label, tone}], edges: [[from, to, label]]},
// laid out in columns from the starts, edges drawn after the boxes
rv.flow=function(t,o){return mount(t,o,function(svg,w,H,h,o){
  var N=(o.nodes||[]).map(function(n){return typeof n==="string"?{id:n,label:n}:n}),E=o.edges||[],ix={},col={};N.forEach(function(n,i){ix[n.id]=i});
  var into={};E.forEach(function(e){into[e[1]]=(into[e[1]]||0)+1});N.forEach(function(n){if(!into[n.id])col[n.id]=0});
  // edges that loop back (found walking from the starts) don't push columns
  var back={},seen={},stack={},out={};E.forEach(function(e,i){(out[e[0]]=out[e[0]]||[]).push(i)});
  var dfs=function(id){seen[id]=stack[id]=1;(out[id]||[]).forEach(function(i){var to=E[i][1];if(stack[to])back[i]=1;else if(!seen[to])dfs(to)});stack[id]=0};
  N.forEach(function(n){if(col[n.id]===0)dfs(n.id)});N.forEach(function(n){if(!seen[n.id]){col[n.id]=0;dfs(n.id)}});
  // each node one column after the furthest node pointing at it
  for(var pass=0;pass<N.length;pass++)E.forEach(function(e,i){if(back[i]||col[e[0]]==null)return;var c=col[e[0]]+1;if(col[e[1]]==null||col[e[1]]<c)col[e[1]]=c});
  N.forEach(function(n){if(col[n.id]==null)col[n.id]=0});
  var ncol=Math.max.apply(null,N.map(function(n){return col[n.id]}).concat([0]))+1,rows={};N.forEach(function(n){(rows[col[n.id]]=rows[col[n.id]]||[]).push(n)});var mrow=Math.max.apply(null,Object.keys(rows).map(function(k){return rows[k].length}).concat([1]));
  var loops=E.some(function(e,i){return back[i]}),M=loops?26:6,minGap=Math.max(36,Math.max.apply(null,E.filter(function(e,i){return e[2]&&!back[i]}).map(function(e){return tw(String(e[2]).slice(0,18))+30}).concat([0]))),bw=Math.max(70,Math.min(150,(w-12-(ncol-1)*minGap)/ncol)),bh=40,gx=(w-ncol*bw)/Math.max(1,ncol),Hn=mrow*(bh+22)-22+2*M,pos={};svg.setAttribute("viewBox","0 0 "+w+" "+Hn);svg.setAttribute("height",Hn);
  Object.keys(rows).forEach(function(c){var list=rows[c],top=M+((Hn-2*M)-list.length*(bh+22)+22)/2;list.forEach(function(n,k){pos[n.id]=[gx/2+c*(bw+gx),top+k*(bh+22)]})});
  var defs=svg.querySelector("defs")||mk("defs",{},svg),mid="rva"+(++uid),m=mk("marker",{id:mid,viewBox:"0 0 10 10",refX:9,refY:5,markerWidth:7,markerHeight:7,orient:"auto-start-reverse"},defs);mk("path",{d:"M0 0 10 5 0 10z",fill:"var(--rv-muted)"},m);
  E.forEach(function(e,i){var a=pos[e[0]],b=pos[e[1]];if(!a||!b)return;var x0=a[0]+bw,y0=a[1]+bh/2,x1=b[0],y1=b[1]+bh/2,lx,ly,p;
    if(back[i]||x1<=x0){
      // a loop back goes round the outside: over the top from the upper half, under the bottom from the lower
      var up=a[1]+bh/2<=Hn/2,yy=up?4:Hn-4,sy=up?a[1]:a[1]+bh,ty=up?b[1]:b[1]+bh,sx=a[0]+bw/2,tx2=b[0]+bw/2;
      p="M"+sx+","+sy+"C"+sx+","+yy+" "+sx+","+yy+" "+(sx+tx2)/2+","+yy+"S"+tx2+","+yy+" "+tx2+","+(ty+(up?-2:2));lx=(sx+tx2)/2;ly=yy+(up?12:-5)}
    else{p="M"+x0+","+y0+"C"+(x0+gx/2)+","+y0+" "+(x1-gx/2)+","+y1+" "+(x1-2)+","+y1;lx=(x0+x1)/2;ly=(y0+y1)/2+4}
    mk("path",{d:p,fill:"none",class:"rv-edge",pathLength:1,"marker-end":"url(#"+mid+")",style:"--i:"+(col[e[0]]+1)},svg);if(e[2]){var tx=mk("text",{x:lx,y:ly,"text-anchor":"middle",class:"rv-lbl rv-halo rv-fade",style:"--i:"+i},svg);tx.textContent=String(e[2]).slice(0,18)}});
  N.forEach(function(n){var p=pos[n.id],tone=n.tone?"var(--rv-"+n.tone+")":"var(--rv-border)",g=mk("g",{class:"rv-node",style:"--i:"+col[n.id]},svg);var r=mk("rect",{x:p[0],y:p[1],width:bw,height:bh,rx:n.shape==="pill"?bh/2:10,fill:"var(--rv-card)",stroke:tone,"stroke-width":n.tone?1.6:1},g);
    if(n.tone)mk("rect",{x:p[0],y:p[1],width:bw,height:bh,rx:n.shape==="pill"?bh/2:10,fill:tone,"fill-opacity":.1},g);
    var t1=mk("text",{x:p[0]+bw/2,y:p[1]+(n.sub?17:24),"text-anchor":"middle",class:"rv-lbl2 rv-strong"},g);t1.textContent=String(n.label||n.id).slice(0,Math.floor(bw/7));if(n.sub){var t2=mk("text",{x:p[0]+bw/2,y:p[1]+31,"text-anchor":"middle",class:"rv-lbl"},g);t2.textContent=String(n.sub).slice(0,Math.floor(bw/6))}
    hover(h,r,String(n.label||n.id),n.sub?[["","",String(n.sub)]]:[])});
})};
// errors in a helper's call reach the card with their message (BOOT `_wrap`)
if(rv._wrap)rv._wrap();
})();
