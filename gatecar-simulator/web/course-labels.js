// Snapshot IDs are content hashes. Use a stable, unambiguous suffix when names repeat.
export function courseLabel(id,name,entries){
  const peers=Object.keys(entries).filter(key=>key!==id && entries[key]===name);
  if(!peers.length)return name;
  let length=8;
  while(length<id.length && peers.some(key=>key.endsWith(id.slice(-length))))length++;
  return name+' · '+id.slice(-length);
}
