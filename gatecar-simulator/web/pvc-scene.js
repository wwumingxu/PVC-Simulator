export const TRACK_BLUE = '#374373';

export function zebraOffsets(mark) {
 const pitch=mark.stripe_width+mark.gap, middle=(mark.stripe_count-1)/2;
 return Array.from({length:mark.stripe_count},(_,i)=>(i-middle)*pitch);
}

export function buildPvcTrack(THREE,platform,roadGroup,courseData,colored){
 const {source}=courseData,[w,h]=source.board_m,[cx,cy]=source.board_centre_m??[w/2,h/2];
 const polygons=courseData.road_polygons??[courseData.road_polygon];
 platform.geometry.dispose();platform.geometry=new THREE.BoxGeometry(w,.012,h);
 platform.rotation.set(0,0,0);platform.position.set(cx,-.006,-cy);
 platform.material.color.set(colored?TRACK_BLUE:0xffffff);
 const path=ring=>ring.slice(0,-1).map(([x,y])=>new THREE.Vector2(x,y));
 for(const rings of polygons){
   let geometry;
   if(polygons.length===1 && courseData.road_triangles?.length){
     // Photos carry a constrained triangulation of their exact road and islands.
     // Ring closure repeats are excluded from the serialized index ordering.
     const positions=[];
     for(const ring of rings)for(let i=0;i<ring.length-1;i++)positions.push(ring[i][0],ring[i][1],0);
     geometry=new THREE.BufferGeometry();
     geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
     geometry.setIndex(courseData.road_triangles);
   }else{
     const [outer,...holes]=rings,shape=new THREE.Shape(path(outer));
     shape.holes=holes.map(r=>new THREE.Path(path(r)));
     geometry=new THREE.ShapeGeometry(shape);
   }
   const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:colored?0xf5f5f7:0xffffff,side:THREE.DoubleSide}));
   mesh.rotation.x=-Math.PI/2;mesh.position.y=.003;roadGroup.add(mesh);
 }
 for(const b of courseData.features||[])if(b.kind==='brick'){
   const brick=new THREE.Mesh(new THREE.BoxGeometry(b.length,b.height,b.width),new THREE.MeshStandardMaterial({color:b.color,roughness:1}));
   brick.position.set(b.centre[0],.003+b.height/2,-b.centre[1]);brick.rotation.y=b.heading;
   roadGroup.add(brick);
 }else if(b.kind==='zebra'){
   const vertices=[],l=b.length/2;
   for(const offset of zebraOffsets(b)){
     const z0=-offset-b.stripe_width/2,z1=-offset+b.stripe_width/2;
     vertices.push(-l,0,z1, l,0,z1, l,0,z0, -l,0,z1, l,0,z0, -l,0,z0);
   }
   const geometry=new THREE.BufferGeometry();
   geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
   const tape=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:b.color}));
   tape.rotation.y=b.heading;tape.position.set(b.centre[0],.004,-b.centre[1]);roadGroup.add(tape);
 }else if(b.kind==='ramp' && b.section){
   const face=new THREE.Shape(b.section.map(([station,height])=>new THREE.Vector2(station,height)));
   face.closePath();
   const geom=new THREE.ExtrudeGeometry(face,{depth:b.width,bevelEnabled:false});
   geom.translate(0,0,-b.width/2);
   const ramp=new THREE.Mesh(geom,new THREE.MeshStandardMaterial({color:0xf5f5f7,roughness:1}));
   ramp.rotation.y=b.heading;ramp.position.set(b.centre[0],.004,-b.centre[1]);
   ramp.castShadow=true;ramp.receiveShadow=true;roadGroup.add(ramp);
 }else if(b.kind==='ramp'){
   const geom=new THREE.PlaneGeometry(b.length,b.width,32,1),p=geom.attributes.position;
   for(let i=0;i<p.count;i++)p.setZ(i,b.height*(1+Math.cos(2*Math.PI*p.getX(i)/b.length))/2);
   geom.computeVertexNormals();
   const ramp=new THREE.Mesh(geom,new THREE.MeshStandardMaterial({color:0xf5f5f7,side:THREE.DoubleSide}));
   ramp.rotation.order='YXZ';ramp.rotation.x=-Math.PI/2;ramp.rotation.y=b.heading;
   ramp.position.set(b.centre[0],.004,-b.centre[1]);roadGroup.add(ramp);
 }
 if(!colored)for(const ring of polygons.flat()){
   const pts=ring.map(([x,y])=>new THREE.Vector3(x,.005,-y));
   roadGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0x15202b})));
 }
}
