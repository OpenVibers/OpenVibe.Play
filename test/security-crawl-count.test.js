'use strict';
/**
 * The crawler behind the security suite counts the requests it made, and the test that uses it says that every
 * path was asked as every person and that every request got an answer that could be read. This file proves
 * the second half on its own: a request that never reached the app (a transport failure) is not coverage, so a
 * broken socket cannot pass the security suite as if the app had answered. The matrix is the app's own routes
 * plus the hand-written inventory (the routes the walk cannot see), so the count cannot repeat an omission.
 *
 *   node test/security-crawl-count.test.js
 */
const assert = require('assert');
const { check, done } = require('./helpers/boot');
const { crawlWrites, HIDDEN } = require('./security-crawl');

/** A booted app with one route that has a parameter: the crawler needs its router stack. */
const APP = {
    _router: {
        stack: [
            { route: { path: '/thing/:id', methods: { get: true, post: true } } },
        ],
    },
};

/** The app's own origin: the write half sends it, or the crawl refuses to run. */
const ORIGIN = 'https://play.openvibe.network';

/** The matrix: the app's own write route and the hand-written inventory, as two people, with one body. */
const MATRIX = (1 + ((HIDDEN && HIDDEN.write) || []).length) * 2;

(async () => {
    await check('a write request that never reached the app is not coverage', async () => {
        const asked = [];
        const t = {
            get: async (path) => { asked.push(path); throw new Error('the socket died before the answer'); },
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.ok(HIDDEN && HIDDEN.write, 'the crawler carries the hand-written inventory of the routes the walk cannot see');
        assert.equal(r.expected, MATRIX, 'the write route and path of the app and the inventory, as two people');
        assert.equal(r.asked, MATRIX, 'every request was asked');
        assert.equal(r.answered, 0, 'none of them got an answer');
        assert.equal(r.missed.length, MATRIX, 'every one of them is listed as missed');
        assert.equal(r.outcomes.refused, MATRIX, 'and every one of them is counted as refused');
    });

    await check('a write request that got an answer is coverage', async () => {
        const t = {
            get: async () => ({ status: 200, text: 'ok', headers: {}, how: 'read' }),
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.equal(r.answered, r.expected, 'every request got an answer');
        assert.deepStrictEqual(r.missed, [], 'none of them is missed');
        assert.deepStrictEqual(r.outcomes, { read: r.asked, refused: 0, timeout: 0, unreadable: 0 }, 'every answer could be read');
    });

    await check('the four outcomes are told apart', async () => {
        const ask = async (how) => {
            const t = { get: async () => { throw Object.assign(new Error('the request ended'), how ? { how } : {}); } };
            return await crawlWrites(t, APP, () => ['x'], { anonymous: null }, {}, { origin: ORIGIN });
        };
        const refused = await ask('refused');
        assert.equal(refused.outcomes.refused, refused.asked, 'a refused write is counted as refused');
        const timeout = await ask('timeout');
        assert.equal(timeout.outcomes.timeout, timeout.asked, 'a write that ran out of time is counted as a timeout');
        assert.equal(timeout.outcomes.refused, 0, 'and not as a refusal');
        const unreadable = await ask('unreadable');
        assert.equal(unreadable.outcomes.unreadable, unreadable.asked, 'an answer nobody could read is counted as unreadable');
        assert.equal(unreadable.answered, 0, 'and it is not coverage');
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
