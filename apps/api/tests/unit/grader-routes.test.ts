/**
 * Public grader routes: validation contract and per-IP limits. Scan/places
 * services are mocked; limiters run on MemoryStore so no database is needed
 * (the Mongo store itself is covered in rate-limit-store.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { trackEvent } from '@restropulse/telemetry/server';
import { generateTokens } from '../../src/services/jwt.js';

const mocks = vi.hoisted(() => ({
    runGraderScan: vi.fn(),
    unlockGraderScan: vi.fn(),
    searchPlaceCandidates: vi.fn(),
    getGraderLeads: vi.fn(),
}));

// toLockedTeaser (grader-teaser.ts) stays real: what the locked response withholds is the contract.
vi.mock('../../src/services/intelligence/grader.js', () => ({
    runGraderScan: mocks.runGraderScan,
    unlockGraderScan: mocks.unlockGraderScan,
    getGraderLeads: mocks.getGraderLeads,
}));
vi.mock('../../src/services/intelligence/places.js', () => ({
    searchPlaceCandidates: mocks.searchPlaceCandidates,
}));
vi.mock('../../src/middleware/rate-limit.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/middleware/rate-limit.js')>();
    const { MemoryStore } = await import('express-rate-limit');
    return {
        ...actual,
        createRateLimiter: (opts: Parameters<typeof actual.createRateLimiter>[0]) =>
            actual.createRateLimiter({ ...opts, store: new MemoryStore() }),
    };
});

const { default: graderRoutes } = await import('../../src/routes/grader.js');

const scanResult = {
    scanId: 'scan-1',
    score: 62,
    problems: [1, 2, 3, 4, 5, 6].map((n) => ({ id: n })),
    leaderboard: [1, 2, 3, 4, 5].map((n) => ({
        name: n === 3 ? 'Bawarchi' : `Rival Kitchen ${n}`,
        rating: 4.5 - n / 10,
        reviews: 1000 - n * 100,
        position: n,
        isYou: n === 3,
        beatsYou: n < 3 ? [`Higher rating (rival ${n})`] : [],
    })),
    searches: [{ query: 'biryani', topResult: 'Paradise', yourPosition: 3 }, { query: 'mandi', topResult: 'Shah', yourPosition: 7 }],
    pillars: [{ id: 'reviews', grade: 'B', checks: [{ id: 'c1' }] }],
    likelyNew: [{ name: 'New Place' }],
};

let ipCounter = 0;
/** Fresh client IP per test so module-level limiters don't leak between tests. */
const nextIp = () => `198.51.100.${++ipCounter}`;

function app() {
    const a = express();
    a.set('trust proxy', 1);
    a.use(express.json());
    a.use('/api/grader', graderRoutes);
    return a;
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('POST /api/grader/scan', () => {
    it('400 with the existing message when name or city is missing or blank', async () => {
        for (const body of [{}, { name: 'Bawarchi' }, { name: '  ', city: 'Hyderabad' }, { name: 1, city: 'Hyderabad' }]) {
            const res = await request(app()).post('/api/grader/scan').set('X-Forwarded-For', nextIp()).send(body);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ success: false, error: 'Restaurant name and city are required.' });
        }
        expect(mocks.runGraderScan).not.toHaveBeenCalled();
    });

    it('trims and clips inputs before scanning and returns the locked teaser', async () => {
        mocks.runGraderScan.mockResolvedValue(scanResult);
        const longName = 'x'.repeat(200);
        const res = await request(app())
            .post('/api/grader/scan')
            .set('X-Forwarded-For', nextIp())
            .send({ name: `  ${longName}  `, city: ' Hyderabad ', placeId: '  ' });
        expect(res.status).toBe(200);
        expect(mocks.runGraderScan).toHaveBeenCalledWith('x'.repeat(120), 'Hyderabad', undefined);
        expect(res.body.data.problems).toHaveLength(4);
        expect(res.body.data.leaderboard).toHaveLength(5);
        expect(res.body.data.searches[1].topResult).not.toBe('Shah');
        expect(res.body.data.pillars[0].checks).toEqual([]);
        expect(res.body.data.likelyNew).toEqual([]);
    });

    it('shows the rivals ranked above you by name, and withholds the rest', async () => {
        mocks.runGraderScan.mockResolvedValue(scanResult);
        const res = await request(app()).post('/api/grader/scan').set('X-Forwarded-For', nextIp()).send({ name: 'Bawarchi', city: 'Hyderabad' });
        expect(res.status).toBe(200);
        const raw = JSON.stringify(res.body);
        // Rivals beating the restaurant are the free report: names and reasons in the clear.
        expect(raw).toContain('Rival Kitchen 1');
        expect(raw).toContain('Higher rating (rival 2)');
        // Everything else stays out of the network response, not just blurred.
        expect(raw).not.toContain('Rival Kitchen 4');
        expect(raw).not.toContain('Rival Kitchen 5');
        expect(raw).not.toContain('Shah');
        expect(raw).not.toContain('New Place');
        const board = res.body.data.leaderboard;
        expect(board.map((r: { position: number }) => r.position)).toEqual([1, 2, 3, 4, 5]);
        expect(board.find((r: { isYou: boolean }) => r.isYou).name).toBe('Bawarchi');
        expect(board[0]).toEqual(expect.objectContaining({ name: 'Rival Kitchen 1', beatsYou: ['Higher rating (rival 1)'] }));
        expect(board[3]).toEqual(expect.objectContaining({ name: '••••••', beatsYou: [], rating: 4.1, reviews: 600 }));
        expect(res.body.data.problemCount).toBe(6);
        expect(res.body.data.unlocked).toBe(false);
    });

    it('shows a search you top in the clear, since its top result is you', async () => {
        mocks.runGraderScan.mockResolvedValue({
            ...scanResult,
            searches: [...scanResult.searches, { query: 'most popular', topResult: 'Bawarchi', yourPosition: 1 }],
        });
        const res = await request(app()).post('/api/grader/scan').set('X-Forwarded-For', nextIp()).send({ name: 'Bawarchi', city: 'Hyderabad' });
        expect(res.status).toBe(200);
        const searches = res.body.data.searches;
        expect(searches[1].topResult).toBe('••••••');
        expect(searches[2]).toEqual({ query: 'most popular', topResult: 'Bawarchi', yourPosition: 1 });
    });

    it('404 with a helpful message when the listing is not found', async () => {
        mocks.runGraderScan.mockResolvedValue(null);
        const res = await request(app())
            .post('/api/grader/scan')
            .set('X-Forwarded-For', nextIp())
            .send({ name: 'Nowhere', city: 'Pune', placeId: 'abc' });
        expect(res.status).toBe(404);
        expect(res.body.error).toContain('"Nowhere"');
        expect(mocks.runGraderScan).toHaveBeenCalledWith('Nowhere', 'Pune', 'abc');
    });

    it('limits scans per client IP (port-insensitive) and emits the grader trip event', async () => {
        mocks.runGraderScan.mockResolvedValue(scanResult);
        const ip = nextIp();
        // NODE_ENV=test -> non-production budget of 100/hour.
        for (let i = 0; i < 100; i++) {
            const r = await request(app()).post('/api/grader/scan').set('X-Forwarded-For', `${ip}:${1000 + i}`).send({ name: 'A', city: 'B' });
            expect(r.status).toBe(200);
        }
        const blocked = await request(app()).post('/api/grader/scan').set('X-Forwarded-For', `${ip}:9999`).send({ name: 'A', city: 'B' });
        expect(blocked.status).toBe(429);
        expect(blocked.body).toEqual({ success: false, error: 'Too many scans from this connection — try again in an hour.' });
        expect(trackEvent).toHaveBeenCalledWith('grader_rate_limit_trip', { limitType: 'per-ip', endpoint: '/scan' });
    });
});

describe('POST /api/grader/unlock', () => {
    it('400 when scanId is missing or blank', async () => {
        for (const body of [{}, { promoCode: 'PULSE' }, { scanId: '  ' }, { scanId: 5 }]) {
            const res = await request(app()).post('/api/grader/unlock').set('X-Forwarded-For', nextIp()).send(body);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ success: false, error: 'scanId is required.' });
        }
    });

    it('unlocks with a phone alone, no promo code needed', async () => {
        mocks.unlockGraderScan.mockResolvedValue({ ok: true, result: scanResult });
        const res = await request(app())
            .post('/api/grader/unlock')
            .set('X-Forwarded-For', nextIp())
            .send({ scanId: 's', phone: '9876543210' });
        expect(res.status).toBe(200);
        expect(mocks.unlockGraderScan).toHaveBeenCalledWith('s', '', { phone: '9876543210' });
    });

    it('422 when no usable contact is given', async () => {
        const res = await request(app())
            .post('/api/grader/unlock')
            .set('X-Forwarded-For', nextIp())
            .send({ scanId: 's', promoCode: 'PULSE', email: 'not-an-email' });
        expect(res.status).toBe(422);
        expect(mocks.unlockGraderScan).not.toHaveBeenCalled();
    });

    it('unlocks with the cleaned contact details', async () => {
        mocks.unlockGraderScan.mockResolvedValue({ ok: true, result: scanResult });
        const res = await request(app())
            .post('/api/grader/unlock')
            .set('X-Forwarded-For', nextIp())
            .send({ scanId: 's', promoCode: 'PULSE', phone: ' 9876543210 ', name: ' Ravi ' });
        expect(res.status).toBe(200);
        expect(mocks.unlockGraderScan).toHaveBeenCalledWith('s', 'PULSE', { phone: '9876543210', name: 'Ravi' });
    });
});

describe('GET /api/grader/suggest', () => {
    it('returns an empty list for short queries without calling Places', async () => {
        const res = await request(app()).get('/api/grader/suggest?name=a').set('X-Forwarded-For', nextIp());
        expect(res.body).toEqual({ success: true, data: [] });
        expect(mocks.searchPlaceCandidates).not.toHaveBeenCalled();
    });
});

describe('image proxies share one budget', () => {
    it('/photo and /staticmap count against the same per-IP limit', async () => {
        const ip = nextIp();
        // Invalid refs 404 fast without network; each still counts toward the budget.
        for (let i = 0; i < 150; i++) {
            expect((await request(app()).get('/api/grader/photo?ref=bad').set('X-Forwarded-For', ip)).status).toBe(404);
            expect((await request(app()).get('/api/grader/staticmap?lat=x').set('X-Forwarded-For', ip)).status).toBe(404);
        }
        expect((await request(app()).get('/api/grader/photo?ref=bad').set('X-Forwarded-For', ip)).status).toBe(429);
    });
});

describe('GET /api/grader/leads', () => {
    const leads = [{ scanId: 's1', phone: '9876543210', restaurantName: 'Bawarchi' }];
    function leadsCollection() {
        const cursor = { sort: vi.fn().mockReturnThis(), skip: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), toArray: vi.fn(async () => leads) };
        return { countDocuments: vi.fn(async () => leads.length), find: vi.fn(() => cursor) };
    }

    it('401 without a token, and never touches the collection', async () => {
        const res = await request(app()).get('/api/grader/leads');
        expect(res.status).toBe(401);
        expect(mocks.getGraderLeads).not.toHaveBeenCalled();
    });

    it('403 for a signed-in merchant who is not an admin', async () => {
        const { accessToken } = generateTokens('u1', '+919999999999', 'r1', 'OWNER');
        const res = await request(app()).get('/api/grader/leads').set('Authorization', `Bearer ${accessToken}`);
        expect(res.status).toBe(403);
        expect(mocks.getGraderLeads).not.toHaveBeenCalled();
    });

    it('returns leads to an admin', async () => {
        mocks.getGraderLeads.mockReturnValue(leadsCollection());
        const { accessToken } = generateTokens('u2', '+919999999998', 'r2', 'ADMIN');
        const res = await request(app()).get('/api/grader/leads').set('Authorization', `Bearer ${accessToken}`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ total: 1, leads }));
    });

    it('falls back to default paging for bad skip/limit values instead of failing', async () => {
        mocks.getGraderLeads.mockReturnValue(leadsCollection());
        const { accessToken } = generateTokens('u2', '+919999999998', 'r2', 'ADMIN');
        const res = await request(app()).get('/api/grader/leads?limit=abc&skip=-5').set('Authorization', `Bearer ${accessToken}`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ skip: 0, limit: 50 }));
    });

    it('caps a very large limit', async () => {
        mocks.getGraderLeads.mockReturnValue(leadsCollection());
        const { accessToken } = generateTokens('u2', '+919999999998', 'r2', 'ADMIN');
        const res = await request(app()).get('/api/grader/leads?limit=999999').set('Authorization', `Bearer ${accessToken}`);
        expect(res.status).toBe(200);
        expect(res.body.data.limit).toBe(1000);
    });
});
