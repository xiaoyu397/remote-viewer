import {Matrix4, Quaternion} from 'three';

const cvToGL = new Quaternion(1, 0, 0, 0); // OpenCV right, down, forward → Three right, up, back.
const matrix = (m, n) => Array.isArray(m) && m.length === n &&
  m.every(row => Array.isArray(row) && row.length === n && row.every(Number.isFinite));
const close = (a, b) => Math.abs(a - b) < 1e-4;

function cameraView({K, camera_to_world: pose, width, height}) {
  if (!matrix(K, 3) || !matrix(pose, 4) ||
      ![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 65536) ||
      !close(K[0][1], 0) || !close(K[1][0], 0) ||
      !K[2].every((x,i) => close(x, i === 2 ? 1 : 0)) ||
      !pose[3].every((x,i) => close(x, i === 3 ? 1 : 0))) {
    throw Error('需要无倾斜的 K、camera_to_world、width 和 height');
  }
  const intrinsics = [K[0][0]/width, K[1][1]/height, K[0][2]/width, K[1][2]/height];
  if (!intrinsics.every((v,i) => i < 2 ? v > 0.001 && v < 1000 : Math.abs(v) < 10))
    throw Error('相机内参超出范围');

  const frame = new Matrix4().set(...pose.flat());
  const rotation = new Quaternion().setFromRotationMatrix(frame).normalize();
  const check = new Matrix4().makeRotationFromQuaternion(rotation);
  if (![0,1,2,4,5,6,8,9,10].every(i => close(check.elements[i], frame.elements[i])))
    throw Error('camera_to_world 需要正交旋转矩阵');
  return {
    width, height, intrinsics,
    position: pose.slice(0,3).map(row => row[3]),
    quaternion: rotation.multiply(cvToGL).toArray(),
    fov: 2 * Math.atan(.5 / intrinsics[1]) * 180 / Math.PI,
    near: .01, far: 1000, flipped: false
  };
}

// Accept Streaming SHARP camera archives, never the diagnostic re-estimated anchors.
export function readCameras(data) {
  const groups = data?.cameras ? [data.cameras] : data?.pair ? [data.pair, data.evaluation]
    : data?.K ? [{'0':data}] : [data];
  const frames = new Map();
  for (const group of groups) {
    for (const [id, camera] of Object.entries(group ?? {})) {
      if (!camera?.K || frames.has(id)) continue;
      try { frames.set(id, cameraView(camera)); }
      catch (e) { throw Error('帧 ' + id + '：' + e.message); }
    }
  }
  if (!frames.size) throw Error('未找到相机，请选择包含内外参和图像尺寸的 cameras.json');
  return frames;
}

export function applyProjection(camera, intrinsics) {
  if (!intrinsics) {
    camera.updateProjectionMatrix();
    return;
  }
  // Normalized intrinsics survive uniform downsampling on the remote renderer.
  const [fx, fy, cx, cy] = intrinsics;
  const n = camera.near;
  camera.projectionMatrix.makePerspective(-cx*n/fx, (1-cx)*n/fx, cy*n/fy, -(1-cy)*n/fy, n, camera.far);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export function fitResolution(width, height, remote) {
  const scale = Math.min(1, (remote ? 1600 : 4096) / Math.max(width,height),
    Math.sqrt((remote ? 1440000 : 8388608) / (width*height)));
  return {width:Math.max(1, Math.floor(width*scale)), height:Math.max(1, Math.floor(height*scale))};
}
