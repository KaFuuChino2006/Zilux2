export function flowHash(text:string):number {
 let value=2166136261;
 for(let i=0;i<text.length;i++)value=Math.imul(value^text.charCodeAt(i),16777619);
 value^=value>>>16;value=Math.imul(value,0x85ebca6b);value^=value>>>13;
 return value>>>0;
}
