/**
 * MapLibre for vector map styles (Bases maps, maps of interactive views). MapLibre 6 loads its worker from
 * `./maplibre-gl-worker.mjs` next to its own module, which Vite does not copy: without this the map stays blank.
 */
export async function loadMapLibreLeaflet() {
  const [gl, mod, worker] = await Promise.all([
    import('maplibre-gl'),
    import('@maplibre/maplibre-gl-leaflet'),
    import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
    import('maplibre-gl/dist/maplibre-gl.css'),
  ]);
  gl.setWorkerUrl(new URL(worker.default, location.href).href);
  return mod;
}
