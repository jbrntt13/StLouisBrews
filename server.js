require('dotenv').config();
const express = require('express');
const path = require('path');
const { getCached, setCached, cacheAge } = require('./cache');
const { scoreNeighborhood } = require('./scorer');

const app = express();
const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

if (!API_KEY) {
  console.error('ERROR: GOOGLE_PLACES_API_KEY not set in .env');
  process.exit(1);
}

const CLAYTON = { lat: 38.6437, lng: -90.3362 };
const RADIUS = 8000; // ~5 miles in meters

// Map bounds that match the SVG viewport in the frontend
const LAT_RANGE = [38.615, 38.675];
const LNG_RANGE = [-90.385, -90.245];
const MAP_W = 760;
const MAP_H = 520;

// ── Static frontend ──────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ── Photo proxy (keeps API key server-side) ──────────────────────────────────
// `ref` is the full photo resource name: places/{id}/photos/{photoid}
app.get('/api/photo', async (req, res) => {
  const ref = req.query.ref;
  // Allow alphanumeric, dashes, underscores, and forward slashes (resource path)
  if (!ref || !/^[A-Za-z0-9_\-\/]+$/.test(ref)) {
    return res.status(400).json({ error: 'Invalid photo reference' });
  }
  try {
    const url =
      `https://places.googleapis.com/v1/${ref}/media` +
      `?maxWidthPx=800&key=${API_KEY}`;
    const upstream = await fetch(url);
    if (!upstream.ok) return res.status(502).json({ error: 'Photo fetch failed' });

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    const buf = await upstream.arrayBuffer();
    res.send(Buffer.from(buf));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ── Main places endpoint ─────────────────────────────────────────────────────
app.get('/api/places', async (req, res) => {
  const CACHE_KEY = 'clayton-coffee-shops';

  try {
    const cached = getCached(CACHE_KEY);
    if (cached) {
      const ageHours = Math.floor(cacheAge(CACHE_KEY) / 1000 / 60 / 60);
      return res.json({ source: 'cache', ageHours, shops: cached });
    }

    console.log('Cache miss — fetching from Google Places API (New)...');

    // 1. Nearby Search — returns all fields we need in one call
    const rawPlaces = await nearbySearch();
    console.log(`  Found ${rawPlaces.length} places`);

    // 2. Score neighborhood (secondary searches per shop)
    const top12 = rawPlaces.slice(0, 12);
    const shops = await enrichAll(top12);

    setCached(CACHE_KEY, shops);
    console.log(`  Cached ${shops.length} enriched shops`);

    res.json({ source: 'live', ageHours: 0, shops });
  } catch (err) {
    console.error('Places endpoint error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Places API (New) helpers ─────────────────────────────────────────────────

async function nearbySearch() {
  const fields = [
    'places.id',
    'places.displayName',
    'places.rating',
    'places.userRatingCount',
    'places.location',
    'places.formattedAddress',
    'places.shortFormattedAddress',
    'places.types',
    'places.currentOpeningHours',
    'places.internationalPhoneNumber',
    'places.websiteUri',
    'places.photos',
    'places.businessStatus',
  ].join(',');

  const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': API_KEY,
      'X-Goog-FieldMask': fields,
    },
    body: JSON.stringify({
      includedTypes: ['cafe', 'coffee_shop'],
      maxResultCount: 20,
      locationRestriction: {
        circle: {
          center: { latitude: CLAYTON.lat, longitude: CLAYTON.lng },
          radius: RADIUS,
        },
      },
    }),
  });

  const data = await res.json();

  if (!res.ok) {
    throw new Error(`Nearby Search failed: ${data.error?.message || res.status}`);
  }

  return (data.places || [])
    .filter(p => (p.rating || 0) >= 4.0)
    .sort((a, b) => b.rating - a.rating);
}

async function enrichAll(places) {
  const BATCH = 6;
  const results = [];

  for (let i = 0; i < places.length; i += BATCH) {
    const batch = places.slice(i, i + BATCH);
    const batchResults = await Promise.all(
      batch.map((place, idx) => enrichOne(place, i + idx + 1))
    );
    results.push(...batchResults);
  }

  return results;
}

async function enrichOne(place, id) {
  try {
    const neighborhood = await scoreNeighborhood(place, API_KEY);
    return formatShop(place, neighborhood, id);
  } catch (err) {
    console.warn(`  Enrichment failed for ${place.displayName?.text}:`, err.message);
    return formatShop(place, { scores: defaultScores(place), nearby: defaultNearby() }, id);
  }
}

function formatShop(place, neighborhood, id) {
  const lat = place.location.latitude;
  const lng = place.location.longitude;
  const { x, y } = latlngToXY(lat, lng);

  // Up to 4 photo resource names for the square grid
  const photoRefs = (place.photos || []).slice(0, 4).map(p => p.name).filter(Boolean);

  const address =
    place.shortFormattedAddress || place.formattedAddress || '';

  return {
    id,
    name: place.displayName?.text || 'Unknown',
    address,
    rating: place.rating || 0,
    reviewCount: place.userRatingCount || 0,
    lat,
    lng,
    mapX: x,
    mapY: y,
    openNow: place.currentOpeningHours?.openNow ?? null,
    placeId: place.id,
    phone: place.internationalPhoneNumber || null,
    website: place.websiteUri || null,
    hours: place.currentOpeningHours?.weekdayDescriptions || null,
    photoRefs,
    scores: neighborhood.scores,
    nearby: neighborhood.nearby,
    desc:
      `${place.displayName?.text} — rated ${place.rating}★ by ` +
      `${(place.userRatingCount || 0).toLocaleString()} Google reviewers. ` +
      `Located at ${address}.`,
  };
}

function latlngToXY(lat, lng) {
  const x = ((lng - LNG_RANGE[0]) / (LNG_RANGE[1] - LNG_RANGE[0])) * MAP_W;
  const y = MAP_H - ((lat - LAT_RANGE[0]) / (LAT_RANGE[1] - LAT_RANGE[0])) * MAP_H;
  return {
    x: Math.max(24, Math.min(MAP_W - 24, x)),
    y: Math.max(24, Math.min(MAP_H - 24, y)),
  };
}

function defaultScores(place) {
  const r = place.rating || 3;
  const base = Math.round((r - 3) * 2.5 + 2.5);
  const types = place.types || [];
  return {
    breakfast: types.includes('meal_takeaway') ? Math.min(5, base + 1) : base,
    dessert: types.includes('bakery') ? Math.min(5, base + 1) : base,
    latenight: types.includes('bar') ? Math.min(5, base + 1) : Math.max(1, base - 1),
    shops: Math.min(5, base),
  };
}

function defaultNearby() {
  return { breakfast: [], dessert: [], latenight: [], shops: [] };
}

// ── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\nSt. Louis Brews running at http://localhost:${PORT}`);
  console.log('Serving frontend from ./public/');
  console.log('API key loaded:', API_KEY.slice(0, 8) + '...\n');
});
