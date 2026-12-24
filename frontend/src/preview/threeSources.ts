import core from '../../node_modules/three/build/three.core.min.js?raw'
import moduleSource from '../../node_modules/three/build/three.module.min.js?raw'
import license from '../../node_modules/three/LICENSE?raw'
import type { ThreeSources } from './three'

const addons = import.meta.glob<string>([
  '../../node_modules/three/examples/jsm/controls/{OrbitControls,TrackballControls,MapControls}.js',
  '../../node_modules/three/examples/jsm/loaders/{GLTFLoader,FontLoader}.js',
  '../../node_modules/three/examples/jsm/geometries/{TextGeometry,RoundedBoxGeometry}.js',
  '../../node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
  '../../node_modules/three/examples/jsm/environments/RoomEnvironment.js',
  '../../node_modules/three/examples/jsm/postprocessing/{EffectComposer,Pass,RenderPass,ShaderPass,UnrealBloomPass,MaskPass,OutputPass}.js',
  '../../node_modules/three/examples/jsm/shaders/{OutputShader,CopyShader,LuminosityHighPassShader}.js',
], { query: '?raw', import: 'default', eager: true })

export const threeSources: ThreeSources = {
  'three/core': core,
  three: '/*' + license + '*/\n' + moduleSource,
}
for (const [path, source] of Object.entries(addons)) {
  threeSources['three/addons/' + path.split('/examples/jsm/')[1]] = source
}
