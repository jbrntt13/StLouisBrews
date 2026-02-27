// Neighborhood scorer — runs secondary Places searches (New API) around each
// coffee shop to produce real 1-5 scores for breakfast, desserts, late night,
// and local shops.

const SCORE_RADIUS = 800; // ~0.5 miles in meters

const CATEGORIES = [
  {
    cat: 'breakfast',
    types: ['restaurant', 'brunch_restaurant', 'breakfast_restaurant'],
    label: 'BREAKFAST',
  },
  {
    cat: 'dessert',
    types: ['bakery', 'dessert_shop', 'ice_cream_shop', 'cake_shop', 'candy_store'],
    label: 'DESSERTS',
  },
  {
    cat: 'latenight',
    types: ['bar', 'cocktail_bar', 'wine_bar', 'pub', 'night_club'],
    label: 'LATE NIGHT',
  },
  {
    cat: 'shops',
    types: ['clothing_store', 'gift_shop', 'book_store', 'florist', 'jewelry_store', 'shoe_store'],
    label: 'LOCAL SHOPS',
  },
];

async function placesSearch(lat, lng, types, apiKey) {
  const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.rating,places.location',
    },
    body: JSON.stringify({
      includedTypes: types,
      maxResultCount: 20,
      locationRestriction: {
        circle: {
          center: { latitude: lat, longitude: lng },
          radius: SCORE_RADIUS,
        },
      },
    }),
  });

  const data = await res.json();

  if (!res.ok) {
    throw new Error(`Scorer search failed: ${data.error?.message || res.status}`);
  }

  return (data.places || []).filter(p => (p.rating || 0) >= 3.5);
}

function computeScore(places) {
  const count = places.length;
  if (count === 0) return 1;
  const avg = places.reduce((sum, p) => sum + (p.rating || 4), 0) / count;

  if (count >= 8 && avg >= 4.3) return 5;
  if (count >= 5 && avg >= 4.0) return 4;
  if (count >= 3 && avg >= 3.8) return 3;
  if (count >= 1 && avg >= 3.5) return 2;
  return 1;
}

function buildNearbyPlaces(places) {
  return places
    .sort((a, b) => (b.rating || 0) - (a.rating || 0))
    .slice(0, 5)
    .map(p => ({
      name: p.displayName?.text || '',
      rating: p.rating || null,
      lat: p.location?.latitude || null,
      lng: p.location?.longitude || null,
    }))
    .filter(p => p.name && p.lat && p.lng);
}

async function scoreNeighborhood(place, apiKey) {
  const lat = place.location.latitude;
  const lng = place.location.longitude;

  const results = await Promise.allSettled(
    CATEGORIES.map(async ({ cat, types }) => {
      const places = await placesSearch(lat, lng, types, apiKey);
      return {
        cat,
        score: computeScore(places),
        nearbyPlaces: buildNearbyPlaces(places),
      };
    })
  );

  const scores = {};
  const nearby = {};

  results.forEach((result, i) => {
    const cat = CATEGORIES[i].cat;
    if (result.status === 'fulfilled') {
      scores[cat] = result.value.score;
      nearby[cat] = result.value.nearbyPlaces;
    } else {
      console.warn(`  Scorer failed for ${cat}:`, result.reason?.message);
      scores[cat] = 2;
      nearby[cat] = [];
    }
  });

  return { scores, nearby };
}

module.exports = { scoreNeighborhood };
