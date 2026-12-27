export const HOUSEHOLD_PATH = '/settings/household';
export const NEW_PATH = '/settings/household/new';
export const JOIN_PATH = '/settings/household/join';
export const INVITE_PATH = '/settings/household/invite';

export const isHouseholdPath = (path: string): boolean =>
  [HOUSEHOLD_PATH, NEW_PATH, JOIN_PATH, INVITE_PATH].includes(path);
