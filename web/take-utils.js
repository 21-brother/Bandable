// A room take only overrides a band take if it can play at the current tempo and key.
export function playableTakes(room,team,speed,shift){
  const chosen=new Map();
  for(const clip of [...room,...team]){
    if(!chosen.has(clip.track)&&clip.speed===speed&&clip.shift===shift)chosen.set(clip.track,clip);
  }
  return [...chosen.values()];
}

export async function recordingExtension(blob){
  // Room and band downloads arrive as application/octet-stream.
  if(blob.type.includes('mp4'))return 'm4a';
  if(blob.type.includes('ogg'))return 'ogg';
  if(blob.type.includes('webm'))return 'webm';
  const head=new Uint8Array(await blob.slice(0,12).arrayBuffer());
  const magic=String.fromCharCode(...head);
  if(magic.slice(4,8)==='ftyp')return 'm4a';
  if(magic.startsWith('OggS'))return 'ogg';
  if(magic.startsWith('RIFF')&&magic.endsWith('WAVE'))return 'wav';
  return 'webm';
}

export function startAt(source,ctx,offset){
  const now=ctx.currentTime;
  source.start(now+Math.max(0,-offset),Math.max(0,offset));
  return now-offset;
}
