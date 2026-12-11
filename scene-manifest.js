import {Matrix4, Quaternion, Vector3} from 'three';

export const modelURL = path => '/model/'+path.split('/').map(encodeURIComponent).join('/');

// Only literal descendant paths; no external resources or traversal.
export function resolveAsset(manifestPath, value) {
  if (typeof value !== 'string' || !value || /[\\:\x00-\x1f]/.test(value) ||
      value.split('/').some(part=>!part || part==='.' || part==='..'))
    throw Error('无效的场景资源路径');
  return [...manifestPath.split('/').slice(0,-1),...value.split('/')].join('/');
}

const validMatrix=(m,n)=>Array.isArray(m)&&m.length===n&&
  m.every(row=>Array.isArray(row)&&row.length===n&&row.every(Number.isFinite));

export function parseManifest(path, data) {
  if (data?.format!=='remote-viewer-scene-v1' || data.coordinate_system!=='opencv')
    throw Error('不支持的场景清单版本或相机坐标系');
  const modelPath=data.model===null?null:resolveAsset(path,data.model);
  if (modelPath!==null&&!/\.(ply|splat|ksplat|spz|sog)$/i.test(modelPath)) throw Error('无效的 Gaussian 模型格式');
  if (!Array.isArray(data.cameras)||!data.cameras.length||data.cameras.length>512)
    throw Error('场景需要 1–512 个相机');
  const seen=new Set();
  const cameras=data.cameras.map(entry=>{
    if (typeof entry.id!=='string'||!entry.id||seen.has(entry.id)||
        !['context','target','future','unselected'].includes(entry.role)||
        !Number.isFinite(entry.frame)||!Number.isInteger(entry.width)||entry.width<=0||
        !Number.isInteger(entry.height)||entry.height<=0||
        !validMatrix(entry.K,3)||entry.K[0][0]<=0||entry.K[1][1]<=0||
        !validMatrix(entry.camera_to_world,4)||
        entry.camera_to_world[3].some((v,i)=>Math.abs(v-(i===3?1:0))>1e-6))
      throw Error('无效的相机参数');
    const rotation=entry.camera_to_world.slice(0,3).map(row=>row.slice(0,3));
    const axes=rotation.map(row=>new Vector3(...row));
    if (axes.some(v=>Math.abs(v.lengthSq()-1)>1e-4)||
        Math.abs(axes[0].dot(axes[1]))>1e-4||Math.abs(axes[0].dot(axes[2]))>1e-4||
        Math.abs(axes[1].dot(axes[2]))>1e-4||axes[0].clone().cross(axes[1]).dot(axes[2])<.9999||
        Math.abs(entry.K[0][1])>1e-6||Math.abs(entry.K[1][0])>1e-6||
        entry.K[2].some((v,i)=>Math.abs(v-(i===2?1:0))>1e-6))
      throw Error('无效的旋转矩阵或内参');
    seen.add(entry.id);
    const asset=key=>entry[key]==null?null:modelURL(resolveAsset(path,entry[key]));
    return {...entry,imageURL:asset('image'),renderURL:asset('render'),errorURL:asset('error')};
  });
  const trajectory=typeof data.trajectory==='string' ? data.trajectory : null;
  let overlap=null;
  if(data.overlap!=null) {
    const o=data.overlap, n=cameras.length;
    if(o.kind!=='gt-depth-reprojection'||!Array.isArray(o.directed)||o.directed.length!==n||
       !o.directed.every(row=>Array.isArray(row)&&row.length===n&&row.every(v=>v===null||(Number.isFinite(v)&&v>=0&&v<=1))))
      throw Error('无效的重叠率矩阵');
    overlap=o;
  }
  return {modelPath,cameras,trajectory,overlap};
}

export async function loadSceneManifest(path) {
  const response=await fetch(modelURL(path));
  if(!response.ok) throw Error('场景清单 HTTP '+response.status);
  return parseManifest(path,await response.json());
}

export function cameraMatrix(entry) {
  return new Matrix4().set(...entry.camera_to_world.flat());
}

export function cameraPose(entry, flipped=false) {
  const matrix=cameraMatrix(entry);
  // OpenCV (+Z forward, +Y down) to Three camera (-Z forward, +Y up).
  matrix.multiply(new Matrix4().makeRotationX(Math.PI));
  if (flipped) matrix.premultiply(new Matrix4().makeRotationX(Math.PI));
  return {
    position:new Vector3().setFromMatrixPosition(matrix),
    quaternion:new Quaternion().setFromRotationMatrix(matrix),
    fov:2*Math.atan(entry.height/(2*entry.K[1][1]))*180/Math.PI
  };
}

// Unit-depth corners in the OpenCV camera frame, TL/TR/BR/BL.
export function imageCorners(entry) {
  const {K,width,height}=entry;
  return [[0,0],[width,0],[width,height],[0,height]].map(([u,v])=>
    new Vector3((u-K[0][2])/K[0][0],(v-K[1][2])/K[1][1],1));
}
