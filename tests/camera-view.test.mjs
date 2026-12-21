import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera, Vector3} from 'three';
import {readCameras, applyProjection, fitResolution} from '../camera-view.js';
import {validView} from '../gpu-server.mjs';

const frame = {
  width:640, height:360, K:[[421,0,314],[0,396,191],[0,0,1]],
  camera_to_world:[[0,0,1,5],[0,1,0,6],[-1,0,0,7],[0,0,0,1]]
};

test('OpenCV extrinsics and non-centered, unequal focal lengths match pixel coordinates',()=>{
  const view = readCameras({cameras:{15:frame}}).get('15');
  const camera = new PerspectiveCamera(view.fov,640/360,view.near,view.far);
  camera.position.fromArray(view.position);
  camera.quaternion.fromArray(view.quaternion);
  camera.updateMatrixWorld();
  applyProjection(camera,view.intrinsics);
  const world = new Vector3(9,5,5); // OpenCV camera coordinates (2,-1,4)
  const projected = world.clone().project(camera);
  assert.ok(Math.abs((1+projected.x)*320 - (314+421/2))<1e-8);
  assert.ok(Math.abs((1-projected.y)*180 - (191-396/4))<1e-8);
  assert.ok(projected.unproject(camera).distanceTo(world)<1e-8);
  applyProjection(camera,undefined);
  assert.equal(camera.projectionMatrix.elements[8],0);
});

test('separate evaluation anchors are excluded and malformed calibration is rejected',()=>{
  const frames=readCameras({pair:{0:frame},evaluation:{15:frame},diagnostic_anchors:{60:frame}});
  assert.deepEqual([...frames.keys()],['0','15']);
  assert.deepEqual([...readCameras({60:frame}).keys()],['60']);
  for (const invalid of [{width:0},{K:[[0,0,0],[0,600,0],[0,0,1]]},
    {camera_to_world:[[1,0,0,0],[0,1,0,0],[0,0,-1,0],[0,0,0,1]]}]) {
    assert.throws(()=>readCameras({...frame,...invalid}));
  }
  assert.throws(()=>readCameras({}));
});

test('remote frames keep normalized intrinsics and honor session limits',()=>{
  const view=readCameras(frame).get('0');
  for(const mode of ['classic','none','spark',undefined])
    assert.ok(validView({...view,splatMode:mode}));
  assert.ok(!validView({...view,splatMode:'other'}));
  assert.ok(!validView({...view,intrinsics:[0,1,.5,.5]}));
  assert.ok(!validView({...view,intrinsics:[1,1,.5]}));
  assert.ok(validView({...view,intrinsics:undefined}));
  assert.ok(!validView({...view,intrinsics:undefined,fov:5}));
  assert.deepEqual(fitResolution(1920,1080,true),{width:1600,height:900});
  assert.deepEqual(fitResolution(1920,1080,false),{width:1920,height:1080});
  for (const [w,h] of [[4096,4096],[2000,3000],[65536,1],[480,360]])
    assert.ok(validView({...view,...fitResolution(w,h,true)}));
});
