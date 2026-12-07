export type Gender = "W" | "M";
export type Discipline = "DH" | "SG" | "GS" | "SL" | "AC";

export type User = {
  id: number;
  name: string;
  email: string;
  nickname: string;
  isAdmin: boolean;
  totalPoints: number;
};

export type RaceSummary = {
  id: number;
  place: string;
  discipline: Discipline;
  gender: Gender;
  raceDate: string;
  bettingOpen: boolean;
  hasBet: boolean;
  due: boolean;
  hasStartList: boolean;
  cancelled: boolean;
  hasResults: boolean;
  closesAt: string;
  points: number | null;
  lastYearUrl: string | null;
  lastYearWinner: string | null;
};

export type Skier = {
  id: number;
  name: string;
  nation: string;
  gender: Gender;
  rank?: number | null;
  rankNote?: "this season" | "last season" | null;
  startOrder?: number | null;
};

export type RaceDetail = {
  id: number;
  place: string;
  discipline: Discipline;
  gender: Gender;
  raceDate: string;
  fisRaceId: number | null;
  hasStartList: boolean;
  starters: { skierId: number; name: string; nation: string; startOrder: number }[];
  bettingOpen: boolean;
  cancelled: boolean;
  hasResults: boolean;
  closesAt: string;
  filled: "player" | "day-before" | "after-close" | null;
  points: number | null;
  picks: {
    position: number;
    skierId: number;
    name: string;
    nation: string;
    onStartList: boolean;
    actual: number | null;
    points: number | null;
  }[];
  results: {
    position: number;
    skierId: number;
    name: string;
    nation: string;
  }[];
  lastYear: {
    raceDate: string;
    url: string;
    winner: string | null;
  }[];
  thisSeasonRanking: boolean;
  standings: {
    source: "this season" | "last season";
    rows: { rank: number; name: string; nation: string }[];
  } | null;
  missingBets: string[] | null;
  offListBets: { nickname: string; athletes: string[] }[] | null;
};

export type RankedRow = {
  rank: number;
  userId: number;
  nickname: string;
  points: number;
  exact: number;
  topFive: number;
};

export type RankingFocus = Exclude<Discipline, "AC"> | "technical" | "speed";
export type RankingGender = "all" | Gender;

export type RankingResponse = {
  visible: boolean;
  rows: RankedRow[];
  disciplines: Record<RankingFocus, Record<RankingGender, RankedRow[]>>;
  races: {
    raceId: number;
    place: string;
    discipline: Discipline;
    gender: Gender;
    raceDate: string;
    pending: boolean;
    cancelled: boolean;
    rows: RankedRow[];
  }[];
  groups: {
    id: number;
    name: string;
    ownerNickname: string;
    rows: RankedRow[];
  }[];
  myRaces: {
    raceId: number;
    place: string;
    discipline: Discipline;
    gender: Gender;
    raceDate: string;
    points: number;
    pending: boolean;
    cancelled: boolean;
  }[];
};
