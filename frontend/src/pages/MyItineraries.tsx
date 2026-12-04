import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import { Button } from '../components/ui/button';

interface Itinerary {
  itinerary_id: number;
  user_id: number;
  title?: string;
  start_date?: string;
  end_date?: string;
  total_cost?: number | null;
  flight_count?: number;
  hotel_count?: number;
  attraction_count?: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function parseDate(value?: string): Date | null {
  if (!value) return null;
  // Treat YYYY-MM-DD as a local date so it doesn't shift a day in some time zones
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return isNaN(d.getTime()) ? null : d;
}

function formatRange(start?: string, end?: string): string | null {
  const s = parseDate(start);
  const e = parseDate(end);
  if (!s && !e) return null;
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  const withYear: Intl.DateTimeFormatOptions = { ...opts, year: 'numeric' };
  if (s && e) return `${s.toLocaleDateString('en-US', opts)} – ${e.toLocaleDateString('en-US', withYear)}`;
  return (s || e)!.toLocaleDateString('en-US', withYear);
}

function tripDays(start?: string, end?: string): number | null {
  const s = parseDate(start);
  const e = parseDate(end);
  if (!s || !e) return null;
  const days = Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
  return days > 0 ? days : null;
}

export function MyItineraries() {
  const navigate = useNavigate();
  const [itineraries, setItineraries] = useState<Itinerary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => {
    loadItineraries();
  }, []);

  const loadItineraries = async () => {
    try {
      setLoading(true);
      const response = await api.get('/itineraries');
      setItineraries(response.data || []);
    } catch (err) {
      setError('Failed to load itineraries');
      console.error('Failed to load itineraries:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (itinerary: Itinerary) => {
    const name = itinerary.title || `Trip #${itinerary.itinerary_id}`;
    if (!confirm(`Delete "${name}"? This also removes its flights, hotels and attractions.`)) return;

    try {
      setDeletingId(itinerary.itinerary_id);
      await api.delete(`/itineraries/${itinerary.itinerary_id}`);
      setItineraries(prev => prev.filter(it => it.itinerary_id !== itinerary.itinerary_id));
    } catch (err) {
      console.error('Failed to delete itinerary:', err);
      setError('Failed to delete itinerary');
    } finally {
      setDeletingId(null);
    }
  };

  const shell = 'min-h-screen bg-gradient-to-br from-blue-50 via-indigo-50 to-purple-50 py-8 px-4';

  if (loading) {
    return (
      <div className={shell}>
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
        </div>
      </div>
    );
  }

  const totalSpend = itineraries.reduce((sum, it) => sum + Number(it.total_cost || 0), 0);

  return (
    <div className={shell}>
      <div className="container mx-auto max-w-6xl">
        {/* Header */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
          <div>
            <h1 className="text-4xl font-bold bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent pb-1">
              My Itineraries
            </h1>
            <p className="text-gray-600 mt-1">
              {plural(itineraries.length, 'trip')} planned
              {itineraries.length > 0 && <> · ${totalSpend.toLocaleString('en-US', { maximumFractionDigits: 0 })} total budget</>}
            </p>
          </div>
          <Button
            onClick={() => navigate('/itineraries/create')}
            className="bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md"
          >
            ✈️ Plan New Trip
          </Button>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg mb-6">{error}</div>
        )}

        {/* Empty state */}
        {itineraries.length === 0 && !error && (
          <div className="bg-white/80 rounded-2xl shadow-lg py-16 px-6 text-center">
            <div className="text-6xl mb-4">🗺️</div>
            <h2 className="text-2xl font-semibold text-gray-800 mb-2">No trips yet</h2>
            <p className="text-gray-600 mb-6 max-w-md mx-auto">
              Start planning your next adventure! Create an itinerary to organize flights, hotels and activities.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <Button
                onClick={() => navigate('/itineraries/create')}
                className="bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white"
              >
                Create Itinerary
              </Button>
              <Button variant="outline" onClick={() => navigate('/ai')} className="border-indigo-300 text-indigo-600 hover:bg-indigo-50">
                Use AI Generator
              </Button>
            </div>
          </div>
        )}

        {/* Cards */}
        {itineraries.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {itineraries.map((it) => {
              const days = tripDays(it.start_date, it.end_date);
              const range = formatRange(it.start_date, it.end_date);
              const flights = it.flight_count || 0;
              const hotels = it.hotel_count || 0;
              const attractions = it.attraction_count || 0;
              const isEmpty = flights + hotels + attractions === 0;
              const isDeleting = deletingId === it.itinerary_id;
              const open = (edit = false) =>
                navigate(`/itineraries/${it.itinerary_id}${edit ? '?edit=1' : ''}`);

              return (
                <div
                  key={it.itinerary_id}
                  className={`bg-white rounded-2xl shadow-md hover:shadow-xl transition-all duration-300 overflow-hidden flex flex-col ${isDeleting ? 'opacity-50' : ''}`}
                >
                  <div className="h-2 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500" />

                  <div className="p-5 flex-1 flex flex-col">
                    {/* Title + length */}
                    <div className="flex items-start justify-between gap-3">
                      <h2
                        onClick={() => open()}
                        className="text-xl font-semibold text-gray-800 hover:text-indigo-600 transition-colors cursor-pointer leading-snug"
                      >
                        {it.title || `Trip #${it.itinerary_id}`}
                      </h2>
                      {days && (
                        <span className="shrink-0 text-xs bg-indigo-100 text-indigo-700 px-2.5 py-1 rounded-full font-medium">
                          {plural(days, 'day')}
                        </span>
                      )}
                    </div>

                    {/* Dates */}
                    <p className="text-sm text-gray-500 mt-2 flex items-center gap-2">
                      <span>📅</span>
                      {range ?? <span className="italic text-gray-400">No dates set</span>}
                    </p>

                    {/* What's inside */}
                    <div className="flex flex-wrap gap-2 mt-4 min-h-[2rem]">
                      {isEmpty ? (
                        <span className="text-xs text-gray-400 italic">Nothing added yet</span>
                      ) : (
                        <>
                          {flights > 0 && (
                            <span className="text-xs bg-blue-50 text-blue-700 px-2.5 py-1 rounded-full">✈️ {plural(flights, 'flight')}</span>
                          )}
                          {hotels > 0 && (
                            <span className="text-xs bg-purple-50 text-purple-700 px-2.5 py-1 rounded-full">🏨 {plural(hotels, 'hotel')}</span>
                          )}
                          {attractions > 0 && (
                            <span className="text-xs bg-orange-50 text-orange-700 px-2.5 py-1 rounded-full">🎯 {plural(attractions, 'attraction')}</span>
                          )}
                        </>
                      )}
                    </div>

                    {/* Cost */}
                    <div className="mt-5 pt-4 border-t border-gray-100">
                      <p className="text-xs uppercase tracking-wide text-gray-400">Estimated budget</p>
                      <p className="text-2xl font-bold text-green-600">
                        ${Number(it.total_cost || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                    </div>

                    {/* Actions */}
                    <div className="flex gap-2 mt-4">
                      <Button size="sm" className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => open()}>
                        View
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="flex-1 text-indigo-600 border-indigo-200 hover:bg-indigo-50"
                        onClick={() => open(true)}
                      >
                        ✏️ Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700"
                        onClick={() => handleDelete(it)}
                        disabled={isDeleting}
                        aria-label="Delete itinerary"
                        title="Delete itinerary"
                      >
                        {isDeleting ? '…' : '🗑️'}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {itineraries.length > 0 && (
          <div className="mt-12 text-center">
            <p className="text-gray-500 text-sm mb-4">Looking to plan something new?</p>
            <Button variant="outline" onClick={() => navigate('/ai')} className="border-purple-300 text-purple-600 hover:bg-purple-50">
              ✨ AI Trip Generator
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
