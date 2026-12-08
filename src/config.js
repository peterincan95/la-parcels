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
      colormap: "scm/davos",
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
      colormap: "cmocean/speed",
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
  },

  // Points
  pointSize: 0.5, // CSS px at the home view; under a device pixel, points get fainter instead
  pointOpacity: 0.55, // 0–1; overlapping points blend, highest values on top
  pointGrowth: 0.6,  // size grows as zoom to this power
  pointSizeMax: 16.5, // CSS px
  roundPointsFrom: 4, // CSS px; smaller points are drawn as squares

  // Glow (as in the 311 apps): the points blurred at two sizes and screened back over them
  glowNear: 0.45, // 0–2; strength of the tight glow (a quarter of the map's resolution)
  glowFar: 0.4, // 0–2; strength of the wide glow (a sixteenth)

  // View
  background: "#000000",
  mapFill: 0.94, // share of the map's width or height the county fills at the home view
  maxZoom: 160,

  // Tooltip
  tooltipMinZoom: 12, // zoom (1 = whole county) from which hovering shows a parcel's value
  tooltipPickRadius: 8, // CSS px; how far from a point the pointer can be and still pick it

  // Filter
  histogramBins: 50,
  histogramHeight: "sqrt", // linear or sqrt: how bar height follows the count
};
