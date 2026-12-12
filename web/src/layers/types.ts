import type { Map } from "maplibre-gl";

export type SetStatus = (msg: string | null) => void;

export type MapLayer = {
  enable(map: Map, setStatus: SetStatus): void | Promise<void>;
  disable(map: Map): void;
};
