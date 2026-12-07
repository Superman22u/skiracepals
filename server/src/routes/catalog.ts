import { Router, type Request, type Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { z } from "zod";
import type { AuthedRequest } from "../auth";
import { requireAdmin, requireUser } from "../auth";
import { listActivity, recordActivity } from "../activity";
import { fillDueBets } from "../bet-fill";
import { addCalendarDays, closesAtLabel, isBetDue, isBettingOpen, zurichToday } from "../dates";
import { rankField } from "../discipline-rank";
import { pool, query, withTx } from "../db";
import { loadGroups } from "../groups";
import { asyncRoute, isDuplicate, readBody } from "../http";
import { placeKey } from "../names";
import { lastYearDetail, lastYearIndex, matchKey } from "../prior";
import { disciplineRankings, rankPastRaces, rankUsers, scorePick } from "../scoring";
import { leaderboard, myRaceScores } from "../scores";
import { StartListError } from "../fis-live";
import { listDueReminders } from "../reminders";
import { loadDisciplineStandings } from "../standings";
import { importStartList } from "../start-lists";

const router = Router();

const groupSchema = z.object({
  name: z.string().trim().min(1, "Enter the group name").max(40, "Group name can be at most 40 characters"),
});

const groupMemberSchema = z.object({
  userId: z.number().int().positive(),
});

const newsSchema = z.object({
  body: z.string().trim().min(1, "Enter the news").max(1000),
  lang: z.enum(["en", "de"]),
});

router.get(
  "/news",
  asyncRoute(async (req, res) => {
    const lang = req.query.lang === "en" || req.query.lang === "de" ? req.query.lang : null;
    if (!lang) {
      res.set("Cache-Control", "no-store");
      res.json({ news: [] });
      return;
    }
    const rows = await query<RowDataPacket & { id: number; body: string; createdAt: string }>(
      "SELECT id, body, created_at AS createdAt FROM news WHERE lang = ? ORDER BY id DESC LIMIT 30",
      [lang],
    );
    res.set("Cache-Control", "no-store");
    res.json({
      news: rows.map((row) => ({
        id: Number(row.id),
        body: row.body,
        createdAt: String(row.createdAt).slice(0, 10),
      })),
    });
  }),
);

router.use(requireUser);

const genderSchema = z.enum(["W", "M"]);
const disciplineSchema = z.enum(["DH", "SG", "GS", "SL", "AC"]);

const pickSchema = z.object({
  picks: z
    .array(
      z.object({
        skierId: z.number().int().positive(),
        position: z.number().int().min(1).max(5),
      }),
    )
    .length(5, "Choose five skiers, in order"),
});

const resultSchema = z.object({
  finishes: z
    .array(
      z.object({
        skierId: z.number().int().positive(),
        position: z.number().int().min(1).max(5),
      }),
    )
    .max(5),
});

const raceSchema = z.object({
  place: z.string().trim().min(1, "Enter the place").max(120),
  discipline: disciplineSchema,
  gender: genderSchema,
  raceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date"),
});

const skierSchema = z.object({
  name: z.string().trim().min(1, "Enter the skier's name").max(120),
  nation: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "Nation is a 3-letter code")
    .transform((value) => value.toUpperCase()),
  gender: genderSchema,
  raceId: z.number().int().positive().optional(),
});

type RaceRow = RowDataPacket & {
  id: number;
  place: string;
  discipline: "DH" | "SG" | "GS" | "SL" | "AC";
  gender: "W" | "M";
  raceDate: string;
  fisRaceId: number | null;
  hasBet: number;
  resultCount: number;
  startCount: number;
  cancelled: number;
};

type SkierSlot = {
  position: number;
  skierId: number;
  name: string;
  nation: string;
};

async function attachToStartList(raceId: number | undefined, skierId: number): Promise<boolean> {
  if (!raceId) return false;
  const rows = await query<RowDataPacket & { c: number }>(
    "SELECT COUNT(*) AS c FROM race_starters WHERE race_id = ?",
    [raceId],
  );
  if (Number(rows[0]?.c ?? 0) === 0) return false;
  const order = await query<RowDataPacket & { n: number }>(
    "SELECT COALESCE(MAX(start_order), 0) AS n FROM race_starters WHERE race_id = ?",
    [raceId],
  );
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO race_starters (race_id, skier_id, start_order)
     SELECT ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM race_starters WHERE race_id = ? AND skier_id = ?)`,
    [raceId, skierId, Number(order[0]?.n ?? 0) + 1, raceId, skierId],
  );
  return result.affectedRows > 0;
}

function raceId(req: Request): number {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  return Number(raw);
}

function orderedSlots(slots: { skierId: number; position: number }[]): string | null {
  const positions = slots.map((slot) => slot.position);
  if (new Set(positions).size !== positions.length) return "Each rank can be used once";
  if (new Set(slots.map((slot) => slot.skierId)).size !== slots.length) return "A skier can only be picked once";
  return null;
}

router.get(
  "/races",
  asyncRoute(async (req, res) => {
    const user = (req as AuthedRequest).user;
    await fillDueBets();
    const races = await query<RaceRow>(
      `SELECT r.id, r.place, r.discipline, r.gender, r.race_date AS raceDate, r.cancelled AS cancelled,
              (SELECT COUNT(*) FROM bets b WHERE b.race_id = r.id AND b.user_id = ?) AS hasBet,
              (SELECT COUNT(*) FROM race_results rr WHERE rr.race_id = r.id) AS resultCount,
              (SELECT COUNT(*) FROM race_starters rs WHERE rs.race_id = r.id) AS startCount
       FROM races r
       ORDER BY r.race_date, r.gender, FIELD(r.discipline, 'DH', 'SG', 'GS', 'SL', 'AC'), r.id`,
      [user.id],
    );
    const picks = await query<RowDataPacket & { raceId: number; predicted: number; actual: number | null }>(
      `SELECT b.race_id AS raceId, bp.position AS predicted, rr.position AS actual
       FROM bets b
       JOIN bet_picks bp ON bp.bet_id = b.id
       LEFT JOIN race_results rr
         ON rr.race_id = b.race_id AND rr.skier_id = bp.skier_id AND rr.position BETWEEN 1 AND 5
       WHERE b.user_id = ?`,
      [user.id],
    );
    const history = await lastYearIndex();
    const byRace = new Map<number, { predicted: number; actual: number | null }[]>();
    for (const pick of picks) {
      const list = byRace.get(Number(pick.raceId)) ?? [];
      list.push({ predicted: Number(pick.predicted), actual: pick.actual == null ? null : Number(pick.actual) });
      byRace.set(Number(pick.raceId), list);
    }

    res.json(
      races.map((race) => {
        const raceDate = String(race.raceDate).slice(0, 10);
        const cancelled = Number(race.cancelled) === 1;
        const bettingOpen = isBettingOpen(raceDate, new Date(), race.place) && !cancelled;
        const hasResults = Number(race.resultCount) > 0 && !bettingOpen && !cancelled;
        const mine = byRace.get(Number(race.id)) ?? [];
        const points =
          hasResults && mine.length > 0 ? mine.reduce((sum, pick) => sum + scorePick(pick.predicted, pick.actual), 0) : null;
        const lastYear = history.get(matchKey(placeKey(race.place), race.discipline, race.gender)) ?? null;
        return {
          id: Number(race.id),
          place: race.place,
          discipline: race.discipline,
          gender: race.gender,
          raceDate,
          bettingOpen,
          hasBet: Number(race.hasBet) > 0,
          due: !cancelled && isBetDue(raceDate, Number(race.hasBet) > 0, new Date(), race.place),
          hasStartList: Number(race.startCount) > 0,
          cancelled,
          hasResults,
          closesAt: closesAtLabel(raceDate, race.place),
          points,
          lastYearUrl: lastYear?.url ?? null,
          lastYearWinner: lastYear?.winner ?? null,
        };
      }),
    );
  }),
);

router.get(
  "/races/:id",
  asyncRoute(async (req, res) => {
    const id = raceId(req);
    const user = (req as AuthedRequest).user;
    const races = await query<RowDataPacket & RaceRow>(
      `SELECT id, place, discipline, gender, race_date AS raceDate, fis_race_id AS fisRaceId,
              cancelled AS cancelled,
              (SELECT COUNT(*) FROM race_results rr WHERE rr.race_id = races.id) AS resultCount,
              (SELECT COUNT(*) FROM race_starters rs WHERE rs.race_id = races.id) AS startCount
       FROM races WHERE id = ?`,
      [id],
    );
    const race = races[0];
    if (!race) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    const raceDate = String(race.raceDate).slice(0, 10);
    const cancelled = Number(race.cancelled) === 1;
    const bettingOpen = isBettingOpen(raceDate, new Date(), race.place) && !cancelled;
    await fillDueBets();
    const picks = await query<RowDataPacket & SkierSlot & { filled: "player" | "day-before" | "after-close" }>(
      `SELECT b.filled, bp.position, s.id AS skierId, s.name, s.nation
       FROM bets b
       JOIN bet_picks bp ON bp.bet_id = b.id
       JOIN skiers s ON s.id = bp.skier_id
       WHERE b.user_id = ? AND b.race_id = ?
       ORDER BY bp.position`,
      [user.id, id],
    );
    const storedResults = await query<RowDataPacket & SkierSlot>(
      `SELECT rr.position, s.id AS skierId, s.name, s.nation
       FROM race_results rr
       JOIN skiers s ON s.id = rr.skier_id
       WHERE rr.race_id = ?
       ORDER BY rr.position`,
      [id],
    );
    const history = await lastYearDetail(race.place, race.discipline, race.gender);
    const starterRows =
      Number(race.startCount) > 0
        ? await query<RowDataPacket & { skierId: number; name: string; nation: string; startOrder: number }>(
            `SELECT s.id AS skierId, s.name, s.nation, rs.start_order AS startOrder
             FROM race_starters rs
             JOIN skiers s ON s.id = rs.skier_id
             WHERE rs.race_id = ?
             ORDER BY rs.start_order`,
            [id],
          )
        : [];
    const starterIds = starterRows.length > 0 ? new Set(starterRows.map((row) => Number(row.skierId))) : null;
    const offListBets =
      user.isAdmin && starterIds
        ? groupAthletes(
            await query<RowDataPacket & { nickname: string; name: string }>(
              `SELECT u.nickname, s.name
               FROM bets b
               JOIN users u ON u.id = b.user_id
               JOIN bet_picks bp ON bp.bet_id = b.id
               JOIN skiers s ON s.id = bp.skier_id
               WHERE b.race_id = ?
                 AND NOT EXISTS (
                   SELECT 1 FROM race_starters rs
                   WHERE rs.race_id = b.race_id AND rs.skier_id = bp.skier_id
                 )
               ORDER BY u.nickname, bp.position`,
              [id],
            ),
          )
        : null;
    const missingBets = user.isAdmin
      ? (
          await query<RowDataPacket & { nickname: string }>(
            `SELECT nickname FROM users
             WHERE id <> ?
               AND NOT EXISTS (SELECT 1 FROM bets b WHERE b.user_id = users.id AND b.race_id = ?)
             ORDER BY nickname`,
            [user.id, id],
          )
        ).map((person) => person.nickname)
      : null;
    const showResults = user.isAdmin || !bettingOpen;
    const scored = !bettingOpen && !cancelled && storedResults.length > 0;
    const actualBySkier = new Map(storedResults.map((result) => [Number(result.skierId), Number(result.position)]));
    const ranking = await loadDisciplineStandings(race.gender, race.discipline);
    res.json({
      id: Number(race.id),
      place: race.place,
      discipline: race.discipline,
      gender: race.gender,
      raceDate,
      fisRaceId: race.fisRaceId == null ? null : Number(race.fisRaceId),
      hasStartList: Number(race.startCount) > 0,
      starters: starterRows.map((row) => ({
        skierId: Number(row.skierId),
        name: row.name,
        nation: row.nation,
        startOrder: Number(row.startOrder),
      })),
      bettingOpen,
      cancelled,
      closesAt: closesAtLabel(raceDate, race.place),
      hasResults: scored,
      filled: picks[0]?.filled ?? null,
      points: scored
        ? picks.reduce((sum, pick) => {
            const actual = actualBySkier.get(Number(pick.skierId)) ?? null;
            return sum + scorePick(Number(pick.position), actual != null && actual <= 5 ? actual : null);
          }, 0)
        : null,
      picks: picks.map((pick) => {
        const actual = actualBySkier.get(Number(pick.skierId)) ?? null;
        const inTop = actual != null && actual <= 5 ? actual : null;
        return {
          position: Number(pick.position),
          skierId: Number(pick.skierId),
          name: pick.name,
          nation: pick.nation,
          onStartList: starterIds == null || starterIds.has(Number(pick.skierId)),
          actual: scored ? inTop : null,
          points: scored ? scorePick(Number(pick.position), inTop) : null,
        };
      }),
      results: showResults
        ? storedResults.map((result) => ({
            position: Number(result.position),
            skierId: Number(result.skierId),
            name: result.name,
            nation: result.nation,
          }))
        : [],
      lastYear: history.links,
      thisSeasonRanking: ranking.thisSeasonStarted,
      standings: ranking.standings,
      missingBets,
      offListBets,
    });
  }),
);

router.put(
  "/races/:id/bet",
  asyncRoute(async (req, res) => {
    const body = readBody(pickSchema, req.body, res);
    if (!body) return;
    const id = raceId(req);
    const user = (req as AuthedRequest).user;
    const message = orderedSlots(body.picks);
    if (message || body.picks.some((pick) => ![1, 2, 3, 4, 5].includes(pick.position))) {
      res.status(400).json({ error: message ?? "Use ranks 1 through 5" });
      return;
    }
    const races = await query<RowDataPacket & { place: string; discipline: string; gender: "W" | "M"; raceDate: string }>(
      "SELECT place, discipline, gender, race_date AS raceDate FROM races WHERE id = ?",
      [id],
    );
    const race = races[0];
    if (!race) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    if (!isBettingOpen(String(race.raceDate).slice(0, 10), new Date(), race.place)) {
      res.status(403).json({ error: "Betting has closed for this race" });
      return;
    }
    const ids = body.picks.map((pick) => pick.skierId);
    const skiers = await query<RowDataPacket>(
      `SELECT id FROM skiers WHERE gender = ? AND active = 1 AND id IN (${ids.map(() => "?").join(",")})
       AND (
         NOT EXISTS (SELECT 1 FROM race_starters WHERE race_id = ?)
         OR id IN (SELECT skier_id FROM race_starters WHERE race_id = ?)
       )`,
      [race.gender, ...ids, id, id],
    );
    if (skiers.length !== 5) {
      res.status(400).json({ error: "Choose five skiers from this start list" });
      return;
    }
    await withTx(async (conn) => {
      await conn.query(
        `INSERT INTO bets (user_id, race_id, filled) VALUES (?, ?, 'player')
         ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP, filled = 'player'`,
        [user.id, id],
      );
      const [betRows] = await conn.query<RowDataPacket[]>("SELECT id FROM bets WHERE user_id = ? AND race_id = ?", [
        user.id,
        id,
      ]);
      const betId = Number(betRows[0].id);
      await conn.query("DELETE FROM bet_picks WHERE bet_id = ?", [betId]);
      await conn.query(
        `INSERT INTO bet_picks (bet_id, skier_id, position) VALUES ${body.picks.map(() => "(?, ?, ?)").join(",")}`,
        body.picks.flatMap((pick) => [betId, pick.skierId, pick.position]),
      );
    });
    await recordActivity(user.id, "bet", {
      place: race.place,
      discipline: race.discipline,
      gender: race.gender,
      raceDate: String(race.raceDate).slice(0, 10),
    });
    res.status(204).end();
  }),
);

router.get(
  "/skiers",
  asyncRoute(async (req, res) => {
    const gender = genderSchema.safeParse(req.query.gender);
    if (!gender.success) {
      res.status(400).json({ error: "Choose women or men" });
      return;
    }
    const discipline = disciplineSchema.safeParse(req.query.discipline);
    const raceRaw = Array.isArray(req.query.raceId) ? req.query.raceId[0] : req.query.raceId;
    const raceFilter = raceRaw == null || raceRaw === "" ? null : Number(raceRaw);
    if (raceFilter != null && (!Number.isInteger(raceFilter) || raceFilter <= 0)) {
      res.status(400).json({ error: "Race not found" });
      return;
    }
    const skiers = await query<
      RowDataPacket & { id: number; name: string; nation: string; gender: "W" | "M"; startOrder: number | null }
    >(
      `SELECT s.id, s.name, s.nation, s.gender, ${raceFilter == null ? "NULL" : "rs.start_order"} AS startOrder
       FROM skiers s
       ${raceFilter == null ? "" : "LEFT JOIN race_starters rs ON rs.skier_id = s.id AND rs.race_id = ?"}
       WHERE s.active = 1 AND s.gender = ?
       ${
         raceFilter == null
           ? ""
           : `AND (
                NOT EXISTS (SELECT 1 FROM race_starters WHERE race_id = ?)
                OR rs.skier_id IS NOT NULL
              )`
       }`,
      raceFilter == null ? [gender.data] : [raceFilter, gender.data, raceFilter],
    );
    const field = skiers.map((skier) => ({
      id: Number(skier.id),
      name: skier.name,
      nation: skier.nation,
      gender: skier.gender,
      startOrder: skier.startOrder == null ? null : Number(skier.startOrder),
    }));
    if (!discipline.success) {
      field.sort((a, b) => a.name.localeCompare(b.name));
      res.json(field.map((skier) => ({ ...skier, rank: null, rankNote: null })));
      return;
    }
    const lastYear = await query<RowDataPacket & { name: string; nation: string; position: number }>(
      `SELECT f.skier_name AS name, f.nation, f.position
       FROM prior_finishes f
       JOIN prior_races p ON p.id = f.prior_race_id
       WHERE p.gender = ? AND p.discipline = ? AND f.position BETWEEN 1 AND 10`,
      [gender.data, discipline.data],
    );
    const season = await query<RowDataPacket & { skierId: number; position: number }>(
      `SELECT rr.skier_id AS skierId, rr.position
       FROM race_results rr
       JOIN races r ON r.id = rr.race_id
       WHERE r.gender = ? AND r.discipline = ? AND rr.position BETWEEN 1 AND 5`,
      [gender.data, discipline.data],
    );
    const ranked = rankField({
      skiers: field,
      lastYear: lastYear.map((finish) => ({
        name: finish.name,
        nation: finish.nation,
        position: Number(finish.position),
      })),
      season: season.map((result) => ({ skierId: Number(result.skierId), position: Number(result.position) })),
    });
    const order = new Map(field.map((skier) => [skier.id, skier.startOrder]));
    const inStartOrder = field.some((skier) => skier.startOrder != null);
    res.json(
      (inStartOrder
        ? [...ranked].sort(
            (a, b) => (order.get(a.id) ?? 9999) - (order.get(b.id) ?? 9999) || a.name.localeCompare(b.name),
          )
        : ranked
      ).map((skier) => ({ ...skier, startOrder: order.get(skier.id) ?? null })),
    );
  }),
);

router.get(
  "/ranking",
  asyncRoute(async (req, res) => {
    const user = (req as AuthedRequest).user;
    const board = await leaderboard();
    const groups = await loadGroups();
    const memberOf = groups.filter((group) => group.members.some((member) => member.id === user.id));
    const shown = user.isAdmin ? groups : memberOf;
    const held = await query<
      RowDataPacket & {
        id: number;
        place: string;
        discipline: "DH" | "SG" | "GS" | "SL" | "AC";
        gender: "W" | "M";
        raceDate: string;
        hasResults: number;
        cancelled: number;
      }
    >(
      `SELECT r.id, r.place, r.discipline, r.gender, r.race_date AS raceDate, r.cancelled AS cancelled,
              EXISTS(SELECT 1 FROM race_results x WHERE x.race_id = r.id) AND r.cancelled = 0 AS hasResults
       FROM races r
       ORDER BY r.race_date DESC, r.gender, FIELD(r.discipline, 'DH', 'SG', 'GS', 'SL', 'AC'), r.id`,
    );
    const past = held
      .map((race) => ({
        raceId: Number(race.id),
        place: race.place,
        discipline: race.discipline,
        gender: race.gender,
        raceDate: String(race.raceDate).slice(0, 10),
        hasResults: Number(race.hasResults) === 1,
        cancelled: Number(race.cancelled) === 1,
      }))
      .filter((race) => !isBettingOpen(race.raceDate, new Date(), race.place));
    res.json({
      visible: true,
      rows: board.rows,
      races: rankPastRaces(board.picks, past),
      disciplines: disciplineRankings(board.picks),
      groups: shown.map((group) => {
        const ids = new Set(group.members.map((member) => member.id));
        return {
          id: group.id,
          name: group.name,
          ownerNickname: group.ownerNickname,
          rows: rankUsers(
            board.picks.filter((pick) => ids.has(pick.userId)),
            group.members.map((member) => ({ userId: member.id, nickname: member.nickname })),
          ),
        };
      }),
      myRaces: myRaceScores(board.picks, user.id),
    });
  }),
);

router.get(
  "/groups",
  asyncRoute(async (req, res) => {
    const user = (req as AuthedRequest).user;
    const groups = await loadGroups();
    const users = await query<RowDataPacket & { id: number; nickname: string }>(
      "SELECT id, nickname FROM users ORDER BY nickname",
    );
    const view = (group: (typeof groups)[number], revealEmail: boolean) => ({
      id: group.id,
      name: group.name,
      ownerId: group.ownerId,
      ownerNickname: group.ownerNickname,
      canManage: group.ownerId === user.id || user.isAdmin,
      canEmail: group.ownerId === user.id,
      members: group.members.map((member) => ({
        id: member.id,
        nickname: member.nickname,
        email: revealEmail ? member.email : "",
      })),
    });
    res.json({
      directory: users.map((person) => ({ id: Number(person.id), nickname: person.nickname })),
      owned: groups.filter((group) => group.ownerId === user.id).map((group) => view(group, true)),
      joined: (user.isAdmin ? [] : groups.filter((group) => group.ownerId !== user.id && group.members.some((member) => member.id === user.id))).map(
        (group) => view(group, false),
      ),
      others: (user.isAdmin ? groups.filter((group) => group.ownerId !== user.id) : []).map((group) => view(group, false)),
    });
  }),
);

router.post(
  "/groups",
  asyncRoute(async (req, res) => {
    const body = readBody(groupSchema, req.body, res);
    if (!body) return;
    const user = (req as AuthedRequest).user;
    const id = await withTx(async (conn) => {
      const [result] = await conn.query<ResultSetHeader>("INSERT INTO tip_groups (name, created_by) VALUES (?, ?)", [
        body.name,
        user.id,
      ]);
      await conn.query("INSERT INTO tip_group_members (group_id, user_id) VALUES (?, ?)", [result.insertId, user.id]);
      return result.insertId;
    });
    await recordActivity(user.id, "group", { action: "created", name: body.name });
    res.status(201).json({ id });
  }),
);

router.post(
  "/groups/:id/members",
  asyncRoute(async (req, res) => {
    const body = readBody(groupMemberSchema, req.body, res);
    if (!body) return;
    const group = await groupFor(req, res, true);
    if (!group) return;
    const people = await query<RowDataPacket & { id: number; nickname: string }>(
      "SELECT id, nickname FROM users WHERE id = ?",
      [body.userId],
    );
    if (people.length === 0) {
      res.status(404).json({ error: "Unknown account" });
      return;
    }
    try {
      await pool.query("INSERT INTO tip_group_members (group_id, user_id) VALUES (?, ?)", [group.id, body.userId]);
    } catch (error) {
      if (isDuplicate(error)) {
        res.status(409).json({ error: "That pal is already in the group" });
        return;
      }
      throw error;
    }
    await recordActivity((req as AuthedRequest).user.id, "group", {
      action: "added",
      name: group.name,
      member: people[0].nickname,
    });
    res.status(204).end();
  }),
);

router.delete(
  "/groups/:id/members/:userId",
  asyncRoute(async (req, res) => {
    const group = await groupFor(req, res, false);
    if (!group) return;
    const memberId = Number(req.params.userId);
    const user = (req as AuthedRequest).user;
    if (!Number.isInteger(memberId) || memberId <= 0) {
      res.status(404).json({ error: "Unknown account" });
      return;
    }
    if (memberId === group.ownerId && (group.ownerId === user.id || !user.isAdmin)) {
      res.status(400).json({ error: "The group creator stays until the group is deleted" });
      return;
    }
    const [result] = await pool.query<ResultSetHeader>("DELETE FROM tip_group_members WHERE group_id = ? AND user_id = ?", [
      group.id,
      memberId,
    ]);
    if (result.affectedRows === 0) {
      res.status(404).json({ error: "Unknown account" });
      return;
    }
    const member = group.members.find((person) => person.id === memberId);
    await recordActivity(user.id, "group", {
      action: "removed",
      name: group.name,
      member: member?.nickname ?? "",
    });
    res.status(204).end();
  }),
);

router.delete(
  "/groups/:id",
  asyncRoute(async (req, res) => {
    const group = await groupFor(req, res, false);
    if (!group) return;
    await pool.query("DELETE FROM tip_groups WHERE id = ?", [group.id]);
    await recordActivity((req as AuthedRequest).user.id, "group", { action: "deleted", name: group.name });
    res.status(204).end();
  }),
);

async function groupFor(req: Request, res: Response, ownerOnly: boolean) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(404).json({ error: "That group was not found" });
    return null;
  }
  const groups = await loadGroups();
  const group = groups.find((item) => item.id === id);
  if (!group) {
    res.status(404).json({ error: "That group was not found" });
    return null;
  }
  const user = (req as AuthedRequest).user;
  const owner = group.ownerId === user.id;
  if (ownerOnly ? !owner : !owner && !user.isAdmin) {
    res.status(403).json({ error: "Only the person who created the group can do that" });
    return null;
  }
  return group;
}

router.post(
  "/admin/news",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(newsSchema, req.body, res);
    if (!body) return;
    const [result] = await pool.query<ResultSetHeader>("INSERT INTO news (lang, body) VALUES (?, ?)", [
      body.lang,
      body.body,
    ]);
    const rows = await query<RowDataPacket & { id: number; body: string; createdAt: string }>(
      "SELECT id, body, created_at AS createdAt FROM news WHERE id = ?",
      [result.insertId],
    );
    const row = rows[0];
    res.status(201).json({
      id: Number(row.id),
      body: row.body,
      createdAt: String(row.createdAt).slice(0, 10),
    });
  }),
);

router.delete(
  "/admin/news/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(404).json({ error: "News not found" });
      return;
    }
    const [result] = await pool.query<ResultSetHeader>("DELETE FROM news WHERE id = ?", [id]);
    if (result.affectedRows === 0) {
      res.status(404).json({ error: "News not found" });
      return;
    }
    res.status(204).end();
  }),
);

router.get(
  "/admin/activity",
  requireAdmin,
  asyncRoute(async (_req, res) => {
    res.json({ activity: await listActivity() });
  }),
);

router.get(
  "/admin/mail",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const today = zurichToday();
    const until = addCalendarDays(today, 2);
    const adminId = (req as AuthedRequest).user.id;
    const users = await query<RowDataPacket & { id: number; nickname: string; email: string }>(
      `SELECT id, nickname, email FROM users
       WHERE id <> ? AND TRIM(email) <> ''
       ORDER BY nickname`,
      [adminId],
    );
    const races = await query<RowDataPacket & { id: number; place: string; discipline: string; gender: "W" | "M"; raceDate: string }>(
      `SELECT id, place, discipline, gender, race_date AS raceDate
       FROM races
       WHERE cancelled = 0 AND race_date > ? AND race_date <= ?
       ORDER BY race_date, gender, FIELD(discipline, 'DH', 'SG', 'GS', 'SL', 'AC'), id`,
      [today, until],
    );
    const raceIds = races.map((race) => Number(race.id));
    const bets = raceIds.length
      ? await query<RowDataPacket & { userId: number; raceId: number }>(
          `SELECT user_id AS userId, race_id AS raceId FROM bets WHERE race_id IN (${raceIds.map(() => "?").join(",")})`,
          raceIds,
        )
      : [];
    const betted = new Set(bets.map((bet) => `${Number(bet.userId)}:${Number(bet.raceId)}`));
    const people = users.map((user) => ({
      id: Number(user.id),
      nickname: user.nickname,
      email: user.email,
    }));
    const reminders = await listDueReminders(adminId);
    res.json({
      participants: people.map(({ nickname, email }) => ({ nickname, email })),
      reminders,
      upcoming: races.map((race) => ({
        id: Number(race.id),
        place: race.place,
        discipline: race.discipline,
        gender: race.gender,
        raceDate: String(race.raceDate).slice(0, 10),
        missing: people
          .filter((person) => !betted.has(`${person.id}:${Number(race.id)}`))
          .map(({ nickname, email }) => ({ nickname, email })),
      })),
    });
  }),
);

function groupAthletes(rows: { nickname: string; name: string }[]): { nickname: string; athletes: string[] }[] {
  const grouped: { nickname: string; athletes: string[] }[] = [];
  for (const row of rows) {
    const last = grouped[grouped.length - 1];
    if (last?.nickname === row.nickname) last.athletes.push(row.name);
    else grouped.push({ nickname: row.nickname, athletes: [row.name] });
  }
  return grouped;
}

router.post(
  "/admin/races/:id/start-list",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = raceId(req);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    try {
      const count = await importStartList(id);
      res.json({ count });
    } catch (error) {
      if (error instanceof StartListError) {
        res.status(error.message === "Race not found" ? 404 : 400).json({ error: error.message });
        return;
      }
      throw error;
    }
  }),
);

router.post(
  "/admin/races",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(raceSchema, req.body, res);
    if (!body) return;
    try {
      const [result] = await pool.query<ResultSetHeader>(
        "INSERT INTO races (place, discipline, gender, race_date, season) VALUES (?, ?, ?, ?, 2027)",
        [body.place, body.discipline, body.gender, body.raceDate],
      );
      res.status(201).json({ id: result.insertId });
    } catch (error) {
      if (isDuplicate(error)) {
        res.status(409).json({ error: "That race is already on the calendar" });
        return;
      }
      throw error;
    }
  }),
);

router.patch(
  "/admin/races/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(raceSchema, req.body, res);
    if (!body) return;
    const id = raceId(req);
    const existing = await query<RowDataPacket & { gender: "W" | "M" }>("SELECT gender FROM races WHERE id = ?", [id]);
    if (!existing[0]) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    if (existing[0].gender !== body.gender) {
      const bets = await query<RowDataPacket & { c: number }>("SELECT COUNT(*) AS c FROM bets WHERE race_id = ?", [id]);
      if (Number(bets[0]?.c ?? 0) > 0) {
        res.status(400).json({ error: "Gender stays fixed once someone has bet" });
        return;
      }
    }
    try {
      await pool.query("UPDATE races SET place = ?, discipline = ?, gender = ?, race_date = ? WHERE id = ?", [
        body.place,
        body.discipline,
        body.gender,
        body.raceDate,
        id,
      ]);
      res.status(204).end();
    } catch (error) {
      if (isDuplicate(error)) {
        res.status(409).json({ error: "That race is already on the calendar" });
        return;
      }
      throw error;
    }
  }),
);

router.delete(
  "/admin/races/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = raceId(req);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Race not found" });
      return;
    }
    const [result] = await pool.query<ResultSetHeader>("DELETE FROM races WHERE id = ?", [id]);
    if (result.affectedRows === 0) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    res.status(204).end();
  }),
);

router.post(
  "/admin/skiers",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(skierSchema, req.body, res);
    if (!body) return;
    try {
      const existing = await query<RowDataPacket & { id: number; active: number }>(
        "SELECT id, active FROM skiers WHERE name = ? AND gender = ?",
        [body.name, body.gender],
      );
      let skierId: number;
      if (existing[0]) {
        skierId = Number(existing[0].id);
        if (existing[0].active === 0) {
          await pool.query("UPDATE skiers SET active = 1, nation = ? WHERE id = ?", [body.nation, skierId]);
        }
      } else {
        const [result] = await pool.query<ResultSetHeader>(
          "INSERT INTO skiers (name, nation, gender) VALUES (?, ?, ?)",
          [body.name, body.nation, body.gender],
        );
        skierId = Number(result.insertId);
      }
      const attached = await attachToStartList(body.raceId, skierId);
      if (existing[0]?.active === 1 && !attached) {
        res.status(409).json({ error: "That skier is already listed" });
        return;
      }
      res.status(201).json({ id: skierId, name: body.name, nation: body.nation, gender: body.gender });
    } catch (error) {
      if (isDuplicate(error)) {
        res.status(409).json({ error: "That skier is already listed" });
        return;
      }
      throw error;
    }
  }),
);

router.get(
  "/admin/skiers",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const raw = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q;
    const term = String(raw ?? "").trim();
    if (term.length < 2) {
      res.json([]);
      return;
    }
    const rows = await query<RowDataPacket & { id: number; name: string; nation: string; gender: "W" | "M" }>(
      `SELECT id, name, nation, gender FROM skiers
       WHERE active = 1 AND name LIKE ?
       ORDER BY name
       LIMIT 20`,
      [`%${term.replace(/[\\%_]/g, "")}%`],
    );
    res.json(rows.map((skier) => ({ ...skier, id: Number(skier.id) })));
  }),
);

router.delete(
  "/admin/skiers/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Unknown skier" });
      return;
    }
    const [result] = await pool.query<ResultSetHeader>("UPDATE skiers SET active = 0 WHERE id = ? AND active = 1", [id]);
    if (result.affectedRows === 0) {
      res.status(404).json({ error: "That skier is not on the list" });
      return;
    }
    res.status(204).end();
  }),
);

router.put(
  "/admin/races/:id/results",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(resultSchema, req.body, res);
    if (!body) return;
    const id = raceId(req);
    const races = await query<RowDataPacket & { gender: "W" | "M" }>("SELECT gender FROM races WHERE id = ?", [id]);
    const race = races[0];
    if (!race) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    const finishes = [...body.finishes].sort((a, b) => a.position - b.position);
    const slotError = orderedSlots(finishes);
    if (slotError) {
      res.status(400).json({ error: slotError });
      return;
    }
    if (finishes.some((finish, index) => finish.position !== index + 1)) {
      res.status(400).json({ error: "Enter the result from 1st without leaving a gap" });
      return;
    }
    if (finishes.length > 0) {
      const ids = finishes.map((finish) => finish.skierId);
      const skiers = await query<RowDataPacket>(
        `SELECT id FROM skiers WHERE gender = ? AND id IN (${ids.map(() => "?").join(",")})
         AND (
           NOT EXISTS (SELECT 1 FROM race_starters WHERE race_id = ?)
           OR id IN (SELECT skier_id FROM race_starters WHERE race_id = ?)
         )`,
        [race.gender, ...ids, id, id],
      );
      if (skiers.length !== finishes.length) {
        res.status(400).json({ error: "Results have to use skiers from this race" });
        return;
      }
    }
    await withTx(async (conn) => {
      await conn.query("DELETE FROM race_results WHERE race_id = ?", [id]);
      if (finishes.length > 0) await conn.query("UPDATE races SET cancelled = 0 WHERE id = ?", [id]);
      if (finishes.length === 0) return;
      await conn.query(
        `INSERT INTO race_results (race_id, skier_id, position) VALUES ${finishes.map(() => "(?, ?, ?)").join(",")}`,
        finishes.flatMap((finish) => [id, finish.skierId, finish.position]),
      );
    });
    res.status(204).end();
  }),
);

const cancelledSchema = z.object({ cancelled: z.boolean() });

router.put(
  "/admin/races/:id/cancelled",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const body = readBody(cancelledSchema, req.body, res);
    if (!body) return;
    const id = raceId(req);
    const races = await query<RowDataPacket>("SELECT id FROM races WHERE id = ?", [id]);
    if (races.length === 0) {
      res.status(404).json({ error: "Race not found" });
      return;
    }
    await withTx(async (conn) => {
      await conn.query("UPDATE races SET cancelled = ? WHERE id = ?", [body.cancelled ? 1 : 0, id]);
      if (body.cancelled) await conn.query("DELETE FROM race_results WHERE race_id = ?", [id]);
    });
    res.status(204).end();
  }),
);

const commentSchema = z.object({
  body: z.string().trim().min(1, "Write a comment").max(300, "Write a comment"),
});

type CommentRow = RowDataPacket & {
  id: number;
  body: string;
  createdAt: string;
  authorId: number;
  author: string;
};

function toComment(row: CommentRow) {
  return {
    id: Number(row.id),
    body: row.body,
    createdAt: String(row.createdAt),
    authorId: Number(row.authorId),
    author: row.author,
  };
}

router.get(
  "/comments",
  asyncRoute(async (_req, res) => {
    const rows = await query<CommentRow>(
      `SELECT c.id, c.body, c.created_at AS createdAt, c.author_id AS authorId, u.nickname AS author
       FROM comments c
       JOIN users u ON u.id = c.author_id
       ORDER BY c.id DESC
       LIMIT 100`,
    );
    res.set("Cache-Control", "no-store");
    res.json({ comments: rows.reverse().map(toComment) });
  }),
);

router.post(
  "/comments",
  asyncRoute(async (req, res) => {
    const body = readBody(commentSchema, req.body, res);
    if (!body) return;
    const user = (req as AuthedRequest).user;
    const [result] = await pool.query<ResultSetHeader>("INSERT INTO comments (author_id, body) VALUES (?, ?)", [
      user.id,
      body.body,
    ]);
    const rows = await query<CommentRow>(
      `SELECT c.id, c.body, c.created_at AS createdAt, c.author_id AS authorId, u.nickname AS author
       FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`,
      [result.insertId],
    );
    res.status(201).json(toComment(rows[0]));
  }),
);

router.delete(
  "/comments/:id",
  asyncRoute(async (req, res) => {
    const user = (req as AuthedRequest).user;
    const id = raceId(req);
    const current = await query<RowDataPacket & { authorId: number }>(
      "SELECT author_id AS authorId FROM comments WHERE id = ?",
      [id],
    );
    const comment = current[0];
    if (!comment) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }
    if (!user.isAdmin && Number(comment.authorId) !== user.id) {
      res.status(403).json({ error: "Only the author or the administrator can remove a comment" });
      return;
    }
    await pool.query("DELETE FROM comments WHERE id = ?", [id]);
    res.status(204).end();
  }),
);

export const catalogRouter = router;
