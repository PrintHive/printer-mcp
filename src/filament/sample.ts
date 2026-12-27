import type { Filament, Printer, Providers } from "./contract.js";

const hour = 3_600_000;
type Row = {
  id: string;
  brand: string;
  name: string;
  color: [name: string, hex: string, source?: Filament["color"]["source"]];
  price: [minor: number, retailer: string, hoursAgo: number] | null;
} & Partial<
  Pick<
    Filament,
    "material" | "finish" | "netWeightGrams" | "spool" | "nozzleMinC"
  >
>;

// Invented brands, products, retailers and prices. No real listing is implied.
const rows: Row[] = [
  {
    id: "tessel-royal-violet",
    brand: "Tessel",
    name: "Matte PLA",
    color: ["Royal Violet", "#64359A", "measured"],
    price: [2199, "Sample Filament Shop", 3],
  },
  {
    id: "northline-iris",
    brand: "Northline",
    name: "PLA Matte",
    color: ["Iris", "#6B3FA0"],
    price: [1749, "Sample Maker Supply", 9],
    spool: { widthMm: 66, outerDiameterMm: 200, cardboard: true },
  },
  {
    id: "fathom-plum-night",
    brand: "Fathom",
    name: "Soft Matte PLA",
    color: ["Plum Night", "#5B2C83"],
    price: [2450, "Sample Filament Shop", 288],
  },
  {
    id: "coilworks-amethyst",
    brand: "Coilworks",
    name: "Matte PLA",
    color: ["Amethyst", "#7446A8", "photo"],
    price: null,
  },
  {
    id: "northline-regal",
    brand: "Northline",
    name: "Silk PLA",
    color: ["Regal", "#663399"],
    finish: "silk",
    price: [2299, "Sample Maker Supply", 9],
  },
  {
    id: "tessel-violet-750",
    brand: "Tessel",
    name: "Matte PLA",
    color: ["Royal Violet", "#64359A", "measured"],
    netWeightGrams: 750,
    price: [1799, "Sample Filament Shop", 3],
  },
  {
    id: "bulk-grape",
    brand: "Coilworks",
    name: "Workshop Matte PLA",
    color: ["Grape", "#62309A"],
    price: [1599, "Sample Maker Supply", 30],
    spool: { widthMm: 80, outerDiameterMm: 220, cardboard: false },
  },
  {
    id: "fathom-lilac",
    brand: "Fathom",
    name: "Soft Matte PLA",
    color: ["Lilac", "#A98BC9"],
    price: [2450, "Sample Filament Shop", 5],
  },
  {
    id: "tessel-petg-violet",
    brand: "Tessel",
    name: "PETG",
    material: "PETG",
    finish: "standard",
    color: ["Deep Violet", "#5F2F92", "measured"],
    nozzleMinC: 230,
    price: [2399, "Sample Filament Shop", 3],
  },
];

const illustration = (hex: string) =>
  "data:image/svg+xml;base64," +
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><ellipse cx="96" cy="80" rx="46" ry="68" fill="#2b2b2b"/><path d="M58 22h38v116H58z" fill="${hex}"/><ellipse cx="96" cy="80" rx="34" ry="58" fill="${hex}"/><g stroke="#000" stroke-opacity=".16" stroke-width="1.5" fill="none">${[66, 73, 80, 87, 94].map((x) => `<path d="M${x} 24q14 56 0 112"/>`).join("")}</g><ellipse cx="56" cy="80" rx="46" ry="68" fill="#3a3a3a"/><ellipse cx="56" cy="80" rx="42" ry="63" fill="#4a4a4a"/><g fill="#2b2b2b"><ellipse cx="56" cy="42" rx="9" ry="13"/><ellipse cx="56" cy="118" rx="9" ry="13"/><ellipse cx="33" cy="80" rx="8" ry="14"/><ellipse cx="79" cy="80" rx="8" ry="14"/></g><ellipse cx="56" cy="80" rx="13" ry="19" fill="#111"/></svg>`,
  ).toString("base64");

export function sampleProviders(now = Date.now): Providers {
  const filaments = (): Filament[] =>
    rows.map(
      ({ color: [colorName, hex, source = "maker"], price, ...row }) => ({
        material: "PLA",
        finish: "matte",
        netWeightGrams: 1000,
        diameterMm: 1.75,
        nozzleMinC: 190,
        spool: { widthMm: 66, outerDiameterMm: 200, cardboard: false },
        ...row,
        color: { name: colorName, hex, source },
        offer: price && {
          priceMinor: price[0],
          currency: "USD",
          retailer: price[1],
          checkedAt: now() - price[2] * hour,
          url: `https://example.com/filament/${row.id}`,
        },
      }),
    );
  const printers = (): Printer[] => [
    {
      name: "studio-1",
      model: "Sample AMS printer",
      nozzleMaxC: 300,
      materials: ["PLA", "PETG", "ABS", "ASA"],
      spoolLimits: {
        minWidthMm: 50,
        maxWidthMm: 68,
        minDiameterMm: 197,
        maxDiameterMm: 202,
      },
      slots: [
        ["A1", "PLA", "#F0EEE9", "Bone"] as const,
        ["A2", "PETG", "#1B1B1B", "Black"] as const,
        ["A3", "PLA", "#39A845", "Green"] as const,
      ]
        .map(([slot, material, hex, label]): Printer["slots"][number] => ({
          slot,
          presence: "present",
          observed: { material, hex, label: null },
          assigned: { material, hex, label },
          inUse: slot === "A1",
        }))
        .concat({
          slot: "A4",
          presence: "empty",
          observed: null,
          assigned: null,
          inUse: false,
        }),
      checkedAt: now(),
    },
  ];
  return {
    source: { label: "Sample catalog", sample: true },
    filaments: async (material) =>
      filaments().filter(
        (f) => f.material.toLowerCase() === material.toLowerCase(),
      ),
    images: async (ids) =>
      Object.fromEntries(
        filaments()
          .filter((f) => ids.includes(f.id))
          .map((f) => [
            f.id,
            { src: illustration(f.color.hex), kind: "illustration" },
          ]),
      ),
    spoolsOnHand: async (id) => (id === "fathom-plum-night" ? 1 : 0),
    printers: async () => printers(),
  };
}
