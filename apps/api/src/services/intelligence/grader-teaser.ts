/**
 * What the public grader returns before unlock. Pure, so the route and its
 * tests share one definition of what the locked response withholds.
 */

import type { GraderResult } from './grader.js';

/** Shown in place of a competitor's name or a search's top result until unlock. */
export const LOCKED_MASK = '••••••';

/**
 * The response a scan returns before unlock. Everything the page blurs is
 * withheld or masked here, so it can't be read from the network response.
 *
 * Shown in the clear (the free report): score, estimated lost sales with its
 * workings, the problem count and the first problems, pillar grades, the
 * closest rival line, the first search row, and the rivals ranked ABOVE the
 * scanned restaurant, with their names and how each one beats it.
 *
 * Withheld until unlock (phone or email): the rest of the problems, every
 * check behind each grade, rivals ranked below, the other searches' top
 * results and the likely new openings. Masked rows keep their shape
 * (positions, ratings, review counts) so the blurred layout still renders.
 */
export function toLockedTeaser(result: GraderResult): GraderResult {
    const you = result.leaderboard.find((row) => row.isYou);
    const yourPosition = you?.position ?? Number.POSITIVE_INFINITY;
    return {
        ...result,
        problems: result.problems.slice(0, 4),
        problemCount: result.problemCount ?? result.problems.length,
        leaderboard: result.leaderboard.map((row) =>
            row.isYou || row.position < yourPosition ? row : { ...row, name: LOCKED_MASK, beatsYou: [] },
        ),
        // A search you top shows your own name, so there is nothing to withhold.
        searches: result.searches.map((s, i) => (i === 0 || s.yourPosition === 1 ? s : { ...s, topResult: LOCKED_MASK })),
        pillars: result.pillars.map((p) => ({ ...p, checks: [] })),
        likelyNew: [],
        unlocked: false,
    };
}
