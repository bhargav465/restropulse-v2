/**
 * The free report's lost-sales estimate: same assumptions as the in-app
 * revenue card, with the workings returned so the page can show its math.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@restropulse/db', () => ({ getDB: vi.fn() }));
vi.mock('../../src/services/intelligence/places.js', () => ({
    getBaseRestaurantDetails: vi.fn(),
    getNearbyRestaurants: vi.fn(),
}));
vi.mock('../../src/services/intelligence/seo.js', () => ({ fetchWebsiteSEO: vi.fn() }));

const { estimateMonthlyLoss } = await import('../../src/services/intelligence/grader.js');

describe('estimateMonthlyLoss', () => {
    it('guesses 2 guests per review x 9% x ₹400', () => {
        expect(estimateMonthlyLoss(1000, 3)).toEqual({
            guestsPerMonth: 2000,
            guestsCapped: false,
            sharePct: 9,
            avgSpendInr: 400,
            monthlyInr: 72000,
        });
    });

    it('caps the guess at 8,000 guests and says so', () => {
        const out = estimateMonthlyLoss(22248, 4);
        expect(out.guestsPerMonth).toBe(8000);
        expect(out.guestsCapped).toBe(true);
        expect(out.monthlyInr).toBe(288000);
    });

    it('floors small listings at 400 guests', () => {
        expect(estimateMonthlyLoss(10, 1).guestsPerMonth).toBe(400);
    });

    it('is zero when no problems were found', () => {
        expect(estimateMonthlyLoss(1000, 0).monthlyInr).toBe(0);
    });
});
