export interface SpecimoSnapshotOptions {
  /** The screen's key in Specimo. */
  screen: string;
  /** The designed state the page shows (default "default"). */
  state?: string;
  /** Default: the browser's preferred colour scheme. */
  theme?: 'light' | 'dark';
  /** Set it when you check the screen in several languages. */
  locale?: string;
  /** The mock-data variant the design renders with (default: "empty" for the empty state, else "typical"). */
  fixture?: string;
  /** Selectors left out on both sides, e.g. a cookie banner (default: check.hide in .specimo.json). */
  hide?: string[];
  /** Default: $SPECIMO_SNAPSHOTS_DIR, else specimo-snapshots. */
  dir?: string;
}

/** Writes a screenshot and the measured elements of the page, for `specimo-check --snapshots`. */
export function specimoSnapshot(page: object, options: SpecimoSnapshotOptions): Promise<{ file: string; image: string }>;
