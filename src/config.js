// Everything that shapes the map. Read at draw time, so live edits show on the next frame.
export const CONFIG = {
  // Variables
  // Each variable's colour ramp (cmocean or Scientific colour maps, see colormaps.js),
  // its scale, and the values at the two ends of the ramp. Values past the ends take the end colours.
  variables: {
    land: {
      colormap: "scm/lajolla",
      reverseColormap: false,
      scale: "log", // linear or log
      rampMin: 20000, // $
      rampMax: 20000000, // $
    },
    impr: {
      colormap: "scm/lipari",
      reverseColormap: false,
      scale: "log", // linear or log
      rampMin: 10000, // $
      rampMax: 20000000, // $
    },
    total: {
      colormap: "cmocean/thermal",
      reverseColormap: false,
      scale: "log", // linear or log
      rampMin: 50000, // $
      rampMax: 30000000, // $
    },
    year: {
      colormap: "scm/managua",
      reverseColormap: false,
      scale: "linear", // linear or log
      rampMin: 1900,
      rampMax: 2025,
    },
    units: {
      colormap: "cmocean/matter",
      reverseColormap: true,
      scale: "log", // linear or log
      rampMin: 1,
      rampMax: 200,
    },
    sqft: {
      colormap: "cmocean/ice",
      reverseColormap: false,
      scale: "log", // linear or log
      rampMin: 500, // ft²
      rampMax: 50000, // ft²
    },
    lot: {
      colormap: "cmocean/speed",
      reverseColormap: true,
      scale: "log", // linear or log
      rampMin: 0.05, // acres
      rampMax: 10, // acres
    },
    ppsf: {
      colormap: "scm/bamako",
      reverseColormap: false,
      scale: "log", // linear or log
      rampMin: 50, // $/ft²
      rampMax: 2000, // $/ft²
    },
    // Type: one colour per class (names in strings.js, use codes in typeClasses.ts)
    type: {
      colors: {
        single: "#ffc663",
        twoToFive: "#ffa100",
        fivePlus: "#a74000",
        residentialOther: "#ffe500",
        store: "#4cedb4",
        office: "#5770fe",
        commercialOther: "#5cccee",
        manufacturing: "#fa3845",
        warehousing: "#a3162e",
        industrialOther: "#ff94a3",
        dryFarm: "#abff3d",
        irrigatedFarm: "#2bf24d",
        institutional: "#be40de",
        recreational: "#ff571a",
        miscellaneous: "#8e8e8e",
      },
    },
  },

  // With "Set range using selected data" on, a ramp leaves this share of the picked parcels past
  // each of its ends, so a few extreme values don't flatten the rest.
  selectedRangeTrim: 0.02,

  // Points
  pointSize: 0.5, // CSS px at the home view; under a device pixel, points get fainter instead
  pointOpacity: 0.55, // 0–1; each point's own
  pointStacking: "average", // where points overlap: average, random (one of them on top) or highest
  pointGrowth: 0.6,  // size grows as zoom to this power
  pointSizeMax: 16.5, // CSS px
  roundPointsFrom: 4, // CSS px; smaller points are drawn as squares

  // Lots: zoomed in, points fade into the parcels' lot polygons (built by scripts/prep_lots.py).
  // Scales are in metres per CSS px.
  lotsLoadFrom: 4, // lots start loading at this scale
  lotsFadeFrom: 3, // all points at this scale and further out
  lotsFadeTo: 2, // all lots at this scale and further in
  lotOpacity: 0.9, // 0–1
  lotGapWidth: 1, // CSS px; the gap cut along lot edges
  lotGapFadeFrom: 3, // no gaps at this scale and further out
  lotGapFadeTo: 1, // full gaps at this scale and further in
  lotGlow: 0.25, // 0–1; share of the glow kept once lots show

  // Hillshade, under the points and clipped to the county (built by scripts/prep_map.py)
  hillshadeOpacity: 0.65, // 0–1; the hillshade over the background (0 hides it)
  hillshadeGround: 30, // 0–255; grey of flat ground
  hillshadeShadow: 1, // 0–1; how far the darkest slopes go towards black
  hillshadeHighlight: 45, // 0–255; grey added on fully lit slopes
  hillshadeDetail: 1.5, // device px per hillshade cell to aim for; higher shows coarser, smoother relief
  // Zoomed far in, the shading fades to flat ground, by map scale in metres per CSS px:
  hillshadeFadeFrom: 30, // fully shown at this scale and further out
  hillshadeFadeTo: 6,  // gone at this scale and further in

  // Roads (OpenStreetMap, built by scripts/prep_roads.py), as in the 311 apps: grey lines
  // that show where the map is darker than they are. Each tier is `width` CSS px wide and
  // fades in between two map scales, in metres per CSS px, up to its brightness; its names
  // show from labelFrom in.
  roadTiers: {
    highways: { width: 1, brightness: 0.4, fadeFrom: 1000, fadeTo: 600, labelFrom: 20 },
    major: { width: 1, brightness: 0.4, fadeFrom: 60, fadeTo: 30, labelFrom: 11 },
    local: { width: 1, brightness: 0.34, fadeFrom: 16, fadeTo: 9, labelFrom: 6 },
  },
  roadLabelColor: "#c4c4c4",
  roadLabelMax: 150, // names on screen at once

  // Outlines and labels
  countyLine: "rgb(255 255 255 / 45%)",
  countyLineWidth: 1.5, // CSS px
  cityLine: "rgb(255 255 255 / 22%)",
  cityLineWidth: 1, // CSS px
  cityLabelColor: "#d0d0d0",
  cityLabelMinWidth: 70, // CSS px; a city is labelled once its largest part is this wide on screen
  // A city picked in the menu: its outline and name stand out, and the rest fade
  pickedCityLine: "rgb(255 255 255 / 90%)",
  pickedCityLineWidth: 2, // CSS px
  pickedCityLabelColor: "#ffffff",
  unpickedOpacity: 0.3, // 0–1; the other outlines and names

  // Glow (as in the 311 apps): the points blurred at two sizes and screened back over them
  glowNear: 0.45, // 0–2; strength of the tight glow (a quarter of the map's resolution)
  glowFar: 0.4, // 0–2; strength of the wide glow (a sixteenth)

  // Opening: the hillshade fades in as the outlines and roads draw themselves in, then the parcels fade in once they've loaded
  drawInTime: 1500, // ms; every line is drawn from its start to its end over this long (0 for none)
  hillshadeFadeTime: 800, // ms
  parcelFadeTime: 200, // ms

  // View
  background: "#000000",
  mapFill: 0.94, // share of the map's width or height the county fills at the home view
  maxZoom: 1000,
  panMomentum: 120, // ms; how long the map glides on after a drag (0 for none). Off for visitors who prefer reduced motion

  searchViewWidth: 300, // metres of ground around an address the search goes to
  scaleBarMaxWidth: 120, // CSS px; the bar is the longest round distance that fits

  // Tooltip
  tooltipMinZoom: 12, // zoom (1 = whole county) from which hovering shows a parcel's value
  tooltipPickRadius: 8, // CSS px; how far from a point the pointer can be and still pick it

  // Filter
  histogramBins: 50,
  histogramHeight: "sqrt", // linear or sqrt: how bar height follows the count
};
