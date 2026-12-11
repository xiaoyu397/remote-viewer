import test from 'node:test';
import assert from 'node:assert/strict';
import {parseManifest, resolveAsset, imageCorners, cameraPose} from '../scene-manifest.js';
const entry={id:'cam/0',role:'context',frame:0,width:640,height:480,
 K:[[400,0,300],[0,400,200],[0,0,1]],
 camera_to_world:[[1,0,0,2],[0,1,0,3],[0,0,1,4],[0,0,0,1]],image:'images/0.jpg'};
const data={format:'remote-viewer-scene-v1',coordinate_system:'opencv',model:'steps/scene.ply',cameras:[entry]};
test('manifest resolves relative assets without traversal',()=>{
 const parsed=parseManifest('test/scene.scene.json',data);
 assert.equal(parsed.modelPath,'test/steps/scene.ply');
 assert.equal(parsed.cameras[0].imageURL,'/model/test/images/0.jpg');
 for(const path of ['../bad','/bad','https://example.com/a','a\\b']) assert.throws(()=>resolveAsset('test/a.scene.json',path));
});
test('unit-depth image corners respect asymmetric intrinsics',()=>{
 const corners=imageCorners(entry);
 assert.deepEqual(corners[0].toArray(),[-.75,-.5,1]);
 assert.deepEqual(corners[2].toArray(),[.85,.7,1]);
});
test('camera pose uses OpenCV center and forward direction',()=>{
 const pose=cameraPose(entry);
 assert.deepEqual(pose.position.toArray(),[2,3,4]);
 const flipped=cameraPose(entry,true);
 assert.ok(flipped.position.distanceTo(pose.position.clone().set(2,-3,-4))<1e-10);
});
test('rejects invalid pose and duplicate IDs',()=>{
 assert.throws(()=>parseManifest('s.scene.json',{...data,cameras:[entry,entry]}));
 assert.throws(()=>parseManifest('s.scene.json',{...data,cameras:[{...entry,camera_to_world:[[2,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]}]}));
});

test('camera-only manifests and directed overlap',()=>{
 const parsed=parseManifest('s.scene.json',{...data,model:null,trajectory:'ai_003_007/cam_00/0',
 cameras:[{...entry,role:'unselected'}],overlap:{kind:'gt-depth-reprojection',directed:[[1]]}});
 assert.equal(parsed.modelPath,null);
 assert.deepEqual(parsed.overlap.directed,[[1]]);
 assert.throws(()=>parseManifest('s.scene.json',{...data,overlap:{kind:'gt-depth-reprojection',directed:[[2]]}}));
});
