export type Media = {
  id: string;
  type: 'GAME';
  sourceId: string;
  title: string;
  coverImage: string | null;
  year: number | null;
  score: number | null;
  isAdult?: boolean;
  synopsis?: string | null;
  bannerImage?: string | null;
  status?: string | null;
  genres?: string[];
  altTitles?: string[];
  source?: { provider: string; url: string };
  details?: Record<string, unknown>;
};

export const ADULT_CONTENT =
  'This title is 18+. Turn on Show NSFW content in Settings to see it';

export type SteamMatch = {
  id: string;
  sourceId: string;
  title: string;
  coverImage: string | null;
  year: number | null;
  isAdult: boolean;
};

export const MEDIA_LISTS = ['trending', 'season', 'top', 'upcoming'] as const;

export type MediaList = (typeof MEDIA_LISTS)[number];

export type SeasonName = 'winter' | 'spring' | 'summer' | 'fall';

export type Season = {
  type: Media['type'];
  season: SeasonName;
  year: number;
  startsAt: string;
  endsAt: string;
  items: Media[];
  updatedAt: string;
};

export type ChartEntry = {
  rank: number;
  previousRank: number | null;
  movement: 'up' | 'down' | 'same' | 'new';
  weeksOnChart: number;
  peak: number;
  media: Media;
};

export type Chart = {
  type: Media['type'];
  week: string;
  startsAt: string;
  endsAt: string;
  previousWeek: string | null;
  nextWeek: string | null;
  entries: ChartEntry[];
  updatedAt: string;
};
