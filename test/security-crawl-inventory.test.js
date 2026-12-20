'use strict';
/**
 * The routes the router-stack walk cannot see, written by hand: the agent discovery document (the app
 * answers it from a middleware that hands the request to another app, so no route is registered for it)
 * and the sign-out wildcard's other write methods (a route registered for every method shows up as one
 * path with the method `_all`, and the write matrix reads only post/put/patch/delete, so it dropped half
 * of it). This file asserts the inventory on its own, with a list of its own: every path in it is really
 * served by the app, the walk really does not see it, and the crawler's own path lists do.
 *
 *   node test/security-crawl-inventory.test.js
 */
const assert = require('assert');
const appModule = require('../server/app');
let capturedApp = null;
const realCreate = appModule.createApp;
appModule.createApp = async (...a) => { const built = await realCreate(...a); capturedApp = built.app; return built; };
const { boot, check, done } = require('./helpers/boot');
const { expand, getPaths, writePaths, listRoutes, mountPath, HIDDEN } = require('./security-crawl');
const { openapi } = require('openvibe-contracts');

/** The routes the walk cannot see, written by hand here: this list is the check. */
const GET_ROUTES = [
    '/.well-known/agent.json',
];
const WRITE_ROUTES = [
    { method: 'put', path: '/auth/logout' },
    { method: 'patch', path: '/auth/logout' },
    { method: 'delete', path: '/auth/logout' },
];

/** The app's own origin: a write is the request a browser makes. */
const ORIGIN = 'https://play.openvibe.network';

/** The answer as JSON, when it is JSON. */
const jsonOf = (res) => { try { return res.json(); } catch { return null; } };

(async () => {
    const t = await boot();
    try {
        const values = () => ['play-id'];

        await check('the hand-written routes are served, and the walk cannot see them', async () => {
            // The crawler carries the same list: the two do not drift.
            assert.deepStrictEqual(HIDDEN && HIDDEN.get, GET_ROUTES, 'the crawler carries the same GET list');
            assert.deepStrictEqual(HIDDEN && HIDDEN.write, WRITE_ROUTES, 'and the same write list');

            // The crawl asks every one of them: the walk cannot see them, so the inventory is what asks.
            const getList = getPaths(capturedApp, values);
            for (const r of GET_ROUTES) for (const p of expand(r, values)) assert.ok(getList.includes(p), 'the crawl asks ' + p);
            const writeList = writePaths(capturedApp, values);
            for (const r of WRITE_ROUTES) for (const p of expand(r.path, values)) {
                assert.ok(writeList.some((w) => w.method === r.method && w.path === p), 'the crawl asks ' + r.method + ' ' + p);
            }

            // The walk really does not see them: that is why they are written by hand. The sign-out wildcard is
            // the one the walk sees partly - it knows the path, not the other methods it answers.
            const walked = new Set();
            for (const r of listRoutes(capturedApp)) for (const m of r.methods) walked.add(m + ' ' + r.path);
            for (const r of GET_ROUTES) assert.ok(!walked.has('get ' + r) && !walked.has('_all ' + r), 'the walk does not see ' + r);
            for (const r of WRITE_ROUTES) assert.ok(!walked.has(r.method + ' ' + r.path), 'the walk does not see ' + r.method + ' ' + r.path);

            // Every one of them is really served: the app answers it, and the answer is not its 404.
            for (const r of GET_ROUTES) for (const p of expand(r, values)) {
                const res = await t.get(p);
                assert.ok(res.status, p + ' got no answer');
                assert.equal(res.how, 'read', p + ' got an answer that could be read');
                assert.ok(!/Not found/.test(res.text), p + ' is a miss');
                assert.equal((jsonOf(res) || {}).site, 'play.openvibe.network', p + ' is the agent document');
            }
            for (const r of WRITE_ROUTES) for (const p of expand(r.path, values)) {
                const res = await t.get(p, { method: r.method.toUpperCase(), headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
                assert.ok(res.status, r.method + ' ' + p + ' got no answer');
                assert.notStrictEqual(res.status, 404, r.method + ' ' + p + ' is a miss');
            }
        });

        await check('the routes the contract names are in the walk, and no mounted router is skipped', async () => {
            // The contract is an inventory of its own: every path it names is really a route of the app, and
            // the walk must see it - otherwise the walk and the count would share the same blind spot.
            const doc = openapi.document('play');
            assert.ok(doc && doc.paths, 'the contract names the public API');
            const walked = listRoutes(capturedApp);
            for (const [p, item] of Object.entries(doc.paths)) {
                const template = p.replace(/\{([^}]+)\}/g, ':$1');
                // Express keeps one route per method, so a path with three methods is three routes: the
                // walk must know all of them.
                const routes = walked.filter((r) => r.path === template);
                assert.ok(routes.length, 'the walk sees the contract path ' + template);
                const methods = new Set(routes.flatMap((r) => r.methods));
                for (const m of Object.keys(item)) {
                    if (!['get', 'post', 'put', 'patch', 'delete'].includes(m)) continue;
                    assert.ok(methods.has(m) || methods.has('_all'), 'the walk sees ' + m.toUpperCase() + ' ' + template);
                }
            }

            // And no router behind a mount is skipped: a router the walk cannot name is a route the crawl
            // never asks, which is the omission this file exists to close.
            let skipped = 0;
            const stack = (layers) => {
                for (const layer of layers) {
                    if (layer.route) continue;
                    if (layer.handle && Array.isArray(layer.handle.stack)) {
                        if (mountPath(layer) === null) { skipped++; continue; }
                        stack(layer.handle.stack);
                    }
                }
            };
            stack(capturedApp._router.stack);
            assert.equal(skipped, 0, 'no mounted router is skipped');
        });

        process.stdout.write('  security-crawl-inventory: ' + GET_ROUTES.length + ' GET route and ' + WRITE_ROUTES.length + ' write routes are served, and the walk cannot see them\n');
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
