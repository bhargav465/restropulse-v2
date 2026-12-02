import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PlacesAutocompleteInput } from '../components/PlacesAutocompleteInput';

const jsonResponse = (body: unknown, ok = true, status = 200) =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);

describe('PlacesAutocompleteInput', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('shows suggestions from the Places REST API and resolves the picked place', async () => {
        fetchMock.mockImplementation((url: string) => {
            if (url.endsWith('/places:autocomplete')) {
                return jsonResponse({
                    suggestions: [{ placePrediction: { placeId: 'abc', text: { text: 'Bawarchi, RTC X Road, Hyderabad' } } }],
                });
            }
            return jsonResponse({
                formattedAddress: 'Plot 44, RTC X Rd, Hyderabad 500020',
                location: { latitude: 17.4066, longitude: 78.4983 },
                addressComponents: [{ longText: 'Hyderabad', types: ['locality', 'political'] }],
            });
        });
        const onSelect = vi.fn();
        render(<PlacesAutocompleteInput apiKey="test-key" city="Hyderabad" cityNames={['Hyderabad']} onSelect={onSelect} />);

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'bawarchi' } });
        const option = await screen.findByText('Bawarchi, RTC X Road, Hyderabad');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://places.googleapis.com/v1/places:autocomplete');
        expect(init.headers['X-Goog-Api-Key']).toBe('test-key');
        const body = JSON.parse(init.body);
        expect(body.input).toBe('bawarchi');
        expect(body.includedRegionCodes).toEqual(['in']);
        expect(body.locationBias.circle.center).toEqual({ latitude: 17.39, longitude: 78.49 });

        fireEvent.click(option);
        await waitFor(() =>
            expect(onSelect).toHaveBeenCalledWith({
                address: 'Plot 44, RTC X Rd, Hyderabad 500020',
                lat: 17.4066,
                lng: 78.4983,
                city: 'Hyderabad',
            }),
        );
        expect(fetchMock.mock.calls[1][0]).toContain('/places/abc?sessionToken=');
        expect(fetchMock.mock.calls[1][1].headers['X-Goog-FieldMask']).toBe('formattedAddress,location,addressComponents');
    });

    it('tells the user when suggestions cannot load instead of failing silently', async () => {
        fetchMock.mockImplementation(() => jsonResponse({ error: { message: 'denied' } }, false, 403));
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(<PlacesAutocompleteInput apiKey="test-key" onSelect={vi.fn()} />);

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'bawarchi' } });
        expect(await screen.findByTestId('suggestions-error')).toBeTruthy();
        expect(screen.queryByTestId('suggestions-list')).toBeNull();
        errSpy.mockRestore();
    });

    it('disables the box when no key is configured', () => {
        render(<PlacesAutocompleteInput apiKey="" onSelect={vi.fn()} />);
        expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true);
    });
});
