import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';

type SearchType = 'attractions' | 'hotels';

interface SearchResult {
  name?: string;
  title?: string;
  description?: string;
  price?: number;
  price_per_night?: number;
  rating?: number;
  xid?: string;
  hotel_id?: string;
  hotel_key?: string;
  id?: string;
  image_url?: string;
  image?: string;
  thumbnail?: string;
  photo?: string;
  address?: string;
  type?: string;
  rate?: number;
  reviews?: number;
  best_time?: string;
  duration_minutes?: number;
  estimated_cost?: number;
  lat?: number;
  lon?: number;
  link?: string;
  currency?: string;
}

interface Itinerary {
  itinerary_id?: number;
  id?: number;
  title?: string;
  start_date?: string;
  end_date?: string;
  destination?: string;
}

interface AttractionDetail {
  lat?: number;
  lon?: number;
  [key: string]: unknown;
}

interface Activity {
  [key: string]: unknown;
}

interface Hotel extends SearchResult {
  image?: string;
  address?: string;
}

interface ApiResponse {
  itinerary_id?: number;
  [key: string]: unknown;
}

interface CurrentItinerary {
  itinerary_id: number;
  id?: number;
  title: string;
  origin?: string;
  destination?: string;
  destination_city?: string;
  departure_date?: string;
  return_date?: string;
  start_date?: string;
  end_date?: string;
}

const IATA_RE = /^[A-Z]{3}$/i;

const STORAGE_KEY = 'planit_pending_items';

interface PendingItem {
  type: 'flight' | 'hotel' | 'attraction';
  data: SearchResult;
  addedAt: string;
}

function getPendingItems(): PendingItem[] {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored ? JSON.parse(stored) : [];
}

function addPendingItem(item: PendingItem): void {
  const items = getPendingItems();
  items.push(item);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function clearPendingItems(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function Search() {
  const navigate = useNavigate();
  const [searchType, setSearchType] = useState<SearchType>('hotels');
  // `location` is the destination city results are pinned to (e.g. "New York").
  // `query` is an optional keyword refining the search inside that location.
  const [location, setLocation] = useState('');
  const [editingLocation, setEditingLocation] = useState(false);
  const [locationDraft, setLocationDraft] = useState('');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false); // true only for an explicit user search
  const [hasSearched, setHasSearched] = useState(false);
  const requestId = useRef(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [attractionDetails, setAttractionDetails] = useState<Record<string, AttractionDetail>>({});
  const [activitiesMap, setActivitiesMap] = useState<Record<string, Activity[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [itineraries, setItineraries] = useState<Itinerary[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedItem, setSelectedItem] = useState<SearchResult | null>(null);
  const [selectedItineraryId, setSelectedItineraryId] = useState<number | null>(null);
  const [dayNumber, setDayNumber] = useState(1);
  const [time, setTime] = useState('10:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [adding, setAdding] = useState(false);
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [pendingItems, setPendingItems] = useState<PendingItem[]>([]);
  const [currentItinerary, setCurrentItinerary] = useState<CurrentItinerary | null>(null);

  // Work out which city a trip is going to. Trips store an airport code (e.g. LGA),
  // so resolve it to its city (New York) to pin hotel/attraction results to it.
  const resolveLocation = async (it: CurrentItinerary) => {
    const explicit = (it.destination_city || '').trim();
    if (explicit) {
      setLocation(explicit);
      return;
    }
    const dest = (it.destination || '').toString().trim();
    if (!dest) return;
    if (!IATA_RE.test(dest)) {
      setLocation(dest);
      return;
    }
    try {
      const resp = await api.get('/search/airports', { params: { query: dest, limit: 5 } });
      const airports: Array<{ code: string; city?: string }> = resp.data.airports || [];
      const match = airports.find((a) => a.code?.toUpperCase() === dest.toUpperCase()) || airports[0];
      if (match?.city) {
        setLocation(match.city);
        // remember it so we don't have to look it up again
        const updated = { ...it, destination_city: match.city };
        localStorage.setItem('planit_current_itinerary', JSON.stringify(updated));
        setCurrentItinerary(updated);
      }
    } catch (err) {
      console.error('Could not resolve destination city:', err);
    }
  };

  useEffect(() => {
    loadItineraries();
    setPendingItems(getPendingItems());

    const storedItinerary = localStorage.getItem('planit_current_itinerary');
    if (storedItinerary) {
      const itinerary = JSON.parse(storedItinerary) as CurrentItinerary;
      setCurrentItinerary(itinerary);
      setSelectedItineraryId(itinerary.itinerary_id);

      const ci = itinerary.departure_date || itinerary.start_date;
      const co = itinerary.return_date || itinerary.end_date;
      if (ci) setCheckIn(ci.slice(0, 10));
      if (co) setCheckOut(co.slice(0, 10));
      resolveLocation(itinerary);
    }
     
  }, []);

  // Automatically load results for the destination whenever the tab, the destination
  // or (for hotels) the dates change. The keyword box is only used on an explicit search.
  useEffect(() => {
    if (!location) {
      setResults([]);
      return;
    }
    if (searchType === 'hotels' && (!checkIn || !checkOut)) {
      setResults([]);
      return;
    }
    runSearch(searchType, '', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchType, location, checkIn, checkOut]);

  // Re-check localStorage when navigating back to this page
  useEffect(() => {
    const handleFocus = () => {
      const storedItinerary = localStorage.getItem('planit_current_itinerary');
      if (storedItinerary && !currentItinerary) {
        const itinerary = JSON.parse(storedItinerary) as CurrentItinerary;
        setCurrentItinerary(itinerary);
        setSelectedItineraryId(itinerary.itinerary_id);
      }
      setPendingItems(getPendingItems());
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [currentItinerary]);

  // compute a sensible default itinerary title:
  // - If current itinerary has a title, use it
  // - Otherwise if we have a location (currentItinerary.destination or query),
  //   return "Trip to <Location> <N>" where N is 1 + number of existing itineraries for that location
  // - Fallback to "Itinerary N"
  const defaultItineraryTitle = () => {
    if (currentItinerary && currentItinerary.title) return currentItinerary.title;

    const loc = (location || currentItinerary?.destination || '').toString().trim();
    if (loc) {
      const locKey = loc.toLowerCase();
      const sameForLocation = (itineraries || []).filter((it) => {
        const title = (it.title || '').toLowerCase();
        return title.includes(locKey) || (it.destination || '').toString().toLowerCase() === locKey;
      });
      const base = `Trip to ${loc}`;
      return `${base} ${sameForLocation.length + 1}`;
    }

    const count = (itineraries && itineraries.length) ? itineraries.length : 0;
    return `Itinerary ${count + 1}`;
  };

  // Switch tabs: results for the new tab load automatically via the effect above
  const switchSearchType = (type: SearchType) => {
    if (type === searchType) return;
    setResults([]);
    setAttractionDetails({});
    setActivitiesMap({});
    setQuery('');
    setError('');
    setHasSearched(false);
    setSearchType(type);
  };

  const applyLocation = () => {
    const value = locationDraft.trim();
    if (!value) return;
    setLocation(value);
    setEditingLocation(false);
    setQuery('');
    if (currentItinerary) {
      const updated = { ...currentItinerary, destination_city: value };
      localStorage.setItem('planit_current_itinerary', JSON.stringify(updated));
      setCurrentItinerary(updated);
    }
  };

  // Helper: detect if an item looks like a hotel response
  const isHotelLike = (item: SearchResult | null | undefined): boolean => {
    if (!item) return false;
    return !!(item.hotel_id || item.hotel_key || item.price_per_night || item.rating || item.address);
  };

  // Compute number of nights from two dates (minimum 1). If dates not provided, fall back to component state.
  const computeNights = (ci?: string, co?: string) => {
    const start = ci ?? checkIn;
    const end = co ?? checkOut;
    if (!start || !end) return 1;
    try {
      const inDate = new Date(start);
      const outDate = new Date(end);
      const diff = Math.round((outDate.getTime() - inDate.getTime()) / (1000 * 60 * 60 * 24));
      return diff > 0 ? diff : 1;
    } catch {
      return 1;
    }
  };

  // Fallback price range when provider price is unavailable
  const FALLBACK_LOW = 100;
  const FALLBACK_HIGH = 400;

  const formatCurrency = (n: number) => `$${Math.round(n)}`;
  
  // Deterministic fallback price per hotel based on a hash of the hotel key/name
  const getFallbackPriceForItem = (item: SearchResult | null | undefined): number => {
    const key = (item && (item.hotel_key || item.hotel_id || item.id || item.name || item.title)) || '';
    let str = String(key);
    if (!str) str = JSON.stringify(item || '');
    // djb2 hash
    let h = 5381;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) + h) + str.charCodeAt(i);
      h = h & h; // keep in 32-bit range
    }
    const range = FALLBACK_HIGH - FALLBACK_LOW + 1;
    const val = Math.abs(h) % range;
    return FALLBACK_LOW + val;
  };
  

  // Normalize attraction fields (ensure image_url exists)
  const normalizeAttraction = (item: SearchResult): SearchResult => {
    if (!item) return item;
    const normalized: SearchResult = { ...item };
    normalized.image_url = item.image_url || item.image || item.thumbnail || item.photo || undefined;
    // keep xid/id mapping consistent
    normalized.xid = item.xid || item.id || item.xid;
    // map to AI recommendation fields for consistent rendering
    normalized.name = normalized.name || normalized.title || '';
    normalized.description = normalized.description || normalized.description || '';
    normalized.best_time = item.best_time || undefined;
    normalized.duration_minutes = item.duration_minutes || undefined;
    normalized.estimated_cost = item.estimated_cost || item.price || undefined;
    return normalized;
  };

  // Normalize hotel fields (ensure image exists and price_per_night is present)
  const normalizeHotel = (item: SearchResult): Hotel => {
    if (!item) return item as Hotel;
    const normalized: Hotel = { ...item } as Hotel;
    normalized.image = item.image || item.thumbnail || item.image_url || item.photo || undefined;
    normalized.price_per_night = item.price_per_night || item.price || undefined;
    normalized.hotel_id = item.hotel_id || item.id || item.hotel_key || undefined;
    return normalized;
  };

  const loadItineraries = async () => {
    try {
      const response = await api.get('/itineraries');
      setItineraries(response.data || []);
    } catch (err) {
      console.error('Failed to load itineraries:', err);
    }
  };

  // Fetch results for the pinned location. `keyword` is optional and narrows the search
  // within that location. `explicit` is true only when the user pressed Search.
  const runSearch = async (activeType: SearchType, keyword: string, explicit: boolean) => {
    if (!location) return;
    const myRequest = ++requestId.current;

    setLoading(true);
    setSearching(explicit);
    setError('');
    setSuccessMessage('');

    try {
      if (activeType === 'attractions') {
        const params: Record<string, string> = { location };
        if (keyword) params.q = keyword;
        const response = await api.get('/search/attractions-serp', { params });
        if (myRequest !== requestId.current) return; // a newer search replaced this one

        const raw = response.data?.attractions;
        if (Array.isArray(raw)) {
          const normalized = raw.map(normalizeAttraction).filter((it: SearchResult) => !isHotelLike(it));
          setResults(normalized);
          setAttractionDetails({});
          setActivitiesMap({});
        } else {
          setResults([]);
        }
      } else {
        const ci = checkIn || currentItinerary?.departure_date || currentItinerary?.start_date;
        const co = checkOut || currentItinerary?.return_date || currentItinerary?.end_date;
        if (!ci || !co) {
          setError('Pick check-in and check-out dates to see hotels.');
          return;
        }
        const params: Record<string, string> = { location, check_in: ci.slice(0, 10), check_out: co.slice(0, 10) };
        if (keyword) params.q = keyword;
        const response = await api.get('/search/hotels', { params });
        if (myRequest !== requestId.current) return;
        setResults((response.data?.hotels || []).map(normalizeHotel));
      }
      setHasSearched(true);
    } catch (err) {
      if (myRequest !== requestId.current) return;
      interface ApiError {
        response?: { data?: { msg?: string } };
      }
      const errorResponse = err as ApiError;
      setResults([]);
      setError(errorResponse.response?.data?.msg || 'Search failed. Please try again.');
    } finally {
      if (myRequest === requestId.current) {
        setLoading(false);
        setSearching(false);
      }
    }
  };

  // Explicit search from the search box: look for `query` inside the pinned location
  const handleSearch = () => {
    if (!location) {
      setError('Set a destination first.');
      return;
    }
    runSearch(searchType, query.trim(), true);
  };

  const clearSearch = () => {
    setQuery('');
    runSearch(searchType, '', false);
  };

  const fetchAttractionDetails = async (xid: string, lat?: number, lon?: number) => {
    if (!xid) return;
    try {
      if (!attractionDetails[xid]) {
        const resp = await api.get(`/search/attractions/${xid}`);
        setAttractionDetails(prev => ({ ...prev, [xid]: resp.data }));
      }

      // fetch nearby activities (ticketed tours) using Amadeus endpoint if coords provided
      const details = attractionDetails[xid] || (await api.get(`/search/attractions/${xid}`)).data;
      const plat = lat || details.lat;
      const plon = lon || details.lon;
      if (plat && plon && !activitiesMap[xid]) {
        const actResp = await api.get('/search/activities', { params: { lat: plat, lon: plon, radius: 10 } });
        setActivitiesMap(prev => ({ ...prev, [xid]: actResp.data.activities || [] }));
      }
    } catch (e) {
      console.error('Failed to load attraction details or activities', e);
    }
  };

  const openAddModal = (item: SearchResult) => {
    setSelectedItem(item);
    setShowAddModal(true);
    setError('');
    // Prefer the current itinerary if present; otherwise leave selection empty so
    // the placeholder shows the suggested default title (e.g., "Itinerary 4")
    if (currentItinerary) {
      setSelectedItineraryId(currentItinerary.itinerary_id || null);
    } else {
      setSelectedItineraryId(null);
    }
    // No star-tier selection: modal will show provider price or a single fallback estimate
  };

  const closeModal = () => {
    setShowAddModal(false);
    setSelectedItem(null);
    setError('');
  };

  const handleAddToLocalStorage = () => {
    if (!selectedItem) return;

    const itemType = searchType === 'hotels' ? 'hotel' : 'attraction';
    
    // Calculate estimated_cost properly based on item type
    let estimatedCost = 0;
    if (itemType === 'hotel') {
      const nights = computeNights();
      const perNight = selectedItem.price_per_night || selectedItem.price || getFallbackPriceForItem(selectedItem);
      estimatedCost = Number(perNight || 0) * nights;
    } else {
      // Attraction: use existing price or generate fallback
      estimatedCost = selectedItem.price || selectedItem.estimated_cost || getFallbackPriceForItem(selectedItem);
    }
    
    // Store with calculated estimated_cost
    const pendingItem: PendingItem = {
      type: itemType,
      data: {
        ...selectedItem,
        estimated_cost: estimatedCost,
        price: estimatedCost // Also set price for consistency
      },
      addedAt: new Date().toISOString()
    };

    addPendingItem(pendingItem);
    setPendingItems(getPendingItems());
    setSuccessMessage(`${itemType.charAt(0).toUpperCase() + itemType.slice(1)} added to pending items!`);
    closeModal();
  };

  const handleAddToItinerary = async () => {
    if (!selectedItem) {
      setError('No item selected');
      return;
    }

    if (!selectedItineraryId) {
      handleAddToLocalStorage();
      return;
    }

    setAdding(true);
    setError('');

    try {
      const itemType = searchType === 'attractions' ? 'attraction' : 'hotel';
      const itemName = selectedItem.name || selectedItem.title || 'Unknown';
      // Compute estimated cost according to user's selected price option for hotels
      let estimatedCost = selectedItem.price || selectedItem.price_per_night || 0;
      if (itemType === 'hotel') {
        // compute nights using the dates (prefer state, but computeNights will fallback to itinerary dates)
        const nights = computeNights();
        // Use provider's per-night price when available, otherwise use deterministic fallback per-hotel
        const perNight = selectedItem.price_per_night || selectedItem.price || getFallbackPriceForItem(selectedItem);
        estimatedCost = Number(perNight || 0) * nights;
      }

      await api.post(`/itineraries/${selectedItineraryId}/items`, {
        item_type: itemType,
        item_name: itemName,
        estimated_cost: estimatedCost,
        day_number: dayNumber,
        time: searchType === 'attractions' ? time : undefined,
        duration_minutes: searchType === 'attractions' ? durationMinutes : undefined
      });

      // Also add to pending items so it shows up when saving
      handleAddToLocalStorage();
    } catch (err) {
      interface ApiError {
        response?: { data?: { msg?: string } };
      }
      const errorResponse = err as ApiError;
      setError(errorResponse.response?.data?.msg || 'Failed to add item to itinerary');
    } finally {
      setAdding(false);
    }
  };

  const handleSaveAllToItinerary = async () => {
    if (pendingItems.length === 0) {
      setError('No pending items to save');
      return;
    }

    setAdding(true);
    setError('');

    try {
      // Ensure we have an itinerary to save into. If none selected, try to create one.
      let itineraryId = selectedItineraryId as number | null;

          if (!itineraryId) {
        // Try to use the stored current itinerary
        const stored = localStorage.getItem('planit_current_itinerary');
        const storedItinerary: CurrentItinerary | null = stored ? JSON.parse(stored) : null;

        try {
          let createResp: { data: ApiResponse } | null = null;
          if (storedItinerary && storedItinerary.departure_date && storedItinerary.return_date) {
            // create using dates and optional title (uses create-from-flights endpoint)
                createResp = await api.post('/itineraries/create-from-flights', {
                  departure_date: storedItinerary.departure_date,
                  return_date: storedItinerary.return_date,
                  title: storedItinerary.title || defaultItineraryTitle()
                });
          } else {
            // Fallback: create an empty itinerary
                createResp = await api.post('/itineraries', { title: defaultItineraryTitle() });
          }

          if (createResp && createResp.data && createResp.data.itinerary_id) {
          itineraryId = createResp.data.itinerary_id;

          // Store a minimal current itinerary locally so UX shows the selection
          const title = storedItinerary?.title || `Itinerary ${ (itineraries?.length || 0) + 1 }`;
            const current: CurrentItinerary = {
            itinerary_id: itineraryId,
            title,
            origin: storedItinerary?.origin,
            destination: storedItinerary?.destination,
            destination_city: storedItinerary?.destination_city || location || undefined,
            departure_date: storedItinerary?.departure_date,
            return_date: storedItinerary?.return_date
          };
          localStorage.setItem('planit_current_itinerary', JSON.stringify(current));
          setCurrentItinerary(current);
          setSelectedItineraryId(itineraryId);
          } else {
            throw new Error('Failed to create itinerary: no ID returned');
          }
          // reload itineraries list so user can see it in the dropdown
          await loadItineraries();
        } catch (createErr) {
          interface ApiError {
            response?: { data?: { msg?: string } };
          }
          const errorResponse = createErr as ApiError;
          setError(errorResponse.response?.data?.msg || 'Failed to create itinerary');
          setAdding(false);
          return;
        }
      }

      // Prepare payload
      const flights = pendingItems.filter(item => item.type === 'flight').map(item => item.data);
      const items = pendingItems.filter(item => item.type !== 'flight').map(item => {
        const itemType = item.type || 'other';
        // Prioritize estimated_cost (pre-calculated with nights for hotels, fallback for attractions)
        const itemPrice = item.data?.estimated_cost || item.data?.price || item.data?.price_per_night || 0;
        return {
          name: item.data?.name || item.data?.title || 'Unknown',
          price: Number(itemPrice) || 0,
          type: itemType
        };
      });

      // Save to backend
      const response = await api.post(`/itineraries/${itineraryId}/save`, {
        flights,
        items
      });

      // Store per-itinerary (new format) and also in the old format for backwards compat
      const savedDataPayload = {
        itinerary_id: itineraryId,
        ...response.data
      };
      localStorage.setItem(`planit_saved_data_${itineraryId}`, JSON.stringify(savedDataPayload));
      localStorage.setItem('planit_saved_data', JSON.stringify(savedDataPayload));

      clearPendingItems();
      setPendingItems([]);
      localStorage.removeItem('planit_current_itinerary');
      setCurrentItinerary(null);
      setSuccessMessage('All items saved to itinerary!');
      navigate(`/itineraries/${itineraryId}`);
    } catch (err) {
      interface ApiError {
        response?: { data?: { msg?: string } };
      }
      const errorResponse = err as ApiError;
      setError(errorResponse.response?.data?.msg || 'Failed to save items');
    } finally {
      setAdding(false);
    }
  };

  const removePendingItem = (index: number) => {
    const items = getPendingItems();
    const removedItem = items[index];
    items.splice(index, 1);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    setPendingItems(items);
    setSuccessMessage(`${removedItem.type.charAt(0).toUpperCase() + removedItem.type.slice(1)} removed from pending items!`);
    setTimeout(() => setSuccessMessage(''), 3000);
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <h1 className="text-3xl font-bold mb-6">Search</h1>
      
      {currentItinerary && (
        <div className="mb-6 p-4 bg-gradient-to-r from-indigo-500 to-purple-600 text-white rounded-lg shadow-lg">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-xl font-bold">{currentItinerary.title || `Itinerary ${currentItinerary.itinerary_id}`}</h2>
              <p className="text-sm opacity-90">
                {currentItinerary.origin && currentItinerary.destination 
                  ? `${currentItinerary.origin} → ${currentItinerary.destination} | `
                  : ''}
                {currentItinerary.departure_date && currentItinerary.return_date 
                  ? `${currentItinerary.departure_date} - ${currentItinerary.return_date}`
                  : currentItinerary.start_date && currentItinerary.end_date
                    ? `${currentItinerary.start_date} - ${currentItinerary.end_date}`
                    : ''}
              </p>
              <p className="text-sm mt-1">
                Add hotels and attractions to your trip. Click "Save All to Itinerary" when done.
              </p>
            </div>
            <Button 
              variant="secondary" 
              onClick={() => {
                if (pendingItems.length > 0 && selectedItineraryId) {
                  handleSaveAllToItinerary();
                } else {
                  navigate(`/itineraries/${currentItinerary.itinerary_id}`);
                }
              }}
            >
              {pendingItems.length > 0 ? 'Save & View Itinerary' : 'View Itinerary'}
            </Button>
          </div>
        </div>
      )}
      
      <div className="flex gap-2 mb-6">
        {(['attractions', 'hotels'] as SearchType[]).map((type) => (
          <Button
            key={type}
            variant="outline"
            className={searchType === type ? 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700 hover:text-white' : 'hover:bg-gray-100'}
            onClick={() => switchSearchType(type)}
          >
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </Button>
        ))}
      </div>

      <div className="space-y-4 mb-6">
        {/* Pinned destination */}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-600">📍 Showing {searchType} in</span>
          {editingLocation || !location ? (
            <>
              <Input
                value={locationDraft}
                onChange={(e) => setLocationDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && applyLocation()}
                placeholder="Enter a city, e.g. New York"
                className="w-56 h-8"
                autoFocus={editingLocation}
              />
              <Button size="sm" onClick={applyLocation} disabled={!locationDraft.trim()} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                Set
              </Button>
              {editingLocation && (
                <Button size="sm" variant="outline" onClick={() => setEditingLocation(false)}>Cancel</Button>
              )}
            </>
          ) : (
            <>
              <span className="font-semibold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-full">{location}</span>
              <button
                type="button"
                className="text-indigo-600 hover:underline"
                onClick={() => { setLocationDraft(location); setEditingLocation(true); }}
              >
                Change
              </button>
            </>
          )}
        </div>

        {/* Optional keyword search inside the destination */}
        <div className="flex gap-2">
          <Input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              location
                ? `Looking for something specific in ${location}? (e.g. ${searchType === 'hotels' ? 'beachfront, boutique' : 'museum, rooftop'})`
                : 'Set a destination first'
            }
            onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            disabled={!location}
            className="flex-1"
          />
          <Button onClick={handleSearch} disabled={loading || !location || !query.trim()} className="bg-indigo-600 hover:bg-indigo-700 text-white">
            {searching ? 'Searching...' : 'Search'}
          </Button>
          {query && (
            <Button variant="outline" onClick={clearSearch} disabled={loading}>
              Clear
            </Button>
          )}
        </div>

        {searchType === 'hotels' && (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="check_in">Check-in Date</Label>
              <Input
                id="check_in"
                type="date"
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="check_out">Check-out Date</Label>
              <Input
                id="check_out"
                type="date"
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
                className="mt-1"
              />
            </div>
          </div>
        )}
      </div>

      {pendingItems.length > 0 && (
        <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
          <h3 className="font-bold mb-2">Pending Items ({pendingItems.length})</h3>
          <div className="space-y-2">
            {pendingItems.map((item, index) => (
              <div key={index} className="flex justify-between items-center bg-white p-2 rounded hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer">
                <span>
                  <strong>{item.type}:</strong> {item.data.name || item.data.title} 
                  {(item.data.price || item.data.price_per_night) && ` - $${item.data.price || item.data.price_per_night}`}
                </span>
                <Button variant="outline" size="sm" onClick={() => removePendingItem(index)}>
                  Remove
                </Button>
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <select
              value={selectedItineraryId || ''}
              onChange={(e) => setSelectedItineraryId(e.target.value ? parseInt(e.target.value) : null)}
              className="flex-1 px-3 py-2 border rounded-md"
            >
              <option value="">{defaultItineraryTitle()}</option>
              {itineraries.map((it) => (
                <option key={it.itinerary_id || it.id} value={it.itinerary_id || it.id}>
                  {it.title || `Itinerary ${it.itinerary_id || it.id}`}
                </option>
              ))}
            </select>
            <Button onClick={handleSaveAllToItinerary} disabled={adding || !selectedItineraryId}>
              {adding ? 'Saving...' : 'Save All to Itinerary'}
            </Button>
            <Button variant="outline" onClick={() => { clearPendingItems(); setPendingItems([]); }}>
              Clear All
            </Button>
          </div>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded mb-4">
          {error}
        </div>
      )}

      {successMessage && (
        <div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded mb-4">
          {successMessage}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {results.map((item, index) => {
          if (searchType === 'hotels') {
            // Render hotel card
            const hotel = item as Hotel;
            const nights = computeNights();
            const pricePerNight = hotel.price_per_night || hotel.price || null;
            let totalCost: number | null = null;
            let fallbackPerNight: number | null = null;
            if (pricePerNight) {
              totalCost = Number(pricePerNight) * nights;
            } else {
              fallbackPerNight = getFallbackPriceForItem(item);
              totalCost = fallbackPerNight * nights;
            }
            
            return (
              <Card key={index} className={`hover:shadow-lg transition`}>
                <div>
                  <CardHeader>
                    <CardTitle className="text-lg">{item.name || item.title || 'Unknown Hotel'}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    { hotel.image && (
                      <img src={hotel.image} alt={item.name} className={`w-full object-cover rounded mb-2 h-36`} />
                    ) }
                    {pricePerNight ? (
                      <p className="text-green-600 font-bold mb-1">Price per night: {formatCurrency(Number(pricePerNight))}</p>
                    ) : (
                      <p className="text-sm text-gray-700 mb-1">Price per night: {formatCurrency(fallbackPerNight || 0)}</p>
                    )}
                    <p className="text-sm text-gray-700 mb-1">Total for {nights} night{nights > 1 ? 's' : ''}: <span className="font-semibold">{formatCurrency(totalCost || 0)}</span></p>
                    {item.rating && <p className="text-sm mb-1">Rating: {item.rating}</p>}
                    { hotel.address && <p className="text-sm text-gray-600 mb-2">{hotel.address}</p> }
                    
                    <div className="flex gap-2">
                      <Button onClick={() => openAddModal(item)} className="flex-1">Add to Itinerary</Button>
                    </div>
                  </CardContent>
                </div>
              </Card>
            );
          }

          // Render attractions in the same card style as AI recommendations
          const xid = item.xid || item.id || '';
          return (
            <div 
              key={index} 
              className="border rounded-xl overflow-hidden bg-white shadow-sm hover:shadow-lg transition-all duration-300 hover:scale-[1.02] cursor-pointer group"
            >
              { item.image_url && (
                <div className="relative h-40 overflow-hidden">
                  <img 
                    src={item.image_url} 
                    alt={item.name || ''}
                    className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500"
                    loading="lazy"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
                  { item.type && (
                    <span className="absolute top-2 right-2 text-xs bg-white/90 text-primary px-2 py-1 rounded-full font-medium">
                      {item.type}
                    </span>
                  )}
                </div>
              )}

              <div className="p-4">
                <div className="flex items-start justify-between mb-2">
                  <h3 className="font-semibold text-gray-800 group-hover:text-primary transition-colors">{item.name}</h3>
                  <div className="flex items-center gap-2">
                    { item.rating && (
                      <div className="text-sm text-amber-700 font-semibold">{item.rating}★</div>
                    )}
                    { item.description && (
                      <div className="text-xs text-muted-foreground">({item.description.length})</div>
                    )}
                    {! item.image_url && item.type && (
                      <span className="text-xs bg-primary/10 text-primary px-2 py-1 rounded-full">{item.type}</span>
                    )}
                  </div>
                </div>
                <p className="text-sm text-muted-foreground mb-3 line-clamp-2">{item.description || ''}</p>
                <div className="flex flex-wrap gap-2 text-xs">
                  {item.best_time && (
                    <span className="bg-blue-50 text-blue-700 px-2 py-1 rounded-full flex items-center gap-1">
                      <span>🕐</span> {item.best_time}
                    </span>
                  )}
                  {item.duration_minutes && (
                    <span className="bg-purple-50 text-purple-700 px-2 py-1 rounded-full flex items-center gap-1">
                      <span>⏱️</span> {item.duration_minutes} min
                    </span>
                  )}
                  {item.rating && (
                    <span className="bg-amber-50 text-amber-700 px-2 py-1 rounded-full flex items-center gap-1">
                      <span>⭐</span> {item.rating}
                    </span>
                  )}
                </div>
                {item.lat && item.lon && (
                  <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1"><span>📍</span> {typeof item.lat === 'number' && typeof item.lon === 'number' ? `${item.lat.toFixed(3)}, ${item.lon.toFixed(3)}` : ''}</p>
                )}
                <div className="mt-3 flex gap-2">
                  { item.price && (
                    <div className="text-green-600 font-bold mr-2">{item.currency ? `${item.currency} ${item.price}` : `$${item.price}`}</div>
                  )}
                  <Button onClick={() => openAddModal({ ...item, xid, name: item.name, title: item.name, description: item.description })} className="flex-1">Add to Itinerary</Button>
                  { item.link ? (
                    <a href={item.link} target="_blank" rel="noreferrer" className="inline-block">
                      <Button variant="outline">View</Button>
                    </a>
                  ) : (
                    <Button variant="outline" onClick={() => { if (xid) { fetchAttractionDetails(xid, item.lat, item.lon); } }}>Details</Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {loading && !searching && (
        <div className="flex items-center justify-center gap-3 py-10 text-gray-500">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-600"></div>
          <span>Loading {searchType} in {location}...</span>
        </div>
      )}

      {!loading && results.length === 0 && !error && (
        <p className="text-center text-gray-500 mt-8">
          {!location
            ? 'Set a destination above to see hotels and attractions.'
            : searchType === 'hotels' && (!checkIn || !checkOut)
              ? 'Pick check-in and check-out dates to see hotels.'
              : hasSearched
                ? (query ? `No ${searchType} matching "${query}" in ${location}.` : `No ${searchType} found in ${location}.`)
                : ''}
        </p>
      )}

      {showAddModal && selectedItem && (
        <div 
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <Card className="w-full max-w-md mx-4 bg-white">
            <CardHeader>
              <CardTitle>Add to Itinerary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label>Item</Label>
                <p className="font-medium">{selectedItem.name || selectedItem.title}</p>
                {(selectedItem.price || selectedItem.price_per_night) && (
                  <p className="text-green-600 font-bold">${selectedItem.price || selectedItem.price_per_night}</p>
                )}
              </div>

              {itineraries.length > 0 ? (
                <div>
                  <Label htmlFor="itinerary">Select Itinerary (optional)</Label>
                  <select
                    id="itinerary"
                    value={selectedItineraryId || ''}
                    onChange={(e) => setSelectedItineraryId(e.target.value ? parseInt(e.target.value) : null)}
                    className="w-full px-3 py-2 border rounded-md mt-1"
                  >
                    <option value="">{`-- ${defaultItineraryTitle()} --`}</option>
                    {itineraries.map((it) => (
                      <option key={it.itinerary_id || it.id} value={it.itinerary_id || it.id}>
                        {it.title || `Itinerary ${it.itinerary_id || it.id}`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p className="text-gray-500 text-sm">
                  No itineraries found. Item will be added to pending items.
                </p>
              )}

              

              {searchType === 'attractions' && selectedItineraryId && (
                <>
                  <div>
                    <Label htmlFor="day">Day Number</Label>
                    <Input
                      id="day"
                      type="number"
                      min="1"
                      value={dayNumber}
                      onChange={(e) => setDayNumber(parseInt(e.target.value) || 1)}
                      className="mt-1"
                    />
                  </div>

                  <div>
                    <Label htmlFor="time">Start Time (HH:MM)</Label>
                    <Input
                      id="time"
                      type="time"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      className="mt-1"
                    />
                  </div>

                  <div>
                    <Label htmlFor="duration">Duration (minutes)</Label>
                    <Input
                      id="duration"
                      type="number"
                      min="15"
                      step="15"
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(parseInt(e.target.value) || 60)}
                      className="mt-1"
                    />
                  </div>
                </>
              )}

              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
                  {error}
                </div>
              )}

              <div className="flex gap-2">
                <Button
                  onClick={handleAddToItinerary}
                  disabled={adding}
                  className="flex-1"
                >
                  {adding ? 'Adding...' : (selectedItineraryId ? 'Add to Itinerary' : 'Add to Pending')}
                </Button>
                <Button
                  variant="outline"
                  onClick={closeModal}
                  className="flex-1"
                >
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
