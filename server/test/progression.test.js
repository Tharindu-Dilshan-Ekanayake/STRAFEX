import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DAY_MS, DUEL, KIT_LEVELS, kitUnlocked, levelXp, MODE_IDS, nextKitUnlock, QUESTS, QUESTS_PER_DAY, REWARDS, XP } from '../../shared/balance.js'
import { GameHost } from '../../shared/host.js'
import { addXp, applyRoundResult, createProfile, normalizeProfile, refreshQuests } from '../../shared/logic.js'
import { mulberry32 } from '../../shared/rng.js'
import { PlayerSession } from '../../shared/session.js'

const NOW = 20_000 * DAY_MS + 5000

test('XP levels you up, pays cash each level and a free case every fifth', () => {
  const p = createProfile('u1', 'A')
  const cash = p.cash
  const ups = addXp(p, levelXp(1) + levelXp(2) + 10)
  assert.equal(p.level, 3)
  assert.equal(p.xp, 10)
  assert.equal(ups.length, 2)
  assert.equal(p.cash, cash + ups[0].cash + ups[1].cash)
  // Up to level 5: a free case.
  let needed = 0
  for (let l = 3; l < 5; l += 1) needed += levelXp(l)
  const more = addXp(p, needed, mulberry32(1))
  assert.equal(p.level, 5)
  assert.ok(more.at(-1).case?.ok)
  assert.equal(p.stats.casesOpened, 1)
})

test('daily quests: three a day, the same for the same player, paying out when done', () => {
  const p = createProfile('player-7', 'Q')
  refreshQuests(p, NOW)
  assert.equal(p.quests.list.length, QUESTS_PER_DAY)
  const stats = p.quests.list.map((q) => QUESTS[q.id].stat)
  assert.equal(new Set(stats).size, QUESTS_PER_DAY, 'one quest per stat')
  const again = createProfile('player-7', 'Q')
  refreshQuests(again, NOW + 1000)
  assert.deepEqual(again.quests.list.map((q) => q.id), p.quests.list.map((q) => q.id))
  // A huge duel finishes what it can.
  const before = p.cash
  const r = applyRoundResult(p, { kind: 'duel', kills: 20, win: true, hits: 200, bestCombo: 12 }, NOW)
  const round = { kills: 20, wins: 1, duels: 1, ffaKills: 0, hits: 200, combo8: 1 }
  const expected = p.quests.list.filter((q) => round[QUESTS[q.id].stat] >= QUESTS[q.id].goal).map((q) => q.id)
  assert.deepEqual(r.quests.map((q) => q.id), expected)
  assert.ok(p.quests.list.every((q) => q.done === expected.includes(q.id)))
  assert.equal(p.cash, before + r.cash + r.quests.reduce((s, q) => s + q.cash, 0) + r.levelUps.reduce((s, u) => s + u.cash, 0))
  assert.ok(r.xp > 0 && r.levelUps.length >= 1)
  // Done quests don't pay twice; the next day brings new ones.
  const r2 = applyRoundResult(p, { kind: 'duel', kills: 20, win: true, hits: 200, bestCombo: 12 }, NOW)
  assert.ok(r2.quests.every((q) => !r.quests.some((d) => d.id === q.id)))
  refreshQuests(p, NOW + DAY_MS)
  assert.ok(p.quests.list.every((q) => !q.done && q.progress === 0))
})

test('old saves gain a level, XP and quests; junk is cleaned', () => {
  const old = { ...createProfile('x', 'Old') }
  delete old.level
  delete old.xp
  delete old.quests
  const p = normalizeProfile(old, 'x', 'Old')
  assert.equal(p.level, 1)
  assert.equal(p.xp, 0)
  assert.deepEqual(p.quests, { day: -1, swaps: 0, list: [] })
  const junk = normalizeProfile({ ...createProfile('x', 'J'), level: -4, xp: 'lots', quests: { day: 3, list: [{ id: 'nope' }, { id: 'win1', progress: -2 }] } }, 'x', 'J')
  assert.equal(junk.level, 1)
  assert.equal(junk.xp, 0)
  assert.deepEqual(junk.quests.list, [{ id: 'win1', progress: 0, done: false }])
})

test('a duel pays for playing, winning and hits; a Spirelands life pays per kill', () => {
  const p = createProfile('d', 'Duelist')
  const cash = p.cash
  const r = applyRoundResult(p, { kind: 'duel', kills: 2, win: true, hits: 10, bestCombo: 3 }, NOW)
  assert.equal(r.cash, REWARDS.play + REWARDS.win + 2 * REWARDS.kill)
  assert.equal(r.xp, XP.play + XP.win + 2 * XP.kill + 10 * XP.perHits)
  assert.equal(p.wins, 1)
  assert.equal(p.games, 1)
  const f = applyRoundResult(p, { kind: 'ffa', kills: 3, win: false, hits: 5, bestCombo: 2 }, NOW)
  assert.equal(f.cash, 3 * REWARDS.kill)
  assert.equal(p.games, 1, 'a Spirelands life is not a duel')
  assert.equal(p.stats.ffaKills, 3)
  assert.equal(p.kills, 5)
  assert.ok(p.cash >= cash + r.cash + f.cash)
})

test('your level shows to everyone, and a duel against a bot pays out through the session', () => {
  let t = NOW
  const sent = []
  const rewards = []
  const host = new GameHost({ duelBots: true, send: (cid, type, payload) => sent.push({ cid, type, payload }), onReward: (cid, r) => rewards.push(r), now: () => t, random: mulberry32(9), log: () => {} })
  const profile = createProfile('p', 'Lvl')
  profile.level = 7
  const session = new PlayerSession(profile, { now: t, emit: () => {} })
  host.join('p', 'Lvl', session.look())
  t += 50
  host.tick(0.05)
  const roster = [...sent].reverse().find((m) => m.type === 'roster').payload.list
  assert.equal(roster.find((e) => e.name === 'Lvl').level, 7)
  host.message('p', 'queue', { mode: 'sword' })
  for (let i = 0; i < DUEL.soloBotMs + DUEL.voteMs + DUEL.countdownMs + 400; i += 50) {
    t += 50
    host.tick(0.05)
  }
  const me = host.entOf('p')
  const arena = host.arenas.get(me.arena)
  host.endDuel(arena, me, false)
  assert.equal(rewards.length, 1)
  assert.equal(rewards[0].win, true)
  const r = session.awardRound(rewards[0], t)
  assert.ok(r.xp >= XP.play + XP.win)
  assert.equal(profile.wins, 1)
})

test('kits unlock with your level: three to start, the rest one by one; a locked kit is refused', () => {
  // Every kit has a level; three are open from the start.
  for (const mode of MODE_IDS) assert.ok(KIT_LEVELS[mode] >= 1, mode)
  assert.equal(MODE_IDS.filter((m) => kitUnlocked(m, 1)).length, 3)
  assert.ok(MODE_IDS.every((m) => kitUnlocked(m, 99)))
  assert.deepEqual(nextKitUnlock(1), { mode: 'axe', level: 2 })
  assert.equal(nextKitUnlock(99), null)

  let t = NOW
  const sent = []
  const host = new GameHost({ send: (cid, type, payload) => sent.push({ cid, type, payload }), now: () => t, random: mulberry32(3), log: () => {} })
  host.join('n', 'Newbie', { level: 1 })
  host.message('n', 'queue', { mode: 'mace' })
  assert.equal(host.members.get('n').queue, null)
  assert.match(sent.findLast((m) => m.cid === 'n' && m.type === 'toast').payload.text, /MACE unlocks at level 5/)
  host.message('n', 'queue', { mode: 'sword' })
  assert.equal(host.members.get('n').queue, 'sword')

  // Spirelands: a locked kit doesn't spawn you; an open one does.
  host.message('n', 'unqueue', {})
  host.message('n', 'ffa', {})
  t += 50
  host.tick(0.05)
  const me = host.entOf('n')
  host.message('n', 'kit', { mode: 'spear' })
  assert.equal(me.alive, false)
  host.message('n', 'kit', { mode: 'uhc' })
  assert.equal(me.alive, true)
  assert.equal(me.kit, 'uhc')
})


test('newcomers: the first duels are against a rookie bot in a moment, never a veteran', async () => {
  const { NEWBIE } = await import('../../shared/balance.js')
  let t = NOW
  const sent = []
  const host = new GameHost({ send: (cid, type, payload) => sent.push({ cid, type, payload }), now: () => t, random: mulberry32(5), log: () => {} })
  const tick = (ms) => {
    for (let i = 0; i < ms; i += 50) {
      t += 50
      host.tick(0.05)
    }
  }
  host.join('new', 'Newbie', { level: 1, rookie: true })
  host.join('vet', 'Veteran', { level: 20, rookie: false })
  host.message('new', 'queue', { mode: 'sword' })
  host.message('vet', 'queue', { mode: 'sword' })
  tick(NEWBIE.botDelayMs + 300)
  // The newcomer is in a duel with a rookie bot; the veteran wasn't paired with them.
  const nm = host.members.get('new')
  assert.ok(nm.duel, 'the newcomer got a duel within a couple of seconds')
  const arena = host.arenas.get(nm.duel)
  assert.equal(arena.botLevel, 'rookie')
  assert.ok(arena.fighters.some((id) => host.ents.get(id)?.bot), 'against a bot')
  assert.equal(host.members.get('vet').duel, null, 'not against the veteran')
  // A session: newcomer status lasts the first NEWBIE.duels duels.
  const profile = createProfile('p', 'P')
  const session = new PlayerSession(profile, { now: t, emit: () => {} })
  assert.equal(session.look().rookie, true)
  profile.games = NEWBIE.duels
  assert.equal(session.look().rookie, false)
})

test('ranks: points for duels (real players count more) and kills; a loss never costs your rank', async () => {
  const { RANKS, RANK_POINTS, rankOf } = await import('../../shared/balance.js')
  assert.equal(rankOf(0), 0)
  assert.equal(rankOf(RANKS[2].rp), 2)
  assert.equal(rankOf(RANKS[2].rp - 1), 1)
  const p = createProfile('u', 'U')
  assert.equal(p.rp, 0)
  let r = applyRoundResult(p, { kind: 'duel', win: true, vsBot: false }, NOW)
  assert.equal(r.rp, RANK_POINTS.duelWin)
  r = applyRoundResult(p, { kind: 'duel', win: true, vsBot: true }, NOW)
  assert.equal(r.rp, RANK_POINTS.duelWinBot)
  r = applyRoundResult(p, { kind: 'ffa', kills: 3, bounties: 1 }, NOW)
  assert.equal(r.rp, 3 * RANK_POINTS.ffaKill + RANK_POINTS.bounty)
  // Up to Stone: a rank-up.
  p.rp = RANKS[1].rp - 5
  r = applyRoundResult(p, { kind: 'duel', win: true, vsBot: false }, NOW)
  assert.equal(r.rank, 1)
  assert.equal(r.rankUp, 1)
  // Losing at the bottom of Stone: points don't fall below it.
  p.rp = RANKS[1].rp + 3
  r = applyRoundResult(p, { kind: 'duel', win: false, vsBot: false }, NOW)
  assert.equal(p.rp, RANKS[1].rp)
  assert.equal(r.rp, -3)
  assert.equal(r.rankUp, null)
  // Saved and loaded again.
  assert.equal(normalizeProfile(JSON.parse(JSON.stringify(p)), 'u', 'U').rp, RANKS[1].rp)
  // The session tells everyone your rank, and says so when it goes up.
  const events = []
  const looks = []
  const q = createProfile('s', 'S')
  q.rp = RANKS[2].rp - 1
  const session = new PlayerSession(q, { now: NOW, emit: (type, payload) => events.push({ type, payload }), onLook: (l) => looks.push(l) })
  session.awardRound({ kind: 'duel', win: true, vsBot: false }, NOW)
  assert.ok(events.some((e) => e.type === 'rankUp' && e.payload.rank === 2), 'rank up news')
  assert.equal(looks.at(-1).rank, 2)
})
