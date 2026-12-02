import { describe, it, expect } from 'vitest';
import { formatRestaurantName } from '../utils/format-name';

describe('formatRestaurantName', () => {
    it('capitalizes the first letter of each word', () => {
        expect(formatRestaurantName('bawarchi')).toBe('Bawarchi');
        expect(formatRestaurantName('the spice lounge')).toBe('The Spice Lounge');
    });

    it('leaves the rest of each word as typed', () => {
        expect(formatRestaurantName("McDonald's")).toBe("McDonald's");
        expect(formatRestaurantName('KFC')).toBe('KFC');
        expect(formatRestaurantName('cafe niloufer & co')).toBe('Cafe Niloufer & Co');
    });
});
