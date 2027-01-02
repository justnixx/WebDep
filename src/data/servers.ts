export interface Server {
  name: string;
  /** Longitude and latitude. */
  at: [number, number];
}

/** The first one runs the panel. The others join in this order. */
export const SERVERS: Server[] = [
  { name: "Frankfurt", at: [8.7, 50.1] },
  { name: "Virginia", at: [-77.5, 39] },
  { name: "São Paulo", at: [-46.6, -23.5] },
  { name: "Cape Town", at: [18.4, -33.9] },
  { name: "Mumbai", at: [72.9, 19.1] },
  { name: "Singapore", at: [103.8, 1.35] },
  { name: "Tokyo", at: [139.7, 35.7] },
  { name: "Sydney", at: [151.2, -33.9] },
];

/** Files on their way between two servers, looping for as long as the globe is on screen. */
export const TRANSFERS: { from: number; to: number; file: string }[] = [
  { from: 0, to: 1, file: "shop.tar.gz" },
  { from: 1, to: 2, file: "orders.tar.gz" },
  { from: 3, to: 0, file: "photos.tar.gz" },
  { from: 0, to: 4, file: "blog.tar.gz" },
  { from: 4, to: 5, file: "bot.tar.gz" },
  { from: 6, to: 5, file: "api.tar.gz" },
  { from: 5, to: 7, file: "docs.tar.gz" },
  { from: 2, to: 3, file: "radio.tar.gz" },
  { from: 4, to: 6, file: "maps.tar.gz" },
  { from: 1, to: 0, file: "backup.tar.gz" },
];
