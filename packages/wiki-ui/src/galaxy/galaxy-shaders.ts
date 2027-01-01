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
float rand(vec2 p){ vec3 a=fract(p.xyx*vec3(.1031,.11369,.13787));a+=dot(a,a.yzx+19.19);return fract((a.x+a.y)*a.z); }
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
 vec3 base=vec3(4.,6.,10.)/255.;
 color=vec4(mix(base,c+(rand(gl_FragCoord.xy)-.5)*.006,macro),1);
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
 // Negative sizes select the batched diamond cut at very low magnification.
 type=d<0.?4.:sky>0.?sky:(ink.a>1.?3.:0.);
 if(sky>0.){
   vec2 u=fract(p+drift*vec2(1.,vp.x/vp.y)*(.14+.86*z));
   p=u*vp;
   ink.a*=(.935+.065*sin(clock*1.02+datum.y*294.))*mix(1.,sky>1.?.03:.09,skyMix);
   ink.a*=1.-skyMix*smoothstep(.35,.67,z);
   ink.rgb=mix(vec3(.77,.84,.94),ink.rgb,skyMix);
   ink.a*=mix(sky>1.?.29:.44,1.,skyMix);
   if(white>.5){ ink=vec4(.16,.32,.53,ink.a*(sky>1.?.62:.23)); }
   z=-45000.;
 }
 if(type==3.)ink.a-=1.;
 gl_Position=vec4((p/vp*2.-1.)*vec2(1,-1),-z/60000.,1.);
 gl_PointSize=max(1.,abs(d)*dpr);
}`;
export const pointFrag = `#version 300 es
precision highp float;
in vec4 ink;
in float type;
out vec4 color;
void main(){
 vec2 p=gl_PointCoord*2.-1.;
 if(type>3.5){
    float cut=abs(p.x)*1.3+abs(p.y);
    float alpha=1.-smoothstep(.78,1.,cut);
    float facet=.55+.24*step(0.,p.x)+.21*step(0.,p.y);
    color=vec4(ink.rgb,ink.a*alpha*facet);
    return;
 }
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
