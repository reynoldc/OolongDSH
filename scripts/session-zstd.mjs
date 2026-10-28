// Decode concatenated Zstandard frames by their actual block boundaries, not
// magic-byte searching. Node zstdDecompressSync may stop after the first frame.
import {zstdDecompressSync} from 'node:zlib';
export function decodeSession(buffer){
  let offset=0;const parts=[];let frames=0;
  while(offset<buffer.length){
    const start=offset;
    if(offset+4>buffer.length)throw new Error('Incomplete Zstandard magic');
    const magic=buffer.readUInt32LE(offset);offset+=4;
    if((magic & 0xfffffff0)===0x184d2a50){
      if(offset+4>buffer.length)throw new Error('Incomplete skippable frame');
      const size=buffer.readUInt32LE(offset);offset+=4+size;
      if(offset>buffer.length)throw new Error('Incomplete skippable payload');
      continue;
    }
    if(magic!==0xfd2fb528)throw new Error(`Unknown frame magic at ${start}: ${magic.toString(16)}`);
    const descriptor=buffer[offset++];
    const single=(descriptor&32)!==0;
    if(!single)offset++;
    offset+=[0,1,2,4][descriptor&3];
    offset+=((descriptor>>>6)===0?(single?1:0):[0,2,4,8][descriptor>>>6]);
    let last=false;
    while(!last){
      if(offset+3>buffer.length)throw new Error('Incomplete block header');
      const block=buffer.readUIntLE(offset,3);offset+=3;
      last=(block&1)!==0;const type=(block>>>1)&3;const size=block>>>3;
      if(type===3)throw new Error('Reserved Zstandard block type');
      offset+=type===1?1:size;
      if(offset>buffer.length)throw new Error('Incomplete block payload');
    }
    if(descriptor&4)offset+=4;
    if(offset>buffer.length)throw new Error('Incomplete checksum');
    parts.push(zstdDecompressSync(buffer.subarray(start,offset),{maxOutputLength:512*1024*1024}));frames++;
  }
  return {text:Buffer.concat(parts).toString('utf8'),frames};
}
