'use strict';
// A game posts a round's season and world version with its scores (migrations/0006_score_season.sql). Play keeps both
// on each row, a board read with ?season= counts only that season's rows, and the all-scores board is unchanged.
// Rows from before (no season) are in no season's board, a repeat keeps the first tags, a guest adopted by a person
// keeps them, and a bad or empty season is refused instead of read as "every season".
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const P1 = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0';
const P2 = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ1';
const P3 = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ2';
const G1 = 'guest:season-guest-0001';
const V1 = 'sha256-4f2a9c1e';
const V2 = 'sha256-77b0d3aa';

(async () => {
    let clock = Date.UTC(2026, 11, 2, 12);   // a Wednesday
    const t = await boot({ now: () => clock });
    try {
        const games = { bearer: t.network.serviceToken('games', ['play.title.manage', 'play.result.write', 'play.player.read']) };
        const post = (body) => t.get('/api/v1/titles/salvage-rush/scores', { ...games, json: body });
        const board = (id, query = '') => t.get(`/api/v1/titles/salvage-rush/boards/${id}${query}`);
        const names = async (id, query) => (await board(id, query)).json().entries.map((e) => [e.name, e.score]);
        const tags = async (ref) => (await t.ctx.s.db.many('SELECT player, season, world_version FROM play_scores WHERE ref = $1 ORDER BY player', [ref]))
            .map((r) => [r.player, r.season, r.world_version]);
        const created = await t.get('/api/v1/titles/salvage-rush', { ...games, method: 'PUT', json: {
            name: 'Salvage Rush', boards: [{ id: 'best', name: 'Best round', kind: 'best' }, { id: 'haul', name: 'Total haul', kind: 'sum' }],
        } });
        assert.strictEqual(created.status, 201, created.text);

        // Rounds from before seasons: no season, no version.
        await post({ board: 'best', ref: 'old-1', entries: [{ player: P1, name: 'Ada', score: 900 }] });
        await post({ board: 'haul', ref: 'old-h', entries: [{ player: P1, name: 'Ada', score: 50 }] });

        await check('a round posted with a season and world version keeps both on every entry', async () => {
            clock += 60_000;
            const r = await post({ board: 'best', ref: 'r-1', season: 'winter-2026', world_version: V1, entries: [
                { player: P1, name: 'Ada', score: 400 }, { player: P2, name: 'Bo', score: 500 }] });
            assert.deepStrictEqual(r.json(), { recorded: 2, repeated: 0 });
            assert.deepStrictEqual(await tags('r-1'), [[P1, 'winter-2026', V1], [P2, 'winter-2026', V1]]);
            assert.deepStrictEqual(await tags('old-1'), [[P1, null, null]], 'a row from before keeps no tags');
        });

        await check('a season board counts only that season; the all-scores board still counts everything', async () => {
            clock += 60_000;
            await post({ board: 'best', ref: 'r-2', season: 'autumn-2026', world_version: V2, entries: [{ player: P3, name: 'Cy', score: 700 }] });
            const winter = (await board('best', '?season=winter-2026')).json();
            assert.strictEqual(winter.season, 'winter-2026');
            assert.deepStrictEqual(winter.entries.map((e) => [e.name, e.score]), [['Bo', 500], ['Ada', 400]],
                'Ada\'s 900 from before seasons and Cy\'s autumn round stay out');
            assert.strictEqual(winter.total, 2);
            assert.deepStrictEqual(await names('best', '?season=autumn-2026'), [['Cy', 700]]);
            assert.deepStrictEqual(await names('best', '?season=spring-2027'), [], 'a season with no rounds is an empty board');
            const all = (await board('best')).json();
            assert.strictEqual(all.season, undefined);
            assert.deepStrictEqual(all.entries.map((e) => [e.name, e.score]), [['Ada', 900], ['Cy', 700], ['Bo', 500]]);
        });

        await check('a sum board sums one season, and a season combines with this week', async () => {
            clock += 60_000;
            await post({ board: 'haul', ref: 'h-1', season: 'winter-2026', entries: [{ player: P1, name: 'Ada', score: 30 }] });
            clock += 60_000;
            await post({ board: 'haul', ref: 'h-2', season: 'winter-2026', world_version: V1, entries: [{ player: P1, name: 'Ada', score: 12 }] });
            assert.deepStrictEqual(await names('haul', '?season=winter-2026'), [['Ada', 42]], 'the 50 from before seasons is not added');
            assert.deepStrictEqual(await names('haul'), [['Ada', 92]]);
            clock += 7 * 86_400_000;
            await post({ board: 'haul', ref: 'h-3', season: 'winter-2026', entries: [{ player: P2, name: 'Bo', score: 5 }] });
            const week = (await board('haul', '?period=week&season=winter-2026')).json();
            assert.deepStrictEqual([week.period, week.season], ['week', 'winter-2026']);
            assert.deepStrictEqual(week.entries.map((e) => [e.name, e.score]), [['Bo', 5]]);
        });

        await check('a repeated round keeps the season and version it was first recorded with, even sent twice at once', async () => {
            const again = await post({ board: 'best', ref: 'r-1', season: 'autumn-2026', world_version: V2, entries: [{ player: P1, name: 'Ada', score: 9999 }] });
            assert.deepStrictEqual(again.json(), { recorded: 0, repeated: 1 });
            assert.deepStrictEqual(await tags('r-1'), [[P1, 'winter-2026', V1], [P2, 'winter-2026', V1]]);
            const both = await Promise.all(['winter-2026', 'autumn-2026'].map((season) =>
                post({ board: 'best', ref: 'r-twice', season, world_version: V1, entries: [{ player: P3, name: 'Cy', score: 10 }] })));
            assert.deepStrictEqual(both.map((r) => r.status), [200, 200]);
            assert.strictEqual(both.reduce((n, r) => n + r.json().recorded, 0), 1, 'one of the two is recorded');
            assert.strictEqual((await tags('r-twice')).length, 1);
        });

        await check('a guest adopted by a person keeps the season and version of their rounds', async () => {
            clock += 60_000;
            await post({ board: 'best', ref: 'g-1', season: 'winter-2026', world_version: V2, entries: [{ player: G1, name: 'Guest', score: 650 }] });
            const adopted = await t.get(`/api/v1/titles/salvage-rush/players/${encodeURIComponent(G1)}/adopt`, { ...games, json: { person: P3 } });
            assert.strictEqual(adopted.status, 200, adopted.text);
            assert.deepStrictEqual(await tags('g-1'), [[P3, 'winter-2026', V2]]);
            assert.deepStrictEqual((await names('best', '?season=winter-2026'))[0], ['Guest', 650]);
        });

        await check('a malformed season or version is refused, and the round is not recorded without it', async () => {
            for (const [field, value] of [['season', 'Winter 2026'], ['season', ''], ['season', 7], ['season', 'x'.repeat(41)],
                ['world_version', '-dev'], ['world_version', 'v1/../2'], ['world_version', {}], ['world_version', 'v'.repeat(129)]]) {
                const refused = await post({ board: 'best', ref: 'bad', [field]: value, entries: [{ player: P1, name: 'Ada', score: 1 }] });
                assert.deepStrictEqual([refused.status, refused.json().code], [400, 'play.bad_scores'], `${field} ${JSON.stringify(value)}`);
            }
            assert.deepStrictEqual(await tags('bad'), []);
            const nulls = await post({ board: 'best', ref: 'null-tags', season: null, world_version: null, entries: [{ player: P1, name: 'Ada', score: 1 }] });
            assert.deepStrictEqual(nulls.json(), { recorded: 1, repeated: 0 });
            assert.deepStrictEqual(await tags('null-tags'), [[P1, null, null]]);
        });

        await check('a bad, empty or repeated ?season= is a 400, never every season\'s board', async () => {
            for (const q of ['?season=', '?season=Winter', '?season=a%20b', '?season=winter-2026&season=autumn-2026', `?season=${'x'.repeat(41)}`]) {
                const r = await board('best', q);
                assert.deepStrictEqual([r.status, r.json().code], [400, 'play.bad_query'], q);
                assert.match(r.headers.get('content-type'), /application\/problem\+json/);
            }
        });

    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
