import {test} from "node:test";
import assert from "node:assert/strict";
import {targetSize,shouldProcessImage,outputMime,pickSmaller,formatBytes} from "../src/flow/imageSizing.ts";

test("targetSize caps longest side at 1080 keeping ratio",()=>{
  assert.deepEqual(targetSize(4000,2000),{width:1080,height:540,resized:true});
  assert.deepEqual(targetSize(2000,4000),{width:540,height:1080,resized:true});
  assert.deepEqual(targetSize(800,600),{width:800,height:600,resized:false});
  assert.deepEqual(targetSize(1080,1080),{width:1080,height:1080,resized:false});
  assert.equal(targetSize(10000,1).height,1);
});
test("shouldProcessImage skips gif and non-images",()=>{
  assert.equal(shouldProcessImage("image/gif"),false);
  assert.equal(shouldProcessImage("application/pdf"),false);
  assert.equal(shouldProcessImage("image/png"),true);
});
test("outputMime keeps PNG only with transparency",()=>{
  assert.equal(outputMime("image/png",true),"image/png");
  assert.equal(outputMime("image/png",false),"image/jpeg");
  assert.equal(outputMime("image/jpeg",true),"image/jpeg");
});
test("pickSmaller keeps original unless strictly smaller",()=>{
  assert.equal(pickSmaller(100,80),"processed");
  assert.equal(pickSmaller(100,100),"original");
  assert.equal(pickSmaller(100,0),"original");
});
test("formatBytes",()=>{assert.equal(formatBytes(500),"500B");assert.equal(formatBytes(84*1024),"84KB");assert.equal(formatBytes(1.5*1024*1024),"1.5MB");});
