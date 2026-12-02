import React, { useState, useEffect, useRef } from 'react';
import { getGoogleMapsApiKey } from '../utils/env';

export const CITY_COORDINATES: Record<string, { lat: number; lng: number }> = {
    Bangalore: { lat: 12.97, lng: 77.59 },
    Mumbai: { lat: 19.08, lng: 72.88 },
    Delhi: { lat: 28.61, lng: 77.21 },
    Chennai: { lat: 13.08, lng: 80.27 },
    Hyderabad: { lat: 17.39, lng: 78.49 },
    Pune: { lat: 18.52, lng: 73.86 },
    Kolkata: { lat: 22.57, lng: 88.36 },
};

// Places API (New) REST endpoints. We call these directly instead of going
// through the Maps JavaScript SDK's AutocompleteSuggestion class: the SDK path
// failed silently on staging (errors were swallowed, so the address box never
// showed a dropdown), while the same key answers the REST API fine. The REST
// API needs only "Places API (New)" — which the server-side Intelligence scan
// already relies on — and supports browser CORS.
const PLACES_BASE = 'https://places.googleapis.com/v1';

interface Suggestion {
    placeId: string;
    description: string;
}

interface AutocompleteResponse {
    suggestions?: Array<{
        placePrediction?: { placeId: string; text?: { text?: string } };
    }>;
}

interface PlaceDetailsResponse {
    formattedAddress?: string;
    location?: { latitude?: number; longitude?: number };
    addressComponents?: Array<{ longText?: string; types?: string[] }>;
}

function newSessionToken(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

async function placesFetch<T>(
    apiKey: string,
    path: string,
    init: { method: 'GET' | 'POST'; body?: string; fieldMask?: string },
): Promise<T> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
    };
    if (init.fieldMask) headers['X-Goog-FieldMask'] = init.fieldMask;
    const res = await fetch(`${PLACES_BASE}${path}`, { method: init.method, body: init.body, headers });
    if (!res.ok) {
        let detail = '';
        try {
            const body = await res.json();
            detail = body?.error?.message || '';
        } catch {
            /* ignore */
        }
        throw new Error(`Places request failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    return (await res.json()) as T;
}

export interface PlacesAutocompleteInputProps {
    onSelect: (result: { address: string; lat: number; lng: number; city?: string }) => void;
    city?: string;
    cityNames?: string[];
    initialValue?: string;
    theme?: 'dark' | 'light';
    placeholder?: string;
    /** Override for tests; defaults to the deployed client config key. */
    apiKey?: string;
}

export const PlacesAutocompleteInput: React.FC<PlacesAutocompleteInputProps> = ({
    onSelect,
    city,
    cityNames = [],
    initialValue,
    theme = 'dark',
    placeholder = 'Start typing your restaurant address...',
    apiKey: apiKeyProp,
}) => {
    const apiKey = apiKeyProp ?? getGoogleMapsApiKey() ?? '';
    const [input, setInput] = useState(initialValue || '');
    const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
    const [confirmed, setConfirmed] = useState(!!initialValue);
    const [lookupFailed, setLookupFailed] = useState(false);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sessionTokenRef = useRef<string>(newSessionToken());
    const requestSeqRef = useRef(0);

    useEffect(() => {
        if (initialValue) {
            setInput(initialValue);
            setConfirmed(true);
        }
    }, [initialValue]);

    useEffect(() => {
        if (!apiKey || !input.trim() || confirmed) {
            setSuggestions([]);
            return;
        }

        if (debounceRef.current) clearTimeout(debounceRef.current);

        debounceRef.current = setTimeout(async () => {
            const seq = ++requestSeqRef.current;
            try {
                const body: Record<string, unknown> = {
                    input: input.trim(),
                    includedRegionCodes: ['in'],
                    sessionToken: sessionTokenRef.current,
                };

                if (city && CITY_COORDINATES[city]) {
                    const coords = CITY_COORDINATES[city];
                    body.locationBias = {
                        circle: {
                            center: { latitude: coords.lat, longitude: coords.lng },
                            radius: 50000,
                        },
                    };
                }

                const data = await placesFetch<AutocompleteResponse>(apiKey, '/places:autocomplete', {
                    method: 'POST',
                    body: JSON.stringify(body),
                });
                if (seq !== requestSeqRef.current) return; // a newer keystroke won

                setLookupFailed(false);
                setSuggestions(
                    (data.suggestions ?? [])
                        .filter((s) => s.placePrediction?.placeId)
                        .map((s) => ({
                            placeId: s.placePrediction!.placeId,
                            description: s.placePrediction!.text?.text ?? '',
                        })),
                );
            } catch (err) {
                if (seq !== requestSeqRef.current) return;
                console.error('[PlacesAutocompleteInput] address suggestions failed', err);
                setLookupFailed(true);
                setSuggestions([]);
            }
        }, 300);

        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, [input, apiKey, confirmed, city]);

    const handleSelect = async (suggestion: Suggestion) => {
        setConfirmed(true);
        setSuggestions([]);
        const sessionToken = sessionTokenRef.current;
        // A session ends with the details call; start a fresh one for any re-search.
        sessionTokenRef.current = newSessionToken();

        try {
            const place = await placesFetch<PlaceDetailsResponse>(
                apiKey,
                `/places/${encodeURIComponent(suggestion.placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`,
                { method: 'GET', fieldMask: 'formattedAddress,location,addressComponents' },
            );

            const resolvedAddress = place.formattedAddress || suggestion.description;
            setInput(resolvedAddress);

            const placeLat = place.location?.latitude;
            const placeLng = place.location?.longitude;
            if (typeof placeLat !== 'number' || typeof placeLng !== 'number') {
                onSelect({ address: resolvedAddress, lat: 0, lng: 0 });
                return;
            }

            const cityComponent = place.addressComponents?.find((c) => c.types?.includes('locality'));
            const cityText = cityComponent?.longText;
            const matchedCity = cityText
                ? cityNames.find((c) => c.toLowerCase() === cityText.toLowerCase())
                : undefined;

            onSelect({ address: resolvedAddress, lat: placeLat, lng: placeLng, city: matchedCity });
        } catch (err) {
            console.error('[PlacesAutocompleteInput] place details failed', err);
            setInput(suggestion.description);
            onSelect({ address: suggestion.description, lat: 0, lng: 0 });
        }
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setConfirmed(false);
        setInput(e.target.value);
    };

    const isDark = theme === 'dark';

    const inputClasses = isDark
        ? `w-full bg-slate-800 text-white px-4 py-3.5 rounded-xl border focus:outline-none focus:ring-1 placeholder:text-slate-500 disabled:opacity-50 ${confirmed
            ? 'border-green-500/50 focus:border-green-500 focus:ring-green-500'
            : 'border-slate-700 focus:border-orange-500 focus:ring-orange-500'
        }`
        : `w-full bg-slate-50 text-slate-900 px-4 py-3.5 rounded-xl border focus:outline-none focus:ring-1 placeholder:text-slate-400 disabled:opacity-50 ${confirmed
            ? 'border-green-500/50 focus:border-green-500 focus:ring-green-500'
            : 'border-slate-200 focus:border-orange-500 focus:ring-orange-500'
        }`;

    const dropdownClasses = isDark
        ? 'absolute z-20 mt-1 w-full bg-slate-800 border border-slate-700 rounded-xl shadow-lg max-h-60 overflow-y-auto'
        : 'absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg max-h-60 overflow-y-auto';

    const itemClasses = isDark
        ? 'w-full text-left px-4 py-3 text-sm text-slate-200 hover:bg-slate-700 transition-colors first:rounded-t-xl last:rounded-b-xl'
        : 'w-full text-left px-4 py-3 text-sm text-slate-700 hover:bg-slate-50 transition-colors first:rounded-t-xl last:rounded-b-xl';

    return (
        <div className="relative">
            <input
                type="text"
                value={input}
                onChange={handleInputChange}
                disabled={!apiKey}
                placeholder={placeholder}
                className={inputClasses}
                autoComplete="off"
            />
            {suggestions.length > 0 && (
                <ul
                    className={dropdownClasses}
                    data-testid="suggestions-list"
                >
                    {suggestions.map(({ placeId, description }) => (
                        <li key={placeId}>
                            <button
                                type="button"
                                className={itemClasses}
                                onClick={() => handleSelect({ placeId, description })}
                            >
                                {description}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {lookupFailed && !confirmed && (
                <p className="text-red-500 text-xs mt-2" data-testid="suggestions-error">
                    We couldn't load address suggestions. Please try again in a moment.
                </p>
            )}
        </div>
    );
};
