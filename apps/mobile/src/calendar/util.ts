// Thin re-exports so calendar code has one import site for the shared domain helpers.
export { formatINR, formatTimeIST, holdCountdown } from '@stageledger/domain';
export { parseDob as parseDmyForCalendar } from '../auth/validation';
