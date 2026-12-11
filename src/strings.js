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
    lot: "Lot Size",
    ppsf: "Value/ Sq Ft",
    type: "Type",
  },

  // After the variable's name in the legend, in parentheses; "" for none
  legendUnits: {
    land: "$",
    impr: "$",
    total: "$",
    year: "",
    units: "",
    sqft: "ft²",
    lot: "acres",
    ppsf: "$/ft²",
  },

  // Type's classes, as the legend groups them (from Mockups/ZoneClasses.png)
  typeGroups: {
    residential: "Residential",
    commercial: "Commercial",
    industrial: "Industrial",
    farm: "Farm",
  },
  typeClasses: {
    single: "Single Unit",
    twoToFive: "2-5 Units",
    fivePlus: "5+ Units",
    residentialOther: "Residential - Other",
    store: "Store",
    office: "Office Building",
    commercialOther: "Commercial - Other",
    manufacturing: "Manufacturing",
    warehousing: "Warehousing",
    industrialOther: "Industrial - Other",
    dryFarm: "Dry Farm",
    irrigatedFarm: "Irrigated Farm",
    institutional: "Institutional",
    recreational: "Recreational",
    miscellaneous: "Miscellaneous",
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

  // The address search, top right
  search: {
    label: "Search addresses", // also its placeholder
    failed: "Couldn’t load addresses. Try again.", // when the addresses can't load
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
    roads: "Roads",
    selectedRange: "Set range using selected data",
    reset: "Reset to defaults",
  },

  // The popup a click on a parcel opens
  popup: {
    close: "Close",
    unknown: "—", // shown for a value of 0 (unknown)
    // On a lot several parcels share (condo units): which one is listed, and the arrows' names
    unitCount: "{index} / {count}",
    previousUnit: "Previous unit",
    nextUnit: "Next unit",
  },

  // The scale bar over the color key
  scale: {
    miles: "{value} mi",
    feet: "{value} ft",
  },

  // The stats panel, top right of the map: the number of parcels shown (after the filters),
  // then each variable's mean over them
  stats: {
    mean: "Average",
  },
  count: {
    one: "plot",
    other: "plots",
  },

  // Bottom right of the map
  credits: {
    byline: "Peter Atwood, 2026",
    data: "Data: LA County Assessor, U.S. Census Bureau, USGS 3DEP, © OpenStreetMap contributors",
  },

  map: "Map of LA County parcels, each colored by the selected variable",
  legend: "Color key",
  loading: "Loading parcels… {percent}%",
  loadError: "The parcel data couldn't be loaded. Check your connection and reload the page.",
};
