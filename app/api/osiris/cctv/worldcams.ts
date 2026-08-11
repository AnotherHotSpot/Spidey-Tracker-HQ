import type { CctvCamera } from './types';

/**
 * OSIRIS — curated worldwide LIVE-VIDEO webcams (single verified source).
 *
 * WHY THIS FILE: the per-country adapters used to each carry their own inline
 * list of YouTube "live" ids. Those rot silently — a channel ends a broadcast or
 * disables embedding and the tile shows "Video unavailable" forever. Auditing 70
 * inline ids in 2026-08 found only ~20 still live. So the curated cams were
 * consolidated here, every id re-checked with the YouTube oEmbed + watch-page
 * `isLive`/`playableInEmbed` signals, and the dead ones dropped.
 *
 * SCOPE: intentionally-public feeds only — public 24/7 YouTube livestreams
 * (landmarks, city squares, harbours, wildlife) and a few public agency HLS
 * streams not covered by a full adapter. NO private / unsecured cameras.
 *
 * PRIVACY: YouTube embeds connect the renderer to YouTube (which sees this
 * machine's IP) — the same trade-off as the rest of the CCTV iframe layer. All
 * embeds start muted.
 *
 * MAINTENANCE: re-verify with `scripts/verify-worldcams.mjs` (mirrors the
 * chicago/nyc webcam verifiers). Loads on every viewport — it is a small static
 * list, not a fetch — so these iconic cams show worldwide, not just when panned.
 *
 * Generated + verified 2026-08-09 from a multi-region research sweep.
 */

interface WorldCam {
  kind: 'youtube' | 'hls';
  /** YouTube 11-char video id (kind='youtube'). */
  videoId?: string;
  /** Direct .m3u8 (kind='hls'). */
  streamUrl?: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  source: string;
}

const CAMS: WorldCam[] = [
{ kind: 'youtube', videoId: 'iWIcb09-5rE', name: 'Port of Hamburg (Elbe / cruise & ferry traffic)', city: 'Hamburg', country: 'Germany', lat: 53.54590, lng: 9.96860, source: 'Cruise4Fun (@cruise4fun)' },
  { kind: 'youtube', videoId: '3nyPER2kzqk', name: 'Temple Bar (pub / street cam)', city: 'Dublin', country: 'Ireland', lat: 53.34542, lng: -6.26372, source: 'EarthCam (Temple Bar Pub)' },
  { kind: 'youtube', videoId: 'Kmf_wiTFuXY', name: 'Rialto Bridge / Grand Canal from Palazzo Bembo (4K)', city: 'Venice', country: 'Italy', lat: 45.43793, lng: 12.33637, source: 'I Love You Venice (@iloveyouvenice)' },
  { kind: 'youtube', videoId: '1phWWCgzXgM', name: 'Amsterdam Centraal / Stationseiland', city: 'Amsterdam', country: 'Netherlands', lat: 52.37888, lng: 4.90070, source: 'Bouwwebcam (@Bouwwebcam)' },
  { kind: 'youtube', videoId: 'dfVK7ld38Ys', name: 'Shibuya Scramble Crossing (street-level Live Cam)', city: 'Tokyo', country: 'Japan', lat: 35.65960, lng: 139.70030, source: 'Independent \'Live Cam Tokyo/いまの\' channel' },
  { kind: 'youtube', videoId: 'kodtgRure8Y', name: 'Cologne Cathedral (Kölner Dom)', city: 'Cologne', country: 'Germany', lat: 50.94130, lng: 6.95828, source: 'DOMRADIO (official Archdiocese of Cologne media, @domradio)' },
  { kind: 'youtube', videoId: '8H3nRCFVR6Y', name: 'Shibuya Scramble Crossing (ANN / TV Asahi)', city: 'Tokyo', country: 'Japan', lat: 35.65950, lng: 139.70050, source: 'ANN / All-Nippon News (TV Asahi, テレ朝) — ANNnewsCH' },
  { kind: 'youtube', videoId: 'i2PpmC1IeKk', name: 'Dotonbori (Ebisubashi / Glico sign)', city: 'Osaka', country: 'Japan', lat: 34.66860, lng: 135.50110, source: 'Radical Video Jockey (RVJ) — independent' },
  { kind: 'youtube', videoId: 'iMuc63YPaic', name: 'Victoria Harbour from The Peak', city: 'Hong Kong', country: 'Hong Kong', lat: 22.27590, lng: 114.14520, source: 'HK360VR — independent 24/7 webcam channel' },
  { kind: 'youtube', videoId: 'eQX-LGXQ5DA', name: 'Mount Fuji 24/7 (from Fuji City, Shizuoka)', city: 'Fuji City, Shizuoka', country: 'Japan', lat: 35.16140, lng: 138.67640, source: 'Independent creator (愛犬セロ君 channel)' },
  { kind: 'youtube', videoId: 'xdjEmXaf8o8', name: 'Tokyo Skytree & Sumida River (East Tokyo)', city: 'Tokyo', country: 'Japan', lat: 35.70800, lng: 139.80600, source: 'Tokyo Live Cam (東京ライブカメラ) — independent' },
  { kind: 'youtube', videoId: '-cRXm6FJcNI', name: 'Sapporo Chuo-ku Crossing (Tanukikoji area)', city: 'Sapporo', country: 'Japan', lat: 43.05660, lng: 141.35120, source: 'Hokkaido Kurashi no Yomimono — independent' },
  { kind: 'youtube', videoId: 'VM18f-IIUTw', name: 'Shimbashi / Shiodome 4K', city: 'Tokyo', country: 'Japan', lat: 35.66550, lng: 139.75950, source: 'Kyodo News (共同通信 LiveCamera) — news agency' },
  { kind: 'youtube', videoId: '215ahZ_0rTg', name: 'Maokong / Zhinan Temple 4K', city: 'Taipei', country: 'Taiwan', lat: 24.96780, lng: 121.58760, source: 'Taipei City Government — Dept. of Information and Tourism (@taipeitravelofficial)' },
  { kind: 'youtube', videoId: 'vdj5kp3LLns', name: 'Tokyo Skytree & Tsukiji 4K', city: 'Tokyo', country: 'Japan', lat: 35.66600, lng: 139.77000, source: 'TOKYO LIVE 4K — independent' },
  { kind: 'youtube', videoId: 'z_fY1pj1VBw', name: 'Taipei 101 from Elephant Mountain (Xiangshan)', city: 'Taipei', country: 'Taiwan', lat: 25.02660, lng: 121.57130, source: 'Taipei City Government — Dept. of Information and Tourism (@taipeitravelofficial)' },
  { kind: 'youtube', videoId: '_1qU0DWP-Gk', name: 'Yeouido / Han River (Seoul City View)', city: 'Seoul', country: 'South Korea', lat: 37.52850, lng: 126.93400, source: 'Seoul City View — independent' },
  { kind: 'youtube', videoId: 'ZvYvZLfPatQ', name: 'Fremont Street Experience (downtown Las Vegas, street-level)', city: 'Las Vegas', country: 'USA', lat: 36.17060, lng: -115.14360, source: 'Justin Clouse (Fremont Street cam)' },
  { kind: 'youtube', videoId: 'Dm_zzJs-leo', name: 'Las Vegas Strip (Las Vegas Blvd, real-time street/light show)', city: 'Las Vegas', country: 'USA', lat: 36.11620, lng: -115.17450, source: 'LV Strip Cam' },
  { kind: 'youtube', videoId: 'RVvYQghFCXk', name: 'Han River / Banpo Bridge (Seoul)', city: 'Seoul', country: 'South Korea', lat: 37.51270, lng: 126.99660, source: 'Daily Seoul Live Camera — independent (running since 2020)' },
  { kind: 'youtube', videoId: 'wUQc3RoLAPs', name: 'Downtown Houston skyline (tower cam)', city: 'Houston', country: 'USA', lat: 29.75890, lng: -95.36770, source: 'ABC13 Houston (KTRK)' },
  { kind: 'youtube', videoId: 'AAofne4ky2I', name: 'South Beach / Collins Ave street cam (Miami Beach)', city: 'Miami Beach', country: 'USA', lat: 25.79070, lng: -80.13000, source: 'ZeroEight' },
  { kind: 'youtube', videoId: 'X7m2dN-wcbU', name: 'Denver skyline & Rocky Mountains (tower cam)', city: 'Denver', country: 'USA', lat: 39.78170, lng: -104.87630, source: 'FOX31 Denver (KDVR)' },
  { kind: 'youtube', videoId: 'h5Grd2w7HQM', name: 'Nashville Lower Broadway (Honky Tonk Highway, with sound)', city: 'Nashville, TN', country: 'USA', lat: 36.16060, lng: -86.77560, source: 'On Broadway (independent public 24/7 livestream)' },
  { kind: 'youtube', videoId: 'f_pX8XheLbY', name: 'Lincoln Harbor / Midtown Manhattan skyline over the Hudson', city: 'Weehawken, NJ', country: 'USA', lat: 40.76630, lng: -74.01660, source: 'EarthCam' },
  { kind: 'youtube', videoId: '8waVy4wM1tM', name: 'Waikiki Beach (coastline cam)', city: 'Honolulu, HI', country: 'USA', lat: 21.26900, lng: -157.82100, source: 'Waikiki Beach Marriott Resort & Spa (hosted via Ozolio)' },
  { kind: 'youtube', videoId: '1EiC9bvVGnk', name: 'Jackson Hole Town Square (antler arches)', city: 'Jackson, WY', country: 'USA', lat: 43.47990, lng: -110.76240, source: 'See Jackson Hole (SeeJH.ai)' },
  { kind: 'youtube', videoId: 'KzsNnyN8D_Q', name: 'LAX plane spotting (south runways 25L/25R, with live ATC)', city: 'Los Angeles, CA', country: 'USA', lat: 33.94300, lng: -118.39500, source: 'Airline Videos Live (AVL)' },
  { kind: 'youtube', videoId: 'fVa6-zCBR7A', name: 'Monterey Bay Cam (outdoor bay view)', city: 'Monterey, CA', country: 'USA', lat: 36.61820, lng: -121.90170, source: 'Monterey Bay Aquarium' },
  { kind: 'youtube', videoId: '98jOtUeM3m8', name: 'Venice Beach Boardwalk (North Boardwalk cam)', city: 'Los Angeles (Venice), CA', country: 'USA', lat: 33.98710, lng: -118.47250, source: 'Ready When You\'re Ready (independent public 24/7 livestream)' },
  { kind: 'youtube', videoId: 'tEtg5Kg3voQ', name: 'Monterey Bay Aquarium Shark Cam', city: 'Monterey, CA', country: 'USA', lat: 36.61820, lng: -121.90170, source: 'Monterey Bay Aquarium' },
  { kind: 'youtube', videoId: 'J7ZrIDvqlic', name: 'Brooks Falls Brown Bear Cam, Katmai National Park', city: 'Katmai National Park, AK', country: 'USA', lat: 58.55660, lng: -155.77970, source: 'explore.org (in partnership with Katmai National Park & Preserve / NPS)' },
  { kind: 'youtube', videoId: 'tW5JWaf8qdU', name: 'Santatelevision — Santa Claus Village live (Arctic Circle, Rovaniemi)', city: 'Rovaniemi', country: 'Finland', lat: 66.54360, lng: 25.84720, source: 'Santatelevision / Joulupukki TV (City of Rovaniemi)' },
  { kind: 'youtube', videoId: 'Q6j50GaGM9g', name: 'SkylineWebcams — Lofoten Islands, Henningsvær', city: 'Henningsvær (Lofoten)', country: 'Norway', lat: 68.15370, lng: 14.20440, source: 'SkylineWebcams' },
  { kind: 'youtube', videoId: 'DbxXZHUIaLk', name: 'Bucharest — Calea Victoriei city cam (24/7)', city: 'Bucharest', country: 'Romania', lat: 44.44060, lng: 26.09700, source: '\'Caught on camera\' (@CaughtOnCam12)' },
  { kind: 'youtube', videoId: '62Fm7lTH9o4', name: 'Athens — Monastiraki Square live (4K, real-time)', city: 'Athens', country: 'Greece', lat: 37.97610, lng: 23.72560, source: 'Artemis Travelling (@artemistravelling)' },
  { kind: 'youtube', videoId: '5uZa3-RMFos', name: 'WebcamSydney 1 — Sydney Harbour (Opera House & Harbour Bridge)', city: 'Sydney', country: 'Australia', lat: -33.85240, lng: 151.21100, source: 'WebcamSydney (independent 24/7 harbour cam)' },
  { kind: 'youtube', videoId: 'PaLDpyFxpXE', name: 'Auckland skyline & Waitematā Harbour (4K 24/7)', city: 'Auckland', country: 'New Zealand', lat: -36.84150, lng: 174.76700, source: 'Auckland City Views' },
  { kind: 'youtube', videoId: 'Byxe6MlCnBw', name: 'Wyndham Harbour Marina live view', city: 'Werribee South (Melbourne)', country: 'Australia', lat: -37.97570, lng: 144.66690, source: 'Wyndham Harbour (marina operator webcam)' },
  { kind: 'youtube', videoId: 'qXRYokWh3rU', name: 'Istanbul — Bosphorus live cam', city: 'Istanbul', country: 'Turkey', lat: 41.09000, lng: 29.06000, source: '\'Kuzey Ege Gezgini\' (@HoppaLaaaaa)' },
  { kind: 'youtube', videoId: 'AajdfhglWd8', name: 'Lyall Bay surf beach live stream', city: 'Wellington', country: 'New Zealand', lat: -41.33000, lng: 174.79550, source: 'John Young (public Lyall Bay surf cam)' },
  { kind: 'youtube', videoId: 'DwKCna1mumk', name: 'Hush Bar — Soi Green Mango, Chaweng', city: 'Koh Samui (Chaweng)', country: 'Thailand', lat: 9.53500, lng: 100.06150, source: 'The Real Samui Webcam' },
  { kind: 'youtube', videoId: 'eOnZBBVqwb0', name: 'Raglan Bar / harbour entrance camera', city: 'Raglan', country: 'New Zealand', lat: -37.79750, lng: 174.82150, source: 'Raglan Sportfishing Club' },
  { kind: 'youtube', videoId: '9cfkyMzanbc', name: 'Downtown Singapore CBD (Tanjong Pagar / Telok Ayer)', city: 'Singapore', country: 'Singapore', lat: 1.27900, lng: 103.84600, source: 'SingReef' },
  { kind: 'youtube', videoId: 'Fw9hgttWzIg', name: 'Crystal Bay Beach Resort — Lamai Beach', city: 'Koh Samui (Lamai)', country: 'Thailand', lat: 9.44850, lng: 100.05000, source: 'The Real Samui Webcam' },
  { kind: 'youtube', videoId: 'WSm_r0eNl1E', name: 'Nanai Road, Patong — Phuket street cam', city: 'Patong (Phuket)', country: 'Thailand', lat: 7.89600, lng: 98.29800, source: 'Randomly Entertained (Patong fixed-cam network)' },
  { kind: 'youtube', videoId: 'DB7DKdEcPUU', name: 'White Rock Beach Club — Melasti Beach', city: 'Ungasan, Bali', country: 'Indonesia', lat: -8.82300, lng: 115.16150, source: 'White Rock Live Weather' },
  { kind: 'youtube', videoId: 'xuSvwBMhysw', name: 'Ubud town live camera', city: 'Ubud, Bali', country: 'Indonesia', lat: -8.50690, lng: 115.26250, source: 'BaliGuide.me' },
  { kind: 'youtube', videoId: 'oJ8nu5DDRoc', name: 'Shree Swaminarayan Mandir, Bhuj — live darshan', city: 'Bhuj, Gujarat', country: 'India', lat: 23.25360, lng: 69.66900, source: 'Bhuj Mandir (official temple)' },
  { kind: 'youtube', videoId: '6kX0K9u3NTQ', name: 'Bankerohan Public Market (Lyn\'s Food Haus), Davao', city: 'Davao City', country: 'Philippines', lat: 7.06640, lng: 125.61100, source: 'JazBaz Philippines (public street-cam network)' },
  { kind: 'youtube', videoId: 'sJvEFrG0wq0', name: 'Đà Nẵng — Nguyễn Huệ street/school-gate cam', city: 'Da Nang', country: 'Vietnam', lat: 16.05440, lng: 108.20220, source: 'Phát Triển Đà Nẵng (public street cam)' },
  { kind: 'youtube', videoId: 'qx7gry390YA', name: 'Niagara Falls - Horseshoe Falls (Fallsview)', city: 'Niagara Falls, ON', country: 'Canada', lat: 43.08030, lng: -79.07850, source: 'EarthCam' },
  { kind: 'youtube', videoId: '3KhQK5KG7VU', name: 'Niagara Falls Sky Cam', city: 'Niagara Falls, ON', country: 'Canada', lat: 43.09100, lng: -79.07900, source: 'The Currie\'s (public YouTube livestream)' },
  { kind: 'youtube', videoId: 'bbjwotvAvDM', name: 'Toronto Skyline & CN Tower (4K)', city: 'Toronto, ON', country: 'Canada', lat: 43.64100, lng: -79.38600, source: 'TorontoLive4k' },
  { kind: 'youtube', videoId: '7gBzLGlJnwk', name: 'Niagara Falls Live (Fallsview/Hilton)', city: 'Niagara Falls, ON', country: 'Canada', lat: 43.08150, lng: -79.08080, source: 'niagarafallslive.com' },
  { kind: 'youtube', videoId: 'GHEmhcWjiTE', name: 'Vancouver Harbour / Canada Place', city: 'Vancouver, BC', country: 'Canada', lat: 49.28900, lng: -123.11300, source: 'Vancouver Port Live (vancouverportlive.com)' },
  { kind: 'youtube', videoId: 'HghxOQ12dy4', name: 'Banff - Spray Valley / Mount Rundle', city: 'Banff, AB', country: 'Canada', lat: 51.17600, lng: -115.55550, source: 'Banff Centre for Arts and Creativity (official)' },
  { kind: 'youtube', videoId: 'rxyNjFKwzJA', name: 'Vancouver City & Harbour Views', city: 'Vancouver, BC', country: 'Canada', lat: 49.29000, lng: -123.12000, source: 'Vancouver City Views' },
  { kind: 'youtube', videoId: 'Sr_jX-yYkNY', name: 'Universite de Montreal Peregrine Falcon Cam', city: 'Montreal, QC', country: 'Canada', lat: 45.50440, lng: -73.61760, source: 'Faucons UdeM (Universite de Montreal)' },
  { kind: 'youtube', videoId: '_0wPODlF9wU', name: 'Canmore Main Street (Bow Valley / Three Sisters)', city: 'Canmore, AB', country: 'Canada', lat: 51.08870, lng: -115.35600, source: 'CanmoreAlberta.com' },
  { kind: 'youtube', videoId: 'IEhDUXECe_k', name: 'Whistler Olympic Plaza (Village)', city: 'Whistler, BC', country: 'Canada', lat: 50.11560, lng: -122.95400, source: 'GoWhistler / Tourism Whistler (official)' },
  { kind: 'youtube', videoId: 'iJxeutc3QCI', name: 'Montreal-Trudeau Airport (CYUL) Runway 24L', city: 'Montreal (Dorval), QC', country: 'Canada', lat: 45.47060, lng: -73.74080, source: 'Moore Equipment Ltd. (airport spotter cam)' },
  { kind: 'youtube', videoId: 'fIMbMz2P7Bs', name: 'Revelstoke Train Cam (CP Rail)', city: 'Revelstoke, BC', country: 'Canada', lat: 50.99820, lng: -118.19570, source: 'Virtual Railfan' },
  { kind: 'youtube', videoId: 'SFoS6nBL138', name: 'Peggy\'s Cove Lighthouse', city: 'Peggy\'s Cove, NS', country: 'Canada', lat: 44.49170, lng: -63.91660, source: 'Nova Scotia Webcams' },
  { kind: 'youtube', videoId: '9rmHzOb5ECs', name: 'Masjid an-Nabawi (Prophet\'s Mosque) Live', city: 'Medina', country: 'Saudi Arabia', lat: 24.46720, lng: 39.61110, source: 'Saudi Sunnah TV (Saudi Broadcasting Authority) feed, 24/7 YouTube rebroadcast (Madinah Live TV)' },
  { kind: 'youtube', videoId: 'MwcqP3ta6RI', name: 'Calgary Downtown Skyline', city: 'Calgary, AB', country: 'Canada', lat: 51.04500, lng: -114.06320, source: 'DELTATECH Calgary' },
  { kind: 'youtube', videoId: 'wawzF8i5yAo', name: 'Kaaba - Masjid al-Haram (Grand Mosque) Live', city: 'Mecca', country: 'Saudi Arabia', lat: 21.42250, lng: 39.82620, source: 'Saudi Quran TV (Saudi Broadcasting Authority) feed, 24/7 YouTube rebroadcast' },
  { kind: 'youtube', videoId: 'Ef3ENS791x8', name: 'Dubai Marina Skyline Live 24/7', city: 'Dubai', country: 'United Arab Emirates', lat: 25.08050, lng: 55.14030, source: 'Dubai Live 24/7 (independent YouTube channel)' },
  { kind: 'youtube', videoId: 'vOLCjL4kv-w', name: 'Table Mountain & Bloubergstrand Beach Cam 24/7', city: 'Cape Town', country: 'South Africa', lat: 33.80900, lng: 18.47200, source: 'Table Mountain Live Stream (tablemountainlivestream.co.za)' },
  { kind: 'youtube', videoId: '77akujLn4k8', name: 'Western Wall (Kotel) Plaza Cam', city: 'Jerusalem', country: 'Israel', lat: 31.77670, lng: 35.23450, source: 'EarthCam (in partnership with Aish HaTorah)' },
  { kind: 'youtube', videoId: 'jOqASqt3vVI', name: 'Table Mountain / Cape Town Live Webcam', city: 'Cape Town', country: 'South Africa', lat: 33.81500, lng: 18.48500, source: 'Table Mountain Live Stream (tablemountainlivestream.co.za)' },
  { kind: 'youtube', videoId: 'BaEFc79IMCA', name: 'Mara River Main Crossing Cam (Masai Mara)', city: 'Masai Mara National Reserve', country: 'Kenya', lat: -1.40600, lng: 35.05000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: '5dhmXmUD1ZE', name: 'Porini Rhino Camp Cam - Ol Pejeta Conservancy', city: 'Laikipia (Ol Pejeta)', country: 'Kenya', lat: 0.00000, lng: 36.90000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: '0P_LBKqVbfs', name: 'Tembe Elephant Park - Mahlasela Waterhole Cam', city: 'Maputaland (KwaZulu-Natal)', country: 'South Africa', lat: 27.03000, lng: 32.42000, source: 'Explore.org / Africam' },
  { kind: 'youtube', videoId: 'XyPU5-pNg5E', name: 'Tortilis Camp Amboseli Waterhole Cam (Kilimanjaro view)', city: 'Amboseli National Park', country: 'Kenya', lat: -2.70000, lng: 37.25000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'BmOLK7LTKbY', name: 'Serengeti Wildlife Safari Cam (Serengeti Explorer)', city: 'Serengeti National Park', country: 'Tanzania', lat: -2.33300, lng: 34.83300, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'nXI-kWu6BLo', name: 'The Hide - Hwange Waterhole Cam', city: 'Hwange National Park', country: 'Zimbabwe', lat: -18.70000, lng: 26.98000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'iqdRLSdSjWI', name: 'Camp Kuzuma African Watering Hole Cam - Chobe', city: 'Kazuma / Chobe', country: 'Botswana', lat: -17.98000, lng: 25.30000, source: 'EarthCam' },
  { kind: 'youtube', videoId: 'C9hjksOtngo', name: 'Roy\'s Dam Big 5 Cam - Sabi Sand', city: 'Sabi Sand Game Reserve', country: 'South Africa', lat: -24.80000, lng: 31.50000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'jG0uYl5S44E', name: 'Jack\'s Camp Kalahari Waterhole Cam', city: 'Makgadikgadi Pans', country: 'Botswana', lat: -20.55000, lng: 25.20000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'QDcUbYHgme4', name: 'Skukuza Wildlife Cam - Kruger National Park', city: 'Skukuza (Kruger)', country: 'South Africa', lat: -24.99500, lng: 31.59100, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'so-kijRMj5w', name: 'Zócalo de la Ciudad de México (Plaza de la Constitución)', city: 'Mexico City', country: 'Mexico', lat: 19.43260, lng: -99.13320, source: 'Webcams de México (official Mexican webcam network)' },
  { kind: 'youtube', videoId: '-q7PIgn8YLY', name: 'Lisbon Falls Scenic Live Cam', city: 'Graskop (Mpumalanga)', country: 'South Africa', lat: -24.90000, lng: 30.83000, source: 'Africam (africam.com)' },
  { kind: 'youtube', videoId: 'LtvUi_SoTJE', name: 'Volcán Popocatépetl — Vista Altzomoni', city: 'Estado de México', country: 'Mexico', lat: 19.12060, lng: -98.65030, source: 'Webcams de México (WebcamsDeMexico Live channel)' },
  { kind: 'youtube', videoId: 'POijZWZ1qwc', name: 'Cabo San Lucas — Playa El Médano', city: 'Cabo San Lucas, Baja California Sur', country: 'Mexico', lat: 22.88900, lng: -109.90400, source: 'Webcams de México' },
  { kind: 'youtube', videoId: 'xytHO8TgCBE', name: 'Volcán Popocatépetl — Vista Tlamacas', city: 'Amecameca / Paso de Cortés', country: 'Mexico', lat: 19.08300, lng: -98.64200, source: 'Webcams de México' },
  { kind: 'youtube', videoId: '36mNi1GN1AE', name: 'Monumento a la Independencia (Ángel), Paseo de la Reforma', city: 'Mexico City', country: 'Mexico', lat: 19.42700, lng: -99.16770, source: 'Webcams de México' },
  { kind: 'youtube', videoId: 'NmHkMgNwawg', name: 'Basílica de Guadalupe', city: 'Mexico City', country: 'Mexico', lat: 19.48460, lng: -99.11770, source: 'Webcams de México' },
  { kind: 'youtube', videoId: 'X2_e8oHny2s', name: 'Hermosillo — Vista Panorámica', city: 'Hermosillo, Sonora', country: 'Mexico', lat: 29.07290, lng: -110.95590, source: 'Webcams de México' },
  { kind: 'youtube', videoId: 'F-X3tq1FKck', name: 'Tijuana — Vista Panorámica', city: 'Tijuana, Baja California', country: 'Mexico', lat: 32.53200, lng: -117.02030, source: 'Webcams de México' },
  { kind: 'youtube', videoId: 'rjMR8NgenTU', name: 'São Conrado Beach & Hang-Gliding Landing (Praia do Pepino)', city: 'Rio de Janeiro', country: 'Brazil', lat: -23.01100, lng: -43.27700, source: 'Public YouTube livestream (same Rio live-cam channel)' },
  { kind: 'youtube', videoId: 'urwuIKd8eEo', name: 'Buenos Aires — City Street Cam', city: 'Buenos Aires', country: 'Argentina', lat: -34.60370, lng: -58.38160, source: 'Public YouTube livestream (Argentina Live 24/7 channel)' },
  { kind: 'youtube', videoId: 'PhYE9txaPlo', name: 'Cristo Redentor / Christ the Redeemer (Corcovado)', city: 'Rio de Janeiro', country: 'Brazil', lat: -22.95190, lng: -43.21050, source: 'Public YouTube livestream (Cristo Redentor Ao Vivo / Rio live-cam channel)' },
  { kind: 'youtube', videoId: 'rFd-cQy3KKQ', name: 'Mar de las Pampas — Beach Cam', city: 'Mar de las Pampas (Villa Gesell)', country: 'Argentina', lat: -37.31860, lng: -56.99890, source: 'Public YouTube livestream (Argentina Live 24/7 channel)' },
  { kind: 'youtube', videoId: 'iqX6f4hGLWA', name: 'Mendoza — City & Andes', city: 'Mendoza', country: 'Argentina', lat: -32.88950, lng: -68.84580, source: 'Public YouTube livestream (Argentina Live 24/7 channel)' },
  { kind: 'youtube', videoId: 'tHUFvbSpYpM', name: 'Cascatinha Taunay waterfall — Floresta da Tijuca', city: 'Rio de Janeiro', country: 'Brazil', lat: -22.95780, lng: -43.27760, source: 'Public YouTube livestream (same Rio live-cam channel)' },
  { kind: 'youtube', videoId: 'xibDT2aZgDA', name: 'San Carlos de Bariloche — Lago Nahuel Huapi (Patagonia)', city: 'Bariloche', country: 'Argentina', lat: -41.13350, lng: -71.31030, source: 'Public YouTube livestream (Clima Bariloche / Bariloche Patagonia Live)' },
  { kind: 'youtube', videoId: '5jPpMkg5daM', name: 'Valparaíso — Bay / City', city: 'Valparaíso', country: 'Chile', lat: -33.04720, lng: -71.61270, source: 'Public YouTube livestream (Valparaíso EN VIVO channel)' },
  { kind: 'youtube', videoId: 'OzYp4NRZlwQ', name: 'Paris — Palais d\'Iéna', city: 'Paris', country: 'France', lat: 48.86370, lng: 2.28950, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'WtoxxHADnGk', name: 'Panama Fruit Feeder Cam — Canopy Lodge, El Valle de Antón', city: 'El Valle de Antón', country: 'Panama', lat: 8.61700, lng: -80.12100, source: 'Cornell Lab of Ornithology / explore.org / Canopy Lodge (official)' },
  { kind: 'youtube', videoId: 'UMuEooW0iAQ', name: 'Paris — Sacré-Cœur', city: 'Paris', country: 'France', lat: 48.88670, lng: 2.34310, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'asO_10T0k2k', name: 'Cannes — Quai Laubeuf', city: 'Cannes', country: 'France', lat: 43.54500, lng: 7.01740, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'gFRtAAmiFbE', name: 'Tokyo — Shinjuku Kabukicho', city: 'Tokyo', country: 'Japan', lat: 35.69450, lng: 139.70170, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'KxWuwC7R5kY', name: 'München — Berg am Laim', city: 'Munich', country: 'Germany', lat: 48.12340, lng: 11.63390, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'LSPN10FbR3U', name: 'Platja d\'Aro Center', city: 'Platja d\'Aro', country: 'Spain', lat: 41.81700, lng: 3.06700, source: 'YouTube Live' },
  { kind: 'youtube', videoId: '4DjwrvoTKwk', name: 'Barcelona — Tibidabo View', city: 'Barcelona', country: 'Spain', lat: 41.42250, lng: 2.11890, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'Op-lf2NRMzs', name: 'Kyoto — Arashiyama Bamboo Grove', city: 'Kyoto', country: 'Japan', lat: 35.01750, lng: 135.67100, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'coYw-eVU0Ks', name: 'Tokyo — ANN News 24/7', city: 'Tokyo', country: 'Japan', lat: 35.68120, lng: 139.76710, source: 'YouTube Live' },
  { kind: 'youtube', videoId: 'tmlE1ct0cYk', name: 'Prague — Main Station Trainspotting', city: 'Prague', country: 'Czechia', lat: 50.08300, lng: 14.43500, source: 'YouTube Live' },
  { kind: 'hls', streamUrl: 'https://strmr3.sha.maryland.gov/rtplive/3801d561005e00d00057fa36c4235c0a/playlist.m3u8', name: 'I-695 Median at MM 32.3 (C027)', city: 'Baltimore, MD', country: 'USA', lat: 39.35845, lng: -76.50345, source: 'Maryland CHART (MDOT SHA)' },
  { kind: 'hls', streamUrl: 'https://sfs02-traveler.modot.mo.gov/rtplive/MODOT_CAM_209/playlist.m3u8', name: 'Route 141 at Route 21 (MM 27.1)', city: 'St. Louis metro (High Ridge), MO', country: 'USA', lat: 38.46230, lng: -90.42450, source: 'MoDOT Traveler Information (Missouri DOT)' },
];

export async function fetchWorldCams(): Promise<CctvCamera[]> {
  return CAMS.map((c, i) => {
    if (c.kind === 'youtube') {
      return {
        id: `wc-yt-${c.videoId}`,
        lat: c.lat, lng: c.lng, name: c.name, city: c.city, country: c.country,
        // nocookie + muted autoplay: browsers block audible autoplay, and a muted
        // start is what makes the tile actually begin playing.
        stream_url: `https://www.youtube-nocookie.com/embed/${c.videoId}?autoplay=1&mute=1&playsinline=1`,
        stream_type: 'iframe' as const,
        external_url: `https://www.youtube.com/watch?v=${c.videoId}`,
        source: c.source,
      };
    }
    return {
      id: `wc-hls-${i}`,
      lat: c.lat, lng: c.lng, name: c.name, city: c.city, country: c.country,
      stream_url: c.streamUrl,
      stream_type: 'hls' as const,
      source: c.source,
    };
  });
}
