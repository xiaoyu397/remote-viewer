// npm run build && node --test tests/splat-view.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {chromium} from 'playwright-core';
import {validView} from '../gpu-server.mjs';

const camera = {width:256,height:144,K:[[256,0,128],[0,256,72],[0,0,1]],
  camera_to_world:[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]};
const shifted = {...camera,camera_to_world:[[1,0,0,.25],[0,1,0,0],[0,0,1,0],[0,0,0,1]]};
const path = '诊断 #1/teacher.ply';

// A white, front-facing sheet of sub-pixel splats on a one-pixel grid.
function sheet() {
  const fields='x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3'.split(' ');
  const header=['ply','format binary_little_endian 1.0','element vertex '+(128*80),
    ...fields.map(f=>'property float '+f),'end_header',''].join('\n');
  const body=Buffer.alloc(128*80*fields.length*4);
  let offset=0;
  const s=Math.log(.30/256);
  for(let y=-40;y<40;y++) for(let x=-64;x<64;x++) {
    const values=[(x+.5)/256,(y+.5)/256,1,1.77,1.77,1.77,2.2,s,s,s,1,0,0,0];
    for (const value of values) offset=body.writeFloatLE(value,offset);
  }
  return Buffer.concat([Buffer.from(header),body]);
}

test('built viewer switches Spark filters at fixed calibration and sends the same camera to the server',
  {timeout:120000}, async t=>{
    const app=express();
    app.use(express.static(process.env.RV_TEST_DIST || 'dist'));
    app.get('/api/gpu',(_req,res)=>res.json({enabled:true}));
    app.get('/model/*parts',(req,res)=>{
      const name=req.params.parts.join('/');
      if (name===path) return res.send(sheet());
      if (name==='诊断 #1/supervision/cameras.json') return res.json({cameras:{0:camera,60:shifted}});
      if (name==='诊断 #1/holdout/cameras.json') return res.json({cameras:{0:camera,15:shifted}});
      res.sendStatus(404);
    });
    app.post('/api/gpu/sessions',(_req,res)=>res.json({id:'mock',min:[0,0,0],max:[1,1,1],count:10240}));
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=','base64');
    app.post('/api/gpu/sessions/mock/frame',express.json(),(_req,res)=>res.type('png').send(pixel));
    const server=app.listen(0,'127.0.0.1');
    t.after(()=>server.close());
    await once(server,'listening');
    const browser=await chromium.launch({executablePath:process.env.RV_TEST_CHROMIUM || '/usr/bin/chromium',
      args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:1080,height:640}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.addInitScript(()=>sessionStorage.setItem('model-backend','local'));
    await page.goto('http://127.0.0.1:'+server.address().port+'/model.html?'+new URLSearchParams({path}));
    await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Gaussians') ||
      !document.querySelector('#retry').hidden);
    assert.match(await page.innerText('#status'),/Gaussians/);
    await page.click('#load-cameras');
    await page.locator('#frame').waitFor();
    assert.deepEqual(await page.locator('#frame option').allTextContents(),['自由视角','帧 0','帧 15','帧 60']);
    assert.equal(await page.inputValue('#splat-mode'),'spark');
    await page.waitForFunction(()=>document.querySelector('canvas').width===256);
    async function sample(mode) {
      await page.selectOption('#splat-mode',mode);
      return page.evaluate(async()=>{
        const canvas=document.querySelector('canvas'), gl=canvas.getContext('webgl2');
        const pixels=new Uint8Array(256*144*4);
        for (let i=0;i<100;i++) {
          const stats=await new Promise(resolve=>requestAnimationFrame(()=>{
            gl.readPixels(0,0,256,144,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            let red=0, n=0, center=0, above=0;
            for (let y=0;y<144;y++) for(let x=0;x<256;x++) {
              const r=pixels[4*(256*y+x)];
              if (r>30) { center+=x+.5; n++; }
              if (x>=68&&x<188&&y>=36&&y<108) {red+=r; if(r>=128) above++;}
            }
            resolve({mean:red/(120*72),center:center/n,above:above/(120*72)});
          }));
          if(i>=5 && stats.center>0) return stats;
        }
        throw Error('No rendered splats');
      });
    }
    const spark=await sample('spark'), classic=await sample('classic'), none=await sample('none');
    t.diagnostic(JSON.stringify({spark,classic,none}));
    assert.ok(classic.mean>spark.mean+20 && classic.mean>none.mean);
    assert.ok(classic.above > spark.above);
    for (const result of [spark,classic,none]) assert.ok(Math.abs(result.center-128)<1);
    assert.ok(Math.abs((await sample('spark')).mean-spark.mean)<1);
    await page.selectOption('#frame','15');
    assert.ok(Math.abs((await sample('classic')).center-64)<1);
    await page.setInputFiles('#camera-file',{name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{}')});
    await page.waitForFunction(()=>document.querySelector('#camera-message').textContent.includes('未找到相机'));
    assert.equal(await page.inputValue('#frame'),'15');
    await page.selectOption('#frame','');
    assert.ok(await page.isVisible('#navigation button'));
    await page.setInputFiles('#camera-file',{name:'test.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({pair:{3:camera},evaluation:{42:shifted}}))});
    await page.waitForFunction(()=>document.querySelector('#frame').value==='3');
    const request=page.waitForRequest(req=>req.url().endsWith('/mock/frame'));
    await page.selectOption('#backend','server');
    const view=(await request).postDataJSON();
    assert.ok(validView(view));
    assert.deepEqual(view.intrinsics,[1,256/144,.5,.5]);
    assert.equal(view.splatMode,'classic');
    assert.deepEqual(errors,[]);
  });
