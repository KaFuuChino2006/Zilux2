'use strict'
// A second street behind the flower market. Open fronts face the canal.
function southDistrict(){
 section=0
 box(0x65615e,0,-.094,12.464,30,.164,3.74)
 for(let i=0;i<25;i++)box(paper,-14.4+i*1.2,-.005,12.46,.62,.012,.059)
 for(let s of [-1,1]){
 box(white,0,-.006,12.46+s*1.495,29.98,.011,.061)
 for(let i=0;i<40;i++)box(stone,-14.625+i*.75,.043,12.46+s*1.753,.732,.139,.209)
 }
 for(let j=0;j<9;j++)box(white,-.837,.011,10.986+j*.374,2.088,.016,.194)
 for(let i=0;i<40;i++)for(let j=0;j<9;j++)box(pick([0xc4b69e,0xd6c6b2,0xcbb799,0xc5b69f]),-14.625+i*.75,-.045,14.697+j*.682,.739,.178,.667)
 section=7
 for(let x of [-12,-5.14,4.74,12.35]){
 tube(ink,x,1.536,14.396,.064,3.076)
 tube(iron,x,.396,14.396,.13,.753)
 for(let s of [-1,1]){
 rod(iron,[x,2.745,14.396],[x+s*.525,3.164,14.396],.042)
 lamp(x+s*.525,3.245,14.396,.165)
 }
 }
 function car(x,z,a,c){
 place(x,.029,z,a,()=>{
 box(c,0,.486,0,3.443,.68,1.433)
 box(0x354957,-.21,1.103,0,2.224,.646,1.342)
 box(paper,-.183,1.46,0,2.362,.13,1.459)
 for(let s of [-1,1]){
 for(let X of [-1.292,-.235,.87])box(c,X,1.09,s*.659,.081,.739,.087)
 for(let u of [-1,1]){
 shape(cyl,ink,u*1.066,.339,s*.733,.328,.166,.328,pi/2)
 shape(cyl,stone,u*1.066,.339,s*.819,.187,.052,.187,pi/2)
 box(u>0?white:red,u*1.724,.595,s*.502,.044,.176,.286,0,0,0,lit)
 box(iron,u*1.733,.309,0,.081,.123,1.472)
 box(paper,u*1.776,.382,0,.066,.134,.407)
 }
 box(paper,0,.673,s*.728,3.344,.065,.034)
 box(ink,.486,.788,s*.729,.201,.035,.034)
 }
 })
 }
 car(-9.762,11.679,0,0x558982);car(7.284,13.294,pi,0xc24b37)
 // Brass clock and stepped copper roof
 function clockFace(){
 shape(cyl,ink,0,0,0,1.016,.191,1.016,pi/2)
 shape(cyl,0xffe6b2,0,0,.101,.916,.035,.916,pi/2,0,0,lit)
 for(let j=0;j<12;j++)box(wood,.792*sin(j*pi/6),.792*cos(j*pi/6),.14,.052,.149,.036,0,0,-j*pi/6)
 rod(ink,[0,0,.183],[.53,.334,.183],.039)
 rod(ink,[0,0,.186],[-.322,.201,.186],.057)
 dot(gold,0,0,.194,.084)
 }
 function apartment(x,clock){
 section=7
 const id=clock?6:5,height=clock?3:4,w=6.06,h=2.381,wall=clock?0xca7852:0xf7ddb0,accent=clock?0x454955:teal
 place(x,.046,17.396,pi,()=>{
 box(wood,0,.05,0,w,.094,4.94)
 box(wall,0,1.235,-2.381,w,2.41,.151)
 for(let j of [-1.874,0,1.874])shelf(j,.09,-2.054,1.665)
 counter(-1.09,-.422,2.991,accent);table(1.244,.134,.452,red)
 if(clock){
 // record store
 for(let j=0;j<5;j++){
 const X=-2.536+j*.763
 box(wood,X,.447,1.518,.71,.711,.634)
 for(let k=0;k<6;k++)box(pick(mix),X,.867,1.291+k*.083,.587,.514,.036,.124)
 shape(cyl,ink,X,.879,1.767,.222,.028,.222,pi/2)
 shape(cyl,pink,X,.879,1.793,.064,.025,.064,pi/2)
 }
 }else{
 for(let s of [-1,1]){box(wood,-1.57+s*.48,.403,1.343,.735,.64,.591);box(iron,-1.57+s*.48,.74,1.343,.329,.089,.066)}
 sign('旅 人 受 付',0,1.578,-1.784,1.519,.48)
 }
 section=id
 for(let j=0;j<height;j++){
 const y=j*h
 box(paper,0,y+h,0,w+.399,.186,5.344)
 box(accent,0,y+h-.158,0,w+.174,.127,5.156)
 if(j>0)box(wall,0,y+h*.5,-2.396,w,h,.179)
 for(let s of [-1,1]){
 box(wall,s*(w/2-.1),y+1.188,0,.179,h,4.944)
 for(let u of [-1,1])box(accent,s*(w/2-.063),y+1.185,u*2.349,.223,h,.251)
 place(s*w/2,y,0,s*pi/2,()=>{
 for(let a of [-1.086,1.086])sash(a,1.139,.038,1.452,1.269)
 if(j%2===1){rail(-2.314,.216,.467,4.568);trail(-2.063,.242,.394,4.043,1.26)}
 })
 }
 place(0,y,-2.486,pi,()=>{
 for(let k of [-1.943,0,1.943])sash(k,1.21,.009,1.427,1.34)
 if(j%2){cooling(-1.991,.029,.302);trail(-.681,.247,.372,3.348,1.261)}
 })
 if(j>0){
 for(let k of [-1,0,1]){
 const X=k*1.922
 box(wall,X,y+.48,2.391,1.945,.826,.162)
 windowGrid(X,y+.842,2.398,1.864,1.344,3,accent)
 box(accent,X+.948,y+1.141,2.416,.123,2.299,.153)
 if(clock){
 chair(X,y+.189,.374,0,pick(mix));box(oak,X,y+.859,.926,1.483,.104,.662)
 for(let s of [-1,1])box(wood,X+s*.63,y+.443,.926,.086,.828,.541)
 for(let n=0;n<4;n++)box(pick(mix),X,y+.962+n*.096,1.021,.518,.087,.343,0,n*.123)
 }else{
 box(wood,X,y+.315,-.304,1.38,.417,2.801)
 box(paper,X,y+.592,-.304,1.36,.187,2.754)
 box(k===0?teal:0xad574f,X,y+.711,.011,1.391,.112,2.046)
 dot(white,X,y+.764,-1.253,.467,.094,.261)
 }
 pend(X,y+2.31,.631,.464)
 }
 box(wood,0,y+.112,2.561,w,.138,.948);rail(-2.954,y+.19,2.951,5.908,.744)
 trail(-2.876,y+.207,2.937,1.77,1.23);trail(1.588,y+.22,2.944,1.16,1.32)
 }
 }
 const Y=height*h
 for(let j=-6;j<=6;j++)box(j%2?white:accent,j*.467,2.19,2.838,.459,.126,1.006,.291)
 sign(clock?'時 計 台 レ コ ー ド':'川 風 ホ テ ル',0,2.49,3.265,4.672,.736,clock?'#933f35':'#234f50')
 for(let s of [-1,1]){lamp(s*2.491,1.734,3.116,.251);planter(s*2.611,.048,2.831,.293)}
 rail(-3.1,Y+.097,-2.547,6.168)
 trail(-3.047,Y+.11,2.661,5.977,2.107)
 if(clock){
 box(wall,0,Y+1.455,0,3.318,2.853,3.31)
 for(let j=0;j<4;j++)place(0,Y+1.526,0,j*pi/2,()=>place(0,0,1.685,0,clockFace))
 box(paper,0,Y+2.957,0,3.78,.223,3.78)
 shape(new T.CylinderGeometry(.416,2.778,2.175,4),teal,0,Y+4.166,0,1,1,1,0,pi/4)
 tube(iron,0,Y+5.651,0,.058,1.018);dot(gold,0,Y+6.097,0,.183)
 for(let x of [-2.498,2.472])for(let z of [-1.371,.019,1.341])bush(x,Y+.228,z,.613,pink)
 }else{
 for(let x of [-2.55,2.55])for(let z of [-1.819,1.746])box(wood,x,Y+1.001,z,.141,2.114,.143)
 for(let j=-6;j<=6;j++)box(wood,j*.474,Y+2.048,0,.19,.152,4.32)
 for(let z of [-1.81,1.762])box(iron,0,Y+1.951,z,5.949,.147,.136)
 table(0,Y+.149,0)
 trail(-2.785,Y+2.125,2.106,5.617,1.68)
 for(let j=0;j<6;j++)planter(-2.428+j*.957,Y+.146,-1.616,.303)
 }
 })
 }
 apartment(-10.482,false);apartment(10.603,true)
 section=7
 // Outdoor tea tables and a riverfront bandstand
 for(let s of [-1,1]){
 place(s*4.066,.072,17.612,0,()=>{
 table(0,0,0,s<0?teal:red)
 tube(wood,0,1.337,0,.036,2.672)
 shape(new T.ConeGeometry(1.841,.571,16),s<0?red:teal,0,2.607,0,1,1,1)
 for(let j=0;j<16;j++)rod(paper,[0,2.895,0],[1.841*sin(j*pi/8),2.329,1.841*cos(j*pi/8)],.015)
 dot(gold,0,2.914,0,.08)
 })
 bench(s*3.23,19.732)
 }
 for(let i=0;i<22;i++){
 const a=i*2*pi/22
 box(0xa98971,1.506*sin(a),.165,17.241+1.506*cos(a),.419,.241,.244,0,a)
 }
 tube(0xc29b68,0,.164,17.241,1.415,.206)
 place(0,.289,17.246,pi,()=>{
 box(ink,0,.548,0,1.856,1.069,.583)
 box(wood,0,1.124,0,1.933,.081,.664)
 for(let j=0;j<24;j++){
 box(white,-.796+.069*j,.716,.442,.065,.033,.27)
 if(j%7!==2&&j%7!==6)box(ink,-.768+.069*j,.747,.383,.034,.042,.145)
 }
 box(wood,0,.431,.915,1.14,.136,.369)
 for(let x of [-.454,.454])box(ink,x,.207,.941,.118,.394,.316)
 planter(.63,1.178,0,.181)
 })
 for(let s of [-1,1]){
 tree(s*6.416,0,18.879,.824,false,s===1)
 bicycle(s*5.519,.071,15.316,s>0?red:teal)
 for(let i=0;i<21;i++)bush(R(-14.55,14.55),.039,R(20.034,20.346),R(.182,.482),pick(flowers))
 }
 section=7
}
