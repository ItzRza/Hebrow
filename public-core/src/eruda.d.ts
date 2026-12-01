// Minimal type shim for the `eruda` inspector package (it ships no typings).
// The real implementation is bundled offline by Vite and loaded on demand.

interface ErudaApi {
  init(options?: {
    tool?: string[];
    useShadowDom?: boolean;
    autoShow?: boolean;
    [key: string]: unknown;
  }): void;
  show(): void;
  hide(): void;
  destroy(): void;
  get(name: string): unknown;
}

declare module "eruda" {
  const eruda: ErudaApi;
  export default eruda;
}
