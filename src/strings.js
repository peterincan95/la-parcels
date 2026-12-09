// All of the app's copy. Read at render time, so edits show without a reload.
export const COPY = {
  pageTitle: "LA County Parcels",

  // The headline: "Plot [use code] parcels in [city] by [variable]"
  headline: {
    beforeUse: "Plot",
    beforeCity: "parcels in",
    beforeVariable: "by",
  },

  variables: {
    land: "Land Value",
    impr: "Improvement Value",
    total: "Total Value",
    year: "Year Built",
    units: "Number of Units",
    sqft: "Square Footage",
    ppsf: "Value/ Sq Ft",
  },

  useMenu: {
    all: "All",
    columns: ["Use category", "Property use", "Use detail", "Feature"],
    search: "Search property uses",
    blank: "Unspecified",
    noChildren: "No further breakdown",
  },

  cityMenu: {
    all: "LA County",
    column: "Cities",
    search: "Search cities",
  },

  variableMenu: {
    column: "Variables",
    search: "Search variables",
  },

  // Shared by the menus
  menu: {
    sortByName: "A–Z",
    sortByNameHint: "Sort alphabetically",
    sortByCount: "Most parcels",
    sortByCountHint: "Sort by number of parcels, most first",
    results: "Results",
    resultCount: "{count} results",
    noMatches: "No matches for “{query}”",
  },

  filter: {
    button: "Filter values",
    min: "Minimum",
    max: "Maximum",
    histogram: "Histogram of values for the selected parcels",
  },

  // The settings panel under the headline
  settings: {
    button: "Map settings",
    pointSize: "Point size",
    pointOpacity: "Point opacity",
    colors: "{variable} colors",
    reverse: "Invert",
    rampGroups: { sequential: "Sequential", diverging: "Diverging" },
    cityOutlines: "Municipality outlines",
    cityLabels: "Municipality labels",
    reset: "Reset to defaults",
  },

  // The popup a click on a parcel opens
  popup: {
    close: "Close",
    unknown: "—", // shown for a value of 0 (unknown)
  },

  // The stats panel, top right of the map: the number of parcels shown (after the filters),
  // then each variable's mean over them
  stats: {
    mean: "Mean",
  },
  count: {
    one: "plot",
    other: "plots",
  },

  map: "Map of LA County parcels, each colored by the selected variable",
  legend: "Color key",
  loading: "Loading parcels… {percent}%",
  loadError: "The parcel data couldn't be loaded. Check your connection and reload the page.",
};
