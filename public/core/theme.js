// Browser-independent adapter. Native ids are opaque. Positions are in theme pixels.
// model = {name,width,height,videoName,layers:[{id,label,kind,x,y,hidden,...}]}
// edits = {layers:{[id]:{x?,y?,hidden?}}, background?:{id,png:Uint8Array}, previewPng?:Uint8Array}
export function inspectTheme(bytes) { throw new Error('Theme adapter pending'); }
export function exportTheme(document, edits) { throw new Error('Theme exporter pending'); }
