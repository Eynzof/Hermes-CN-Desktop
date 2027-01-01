const diskCode = `
uniform vec2 vp,anchor;
uniform mat3 axes;
uniform float radius;
vec2 project(vec3 p){
 return ( (anchor+radius*(axes*p).xy)/vp*2.-1.)*vec2(1.,-1.);
}
`;
// The same mask controls direct light and density deposited into the nebula.
const filterCode = `
layout(location=2) in float dimmed;
float visibility(){return mix(1.,.14,dimmed);}
`;
export const plotVertex = `#version 300 es
precision highp float;
${diskCode}
${filterCode}
layout(location=0)in vec4 datum;
layout(location=1)in vec4 tint;
uniform float pixelRatio,fade,clock,day,lightMode,magnify;
out vec3 rgb;
out float d,opacity;
void main(){
 d=datum.w;
 vec3 p=axes*datum.xyz;
 gl_Position=vec4(project(datum.xyz),0.,1.);
 float birth=clamp((day-tint.a+1.)*.52,.0,1.);
 if(tint.a<=1.||day<0.)birth=1.;
 float rnd=fract(dot(datum.xy,vec2(158.12,374.331)));
 float flutter=.92+.08*sin(clock*1.12+173.*rnd);
 float px=mix(1.,1.24,clamp(p.z+.18,0.,1.))*magnify;
 if(d>0.){
   rgb=tint.rgb;
   float amp=smoothstep(.27,1.66,d)*.52+.43;
   opacity=fade*birth*flutter*amp*(.58+.54*rnd);
   if(lightMode<.5)opacity*=mix(.36,1.,smoothstep(.015,.115,length(datum.xy)));
   if(lightMode>.5){
     rgb=tint.b<.69?vec3(.72,.364,.105):mix(vec3(.054,.114,.255),vec3(.23,.33,.565),rnd);
     gl_PointSize=max(1.55,d*px*1.42*pixelRatio);
   }else gl_PointSize=max(2.8,d*px*5.4*pixelRatio);
 }else{
   rgb=tint.rgb;
   gl_PointSize=(d< -1.5?148.:86.*abs(d))*pixelRatio*sqrt(magnify);
   opacity=fade*birth;
 }
 opacity*=visibility();
}`;
export const plotFrag = `#version 300 es
precision highp float;
in vec3 rgb;
in float d,opacity;
uniform float lightMode;
out vec4 color;
void main(){
 vec2 xy=gl_PointCoord*2.-1.;
 float r2=dot(xy,xy);
 if(r2>1.)discard;
 if(d>0.){
   if(lightMode>.5){
     float a=1.-smoothstep(.08,.9,r2);
     color=vec4(rgb,opacity*(.88*a+.1));
   }else{
     float core=exp(-r2*42.);
     float v=.97*core+.164*exp(-r2*9.6)+.032*exp(-r2*3.7);
     color=vec4(mix(rgb,vec3(1),.28*core)*v*opacity,.29*v*opacity);
   }
   return;
 }
 float r=sqrt(r2);
 bool home=d< -1.5;
 float sp=exp(-abs(xy.x)*86.-r*5.)+exp(-abs(xy.y)*119.-r*3.68);
 float g=exp(-r2*310.);
 if(lightMode>.5){
   vec3 ink=home?vec3(.81,.39,.04):mix(vec3(.057,.142,.35),rgb,.18);
   float a=.14*exp(-r2*13.)+1.-smoothstep(.07,.105,r);
   vec3 col=mix(ink,vec3(1),.72*(1.-smoothstep(.012,.046,r)));
   color=vec4(col,opacity*(a+.71*sp));
 }else{
   float glow=.136*exp(-r2*5.)+.32*exp(-r*6.)+.56*exp(-r*13.);
   vec3 c=rgb*(glow+1.14*sp)+vec3(.97,1.,1.)*(1.48*g+.55*exp(-r2*132.));
   color=vec4(c*opacity*(1.-smoothstep(.87,1.,r)),opacity*exp(-r2*39.)*.56);
 }
}`;
export const depositVertex = `#version 300 es
precision highp float;
${filterCode}
layout(location=0) in vec4 datum;
out float weight;
uniform float bandwidth;
void main(){
 gl_Position=vec4(datum.xy/1.28,0.,1.);
 gl_PointSize=bandwidth;
 weight=visibility();
}`;
export const depositFrag = `#version 300 es
precision highp float;
in float weight;
out vec4 color;
void main(){
 vec2 p=gl_PointCoord*2.-1.;
 float d=dot(p,p);
 color=weight*vec4(.213,.037,.010,0.)*exp(vec4(-124.,-16.,-3.,0.)*d);
}`;
export const cloudVertex = `#version 300 es
precision highp float;
${diskCode}
out vec2 pos;
void main(){
 pos=vec2(gl_VertexID%2==0?-1.28:1.28,gl_VertexID<2?-1.28:1.28);
 gl_Position=vec4(project(vec3(pos,0.)),.0,1.);
}`;
export const cloudFrag = `#version 300 es
precision highp float;
in vec2 pos;
uniform sampler2D density,grain;
uniform float fade,lightMode,strength;
out vec4 color;
void main(){
 vec2 p=pos;
 float r=length(p);
 vec2 uv=.5+p/2.56;
 vec3 diffuse=textureLod(density,uv,4.35).rgb;
 float wide=textureLod(density,uv,5.72).b;
 vec2 lane=p;
 vec3 warp=texture(grain,p*.86).rgb-.5;
 vec2 tex=lane*.57+warp.xy*.043;
 vec3 mist=texture(grain,tex+.316).rgb;
 vec3 fine=texture(grain,tex*2.69+.051).rgb;
 vec3 sample1=texture(density,uv+.005*warp.yz+.0016*(fine.xy-.5)).rgb;
 float obscurity=smoothstep(.46,.76,mist.r*.68+.32*fine.g);
 float grainy=clamp(.28+1.76*(warp.z+.5),.18,2.);
 float seed=texture(grain,p*2.4).b;
 float vapor=dot(sample1,vec3(.46,.38,.31))+.275*diffuse.g;
 float bloom=(.81*diffuse.b+.81*wide);
 float core=smoothstep(.036,.75,diffuse.b)*exp(-6.8*r);
 float pink=smoothstep(.553,.82,.66*mist.g+.34*fine.r);
 float light=(.72+1.09*(fine.r-.42))*(1.-obscurity*.91)*(.51+.87*mist.g);
 float d=vapor*light;
 vec3 blue=mix(vec3(.22,.43,.93),vec3(.65,.76,1.),smoothstep(.18,.8,vapor));
 blue=mix(blue,vec3(1.,.36,.595),pink*.91);
 float ember=1.-smoothstep(.09,.352,r+warp.g*.078);
 vec3 emission=mix(blue,vec3(1.,.665,.376),ember);
 float grit=(.61+.52*grainy+.44*(seed-.5));
 vec3 c=emission*(d*.98+sample1.r*.25)*grit;
 c+=bloom*mix(vec3(.102,.178,.45),vec3(.46,.20,.055),ember)*(.77-.43*obscurity);
 c+=core*vec3(.83,.442,.139)*(.87-.5*obscurity)+vec3(.9,.71,.51)*core*exp(-r*10.);
 c*=.81/(1.+.938*max(c.r,c.b));
 c+=vec3(.05,.073,.16)*wide+core*vec3(.248,.109,.037)*(.73+.45*mist.g);
 if(lightMode>.5){
   vec3 ink=mix(vec3(.66,.52,.254),vec3(.11,.39,.697),ember);
   c=ink*(d*.42*grit+sample1.r*.16+bloom*.069)+core*vec3(.02,.12,.29);
 }
 float edge=1.-smoothstep(1.12,1.28,max(abs(p.x),abs(p.y)));
 color=vec4(c*edge*fade*strength*smoothstep(.0,.014,sample1.r+sample1.b+diffuse.g),1.);
}`;
// Orthographic analytic geometry. Depth in screen units, positive towards the camera.
export const quadVertex = `#version 300 es
precision highp float;
uniform vec2 vp;
uniform vec4 center;
uniform float span;
out vec2 q;
void main(){
 vec2 corner=vec2(gl_VertexID==1||gl_VertexID==3?1.:-1., gl_VertexID>=2?1.:-1.);
 q=span*corner;
 gl_Position=vec4((center.xy/vp*2.-1.)*vec2(1,-1)+q*center.w*2./vp,0.,1.);
}`;
export const shared = `#version 300 es
precision highp float;
in vec2 q;
out vec4 color;
uniform vec2 vp;
uniform vec4 center;
uniform float time,lightMode,fade;
uniform vec3 hue;
uniform sampler2D gas,granule,stone;
#define PI 3.14159265
#define TAU 6.28318531
#define WHITE vec3(1)
#define SAT(x) clamp(x,0.,1.)
float sq(float x){return x*x;}
float rand(vec2 p){ vec3 a=fract(p.xyx*vec3(.1031,.11369,.13787));a+=dot(a,a.yzx+19.19);return fract((a.x+a.y)*a.z); }
vec2 uv(vec3 p,float rot){
 return vec2(.5+atan(p.x,p.z)/TAU+rot,.5-asin(clamp(p.y,-1.,1.))/PI);
}
mat2 spin(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
float depth(float z){return clamp(.5-(center.z+z*center.w)/120000.,0.,1.);}
`;
export const background =
  shared +
  `
uniform vec2 shift;
uniform float macro;
void main(){
 if(lightMode>.5){color=vec4(1);return;}
 // No photographic sky or painted cloud mask.
 float vignette=1.-.31*smoothstep(.37,1.3,length(q));
 vec3 c=vec3(.014,.026,.058)*vignette+vec3(.002,.004,.008);
 color=vec4(c+(rand(gl_FragCoord.xy)-.5)*.006,1);
}`;
export const starHalo =
  shared +
  `
uniform float seed;
float field(vec2 p){
 return texture(granule,p).r;
}
void main(){
 float r=length(q),d=max(0.,r-1.);
 if(r<.985||r>5.95)discard;
 vec2 n=q/r;
 float a=atan(n.y,n.x);
 float t=time*.045+seed;
 float f=field(.5+.224*n+vec2(t*.052,.09+.013*d));
 float ray=field(.5+n*.46+vec2(t*.01,.04+.013*d));
 float lines=.43+.35*sin(21.*a+sin(11.*a+t)*3.)+.21*cos(55.*a+sin(6.*a-t)*7.4);
 float arc=exp(-35.*d);
 float streamer=pow(max(.05,1.5*ray+.22*f+.23*lines-.15),2.6);
 float shafts=(.11*pow(max(0.,cos(a*4.+.16)),58.)+.14*pow(abs(cos(a*2.+.16)),180.))*exp(-d*.82);
 float core=(.87*exp(-d*6.8)+.31*exp(-d*2.1)+.168*exp(-d*1.04)+.041*exp(-d*.5));
 float facula=exp(-d*(10.-4.*f))*(.16+.78*streamer);
 float bloom=core*(.63+.225*streamer)+facula+shafts+arc;
 // Blades of light and noisy loop prominences edge the photosphere.
 float l=0.;
 if(d<.57){
   float b=abs(fract((a+.08*sin(a*9.))*1.91+.13)-.5);
   float h=(.06+.108*sq(sin(4.*a+1.6+t))+.034*lines)*sqrt(max(0.,1.-sq(b*2.)));
   l=exp(-abs(d-h+(.51-ray)*.09)*128.)*.55*sq(f)*smoothstep(.35,.63,ray);
 }
 vec3 hot=mix(hue*hue,hue,.24+.67*exp(-d*2.));
 vec3 c=hot*(bloom+1.75*l)+hue*vec3(1.,.83,.65)*arc*.26;
 if(lightMode>.5){
  float st=exp(-d*4.2)*(.24+.73*streamer)*(.62+.38*cos(a*184.));
  c=(vec3(.65)-.52*hue)*(.48*st+.44*l+.23*exp(-d*1.4));
 }
 float edge=1.-smoothstep(4.8,5.95,r);
 color=vec4(c*fade*edge,1);
}`;
export const starDisk =
  shared +
  `
uniform float seed;
void main(){
 float r=length(q),aa=max(.001,fwidth(r));
 if(r>1.+aa)discard;
 float z=sqrt(max(.0,1.-r*r));
 vec3 n=normalize(vec3(q,z));
 vec2 u=uv(n,seed+time*.003);
 float a=texture(granule,u).r;
 float b=texture(granule,u*vec2(2.,1.2)+vec2(.007*time,0)).r;
 float c=texture(granule,u*.58+.16).r;
 float w=(a-.49)*1.46+.51*(b-.5)+.57*(c-.48);
 float gran=(rand(gl_FragCoord.xy)-.5)*.08;
 float h=SAT(.34+.31*z+w+gran);
 vec3 s=mix(hue*hue*.53,hue*1.06,smoothstep(.0,.42,h));
 s=mix(s,WHITE*1.035,smoothstep(.365,1.09,h));
 s+=vec3(.15,.086,.021)*smoothstep(.7,1.,h)+hue*(.08+.11*z);
 s+=WHITE*.72*exp(-z*10.);
 if(lightMode>.5){
  vec3 copper=mix(hue*.71,vec3(.21,.33,.53),.24);
  float tint=.24+.66*SAT(.29+.56*z+w);
  float line=pow(.5+.5*cos((q.y-.4*q.x+.01*w)*center.w*3.5),5.);
  s=mix(copper*.73,mix(hue,WHITE,.77),tint)-.13*line*(1.-z);
  s=mix(s,copper,.84*exp(-z*7.));
 }
 color=vec4(s,fade*(1.-smoothstep(1.-aa*.72,1.+aa*.72,r)));
 gl_FragDepth=depth(z);
}`;
const surfaceCommon =
  shared +
  `
uniform vec3 sun;
uniform float tilt,opening,rotation;
uniform int kind,rings;
vec3 axis(){return vec3(-sin(tilt),cos(tilt),0.)*sqrt(1.-opening*opening)+vec3(0,0,opening);}
float rand1(float x){return fract(39.16731*fract(x*.1031)*fract(x*.143901+17.37));}
float strip(float t,float f) {
 float k=floor(t*f);
 return mix(rand1(k),rand1(k+1.),smoothstep(.0,1.,fract(t*f)));
}
float layer(float r,float lo,float hi,float aa){return smoothstep(lo-aa,lo+aa,r)*(1.-smoothstep(hi-aa,hi+aa,r));}
vec2 ringsAt(float r,float pix) {
 // A translucent inner sheet, bright dense middle, gaps, colder outer ice.
 float t=(r-1.23)/.94;
 float w=max(.00064,pix*.56);
 float grains=strip(r,138.)*.44+strip(r,64.)*.26+strip(r,440.)*.30;
 float d=.22*layer(t,.0,.205,w)+.57*layer(t,.21,.288,w);
 d+=.88*layer(t,.289,.639,w)+.16*layer(t,.64,.704,w);
 d+=.64*layer(t,.707,.943,w)+.49*layer(t,.953,.987,w)+.74*layer(t,.997,1.,w);
 d+=.39*layer(t,.11,.12,w)+.28*layer(t,.192,.2,w)+.2*layer(t,.585,.64,w);
 if(rings<3)d*=1.-.93*smoothstep(.65,.722,t);
 if(rings<2)d*=1.-.91*smoothstep(.374,.397,t);
 float detail=1.-smoothstep(.003,.028,pix);
 float bands=.88+.22*sin(76.*t)+detail*(.16*sin(t*314.)+.18*sin(t*710.)+.1*sin(t*1509.));
 float fine=mix(.54,grains,detail);
 float opacity=(d*(.57+.81*fine)*(.86+.14*bands));
 return vec2(SAT(opacity),.69+.43*fine+.12*bands);
}
`;
export const planet =
  surfaceCommon +
  `
// Crater relief in two frequency bands. Evaluate in the local rotating moon chart.
float maria(vec2 st,vec3 n,vec3 light) {
 vec2 cell=floor(st),u=fract(st)-.5;
 vec2 centered=u-.34*(vec2(rand(cell-2.),rand(cell+7.))-.5);
 float r=length(centered)/(.095+.228*rand(cell+.481));
 float bowl=(smoothstep(.44,.91,r)-smoothstep(.91,1.22,r));
 float lip=exp(-sq((r-1.)*6.));
 float facing=dot(normalize(centered+1.e-5),vec2(light.x,-light.y));
 return (-bowl*.47+lip*.35)*facing*(.45+.55*n.z)+.105*lip-.114*(1.-smoothstep(.55,.95,r));
}

void main(){
 float r=length(q),pixel=max(.0001,fwidth(r));
 if(r>1.122+pixel)discard;
 float z=sqrt(max(0.,1.-r*r));
 vec3 n=normalize(vec3(q,z));
 vec3 ax=axis();
 vec3 local=vec3(spin(-tilt)*n.xy,n.z);
 local.yz=mat2(sqrt(1.-opening*opening),-opening,opening,sqrt(1.-opening*opening))*local.yz;
 vec2 coords=uv(local,rotation);
 vec3 g=texture(gas,coords).rgb;
 vec3 s=texture(stone,coords).rgb;
 float rocky=s.r+.19*(s.b-.5);
 float clouds=smoothstep(.405,.872,s.g);
 vec3 albedo=g;
 float ocean=0.;
 if(kind==1) {
   ocean=1.-smoothstep(.423,.445,rocky);
   albedo=mix(vec3(.028,.193,.34),vec3(.1,.787,.79),smoothstep(.22,.46,rocky));
   albedo=mix(mix(vec3(.08,.28,.21),vec3(.78,.755,.533),SAT(rocky*1.5-.57)),albedo,ocean);
   albedo=mix(albedo,vec3(.955,.99,1.),pow(clouds,1.73)*.89);
 } else if(kind==2) {
   albedo=mix(vec3(.302,.086,.045),vec3(1.,.68,.419),SAT(.21*clouds+rocky*.96+(s.b-.4)*.37));
   albedo=mix(albedo,vec3(1.,.89,.813),smoothstep(.68,.97,s.r));
 } else if(kind==3||kind==5) {
   albedo=mix(vec3(.176,.197,.246),vec3(.98,.97,.916),SAT(rocky+.12*clouds+.49*(s.b-.445)));
 } else if(kind==4) {
   albedo=mix(vec3(.25,.22,.56),vec3(.88,.82,.97),SAT(g.r*.63+rocky*.47+.17*clouds));
 }
 if(kind==5){
    vec2 st=coords*vec2(34.,17.);
    float relief=maria(st,n,sun)+.62*maria(st*2.27,n,sun);
    albedo=clamp(albedo+relief+(.14*rand(floor(st*22.))-.07),.08,1.);
 }
 float intensity=dot(n,sun);
 float bump=(kind==0||kind==4)?0.:.24;
 float grad=texture(stone,coords+vec2(.0015,-.0016)).r-s.r;
 float diff=clamp(intensity+bump*grad,-1.,1.);
 float pen=smoothstep(-.125,.115,diff);
 float lambert=pow(max(0.,diff+.077),.56)*pen;
 // Ring shadow on the globe by intersecting a ray from the surface toward the star.
 float elevation=dot(ax,sun);
 float t=-dot(ax,n)/(abs(elevation)<.001?.001:elevation);
 float ringShadow=0.;
 if(t>0.&&rings>0) ringShadow=.8*ringsAt(length(n+sun*t),.004).x;
 vec3 atmospheric=kind==2?vec3(.99,.49,.21):kind==1?vec3(.16,.87,.99):kind==4?vec3(.62,.61,.99):vec3(.242,.594,.98);
 float rim=pow(1.-z,3.55);
 float fres=pow(1.-z,1.92);
 float side=SAT(intensity*.72+.415);
 float air=kind==3||kind==5?.23:1.;
 float sheen=pow(max(0.,dot(n,normalize(sun+vec3(0,0,1)))),38.)*ocean;
 vec3 night=vec3(.009,.016,.035)+albedo*vec3(.036,.071,.127)*(.7+.63*max(0.,-intensity));
 vec3 bounced=atmospheric*(.036+.052*fres)*(1.-pen);
 vec3 lit=albedo*vec3(1.14,1.108,1.074)*lambert*(1.-ringShadow);
 vec3 radiance=lit+night+bounced+atmospheric*air*(.31*fres+.45*rim)*(.11+1.68*side)+sheen*.6;
 radiance+=vec3(.85,.945,1.)*smoothstep(.77,1.,rim)*side;
 float aa=1.-smoothstep(1.-pixel*.7,1.+pixel*.7,r);
 float halo=air*exp(-max(0.,r-1.)*51.)*sq(side);
 if(lightMode>.5){
   float lines=pow(.5+.5*sin(center.w*(q.x+q.y*.58)*3.31+1.9*rocky),5.);
   vec3 pigment=mix(albedo*vec3(.77,.83,.89),WHITE,.27);
   radiance=pigment*(.57+.50*lambert)*(1.-.43*ringShadow)+.055+.095*side+sheen*.24;
   radiance+=.12*rim;
   radiance-=mix(.04,.125,1.-pen)*lines*(.66+.34*z);
   radiance=mix(radiance,mix(atmospheric,vec3(.04,.1,.2),.7),.72*exp(-z*8.));
   halo=0.;
 }
 color=vec4(r>1.?mix(radiance,atmospheric,.78):radiance,fade*max(aa,.75*halo));
 gl_FragDepth=r>1.?0.999:depth(z);
}`;
export const ring =
  surfaceCommon +
  `
void main(){
 vec3 ax=axis();
 vec3 p=vec3(q,-dot(q,ax.xy)/ax.z);
 float r=length(p);
 float w=fwidth(r);
 if(r<1.193||r>2.21)discard;
 vec2 band=ringsAt(r,w);
 if(band.x<.001)discard;
 // Incoming parallel rays make a soft shadow behind the planet.
 float dp=dot(p,sun);
 float impact=sqrt(max(0.,r*r-dp*dp));
 float obscured=(1.-smoothstep(.932,1.056,impact))*(1.-step(0.,dp));
 float shade=1.-.91*obscured;
 float edge=pow(max(0.,1.-abs(p.z)/r),3.);
 float glint=.036*rand(gl_FragCoord.xy)+.069*edge;
 vec3 ice=mix(vec3(.558,.736,.885),vec3(1.,.856,.664),.43+.28*cos(r*8.4)+.19*sin(r*37.8));
 ice=mix(ice,vec3(.925,.946,.995),.23+.17*sin(r*22.3));
 vec3 b=ice*(band.y+glint)*(1.0+.123*max(0.,-dp/r))*shade;
 if(lightMode>.5)b=mix(vec3(.062,.128,.272),ice,.34*band.y)*(.84+.16*shade);
 color=vec4(b,fade*band.x*(lightMode>.5?.86:.98));
 gl_FragDepth=depth(p.z);
}`;

export const pointVertex = `#version 300 es
precision highp float;
uniform vec2 vp,drift;
uniform float dpr,clock,sky,white,skyMix;
layout(location=0)in vec4 datum;
layout(location=1)in vec4 tint;
out vec4 ink;
out float type;
void main(){
 vec2 p=datum.xy;
 float z=datum.z;
 float d=datum.w;
 ink=tint;
 type=sky>0.?sky:(ink.a>1.?3.:0.);
 if(sky>0.){
   vec2 u=fract(p+drift*vec2(1.,vp.x/vp.y)*(.14+.86*z));
   p=u*vp;
   ink.a*=(.935+.065*sin(clock*1.02+datum.y*294.))*mix(1.,sky>1.?.03:.09,skyMix);
   ink.a*=1.-skyMix*smoothstep(.35,.67,z);
   if(white>.5){ ink=vec4(.16,.32,.53,ink.a*(sky>1.?.62:.23)); }
   z=-45000.;
 }
 if(type==3.)ink.a-=1.;
 gl_Position=vec4((p/vp*2.-1.)*vec2(1,-1),-z/60000.,1.);
 gl_PointSize=max(1.,d*dpr);
}`;
export const pointFrag = `#version 300 es
precision highp float;
in vec4 ink;
in float type;
out vec4 color;
void main(){
 vec2 p=gl_PointCoord*2.-1.;
 float d=dot(p,p);
 float f=exp(-d*3.6);
 if(type>1.5) {
    float star=0.;
    if(type<2.5)star=(exp(-abs(p.x)*96.)+exp(-abs(p.y)*98.))*.51*exp(-d*4.);
    f=.19*exp(-d*5.)+.51*exp(-d*69.)+.87*exp(-d*580.)+star;
 }
 color=vec4(ink.rgb,ink.a*f);
}`;
export const lineVertex = `#version 300 es
precision highp float;
layout(location=0)in vec4 datum;
layout(location=1)in vec4 tint;
out vec4 ink;
out float side;
uniform vec2 vp;
void main(){
 gl_Position=vec4((datum.xy/vp*2.-1.)*vec2(1,-1),-datum.z/60000.,1.);
 side=datum.w;
 ink=tint;
}`;
export const lineFrag = `#version 300 es
precision highp float;
in vec4 ink;
in float side;
out vec4 color;
void main(){
 color=vec4(ink.rgb,ink.a*(1.-smoothstep(.035,1.,abs(side))));
}`;
