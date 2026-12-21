// Private full-Manny comparison only. GLTFLoader normalizes the first four
// weights independently; the second set is still in original GLB units.
export function fullSkinVertex(source) {
  const chunks = {
    skinning_pars_vertex: `
      #include <skinning_pars_vertex>
      attribute vec4 joints_1;
      attribute vec4 weights_1;`,
    skinbase_vertex: `
      #include <skinbase_vertex>
      mat4 fullSkin = (1.0 - dot(weights_1, vec4(1.0))) * (
        skinWeight.x * boneMatX + skinWeight.y * boneMatY +
        skinWeight.z * boneMatZ + skinWeight.w * boneMatW);
      fullSkin += weights_1.x * getBoneMatrix(joints_1.x);
      fullSkin += weights_1.y * getBoneMatrix(joints_1.y);
      fullSkin += weights_1.z * getBoneMatrix(joints_1.z);
      fullSkin += weights_1.w * getBoneMatrix(joints_1.w);
      fullSkin = bindMatrixInverse * fullSkin * bindMatrix;`,
    skinnormal_vertex: `
      objectNormal = mat3(fullSkin) * objectNormal;
      #ifdef USE_TANGENT
        objectTangent = mat3(fullSkin) * objectTangent;
      #endif`,
    skinning_vertex: `transformed = (fullSkin * vec4(transformed, 1.0)).xyz;`,
  };
  for (const [name, code] of Object.entries(chunks)) {
    const include = `#include <${name}>`;
    if (!source.includes(include)) throw Error(`Missing skinning chunk: ${name}`);
    source = source.replace(include, code);
  }
  return source;
}
