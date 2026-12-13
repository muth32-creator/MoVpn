/* Orbit VPN - geography helpers.
 * Country centre points: derived from the "world-countries" dataset by Mohammed Le Doze
 * (ODbL 1.0, https://github.com/mledoze/countries). City points: approximate, public knowledge. */
(function (root) {
  'use strict';

  const COUNTRY = {AW:[12.5,-70],AF:[33,65],AO:[-12.5,18.5],AI:[18.3,-63.2],AX:[60.1,19.9],AL:[41,20],AD:[42.5,1.5],AE:[24,54],AR:[-34,-64],AM:[40,45],AS:[-14.3,-170],AQ:[-90,0],TF:[-49.3,69.2],AG:[17.1,-61.8],AU:[-27,133],AT:[47.3,13.3],AZ:[40.5,47.5],BI:[-3.5,30],BE:[50.8,4],BJ:[9.5,2.3],BF:[13,-2],BD:[24,90],BG:[43,25],BH:[26,50.5],BS:[24.3,-76],BA:[44,18],BL:[18.5,-63.4],SH:[-15.9,-5.7],BY:[53,28],BZ:[17.3,-88.8],BM:[32.3,-64.8],BO:[-17,-65],BQ:[12.2,-68.3],BR:[-10,-55],BB:[13.2,-59.5],BN:[4.5,114.7],BT:[27.5,90.5],BV:[-54.4,3.4],BW:[-22,24],CF:[7,21],CA:[60,-95],CC:[-12.5,96.8],CH:[47,8],CL:[-30,-71],CN:[35,105],CI:[8,-5],CM:[6,12],CD:[0,25],CG:[-1,15],CK:[-21.2,-159.8],CO:[4,-72],KM:[-12.2,44.3],CV:[16,-24],CR:[10,-84],CU:[21.5,-80],CW:[12.1,-68.9],CX:[-10.5,105.7],KY:[19.5,-80.5],CY:[35,33],CZ:[49.8,15.5],DE:[51,9],DJ:[11.5,43],DM:[15.4,-61.3],DK:[56,10],DO:[19,-70.7],DZ:[28,3],EC:[-2,-77.5],EG:[27,30],ER:[15,39],EH:[24.5,-13],ES:[40,-4],EE:[59,26],ET:[8,38],FI:[64,26],FJ:[-18,175],FK:[-51.8,-59],FR:[46,2],FO:[62,-7],FM:[6.9,158.3],GA:[-1,11.8],GB:[54,-2],GE:[42,43.5],GG:[49.5,-2.6],GH:[8,-2],GI:[36.1,-5.3],GN:[11,-10],GP:[16.3,-61.6],GM:[13.5,-16.6],GW:[12,-15],GQ:[2,10],GR:[39,22],GD:[12.1,-61.7],GL:[72,-40],GT:[15.5,-90.3],GF:[4,-53],GU:[13.5,144.8],GY:[5,-59],HK:[22.3,114.2],HM:[-53.1,72.5],HN:[15,-86.5],HR:[45.2,15.5],HT:[19,-72.4],HU:[47,20],ID:[-5,120],IM:[54.3,-4.5],IN:[20,77],IO:[-6,71.5],IE:[53,-8],IR:[32,53],IQ:[33,44],IS:[65,-18],IL:[31.5,35.1],IT:[42.8,12.8],JM:[18.3,-77.5],JE:[49.3,-2.2],JO:[31,36],JP:[36,138],KZ:[48,68],KE:[1,38],KG:[41,75],KH:[13,105],KI:[1.4,173],KN:[17.3,-62.8],KR:[37,127.5],XK:[42.7,21.2],KW:[29.5,45.8],LA:[18,105],LB:[33.8,35.8],LR:[6.5,-9.5],LY:[25,17],LC:[13.9,-61],LI:[47.3,9.5],LK:[7,81],LS:[-29.5,28.5],LT:[56,24],LU:[49.8,6.2],LV:[57,25],MO:[22.2,113.5],MF:[18.1,-64],MA:[32,-5],MC:[43.7,7.4],MD:[47,29],MG:[-20,47],MV:[3.3,73],MX:[23,-102],MH:[9,168],MK:[41.8,22],ML:[17,-4],MT:[35.8,14.6],MM:[22,98],ME:[42.5,19.3],MN:[46,105],MP:[15.2,145.8],MZ:[-18.3,35],MR:[20,-12],MS:[16.8,-62.2],MQ:[14.7,-61],MU:[-20.3,57.5],MW:[-13.5,34],MY:[2.5,112.5],YT:[-12.8,45.2],NA:[-22,17],NC:[-21.5,165.5],NE:[16,8],NF:[-29,167.9],NG:[10,8],NI:[13,-85],NU:[-19,-169.9],NL:[52.5,5.8],NO:[62,10],NP:[28,84],NR:[-0.5,166.9],NZ:[-41,174],OM:[21,57],PK:[30,70],PA:[9,-80],PN:[-25.1,-130.1],PE:[-10,-76],PH:[13,122],PW:[7.5,134.5],PG:[-6,147],PL:[52,20],PR:[18.3,-66.5],KP:[40,127],PT:[39.5,-8],PY:[-23,-58],PS:[31.9,35.2],PF:[-15,-140],QA:[25.5,51.3],RE:[-21.1,55.5],RO:[46,25],RU:[60,100],RW:[-2,30],SA:[25,45],SD:[15,30],SN:[14,-14],SG:[1.4,103.8],GS:[-54.5,-37],SJ:[78,20],SB:[-8,159],SL:[8.5,-11.5],SV:[13.8,-88.9],SM:[43.8,12.4],SO:[10,49],PM:[46.8,-56.3],RS:[44,21],SS:[7,30],ST:[1,7],SR:[4,-56],SK:[48.7,19.5],SI:[46.1,14.8],SE:[62,15],SZ:[-26.5,31.5],SX:[18,-63],SC:[-4.6,55.7],SY:[35,38],TC:[21.8,-71.6],TD:[15,19],TG:[8,1.2],TH:[15,100],TJ:[39,71],TK:[-9,-172],TM:[40,60],TL:[-8.8,125.9],TO:[-20,-175],TT:[11,-61],TN:[34,9],TR:[39,35],TV:[-8,178],TW:[23.5,121],TZ:[-6,35],UG:[1,32],UA:[49,32],UM:[19.3,166.6],UY:[-33,-56],US:[38,-97],UZ:[41,64],VA:[41.9,12.4],VC:[13.3,-61.2],VE:[8,-66],VG:[18.4,-64.6],VI:[18.4,-64.9],VN:[16.2,107.8],VU:[-16,167],WF:[-13.3,-176.2],WS:[-13.6,-172.3],YE:[15,48],ZA:[-29,24],ZM:[-15,30],ZW:[-20,30]};

  // Cities where cloud servers usually live (lat, lon). Matched against the server name.
  const CITY = {
    'mumbai': [19.08, 72.88], 'bombay': [19.08, 72.88], 'bangalore': [12.97, 77.59], 'bengaluru': [12.97, 77.59],
    'delhi': [28.61, 77.21], 'noida': [28.54, 77.39], 'gurgaon': [28.46, 77.03], 'gurugram': [28.46, 77.03],
    'hyderabad': [17.39, 78.49], 'chennai': [13.08, 80.27], 'pune': [18.52, 73.86], 'kolkata': [22.57, 88.36],
    'singapore': [1.35, 103.82], 'tokyo': [35.68, 139.69], 'osaka': [34.69, 135.5], 'seoul': [37.57, 126.98],
    'chuncheon': [37.88, 127.73], 'hong kong': [22.32, 114.17], 'taipei': [25.03, 121.57], 'jakarta': [-6.21, 106.85],
    'sydney': [-33.87, 151.21], 'melbourne': [-37.81, 144.96], 'auckland': [-36.85, 174.76], 'dubai': [25.2, 55.27],
    'abu dhabi': [24.45, 54.38], 'riyadh': [24.71, 46.68], 'jeddah': [21.49, 39.19], 'doha': [25.29, 51.53],
    'tel aviv': [32.09, 34.78], 'jerusalem': [31.77, 35.21], 'johannesburg': [-26.2, 28.05], 'cape town': [-33.92, 18.42],
    'frankfurt': [50.11, 8.68], 'nuremberg': [49.45, 11.08], 'falkenstein': [50.48, 12.37], 'berlin': [52.52, 13.4],
    'amsterdam': [52.37, 4.9], 'london': [51.51, -0.13], 'manchester': [53.48, -2.24], 'paris': [48.86, 2.35],
    'marseille': [43.3, 5.37], 'madrid': [40.42, -3.7], 'milan': [45.46, 9.19], 'stockholm': [59.33, 18.07],
    'warsaw': [52.23, 21.01], 'helsinki': [60.17, 24.94], 'zurich': [47.38, 8.54], 'vienna': [48.21, 16.37],
    'dublin': [53.35, -6.26], 'brussels': [50.85, 4.35], 'oslo': [59.91, 10.75], 'copenhagen': [55.68, 12.57],
    'new york': [40.71, -74.01], 'new jersey': [40.55, -74.46], 'piscataway': [40.55, -74.46], 'ashburn': [39.04, -77.49],
    'virginia': [38.9, -77.4], 'atlanta': [33.75, -84.39], 'miami': [25.76, -80.19], 'chicago': [41.88, -87.63],
    'dallas': [32.78, -96.8], 'los angeles': [34.05, -118.24], 'silicon valley': [37.34, -121.89],
    'san jose': [37.34, -121.89], 'san francisco': [37.77, -122.42], 'seattle': [47.61, -122.33],
    'hillsboro': [45.52, -122.99], 'oregon': [45.6, -122.7], 'phoenix': [33.45, -112.07], 'honolulu': [21.31, -157.86],
    'toronto': [43.65, -79.38], 'montreal': [45.5, -73.57], 'vancouver': [49.28, -123.12],
    'mexico city': [19.43, -99.13], 'queretaro': [20.59, -100.39], 'sao paulo': [-23.55, -46.63],
    'são paulo': [-23.55, -46.63], 'santiago': [-33.45, -70.67], 'bogota': [4.71, -74.07], 'lagos': [6.52, 3.38]
  };

  const RAD = Math.PI / 180;

  /** Best guess of a server's position: exact loc from the config, then city, then country. */
  function locate(server) {
    if (server.loc && isFinite(server.loc[0]) && isFinite(server.loc[1])) return server.loc;
    const name = (server.name || '').toLowerCase();
    for (const city in CITY) if (name.includes(city)) return CITY[city];
    return COUNTRY[(server.cc || '').toUpperCase()] || null;
  }

  /** Great-circle distance in km. */
  function distanceKm(a, b) {
    const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** Initial compass bearing from a to b, degrees clockwise from north. */
  function bearingDeg(a, b) {
    const f1 = a[0] * RAD, f2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
    const y = Math.sin(dl) * Math.cos(f2);
    const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }

  function countryName(cc) {
    cc = (cc || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return 'Unknown country';
    try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) || cc; } catch (e) { return cc; }
  }

  function countryCodes() { return Object.keys(COUNTRY).sort((a, b) => countryName(a).localeCompare(countryName(b))); }

  const api = { COUNTRY, CITY, locate, distanceKm, bearingDeg, countryName, countryCodes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Geo = api;
})(typeof window !== 'undefined' ? window : globalThis);
