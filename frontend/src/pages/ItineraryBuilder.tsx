import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';

interface SavedFlight {
  flight_num: string;
  airline: string;
  from_airport: string;
  to_airport: string;
  from_city: string;
  to_city: string;
  departure_time?: string;
  arrival_time?: string;
  price: number;
  duration?: number | string;
}

interface SavedItem {
  name: string;
  cost: number;
  type: string;
}

interface Itinerary {
  title?: string;
  start_date?: string;
  end_date?: string;
  total_cost?: number;
}

interface Contents {
  saved_flights: SavedFlight[];
  saved_items: SavedItem[];
}

interface Draft {
  title: string;
  start_date: string;
  end_date: string;
  flights: SavedFlight[];
  items: SavedItem[];
}

const money = (n: number) =>
  `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDuration = (d?: number | string) => {
  if (d === undefined || d === null || d === '') return '';
  const mins = typeof d === 'number' ? d : parseInt(d, 10);
  if (isNaN(mins)) return String(d);
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
};

const isHotel = (i: SavedItem) => i.type === 'hotel';

export function ItineraryBuilder() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [itinerary, setItinerary] = useState<Itinerary | null>(null);
  const [contents, setContents] = useState<Contents>({ saved_flights: [], saved_items: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newItem, setNewItem] = useState<SavedItem>({ name: '', cost: 0, type: 'attraction' });

  const editing = draft !== null;

  const toPayload = (flights: SavedFlight[], items: SavedItem[]) => ({
    flights: flights.map((f) => ({
      flight_number: f.flight_num,
      airline: f.airline,
      origin: f.from_airport,
      destination: f.to_airport,
      origin_city: f.from_city,
      destination_city: f.to_city,
      departure_date: f.departure_time,
      arrival_date: f.arrival_time,
      price: f.price,
      duration: f.duration,
    })),
    items: items.map((i) => ({ name: i.name, type: i.type, price: Number(i.cost) || 0 })),
  });

  const load = useCallback(async () => {
    try {
      const [itRes, contentsRes] = await Promise.all([
        api.get(`/itineraries/${id}`),
        api.get(`/itineraries/${id}/contents`),
      ]);
      let data: Contents = contentsRes.data;

      // One-time migration: trips saved by older versions only lived in this browser.
      if (data.saved_flights.length === 0 && data.saved_items.length === 0) {
        const legacy = localStorage.getItem(`planit_saved_data_${id}`);
        if (legacy) {
          try {
            const old = JSON.parse(legacy) as Contents;
            if ((old.saved_flights?.length || 0) + (old.saved_items?.length || 0) > 0) {
              await api.post(`/itineraries/${id}/save`, toPayload(old.saved_flights || [], old.saved_items || []));
              data = (await api.get(`/itineraries/${id}/contents`)).data;
            }
          } catch (e) {
            console.error('Could not migrate saved data:', e);
          }
        }
      }

      setItinerary(itRes.data);
      setContents({ saved_flights: data.saved_flights || [], saved_items: data.saved_items || [] });
    } catch (err) {
      console.error('Failed to load itinerary:', err);
      setError('Could not load this itinerary.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (id) load();
  }, [id, load]);

  // Open straight into edit mode from the "Edit" button on My Itineraries
  useEffect(() => {
    if (!loading && itinerary && searchParams.get('edit') === '1' && !draft) {
      startEdit();
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, itinerary]);

  const startEdit = () => {
    setMessage('');
    setError('');
    setDraft({
      title: itinerary?.title || '',
      start_date: (itinerary?.start_date || '').slice(0, 10),
      end_date: (itinerary?.end_date || '').slice(0, 10),
      flights: contents.saved_flights.map((f) => ({ ...f })),
      items: contents.saved_items.map((i) => ({ ...i })),
    });
  };

  const cancelEdit = () => {
    setDraft(null);
    setNewItem({ name: '', cost: 0, type: 'attraction' });
    setError('');
  };

  const saveEdit = async () => {
    if (!draft) return;
    if (!draft.title.trim()) {
      setError('Give the trip a title.');
      return;
    }
    if (draft.start_date && draft.end_date && draft.end_date < draft.start_date) {
      setError('End date must be on or after the start date.');
      return;
    }
    if (draft.items.some((i) => !i.name.trim())) {
      setError('Every item needs a name.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const details: Record<string, string> = { title: draft.title.trim() };
      if (draft.start_date) details.start_date = draft.start_date;
      if (draft.end_date) details.end_date = draft.end_date;
      await api.put(`/itineraries/${id}`, details);
      await api.post(`/itineraries/${id}/save`, toPayload(draft.flights, draft.items));

      localStorage.removeItem(`planit_saved_data_${id}`);
      setDraft(null);
      await load();
      setMessage('Itinerary updated.');
      setTimeout(() => setMessage(''), 4000);
    } catch (err) {
      const e = err as { response?: { data?: { msg?: string } } };
      setError(e.response?.data?.msg || 'Failed to save changes.');
    } finally {
      setSaving(false);
    }
  };

  const updateItem = (index: number, patch: Partial<SavedItem>) =>
    setDraft((d) => d && { ...d, items: d.items.map((it, i) => (i === index ? { ...it, ...patch } : it)) });

  const removeItem = (index: number) =>
    setDraft((d) => d && { ...d, items: d.items.filter((_, i) => i !== index) });

  const removeFlight = (index: number) =>
    setDraft((d) => d && { ...d, flights: d.flights.filter((_, i) => i !== index) });

  const addCustomItem = () => {
    if (!newItem.name.trim()) return;
    setDraft((d) => d && { ...d, items: [...d.items, { ...newItem, name: newItem.name.trim() }] });
    setNewItem({ name: '', cost: 0, type: newItem.type });
  };

  const handleAddMoreItems = () => {
    const flights = contents.saved_flights;
    const firstLeg = flights[0];
    const itineraryContext = {
      itinerary_id: parseInt(id || '0'),
      title: itinerary?.title || `Itinerary ${id}`,
      origin: firstLeg?.from_airport,
      destination: firstLeg?.to_airport,
      departure_date: itinerary?.start_date?.slice(0, 10),
      return_date: itinerary?.end_date?.slice(0, 10),
      start_date: itinerary?.start_date,
      end_date: itinerary?.end_date,
    };
    localStorage.setItem('planit_current_itinerary', JSON.stringify(itineraryContext));

    // Existing contents become "pending" items so saving from Search keeps them
    const pending = [
      ...flights.map((flight) => ({
        type: 'flight',
        data: {
          name: `${flight.from_airport} → ${flight.to_airport}`,
          flight_number: flight.flight_num,
          airline: flight.airline,
          origin: flight.from_airport,
          destination: flight.to_airport,
          origin_city: flight.from_city,
          destination_city: flight.to_city,
          departure_date: flight.departure_time,
          arrival_date: flight.arrival_time,
          price: flight.price,
          duration: flight.duration,
        },
        addedAt: new Date().toISOString(),
      })),
      ...contents.saved_items.map((item) => ({
        type: item.type,
        data: { name: item.name, title: item.name, price: item.cost, estimated_cost: item.cost },
        addedAt: new Date().toISOString(),
      })),
    ];
    localStorage.setItem('planit_pending_items', JSON.stringify(pending));
    navigate('/search');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  const shownFlights = draft ? draft.flights : contents.saved_flights;
  const shownItems = draft ? draft.items : contents.saved_items;
  const hotels = shownItems.map((item, index) => ({ item, index })).filter(({ item }) => isHotel(item));
  const others = shownItems.map((item, index) => ({ item, index })).filter(({ item }) => !isHotel(item));

  const flightsTotal = shownFlights.reduce((s, f) => s + Number(f.price || 0), 0);
  const hotelsTotal = hotels.reduce((s, { item }) => s + Number(item.cost || 0), 0);
  const othersTotal = others.reduce((s, { item }) => s + Number(item.cost || 0), 0);
  const total = flightsTotal + hotelsTotal + othersTotal;

  const dateText = (() => {
    const s = (draft ? draft.start_date : itinerary?.start_date)?.slice(0, 10);
    const e = (draft ? draft.end_date : itinerary?.end_date)?.slice(0, 10);
    if (!s || !e) return null;
    return `${new Date(`${s}T00:00:00`).toLocaleDateString()} – ${new Date(`${e}T00:00:00`).toLocaleDateString()}`;
  })();

  const rowClass = 'p-4 rounded-lg border flex items-center gap-3';
  const costInput = (value: number, onChange: (n: number) => void) => (
    <div className="flex items-center gap-1">
      <span className="text-gray-500">$</span>
      <Input
        type="number"
        min="0"
        step="0.01"
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        className="w-28 h-9"
      />
    </div>
  );
  const removeButton = (onClick: () => void, label: string) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="text-red-600 border-red-200 hover:bg-red-50"
    >
      🗑️
    </Button>
  );

  const itemSection = (
    title: string,
    list: { item: SavedItem; index: number }[],
    colors: string
  ) =>
    (list.length > 0 || editing) && (
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>
            {title} ({list.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {list.length === 0 && <p className="text-sm text-gray-400 italic">None yet</p>}
            {list.map(({ item, index }) => (
              <div key={index} className={`${rowClass} ${colors}`}>
                {editing ? (
                  <>
                    <Input
                      value={item.name}
                      maxLength={100}
                      onChange={(e) => updateItem(index, { name: e.target.value })}
                      className="flex-1 h-9 bg-white"
                    />
                    {costInput(item.cost, (n) => updateItem(index, { cost: n }))}
                    {removeButton(() => removeItem(index), `Remove ${item.name}`)}
                  </>
                ) : (
                  <>
                    <p className="font-semibold flex-1">{item.name}</p>
                    <p className="text-lg font-bold text-green-600">{money(item.cost)}</p>
                  </>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    );

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between md:items-start gap-4 mb-6">
        <div className="flex-1">
          {draft ? (
            <div className="space-y-3">
              <Input
                value={draft.title}
                maxLength={255}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="Trip title"
                className="text-2xl font-bold h-12"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={draft.start_date}
                  onChange={(e) => setDraft({ ...draft, start_date: e.target.value })}
                  className="w-44"
                />
                <span className="text-gray-500">to</span>
                <Input
                  type="date"
                  value={draft.end_date}
                  min={draft.start_date || undefined}
                  onChange={(e) => setDraft({ ...draft, end_date: e.target.value })}
                  className="w-44"
                />
              </div>
            </div>
          ) : (
            <>
              <h1 className="text-3xl font-bold">{itinerary?.title || 'Itinerary'}</h1>
              <p className="text-gray-600 mt-1">{dateText ?? <span className="italic text-gray-400">No dates set</span>}</p>
            </>
          )}
        </div>

        <div className="flex gap-2">
          {editing ? (
            <>
              <Button variant="outline" onClick={cancelEdit} disabled={saving}>
                Cancel
              </Button>
              <Button onClick={saveEdit} disabled={saving} className="bg-green-600 hover:bg-green-700 text-white">
                {saving ? 'Saving...' : 'Save Changes'}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={startEdit}>
                ✏️ Edit Itinerary
              </Button>
              <Button onClick={handleAddMoreItems}>Add More Items</Button>
            </>
          )}
        </div>
      </div>

      {editing && (
        <div className="mb-6 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
          Editing — change the title, dates, names or prices, remove items, or add your own. Nothing is saved until you
          click <strong>Save Changes</strong>.
        </div>
      )}
      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg mb-4">{error}</div>}
      {message && <div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-lg mb-4">{message}</div>}

      {/* Budget */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Budget Summary</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold mb-4">{money(total)}</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-gray-600">Flights</p>
              <p className="font-semibold">{money(flightsTotal)}</p>
            </div>
            <div>
              <p className="text-gray-600">Hotels</p>
              <p className="font-semibold">{money(hotelsTotal)}</p>
            </div>
            <div>
              <p className="text-gray-600">Attractions</p>
              <p className="font-semibold">{money(othersTotal)}</p>
            </div>
            <div>
              <p className="text-gray-600">Items</p>
              <p className="font-semibold">{shownFlights.length + shownItems.length}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Flights */}
      {shownFlights.length > 0 && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>✈️ Flights ({shownFlights.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {shownFlights.map((flight, idx) => (
                <div key={flight.flight_num + idx} className={`${rowClass} bg-blue-50 border-blue-200`}>
                  <div className="flex-1">
                    <p className="font-semibold text-lg">
                      {flight.from_airport} → {flight.to_airport}
                    </p>
                    <p className="text-sm text-gray-500">
                      {flight.airline}
                      {flight.duration ? ` • ${formatDuration(flight.duration)}` : ''}
                    </p>
                    {flight.departure_time && (
                      <p className="text-sm text-gray-500">Departs {new Date(flight.departure_time.replace(' ', 'T')).toLocaleString()}</p>
                    )}
                  </div>
                  <p className="text-xl font-bold text-green-600">{money(flight.price)}</p>
                  {editing && removeButton(() => removeFlight(idx), `Remove flight ${flight.from_airport} to ${flight.to_airport}`)}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {itemSection('🏨 Hotels', hotels, 'bg-purple-50 border-purple-200')}
      {itemSection('🎯 Attractions & Other', others, 'bg-orange-50 border-orange-200')}

      {/* Add a custom item while editing */}
      {editing && (
        <Card className="mb-6 border-dashed">
          <CardHeader>
            <CardTitle>Add an item</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={newItem.type}
                onChange={(e) => setNewItem({ ...newItem, type: e.target.value })}
                className="h-9 px-3 border rounded-md bg-white"
              >
                <option value="attraction">Attraction</option>
                <option value="hotel">Hotel</option>
                <option value="other">Other</option>
              </select>
              <Input
                value={newItem.name}
                maxLength={100}
                onChange={(e) => setNewItem({ ...newItem, name: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && addCustomItem()}
                placeholder="Name (e.g. Central Park picnic)"
                className="flex-1 min-w-48 h-9"
              />
              {costInput(newItem.cost, (n) => setNewItem({ ...newItem, cost: n }))}
              <Button type="button" onClick={addCustomItem} disabled={!newItem.name.trim()}>
                + Add
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Empty state */}
      {!editing && shownFlights.length === 0 && shownItems.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-gray-500 mb-4">No items in this itinerary yet.</p>
            <Button onClick={handleAddMoreItems}>Search & Add Items</Button>
          </CardContent>
        </Card>
      )}

      <div className="mt-8">
        <Button variant="ghost" onClick={() => navigate('/itineraries')}>
          ← Back to My Itineraries
        </Button>
      </div>
    </div>
  );
}
