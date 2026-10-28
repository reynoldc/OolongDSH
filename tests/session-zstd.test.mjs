import {test} from 'node:test';
import assert from 'node:assert/strict';
import {zstdCompressSync} from 'node:zlib';
import {decodeSession} from '../scripts/session-zstd.mjs';
test('session decoder reads every concatenated frame, including UTF-8 boundary splits',()=>{
  const text='{"type":"session"}\n{"type":"user/message","text":"中文"}\n';
  const bytes=Buffer.from(text);const split=bytes.indexOf(Buffer.from('中文'))+1;
  const packed=Buffer.concat([zstdCompressSync(bytes.subarray(0,split)),zstdCompressSync(bytes.subarray(split))]);
  assert.deepEqual(decodeSession(packed),{text,frames:2});
  assert.throws(()=>decodeSession(packed.subarray(0,packed.length-1)),/Incomplete/);
});
