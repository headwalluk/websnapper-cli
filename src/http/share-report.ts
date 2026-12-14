const CHECK_LEVELS = ['error', 'warning', 'info', 'pass'] as const;

/** One finding of a share report. */
export interface ShareCheck {
  id: string;
  group: string;
  level: (typeof CHECK_LEVELS)[number];
  message: string;
  value?: string;
  /** The platforms it concerns; absent when it is about the page as a whole. */
  platforms?: string[];
}

/** What one platform would show. Only the fields wsnap reads are named. */
export interface SharePlatform {
  label: string;
  card: string;
  reason: string | null;
  crop: { axis: string; percent: number } | null;
  [field: string]: unknown;
}

/** The body of /v1/share-preview. Only the fields wsnap reads are named; the rest is passed on. */
export interface ShareReport {
  final_url: string;
  checks: ShareCheck[];
  platforms: Record<string, SharePlatform>;
  [field: string]: unknown;
}

/** True for a non-null object, arrays included. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** True for a check with every field wsnap reads. */
function isShareCheck(value: unknown): value is ShareCheck {
  return isObject(value)
    && [value.id, value.group, value.message].every((field) => typeof field === 'string')
    // An unknown level could be a blocking one, which the verdict would miss.
    && (CHECK_LEVELS as readonly unknown[]).includes(value.level)
    && (value.value === undefined || typeof value.value === 'string')
    && (value.platforms === undefined || (Array.isArray(value.platforms) && value.platforms.every((id) => typeof id === 'string')));
}

/** True for a platform with every field wsnap reads. */
function isSharePlatform(value: unknown): value is SharePlatform {
  return isObject(value)
    && typeof value.label === 'string'
    && typeof value.card === 'string'
    && (value.reason === null || typeof value.reason === 'string')
    && (value.crop === null || (isObject(value.crop) && typeof value.crop.axis === 'string' && typeof value.crop.percent === 'number'));
}

/** True for a parsed /v1/share-preview body covering at least one platform. */
export function isShareReport(value: unknown): value is ShareReport {
  return isObject(value)
    && typeof value.final_url === 'string' && URL.canParse(value.final_url)
    && Array.isArray(value.checks) && value.checks.every(isShareCheck)
    && isObject(value.platforms) && !Array.isArray(value.platforms)
    && Object.keys(value.platforms).length > 0 && Object.values(value.platforms).every(isSharePlatform);
}
