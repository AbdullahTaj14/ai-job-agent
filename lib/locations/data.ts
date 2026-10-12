/**
 * Compact location reference data, safe to import on the client.
 * The full city dataset (country-state-city) is only loaded on the server
 * for the city search.
 * The hub list is a starting point for quick selection, not a limit:
 * any city can be searched or typed in.
 */
/** Ordered by name. Written out so the server and every browser show the same names. */
const COUNTRY_NAMES: Record<string, string> = {
  AF: "Afghanistan", AX: "Åland Islands", AL: "Albania", DZ: "Algeria", AS: "American Samoa", AD: "Andorra",
  AO: "Angola", AI: "Anguilla", AQ: "Antarctica", AG: "Antigua & Barbuda", AR: "Argentina", AM: "Armenia",
  AW: "Aruba", AU: "Australia", AT: "Austria", AZ: "Azerbaijan", BS: "Bahamas", BH: "Bahrain", BD: "Bangladesh",
  BB: "Barbados", BY: "Belarus", BE: "Belgium", BZ: "Belize", BJ: "Benin", BM: "Bermuda", BT: "Bhutan", BO: "Bolivia",
  BA: "Bosnia & Herzegovina", BW: "Botswana", BV: "Bouvet Island", BR: "Brazil", IO: "British Indian Ocean Territory",
  VG: "British Virgin Islands", BN: "Brunei", BG: "Bulgaria", BF: "Burkina Faso", BI: "Burundi", KH: "Cambodia",
  CM: "Cameroon", CA: "Canada", CV: "Cape Verde", BQ: "Caribbean Netherlands", KY: "Cayman Islands",
  CF: "Central African Republic", TD: "Chad", CL: "Chile", CN: "China", CX: "Christmas Island",
  CC: "Cocos (Keeling) Islands", CO: "Colombia", KM: "Comoros", CG: "Congo - Brazzaville", CD: "Congo - Kinshasa",
  CK: "Cook Islands", CR: "Costa Rica", CI: "Côte d’Ivoire", HR: "Croatia", CU: "Cuba", CW: "Curaçao", CY: "Cyprus",
  CZ: "Czechia", DK: "Denmark", DJ: "Djibouti", DM: "Dominica", DO: "Dominican Republic", EC: "Ecuador", EG: "Egypt",
  SV: "El Salvador", GQ: "Equatorial Guinea", ER: "Eritrea", EE: "Estonia", SZ: "Eswatini", ET: "Ethiopia",
  FK: "Falkland Islands", FO: "Faroe Islands", FJ: "Fiji", FI: "Finland", FR: "France", GF: "French Guiana",
  PF: "French Polynesia", TF: "French Southern Territories", GA: "Gabon", GM: "Gambia", GE: "Georgia", DE: "Germany",
  GH: "Ghana", GI: "Gibraltar", GR: "Greece", GL: "Greenland", GD: "Grenada", GP: "Guadeloupe", GU: "Guam",
  GT: "Guatemala", GG: "Guernsey", GN: "Guinea", GW: "Guinea-Bissau", GY: "Guyana", HT: "Haiti",
  HM: "Heard & McDonald Islands", HN: "Honduras", HK: "Hong Kong SAR China", HU: "Hungary", IS: "Iceland",
  IN: "India", ID: "Indonesia", IR: "Iran", IQ: "Iraq", IE: "Ireland", IM: "Isle of Man", IL: "Israel", IT: "Italy",
  JM: "Jamaica", JP: "Japan", JE: "Jersey", JO: "Jordan", KZ: "Kazakhstan", KE: "Kenya", KI: "Kiribati", KW: "Kuwait",
  KG: "Kyrgyzstan", LA: "Laos", LV: "Latvia", LB: "Lebanon", LS: "Lesotho", LR: "Liberia", LY: "Libya",
  LI: "Liechtenstein", LT: "Lithuania", LU: "Luxembourg", MO: "Macao SAR China", MG: "Madagascar", MW: "Malawi",
  MY: "Malaysia", MV: "Maldives", ML: "Mali", MT: "Malta", MH: "Marshall Islands", MQ: "Martinique", MR: "Mauritania",
  MU: "Mauritius", YT: "Mayotte", MX: "Mexico", FM: "Micronesia", MD: "Moldova", MC: "Monaco", MN: "Mongolia",
  ME: "Montenegro", MS: "Montserrat", MA: "Morocco", MZ: "Mozambique", MM: "Myanmar (Burma)", NA: "Namibia",
  NR: "Nauru", NP: "Nepal", NL: "Netherlands", NC: "New Caledonia", NZ: "New Zealand", NI: "Nicaragua", NE: "Niger",
  NG: "Nigeria", NU: "Niue", NF: "Norfolk Island", KP: "North Korea", MK: "North Macedonia",
  MP: "Northern Mariana Islands", NO: "Norway", OM: "Oman", PK: "Pakistan", PW: "Palau",
  PS: "Palestinian Territories", PA: "Panama", PG: "Papua New Guinea", PY: "Paraguay", PE: "Peru", PH: "Philippines",
  PN: "Pitcairn Islands", PL: "Poland", PT: "Portugal", PR: "Puerto Rico", QA: "Qatar", RE: "Réunion", RO: "Romania",
  RU: "Russia", RW: "Rwanda", WS: "Samoa", SM: "San Marino", ST: "São Tomé & Príncipe", SA: "Saudi Arabia",
  SN: "Senegal", RS: "Serbia", SC: "Seychelles", SL: "Sierra Leone", SG: "Singapore", SX: "Sint Maarten",
  SK: "Slovakia", SI: "Slovenia", SB: "Solomon Islands", SO: "Somalia", ZA: "South Africa",
  GS: "South Georgia & South Sandwich Islands", KR: "South Korea", SS: "South Sudan", ES: "Spain", LK: "Sri Lanka",
  BL: "St. Barthélemy", SH: "St. Helena", KN: "St. Kitts & Nevis", LC: "St. Lucia", MF: "St. Martin",
  PM: "St. Pierre & Miquelon", VC: "St. Vincent & Grenadines", SD: "Sudan", SR: "Suriname",
  SJ: "Svalbard & Jan Mayen", SE: "Sweden", CH: "Switzerland", SY: "Syria", TW: "Taiwan", TJ: "Tajikistan",
  TZ: "Tanzania", TH: "Thailand", TL: "Timor-Leste", TG: "Togo", TK: "Tokelau", TO: "Tonga", TT: "Trinidad & Tobago",
  TN: "Tunisia", TR: "Türkiye", TM: "Turkmenistan", TC: "Turks & Caicos Islands", TV: "Tuvalu",
  UM: "U.S. Outlying Islands", VI: "U.S. Virgin Islands", UG: "Uganda", UA: "Ukraine", AE: "United Arab Emirates",
  GB: "United Kingdom", US: "United States", UY: "Uruguay", UZ: "Uzbekistan", VU: "Vanuatu", VA: "Vatican City",
  VE: "Venezuela", VN: "Vietnam", WF: "Wallis & Futuna", EH: "Western Sahara", YE: "Yemen", ZM: "Zambia",
  ZW: "Zimbabwe",
};

export type Country = { code: string; name: string };

export const COUNTRIES: Country[] = Object.entries(COUNTRY_NAMES).map(([code, name]) => ({ code, name }));

const byCode = new Map(COUNTRIES.map((c) => [c.code, c.name]));
export const countryName = (code: string | null | undefined): string => (code ? (byCode.get(code) ?? code) : "");
export const isCountryCode = (code: string): boolean => byCode.has(code);

const position = new Map(COUNTRIES.map((c, i) => [c.code, i]));
/** Sorts country codes by name, the same way on the server and in the browser. */
export const byCountryName = (a: string, b: string): number => (position.get(a) ?? COUNTRIES.length) - (position.get(b) ?? COUNTRIES.length);

export type Region = { id: string; label: string; countries: string[] };

export const REGIONS: Region[] = [
  {
    id: "gcc",
    label: "GCC & Middle East",
    countries: ["AE", "SA", "QA", "KW", "BH", "OM", "JO", "EG", "LB", "IL", "TR", "IQ"],
  },
  { id: "north_america", label: "North America", countries: ["US", "CA", "MX"] },
  {
    id: "europe",
    label: "Europe",
    countries: [
      "GB", "DE", "NL", "IE", "FR", "CH", "SE", "DK", "ES", "PL", "PT", "IT", "BE", "AT", "NO", "FI", "CZ",
      "RO", "GR", "HU", "EE", "LT", "LV", "LU", "BG", "HR", "SK", "SI", "UA", "RS",
    ],
  },
  {
    id: "apac",
    label: "Asia-Pacific",
    countries: ["IN", "SG", "AU", "NZ", "JP", "KR", "HK", "MY", "ID", "PH", "TH", "VN", "TW", "PK", "BD", "LK"],
  },
  { id: "latam", label: "Latin America", countries: ["BR", "AR", "CL", "CO", "PE", "UY", "CR"] },
  { id: "africa", label: "Africa", countries: ["ZA", "NG", "KE", "MA", "GH", "TN", "RW"] },
];

/** [canonical city, country, ...aliases] */
const HUB_ROWS: [string, string, ...string[]][] = [
  ["Dubai", "AE"], ["Abu Dhabi", "AE", "abudhabi"], ["Sharjah", "AE"], ["Ajman", "AE"], ["Ras Al Khaimah", "AE"],
  ["Riyadh", "SA"], ["Jeddah", "SA", "jidda", "jiddah"], ["Dammam", "SA"], ["Khobar", "SA", "al khobar"],
  ["Doha", "QA"], ["Kuwait City", "KW", "kuwait"], ["Manama", "BH"], ["Muscat", "OM"],
  ["Amman", "JO"], ["Cairo", "EG"], ["Beirut", "LB"], ["Tel Aviv", "IL", "tel aviv-yafo"], ["Istanbul", "TR"],
  ["San Francisco Bay Area", "US", "san francisco", "sf", "sf bay area", "bay area", "silicon valley", "palo alto", "mountain view", "sunnyvale", "san jose", "menlo park", "redwood city", "oakland", "south san francisco"],
  ["New York City", "US", "new york", "nyc", "manhattan", "brooklyn"],
  ["Seattle", "US", "bellevue", "redmond"], ["Austin", "US"], ["Boston", "US", "cambridge, ma"],
  ["Los Angeles", "US", "la", "santa monica"], ["Chicago", "US"], ["Denver", "US"], ["Atlanta", "US"],
  ["Washington, D.C.", "US", "washington dc", "washington d.c.", "washington"], ["Miami", "US"], ["Dallas", "US"],
  ["Toronto", "CA"], ["Vancouver", "CA"], ["Montreal", "CA", "montréal"], ["Waterloo", "CA", "kitchener"], ["Ottawa", "CA"], ["Calgary", "CA"],
  ["London", "GB"], ["Manchester", "GB"], ["Edinburgh", "GB"], ["Bristol", "GB"], ["Cambridge", "GB"],
  ["Berlin", "DE"], ["Munich", "DE", "münchen", "muenchen"], ["Hamburg", "DE"], ["Frankfurt", "DE", "frankfurt am main"], ["Cologne", "DE", "köln", "koeln"],
  ["Amsterdam", "NL"], ["Rotterdam", "NL"], ["Eindhoven", "NL"], ["Dublin", "IE"], ["Cork", "IE"],
  ["Paris", "FR"], ["Lyon", "FR"], ["Zurich", "CH", "zürich", "zuerich"], ["Geneva", "CH", "genève"],
  ["Stockholm", "SE"], ["Gothenburg", "SE", "göteborg"], ["Copenhagen", "DK", "københavn"],
  ["Barcelona", "ES"], ["Madrid", "ES"], ["Warsaw", "PL", "warszawa"], ["Krakow", "PL", "kraków", "cracow"],
  ["Lisbon", "PT", "lisboa"], ["Porto", "PT"], ["Milan", "IT", "milano"], ["Rome", "IT", "roma"],
  ["Brussels", "BE"], ["Vienna", "AT", "wien"], ["Oslo", "NO"], ["Helsinki", "FI"], ["Prague", "CZ", "praha"],
  ["Bucharest", "RO"], ["Athens", "GR"], ["Budapest", "HU"], ["Tallinn", "EE"],
  ["Bengaluru", "IN", "bangalore"], ["Hyderabad", "IN"], ["Pune", "IN"], ["Mumbai", "IN", "bombay", "navi mumbai"],
  ["Delhi NCR", "IN", "delhi", "new delhi", "gurgaon", "gurugram", "noida", "ncr"], ["Chennai", "IN", "madras"],
  ["Kolkata", "IN"], ["Ahmedabad", "IN"], ["Kochi", "IN", "cochin"],
  ["Singapore", "SG"], ["Sydney", "AU"], ["Melbourne", "AU"], ["Brisbane", "AU"], ["Perth", "AU"],
  ["Auckland", "NZ"], ["Wellington", "NZ"], ["Tokyo", "JP"], ["Osaka", "JP"], ["Seoul", "KR"],
  ["Hong Kong", "HK"], ["Kuala Lumpur", "MY"], ["Jakarta", "ID"], ["Manila", "PH"], ["Bangkok", "TH"],
  ["Ho Chi Minh City", "VN", "saigon"], ["Taipei", "TW"], ["Karachi", "PK"], ["Lahore", "PK"], ["Islamabad", "PK"],
  ["Sao Paulo", "BR", "são paulo"], ["Buenos Aires", "AR"], ["Mexico City", "MX", "ciudad de méxico", "cdmx"],
  ["Bogota", "CO", "bogotá"], ["Santiago", "CL"], ["Cape Town", "ZA"], ["Johannesburg", "ZA"],
  ["Lagos", "NG"], ["Nairobi", "KE"],
];

export type Hub = { city: string; country: string };

export const HUBS: Hub[] = HUB_ROWS.map(([city, country]) => ({ city, country }));

export const fold = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[.'’]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const hubIndex = new Map<string, Hub>();
for (const [city, country, ...aliases] of HUB_ROWS) {
  for (const name of [city, ...aliases]) hubIndex.set(fold(name), { city, country });
}

export const lookupHub = (name: string): Hub | undefined => hubIndex.get(fold(name));

export function hubsForCountry(country: string): string[] {
  return HUBS.filter((h) => h.country === country).map((h) => h.city);
}

/** Every spelling of a hub city, used to match job locations against a selected city. */
export function cityVariants(city: string): string[] {
  const hub = lookupHub(city);
  if (!hub) return [fold(city)];
  const row = HUB_ROWS.find(([c, k]) => c === hub.city && k === hub.country);
  return row ? [row[0], ...row.slice(2)].map(fold) : [fold(city)];
}

const COUNTRY_ALIAS_ROWS: [string, string][] = [
  ["uae", "AE"], ["u a e", "AE"], ["emirates", "AE"], ["united arab emirates", "AE"],
  ["ksa", "SA"], ["saudi", "SA"], ["kingdom of saudi arabia", "SA"],
  ["usa", "US"], ["us", "US"], ["u s", "US"], ["u s a", "US"], ["united states of america", "US"], ["america", "US"],
  ["uk", "GB"], ["u k", "GB"], ["great britain", "GB"], ["britain", "GB"], ["england", "GB"], ["scotland", "GB"], ["wales", "GB"],
  ["holland", "NL"], ["the netherlands", "NL"], ["deutschland", "DE"], ["espana", "ES"], ["czech republic", "CZ"],
  ["south korea", "KR"], ["korea", "KR"], ["russia", "RU"], ["vietnam", "VN"], ["turkey", "TR"], ["turkiye", "TR"],
  ["hong kong sar", "HK"], ["macau", "MO"], ["ivory coast", "CI"], ["brasil", "BR"],
];

const countryIndex = new Map<string, string>();
for (const c of COUNTRIES) countryIndex.set(fold(c.name), c.code);
for (const [alias, code] of COUNTRY_ALIAS_ROWS) countryIndex.set(alias, code);

export const lookupCountry = (name: string): string | undefined => countryIndex.get(fold(name));

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

export const CA_PROVINCES: Record<string, string> = {
  ON: "Ontario", BC: "British Columbia", QC: "Quebec", AB: "Alberta", MB: "Manitoba", SK: "Saskatchewan",
  NS: "Nova Scotia", NB: "New Brunswick", NL: "Newfoundland and Labrador", PE: "Prince Edward Island",
};

const stateNameIndex = new Map<string, { country: string; region: string }>();
for (const [code, name] of Object.entries(US_STATES)) stateNameIndex.set(fold(name), { country: "US", region: code });
for (const [code, name] of Object.entries(CA_PROVINCES)) stateNameIndex.set(fold(name), { country: "CA", region: code });
// "Georgia" and "Washington" are far more often the country / the capital hub in job data.
stateNameIndex.delete("georgia");

export const lookupStateName = (name: string) => stateNameIndex.get(fold(name));
