import { shared } from "./galaxy-shaders";

// The front and rear face form an analytic thickness interval for each eye ray.
// All widths below are in screen pixels, including the narrowest facets.
export const crystalFrag =
  shared +
  `
uniform vec4 facets[32];
uniform int count, edges;
uniform vec3 hull[18];
uniform float strength, accent, highlight, history;
uniform mat3 axes;
const vec3 eye = vec3(0.,0.,1.);
const vec3 silver = vec3(.80,.89,1.);
const vec3 graphite = vec3(.065,.09,.133);
const vec3 pearl = vec3(.975,.993,1.);

struct Shell {
  float nearZ, farZ;
  vec3 front, rear;
};
Shell shell(vec2 xy) {
  Shell s = Shell(10.,-10.,eye,-eye);
  for(int i=0;i<count;i++) {
    vec4 f=facets[i];
    float h=f.w-dot(xy,f.xy);
    float z=h / (abs(f.z)<.000001 ? (f.z<0.?-.000001:.000001) : f.z);
    if(f.z>=0. && z<s.nearZ){s.nearZ=z; s.front=f.xyz;}
    if(f.z<0. && z>s.farZ){s.farZ=z; s.rear=f.xyz;}
  }
  return s;
}
float ridge(vec3 p, vec3 n) {
  float edge=10.;
  for(int i=0;i<count;i++) {
    vec4 f=facets[i];
    if(f.z*n.z<=0. || dot(f.xyz,n)>.99999) continue;
    float scale=length(f.xy*n.z-n.xy*f.z);
    edge=min(edge,(f.w-dot(p,f.xyz))*abs(n.z)/max(.000001,scale));
  }
  return edge;
}
// Finite-distance softboxes reflected in the polished faces. No sky map.
float windowLight(vec3 ray, vec3 p) {
  vec3 w=normalize(ray+.42*p);
  float band=dot(w,vec3(.35,.87,.35));
  float side=dot(w,vec3(-.96,.21,.18));
  float key=smoothstep(.48,.85,band)*(.46+.54*smoothstep(-.25,.35,-w.x));
  float strip=1.-smoothstep(.018,.16,abs(side-.81));
  float sill=1.-smoothstep(.016,.085,abs(band+.64));
  return .64*key+.67*strip+.38*sill+.18*max(w.y,0.);
}
// Trace the transmitted ray to a second face, then evaluate the internal
// mirror image of the studio there. Total internal reflection has no exit ray.
vec3 transmission(vec3 p,vec3 n,out float image,out float path) {
  vec3 d=refract(-eye,n,.682);
  vec3 back=-eye;
  path=4.;
  for(int i=0;i<count;i++) {
    vec4 f=facets[i];
    float facing=dot(f.xyz,d);
    if(facing>.0001) {
      float distanceAlong=(f.w-dot(f.xyz,p))/facing;
      if(distanceAlong<path){path=distanceAlong;back=f.xyz;}
    }
  }
  vec3 at=p+d*path;
  vec3 exitRay=refract(d,-back,1.466);
  float bounce=windowLight(reflect(d,back),at);
  float exitLight=windowLight(exitRay+.001*eye,at);
  image=mix(bounce,.32*bounce+.68*exitLight,step(.1,dot(exitRay,exitRay)));
  return d;
}
float line(float distancePx,float width) {
  return 1.-smoothstep(width-.58,width+.58,distancePx);
}
void main() {
  float px=1./max(.00001,fwidth(q.x));
  float weight=clamp(center.w*.013,.2,1.);
  float aa=clamp(px/center.w,1.,2.);
  float ratio=1.+min(.11,.051+.012*history);
  vec2 clearance=vec2(10.);
  for(int i=0;i<edges;i++) {
    vec3 e=hull[i];
    clearance=min(clearance,dot(q,e.xy)+e.z*vec2(1.,ratio));
  }
  float edge=clearance.x*px;
  float ghost=0.;
  if(history>0. && edge<1.5 && clearance.y*px>-1.5) {
    float margin=clearance.y*px;
    ghost=.49*line(abs(margin),.34*aa);
    if(margin>0.) {
      Shell old=shell(q/ratio);
      ghost+=.16*line(ridge(vec3(q/ratio,old.nearZ),old.front)*px,.25*aa);
    }
  }
  if(edge< -1.25) {
    if(ghost<.001)discard;
    color=vec4(mix(silver,graphite,lightMode),fade*ghost);
    return;
  }
  Shell s=shell(q);
  vec3 n=s.front, p=vec3(q,s.nearZ);
  vec3 rear=vec3(q,s.farZ);
  float rib=ridge(p,n)*px;
  float rearRib=ridge(rear,s.rear)*px;
  float thickness=max(.0,s.nearZ-s.farZ);
  float image,path;
  vec3 d=transmission(p,n,image,path);
  float depth=clamp(.67*thickness+.16*path,0.,1.);
  float fresnel=.04+.96*pow(1.-abs(n.z),4.);
  vec3 ray=reflect(-eye,n);
  float lamp=windowLight(ray,p);
  float back=windowLight(reflect(eye,s.rear),rear);
  float clarity=pow(clamp(1.-depth,0.,1.),1.6);
  float shine=smoothstep(-.38,.85,dot(n,vec3(-.48,.82,.29)));
  // The body absorbs most of the direct light. Thin bevels preserve
  // the softbox reflections and the image of the facing facet.
  float taper=exp(-thickness*3.32);
  float mirror=pow(min(image,1.),2.);
  float pane=dot(ray,normalize(vec3(-.89,.27,.35)))+.37*p.x-.14*p.y;
  float panel=smoothstep(.72,.75,pane)*(1.-smoothstep(.76,1.03,pane));
  float glint=pow(min(lamp,1.),2.)+.75*panel;
  float sheen=.022+.053*shine+.068*back+.095*mirror+.28*fresnel;
  sheen+=(.23*glint+.30*image+.49*lamp)*(.18+1.5*taper);
  sheen+=.68*mirror*taper+.55*panel*(.24+.76*clarity);
  float lens=length(p+d*max(.0,dot(-p,d)));
  float bevel=exp(-max(.0,edge)/(aa*(1.3+weight*1.8)));
  float silk=exp(-max(0.,rib)/(aa*(1.35+weight*1.9)));
  float shineLine=.36+.63*lamp+.23*shine+.31*abs(n.x);
  float outside=line(abs(edge),aa*(.34+.18*strength+.14*highlight));
  float inside=line(abs(rib),aa*(.24+.12*weight));
  float behind=line(abs(rearRib),.30*aa);
  float rim=.42+.35*strength+.23*highlight;
  float spot=pow(max(0.,dot(ray,normalize(vec3(-.48,.76,.41)))),28.);
  float refracted=exp(-5.4*lens*lens)*(.52+.48*image);
  float inner=exp(-6.4*dot(q,q));
  float caustic=(.63*bevel+.26*silk)*shineLine*rim;
  float focus=clamp(accent,0.,1.);
  vec3 warm=vec3(1.,.855,.651);
  vec3 glow=mix(silver,warm,focus);
  vec3 surface;
  if(lightMode<.5) {
    surface=mix(vec3(.011,.021,.045),silver,clamp(sheen*(.77+.51*clarity),0.,1.));
    surface+=pearl*(caustic+.18*spot+.045*highlight+.13*glint);
    surface+=glow*(.076*refracted+inner*(.046+.077*focus));
    surface=mix(surface,pearl,behind*.123);
    surface=mix(surface,pearl,inside*clamp(.28+.31*shineLine+.12*strength,0.,1.));
    surface=mix(surface,pearl,outside*(.72+.28*strength));
  } else {
    float absorption=.12*back+.25*image+.39*mirror+(.38+.62*strength)*fresnel;
    float frost=clamp(.62+.19*depth+.10*shine-absorption-.35*taper+.14*lamp,0.,1.);
    surface=mix(vec3(.022,.039,.068),vec3(.975,.99,1.),frost);
    surface+=vec3(.048,.067,.09)*refracted+pearl*(.14*spot+.21*silk+.21*glint);
    surface=min(surface,vec3(.956,.972,.99));
    surface=mix(surface,pearl,clamp(1.24*caustic,0.,1.));
    surface=mix(surface,graphite,behind*.135);
    surface=mix(surface,graphite,inside*(.55-.13*shine+.16*strength));
    surface=mix(surface,graphite,outside*.96);
    surface=mix(surface,warm,.12*focus*inner);
  }
  if(accent>1.5) {
    vec3 local=transpose(axes)*p;
    float k=clamp(.36+.46*dot(n,vec3(-.6,.74,.36))+.25*image-.39*local.y,0.,1.);
    vec3 base=lightMode>.5?vec3(.29,.22,.136):vec3(.405,.29,.196);
    surface=mix(base,vec3(1.,.94,.791),k);
    surface+=warm*(.4*refracted+.35*inner+.16*silk);
    surface=mix(surface,vec3(1.,.992,.93),clamp(.66*inside+.92*outside,0.,1.));
  }
  float opacity=mix(.82,.985,clamp(outside+inside+clarity+highlight*.15,0.,1.));
  color=vec4(surface,fade*opacity*smoothstep(-1.22,.13,edge));
}`;

// One vertex per non-superseded fact in birth order. Stable low-discrepancy
// coordinates keep the same inclusion as more facts appear during playback.
export const factVertex = `#version 300 es
precision highp float;
uniform vec2 vp, chamber;
uniform vec4 center;
uniform mat3 axes;
uniform float dpr, seed, fade, compression;
out float brightness, diameter, coverage;
void main() {
  float i=float(gl_VertexID)+1.;
  vec3 seq=fract(vec3(.75487766,.56984029,.41421356)*i+vec3(seed,.17,.37));
  float a=6.28318531*seq.x;
  float b=2.*seq.y-1.;
  float h=chamber.x;
  float y=sign(b)*(.97*h*abs(b)+(1.-h)*.95*(1.-pow(1.-abs(b),.535)));
  float room=chamber.y*(1.-max(0.,abs(y)-h)/(1.-h));
  float r=.9*sqrt(.025+.975*seq.z)*room;
  vec3 point=axes*vec3(r*cos(a),y,r*sin(a));
  vec2 xy=center.xy+center.w*point.xy*vec2(1.,-1.);
  gl_Position=vec4((xy/vp*2.-1.)*vec2(1.,-1.),0.,1.);
  float depth=clamp(.54+point.z*.85,.0,1.);
  brightness=.72+.28*depth;
  float size=mix(.98,4.77,smoothstep(22.,218.,center.w));
  diameter=max(1.1,size*dpr*(.76+.51*depth)*compression);
  coverage=fade*mix(.64,1.,smoothstep(30.,135.,center.w));
  gl_PointSize=diameter*5.;
}`;

export const factFrag = `#version 300 es
precision highp float;
in float brightness,diameter,coverage;
uniform float lightMode;
out vec4 color;
void main() {
  vec2 uv=(gl_PointCoord-.5)*5.;
  float d=length(uv);
  float w=.63/diameter;
  float size=smoothstep(2.,7.,diameter);
  float radius=mix(.42,.355,size);
  float spark=1.-smoothstep(radius-w,radius+w,d);
  float disk=1.-smoothstep(.55-w,.55+w,d);
  float bloom=exp(-d*d*.85);
  vec3 light=vec3(.99,.996,1.);
  vec3 side=vec3(.046,.119,.206);
  vec3 tint;
  float alpha;
  if(lightMode>.5){
    tint=mix(side,light,spark*mix(.32,.91,size));
    alpha=max(.151*bloom,disk);
  } else {
    float flare=exp(-min(abs(uv.x),abs(uv.y))*8.-d*1.15);
    tint=mix(vec3(.681,.819,1.),light,spark);
    alpha=max(.44*bloom+.44*flare*size,spark);
  }
  color=vec4(tint,alpha*coverage*brightness);
}`;
