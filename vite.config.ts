import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  assetsInclude: ['**/*.tza'],
  build: { target: 'esnext', chunkSizeWarningLimit: 4000 },
  // Alles auf einmal vorbündeln, damit nur eine Instanz von Three.js existiert.
  optimizeDeps: {
    include: [
      'three/webgpu', 'three/tsl', 'three-gpu-pathtracer/webgpu', 'oidn-webgpu',
      'three/examples/jsm/controls/OrbitControls.js', 'three/examples/jsm/lighting/LightProbeGrid.js',
      'three/examples/jsm/loaders/GLTFLoader.js',
      'three/examples/jsm/geometries/RoundedBoxGeometry.js', 'three/examples/jsm/utils/BufferGeometryUtils.js',
    ],
  },
  server: { watch: { ignored: ['**/data/**'] } },
});
