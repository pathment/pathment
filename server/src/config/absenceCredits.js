/**
 * Absence credits: what never changes per clan.
 *
 * Amounts are always integer MINOR units (paisa, cents). Every currency here has
 * two decimals, which `MINOR_PER_MAJOR` relies on: adding one that does not
 * (JPY, KWD) means making that per-currency first.
 *
 * `fine` is what a clan starts with when it is turned on, `limit` the highest
 * fine a mentor may set until an admin chooses another one.
 */
const CURRENCIES = Object.freeze({
  PKR: { name: 'Pakistani rupee', fine: 50000, limit: 100000 },
  EUR: { name: 'Euro', fine: 500, limit: 1000 },
  AED: { name: 'UAE dirham', fine: 2000, limit: 4000 },
  USD: { name: 'US dollar', fine: 500, limit: 1000 },
  GBP: { name: 'British pound', fine: 500, limit: 1000 },
  INR: { name: 'Indian rupee', fine: 20000, limit: 50000 },
  SAR: { name: 'Saudi riyal', fine: 2000, limit: 4000 },
});

const FEATURE = 'absenceCredits';
const DEFAULT_CURRENCY = 'USD';
const DEFAULT_FREE_CREDITS = 2;
const MAX_FREE_CREDITS = 4;
const MINOR_PER_MAJOR = 100;
/** Nothing is charged until a review has been finished this long, so mistakes can be fixed first. */
const CORRECTION_HOURS = 24;
/** An upper bound no admin limit may pass, so totals stay far inside an INTEGER column. */
const HARD_MAX_MINOR = 10000000;
/** Written on a fine for a review held before the clan's credits began. It never takes a credit, now or later. */
const EARLIER_REASON = 'Before free absences started';
/** How far back a mentor may add absences from before they turned it on. */
const EARLIER_MAX_DAYS = 366;
/** How many places a clan can list for its mentees to pay to. */
const MAX_PAYMENT_ACCOUNTS = 3;
const PROOF_MAX_BYTES = 8 * 1024 * 1024;
/** A link to a payment screenshot stops working after this long. */
const PROOF_LINK_SECONDS = 600;
const PROOF_MESSAGES = Object.freeze({
  type: 'Attach the payment screenshot as a PNG or JPG image.',
  size: 'That screenshot is over 8 MB. Please attach a smaller one.',
  failed: 'The screenshot could not be uploaded, so nothing was sent. Please try again.',
});
const METHODS = ['cash', 'bank_transfer', 'other'];

/** '2026-12-16' → '2026-Q4'. Credits renew with the calendar quarter of the REVIEW's date. */
function quarterOf(date) {
  const value = String(date);
  return `${value.slice(0, 4)}-Q${Math.ceil(Number(value.slice(5, 7)) / 3)}`;
}

/** The day the credits of `date`'s quarter are replaced by new ones. */
function renewsOn(date) {
  const [year, quarter] = quarterOf(date).split('-Q').map(Number);
  return quarter === 4 ? `${year + 1}-01-01` : `${year}-${String(quarter * 3 + 1).padStart(2, '0')}-01`;
}

/** 50000, 'PKR' → 'PKR 500'. For emails and the activity log. */
function formatMoney(minor, currency) {
  const amount = Math.abs(minor) / MINOR_PER_MAJOR;
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `${minor < 0 ? '-' : ''}${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

let byCountry = null;
let byZone = null;
function load() {
  if (byCountry) return;
  byCountry = new Map();
  byZone = new Map();
  const { Country } = require('country-state-city');
  for (const country of Country.getAllCountries()) {
    byCountry.set(country.name.toLowerCase(), country.currency);
    byCountry.set(country.isoCode.toLowerCase(), country.currency);
    for (const zone of country.timezones || []) {
      if (!byZone.has(zone.zoneName)) byZone.set(zone.zoneName, country.currency);
    }
  }
}

/** A country name or ISO code → its currency, or null when the country is not recognised. */
function currencyOfCountry(country) {
  if (!country) return null;
  load();
  return byCountry.get(String(country).trim().toLowerCase()) || null;
}

/** 'Asia/Karachi' → 'PKR'. UTC is where nobody lives, so it says nothing. */
function currencyOfTimezone(timezone) {
  if (!timezone) return null;
  load();
  return byZone.get(String(timezone)) || null;
}

module.exports = {
  CURRENCIES, FEATURE, DEFAULT_CURRENCY, DEFAULT_FREE_CREDITS, MAX_FREE_CREDITS,
  CORRECTION_HOURS, HARD_MAX_MINOR, METHODS, EARLIER_REASON, EARLIER_MAX_DAYS,
  MAX_PAYMENT_ACCOUNTS, PROOF_MAX_BYTES, PROOF_LINK_SECONDS, PROOF_MESSAGES,
  quarterOf, renewsOn, formatMoney, currencyOfCountry, currencyOfTimezone,
};
