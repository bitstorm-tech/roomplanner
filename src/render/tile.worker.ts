import { tileMaps, type TileRequest } from './tileTexture.ts';

self.onmessage = (e: MessageEvent<TileRequest & { id: number }>) => {
  const maps = tileMaps(e.data);
  (self as unknown as Worker).postMessage({ id: e.data.id, maps }, [maps.color.buffer, maps.normal.buffer, maps.rough.buffer]);
};
