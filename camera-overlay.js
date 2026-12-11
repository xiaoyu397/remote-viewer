import {BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Line,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Raycaster,
  SphereGeometry, SRGBColorSpace, TextureLoader, Vector2, Vector3} from 'three';
import {cameraMatrix,imageCorners} from './scene-manifest.js';

const COLORS={context:0x60a5fa,target:0xfbbf24,future:0x9ca3af,unselected:0x64748b};
const ROLE_COLORS=[COLORS.unselected,COLORS.context,COLORS.target];
export function createCameraOverlay(manifest,{textures=true}={}) {
  const root=new Group(), loader=textures?new TextureLoader():null, raycaster=new Raycaster();
  const sphere=new SphereGeometry(.035,8,6);
  const resources=new Set([sphere]), markers=[], picks=[];
  let closed=false;
  const own=value=>{resources.add(value);return value;};
  const entries=manifest.cameras;
  for(const [i,entry] of entries.entries()) {
    const group=new Group();
    const matrix=cameraMatrix(entry);
    group.position.setFromMatrixPosition(matrix);
    group.quaternion.setFromRotationMatrix(matrix);
    root.add(group);
    const corners=imageCorners(entry), zero=new Vector3();
    const segments=[];
    for(let j=0;j<4;j++) segments.push(zero,corners[j],corners[j],corners[(j+1)%4]);
    const color=COLORS[entry.role];
    const lines=new LineSegments(own(new BufferGeometry().setFromPoints(segments)),
      own(new LineBasicMaterial({color})));
    group.add(lines);
    const dot=new Mesh(sphere,own(new MeshBasicMaterial({color})));
    dot.userData.cameraIndex=i; group.add(dot); picks.push(dot);
    const geo=own(new BufferGeometry());
    geo.setAttribute('position',new Float32BufferAttribute(corners.flatMap(v=>v.toArray()),3));
    geo.setAttribute('uv',new Float32BufferAttribute([0,1,1,1,1,0,0,0],2));
    geo.setIndex([0,1,2,0,2,3]);
    const material=own(new MeshBasicMaterial({side:DoubleSide,color:0x888888,toneMapped:false}));
    const plane=new Mesh(geo,material); plane.userData.cameraIndex=i;
    group.add(plane); picks.push(plane);
    if(loader&&entry.imageURL) loader.load(entry.imageURL,texture=>{
      if(closed){texture.dispose();return;}
      own(texture); texture.colorSpace=SRGBColorSpace;
      material.color.setHex(0xffffff); material.map=texture; material.needsUpdate=true;
    },undefined,()=>{ /* Keep the frustum visible if an image is missing. */ });
    markers.push({group,lines,dot,plane,color});
  }
  const chronological=entries.map((entry,i)=>({entry,i})).sort((a,b)=>a.entry.frame-b.entry.frame);
  const trajectory=new Line(own(new BufferGeometry().setFromPoints(chronological.map(({i})=>markers[i].group.position))),
    own(new LineBasicMaterial({color:0x7dd3fc})));
  root.add(trajectory);
  return {
    root,
    update(view) {
      root.rotation.x=view.flipped?Math.PI:0;
      trajectory.visible=view.showTrajectory!==false;
      markers.forEach((marker,i)=>{
        marker.group.visible=view.showCameras!==false;
        marker.group.scale.setScalar(view.cameraSize||.2);
        marker.plane.visible=view.showImages!==false;
        const roleColor=ROLE_COLORS[view.selectionRoles?.[i]]??marker.color;
        const color=i===view.selectedCamera?0xff6d42:roleColor;
        marker.lines.material.color.setHex(color);
        marker.dot.material.color.setHex(color);
      });
      root.updateMatrixWorld(true);
    },
    pick(x,y,camera) {
      camera.updateMatrixWorld(true);
      raycaster.setFromCamera(new Vector2(x,y),camera);
      const visible=picks.filter(object=>object.visible&&object.parent.visible);
      return raycaster.intersectObjects(visible,false)[0]?.object.userData.cameraIndex;
    },
    dispose() {
      closed=true; root.removeFromParent();
      for(const item of resources) item.dispose();
      resources.clear();
    }
  };
}
