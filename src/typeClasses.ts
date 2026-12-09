/**
 * The Type variable: each parcel's use code sorted into a few classes
 * (Mockups/ZoneClasses.png). Stored as the class's number, 1 up, in the order below;
 * 0 is a missing use code. Colours are CONFIG.variables.type.colors, names COPY.typeClasses.
 */
import type { Meta } from "./data";

export type TypeGroup = "residential" | "commercial" | "industrial" | "farm";

export const TYPE_CLASSES = [
  { key: "single", group: "residential" },
  { key: "twoToFive", group: "residential" },
  { key: "fivePlus", group: "residential" },
  { key: "residentialOther", group: "residential" },
  { key: "store", group: "commercial" },
  { key: "office", group: "commercial" },
  { key: "commercialOther", group: "commercial" },
  { key: "manufacturing", group: "industrial" },
  { key: "warehousing", group: "industrial" },
  { key: "industrialOther", group: "industrial" },
  { key: "dryFarm", group: "farm" },
  { key: "irrigatedFarm", group: "farm" },
  { key: "institutional" },
  { key: "recreational" },
  { key: "miscellaneous" },
] as const satisfies readonly { key: string; group?: TypeGroup }[];

export type TypeClassKey = (typeof TYPE_CLASSES)[number]["key"];

/** The class key for a use code's first two levels (the assessor's names), or null if missing. */
function classOf(category: string, use: string): TypeClassKey | null {
  switch (category) {
    case "Residential":
      if (use === "Single Family Residence") return "single";
      if (use === "Five or More Units or Apartments (Any Combination)") return "fivePlus";
      if (["Double, Duplex, or Two Units", "Three Units (Any Combination)", "Four Units (Any Combination)"].includes(use))
        return "twoToFive";
      return "residentialOther";
    case "Commercial":
      if (use === "Store" || use === "Store Combination") return "store";
      if (use === "Office Building" || use === "Professional Building") return "office";
      return "commercialOther";
    case "Industrial":
      if (["Light Manufacturing", "Heavy Manufacturing", "Food Processing Plant", "Mineral Processing"].includes(use))
        return "manufacturing";
      if (use === "Warehousing, Distribution, Storage" || use === "Open Storage") return "warehousing";
      return "industrialOther";
    case "Dry Farm":
      return "dryFarm";
    case "Irrigated Farm":
      return "irrigatedFarm";
    case "Institutional":
      return "institutional";
    case "Recreational":
      return "recreational";
    case "Miscellaneous":
      return "miscellaneous";
    default:
      return null;
  }
}

/** Each parcel's class number (1 up, 0 for a missing use code), from its use-code combo. */
export function typeValues(meta: Meta, use: Uint16Array) {
  const { levels, combos } = meta.useCodes;
  const byCombo = combos.map((combo) => {
    const key = classOf(levels[0]![combo[0]!]!, levels[1]![combo[1]!]!);
    return key ? TYPE_CLASSES.findIndex((c) => c.key === key) + 1 : 0;
  });
  const out = new Uint16Array(use.length);
  for (let i = 0; i < use.length; i++) out[i] = byCombo[use[i]!]!;
  return out;
}
