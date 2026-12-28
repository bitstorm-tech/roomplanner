import { computeSky, type SkyRequest } from './sky.ts';

self.onmessage = (e: MessageEvent<SkyRequest & { id: number }>) => {
  const r = computeSky(e.data);
  (self as unknown as Worker).postMessage({ id: e.data.id, ...r }, [r.withSun.buffer, r.withoutSun.buffer]);
};
