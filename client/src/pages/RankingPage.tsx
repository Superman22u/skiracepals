import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { formatRaceDate } from "../format";
import { useI18n } from "../i18n";
import type { RankedRow, RankingFocus, RankingGender, RankingResponse } from "../types";

type Section = "overall" | "races" | "disciplines";

const fields: RankingGender[] = ["all", "W", "M"];
const groups: RankingFocus[] = ["technical", "speed"];
const disciplines: RankingFocus[] = ["SL", "GS", "SG", "DH"];

const shownWith: Record<RankingFocus, RankingFocus[]> = {
  speed: ["speed", "DH", "SG"],
  technical: ["technical", "GS", "SL"],
  DH: ["DH"],
  SG: ["SG"],
  GS: ["GS"],
  SL: ["SL"],
};

export function RankingPage() {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const [board, setBoard] = useState<RankingResponse | null>(null);
  const [error, setError] = useState("");
  const [section, setSection] = useState<Section>("overall");
  const [raceId, setRaceId] = useState<number | null>(null);
  const [focus, setFocus] = useState<RankingFocus>("speed");
  const [field, setField] = useState<RankingGender>("all");

  useEffect(() => {
    api<RankingResponse>("/api/ranking")
      .then(setBoard)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "couldNotLoadRanking"));
  }, []);

  if (error) return <p className="alert">{t(error)}</p>;
  if (!board) return <p className="muted">{t("loadingRanking")}</p>;

  return (
    <div className="stack">
      <nav className="section-nav" aria-label={t("navRanking")}>
        <button type="button" className={section === "overall" ? "on" : ""} aria-pressed={section === "overall"} onClick={() => setSection("overall")}>
          {t("rankingOverall")}
        </button>
        <button type="button" className={section === "races" ? "on" : ""} aria-pressed={section === "races"} onClick={() => setSection("races")}>
          {t("rankingRaces")}
        </button>
        <button
          type="button"
          className={section === "disciplines" ? "on" : ""}
          aria-pressed={section === "disciplines"}
          onClick={() => {
            setSection("disciplines");
            setField("all");
            setFocus("speed");
          }}
        >
          {t("rankingDisciplines")}
        </button>
      </nav>
      {section === "overall" ? (
        <>
          <p className="rule">{t("ruleRanking")}</p>
          {board.rows.length === 0 ? (
            <p className="card empty">{t("nobodyBet")}</p>
          ) : (
            <RankingTable caption={t("seasonRanking")} rows={board.rows} me={user.id} />
          )}
          {board.groups.map((group) => (
            <RankingTable
              key={group.id}
              caption={`${group.name} · ${t("groupOwner", { name: group.ownerNickname })}`}
              rows={group.rows}
              me={user.id}
            />
          ))}
          {!user.isAdmin && board.groups.length === 0 ? <p className="card empty">{t("rankingNeedsGroup")}</p> : null}
          {board.myRaces.length > 0 ? (
            <section className="stack">
              <h2>{t("yourRaces")}</h2>
              {board.myRaces.map((race) => (
                <Link key={race.raceId} className="card race" to={`/races/${race.raceId}`}>
                  <div>
                    <p className="place">{race.place}</p>
                    <p className="meta">
                      {t(`discipline_${race.discipline}`)} · {t(`gender_${race.gender}`)} · {formatRaceDate(race.raceDate, lang)}
                    </p>
                  </div>
                  <strong>
                    {race.cancelled ? t("cancelled") : race.pending ? t("pending") : t("pointsShort", { points: race.points })}
                  </strong>
                </Link>
              ))}
            </section>
          ) : null}
        </>
      ) : section === "disciplines" ? (
        <>
          <p className="rule">{t("rankingDisciplineRule")}</p>
          <nav className="section-nav line" aria-label={t("field")}>
            {fields.map((gender) => (
              <button
                key={gender}
                type="button"
                className={field === gender ? "on" : ""}
                aria-pressed={field === gender}
                onClick={() => setField(gender)}
              >
                {gender === "all" ? t("all") : t(`gender_${gender}`)}
              </button>
            ))}
          </nav>
          <nav className="section-nav line" aria-label={t("rankingTechnical")}>
            {groups.map((item) => (
              <button
                key={item}
                type="button"
                className={shownWith[focus].includes(item) ? "on" : ""}
                aria-pressed={shownWith[focus].includes(item)}
                onClick={() => setFocus(item)}
              >
                {focusLabel(item, t)}
              </button>
            ))}
          </nav>
          <nav className="section-nav line" aria-label={t("discipline")}>
            {disciplines.map((item) => (
              <button
                key={item}
                type="button"
                className={shownWith[focus].includes(item) ? "on" : ""}
                aria-pressed={shownWith[focus].includes(item)}
                onClick={() => setFocus(item)}
              >
                {focusLabel(item, t)}
              </button>
            ))}
          </nav>
          <DisciplineTable focus={focus} field={field} board={board} me={user.id} />
        </>
      ) : (
        <>
          <p className="rule">{t("rankingRaceRule")}</p>
          {board.races.length === 0 ? <p className="card empty">{t("noPastRaces")}</p> : null}
          {board.races.map((race) => {
            const open = raceId === race.raceId;
            return (
              <Fragment key={race.raceId}>
                <button
                  type="button"
                  className={open ? "card race on" : "card race"}
                  aria-pressed={open}
                  onClick={() => setRaceId(open ? null : race.raceId)}
                >
                  <span className="race-main">
                    <span>
                      <p className="place">{race.place}</p>
                      <p className="meta">
                        {t(`discipline_${race.discipline}`)} · {t(`gender_${race.gender}`)} · {formatRaceDate(race.raceDate, lang)}
                      </p>
                    </span>
                  </span>
                </button>
                {open ? (
                  race.cancelled ? (
                    <p className="card empty">{t("raceCancelled")}</p>
                  ) : race.pending ? (
                    <p className="card empty">{t("waitingResult")}</p>
                  ) : race.rows.length === 0 ? (
                    <p className="card empty">{t("nobodyBet")}</p>
                  ) : (
                    <RankingTable
                      caption={`${race.place} · ${t(`discipline_${race.discipline}`)} · ${t(`gender_${race.gender}`)}`}
                      rows={race.rows}
                      me={user.id}
                    />
                  )
                ) : null}
              </Fragment>
            );
          })}
        </>
      )}
    </div>
  );
}

function focusLabel(focus: RankingFocus, t: (key: string) => string): string {
  if (focus === "technical") return t("rankingTechnical");
  if (focus === "speed") return t("rankingSpeed");
  return t(`discipline_${focus}`);
}

function DisciplineTable({
  focus,
  field,
  board,
  me,
}: {
  focus: RankingFocus;
  field: RankingGender;
  board: RankingResponse;
  me: number;
}) {
  const { t } = useI18n();
  const rows = board.disciplines[focus][field];
  const who = field === "all" ? t("all") : t(`gender_${field}`);
  if (rows.length === 0) return <p className="card empty">{t("nobodyBet")}</p>;
  return <RankingTable caption={`${focusLabel(focus, t)} · ${who}`} rows={rows} me={me} />;
}

function RankingTable({ caption, rows, me }: { caption: string; rows: RankedRow[]; me: number }) {
  const { t } = useI18n();
  return (
    <table className="ranking">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th>{t("rank")}</th>
          <th>{t("nickname")}</th>
          <th>{t("points")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.userId} className={row.userId === me ? "me" : ""}>
            <td>{row.rank}</td>
            <td>
              {row.nickname}
              <span>{t("exactLine", { exact: row.exact, top: row.topFive })}</span>
            </td>
            <td>{row.points}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
