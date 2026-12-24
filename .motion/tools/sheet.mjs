import sharp from 'sharp';
import fs from 'node:fs';
const files = process.argv.slice(3); const out = process.argv[2];
const cell = 300; const cols = Math.min(files.length, 4); const rows = Math.ceil(files.length/cols);
const W = cols*cell*2, H = rows*cell*2;
const comps = [];
for (let i=0;i<files.length;i++){ const x=(i%cols)*cell*2, y=Math.floor(i/cols)*cell*2;
  const buf = await sharp(files[i]).resize(cell*2, cell*2).png().toBuffer();
  comps.push({input:buf, left:x, top:y});
}
await sharp({create:{width:W,height:H,channels:4,background:'#f1efe7'}}).composite(comps).png().toFile(out);
console.log('sheet', out, W, H);
