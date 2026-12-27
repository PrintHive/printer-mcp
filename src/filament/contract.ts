import { z } from "zod";

// Same slot, color and material rules as printer-mcp's ams_plan.
export const slotName = z
  .string()
  .regex(/^[A-D][1-4]$/)
  .describe("Standard AMS slot A1 to D4");
export const materialType = z
  .string()
  .max(32)
  .regex(/^[A-Za-z][A-Za-z0-9.+_-]*(?: [A-Za-z0-9.+_-]+)*$/);
export const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const label = z.string().trim().min(1).max(96);
export const finish = z.enum(["matte", "standard", "silk"]);
const currency = z.string().regex(/^[A-Z]{3}$/);

export const filament = z.object({
  id: z.string().min(1).max(128),
  brand: label,
  name: label,
  material: materialType,
  finish: finish.nullable(),
  color: z.object({
    name: label,
    hex: hexColor,
    source: z.enum(["measured", "maker", "photo"]),
  }),
  netWeightGrams: z.number().positive().max(25000).nullable(),
  diameterMm: z.number().positive().max(5),
  nozzleMinC: z.number().min(0).max(600).nullable(),
  spool: z.object({
    widthMm: z.number().positive().nullable(),
    outerDiameterMm: z.number().positive().nullable(),
    cardboard: z.boolean().nullable(),
  }),
  offer: z
    .object({
      retailer: label,
      priceMinor: z.number().int().min(0),
      currency,
      checkedAt: z.number().int(),
      url: z
        .url({ protocol: /^https$/ })
        .max(2048)
        .nullable(),
    })
    .nullable(),
});
export type Filament = z.infer<typeof filament>;

// The card's CSP permits no network, so images travel as raster or SVG data.
export const image = z.object({
  src: z
    .string()
    .max(200_000)
    .regex(
      /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/,
    ),
  kind: z.enum(["photo", "illustration"]),
});
export type FilamentImage = z.infer<typeof image>;

const described = z.object({
  material: materialType,
  hex: hexColor.nullable(),
  label: label.nullable(),
});
export type Described = z.infer<typeof described>;

export const slotState = z.object({
  slot: slotName,
  // What the printer reports. "unknown" is never treated as empty.
  presence: z.enum(["present", "empty", "unknown"]),
  observed: described.nullable(),
  // The recorded metadata. It can disagree with what is observed.
  assigned: described.nullable(),
  inUse: z.boolean().nullable(),
});
export type SlotState = z.infer<typeof slotState>;

export const printer = z.object({
  name: z.string().min(1).max(64),
  model: label,
  nozzleMaxC: z.number().positive().nullable(),
  materials: z.array(materialType).max(64).nullable(),
  spoolLimits: z
    .object({
      minWidthMm: z.number(),
      maxWidthMm: z.number(),
      minDiameterMm: z.number(),
      maxDiameterMm: z.number(),
    })
    .nullable(),
  slots: z.array(slotState).max(16),
  checkedAt: z.number().int(),
});
export type Printer = z.infer<typeof printer>;

/** Every method only reads. The app has no port that can write or move filament. */
export type Providers = {
  /** Shown on the card, so a viewer knows where the results came from. */
  source: { label: string; sample: boolean };
  filaments(material: string): Promise<unknown[]>;
  images?(ids: string[]): Promise<Record<string, unknown>>;
  /** Spools on hand, or null when the inventory cannot answer. */
  spoolsOnHand(filamentId: string): Promise<number | null>;
  printers(): Promise<unknown[]>;
};

export const queryInput = z.strictObject({
  material: materialType.describe("Material type, such as PLA"),
  hex: hexColor.describe("Target color as #RRGGBB"),
  finish: finish.optional().describe("Omit to accept any finish"),
  netWeightGrams: z
    .number()
    .positive()
    .max(25000)
    .optional()
    .describe("Filament weight in grams, so 1 kg is 1000"),
  brand: label.optional(),
  maxPrice: z.number().positive().max(10000).optional(),
  currency: currency.default("USD"),
  sort: z.enum(["match", "price"]).default("match"),
  printer: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe("Printer alias. Omit when the user did not name one."),
  slot: slotName.optional(),
});
export type Query = z.infer<typeof queryInput>;
