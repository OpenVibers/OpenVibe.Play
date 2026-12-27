'use strict';
/**
 * The service's own secrets never leave in a response, an event or a log line (roadmap WS-R task 5, the
 * internal-secret class), and a player's cloud save reaches only the title that owns it. The walk is the
 * shared one (openvibe-sdk/testing crawlRoutes): every mounted route x method of the booted app, as anonymous,
 * a signed-in person, a Network admin, the app that owns a title, a service with a capability and a person
 * who signed in through a real code exchange (an access and a refresh cookie), with real and nonsense ids. It
 * runs twice: once with a well-formed write body and no query, once with a broken write body and a forged
 * sign-in query. This file gives it the app, the people, the ids and the planted secrets, and checks what it
 * reports against an inventory written here by hand (the routes, and who gets what on the cloud-save routes),
 * so a probe that disappears fails. The paths the walk cannot see (a middleware answers them, OPTIONS
 * preflights among them) are asked by hand.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const { ids, serviceAuth } = require('openvibe-contracts');
const { crawlRoutes } = require('openvibe-sdk/testing');

// Sign-out revokes the refresh token without waiting (server/auth/sso.js): the test waits for those calls
// itself, and reads which token each carried, instead of racing them.
const revocations = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
    const sent = realFetch(url, init);
    if (String(url).endsWith('/oauth/revoke')) {
        let token = null;
        try { token = JSON.parse(init.body).token; } catch { /* not JSON: counted, token unknown */ }
        revocations.push({ token, done: sent.then(() => true, () => false) });
    }
    return sent;
};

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
/**
 * One slot per route, so no route's write removes what another route is checked against: the title reads
 * slot1 and then deletes it (the walk asks GET before DELETE), the person deletes their own slot-me, and the
 * title's PUT writes slot-put. Each route also gets the nonsense slot.
 */
const SLOT = { read: 'slot1', put: 'slot-put', me: 'slot-me' };
const SAVE_PATH = (subject, slot = SLOT.read) => `/api/v1/titles/${TITLE}/players/${encodeURIComponent(subject)}/saves/${slot}`;
const IDENTITIES = ['anonymous', 'dev', 'staff', 'app', 'service', 'session'];

/**
 * Every route x method this app mounts, written from the code (server/app.js, server/http/*.js,
 * server/auth/sso.js, openvibe-sdk/sso's router, openvibe-shared's legal, release and metrics), not from the
 * walk: the walk's inventory must be exactly this.
 */
const ALL = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const EXPECTED_ROUTES = [
    'GET /openapi.json',
    'POST /internal/events',
    'GET /api/health',
    'GET /release.json', 'POST /release-metrics',
    'GET /metrics',
    'GET /api/ready',
    // Play's own /auth surface (server/auth/sso.js), then the SDK's router.
    'GET /auth/me', 'GET /auth/navbar-token',
    ...ALL.map((m) => `${m} /auth/logout`),
    'GET /auth/login', 'GET /auth/callback', 'POST /auth/fedcm', 'POST /auth/refresh',
    'POST /auth/passkey/options', 'POST /auth/passkey/verify', 'GET /auth/health', 'POST /auth/handoff',
    ...['/terms', '/privacy', '/dmca', '/refunds', '/contact', '/how-it-works', '/stats'].map((p) => `GET ${p}`),
    // The API (server/http/api.js).
    'GET /api/v1/ping', 'GET /api/v1/titles', 'GET /api/v1/titles/:title', 'GET /api/v1/titles/:title/boards/:board',
    'GET /api/v1/achievements/feed', 'GET /api/v1/people/:subject/achievements', 'GET /api/v1/me/achievements',
    'GET /api/v1/me/saves', 'DELETE /api/v1/me/saves/:title/:slot',
    'PUT /api/v1/titles/:title', 'DELETE /api/v1/titles/:title',
    'POST /api/v1/titles/:title/scores', 'POST /api/v1/titles/:title/unlocks', 'POST /api/v1/titles/:title/players/:guest/adopt',
    'GET /api/v1/titles/:title/players/:player/achievements',
    'GET /api/v1/titles/:title/players/:player/saves',
    'GET /api/v1/titles/:title/players/:player/saves/:slot', 'PUT /api/v1/titles/:title/players/:player/saves/:slot',
    'DELETE /api/v1/titles/:title/players/:player/saves/:slot',
    // Crawl files (server/http/discovery.js) and the moved pages (server/http/moved.js).
    'GET /robots.txt', 'GET /sitemap.xml', 'GET /llms-full.txt', 'GET /llms.txt',
    'GET /', 'GET /achievements', 'GET /me', 'GET /leaderboards', 'GET /developers', 'GET /docs', 'GET /updates',
    'GET /t/:title', 'GET /t/:title/b/:board',
];

/** Who gets what on the cloud-save routes, from server/http/principal.js, api.js and play/store.js. */
function expectedSaveStatus({ who, method, route, title, player, slot, dev, broken }) {
    if (broken && method !== 'GET') return 400;                         // a broken body stops at the parser, before anyone is asked
    if (route.startsWith('/api/v1/me/saves')) {
        if (!['dev', 'staff', 'session'].includes(who)) return 401;     // a person's own: an app or a service is nobody here
        if (method === 'GET') return 200;
        return who === 'dev' && title === TITLE && slot === SLOT.me ? 204 : 404;   // only the dev has slot-me
    }
    if (who === 'anonymous') return 401;
    if (['dev', 'staff', 'session'].includes(who)) return 403;          // a person is never a title's principal
    if (who === 'service') return method === 'GET' ? 404 : 403;          // reads: another principal's title is not found; writes: no play.result.write
    // The owning app.
    if (title !== TITLE) return 404;
    if (player !== dev) return 400;                                     // 'nope' is not a player id
    if (!route.endsWith('/:slot')) return 200;                          // the list
    if (method === 'GET') return slot === SLOT.read ? 200 : 404;
    if (method === 'PUT') return 200;                                   // version 0: a new slot
    return slot === SLOT.read ? 204 : 404;                              // slot1 was planted, and the title's GET just read it
}

(async () => {
    const t = await boot({ env: { OV_OAUTH_CLIENT_SECRET: OAUTH, PLAY_LIMITS_MINUTE: '100000', PLAY_LIMITS_HOUR: '100000' }, network: { clientSecret: OAUTH } });
    const dev = t.network.addUser('dev');
    const staff = t.network.addUser('root', { role: 'admin' });
    const kim = t.network.addUser('kim');
    const now = Math.floor(Date.now() / 1000);
    const ULID = () => ids.newId('user').slice(4);
    const jti = () => 'tok_' + crypto.randomBytes(8).toString('hex');
    const project = 'prj_' + ULID();
    const appToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'app:app_' + ULID(), actor_type: 'app', aud: ['openvibe.play'], cap: ['play.title.manage', 'play.player.read', 'play.result.write'], ns: [project], project_id: project, env: 'production', iat: now, exp: now + 600, jti: jti() }, t.network.privatePem);
    // A service that may read players but owns no title: the title-scoped reads refuse it for that reason.
    const serviceToken = serviceAuth.signServiceToken({ iss: t.network.url, sub: 'svc:play', actor_type: 'service', aud: ['openvibe.play'], cap: ['play.player.read'], iat: now, exp: now + 600, jti: jti() }, t.network.privatePem);
    const cookieHeader = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const textOf = (res) => res.text + [...res.headers.entries()].join('\n') + res.headers.getSetCookie().join('\n');

    // A real sign-in (test/auth-ops.test.js): the code exchange with this site's client secret, which leaves
    // an access and a refresh cookie. The response must carry neither the client secret nor a save.
    let session = null;
    let refreshToken = null;
    await check('a real code exchange signs kim in, and its answer carries no secret', async () => {
        const login = await t.get('/auth/login?next=/updates');
        assert.strictEqual(login.status, 302, login.text);
        const loc = new URL(login.headers.get('location'));
        const code = t.network.issueCode(kim, loc.searchParams.get('code_challenge'));
        const r = await t.get(`/auth/callback?code=${code}&state=${loc.searchParams.get('state')}`, { cookie: cookieHeader(login) });
        assert.strictEqual(r.status, 302, 'the exchange succeeded');
        assert.strictEqual(r.headers.get('location'), '/updates');
        const set = r.headers.getSetCookie();
        const at = (set.find((c) => /^ov_token=[^;]+/.test(c)) || '').match(/^ov_token=([^;]+)/);
        const rt = (set.find((c) => /^ov_refresh=[^;]+/.test(c)) || '').match(/^ov_refresh=([^;]+)/);
        assert.ok(at && rt, 'an access and a refresh cookie were set');
        refreshToken = rt[1];
        session = `ov_token=${at[1]}; ov_refresh=${rt[1]}`;
        assert.ok(t.network.tokenRequests.some((q) => q.grant_type === 'authorization_code' && q.client_id === 'play'), 'the code went to the Network token endpoint');
        for (const text of [textOf(login), textOf(r)]) {
            assert.ok(!text.includes(OAUTH), 'the client secret is in the sign-in answer');
            assert.ok(!text.includes(SAVE), 'a save is in the sign-in answer');
        }
    });
    if (!session) { await t.close(); return done(); }

    // Each person its own address: the /auth limit (60 per 15 minutes per address) is not what is read here.
    const as = (n, o) => ({ ...o, headers: { 'x-forwarded-for': `10.0.0.${n}` } });
    const identities = { anonymous: as(1, {}), dev: as(2, { cookie: t.signIn(dev) }), staff: as(3, { cookie: t.signIn(staff) }), app: as(4, { token: appToken }), service: as(5, { token: serviceToken }), session: as(6, { cookie: session }) };
    assert.deepStrictEqual(Object.keys(identities), IDENTITIES);
    const nonsense = ['nope', "'\"<x>", 'x'.repeat(300)];
    const base = { title: [TITLE, 'nope'], subject: [dev.subject, staff.subject, ...nonsense], player: [dev.subject, 'nope'], guest: ['guest:crawlrun'], board: ['main', 'nope'] };
    const slotFor = (route) => (route.path.startsWith('/api/v1/me/') ? SLOT.me : route.method === 'PUT' ? SLOT.put : SLOT.read);
    const params = (name, route) => (name === 'slot' ? [slotFor(route), 'nope'] : base[name]);
    // Every person is checked for these: the only cell that may carry the save is the owning app reading it.
    // The session's refresh token is httpOnly: no answer's body may ever carry it.
    const secrets = { OV_OAUTH_CLIENT_SECRET: OAUTH, save: SAVE, refresh_token: refreshToken };
    const plant = async () => {
        for (const slot of [SLOT.read, SLOT.me]) {
            const res = await t.get(SAVE_PATH(dev.subject, slot), { method: 'PUT', bearer: appToken, json: { data: { note: SAVE } } });
            assert.strictEqual(res.status, 200, res.text);
        }
        for (const slot of [SLOT.put, 'nope']) await t.get(SAVE_PATH(dev.subject, slot), { method: 'DELETE', bearer: appToken });
    };
    const ownerRead = (data) => assert.strictEqual(data.note, SAVE);
    const leaksOf = (report) => report.cells.filter((c) => c.leaks.length).map((c) => `${c.identity} ${c.method} ${c.path}: ${c.leaks.join(',')}`);
    const cell = (report, who, method, path) => {
        const found = report.cells.find((c) => c.identity === who && c.method === method && c.path === path);
        assert.ok(found, `the walk did not ask ${who} ${method} ${path}`);
        return found;
    };
    const fill = (template, values) => template.replace(/:(\w+)/g, (_m, k) => encodeURIComponent(values[k]));
    /**
     * The ids one route is asked at: the walk pairs its fixture lists by position (the i-th value of each, the
     * last one repeated for a shorter list), so a route with :title, :player and :slot is asked at
     * (crawl-title, dev, its slot) and (nope, nope, nope).
     */
    const variants = (method, template) => {
        const names = (template.match(/:(\w+)/g) || []).map((n) => n.slice(1));
        const lists = names.map((k) => params(k, { method, path: template }));
        const width = Math.max(1, ...lists.map((l) => l.length));
        const out = new Map();
        for (let i = 0; i < width; i++) {
            const v = Object.fromEntries(names.map((k, j) => [k, lists[j][Math.min(i, lists[j].length - 1)]]));
            out.set(fill(template, v), v);
        }
        return [...out.values()];
    };

    await check('the fixtures are real (a title the app owns, saves planted for a person)', async () => {
        const res = await t.get('/api/v1/titles/' + TITLE, { method: 'PUT', bearer: appToken, json: { name: 'Crawl title', achievements: [{ id: 'first', name: 'First' }], boards: [{ id: 'main', name: 'Main', kind: 'best' }] } });
        assert.strictEqual(res.status, 201, res.text);
        await plant();
        const read = await t.get(SAVE_PATH(dev.subject), { bearer: appToken });
        assert.strictEqual(read.status, 200, read.text);
        ownerRead(read.json().data);
    });

    const body = { name: 'Crawl title', ref: 'crawl-run', board: 'main', entries: [{ player: 'guest:crawlrun', name: 'Crawl', score: 10 }], player: 'guest:crawlrun', person: dev.subject, achievements: ['first'], data: { note: 'crawl' }, version: 0 };
    const passes = [
        ['a well-formed write body, no query', { body }],
        ['a broken write body, a forged sign-in query', { body: '{"broken": ', headers: { 'content-type': 'application/json' } }, 'q=x&code=forged&state=forged&next=%2F'],
    ];
    for (const [name, writes, query] of passes) {
        const broken = !!query;
        const q = query ? '?' + query : '';
        await check(`every route x method as six people, ${name}: no secret but the owner's own save`, async () => {
            await plant();
            const revokedBefore = revocations.length;
            const report = await crawlRoutes(capturedApp, { identities, fixtures: { params, query }, secrets, writes: { origin: ORIGIN, ...writes } });
            report.assert();   // every cell was really asked; a route with a parameter this file has no ids for fails here
            const notRead = report.cells.filter((c) => c.outcome !== 'answered').map((c) => `${c.identity} ${c.method} ${c.path}: ${c.outcome}`);
            assert.deepStrictEqual(notRead, [], 'every answer was read');
            const limited = report.cells.filter((c) => c.status === 429).map((c) => `${c.identity} ${c.method} ${c.path}`);
            assert.deepStrictEqual(limited, [], 'no route was hidden behind a rate limit');
            const crashed = report.cells.filter((c) => c.status === 500).map((c) => `${c.identity} ${c.method} ${c.path}`);
            assert.deepStrictEqual(crashed, [], 'no route failed instead of answering');

            // The inventory: exactly the routes written above, each asked at every fixture path as every identity.
            const walked = report.routes.map((r) => `${r.method} ${r.path}`);
            const extra = walked.filter((w) => !EXPECTED_ROUTES.includes(w));
            const missing = EXPECTED_ROUTES.filter((e) => !walked.includes(e));
            assert.deepStrictEqual({ extra, missing }, { extra: [], missing: [] }, 'the walk saw exactly the routes this app mounts');
            assert.strictEqual(walked.length, EXPECTED_ROUTES.length, 'no route was walked twice');
            for (const r of report.routes) {
                assert.deepStrictEqual([...r.paths].sort(), variants(r.method, r.path).map((v) => fill(r.path, v) + q).sort(), `${r.method} ${r.path}: every fixture id was asked`);
                for (const p of r.paths) for (const who of IDENTITIES) cell(report, who, r.method, p);
            }
            assert.strictEqual(report.cells.length, report.routes.reduce((n, r) => n + r.paths.length, 0) * IDENTITIES.length, 'one cell per path per identity');

            // The cloud-save routes: every identity's status at every id, against the table above.
            const wrong = [];
            for (const route of ['/api/v1/me/saves', '/api/v1/me/saves/:title/:slot', '/api/v1/titles/:title/players/:player/saves', '/api/v1/titles/:title/players/:player/saves/:slot']) {
                const methods = EXPECTED_ROUTES.filter((e) => e.endsWith(' ' + route)).map((e) => e.split(' ')[0]);
                assert.ok(methods.length, route);
                for (const method of methods) {
                    for (const v of variants(method, route)) {
                        const path = fill(route, v) + q;
                        for (const who of IDENTITIES) {
                            const want = expectedSaveStatus({ who, method, route, title: v.title, player: v.player, slot: v.slot, dev: dev.subject, broken });
                            const got = cell(report, who, method, path).status;
                            if (got !== want) wrong.push(`${who} ${method} ${path}: ${got}, expected ${want}`);
                        }
                    }
                }
            }
            assert.deepStrictEqual(wrong, [], 'the cloud-save matrix');

            // The owner's read of the planted save is the one allowed leak, and it must happen in both passes.
            // The title's DELETE comes after it on the same, still populated slot: had it answered with the save,
            // that cell would be a leak here.
            const owner = `app GET ${SAVE_PATH(dev.subject)}${q}: save`;
            const leaks = leaksOf(report);
            assert.ok(leaks.includes(owner), 'the owner read the planted save');
            assert.deepStrictEqual(leaks.filter((l) => l !== owner), []);
            process.stdout.write(`  ${report.cells.length} cells: ${report.routes.length} routes as ${report.identities.length} people\n`);

            const after = async (slot) => (await t.get(SAVE_PATH(dev.subject, slot), { bearer: appToken })).status;
            if (broken) {
                // Nothing changed: both planted slots are still there.
                assert.strictEqual(await after(SLOT.read), 200, 'a broken DELETE removed the title slot');
                assert.strictEqual(await after(SLOT.me), 200, 'a broken DELETE removed the person\'s slot');
            } else {
                // The title's DELETE removed a slot that held the save, and the person's removed their own.
                assert.strictEqual(cell(report, 'app', 'DELETE', SAVE_PATH(dev.subject)).status, 204);
                assert.strictEqual(await after(SLOT.read), 404, 'the title DELETE acted on slot1');
                assert.strictEqual(cell(report, 'dev', 'DELETE', `/api/v1/me/saves/${TITLE}/${SLOT.me}`).status, 204);
                assert.strictEqual(await after(SLOT.me), 404, 'the person\'s DELETE acted on slot-me');
                assert.strictEqual(await after(SLOT.put), 200, 'the title PUT wrote slot-put');
            }
            // A well-formed write reached the handler; a broken one stopped at the parser.
            const scores = cell(report, 'app', 'POST', `/api/v1/titles/${TITLE}/scores${q}`);
            assert.strictEqual(scores.status, broken ? 400 : 200, JSON.stringify(scores));

            // The signed-in session's sign-out reached revocation (server/auth/sso.js), with its own refresh token.
            const revoked = revocations.slice(revokedBefore);
            assert.ok(revoked.length > 0, 'no sign-out in the walk revoked a refresh token');
            assert.ok(revoked.every((x) => x.token === refreshToken), 'a revocation carried another token');
            assert.ok((await Promise.all(revoked.map((x) => x.done))).every(Boolean), 'a revocation did not reach the Network');
            assert.strictEqual(cell(report, 'session', 'GET', `/auth/logout${q}`).status, 303);
        });
    }

    await check('the paths a middleware answers, preflights among them, and unknown ones, as six people: no secret', async () => {
        const found = [];
        const wrong = [];
        // [method, path, expected status, CORS-open]
        const probes = [
            ['GET', '/.well-known/agent.json', 200, null],
            ['HEAD', '/.well-known/agent.json', 200, null],
            ['GET', '/callback?code=forged&state=forged', 404, false],
            ['GET', '/api/nope', 404, false],
            ['GET', '/nope', 404, false],
            ['GET', '/.env', 404, false],
            ['GET', '/api/%', 404, false],
            // The public reads' preflight is a middleware (server/app.js), not a route the walk sees.
            ...['/api/v1/ping', '/api/v1/titles', `/api/v1/titles/${TITLE}`, `/api/v1/titles/${TITLE}/boards/main`, `/api/v1/people/${dev.subject}/achievements`, '/api/v1/achievements/feed']
                .map((p) => ['OPTIONS', p, 204, true]),
            // A save's preflight is not CORS-open.
            ['OPTIONS', SAVE_PATH(dev.subject), null, false],
            ['OPTIONS', `/api/v1/me/saves/${TITLE}/${SLOT.me}`, null, false],
        ];
        await plant();
        for (const [method, p, status, cors] of probes) {
            for (const [who, id] of Object.entries(identities)) {
                const res = await t.get(p, { method, cookie: id.cookie, bearer: id.token, headers: { ...id.headers, origin: 'https://elsewhere.example' } });
                const text = textOf(res);
                for (const [k, v] of Object.entries(secrets)) if (text.includes(v)) found.push(`${who} ${method} ${p}: ${k}`);
                if (status !== null && res.status !== status) wrong.push(`${who} ${method} ${p}: ${res.status}, expected ${status}`);
                if (status === null && res.status >= 500) wrong.push(`${who} ${method} ${p}: ${res.status}`);
                if (cors !== null && (res.headers.get('access-control-allow-origin') === '*') !== cors) wrong.push(`${who} ${method} ${p}: CORS ${cors ? 'closed' : 'open'}`);
            }
        }
        assert.deepStrictEqual(wrong, []);
        assert.deepStrictEqual(found, []);
    });

    await check('the database and the captured log lines carry no sentinel', async () => {
        const text = await t.dbDump() + t.logs();
        assert.ok(!text.includes(OAUTH), 'OV_OAUTH_CLIENT_SECRET in the database or the logs');
        assert.ok(!text.includes(refreshToken), 'the refresh token in the database or the logs');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
