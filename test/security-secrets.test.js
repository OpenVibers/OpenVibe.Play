'use strict';
/**
 * The service's own secrets never leave in a response, an event or a log line (roadmap WS-R task 5, the
 * internal-secret class). Its environment holds one: its Network OAuth client secret, a sentinel here. Every
 * route the booted app has (listed from Express's router stack, and the routes that walk cannot see - the agent
 * discovery document and the sign-out wildcard - written by hand) is requested as anonymous, a signed-in person,
 * a Network admin, an app with a capability and a service with one, with real and nonsense ids, plus the
 * sign-in callback with a forged code (it posts the client secret to Network), unknown paths and every write
 * route with a broken body and with a well-formed one. No body or header may carry the sentinel, nor may the
 * database or the captured log lines.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const { ids, serviceAuth } = require('openvibe-contracts');
const appModule = require('../server/app');
let capturedApp = null;
const realCreate = appModule.createApp;
appModule.createApp = async (...a) => { const built = await realCreate(...a); capturedApp = built.app; return built; };
const { boot, check, done } = require('./helpers/boot');
const { crawlWrites, getPaths, crawl, listRoutes, expand, hiddenPaths } = require('./security-crawl');

const SECRETS = { OV_OAUTH_CLIENT_SECRET: 'sentinel-not-a-secret-oauth-client' };

/** The app's own origin: the write half sends it, or the crawl refuses to run. */
const ORIGIN = 'https://play.openvibe.network';

/** The title the app fixture owns, so the title-scoped reads really reach their handler. */
const TITLE = 'crawl-title';

(async () => {
    // The per-caller limits are the product's own; one caller is asked more here than a minute allows, so they
    // are raised for this file (the per-address limits are raised in helpers/boot.js for the same reason).
    const t = await boot({ env: { ...SECRETS, PLAY_LIMITS_MINUTE: '100000', PLAY_LIMITS_HOUR: '100000' } });
    const dev = t.network.addUser('dev');
    const staff = t.network.addUser('root', { role: 'admin' });
    const now = Math.floor(Date.now() / 1000);
    const ULID = () => ids.newId('user').slice(4);
    // An app that owns a title: its own token, with the capabilities the app-only routes ask for.
    const project = 'prj_' + ULID();
    const appToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'app:app_' + ULID(), actor_type: 'app', aud: ['openvibe.play'], cap: ['play.title.manage', 'play.player.read', 'play.result.write'], ns: [project], project_id: project, env: 'production', iat: now, exp: now + 300, jti: 'tok_' + crypto.randomBytes(8).toString('hex') }, t.network.privatePem);
    // A service with a capability of its own: it may read a player's rows, but it owns no title, so the
    // title-scoped reads answer it for that reason - not because a capability is missing.
    const serviceToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'svc:play', actor_type: 'service', aud: ['openvibe.play'], cap: ['play.player.read'], iat: now, exp: now + 300, jti: 'tok_' + crypto.randomBytes(8).toString('hex') }, t.network.privatePem);
    // Every person the matrix is asked as: a bearer token is the identity it claims to be (the helper's own
    // bearer input), not a cookie signed in as a name.
    const people = { anonymous: null, dev, staff, app: appToken, service: serviceToken };
    /** Nonsense ids: the refusal paths are covered too, not only the authorized ones. */
    const nonsense = ['nope', "'\"<x>", 'x'.repeat(300)];
    /** The read ids: the title the app owns, a person's subject, a board, a slot and a guest. */
    const values = (name) => (name === 'title' ? [TITLE, 'nope']
        : name === 'subject' ? [dev.subject, staff.subject].concat(nonsense)
        : name === 'player' ? [dev.subject, 'nope']
        : name === 'guest' ? ['guest:crawlrun']
        : name === 'board' ? ['main', 'nope']
        : name === 'slot' ? ['slot1', 'nope']
        : ['x', 'nope']);
    /** The write ids: one real id per parameter, so the matrix is every write route and path once. */
    const writeValues = (name) => (name === 'title' ? [TITLE]
        : name === 'subject' ? [dev.subject]
        : name === 'player' ? [dev.subject]
        : name === 'guest' ? ['guest:crawlrun']
        : name === 'board' ? ['main']
        : name === 'slot' ? ['slot1']
        : ['x']);
    /** A body the parser refuses, and one the route itself has to answer. */
    const bodies = [
        '{"broken": ',
        JSON.stringify({
            name: 'Crawl title', ref: 'crawl-run', board: 'main',
            entries: [{ player: 'guest:crawlrun', name: 'Crawl', score: 10 }],
            player: 'guest:crawlrun', person: dev.subject, achievements: ['first'],
            data: { note: 'crawl' }, version: 1,
        }),
    ];

    await check('the fixtures are real (the title the app owns, a person with a subject)', async () => {
        const defined = await t.get('/api/v1/titles/' + TITLE, { method: 'PUT', bearer: appToken, json: { name: 'Crawl title', achievements: [{ id: 'first', name: 'First' }], boards: [{ id: 'main', name: 'Main', kind: 'best' }] }, headers: { origin: ORIGIN } });
        assert.strictEqual(defined.status, 201, defined.text);
        const title = await t.get('/api/v1/titles/' + TITLE);
        assert.strictEqual(title.status, 200, title.text);
        const person = await t.get('/api/v1/people/' + dev.subject + '/achievements');
        assert.strictEqual(person.status, 200, person.text);
        const owned = await t.get('/api/v1/titles/' + TITLE + '/players/' + dev.subject + '/achievements', { bearer: appToken });
        assert.strictEqual(owned.status, 200, owned.text);
    });

    await check('every GET route, as five people, with real and nonsense ids: no sentinel', async () => {
        const query = 'q=x&code=forged&state=forged&next=%2F';
        const extra = ['/api/health', '/api/ready', '/metrics', '/release.json', '/auth/callback?code=forged&state=forged', '/callback?code=forged&state=forged', '/api/nope', '/nope', '/.env', '/api/%'];
        const paths = getPaths(capturedApp, values, { query, extra });
        // The list is checked against the walk plus the hand-written inventory plus the probes, not against the
        // walker's own list: the walk drops the routes it cannot see, and a count that repeats the omission
        // proves nothing.
        const expected = new Set();
        for (const r of listRoutes(capturedApp)) {
            if (!r.methods.includes('get') && !r.methods.includes('_all')) continue;
            for (const p of expand(r.path, values)) { expected.add(p); expected.add(p + '?' + query); }
        }
        for (const p of hiddenPaths(values).get) expected.add(p);   // the inventory is asked as it is written
        for (const p of extra) expected.add(p);
        assert.deepStrictEqual(new Set(paths), expected, 'every route is in the list (the walk, the hand-written inventory and the probes)');
        const r = await crawl(t, paths, people, () => SECRETS);
        const matrix = paths.length * Object.keys(people).length;
        assert.equal(r.asked, matrix, "every path was asked as every person (" + r.asked + " of " + matrix + ")");
        assert.equal(r.answered, matrix, "every request got a response that could be read (" + r.answered + " of " + matrix + ")");
        assert.deepStrictEqual(r.missed, [], "every request reached the app and its answer could be read: " + r.missed.join(", "));
        assert.deepStrictEqual(r.outcomes, { read: r.asked }, 'every answer could be read');
        process.stdout.write("  " + matrix + " requests: " + paths.length + " paths as " + Object.keys(people).length + " people\n");
        assert.ok(r.answered >= paths.length * 2, r.answered + " answers");
        assert.deepStrictEqual(r.found, []);
    });

    await check('every write route with a broken body and with a well-formed one, as every person: no sentinel', async () => {
        const r = await crawlWrites(t, capturedApp, writeValues, people, SECRETS, { bodies, origin: ORIGIN });
        // The matrix is counted against the walk plus the hand-written inventory, as every person and with every
        // body: the write half used to repeat the walk's own omissions.
        const walked = listRoutes(capturedApp).filter((r2) => r2.methods.some((m) => ['post', 'put', 'patch', 'delete'].includes(m))).reduce((n, r2) => n + expand(r2.path, writeValues).length, 0);
        const hidden = hiddenPaths(writeValues).write.length;
        assert.equal(r.expected, (walked + hidden) * Object.keys(people).length * bodies.length, "every write route and path is in the matrix (the walk's " + walked + " and the hand-written " + hidden + ", as every person, with every body)");
        assert.equal(r.asked, r.expected, "every write route and path was asked as every person (" + r.asked + " of " + r.expected + ")");
        assert.equal(r.answered, r.expected, "every write request got a response that could be read (" + r.answered + " of " + r.expected + ")");
        assert.deepStrictEqual(r.missed, [], "every write request reached the app and its answer could be read: " + r.missed.join(", "));
        assert.deepStrictEqual(r.outcomes, { read: r.asked, refused: 0, timeout: 0, unreadable: 0 }, 'every write request was answered and its body read');
        process.stdout.write("  " + r.asked + " write requests: " + (walked + hidden) + " write routes and paths as " + Object.keys(people).length + " people with " + bodies.length + " bodies\n");
        assert.deepStrictEqual(r.found, []);
    });

    await check("a well-formed write reaches the route's own authorization, not the parser or the guard", async () => {
        // The app that owns the title: its write reaches the handler and is really recorded.
        let res = await t.get('/api/v1/titles/' + TITLE + '/scores', { method: 'POST', bearer: appToken, json: { board: 'main', ref: 'crawl-check-run', entries: [{ player: 'guest:crawlrun', name: 'Crawl', score: 10 }] }, headers: { origin: ORIGIN } });
        assert.strictEqual(res.status, 200, res.text);
        assert.strictEqual(res.json().recorded, 1, 'the score was really recorded');
        // A person without the app identity gets the guard's answer, not the handler's.
        res = await t.get('/api/v1/titles/' + TITLE + '/scores', { method: 'POST', as: dev, json: { board: 'main' }, headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
        assert.strictEqual(res.status, 403, res.text);
        assert.strictEqual(res.json().code, 'play.title_principal_required', "a person does not write a title's scores");
        // And a broken body stops at the parser, which is a different answer from the handler's.
        res = await t.get('/api/v1/titles/' + TITLE + '/scores', { method: 'POST', bearer: appToken, body: '{"broken": ', headers: { 'content-type': 'application/json', origin: ORIGIN } });
        assert.strictEqual(res.status, 400, res.text);
        assert.strictEqual(res.json().code, 'request.malformed_json', 'the parser refused the broken body');
    });

    await check('a sign-in really exchanges its code, and a sign-out really takes the session away', async () => {
        // The client secret the Network accepts: the sentinel above would make the exchange fail, and this
        // check is about the flow, not about the secret.
        const s = await boot({ env: { OV_OAUTH_CLIENT_SECRET: 'play-secret' } });
        try {
            const person = s.network.addUser('dev');
            const login = await s.get('/auth/login', { headers: { accept: 'text/html' } });
            assert.strictEqual(login.status, 302, login.text);
            const url = new URL(login.headers.get('location'));
            const code = s.network.issueCode(person, url.searchParams.get('code_challenge'));
            const cookie = (login.headers.getSetCookie ? login.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
            const back = await s.get('/auth/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(url.searchParams.get('state')), { cookie });
            assert.strictEqual(back.status, 302, back.text);
            const grants = s.network.tokenRequests.filter((x) => x.grant_type === 'authorization_code');
            assert.strictEqual(grants.length, 1, 'the code really was exchanged');
            const setCookies = back.headers.getSetCookie ? back.headers.getSetCookie() : [];
            const session = setCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('ov_token='));
            assert.ok(session && session.length > 'ov_token='.length, 'the session cookie is set');
            const me = await s.get('/api/v1/me/achievements', { cookie: session });
            assert.strictEqual(me.status, 200, me.text);
            // The sign-out really takes the session away: the answer tells the browser to drop it.
            const out = await s.get('/auth/logout', { method: 'POST', cookie: session, headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
            assert.strictEqual(out.status, 303, out.text);
            const cleared = (out.headers.getSetCookie ? out.headers.getSetCookie() : []).filter((c) => c.startsWith('ov_token='));
            assert.strictEqual(cleared.length, 1, 'the session cookie is cleared');
            assert.ok(/Expires=Thu, 01 Jan 1970/.test(cleared[0]), 'and it is expired, not only empty');
        } finally { await s.close(); }
    });

    await check('the database and the captured log lines carry no sentinel', async () => {
        const text = await t.dbDump() + t.logs();
        for (const [k, v] of Object.entries(SECRETS)) assert.ok(!text.includes(v), k + ' in the database or the logs');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
