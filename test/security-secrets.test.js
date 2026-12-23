'use strict';
/**
 * The service's own secrets never leave in a response, an event or a log line (roadmap WS-R task 5, the
 * internal-secret class), and a player's cloud save reaches only the title that owns it. The walk is the
 * shared one (openvibe-sdk/testing crawlRoutes): every mounted route x method of the booted app, as anonymous,
 * a signed-in person, a Network admin, the app that owns a title and a service with a capability, with real
 * and nonsense ids. It runs twice: once with a well-formed write body and no query, once with a broken write
 * body and a forged sign-in query. This file gives it the app, the people, the ids and the planted secrets;
 * the paths the walk cannot see (a middleware answers them) are asked by hand.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const { ids, serviceAuth } = require('openvibe-contracts');
const { crawlRoutes } = require('openvibe-sdk/testing');
const appModule = require('../server/app');
let capturedApp = null;
const realCreate = appModule.createApp;
appModule.createApp = async (...a) => { const built = await realCreate(...a); capturedApp = built.app; return built; };
const { boot, check, done } = require('./helpers/boot');

const OAUTH = 'sentinel-not-a-secret-oauth-client';
const SAVE = 'sentinel-save-of-the-dev-' + crypto.randomBytes(6).toString('hex');
/** The app's own origin: a write sends it, as a browser on this site would. */
const ORIGIN = 'https://play.openvibe.network';
const TITLE = 'crawl-title';
const SAVE_PATH = (subject) => `/api/v1/titles/${TITLE}/players/${encodeURIComponent(subject)}/saves/slot1`;

(async () => {
    const t = await boot({ env: { OV_OAUTH_CLIENT_SECRET: OAUTH, PLAY_LIMITS_MINUTE: '100000', PLAY_LIMITS_HOUR: '100000' } });
    const dev = t.network.addUser('dev');
    const staff = t.network.addUser('root', { role: 'admin' });
    const now = Math.floor(Date.now() / 1000);
    const ULID = () => ids.newId('user').slice(4);
    const jti = () => 'tok_' + crypto.randomBytes(8).toString('hex');
    const project = 'prj_' + ULID();
    const appToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'app:app_' + ULID(), actor_type: 'app', aud: ['openvibe.play'], cap: ['play.title.manage', 'play.player.read', 'play.result.write'], ns: [project], project_id: project, env: 'production', iat: now, exp: now + 600, jti: jti() }, t.network.privatePem);
    // A service that may read players but owns no title: the title-scoped reads refuse it for that reason.
    const serviceToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'svc:play', actor_type: 'service', aud: ['openvibe.play'], cap: ['play.player.read'], iat: now, exp: now + 600, jti: jti() }, t.network.privatePem);
    // Each person its own address: the /auth limit (60 per 15 minutes per address) is not what is read here.
    const as = (n, o) => ({ ...o, headers: { 'x-forwarded-for': `10.0.0.${n}` } });
    const identities = { anonymous: as(1, {}), dev: as(2, { cookie: t.signIn(dev) }), staff: as(3, { cookie: t.signIn(staff) }), app: as(4, { token: appToken }), service: as(5, { token: serviceToken }) };
    const nonsense = ['nope', "'\"<x>", 'x'.repeat(300)];
    const params = { title: [TITLE, 'nope'], subject: [dev.subject, staff.subject, ...nonsense], player: [dev.subject, 'nope'], guest: ['guest:crawlrun'], board: ['main', 'nope'], slot: ['slot1', 'nope'] };
    // Every person is checked for both: the only cell that may carry the save is the owning app reading it.
    const secrets = { OV_OAUTH_CLIENT_SECRET: OAUTH, save: SAVE };
    const plant = async () => {
        const res = await t.get(SAVE_PATH(dev.subject), { method: 'PUT', bearer: appToken, json: { data: { note: SAVE } } });
        assert.strictEqual(res.status, 200, res.text);
    };
    const leaksOf = (report) => report.cells.filter((c) => c.leaks.length).map((c) => `${c.identity} ${c.method} ${c.path}: ${c.leaks.join(',')}`);
    const cell = (report, who, method, path) => report.cells.find((c) => c.identity === who && c.method === method && c.path === path);

    await check('the fixtures are real (a title the app owns, a save planted for a person)', async () => {
        const res = await t.get('/api/v1/titles/' + TITLE, { method: 'PUT', bearer: appToken, json: { name: 'Crawl title', achievements: [{ id: 'first', name: 'First' }], boards: [{ id: 'main', name: 'Main', kind: 'best' }] } });
        assert.strictEqual(res.status, 201, res.text);
        await plant();
    });

    const body = { name: 'Crawl title', ref: 'crawl-run', board: 'main', entries: [{ player: 'guest:crawlrun', name: 'Crawl', score: 10 }], player: 'guest:crawlrun', person: dev.subject, achievements: ['first'], data: { note: 'crawl' }, version: 1 };
    const passes = [
        ['a well-formed write body, no query', { body }],
        ['a broken write body, a forged sign-in query', { body: '{"broken": ', headers: { 'content-type': 'application/json' } }, 'q=x&code=forged&state=forged&next=%2F'],
    ];
    const ownerSaw = [];
    for (const [name, writes, query] of passes) {
        await check(`every route x method as five people, ${name}: no secret but the owner's own save`, async () => {
            await plant();
            const report = await crawlRoutes(capturedApp, { identities, fixtures: { params, query }, secrets, writes: { origin: ORIGIN, ...writes } });
            report.assert();   // every cell was really asked; a route with a parameter this file has no ids for fails here
            const notRead = report.cells.filter((c) => c.outcome !== 'answered').map((c) => `${c.identity} ${c.method} ${c.path}: ${c.outcome}`);
            assert.deepStrictEqual(notRead, [], 'every answer was read');
            const limited = report.cells.filter((c) => c.status === 429).map((c) => `${c.identity} ${c.method} ${c.path}`);
            assert.deepStrictEqual(limited, [], 'no route was hidden behind a rate limit');
            const crashed = report.cells.filter((c) => c.status === 500).map((c) => `${c.identity} ${c.method} ${c.path}`);
            assert.deepStrictEqual(crashed, [], 'no route failed instead of answering');
            // The owner's read of the save is allowed (and proves the planted save is found); in the first pass
            // the person's own DELETE /me/saves comes before it in the router, so the save may already be gone.
            const owner = `app GET ${SAVE_PATH(dev.subject)}${query ? '?' + query : ''}: save`;
            assert.deepStrictEqual(leaksOf(report).filter((l) => l !== owner), []);
            if (leaksOf(report).includes(owner)) ownerSaw.push(name);
            process.stdout.write(`  ${report.cells.length} cells: ${report.routes.length} routes as ${report.identities.length} people\n`);
            // A well-formed write reached the handler; a broken one stopped at the parser.
            const scores = cell(report, 'app', 'POST', `/api/v1/titles/${TITLE}/scores${query ? '?' + query : ''}`);
            assert.strictEqual(scores.status, query ? 400 : 200, JSON.stringify(scores));
        });
    }

    await check('the walk is wired to this site: it found the planted save where the owner reads it', async () => {
        assert.ok(ownerSaw.length > 0, 'no pass saw the owner read the planted save: the ids or the secrets are not reaching the walk');
    });

    await check('the paths a middleware answers, and unknown ones, as five people: no secret', async () => {
        const found = [];
        for (const p of ['/.well-known/agent.json', '/callback?code=forged&state=forged', '/api/nope', '/nope', '/.env', '/api/%']) {
            for (const [who, id] of Object.entries(identities)) {
                const res = await t.get(p, { cookie: id.cookie, bearer: id.token, headers: id.headers });
                const text = res.text + [...res.headers.entries()].join('\n');
                for (const [k, v] of Object.entries(secrets)) if (text.includes(v)) found.push(`${who} ${p}: ${k}`);
                if (p.startsWith('/.well-known')) assert.strictEqual(res.status, 200, res.text);
            }
        }
        assert.deepStrictEqual(found, []);
    });

    await check('the database and the captured log lines carry no sentinel', async () => {
        const text = await t.dbDump() + t.logs();
        assert.ok(!text.includes(OAUTH), 'OV_OAUTH_CLIENT_SECRET in the database or the logs');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
